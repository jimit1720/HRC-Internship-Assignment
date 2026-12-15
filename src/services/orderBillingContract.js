import { fromPaise, toPaise } from './cartService.js'
import {
  BILL_STATUSES,
  KOT_STATUSES,
  cloneStore,
  formatDestinationSummary,
  FULFILLMENT_METHODS,
  getSafeLocalStorage,
  getOrderStoreWriteError,
  ORDER_SESSION_STORAGE_KEYS,
  ORDER_STATUSES,
  retireLinkedTakeawayTokenIfEligible,
  retireTakeawaySessionIfEligible,
  saveOrderSessionStore,
  SESSION_STATUSES,
} from './orderSessionService.js'
import {
  guardOrderPermission,
  ORDERS_PERMISSIONS,
  ORDERS_RUNTIME_MODES,
} from './ordersPermissionAdapter.js'
import { SERVICE_TYPES } from './serviceSelectionService.js'
import { browserOrdersWriteIsUnlocked, ORDERS_WRITE_LOCK_ERROR } from './ordersWriteLock.js'

export const BILLING_HANDOFF_CONTRACT_VERSION = 1
export const BILLING_INTENT_SCHEMA_VERSION = 1

export const BILLING_INTENT_STATUSES = Object.freeze({
  PENDING: 'pending',
  UNCERTAIN: 'uncertain',
  REJECTED_CLEAN: 'rejected_clean',
})

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function deepClonePlain(value) {
  if (Array.isArray(value)) {
    return value.map((item) => deepClonePlain(item))
  }
  if (isPlainObject(value)) {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined && typeof v !== 'function') {
        out[k] = deepClonePlain(v)
      }
    }
    return out
  }
  return value
}

function canonicalizeDestination(destination) {
  if (!isPlainObject(destination)) {
    return {}
  }
  const out = {}
  const keys = Object.keys(destination).sort()
  for (const key of keys) {
    const val = destination[key]
    if (val === undefined || typeof val === 'function') {
      continue
    }
    if (typeof val === 'string') {
      const trimmed = val.trim()
      out[key] = key === 'stayRef' ? trimmed.toUpperCase() : trimmed
    } else if (typeof val === 'boolean' || typeof val === 'number' || val === null) {
      out[key] = val
    } else if (isPlainObject(val) || Array.isArray(val)) {
      out[key] = deepClonePlain(val)
    }
  }
  return out
}

function normalizeCurrency(currency) {
  return typeof currency === 'string' && currency.trim()
    ? currency.trim().toUpperCase()
    : 'INR'
}

function buildCanonicalOrdersSummary(payload) {
  if (!Array.isArray(payload?.orders)) {
    return []
  }
  return payload.orders
    .filter((o) => isPlainObject(o))
    .map((o) => {
      const subPaise =
        typeof o.subtotalPaise === 'number' && Number.isInteger(o.subtotalPaise)
          ? o.subtotalPaise
          : toPaise(o.subtotalINR || 0)
      return {
        orderId: typeof o.orderId === 'string' ? o.orderId.trim() : '',
        orderNumber: typeof o.orderNumber === 'string' ? o.orderNumber.trim() : '',
        kotId: typeof o.kotId === 'string' ? o.kotId.trim() : '',
        subtotalPaise: subPaise,
        confirmedAt: typeof o.confirmedAt === 'string' ? o.confirmedAt : '',
        fulfillmentMethod:
          typeof o.fulfillmentMethod === 'string' ? o.fulfillmentMethod.trim() : '',
        routing: typeof o.routing === 'string' ? o.routing.trim() : '',
        packaging: typeof o.packaging === 'string' ? o.packaging.trim() : '',
        deliveryTableId: typeof o.deliveryTableId === 'string' ? o.deliveryTableId.trim() : '',
        linkedTakeawayToken:
          typeof o.linkedTakeawayToken === 'string' ? o.linkedTakeawayToken.trim() : '',
        serviceRevision: Number.isInteger(o.serviceRevision) ? o.serviceRevision : 0,
      }
    })
    .sort((a, b) => a.orderId.localeCompare(b.orderId))
}

function buildCanonicalItemsSummary(payload) {
  if (!Array.isArray(payload?.items)) {
    return []
  }
  return payload.items
    .filter((item) => isPlainObject(item))
    .map((item) => {
      const unitPaise =
        typeof item.unitPricePaise === 'number' && Number.isInteger(item.unitPricePaise)
          ? item.unitPricePaise
          : toPaise(item.unitPrice || 0)
      const quantity = typeof item.quantity === 'number' ? item.quantity : 0
      const linePaise =
        typeof item.lineTotalPaise === 'number' && Number.isInteger(item.lineTotalPaise)
          ? item.lineTotalPaise
          : unitPaise * quantity
      return {
        orderId: typeof item.orderId === 'string' ? item.orderId.trim() : '',
        orderNumber: typeof item.orderNumber === 'string' ? item.orderNumber.trim() : '',
        itemId: typeof item.itemId === 'string' ? item.itemId.trim() : '',
        name: typeof item.name === 'string' ? item.name.trim() : '',
        quantity,
        unitPricePaise: unitPaise,
        lineTotalPaise: linePaise,
        kitchenStation: typeof item.kitchenStation === 'string' ? item.kitchenStation.trim() : '',
      }
    })
    .sort((a, b) => {
      const keyA = `${a.orderId}:${a.itemId}:${a.name}:${a.quantity}:${a.unitPricePaise}:${a.lineTotalPaise}:${a.kitchenStation}`
      const keyB = `${b.orderId}:${b.itemId}:${b.name}:${b.quantity}:${b.unitPricePaise}:${b.lineTotalPaise}:${b.kitchenStation}`
      return keyA.localeCompare(keyB)
    })
}

/**
 * Legacy v1 billing payload identity digest (pre-012A-FIX) retained strictly for
 * backward-compatible verification and retry of unresolved pre-fix persisted intents/bills.
 *
 * @param {Object} payload
 * @returns {string}
 */
export function buildLegacyBillingPayloadIdentity(payload) {
  const orderIds = Array.isArray(payload?.orderIds)
    ? [...new Set(payload.orderIds.filter((id) => typeof id === 'string' && id.trim()))].sort()
    : []
  const items = Array.isArray(payload?.items)
    ? payload.items
        .map((item) => {
          const unitPaise =
            typeof item.unitPricePaise === 'number' && Number.isInteger(item.unitPricePaise)
              ? item.unitPricePaise
              : toPaise(item.unitPrice || 0)
          const linePaise =
            typeof item.lineTotalPaise === 'number' && Number.isInteger(item.lineTotalPaise)
              ? item.lineTotalPaise
              : unitPaise * (item.quantity || 0)
          return `${item.orderId || ''}:${item.itemId || ''}:${item.quantity || 0}:${unitPaise}:${linePaise}`
        })
        .sort()
    : []
  const subtotalPaise =
    typeof payload?.subtotalPaise === 'number' && Number.isInteger(payload.subtotalPaise)
      ? payload.subtotalPaise
      : toPaise(payload?.subtotalINR || 0)
  return JSON.stringify({
    v: BILLING_HANDOFF_CONTRACT_VERSION,
    sessionId: typeof payload?.sessionId === 'string' ? payload.sessionId : '',
    serviceType: typeof payload?.serviceType === 'string' ? payload.serviceType : '',
    orderIds,
    subtotalPaise,
    items,
  })
}

/**
 * Builds an immutable deterministic identity digest for a billing handoff payload.
 * Includes all materially relevant external payload fields (destination/room/stay/table,
 * order/item metadata and routing, currency, amounts) and excludes only genuinely
 * volatile fields (`createdAt`, `suggestedBillSeq`, `idempotencyKey`, `payloadIdentity`).
 *
 * @param {Object} payload
 * @returns {string}
 */
export function buildBillingPayloadIdentity(payload) {
  const orderIds = Array.isArray(payload?.orderIds)
    ? [...new Set(payload.orderIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))].sort()
    : []
  const orderNumbers = Array.isArray(payload?.orderNumbers)
    ? [...new Set(payload.orderNumbers.filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim()))].sort()
    : []
  const orders = buildCanonicalOrdersSummary(payload)
  const items = buildCanonicalItemsSummary(payload)
  const subtotalPaise =
    typeof payload?.subtotalPaise === 'number' && Number.isInteger(payload.subtotalPaise)
      ? payload.subtotalPaise
      : toPaise(payload?.subtotalINR || 0)
  const contractVersion = Number.isInteger(payload?.contractVersion)
    ? payload.contractVersion
    : BILLING_HANDOFF_CONTRACT_VERSION
  return JSON.stringify({
    v: 2,
    contractVersion,
    sessionId: typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '',
    serviceType: typeof payload?.serviceType === 'string' ? payload.serviceType.trim() : '',
    destinationSummary:
      typeof payload?.destinationSummary === 'string' ? payload.destinationSummary.trim() : '',
    destination: canonicalizeDestination(payload?.destination),
    currency: normalizeCurrency(payload?.currency),
    orderIds,
    orderNumbers,
    orders,
    subtotalPaise,
    subtotalINR: fromPaise(subtotalPaise),
    items,
  })
}

function isLegacyBillingIdentityDigest(identity) {
  if (typeof identity !== 'string' || !identity.trim()) {
    return false
  }
  try {
    const parsed = JSON.parse(identity)
    if (!isPlainObject(parsed) || parsed.v !== 1) {
      return false
    }
    const allowedKeys = new Set([
      'v',
      'sessionId',
      'serviceType',
      'orderIds',
      'subtotalPaise',
      'items',
    ])
    return Object.keys(parsed).every((k) => allowedKeys.has(k))
  } catch {
    return false
  }
}

export function isBillingPayloadIdentityMatch(storedIdentity, payload) {
  if (typeof storedIdentity !== 'string' || !storedIdentity.trim()) {
    return false
  }
  const cleanStored = storedIdentity.trim()
  if (cleanStored === buildBillingPayloadIdentity(payload)) {
    return true
  }
  if (isLegacyBillingIdentityDigest(cleanStored)) {
    return cleanStored === buildLegacyBillingPayloadIdentity(payload)
  }
  return false
}

/**
 * Legacy v1 settlement payload identity digest (pre-012A-FIX) retained strictly for
 * backward-compatible retry/replay of pre-fix settlement intents and bills.
 *
 * @param {Object} bill
 * @returns {string}
 */
export function buildLegacySettlementPayloadIdentity(bill) {
  const orderIds = Array.isArray(bill?.orderIds)
    ? [...new Set(bill.orderIds.filter((id) => typeof id === 'string' && id.trim()))].sort()
    : []
  const subtotalPaise =
    typeof bill?.subtotalPaise === 'number' && Number.isInteger(bill.subtotalPaise)
      ? bill.subtotalPaise
      : toPaise(bill?.subtotalINR || 0)
  return JSON.stringify({
    v: BILLING_HANDOFF_CONTRACT_VERSION,
    billId: typeof bill?.billId === 'string' ? bill.billId : '',
    sessionId: typeof bill?.sessionId === 'string' ? bill.sessionId : '',
    orderIds,
    subtotalPaise,
  })
}

/**
 * Builds an immutable deterministic identity digest for settling an existing bill.
 *
 * @param {Object} bill
 * @returns {string}
 */
export function buildSettlementPayloadIdentity(bill) {
  const orderIds = Array.isArray(bill?.orderIds)
    ? [...new Set(bill.orderIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))].sort()
    : []
  const orderNumbers = Array.isArray(bill?.orderNumbers)
    ? [...new Set(bill.orderNumbers.filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim()))].sort()
    : []
  const subtotalPaise =
    typeof bill?.subtotalPaise === 'number' && Number.isInteger(bill.subtotalPaise)
      ? bill.subtotalPaise
      : toPaise(bill?.subtotalINR || 0)
  const contractVersion = Number.isInteger(bill?.contractVersion)
    ? bill.contractVersion
    : BILLING_HANDOFF_CONTRACT_VERSION
  return JSON.stringify({
    v: 2,
    contractVersion,
    billId: typeof bill?.billId === 'string' ? bill.billId.trim() : '',
    billNumber: typeof bill?.billNumber === 'string' ? bill.billNumber.trim() : '',
    sessionId: typeof bill?.sessionId === 'string' ? bill.sessionId.trim() : '',
    serviceType: typeof bill?.serviceType === 'string' ? bill.serviceType.trim() : '',
    destinationSummary:
      typeof bill?.destinationSummary === 'string' ? bill.destinationSummary.trim() : '',
    destination: canonicalizeDestination(bill?.destination),
    currency: normalizeCurrency(bill?.currency),
    orderIds,
    orderNumbers,
    subtotalPaise,
    subtotalINR: fromPaise(subtotalPaise),
  })
}

function isLegacySettlementIdentityDigest(identity) {
  if (typeof identity !== 'string' || !identity.trim()) {
    return false
  }
  try {
    const parsed = JSON.parse(identity)
    if (!isPlainObject(parsed) || parsed.v !== 1) {
      return false
    }
    const allowedKeys = new Set(['v', 'billId', 'sessionId', 'orderIds', 'subtotalPaise'])
    return Object.keys(parsed).every((k) => allowedKeys.has(k))
  } catch {
    return false
  }
}

export function isSettlementPayloadIdentityMatch(storedIdentity, bill) {
  if (typeof storedIdentity !== 'string' || !storedIdentity.trim()) {
    return false
  }
  const cleanStored = storedIdentity.trim()
  if (cleanStored === buildSettlementPayloadIdentity(bill)) {
    return true
  }
  if (isLegacySettlementIdentityDigest(cleanStored)) {
    return cleanStored === buildLegacySettlementPayloadIdentity(bill)
  }
  return false
}

/**
 * Formats integer paise cleanly into INR string (`₹345` or `₹99.50`).
 */
export function formatPaiseAsINR(paise) {
  const inr = fromPaise(paise)
  return Number.isInteger(inr) ? `₹${inr}` : `₹${inr.toFixed(2)}`
}

function normalizeGenerateBillResponse(res) {
  if (!isPlainObject(res)) {
    return {
      ok: false,
      billId: '',
      billNumber: '',
      uncertain: true,
      definitiveNoSideEffect: false,
      error: 'Billing adapter returned a malformed response.',
    }
  }
  if (res.ok !== true && res.ok !== false) {
    return {
      ok: false,
      billId: '',
      billNumber: '',
      uncertain: true,
      definitiveNoSideEffect: false,
      error:
        typeof res.error === 'string' && res.error.trim()
          ? res.error.trim()
          : 'Billing adapter returned an ambiguous outcome.',
    }
  }
  if (res.ok === true) {
    if (res.uncertain === true) {
      return {
        ok: false,
        billId: '',
        billNumber: '',
        uncertain: true,
        definitiveNoSideEffect: false,
        error:
          typeof res.error === 'string' && res.error.trim()
            ? res.error.trim()
            : 'Billing adapter returned an ambiguous uncertain success response.',
      }
    }
    const billId = typeof res.billId === 'string' ? res.billId.trim() : ''
    if (!billId) {
      return {
        ok: false,
        billId: '',
        billNumber: '',
        uncertain: true,
        definitiveNoSideEffect: false,
        error:
          typeof res.error === 'string' && res.error.trim()
            ? res.error.trim()
            : 'Billing adapter reported success without a valid bill ID.',
      }
    }
    return {
      ok: true,
      billId,
      billNumber:
        typeof res.billNumber === 'string' && res.billNumber.trim()
          ? res.billNumber.trim()
          : billId,
      uncertain: false,
      definitiveNoSideEffect: false,
      error: '',
    }
  }
  const definitiveNoSideEffect =
    res.uncertain === false &&
    (res.definitiveNoSideEffect === true || res.noSideEffect === true)
  return {
    ok: false,
    billId: '',
    billNumber: '',
    uncertain: !definitiveNoSideEffect,
    definitiveNoSideEffect,
    error:
      typeof res.error === 'string' && res.error.trim()
        ? res.error.trim()
        : 'Billing adapter rejected bill creation.',
  }
}

function normalizeSettleBillResponse(res) {
  if (!isPlainObject(res)) {
    return {
      ok: false,
      uncertain: true,
      definitiveNoSideEffect: false,
      error: 'Billing settlement adapter returned a malformed response.',
    }
  }
  if (res.ok !== true && res.ok !== false) {
    return {
      ok: false,
      uncertain: true,
      definitiveNoSideEffect: false,
      error:
        typeof res.error === 'string' && res.error.trim()
          ? res.error.trim()
          : 'Billing settlement adapter returned an ambiguous outcome.',
    }
  }
  if (res.ok === true) {
    if (res.uncertain === true) {
      return {
        ok: false,
        uncertain: true,
        definitiveNoSideEffect: false,
        error:
          typeof res.error === 'string' && res.error.trim()
            ? res.error.trim()
            : 'Billing settlement adapter returned an ambiguous uncertain success response.',
      }
    }
    return { ok: true, uncertain: false, definitiveNoSideEffect: false, error: '' }
  }
  const definitiveNoSideEffect =
    res.uncertain === false &&
    (res.definitiveNoSideEffect === true || res.noSideEffect === true)
  return {
    ok: false,
    uncertain: !definitiveNoSideEffect,
    definitiveNoSideEffect,
    error:
      typeof res.error === 'string' && res.error.trim()
        ? res.error.trim()
        : 'Billing adapter rejected settlement.',
  }
}

/**
 * Creates a billing handoff adapter connecting the Orders module to the external Billing module.
 *
 * Boundary & idempotency contract:
 * - External billing adapters MUST honor `payload.idempotencyKey` (and reject conflicting
 *   `payload.payloadIdentity` values for the same key) because no distributed transaction or
 *   cross-system atomicity exists between the external billing system and browser `localStorage`.
 * - Persisted intents and order state live in single-device browser `localStorage` with no
 *   multi-terminal synchronization or server-side locking.
 * - Conservative uncertainty: malformed/ambiguous responses, exceptions, success without a valid
 *   `billId`, and rejections without explicit `{ ok: false, uncertain: false, definitiveNoSideEffect: true }`
 *   are treated as uncertain (`uncertain: true`) and never permit supersession.
 * - In `integrated` mode, fails closed unless the host supplies `generateBill` (and optionally `settleBill`).
 * - In `preview` mode, `createDemoPreviewBillingAdapter()` can be used and is explicitly marked `isMock: true`.
 *
 * @param {Object} [options]
 * @param {'integrated' | 'preview'} [options.mode='integrated']
 * @param {(payload: Object) => { ok: boolean, billId?: string, billNumber?: string, uncertain?: boolean, definitiveNoSideEffect?: boolean, error?: string }} [options.generateBill]
 * @param {(payload: Object) => { ok: boolean, uncertain?: boolean, definitiveNoSideEffect?: boolean, error?: string }} [options.settleBill]
 * @param {boolean} [options.isMock=false]
 * @param {string} [options.sourceId]
 * @param {string} [options.notice]
 */
export function createBillingHandoffAdapter(options = {}) {
  const mode =
    options?.mode === ORDERS_RUNTIME_MODES.PREVIEW
      ? ORDERS_RUNTIME_MODES.PREVIEW
      : ORDERS_RUNTIME_MODES.INTEGRATED

  const generateFn = typeof options?.generateBill === 'function' ? options.generateBill : null
  const settleFn = typeof options?.settleBill === 'function' ? options.settleBill : null
  const roomChargeFn = typeof options?.chargeRoom === 'function' ? options.chargeRoom : null
  const isConnected = Boolean(generateFn)
  const isMock = Boolean(options?.isMock)

  return Object.freeze({
    contractVersion: BILLING_HANDOFF_CONTRACT_VERSION,
    mode,
    isConnected,
    isMock,
    supportsRoomCharge: Boolean(roomChargeFn),
    supportsSettlement: Boolean(settleFn),
    sourceId:
      typeof options?.sourceId === 'string' && options.sourceId.trim()
        ? options.sourceId.trim()
        : isMock
          ? 'mock-billing-handoff'
          : isConnected
            ? 'host-billing-adapter'
            : 'unconnected-billing',
    notice:
      typeof options?.notice === 'string' && options.notice.trim()
        ? options.notice.trim()
        : isConnected
          ? isMock
            ? 'Preview mock billing handoff active (simulates bill IDs and settlement without real payment processing).'
            : 'Connected to host Billing handoff adapter.'
          : 'Billing handoff adapter is not connected. Integrated billing requires host Billing module integration.',
    generateBill(payload) {
      if (!generateFn) {
        return {
          ok: false,
          billId: '',
          billNumber: '',
          uncertain: false,
          definitiveNoSideEffect: true,
          error: 'Billing module adapter is not connected.',
        }
      }
      try {
        return normalizeGenerateBillResponse(generateFn(payload))
      } catch (error) {
        return {
          ok: false,
          billId: '',
          billNumber: '',
          uncertain: true,
          definitiveNoSideEffect: false,
          error: error instanceof Error ? error.message : 'Billing adapter threw an error.',
        }
      }
    },
    settleBill(payload) {
      if (payload?.settlementMethod === 'room-charge') {
        if (roomChargeFn) return roomChargeFn(payload)
        return { ok: false, uncertain: false, definitiveNoSideEffect: true, error: 'Room charge service is unavailable.' }
      }
      if (!settleFn) {
        return {
          ok: false,
          uncertain: false,
          definitiveNoSideEffect: true,
          error: 'Billing settlement callback is not connected.',
        }
      }
      try {
        return normalizeSettleBillResponse(settleFn(payload))
      } catch (error) {
        return {
          ok: false,
          uncertain: true,
          definitiveNoSideEffect: false,
          error: error instanceof Error ? error.message : 'Billing settlement callback threw an error.',
        }
      }
    },
  })
}

/**
 * Explicit mock billing adapter for standalone `orders-preview.html` testing only.
 * Generates deterministic local mock bill IDs, honors idempotency keys when supplied,
 * rejects conflicting payloads for the same key, and simulates settlement without payment UI.
 */
export function createDemoPreviewBillingAdapter() {
  const generatedByKey = new Map()
  const settledByKey = new Map()

  return createBillingHandoffAdapter({
    mode: ORDERS_RUNTIME_MODES.PREVIEW,
    isMock: true,
    sourceId: 'preview-mock-billing',
    notice:
      'Preview mock billing handoff only (no tax/discount/invoice/payment UI; simulates bill ID & settlement).',
    generateBill(payload) {
      const key =
        typeof payload?.idempotencyKey === 'string' && payload.idempotencyKey.trim()
          ? payload.idempotencyKey.trim()
          : ''
      const identity =
        typeof payload?.payloadIdentity === 'string' && payload.payloadIdentity.trim()
          ? payload.payloadIdentity.trim()
          : buildBillingPayloadIdentity(payload)

      if (key && generatedByKey.has(key)) {
        const existing = generatedByKey.get(key)
        if (existing.identity !== identity) {
          return {
            ok: false,
            uncertain: false,
            definitiveNoSideEffect: true,
            error: `Mock billing adapter rejected conflicting payload for idempotency key "${key}".`,
          }
        }
        return { ...existing.response }
      }

      const seqNum = String(payload.suggestedBillSeq || 1).padStart(4, '0')
      const billId = `MOCK-BILL-${seqNum}`
      const response = {
        ok: true,
        billId,
        billNumber: billId,
      }
      if (key) {
        generatedByKey.set(key, { identity, response })
      }
      return response
    },
    chargeRoom(payload) {
      const { roomId, stayRef } = payload.destination
      return {
        ok: true,
        roomId,
        stayRef,
        roomChargeReference: `MOCK-ROOM-${payload.idempotencyKey}`,
      }
    },
    settleBill(payload) {
      const key =
        typeof payload?.idempotencyKey === 'string' && payload.idempotencyKey.trim()
          ? payload.idempotencyKey.trim()
          : ''
      const identity =
        typeof payload?.payloadIdentity === 'string' && payload.payloadIdentity.trim()
          ? payload.payloadIdentity.trim()
          : buildSettlementPayloadIdentity(payload)

      if (key && settledByKey.has(key)) {
        const existing = settledByKey.get(key)
        if (existing.identity !== identity) {
          return {
            ok: false,
            uncertain: false,
            definitiveNoSideEffect: true,
            error: `Mock billing adapter rejected conflicting settlement payload for idempotency key "${key}".`,
          }
        }
        return { ...existing.response }
      }

      const response = { ok: true }
      if (key) {
        settledByKey.set(key, { identity, response })
      }
      return response
    },
  })
}

function buildBillingOrdersAndItems(orders) {
  let subtotalPaise = 0
  const handoffOrders = []
  const flatItems = []

  for (const ord of orders) {
    const snap = ord.submittedSnapshot
    let ordPaise = 0
    const snapItems = Array.isArray(snap?.items) ? snap.items : []
    for (const line of snapItems) {
      const unitPaise =
        typeof line.unitPricePaise === 'number' && Number.isInteger(line.unitPricePaise)
          ? line.unitPricePaise
          : toPaise(line.unitPrice || 0)
      const linePaise = unitPaise * line.quantity
      ordPaise += linePaise
      flatItems.push({
        orderId: ord.orderId,
        orderNumber: ord.orderNumber,
        itemId: line.itemId,
        name: line.name,
        quantity: line.quantity,
        unitPricePaise: unitPaise,
        unitPrice: fromPaise(unitPaise),
        lineTotalPaise: linePaise,
        lineTotal: fromPaise(linePaise),
        kitchenStation: line.kitchenStation || '',
      })
    }
    subtotalPaise += ordPaise
    handoffOrders.push({
      orderId: ord.orderId,
      orderNumber: ord.orderNumber,
      kotId: ord.kotId || null,
      subtotalPaise: ordPaise,
      subtotalINR: fromPaise(ordPaise),
      confirmedAt: ord.confirmedAt,
      fulfillmentMethod: ord.fulfillment?.method || '',
      routing: ord.fulfillment?.routing || '',
      packaging: ord.fulfillment?.packaging || '',
      deliveryTableId: ord.fulfillment?.deliveryTableId || '',
      linkedTakeawayToken: ord.fulfillment?.linkedTakeawayToken || '',
      serviceRevision: Number.isInteger(ord.serviceRevision) ? ord.serviceRevision : 0,
    })
  }

  return { subtotalPaise, handoffOrders, flatItems }
}

/**
 * Validates and builds an immutable billing handoff payload from a session and/or order IDs.
 *
 * Enforces all Task 009 billing rules:
 * - Rejects drafts, cancelled orders, and already-billed orders.
 * - Prevents mixing sessions, services, tables, or room stays.
 * - Dine-In defaults to all eligible unbilled submitted orders in the session;
 *   if `orderIds` are explicitly supplied, requires them to belong to that single Dine-In session.
 * - Room Service allows 1 or more eligible unbilled submitted orders from the same room & stayRef.
 * - Takeaway strictly requires exactly 1 eligible unbilled submitted order.
 * - Uses integer paise arithmetic for zero rounding drift.
 *
 * @param {Object} store
 * @param {{ sessionId?: string, orderIds?: string[], allowUnbilledSubsetForRetry?: boolean }} [selection]
 */
export function validateBillingSelection(store, selection = {}) {
  const allowUnbilledSubsetForRetry = selection?.allowUnbilledSubsetForRetry === true
  if (!store || !isPlainObject(store.ordersById) || !isPlainObject(store.sessionsById)) {
    return { ok: false, error: 'Order store is unavailable.', session: null, orders: [], handoffPayload: null }
  }

  const explicitOrderIdsProvided = Array.isArray(selection.orderIds)
  let requestedOrderIds = explicitOrderIdsProvided
    ? Array.from(new Set(selection.orderIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim())))
    : []

  const explicitSessionId =
    typeof selection.sessionId === 'string' && selection.sessionId.trim()
      ? selection.sessionId.trim()
      : ''

  if (explicitOrderIdsProvided && requestedOrderIds.length === 0) {
    return {
      ok: false,
      error: 'Select at least one confirmed unbilled order to send to billing.',
      session: null,
      orders: [],
      handoffPayload: null,
    }
  }

  // When caller passes sessionId without explicit orderIds, gather all eligible unbilled open orders in session
  if (!explicitOrderIdsProvided && explicitSessionId) {
    const sess = store.sessionsById[explicitSessionId]
    if (!sess) {
      return {
        ok: false,
        error: 'Service session could not be found.',
        session: null,
        orders: [],
        handoffPayload: null,
      }
    }
    requestedOrderIds = (sess.orderIds || []).filter((id) => {
      const o = store.ordersById[id]
      return Boolean(o && o.status === ORDER_STATUSES.OPEN && !o.billId)
    })
  }

  if (requestedOrderIds.length === 0) {
    return {
      ok: false,
      error: 'Select at least one confirmed unbilled order to send to billing.',
      session: null,
      orders: [],
      handoffPayload: null,
    }
  }

  const orders = []
  for (const ordId of requestedOrderIds) {
    const order = store.ordersById[ordId]
    if (!order) {
      return {
        ok: false,
        error: `Order "${ordId}" could not be found.`,
        session: null,
        orders: [],
        handoffPayload: null,
      }
    }
    if (order.status === ORDER_STATUSES.DRAFT) {
      return {
        ok: false,
        error: `Cannot bill unsubmitted order ${order.orderNumber}. Confirm and send to kitchen first.`,
        session: null,
        orders: [],
        handoffPayload: null,
      }
    }
    if (order.status === ORDER_STATUSES.CANCELLED) {
      return {
        ok: false,
        error: `Cannot bill cancelled order ${order.orderNumber}.`,
        session: null,
        orders: [],
        handoffPayload: null,
      }
    }
    if (order.billId || order.status === ORDER_STATUSES.BILLED) {
      return {
        ok: false,
        error: `Order ${order.orderNumber} is already locked under bill ${order.billId || 'existing bill'}.`,
        session: null,
        orders: [],
        handoffPayload: null,
      }
    }
    if (order.status !== ORDER_STATUSES.OPEN || !order.submittedSnapshot) {
      return {
        ok: false,
        error: `Order ${order.orderNumber} is not eligible for billing.`,
        session: null,
        orders: [],
        handoffPayload: null,
      }
    }
    orders.push(order)
  }

  // Enforce single-session, single-service, single-stay isolation
  const firstOrder = orders[0]
  const resolvedSessionId = explicitSessionId || firstOrder.sessionId
  const session = store.sessionsById[resolvedSessionId] || null
  if (!session) {
    return {
      ok: false,
      error: 'Associated service session could not be found.',
      session: null,
      orders: [],
      handoffPayload: null,
    }
  }
  if (session.status !== SESSION_STATUSES.ACTIVE) {
    return {
      ok: false,
      error: 'Cannot bill orders on a closed service session.',
      session,
      orders: [],
      handoffPayload: null,
    }
  }

  const firstStayRef = (firstOrder.serviceDetails?.stayRef || '').trim().toUpperCase()
  const firstRoomId = firstOrder.serviceDetails?.roomId || ''
  const firstTableId = firstOrder.serviceDetails?.tableId || ''
  const sessionTableId = session.destination?.tableId || ''
  const sessionRoomId = session.destination?.roomId || ''
  const sessionStayRef = (session.destination?.stayRef || '').trim().toUpperCase()
  const sessionOrderIdSet = new Set(Array.isArray(session.orderIds) ? session.orderIds : [])

  for (const ord of orders) {
    if (ord.sessionId !== resolvedSessionId || !sessionOrderIdSet.has(ord.orderId)) {
      return {
        ok: false,
        error: 'Cannot mix orders from different service sessions into one bill.',
        session,
        orders: [],
        handoffPayload: null,
      }
    }
    if (ord.serviceType !== session.serviceType || ord.serviceType !== firstOrder.serviceType) {
      return {
        ok: false,
        error: 'Cannot mix orders from different service types into one bill.',
        session,
        orders: [],
        handoffPayload: null,
      }
    }
    if (session.serviceType === SERVICE_TYPES.DINE_IN && !allowUnbilledSubsetForRetry) {
      if (
        ord.serviceDetails?.tableId !== firstTableId ||
        (sessionTableId && ord.serviceDetails?.tableId !== sessionTableId)
      ) {
        return {
          ok: false,
          error: 'Cannot mix orders from different tables into one bill.',
          session,
          orders: [],
          handoffPayload: null,
        }
      }
      if (ord.fulfillment?.routing && ord.fulfillment.routing !== 'table') {
        return {
          ok: false,
          error: 'Cannot include order with conflicting routing in a Dine-In table bill.',
          session,
          orders: [],
          handoffPayload: null,
        }
      }
      if (
        ord.fulfillment?.method &&
        ord.fulfillment.method !== FULFILLMENT_METHODS.TABLE_SERVICE &&
        ord.fulfillment.method !== FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY
      ) {
        return {
          ok: false,
          error: 'Cannot include order with incompatible fulfillment method in a Dine-In table bill.',
          session,
          orders: [],
          handoffPayload: null,
        }
      }
      if (
        ord.fulfillment?.deliveryTableId &&
        sessionTableId &&
        ord.fulfillment.deliveryTableId !== sessionTableId
      ) {
        return {
          ok: false,
          error: 'Cannot include order routed to a different table into this Dine-In bill.',
          session,
          orders: [],
          handoffPayload: null,
        }
      }
    }
    if (session.serviceType === SERVICE_TYPES.ROOM_SERVICE) {
      const ordStay = (ord.serviceDetails?.stayRef || '').trim().toUpperCase()
      if (
        ord.serviceDetails?.roomId !== firstRoomId ||
        (sessionRoomId && ord.serviceDetails?.roomId !== sessionRoomId) ||
        ordStay !== firstStayRef ||
        (sessionStayRef && ordStay !== sessionStayRef)
      ) {
        return {
          ok: false,
          error: 'Cannot mix orders from different rooms or stays into one bill.',
          session,
          orders: [],
          handoffPayload: null,
        }
      }
      if (ord.fulfillment?.routing && ord.fulfillment.routing !== 'room') {
        return {
          ok: false,
          error: 'Cannot include order with conflicting routing in a Room Service bill.',
          session,
          orders: [],
          handoffPayload: null,
        }
      }
    }
    if (session.serviceType === SERVICE_TYPES.TAKEAWAY) {
      if (ord.fulfillment?.routing && ord.fulfillment.routing !== 'counter') {
        return {
          ok: false,
          error: 'Cannot mix non-counter routing into a standalone Takeaway bill.',
          session,
          orders: [],
          handoffPayload: null,
        }
      }
      if (
        ord.fulfillment?.method &&
        ord.fulfillment.method !== FULFILLMENT_METHODS.COUNTER_TAKEAWAY
      ) {
        return {
          ok: false,
          error: 'Standalone Takeaway billing only accepts counter-takeaway orders.',
          session,
          orders: [],
          handoffPayload: null,
        }
      }
    }
  }

  if (session.serviceType === SERVICE_TYPES.DINE_IN && !allowUnbilledSubsetForRetry) {
    const selectedSet = new Set(orders.map((o) => o.orderId))
    const allEligibleDineInIds = []
    for (const id of session.orderIds || []) {
      const o = store.ordersById[id]
      if (o && o.status === ORDER_STATUSES.OPEN && !o.billId) {
        allEligibleDineInIds.push(id)
      }
    }
    for (const o of Object.values(store.ordersById)) {
      if (
        o &&
        o.sessionId === session.sessionId &&
        o.status === ORDER_STATUSES.OPEN &&
        !o.billId &&
        !allEligibleDineInIds.includes(o.orderId)
      ) {
        allEligibleDineInIds.push(o.orderId)
      }
    }
    if (
      allEligibleDineInIds.length !== selectedSet.size ||
      allEligibleDineInIds.some((id) => !selectedSet.has(id))
    ) {
      return {
        ok: false,
        error:
          'Dine-In billing must group all eligible unbilled submitted orders in the session (including table-linked takeaway; no silent separate bill).',
        session,
        orders: [],
        handoffPayload: null,
      }
    }
  }

  if (session.serviceType === SERVICE_TYPES.TAKEAWAY && orders.length !== 1) {
    return {
      ok: false,
      error: 'Takeaway billing allows exactly one order per bill.',
      session,
      orders: [],
      handoffPayload: null,
    }
  }

  // Canonicalize order sequence by session order so equivalent selections yield identical payloads
  const sessionOrderIndex = new Map((session.orderIds || []).map((id, idx) => [id, idx]))
  orders.sort(
    (a, b) =>
      (sessionOrderIndex.get(a.orderId) ?? Number.MAX_SAFE_INTEGER) -
      (sessionOrderIndex.get(b.orderId) ?? Number.MAX_SAFE_INTEGER),
  )

  // Build immutable integer-paise line items & subtotal
  const { subtotalPaise, handoffOrders, flatItems } = buildBillingOrdersAndItems(orders)

  if (flatItems.length === 0) {
    return {
      ok: false,
      error: 'Selected orders contain no billable line items.',
      session,
      orders: [],
      handoffPayload: null,
    }
  }

  const destinationSummary = formatDestinationSummary(session.serviceType, session.destination)
  const handoffPayload = {
    contractVersion: BILLING_HANDOFF_CONTRACT_VERSION,
    sessionId: session.sessionId,
    serviceType: session.serviceType,
    destinationSummary,
    destination: { ...session.destination },
    orderIds: orders.map((o) => o.orderId),
    orderNumbers: orders.map((o) => o.orderNumber),
    orders: handoffOrders,
    items: flatItems,
    subtotalPaise,
    subtotalINR: fromPaise(subtotalPaise),
    currency: 'INR',
    suggestedBillSeq: store.nextBillSeq || 1,
    createdAt: new Date().toISOString(),
  }
  handoffPayload.payloadIdentity = buildBillingPayloadIdentity(handoffPayload)

  return {
    ok: true,
    error: '',
    session,
    orders,
    handoffPayload,
  }
}

/**
 * Generates a bill via the validated billing adapter, locks billed orders locally,
 * and persists the bill reference.
 *
 * - Note: No distributed atomicity exists across the external billing system and browser
 *   `localStorage`. If external bill creation succeeds and local persistence fails, this
 *   returns `{ ok: false, uncertainOutcome: true, localSaveFailed: true, externalBillId }`
 *   without mutating the in-memory store; callers must retry with the SAME `idempotencyKey`
 *   and payload rather than minting a new key.
 * - Idempotent on `idempotencyKey` when the payload matches; rejects conflicting payloads
 *   reusing an existing `idempotencyKey`.
 * - Bill generation alone NEVER closes Dine-In sessions, NEVER marks KOTs fulfilled,
 *   and NEVER retires Takeaway tokens.
 */
export function requestOrderBilling(
  store,
  {
    sessionId,
    orderIds,
    idempotencyKey = '',
    billingAdapter,
    permissionAdapter,
    allowUnbilledSubsetForRetry = false,
    handoffPayloadOverride = null,
  } = {},
) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.REQUEST_BILLING,
    'send orders to billing',
  )
  const writeError = perm.ok ? getOrderStoreWriteError(store) : perm.error
  if (writeError) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: false,
      definitiveNoSideEffect: true,
      localSaveFailed: false,
      idempotentReplay: false,
      store,
      bill: null,
      handoffPayload: null,
      error: writeError,
    }
  }

  const cleanKey =
    typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : null

  if (cleanKey && store?.billsById) {
    const existingByKey = Object.values(store.billsById).find(
      (b) => b && b.idempotencyKey === cleanKey,
    )
    if (existingByKey) {
      const cleanSessionId =
        typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : ''
      if (cleanSessionId && existingByKey.sessionId !== cleanSessionId) {
        return {
          ok: false,
          conflict: true,
          uncertainOutcome: false,
          definitiveNoSideEffect: true,
          localSaveFailed: false,
          idempotentReplay: false,
          store,
          bill: existingByKey,
          handoffPayload: null,
          error: `Idempotency key "${cleanKey}" conflicts with an existing bill for a different session.`,
        }
      }

      const existingOrderIds = [...(existingByKey.orderIds || [])].sort()
      const explicitOrderIds = Array.isArray(orderIds)
        ? Array.from(
            new Set(
              orderIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()),
            ),
          ).sort()
        : null

      if (explicitOrderIds !== null) {
        const sameOrders =
          explicitOrderIds.length === existingOrderIds.length &&
          explicitOrderIds.every((id, idx) => id === existingOrderIds[idx])
        if (!sameOrders) {
          return {
            ok: false,
            conflict: true,
            uncertainOutcome: false,
            definitiveNoSideEffect: true,
            localSaveFailed: false,
            idempotentReplay: false,
            store,
            bill: existingByKey,
            handoffPayload: null,
            error: `Idempotency key "${cleanKey}" conflicts with an existing bill for different orders.`,
          }
        }
      } else if (cleanSessionId && store?.sessionsById?.[cleanSessionId]) {
        const sess = store.sessionsById[cleanSessionId]
        const existingSet = new Set(existingOrderIds)
        const hasNewUnbilledOrders = (sess.orderIds || []).some((id) => {
          const o = store.ordersById?.[id]
          return Boolean(o && o.status === ORDER_STATUSES.OPEN && !o.billId && !existingSet.has(id))
        })
        if (hasNewUnbilledOrders) {
          return {
            ok: false,
            conflict: true,
            uncertainOutcome: false,
            definitiveNoSideEffect: true,
            localSaveFailed: false,
            idempotentReplay: false,
            store,
            bill: existingByKey,
            handoffPayload: null,
            error: `Idempotency key "${cleanKey}" already produced bill ${existingByKey.billNumber}; new unbilled orders require a new billing intent.`,
          }
        }
      }

      if (existingByKey.payloadIdentity && store?.ordersById) {
        const existingOrders = (existingByKey.orderIds || [])
          .map((id) => store.ordersById[id])
          .filter(Boolean)
        if (existingOrders.length !== (existingByKey.orderIds || []).length) {
          return {
            ok: false,
            conflict: true,
            uncertainOutcome: false,
            definitiveNoSideEffect: true,
            localSaveFailed: false,
            idempotentReplay: false,
            store,
            bill: existingByKey,
            handoffPayload: null,
            error: `Idempotency key "${cleanKey}" references missing order records on bill ${existingByKey.billNumber}.`,
          }
        }
        const {
          subtotalPaise: recomputedSubtotalPaise,
          handoffOrders: recomputedOrders,
          flatItems: recomputedItems,
        } = buildBillingOrdersAndItems(existingOrders)
        const recomputedPayload = {
          contractVersion: BILLING_HANDOFF_CONTRACT_VERSION,
          sessionId: existingByKey.sessionId,
          serviceType: existingByKey.serviceType,
          destinationSummary: existingByKey.destinationSummary || '',
          destination: existingByKey.destination || {},
          currency: existingByKey.currency || 'INR',
          orderIds: existingOrders.map((o) => o.orderId),
          orderNumbers: existingOrders.map((o) => o.orderNumber),
          orders: recomputedOrders,
          items: recomputedItems,
          subtotalPaise: recomputedSubtotalPaise,
          subtotalINR: fromPaise(recomputedSubtotalPaise),
        }
        if (!isBillingPayloadIdentityMatch(existingByKey.payloadIdentity, recomputedPayload)) {
          return {
            ok: false,
            conflict: true,
            uncertainOutcome: false,
            definitiveNoSideEffect: true,
            localSaveFailed: false,
            idempotentReplay: false,
            store,
            bill: existingByKey,
            handoffPayload: null,
            error: `Idempotency key "${cleanKey}" conflicts with stored payload identity on bill ${existingByKey.billNumber}.`,
          }
        }
      }

      return {
        ok: true,
        conflict: false,
        uncertainOutcome: false,
        definitiveNoSideEffect: false,
        localSaveFailed: false,
        idempotentReplay: true,
        store,
        bill: existingByKey,
        handoffPayload: null,
        error: '',
      }
    }
  }

  if (!billingAdapter || !billingAdapter.isConnected) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: false,
      definitiveNoSideEffect: true,
      localSaveFailed: false,
      idempotentReplay: false,
      store,
      bill: null,
      handoffPayload: null,
      error:
        billingAdapter?.notice || 'Billing handoff adapter is not connected.',
    }
  }

  const validation = validateBillingSelection(store, {
    sessionId,
    orderIds,
    allowUnbilledSubsetForRetry,
  })
  if (!validation.ok) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: false,
      definitiveNoSideEffect: true,
      localSaveFailed: false,
      idempotentReplay: false,
      store,
      bill: null,
      handoffPayload: null,
      error: validation.error,
    }
  }

  const { orders } = validation
  let handoffPayload = validation.handoffPayload
  if (isPlainObject(handoffPayloadOverride)) {
    const overrideIdentity =
      typeof handoffPayloadOverride.payloadIdentity === 'string'
        ? handoffPayloadOverride.payloadIdentity.trim()
        : ''
    if (
      !overrideIdentity ||
      !isBillingPayloadIdentityMatch(overrideIdentity, validation.handoffPayload)
    ) {
      return {
        ok: false,
        conflict: true,
        uncertainOutcome: Boolean(allowUnbilledSubsetForRetry),
        definitiveNoSideEffect: false,
        localSaveFailed: false,
        idempotentReplay: false,
        store,
        bill: null,
        handoffPayload: null,
        error:
          'Target orders or service details diverged from the persisted billing intent. Reconcile before retrying.',
      }
    }
    handoffPayload = deepClonePlain(handoffPayloadOverride)
  }

  const adapterPayload = {
    ...handoffPayload,
    ...(cleanKey ? { idempotencyKey: cleanKey } : {}),
  }
  let rawAdapterRes
  try {
    rawAdapterRes = billingAdapter.generateBill(adapterPayload)
  } catch (error) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: true,
      definitiveNoSideEffect: false,
      localSaveFailed: false,
      idempotentReplay: false,
      store,
      bill: null,
      handoffPayload: adapterPayload,
      error: error instanceof Error ? error.message : 'Billing adapter threw an error.',
    }
  }
  const adapterRes = normalizeGenerateBillResponse(rawAdapterRes)
  if (!adapterRes.ok || !adapterRes.billId) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: Boolean(adapterRes.uncertain),
      definitiveNoSideEffect: Boolean(adapterRes.definitiveNoSideEffect),
      localSaveFailed: false,
      idempotentReplay: false,
      store,
      bill: null,
      handoffPayload: adapterPayload,
      error: adapterRes.error || 'Billing adapter did not return a valid bill ID.',
    }
  }

  const billId = adapterRes.billId
  if (store?.billsById?.[billId]) {
    return {
      ok: false,
      conflict: true,
      uncertainOutcome: true,
      definitiveNoSideEffect: false,
      localSaveFailed: false,
      idempotentReplay: false,
      store,
      bill: store.billsById[billId],
      handoffPayload: adapterPayload,
      error: `Duplicate bill ID "${billId}" returned by billing adapter.`,
    }
  }

  const nextStore = cloneStore(store)
  const now = new Date().toISOString()
  nextStore.nextBillSeq = (nextStore.nextBillSeq || 1) + 1

  const billRecord = {
    billId,
    billNumber: adapterRes.billNumber || billId,
    sessionId: handoffPayload.sessionId,
    serviceType: handoffPayload.serviceType,
    destinationSummary: handoffPayload.destinationSummary,
    destination: { ...handoffPayload.destination },
    orderIds: [...handoffPayload.orderIds],
    orderNumbers: [...handoffPayload.orderNumbers],
    subtotalPaise: handoffPayload.subtotalPaise,
    subtotalINR: handoffPayload.subtotalINR,
    currency: normalizeCurrency(handoffPayload.currency),
    status: BILL_STATUSES.UNSETTLED,
    idempotencyKey: cleanKey,
    payloadIdentity: handoffPayload.payloadIdentity,
    settlementIdempotencyKey: null,
    settlementPayloadIdentity: null,
    isMock: Boolean(billingAdapter.isMock),
    adapterSource: billingAdapter.sourceId || '',
    createdAt: now,
    settledAt: null,
  }

  nextStore.billsById[billId] = billRecord
  for (const ord of orders) {
    const targetOrder = nextStore.ordersById[ord.orderId]
    targetOrder.status = ORDER_STATUSES.BILLED
    targetOrder.billId = billId
    targetOrder.billingStatus = 'billed'
    targetOrder.billedAt = now
    targetOrder.updatedAt = now
  }

  if (nextStore.sessionsById[handoffPayload.sessionId]) {
    nextStore.sessionsById[handoffPayload.sessionId].updatedAt = now
  }

  const saved = saveOrderSessionStore(nextStore)
  if (!saved.ok) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: true,
      definitiveNoSideEffect: false,
      localSaveFailed: true,
      externalBillId: billId,
      externalBillNumber: adapterRes.billNumber || billId,
      idempotentReplay: false,
      store,
      bill: null,
      handoffPayload: adapterPayload,
      error: `External bill ${adapterRes.billNumber || billId} was created, but local POS state could not be saved (${saved.error}). Retry with the same billing intent; do not generate a new key.`,
    }
  }

  return {
    ok: true,
    conflict: false,
    uncertainOutcome: false,
    definitiveNoSideEffect: false,
    localSaveFailed: false,
    idempotentReplay: false,
    store: saved.store,
    bill: saved.store.billsById[billId],
    handoffPayload: adapterPayload,
    error: '',
  }
}

/**
 * Records bill settlement via the validated billing adapter callback.
 *
 * - Idempotent on `idempotencyKey` when targeting the same bill & payload; rejects
 *   conflicting reuse of an `idempotencyKey` across bills or payloads.
 * - If external settlement succeeds and local `localStorage` save fails, returns
 *   `{ ok: false, uncertainOutcome: true, localSaveFailed: true }`; callers must retry
 *   with the SAME `idempotencyKey`.
 * - For Takeaway: retires token & closes session ONLY if the linked KOT is ALSO `fulfilled`.
 *   Paid-but-uncollected takeaway stays active!
 * - For Dine-In / Room Service: never auto-closes the session (staff closes explicitly).
 */
export function settleOrderBill(
  store,
  {
    billId,
    idempotencyKey = '',
    billingAdapter,
    permissionAdapter,
    settlementPayloadOverride = null,
    allowRetryTargetValidation = false,
  } = {},
) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.SETTLE_BILLING,
    'record bill settlement',
  )
  const writeError = perm.ok ? getOrderStoreWriteError(store) : perm.error
  if (writeError) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: false,
      definitiveNoSideEffect: true,
      localSaveFailed: false,
      idempotentReplay: false,
      store,
      bill: null,
      error: writeError,
    }
  }

  const existingBill = store?.billsById?.[billId] || null
  if (!existingBill) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: Boolean(allowRetryTargetValidation),
      definitiveNoSideEffect: !allowRetryTargetValidation,
      localSaveFailed: false,
      idempotentReplay: false,
      store,
      bill: null,
      error: 'Bill record could not be found.',
    }
  }

  const cleanKey =
    typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : null

  if (cleanKey && store?.billsById) {
    const conflictingBill = Object.values(store.billsById).find(
      (b) => b && b.billId !== billId && b.settlementIdempotencyKey === cleanKey,
    )
    if (conflictingBill) {
      return {
        ok: false,
        conflict: true,
        uncertainOutcome: false,
        definitiveNoSideEffect: true,
        localSaveFailed: false,
        idempotentReplay: false,
        store,
        bill: existingBill,
        error: `Settlement idempotency key "${cleanKey}" conflicts with already-settled bill ${conflictingBill.billNumber}.`,
      }
    }
  }

  let settlementPayloadIdentity = buildSettlementPayloadIdentity(existingBill)

  if (existingBill.status === BILL_STATUSES.SETTLED) {
    if (cleanKey && existingBill.settlementIdempotencyKey === cleanKey) {
      if (
        existingBill.settlementPayloadIdentity &&
        !isSettlementPayloadIdentityMatch(existingBill.settlementPayloadIdentity, existingBill)
      ) {
        return {
          ok: false,
          conflict: true,
          uncertainOutcome: false,
          definitiveNoSideEffect: true,
          localSaveFailed: false,
          idempotentReplay: false,
          store,
          bill: existingBill,
          error: `Settlement idempotency key "${cleanKey}" conflicts with stored payload identity on bill ${existingBill.billNumber}.`,
        }
      }
      return {
        ok: true,
        conflict: false,
        uncertainOutcome: false,
        definitiveNoSideEffect: false,
        localSaveFailed: false,
        idempotentReplay: true,
        store,
        bill: existingBill,
        error: '',
      }
    }
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: false,
      definitiveNoSideEffect: true,
      localSaveFailed: false,
      idempotentReplay: false,
      store,
      bill: existingBill,
      error: `Bill ${existingBill.billNumber} is already settled.`,
    }
  }

  if (!billingAdapter || !billingAdapter.isConnected) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: false,
      definitiveNoSideEffect: true,
      localSaveFailed: false,
      idempotentReplay: false,
      store,
      bill: existingBill,
      error: billingAdapter?.notice || 'Billing adapter is not connected.',
    }
  }

  let settlePayload = {
    contractVersion: BILLING_HANDOFF_CONTRACT_VERSION,
    billId: existingBill.billId,
    billNumber: existingBill.billNumber,
    sessionId: existingBill.sessionId,
    serviceType: existingBill.serviceType,
    destinationSummary: existingBill.destinationSummary || '',
    destination: isPlainObject(existingBill.destination) ? { ...existingBill.destination } : {},
    orderIds: [...(existingBill.orderIds || [])],
    orderNumbers: Array.isArray(existingBill.orderNumbers) ? [...existingBill.orderNumbers] : [],
    subtotalPaise: existingBill.subtotalPaise,
    subtotalINR: existingBill.subtotalINR,
    currency: normalizeCurrency(existingBill.currency),
    payloadIdentity: settlementPayloadIdentity,
  }

  if (isPlainObject(settlementPayloadOverride)) {
    const overrideIdentity =
      typeof settlementPayloadOverride.payloadIdentity === 'string'
        ? settlementPayloadOverride.payloadIdentity.trim()
        : ''
    if (!overrideIdentity || !isSettlementPayloadIdentityMatch(overrideIdentity, existingBill)) {
      return {
        ok: false,
        conflict: true,
        uncertainOutcome: Boolean(allowRetryTargetValidation),
        definitiveNoSideEffect: false,
        localSaveFailed: false,
        idempotentReplay: false,
        store,
        bill: existingBill,
        error:
          'Bill details diverged from the persisted settlement intent. Reconcile before retrying.',
      }
    }
    settlePayload = deepClonePlain(settlementPayloadOverride)
    settlementPayloadIdentity = overrideIdentity
  }

  const includesDeclinedOrder = existingBill.orderIds.some((id) => {
    const order = store.ordersById[id]
    return store.kotsById[order?.kotId]?.status === KOT_STATUSES.DECLINED
  })
  if (includesDeclinedOrder && !allowRetryTargetValidation) {
    return { ok: false, store, bill: existingBill, definitiveNoSideEffect: true,
      error: 'This bill includes a declined order and requires reconciliation.' }
  }

  const roomCharge = settlePayload.settlementMethod === 'room-charge'
  if (roomCharge && (
    !billingAdapter.supportsRoomCharge || existingBill.serviceType !== SERVICE_TYPES.ROOM_SERVICE ||
    !existingBill.destination?.roomId || !existingBill.destination?.stayRef ||
    (!billingAdapter.isMock && existingBill.destination.isMockStayRef === true) ||
    settlePayload.destination?.roomId !== existingBill.destination.roomId ||
    settlePayload.destination?.stayRef !== existingBill.destination.stayRef
  )) {
    return { ok: false, store, bill: existingBill, definitiveNoSideEffect: true,
      error: 'Room charge requires a connected service and matching room and stay.' }
  }

  let rawSettleRes
  try {
    rawSettleRes = billingAdapter.settleBill({
      ...settlePayload,
      ...(cleanKey ? { idempotencyKey: cleanKey } : {}),
    })
  } catch (error) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: true,
      definitiveNoSideEffect: false,
      localSaveFailed: false,
      idempotentReplay: false,
      store,
      bill: existingBill,
      error: error instanceof Error ? error.message : 'Billing settlement callback threw an error.',
    }
  }
  const settleRes = normalizeSettleBillResponse(rawSettleRes)
  const roomChargeReference = typeof rawSettleRes?.roomChargeReference === 'string' ? rawSettleRes.roomChargeReference.trim() : ''
  if (roomCharge && settleRes.ok && (
    !roomChargeReference || rawSettleRes.roomId !== existingBill.destination.roomId ||
    rawSettleRes.stayRef !== existingBill.destination.stayRef
  )) {
    return { ok: false, store, bill: existingBill, uncertainOutcome: true,
      error: 'Room charge confirmation did not match the bill. Reconcile before retrying.' }
  }
  if (!settleRes.ok) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: Boolean(settleRes.uncertain),
      definitiveNoSideEffect: Boolean(settleRes.definitiveNoSideEffect),
      localSaveFailed: false,
      idempotentReplay: false,
      store,
      bill: existingBill,
      error: settleRes.error || 'Billing adapter rejected settlement.',
    }
  }

  const nextStore = cloneStore(store)
  const now = new Date().toISOString()
  const targetBill = nextStore.billsById[billId]
  targetBill.status = BILL_STATUSES.SETTLED
  targetBill.settledAt = now
  if (roomCharge) {
    targetBill.settlementMethod = 'room-charge'
    targetBill.roomChargeReference = roomChargeReference
  }
  targetBill.settlementIdempotencyKey = cleanKey
  targetBill.settlementPayloadIdentity = settlementPayloadIdentity

  for (const ordId of targetBill.orderIds || []) {
    const ord = nextStore.ordersById[ordId]
    if (ord) {
      ord.settlementStatus = BILL_STATUSES.SETTLED
      ord.settledAt = now
      ord.updatedAt = now
    }
  }

  if (nextStore.sessionsById[targetBill.sessionId]) {
    nextStore.sessionsById[targetBill.sessionId].updatedAt = now
  }

  // Only retires Takeaway if BOTH settled AND KOT fulfilled
  retireTakeawaySessionIfEligible(nextStore, targetBill.sessionId, now)
  for (const ordId of targetBill.orderIds || []) {
    retireLinkedTakeawayTokenIfEligible(nextStore, ordId, now)
  }

  const saved = saveOrderSessionStore(nextStore)
  if (!saved.ok) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: true,
      definitiveNoSideEffect: false,
      localSaveFailed: true,
      idempotentReplay: false,
      store,
      bill: existingBill,
      error: `External settlement succeeded for bill ${existingBill.billNumber}, but local POS state could not be saved (${saved.error}). Retry with the same settlement intent; do not generate a new key.`,
    }
  }

  return {
    ok: true,
    conflict: false,
    uncertainOutcome: false,
    definitiveNoSideEffect: false,
    localSaveFailed: false,
    idempotentReplay: false,
    store: saved.store,
    bill: saved.store.billsById[billId],
    error: '',
  }
}

function generateStableBillingIntentKey(prefix) {
  let randomPart = ''
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      randomPart = globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16)
    }
  } catch {
    randomPart = ''
  }
  if (!randomPart) {
    randomPart = `${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`
  }
  return `${prefix}_${randomPart}`
}

function createEmptyBillingIntentStore() {
  return {
    version: BILLING_INTENT_SCHEMA_VERSION,
    intentsByKey: {},
  }
}

function normalizeBillingIntentRecord(raw, expectedKey = null) {
  if (!isPlainObject(raw)) {
    return null
  }
  const intentKey = typeof raw.intentKey === 'string' ? raw.intentKey.trim() : ''
  const kind = raw.kind === 'settle' ? 'settle' : raw.kind === 'bill' ? 'bill' : ''
  const payloadIdentity =
    typeof raw.payloadIdentity === 'string' ? raw.payloadIdentity.trim() : ''
  const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId.trim() : ''
  const billId = typeof raw.billId === 'string' ? raw.billId.trim() : ''
  const validStatuses = new Set(Object.values(BILLING_INTENT_STATUSES))
  if (
    !intentKey ||
    (expectedKey !== null && intentKey !== expectedKey) ||
    !kind ||
    !payloadIdentity ||
    !sessionId ||
    !validStatuses.has(raw.status)
  ) {
    return null
  }
  if (
    !Array.isArray(raw.orderIds) ||
    !raw.orderIds.every((id) => typeof id === 'string' && id.trim().length > 0)
  ) {
    return null
  }
  const orderIds = raw.orderIds.map((id) => id.trim())
  if (kind === 'bill' && orderIds.length === 0) {
    return null
  }
  if (kind === 'settle' && !billId) {
    return null
  }
  if (
    typeof raw.subtotalPaise !== 'number' ||
    !Number.isInteger(raw.subtotalPaise) ||
    raw.subtotalPaise < 0
  ) {
    return null
  }

  let handoffPayload = null
  if (raw.handoffPayload !== undefined && raw.handoffPayload !== null) {
    if (!isPlainObject(raw.handoffPayload)) {
      return null
    }
    const hpSessionId =
      typeof raw.handoffPayload.sessionId === 'string' ? raw.handoffPayload.sessionId.trim() : ''
    const hpIdentity =
      typeof raw.handoffPayload.payloadIdentity === 'string'
        ? raw.handoffPayload.payloadIdentity.trim()
        : ''
    if (
      hpSessionId !== sessionId ||
      hpIdentity !== payloadIdentity ||
      !Array.isArray(raw.handoffPayload.orderIds) ||
      raw.handoffPayload.orderIds.length === 0
    ) {
      return null
    }
    handoffPayload = deepClonePlain(raw.handoffPayload)
  }

  let settlementPayload = null
  if (raw.settlementPayload !== undefined && raw.settlementPayload !== null) {
    if (!isPlainObject(raw.settlementPayload)) {
      return null
    }
    const spBillId =
      typeof raw.settlementPayload.billId === 'string' ? raw.settlementPayload.billId.trim() : ''
    const spIdentity =
      typeof raw.settlementPayload.payloadIdentity === 'string'
        ? raw.settlementPayload.payloadIdentity.trim()
        : ''
    if (spBillId !== billId || spIdentity !== payloadIdentity) {
      return null
    }
    settlementPayload = deepClonePlain(raw.settlementPayload)
  }

  return {
    intentKey,
    kind,
    sessionId,
    billId,
    orderIds,
    orderNumbers: Array.isArray(raw.orderNumbers)
      ? raw.orderNumbers.filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim())
      : [],
    subtotalPaise: raw.subtotalPaise,
    subtotalINR:
      typeof raw.subtotalINR === 'number' && Number.isFinite(raw.subtotalINR)
        ? raw.subtotalINR
        : fromPaise(raw.subtotalPaise),
    currency: normalizeCurrency(raw.currency),
    payloadIdentity,
    handoffPayload,
    settlementPayload,
    status: raw.status,
    externalBillId: typeof raw.externalBillId === 'string' ? raw.externalBillId.trim() : '',
    externalBillNumber:
      typeof raw.externalBillNumber === 'string' ? raw.externalBillNumber.trim() : '',
    lastError: typeof raw.lastError === 'string' ? raw.lastError : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  }
}

/**
 * Loads persisted unresolved billing/settlement intents from single-device `localStorage`.
 * Fails closed (`ok: false, store: null`) on unreadable storage, invalid JSON, schema mismatch,
 * or corrupted records; never replaces unreadable/corrupted state with an empty store.
 */
export function loadBillingIntentStore() {
  const storage = getSafeLocalStorage()
  if (!storage) {
    return {
      ok: false,
      corrupted: false,
      unreadable: true,
      store: null,
      error: 'LocalStorage is unavailable in this environment.',
    }
  }
  try {
    const raw = storage.getItem(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS)
    if (raw === null) {
      return {
        ok: true,
        corrupted: false,
        unreadable: false,
        store: createEmptyBillingIntentStore(),
        error: '',
      }
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      return {
        ok: false,
        corrupted: true,
        unreadable: false,
        store: null,
        error: 'Persisted billing intent storage is corrupted (invalid JSON).',
      }
    }
    if (
      !isPlainObject(parsed) ||
      parsed.version !== BILLING_INTENT_SCHEMA_VERSION ||
      !isPlainObject(parsed.intentsByKey)
    ) {
      return {
        ok: false,
        corrupted: true,
        unreadable: false,
        store: null,
        error: 'Persisted billing intent storage schema is invalid or unsupported.',
      }
    }
    const intentsByKey = {}
    for (const [key, entry] of Object.entries(parsed.intentsByKey)) {
      const clean = normalizeBillingIntentRecord(entry, key)
      if (!clean) {
        return {
          ok: false,
          corrupted: true,
          unreadable: false,
          store: null,
          error: `Persisted billing intent record "${key}" is corrupted or invalid.`,
        }
      }
      intentsByKey[clean.intentKey] = clean
    }
    return {
      ok: true,
      corrupted: false,
      unreadable: false,
      store: { version: BILLING_INTENT_SCHEMA_VERSION, intentsByKey },
      error: '',
    }
  } catch (error) {
    return {
      ok: false,
      corrupted: false,
      unreadable: true,
      store: null,
      error: error instanceof Error ? error.message : 'Failed to load billing intent state.',
    }
  }
}

export function saveBillingIntentStore(intentStore) {
  if (browserOrdersWriteIsUnlocked()) return { ok: false, store: intentStore, error: ORDERS_WRITE_LOCK_ERROR }
  const storage = getSafeLocalStorage()
  if (!storage) {
    return {
      ok: false,
      store: intentStore,
      error: 'LocalStorage is unavailable in this environment.',
    }
  }
  if (!isPlainObject(intentStore) || !isPlainObject(intentStore.intentsByKey)) {
    return {
      ok: false,
      store: intentStore,
      error: 'Cannot persist invalid billing intent store.',
    }
  }
  try {
    const clean = {
      version: BILLING_INTENT_SCHEMA_VERSION,
      intentsByKey: deepClonePlain(intentStore.intentsByKey),
    }
    storage.setItem(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS, JSON.stringify(clean))
    return { ok: true, store: clean, error: '' }
  } catch (error) {
    return {
      ok: false,
      store: intentStore,
      error: error instanceof Error ? error.message : 'Failed to persist billing intent.',
    }
  }
}

/**
 * Removes any persisted intents whose outcome is already durably recorded in `orderStore`.
 * Fails closed (`ok: false`) on storage read/parse/schema/record corruption or write failure.
 */
export function reconcileBillingIntentsWithStore(orderStore) {
  const loaded = loadBillingIntentStore()
  if (!loaded.ok || !loaded.store) {
    return {
      ok: false,
      corrupted: Boolean(loaded.corrupted),
      unreadable: Boolean(loaded.unreadable),
      saveFailed: false,
      store: null,
      intentsByKey: {},
      error: loaded.error || 'Failed to load persisted billing intents.',
    }
  }
  if (!isPlainObject(orderStore) || !isPlainObject(orderStore.billsById)) {
    return {
      ok: false,
      corrupted: false,
      unreadable: false,
      saveFailed: false,
      store: null,
      intentsByKey: {},
      error: 'Order store is unavailable for billing intent reconciliation.',
    }
  }
  const billsById = orderStore.billsById
  const billsList = Object.values(billsById)
  const nextIntents = {}
  let changed = false

  for (const [key, intent] of Object.entries(loaded.store.intentsByKey)) {
    if (intent.kind === 'bill') {
      const alreadyPersisted = billsList.some(
        (b) => b && b.idempotencyKey === intent.intentKey && b.sessionId === intent.sessionId,
      )
      if (alreadyPersisted) {
        changed = true
        continue
      }
    } else if (intent.kind === 'settle') {
      const bill = billsById[intent.billId]
      if (
        bill &&
        bill.status === BILL_STATUSES.SETTLED &&
        bill.settlementIdempotencyKey === intent.intentKey
      ) {
        changed = true
        continue
      }
    }
    nextIntents[key] = intent
  }

  const nextStore = { version: BILLING_INTENT_SCHEMA_VERSION, intentsByKey: nextIntents }
  if (changed) {
    const saved = saveBillingIntentStore(nextStore)
    if (!saved.ok) {
      return {
        ok: false,
        corrupted: false,
        unreadable: false,
        saveFailed: true,
        store: loaded.store,
        intentsByKey: loaded.store.intentsByKey,
        error: `Failed to persist reconciled billing intent state: ${saved.error}`,
      }
    }
  }
  return {
    ok: true,
    corrupted: false,
    unreadable: false,
    saveFailed: false,
    store: nextStore,
    intentsByKey: nextStore.intentsByKey,
    error: '',
  }
}

function updatePersistedIntentStatus(intentKey, updates) {
  const loaded = loadBillingIntentStore()
  if (!loaded.ok || !loaded.store) {
    return {
      ok: false,
      store: null,
      error: loaded.error || 'Failed to read billing intent store for status update.',
    }
  }
  const existing = loaded.store.intentsByKey[intentKey]
  if (!existing) {
    return {
      ok: false,
      store: loaded.store,
      error: `Billing intent "${intentKey}" could not be found.`,
    }
  }

  const { definitiveNoSideEffect, ...cleanUpdates } = updates || {}
  let resolvedStatus = cleanUpdates.status || existing.status
  // Never downgrade prior uncertainty (or known external bill creation) on ambiguous responses
  if (
    resolvedStatus === BILLING_INTENT_STATUSES.REJECTED_CLEAN &&
    (Boolean(existing.externalBillId) ||
      (existing.status === BILLING_INTENT_STATUSES.UNCERTAIN && definitiveNoSideEffect !== true))
  ) {
    resolvedStatus = BILLING_INTENT_STATUSES.UNCERTAIN
  }

  const nextStore = {
    version: BILLING_INTENT_SCHEMA_VERSION,
    intentsByKey: {
      ...loaded.store.intentsByKey,
      [intentKey]: {
        ...existing,
        ...cleanUpdates,
        status: resolvedStatus,
        externalBillId: cleanUpdates.externalBillId || existing.externalBillId || '',
        externalBillNumber:
          cleanUpdates.externalBillNumber || existing.externalBillNumber || '',
        updatedAt: new Date().toISOString(),
      },
    },
  }
  return saveBillingIntentStore(nextStore)
}

function clearPersistedIntent(intentKey) {
  const loaded = loadBillingIntentStore()
  if (!loaded.ok || !loaded.store) {
    return {
      ok: false,
      store: null,
      error: loaded.error || 'Failed to read billing intent store before clearing intent.',
    }
  }
  if (!loaded.store.intentsByKey[intentKey]) {
    return { ok: true, store: loaded.store, error: '' }
  }
  const nextIntents = { ...loaded.store.intentsByKey }
  delete nextIntents[intentKey]
  return saveBillingIntentStore({
    version: BILLING_INTENT_SCHEMA_VERSION,
    intentsByKey: nextIntents,
  })
}

function normalizeExplicitOrderIds(orderIds) {
  if (!Array.isArray(orderIds)) {
    return null
  }
  return Array.from(
    new Set(
      orderIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()),
    ),
  ).sort()
}

function sameSortedOrderIds(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) {
    return false
  }
  const sortedA = [...new Set(a)].sort()
  const sortedB = [...new Set(b)].sort()
  return sortedA.length === sortedB.length && sortedA.every((id, idx) => id === sortedB[idx])
}

function validateAndPrepareBillingRetry(store, targetIntent, explicitSessionId, explicitOrderIds) {
  if (explicitSessionId && targetIntent.sessionId !== explicitSessionId) {
    return {
      ok: false,
      conflict: true,
      storageError: false,
      targetIntegrityError: false,
      reused: false,
      isRetry: false,
      intent: targetIntent,
      validation: null,
      retryHandoffPayload: null,
      error: `Billing intent "${targetIntent.intentKey}" belongs to session ${targetIntent.sessionId}, not ${explicitSessionId}.`,
    }
  }
  if (explicitOrderIds !== null && !sameSortedOrderIds(explicitOrderIds, targetIntent.orderIds)) {
    return {
      ok: false,
      conflict: true,
      storageError: false,
      targetIntegrityError: false,
      reused: false,
      isRetry: false,
      intent: targetIntent,
      validation: null,
      retryHandoffPayload: null,
      error: `An unresolved billing intent (${targetIntent.intentKey}) already exists for different orders (${targetIntent.orderIds.join(', ')}). Retry that original intent before creating a new request.`,
    }
  }

  const targetValidation = validateBillingSelection(store, {
    sessionId: targetIntent.sessionId,
    orderIds: targetIntent.orderIds,
    allowUnbilledSubsetForRetry: true,
  })
  if (!targetValidation.ok) {
    return {
      ok: false,
      conflict: true,
      storageError: false,
      targetIntegrityError: true,
      reused: false,
      isRetry: false,
      intent: targetIntent,
      validation: targetValidation,
      retryHandoffPayload: null,
      error: `Cannot retry unresolved billing intent (${targetIntent.intentKey}) because target integrity changed: ${targetValidation.error}`,
    }
  }

  if (
    !isBillingPayloadIdentityMatch(targetIntent.payloadIdentity, targetValidation.handoffPayload)
  ) {
    return {
      ok: false,
      conflict: true,
      storageError: false,
      targetIntegrityError: true,
      reused: false,
      isRetry: false,
      intent: targetIntent,
      validation: targetValidation,
      retryHandoffPayload: null,
      error: `Cannot retry unresolved billing intent (${targetIntent.intentKey}) because target order amounts, items, destination, or routing diverged from the original handoff payload. Reconcile manually.`,
    }
  }

  // Use immutable persisted handoffPayload when available; for unresolved legacy intents,
  // build from validated state while preserving exact legacy payloadIdentity.
  const retryHandoffPayload = targetIntent.handoffPayload
    ? deepClonePlain(targetIntent.handoffPayload)
    : {
        ...deepClonePlain(targetValidation.handoffPayload),
        payloadIdentity: targetIntent.payloadIdentity,
      }

  return {
    ok: true,
    conflict: false,
    storageError: false,
    targetIntegrityError: false,
    reused: true,
    isRetry: true,
    intent: targetIntent,
    validation: targetValidation,
    retryHandoffPayload,
    error: '',
  }
}

/**
 * Resolves or creates a persisted stable billing intent key for a validated selection.
 * Reuses the exact original key and immutable handoff payload across retries/reloads,
 * even if new confirmed Dine-In rounds appear, while keeping strict grouping for NEW intents.
 */
export function resolveBillingRequestIntent(store, { sessionId, orderIds, intentKey } = {}) {
  const reconciled = reconcileBillingIntentsWithStore(store)
  if (!reconciled.ok || !reconciled.store) {
    return {
      ok: false,
      conflict: false,
      storageError: true,
      corrupted: Boolean(reconciled.corrupted),
      reused: false,
      isRetry: false,
      intent: null,
      validation: null,
      retryHandoffPayload: null,
      error: reconciled.error || 'Unable to read persisted billing intents.',
    }
  }

  const intentStore = reconciled.store
  const cleanSessionId =
    typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : ''
  const cleanIntentKey =
    typeof intentKey === 'string' && intentKey.trim() ? intentKey.trim() : ''
  const explicitOrderIds = normalizeExplicitOrderIds(orderIds)

  if (cleanIntentKey) {
    const targetIntent = intentStore.intentsByKey[cleanIntentKey]
    if (!targetIntent || targetIntent.kind !== 'bill') {
      const alreadyRecordedBill = Object.values(store?.billsById || {}).find(
        (b) => b && b.idempotencyKey === cleanIntentKey,
      )
      if (alreadyRecordedBill) {
        return {
          ok: true,
          conflict: false,
          storageError: false,
          reused: true,
          isRetry: false,
          alreadyRecordedBill,
          intent: null,
          validation: null,
          retryHandoffPayload: null,
          error: '',
        }
      }
      return {
        ok: false,
        conflict: false,
        storageError: false,
        reused: false,
        isRetry: false,
        intent: null,
        validation: null,
        retryHandoffPayload: null,
        error: `Billing intent "${cleanIntentKey}" could not be found.`,
      }
    }
    return validateAndPrepareBillingRetry(store, targetIntent, cleanSessionId, explicitOrderIds)
  }

  const allBillIntents = Object.values(intentStore.intentsByKey).filter(
    (item) => item.kind === 'bill',
  )
  const unresolvedBillIntents = allBillIntents.filter(
    (item) => item.status !== BILLING_INTENT_STATUSES.REJECTED_CLEAN,
  )

  if (explicitOrderIds !== null && explicitOrderIds.length > 0) {
    const matchingUnresolved = unresolvedBillIntents.find(
      (item) =>
        (!cleanSessionId || item.sessionId === cleanSessionId) &&
        sameSortedOrderIds(item.orderIds, explicitOrderIds),
    )
    if (matchingUnresolved) {
      return validateAndPrepareBillingRetry(
        store,
        matchingUnresolved,
        cleanSessionId,
        explicitOrderIds,
      )
    }

    const selectedSet = new Set(explicitOrderIds)
    const overlappingUnresolved = unresolvedBillIntents.find(
      (item) =>
        (!cleanSessionId || item.sessionId === cleanSessionId) &&
        item.orderIds.some((id) => selectedSet.has(id)),
    )
    if (overlappingUnresolved) {
      return {
        ok: false,
        conflict: true,
        storageError: false,
        reused: false,
        isRetry: false,
        intent: overlappingUnresolved,
        validation: null,
        retryHandoffPayload: null,
        error: `An unresolved billing intent (${overlappingUnresolved.intentKey}) already exists for overlapping order(s) with a different selection. Retry or resolve that intent before creating a new billing request.`,
      }
    }
  }

  const validation = validateBillingSelection(store, { sessionId, orderIds })
  if (!validation.ok) {
    return {
      ok: false,
      conflict: false,
      storageError: false,
      reused: false,
      isRetry: false,
      intent: null,
      validation,
      retryHandoffPayload: null,
      error: validation.error,
    }
  }

  const { handoffPayload } = validation
  const canonicalOrderIds = [...handoffPayload.orderIds].sort()
  const intents = allBillIntents.filter((item) => item.sessionId === handoffPayload.sessionId)

  const exactUnresolved = intents.find(
    (item) =>
      item.status !== BILLING_INTENT_STATUSES.REJECTED_CLEAN &&
      isBillingPayloadIdentityMatch(item.payloadIdentity, handoffPayload),
  )
  if (exactUnresolved) {
    return validateAndPrepareBillingRetry(
      store,
      exactUnresolved,
      handoffPayload.sessionId,
      canonicalOrderIds,
    )
  }

  const selectedSet = new Set(canonicalOrderIds)
  const overlappingUnresolved = intents.find(
    (item) =>
      item.status !== BILLING_INTENT_STATUSES.REJECTED_CLEAN &&
      item.orderIds.some((id) => selectedSet.has(id)),
  )
  if (overlappingUnresolved) {
    return {
      ok: false,
      conflict: true,
      storageError: false,
      reused: false,
      isRetry: false,
      intent: overlappingUnresolved,
      validation,
      retryHandoffPayload: null,
      error: `An unresolved billing intent (${overlappingUnresolved.intentKey}) already exists for overlapping order(s) with a different selection. Retry or resolve that intent before creating a new billing request.`,
    }
  }

  // Cleanly supersede any prior definitive no-side-effect rejected intents for overlapping orders
  const nextIntentsByKey = { ...intentStore.intentsByKey }
  for (const item of intents) {
    if (
      item.status === BILLING_INTENT_STATUSES.REJECTED_CLEAN &&
      item.orderIds.some((id) => selectedSet.has(id))
    ) {
      delete nextIntentsByKey[item.intentKey]
    }
  }

  const now = new Date().toISOString()
  let newKey
  do {
    newKey = generateStableBillingIntentKey('bill_intent')
  } while (nextIntentsByKey[newKey])

  const intent = {
    intentKey: newKey,
    kind: 'bill',
    sessionId: handoffPayload.sessionId,
    billId: '',
    orderIds: canonicalOrderIds,
    orderNumbers: [...handoffPayload.orderNumbers],
    subtotalPaise: handoffPayload.subtotalPaise,
    subtotalINR: handoffPayload.subtotalINR,
    currency: normalizeCurrency(handoffPayload.currency),
    payloadIdentity: handoffPayload.payloadIdentity,
    handoffPayload: deepClonePlain(handoffPayload),
    settlementPayload: null,
    status: BILLING_INTENT_STATUSES.PENDING,
    externalBillId: '',
    externalBillNumber: '',
    lastError: '',
    createdAt: now,
    updatedAt: now,
  }
  nextIntentsByKey[newKey] = intent
  const saved = saveBillingIntentStore({
    version: BILLING_INTENT_SCHEMA_VERSION,
    intentsByKey: nextIntentsByKey,
  })
  if (!saved.ok) {
    return {
      ok: false,
      conflict: false,
      storageError: true,
      reused: false,
      isRetry: false,
      intent: null,
      validation,
      retryHandoffPayload: null,
      error: `Unable to persist billing intent before external handoff: ${saved.error}`,
    }
  }

  return {
    ok: true,
    conflict: false,
    storageError: false,
    reused: false,
    isRetry: false,
    intent,
    validation,
    retryHandoffPayload: null,
    error: '',
  }
}

/**
 * Resolves or creates a persisted stable settlement intent key for an unsettled bill.
 */
export function resolveSettlementRequestIntent(store, billId, { intentKey, settlementMethod } = {}) {
  const reconciled = reconcileBillingIntentsWithStore(store)
  if (!reconciled.ok || !reconciled.store) {
    return {
      ok: false,
      conflict: false,
      storageError: true,
      corrupted: Boolean(reconciled.corrupted),
      reused: false,
      isRetry: false,
      intent: null,
      retrySettlementPayload: null,
      error: reconciled.error || 'Unable to read persisted settlement intents.',
    }
  }

  const intentStore = reconciled.store
  const cleanIntentKey =
    typeof intentKey === 'string' && intentKey.trim() ? intentKey.trim() : ''

  const existingBill = store?.billsById?.[billId] || null
  if (!existingBill) {
    const existingIntent = cleanIntentKey ? intentStore.intentsByKey[cleanIntentKey] : null
    return {
      ok: false,
      conflict: Boolean(existingIntent),
      storageError: false,
      targetIntegrityError: Boolean(existingIntent),
      reused: false,
      isRetry: false,
      intent: existingIntent || null,
      retrySettlementPayload: null,
      error: 'Bill record could not be found.',
    }
  }
  if (existingBill.status === BILL_STATUSES.SETTLED) {
    if (cleanIntentKey && existingBill.settlementIdempotencyKey === cleanIntentKey) {
      return {
        ok: true,
        conflict: false,
        storageError: false,
        reused: true,
        isRetry: false,
        alreadySettledBill: existingBill,
        intent: null,
        retrySettlementPayload: null,
        error: '',
      }
    }
    return {
      ok: false,
      conflict: false,
      storageError: false,
      reused: false,
      isRetry: false,
      intent: null,
      retrySettlementPayload: null,
      error: `Bill ${existingBill.billNumber} is already settled.`,
    }
  }

  const payloadIdentity = buildSettlementPayloadIdentity(existingBill)
  const intents = Object.values(intentStore.intentsByKey).filter(
    (item) => item.kind === 'settle' && item.billId === billId,
  )

  const targetMatch = cleanIntentKey
    ? intentStore.intentsByKey[cleanIntentKey]
    : intents.find(
        (item) =>
          item.status !== BILLING_INTENT_STATUSES.REJECTED_CLEAN &&
          isSettlementPayloadIdentityMatch(item.payloadIdentity, existingBill),
      )

  if (cleanIntentKey && (!targetMatch || targetMatch.kind !== 'settle' || targetMatch.billId !== billId)) {
    return {
      ok: false,
      conflict: Boolean(targetMatch),
      storageError: false,
      reused: false,
      isRetry: false,
      intent: targetMatch || null,
      retrySettlementPayload: null,
      error: `Settlement intent "${cleanIntentKey}" does not match bill ${existingBill.billNumber}.`,
    }
  }

  if (targetMatch && targetMatch.status !== BILLING_INTENT_STATUSES.REJECTED_CLEAN) {
    if (settlementMethod && settlementMethod !== (targetMatch.settlementPayload?.settlementMethod || 'payment')) {
      return { ok: false, conflict: true, intent: targetMatch,
        error: 'Retry the original settlement method before selecting another method.' }
    }
    if (!isSettlementPayloadIdentityMatch(targetMatch.payloadIdentity, existingBill)) {
      return {
        ok: false,
        conflict: true,
        storageError: false,
        targetIntegrityError: true,
        reused: false,
        isRetry: false,
        intent: targetMatch,
        retrySettlementPayload: null,
        error: `Cannot retry unresolved settlement intent (${targetMatch.intentKey}) because bill ${existingBill.billNumber} details diverged. Reconcile manually.`,
      }
    }
    const retrySettlementPayload = targetMatch.settlementPayload
      ? deepClonePlain(targetMatch.settlementPayload)
      : {
          contractVersion: BILLING_HANDOFF_CONTRACT_VERSION,
          billId: existingBill.billId,
          billNumber: existingBill.billNumber,
          sessionId: existingBill.sessionId,
          serviceType: existingBill.serviceType,
          destinationSummary: existingBill.destinationSummary || '',
          destination: isPlainObject(existingBill.destination)
            ? { ...existingBill.destination }
            : {},
          orderIds: [...(existingBill.orderIds || [])],
          orderNumbers: Array.isArray(existingBill.orderNumbers)
            ? [...existingBill.orderNumbers]
            : [],
          subtotalPaise: existingBill.subtotalPaise,
          subtotalINR: existingBill.subtotalINR,
          currency: normalizeCurrency(existingBill.currency),
          payloadIdentity: targetMatch.payloadIdentity,
        }
    return {
      ok: true,
      conflict: false,
      storageError: false,
      reused: true,
      isRetry: true,
      intent: targetMatch,
      retrySettlementPayload,
      error: '',
    }
  }

  const conflicting = intents.find(
    (item) => item.status !== BILLING_INTENT_STATUSES.REJECTED_CLEAN,
  )
  if (conflicting) {
    return {
      ok: false,
      conflict: true,
      storageError: false,
      reused: false,
      isRetry: false,
      intent: conflicting,
      retrySettlementPayload: null,
      error: `An unresolved settlement intent (${conflicting.intentKey}) already exists for bill ${existingBill.billNumber} with a different payload.`,
    }
  }

  const nextIntentsByKey = { ...intentStore.intentsByKey }
  for (const item of intents) {
    if (item.status === BILLING_INTENT_STATUSES.REJECTED_CLEAN) {
      delete nextIntentsByKey[item.intentKey]
    }
  }

  const settlementPayload = {
    contractVersion: BILLING_HANDOFF_CONTRACT_VERSION,
    billId: existingBill.billId,
    billNumber: existingBill.billNumber,
    sessionId: existingBill.sessionId,
    serviceType: existingBill.serviceType,
    destinationSummary: existingBill.destinationSummary || '',
    destination: isPlainObject(existingBill.destination) ? { ...existingBill.destination } : {},
    orderIds: [...(existingBill.orderIds || [])],
    orderNumbers: Array.isArray(existingBill.orderNumbers) ? [...existingBill.orderNumbers] : [],
    subtotalPaise: existingBill.subtotalPaise,
    subtotalINR: existingBill.subtotalINR,
    currency: normalizeCurrency(existingBill.currency),
    payloadIdentity,
    ...(settlementMethod === 'room-charge' ? { settlementMethod } : {}),
  }

  const now = new Date().toISOString()
  let newKey
  do {
    newKey = generateStableBillingIntentKey('settle_intent')
  } while (nextIntentsByKey[newKey])

  const intent = {
    intentKey: newKey,
    kind: 'settle',
    sessionId: existingBill.sessionId,
    billId: existingBill.billId,
    orderIds: [...(existingBill.orderIds || [])].sort(),
    orderNumbers: Array.isArray(existingBill.orderNumbers) ? [...existingBill.orderNumbers] : [],
    subtotalPaise: existingBill.subtotalPaise,
    subtotalINR: existingBill.subtotalINR,
    currency: normalizeCurrency(existingBill.currency),
    payloadIdentity,
    handoffPayload: null,
    settlementPayload: deepClonePlain(settlementPayload),
    status: BILLING_INTENT_STATUSES.PENDING,
    externalBillId: '',
    externalBillNumber: '',
    lastError: '',
    createdAt: now,
    updatedAt: now,
  }
  nextIntentsByKey[newKey] = intent
  const saved = saveBillingIntentStore({
    version: BILLING_INTENT_SCHEMA_VERSION,
    intentsByKey: nextIntentsByKey,
  })
  if (!saved.ok) {
    return {
      ok: false,
      conflict: false,
      storageError: true,
      reused: false,
      isRetry: false,
      intent: null,
      retrySettlementPayload: null,
      error: `Unable to persist settlement intent before external settlement: ${saved.error}`,
    }
  }

  return {
    ok: true,
    conflict: false,
    storageError: false,
    reused: false,
    isRetry: false,
    intent,
    retrySettlementPayload: null,
    error: '',
  }
}

/**
 * UI-grade billing execution coordinator:
 * Persists a stable intent key and immutable handoff payload before calling the external adapter,
 * reuses the exact same key & payload on retry/reload after uncertain outcomes or local save failures
 * (even if new Dine-In rounds appear), and clears the intent once durable local persistence succeeds.
 */
export function executeBillingIntent(
  store,
  { sessionId, orderIds, intentKey, billingAdapter, permissionAdapter } = {},
) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.REQUEST_BILLING,
    'send orders to billing',
  )
  const writeError = perm.ok ? getOrderStoreWriteError(store) : perm.error
  if (writeError) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: false,
      localSaveFailed: false,
      idempotentReplay: false,
      reusedIntent: false,
      intentKey: '',
      store,
      bill: null,
      handoffPayload: null,
      error: writeError,
    }
  }

  if (!billingAdapter || !billingAdapter.isConnected) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: false,
      localSaveFailed: false,
      idempotentReplay: false,
      reusedIntent: false,
      intentKey: '',
      store,
      bill: null,
      handoffPayload: null,
      error: billingAdapter?.notice || 'Billing handoff adapter is not connected.',
    }
  }

  const intentRes = resolveBillingRequestIntent(store, { sessionId, orderIds, intentKey })
  if (!intentRes.ok) {
    return {
      ok: false,
      conflict: Boolean(intentRes.conflict),
      storageError: Boolean(intentRes.storageError),
      corrupted: Boolean(intentRes.corrupted),
      targetIntegrityError: Boolean(intentRes.targetIntegrityError),
      uncertainOutcome: intentRes.intent?.status === BILLING_INTENT_STATUSES.UNCERTAIN,
      localSaveFailed: false,
      idempotentReplay: false,
      reusedIntent: false,
      intentKey: intentRes.intent?.intentKey || '',
      store,
      bill: null,
      handoffPayload: null,
      error: intentRes.error,
    }
  }

  if (intentRes.alreadyRecordedBill) {
    return {
      ok: true,
      conflict: false,
      uncertainOutcome: false,
      localSaveFailed: false,
      idempotentReplay: true,
      reusedIntent: true,
      intentKey: intentRes.alreadyRecordedBill.idempotencyKey || '',
      store,
      bill: intentRes.alreadyRecordedBill,
      handoffPayload: null,
      error: '',
    }
  }

  const { intent, reused, isRetry, validation, retryHandoffPayload } = intentRes
  const result = requestOrderBilling(store, {
    sessionId: validation.handoffPayload.sessionId,
    orderIds: validation.handoffPayload.orderIds,
    idempotencyKey: intent.intentKey,
    billingAdapter,
    permissionAdapter,
    allowUnbilledSubsetForRetry: Boolean(isRetry),
    handoffPayloadOverride: retryHandoffPayload,
  })

  if (result.ok) {
    const cleared = clearPersistedIntent(intent.intentKey)
    return {
      ...result,
      intentKey: intent.intentKey,
      reusedIntent: reused,
      ...(cleared.ok ? {} : { intentCleanupWarning: cleared.error }),
    }
  }

  const shouldMarkRejectedClean =
    !result.uncertainOutcome &&
    result.definitiveNoSideEffect === true &&
    !intent.externalBillId &&
    intent.status !== BILLING_INTENT_STATUSES.UNCERTAIN

  const statusUpdate = updatePersistedIntentStatus(intent.intentKey, {
    status: shouldMarkRejectedClean
      ? BILLING_INTENT_STATUSES.REJECTED_CLEAN
      : BILLING_INTENT_STATUSES.UNCERTAIN,
    definitiveNoSideEffect: shouldMarkRejectedClean,
    externalBillId: result.externalBillId || intent.externalBillId || '',
    externalBillNumber: result.externalBillNumber || intent.externalBillNumber || '',
    lastError: result.error || '',
  })

  return {
    ...result,
    uncertainOutcome: shouldMarkRejectedClean ? false : true,
    intentKey: intent.intentKey,
    reusedIntent: reused,
    ...(statusUpdate.ok ? {} : { intentPersistenceError: statusUpdate.error }),
  }
}

/**
 * UI-grade settlement execution coordinator:
 * Persists a stable settlement intent key and immutable bill snapshot before calling the
 * external adapter, reuses the exact same key on retry/reload after uncertain outcomes or
 * local save failures, and clears the intent once durable local persistence succeeds.
 */
export function executeSettlementIntent(
  store,
  { billId, intentKey, billingAdapter, permissionAdapter, settlementMethod } = {},
) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.SETTLE_BILLING,
    'record bill settlement',
  )
  const writeError = perm.ok ? getOrderStoreWriteError(store) : perm.error
  if (writeError) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: false,
      localSaveFailed: false,
      idempotentReplay: false,
      reusedIntent: false,
      intentKey: '',
      store,
      bill: null,
      error: writeError,
    }
  }

  if (!billingAdapter || !billingAdapter.isConnected) {
    return {
      ok: false,
      conflict: false,
      uncertainOutcome: false,
      localSaveFailed: false,
      idempotentReplay: false,
      reusedIntent: false,
      intentKey: '',
      store,
      bill: store?.billsById?.[billId] || null,
      error: billingAdapter?.notice || 'Billing adapter is not connected.',
    }
  }

  if (settlementMethod === 'room-charge' && !billingAdapter.supportsRoomCharge) {
    return { ok: false, store, bill: store?.billsById?.[billId] || null,
      error: 'Room charge service is unavailable.' }
  }
  const intentRes = resolveSettlementRequestIntent(store, billId, { intentKey, settlementMethod })
  if (!intentRes.ok) {
    return {
      ok: false,
      conflict: Boolean(intentRes.conflict),
      storageError: Boolean(intentRes.storageError),
      corrupted: Boolean(intentRes.corrupted),
      targetIntegrityError: Boolean(intentRes.targetIntegrityError),
      uncertainOutcome: intentRes.intent?.status === BILLING_INTENT_STATUSES.UNCERTAIN,
      localSaveFailed: false,
      idempotentReplay: false,
      reusedIntent: false,
      intentKey: intentRes.intent?.intentKey || '',
      store,
      bill: store?.billsById?.[billId] || null,
      error: intentRes.error,
    }
  }

  if (intentRes.alreadySettledBill) {
    return {
      ok: true,
      conflict: false,
      uncertainOutcome: false,
      localSaveFailed: false,
      idempotentReplay: true,
      reusedIntent: true,
      intentKey: intentRes.alreadySettledBill.settlementIdempotencyKey || '',
      store,
      bill: intentRes.alreadySettledBill,
      error: '',
    }
  }

  const { intent, reused, isRetry, retrySettlementPayload } = intentRes
  const result = settleOrderBill(store, {
    billId,
    idempotencyKey: intent.intentKey,
    billingAdapter,
    permissionAdapter,
    settlementPayloadOverride: retrySettlementPayload || intent.settlementPayload,
    allowRetryTargetValidation: Boolean(isRetry),
  })

  if (result.ok) {
    const cleared = clearPersistedIntent(intent.intentKey)
    return {
      ...result,
      intentKey: intent.intentKey,
      reusedIntent: reused,
      ...(cleared.ok ? {} : { intentCleanupWarning: cleared.error }),
    }
  }

  const shouldMarkRejectedClean =
    !result.uncertainOutcome &&
    result.definitiveNoSideEffect === true &&
    intent.status !== BILLING_INTENT_STATUSES.UNCERTAIN

  const statusUpdate = updatePersistedIntentStatus(intent.intentKey, {
    status: shouldMarkRejectedClean
      ? BILLING_INTENT_STATUSES.REJECTED_CLEAN
      : BILLING_INTENT_STATUSES.UNCERTAIN,
    definitiveNoSideEffect: shouldMarkRejectedClean,
    lastError: result.error || '',
  })

  return {
    ...result,
    uncertainOutcome: shouldMarkRejectedClean ? false : true,
    intentKey: intent.intentKey,
    reusedIntent: reused,
    ...(statusUpdate.ok ? {} : { intentPersistenceError: statusUpdate.error }),
  }
}
