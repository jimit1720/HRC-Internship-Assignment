import {
  acknowledgeCartChanges,
  addItemToCart,
  CART_SCHEMA_VERSION,
  clearCart,
  decrementCartItem,
  fromPaise,
  incrementCartItem,
  loadCart,
  normalizeCartLines,
  reconcileCartWithCatalog,
  removeCartItem,
  removeUnavailableCartItems,
  toPaise,
  updateCartItemNote,
  updateCartItemQuantity,
} from './cartService.js'
import {
  guardOrderPermission,
  hasOrderPermission,
  ORDERS_PERMISSIONS,
} from './ordersPermissionAdapter.js'
import {
  associateTableParty,
  canManagePreviewOccupancy,
  copyTableOccupancy,
  getTableOccupancy,
  isCurrentTableParty,
  TABLE_STATUS,
} from './tableOccupancy.js'
import {
  MAX_DINE_IN_GUEST_COUNT,
  SERVICE_TYPES,
  TAKEAWAY_PICKUP_PREFERENCES,
  isValidServiceType,
} from './serviceSelectionService.js'
import {
  browserOrdersWriteIsUnlocked,
  isOrdersBrowser,
  ORDERS_WRITE_LOCK_ERROR,
  STALE_ORDERS_ERROR,
} from './ordersWriteLock.js'

/**
 * Separate LocalStorage key for POS sessions, draft orders, retired takeaway tokens,
 * and order-scoped editable carts.
 */
export const ORDER_SESSION_STORAGE_KEYS = Object.freeze({
  STORE: 'hrc_orders_pos_state',
  BILLING_INTENTS: 'hrc_orders_billing_intents',
})

export const ORDER_SESSION_SCHEMA_VERSION = 2
const loadedSnapshots = new WeakMap()

export function sameOrderStoreSnapshot(first, second) {
  return loadedSnapshots.has(first) && loadedSnapshots.has(second) &&
    loadedSnapshots.get(first) === loadedSnapshots.get(second)
}

export function sameOrderRecord(first, second, orderId) {
  const normalize = (store) =>
    normalizePersistedOrder(store?.ordersById?.[orderId], { recoveredCount: 0 })
  return JSON.stringify(normalize(first)) === JSON.stringify(normalize(second))
}

export function getOrderStoreWriteError(store) {
  if (!isOrdersBrowser()) return ''
  if (browserOrdersWriteIsUnlocked()) return ORDERS_WRITE_LOCK_ERROR
  try {
    const raw = getSafeLocalStorage()?.getItem(ORDER_SESSION_STORAGE_KEYS.STORE)
    if (!loadedSnapshots.has(store) || loadedSnapshots.get(store) !== raw) return STALE_ORDERS_ERROR
    return ''
  } catch {
    return ORDERS_WRITE_LOCK_ERROR
  }
}

/**
 * Order lifecycle statuses:
 * - `draft`: editable cart & service details, not yet sent to kitchen
 * - `open`: confirmed and sent to kitchen with immutable snapshot & unique initial KOT
 * - `billed`: locked by billing handoff (`billId` assigned)
 * - `cancelled`: cancelled draft or unbilled order
 */
export const ORDER_STATUSES = Object.freeze({
  DRAFT: 'draft',
  OPEN: 'open',
  BILLED: 'billed',
  CANCELLED: 'cancelled',
  DECLINED: 'declined',
})

export const KOT_STATUSES = Object.freeze({
  PENDING: 'pending',
  PREPARING: 'preparing',
  READY: 'ready',
  FULFILLED: 'fulfilled',
  CANCELLED: 'cancelled',
  DECLINED: 'declined',
})

export const ALLOWED_KOT_TRANSITIONS = Object.freeze({
  [KOT_STATUSES.PENDING]: Object.freeze([KOT_STATUSES.PREPARING]),
  [KOT_STATUSES.PREPARING]: Object.freeze([KOT_STATUSES.READY]),
  [KOT_STATUSES.READY]: Object.freeze([KOT_STATUSES.FULFILLED]),
  [KOT_STATUSES.FULFILLED]: Object.freeze([]),
  [KOT_STATUSES.CANCELLED]: Object.freeze([]),
})

export const BILL_STATUSES = Object.freeze({
  UNSETTLED: 'unsettled',
  SETTLED: 'settled',
})

export const SESSION_STATUSES = Object.freeze({
  ACTIVE: 'active',
  CLOSED: 'closed',
})

export const KITCHEN_FILTER_STATUSES = Object.freeze({
  ALL: 'all',
  NONE: 'none',
  PENDING: KOT_STATUSES.PENDING,
  PREPARING: KOT_STATUSES.PREPARING,
  READY: KOT_STATUSES.READY,
  FULFILLED: KOT_STATUSES.FULFILLED,
  CANCELLED: KOT_STATUSES.CANCELLED,
})

export const BILLING_FILTER_STATES = Object.freeze({
  ALL: 'all',
  UNBILLED: 'unbilled',
  UNSETTLED: 'unsettled',
  SETTLED: 'settled',
  NOT_APPLICABLE: 'not-applicable',
})

export const FULFILLMENT_METHODS = Object.freeze({
  TABLE_SERVICE: 'table-service',
  TABLE_LINKED_TAKEAWAY: 'table-linked-takeaway',
  COUNTER_TAKEAWAY: 'counter-takeaway',
  ROOM_DELIVERY: 'room-delivery',
})

export const KOT_AMENDMENT_NOTICE = 'Same ticket — no re-preparation'

export const CANCELLATION_TYPES = Object.freeze({
  DRAFT_DISCARD: 'draft-discard',
  CONFIRMED_CANCEL: 'confirmed-cancel',
})

export const DRAFT_DISCARD_DEFAULT_REASON = 'Discarded before submission'
export const MAX_CANCEL_REASON_LENGTH = 240

const VALID_ORDER_STATUS_SET = new Set(Object.values(ORDER_STATUSES))
const VALID_KOT_STATUS_SET = new Set(Object.values(KOT_STATUSES))
const VALID_BILL_STATUS_SET = new Set(Object.values(BILL_STATUSES))
const VALID_SESSION_STATUS_SET = new Set(Object.values(SESSION_STATUSES))
const VALID_PICKUP_PREFERENCE_SET = new Set(Object.values(TAKEAWAY_PICKUP_PREFERENCES))
const VALID_CANCELLATION_TYPE_SET = new Set(Object.values(CANCELLATION_TYPES))

const MAX_GUEST_NAME_LENGTH = 80
const MAX_INSTRUCTIONS_LENGTH = 240
const MAX_STAY_REF_LENGTH = 40

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function getSafeLocalStorage() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null
    }
    return window.localStorage
  } catch {
    return null
  }
}

/**
 * Normalizes a takeaway pickup token to uppercase trimmed format.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeTakeawayToken(raw) {
  if (typeof raw !== 'string') {
    return ''
  }
  return raw.trim().toUpperCase()
}

/**
 * Returns whether an order's service details and cart lines are currently editable.
 * Only `draft` orders are editable at the 008B checkpoint.
 *
 * @param {Object | null | undefined} order
 * @returns {boolean}
 */
export function isOrderEditable(order) {
  return Boolean(order && order.status === ORDER_STATUSES.DRAFT && !order.billId)
}

/**
 * Extensible 009+ predicate: an eligible unbilled order is `draft` or `open` with no `billId`.
 *
 * @param {Object | null | undefined} order
 * @returns {boolean}
 */
export function isEligibleUnbilledOrder(order) {
  if (!order) {
    return false
  }
  return (
    (order.status === ORDER_STATUSES.DRAFT || order.status === ORDER_STATUSES.OPEN) &&
    !order.billId
  )
}

/**
 * Task 009 approved multi-order session contract:
 * - Dine-In and Room Service active sessions accept a new independent order whenever
 *   no `draft` order is currently open in that session (even if prior orders are `open` or `billed`).
 * - Takeaway sessions are strictly 1 session = 1 order = 1 bill = 1 token, so no second
 *   non-cancelled order is ever allowed under the same takeaway session/token.
 *
 * @param {Object | null | undefined} session
 * @param {Record<string, Object>} [ordersById={}]
 * @returns {boolean}
 */
export function canSessionAcceptNewOrder(session, ordersById = {}) {
  if (!session || session.status !== SESSION_STATUSES.ACTIVE) {
    return false
  }
  const orderIds = Array.isArray(session.orderIds) ? session.orderIds : []
  if (session.serviceType === SERVICE_TYPES.TAKEAWAY) {
    for (const ordId of orderIds) {
      const existing = ordersById[ordId]
      if (existing && existing.status !== ORDER_STATUSES.CANCELLED) {
        return false
      }
    }
    return true
  }
  for (const ordId of orderIds) {
    const existing = ordersById[ordId]
    if (existing && existing.status === ORDER_STATUSES.DRAFT) {
      return false
    }
  }
  return true
}

/**
 * Creates a clean empty POS session/order/KOT/billing store (v2).
 */
export function createEmptyOrderSessionStore() {
  return {
    version: ORDER_SESSION_SCHEMA_VERSION,
    nextOrderSeq: 1,
    nextTokenSeq: 101,
    nextKotSeq: 1,
    nextBillSeq: 1,
    activeOrderId: null,
    sessionsById: {},
    ordersById: {},
    kotsById: {},
    billsById: {},
    retiredTokens: {},
    tableOccupancyById: {},
  }
}

function deriveDefaultFulfillment(serviceType, serviceDetails = {}) {
  if (serviceType === SERVICE_TYPES.DINE_IN) {
    return {
      method: FULFILLMENT_METHODS.TABLE_SERVICE,
      packaging: 'standard',
      routing: 'table',
      linkedTakeawayToken: '',
      deliveryTableId: serviceDetails?.tableId || '',
      deliveryTableCode: serviceDetails?.tableCode || '',
      deliveryTableLabel: serviceDetails?.tableLabel || '',
      pickupPreference: '',
      scheduledTime: '',
      instructions: '',
      tokenRetired: false,
      tokenRetiredAt: null,
    }
  }
  if (serviceType === SERVICE_TYPES.TAKEAWAY) {
    return {
      method: FULFILLMENT_METHODS.COUNTER_TAKEAWAY,
      packaging: 'takeaway',
      routing: 'counter',
      linkedTakeawayToken: '',
      deliveryTableId: '',
      deliveryTableCode: '',
      deliveryTableLabel: '',
      pickupPreference:
        serviceDetails?.pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED
          ? TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED
          : TAKEAWAY_PICKUP_PREFERENCES.ASAP,
      scheduledTime: serviceDetails?.scheduledTime || '',
      instructions: '',
      tokenRetired: false,
      tokenRetiredAt: null,
    }
  }
  return {
    method: FULFILLMENT_METHODS.ROOM_DELIVERY,
    packaging: 'standard',
    routing: 'room',
    linkedTakeawayToken: '',
    deliveryTableId: '',
    deliveryTableCode: '',
    deliveryTableLabel: '',
    pickupPreference: '',
    scheduledTime: '',
    instructions: '',
    tokenRetired: false,
    tokenRetiredAt: null,
  }
}

function normalizeFulfillment(rawFulfillment, serviceType, serviceDetails = {}) {
  const defaults = deriveDefaultFulfillment(serviceType, serviceDetails)
  if (!isPlainObject(rawFulfillment)) {
    return defaults
  }
  if (
    serviceType === SERVICE_TYPES.DINE_IN &&
    rawFulfillment.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY
  ) {
    const linkedToken = normalizeTakeawayToken(rawFulfillment.linkedTakeawayToken)
    if (!linkedToken) {
      return defaults
    }
    const pickupPreference = VALID_PICKUP_PREFERENCE_SET.has(rawFulfillment.pickupPreference)
      ? rawFulfillment.pickupPreference
      : TAKEAWAY_PICKUP_PREFERENCES.ASAP
    return {
      method: FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY,
      packaging: 'takeaway',
      routing: 'table',
      linkedTakeawayToken: linkedToken,
      deliveryTableId:
        typeof rawFulfillment.deliveryTableId === 'string' && rawFulfillment.deliveryTableId.trim()
          ? rawFulfillment.deliveryTableId.trim()
          : serviceDetails?.tableId || '',
      deliveryTableCode:
        typeof rawFulfillment.deliveryTableCode === 'string' && rawFulfillment.deliveryTableCode.trim()
          ? rawFulfillment.deliveryTableCode.trim()
          : serviceDetails?.tableCode || '',
      deliveryTableLabel:
        typeof rawFulfillment.deliveryTableLabel === 'string' && rawFulfillment.deliveryTableLabel.trim()
          ? rawFulfillment.deliveryTableLabel.trim()
          : serviceDetails?.tableLabel || '',
      pickupPreference,
      scheduledTime:
        pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED &&
        typeof rawFulfillment.scheduledTime === 'string'
          ? rawFulfillment.scheduledTime.trim()
          : '',
      instructions:
        typeof rawFulfillment.instructions === 'string'
          ? rawFulfillment.instructions.trim().slice(0, MAX_INSTRUCTIONS_LENGTH)
          : '',
      tokenRetired: Boolean(rawFulfillment.tokenRetired),
      tokenRetiredAt:
        typeof rawFulfillment.tokenRetiredAt === 'string' ? rawFulfillment.tokenRetiredAt : null,
    }
  }
  return defaults
}

function cloneAmendmentSide(side) {
  if (!isPlainObject(side)) {
    return {
      serviceType: '',
      sessionId: '',
      destinationSummary: '',
      destinationKey: '',
      serviceDetails: {},
      fulfillment: {},
      token: '',
    }
  }
  return {
    serviceType: typeof side.serviceType === 'string' ? side.serviceType : '',
    sessionId: typeof side.sessionId === 'string' ? side.sessionId : '',
    destinationSummary: typeof side.destinationSummary === 'string' ? side.destinationSummary : '',
    destinationKey: typeof side.destinationKey === 'string' ? side.destinationKey : '',
    serviceDetails: isPlainObject(side.serviceDetails) ? { ...side.serviceDetails } : {},
    fulfillment: isPlainObject(side.fulfillment) ? { ...side.fulfillment } : {},
    token: typeof side.token === 'string' ? side.token : '',
  }
}

function cloneServiceAmendmentHistory(history) {
  if (!Array.isArray(history)) {
    return []
  }
  return history
    .filter((entry) => isPlainObject(entry))
    .map((entry) => ({
      amendmentId: typeof entry.amendmentId === 'string' ? entry.amendmentId : '',
      requestId: typeof entry.requestId === 'string' ? entry.requestId : '',
      revision: Number.isInteger(entry.revision) ? entry.revision : 1,
      scope: entry.scope === 'whole-session' ? 'whole-session' : 'order',
      reason: typeof entry.reason === 'string' ? entry.reason : '',
      actorRef: typeof entry.actorRef === 'string' && entry.actorRef.trim() ? entry.actorRef.trim() : null,
      amendedAt: typeof entry.amendedAt === 'string' ? entry.amendedAt : '',
      previous: cloneAmendmentSide(entry.previous),
      current: cloneAmendmentSide(entry.current),
    }))
}

function cloneSubmittedSnapshot(snapshot) {
  if (!isPlainObject(snapshot)) {
    return null
  }
  return {
    ...snapshot,
    serviceDetails: isPlainObject(snapshot.serviceDetails) ? { ...snapshot.serviceDetails } : {},
    items: Array.isArray(snapshot.items) ? snapshot.items.map((item) => ({ ...item })) : [],
  }
}

function cloneDiscardedDraftSnapshot(snapshot) {
  if (!isPlainObject(snapshot)) {
    return null
  }
  const items = Array.isArray(snapshot.items)
    ? snapshot.items
        .filter((item) => isPlainObject(item) && typeof item.itemId === 'string' && item.itemId.trim())
        .map((item) => {
          const quantity = Number.isInteger(item.quantity) && item.quantity > 0 ? item.quantity : 0
          const unitPricePaise =
            typeof item.unitPricePaise === 'number' && Number.isInteger(item.unitPricePaise)
              ? item.unitPricePaise
              : toPaise(item.unitPrice || 0)
          const lineTotalPaise =
            typeof item.lineTotalPaise === 'number' && Number.isInteger(item.lineTotalPaise)
              ? item.lineTotalPaise
              : unitPricePaise * quantity
          return {
            itemId: item.itemId.trim(),
            name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : 'Menu Item',
            quantity,
            unitPricePaise,
            unitPrice: fromPaise(unitPricePaise),
            lineTotalPaise,
            lineTotal: fromPaise(lineTotalPaise),
            kitchenStation: typeof item.kitchenStation === 'string' ? item.kitchenStation : '',
            portion: typeof item.portion === 'string' ? item.portion : '',
            kitchenNote: typeof item.kitchenNote === 'string' ? item.kitchenNote : '',
          }
        })
    : []
  const totalQuantity =
    typeof snapshot.totalQuantity === 'number'
      ? snapshot.totalQuantity
      : items.reduce((sum, line) => sum + line.quantity, 0)
  const subtotalPaise =
    typeof snapshot.subtotalPaise === 'number' && Number.isInteger(snapshot.subtotalPaise)
      ? snapshot.subtotalPaise
      : items.reduce((sum, line) => sum + line.lineTotalPaise, 0)
  return {
    items,
    totalQuantity,
    subtotalPaise,
    subtotalINR: fromPaise(subtotalPaise),
    capturedAt: typeof snapshot.capturedAt === 'string' ? snapshot.capturedAt : null,
    notSubmitted: true,
  }
}

function cloneOrderRecord(order) {
  return {
    ...order,
    serviceDetails: { ...order.serviceDetails },
    fulfillment: normalizeFulfillment(order.fulfillment, order.serviceType, order.serviceDetails),
    serviceRevision:
      Number.isInteger(order.serviceRevision) && order.serviceRevision >= 0
        ? order.serviceRevision
        : 0,
    serviceAmendmentHistory: cloneServiceAmendmentHistory(order.serviceAmendmentHistory),
    cart: {
      version: CART_SCHEMA_VERSION,
      updatedAt: order.cart?.updatedAt || null,
      items: Array.isArray(order.cart?.items)
        ? order.cart.items.map((line) => ({ ...line, snapshot: { ...line.snapshot } }))
        : [],
    },
    kotId: order.kotId || null,
    kotIds: Array.isArray(order.kotIds) ? [...order.kotIds] : [],
    submittedSnapshot: cloneSubmittedSnapshot(order.submittedSnapshot),
    discardedDraftSnapshot: cloneDiscardedDraftSnapshot(order.discardedDraftSnapshot),
    cancellationType: VALID_CANCELLATION_TYPE_SET.has(order.cancellationType)
      ? order.cancellationType
      : null,
    priorKitchenStatus: VALID_KOT_STATUS_SET.has(order.priorKitchenStatus)
      ? order.priorKitchenStatus
      : null,
    cancelledByActorRef:
      typeof order.cancelledByActorRef === 'string' && order.cancelledByActorRef.trim()
        ? order.cancelledByActorRef.trim()
        : null,
  }
}

function cloneSessionRecord(session) {
  return {
    ...session,
    destination: { ...session.destination },
    orderIds: Array.isArray(session.orderIds) ? [...session.orderIds] : [],
  }
}

function cloneKotRecord(kot) {
  return {
    ...kot,
    serviceDetails: isPlainObject(kot.serviceDetails) ? { ...kot.serviceDetails } : {},
    fulfillment: normalizeFulfillment(kot.fulfillment, kot.serviceType, kot.serviceDetails),
    serviceAmendedAt: typeof kot.serviceAmendedAt === 'string' ? kot.serviceAmendedAt : null,
    amendmentNotice: typeof kot.amendmentNotice === 'string' ? kot.amendmentNotice : '',
    cancelReason: typeof kot.cancelReason === 'string' ? kot.cancelReason : '',
    priorStatus: VALID_KOT_STATUS_SET.has(kot.priorStatus) ? kot.priorStatus : null,
    cancelledByActorRef:
      typeof kot.cancelledByActorRef === 'string' && kot.cancelledByActorRef.trim()
        ? kot.cancelledByActorRef.trim()
        : null,
    items: Array.isArray(kot.items) ? kot.items.map((item) => ({ ...item })) : [],
    statusHistory: Array.isArray(kot.statusHistory)
      ? kot.statusHistory.map((h) => ({ ...h }))
      : [],
  }
}

function cloneBillRecord(bill) {
  return {
    ...bill,
    destination: isPlainObject(bill.destination) ? { ...bill.destination } : {},
    orderIds: Array.isArray(bill.orderIds) ? [...bill.orderIds] : [],
    orderNumbers: Array.isArray(bill.orderNumbers) ? [...bill.orderNumbers] : [],
  }
}

export function cloneStore(store) {
  const sessionsById = {}
  for (const [id, sess] of Object.entries(store.sessionsById || {})) {
    sessionsById[id] = cloneSessionRecord(sess)
  }
  const ordersById = {}
  for (const [id, ord] of Object.entries(store.ordersById || {})) {
    ordersById[id] = cloneOrderRecord(ord)
  }
  const kotsById = {}
  for (const [id, kot] of Object.entries(store.kotsById || {})) {
    kotsById[id] = cloneKotRecord(kot)
  }
  const billsById = {}
  for (const [id, bill] of Object.entries(store.billsById || {})) {
    billsById[id] = cloneBillRecord(bill)
  }
  const retiredTokens = {}
  for (const [token, info] of Object.entries(store.retiredTokens || {})) {
    retiredTokens[token] = { ...info }
  }
  const copy = {
    version: ORDER_SESSION_SCHEMA_VERSION,
    nextOrderSeq: store.nextOrderSeq || 1,
    nextTokenSeq: store.nextTokenSeq || 101,
    nextKotSeq: store.nextKotSeq || 1,
    nextBillSeq: store.nextBillSeq || 1,
    activeOrderId: store.activeOrderId || null,
    sessionsById,
    ordersById,
    kotsById,
    billsById,
    retiredTokens,
    tableOccupancyById: copyTableOccupancy(store.tableOccupancyById),
  }
  if (loadedSnapshots.has(store)) loadedSnapshots.set(copy, loadedSnapshots.get(store))
  return copy
}

export function generateUniqueInternalId(prefix, existingMap) {
  let candidate
  let attempts = 0
  do {
    attempts += 1
    let randomPart = ''
    try {
      if (typeof globalThis.crypto?.randomUUID === 'function') {
        randomPart = globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      }
    } catch {
      randomPart = ''
    }
    if (!randomPart) {
      randomPart = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}_${attempts}`
    }
    candidate = `${prefix}_${randomPart}`
  } while (existingMap && Object.prototype.hasOwnProperty.call(existingMap, candidate))
  return candidate
}

function allocateOrderNumber(store) {
  const existingNumbers = new Set(
    Object.values(store.ordersById || {}).map((ord) => ord?.orderNumber).filter(Boolean),
  )
  let seq = Number.isInteger(store.nextOrderSeq) && store.nextOrderSeq >= 1 ? store.nextOrderSeq : 1
  let candidate = `ORD-${String(seq).padStart(4, '0')}`
  while (existingNumbers.has(candidate)) {
    seq += 1
    candidate = `ORD-${String(seq).padStart(4, '0')}`
  }
  return { orderNumber: candidate, nextOrderSeq: seq + 1 }
}

function allocateKotNumber(store) {
  const existingNumbers = new Set(
    Object.values(store.kotsById || {}).map((k) => k?.kotNumber).filter(Boolean),
  )
  let seq = Number.isInteger(store.nextKotSeq) && store.nextKotSeq >= 1 ? store.nextKotSeq : 1
  let candidate = `KOT-${String(seq).padStart(4, '0')}`
  while (existingNumbers.has(candidate)) {
    seq += 1
    candidate = `KOT-${String(seq).padStart(4, '0')}`
  }
  return { kotNumber: candidate, nextKotSeq: seq + 1 }
}

function isTokenCurrentlyActive(store, normalizedToken) {
  if (!normalizedToken) {
    return false
  }
  for (const order of Object.values(store.ordersById || {})) {
    if (!order || order.status === ORDER_STATUSES.CANCELLED) {
      continue
    }
    if (
      order.serviceType === SERVICE_TYPES.TAKEAWAY &&
      normalizeTakeawayToken(order.serviceDetails?.takeawayToken) === normalizedToken
    ) {
      return true
    }
    if (
      order.fulfillment?.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY &&
      !order.fulfillment?.tokenRetired &&
      normalizeTakeawayToken(order.fulfillment?.linkedTakeawayToken) === normalizedToken
    ) {
      return true
    }
  }
  for (const session of Object.values(store.sessionsById || {})) {
    if (
      session &&
      session.serviceType === SERVICE_TYPES.TAKEAWAY &&
      session.status === SESSION_STATUSES.ACTIVE &&
      normalizeTakeawayToken(session.destination?.takeawayToken) === normalizedToken
    ) {
      return true
    }
  }
  for (const kot of Object.values(store.kotsById || {})) {
    if (
      kot &&
      kot.status !== KOT_STATUSES.CANCELLED &&
      kot.status !== KOT_STATUSES.FULFILLED &&
      !kot.fulfillment?.tokenRetired &&
      (normalizeTakeawayToken(kot.fulfillment?.linkedTakeawayToken) === normalizedToken ||
        (kot.serviceType === SERVICE_TYPES.TAKEAWAY &&
          normalizeTakeawayToken(kot.serviceDetails?.takeawayToken) === normalizedToken))
    ) {
      return true
    }
  }
  return false
}

function allocateTakeawayToken(store) {
  let seq = Number.isInteger(store.nextTokenSeq) && store.nextTokenSeq >= 101 ? store.nextTokenSeq : 101
  let token = `TK-${String(seq).padStart(3, '0')}`
  while (
    Object.prototype.hasOwnProperty.call(store.retiredTokens || {}, token) ||
    isTokenCurrentlyActive(store, token)
  ) {
    seq += 1
    token = `TK-${String(seq).padStart(3, '0')}`
  }
  return { takeawayToken: token, nextTokenSeq: seq + 1 }
}

/**
 * Formats a Date instance into a local-calendar `YYYY-MM-DD` string without UTC shift.
 *
 * @param {Date} [date]
 * @returns {string}
 */
export function formatLocalDateInputValue(date = new Date()) {
  const safeDate =
    date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date()
  const year = safeDate.getFullYear()
  const month = String(safeDate.getMonth() + 1).padStart(2, '0')
  const day = String(safeDate.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function parseLocalDateOnly(rawDate) {
  if (typeof rawDate !== 'string') {
    return null
  }
  const clean = rawDate.trim()
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean)
  if (!match) {
    return null
  }
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  const localDate = new Date(year, month, day, 0, 0, 0, 0)
  if (
    localDate.getFullYear() !== year ||
    localDate.getMonth() !== month ||
    localDate.getDate() !== day
  ) {
    return null
  }
  return localDate
}

/**
 * Splits a stored `scheduledTime` (`HH:MM` or `YYYY-MM-DDTHH:MM`) into local
 * `{ scheduledDate, scheduledTime }` values for date + time picker controls.
 *
 * @param {string | null | undefined} rawScheduledTime
 * @param {Date} [nowDate]
 * @returns {{ scheduledDate: string, scheduledTime: string }}
 */
export function splitScheduledDateTime(rawScheduledTime, nowDate = new Date()) {
  const fallbackDate = formatLocalDateInputValue(nowDate)
  if (typeof rawScheduledTime !== 'string') {
    return { scheduledDate: fallbackDate, scheduledTime: '' }
  }
  const clean = rawScheduledTime.trim()
  if (!clean) {
    return { scheduledDate: fallbackDate, scheduledTime: '' }
  }
  const isoLocalMatch = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(clean)
  if (isoLocalMatch && parseLocalDateOnly(isoLocalMatch[1])) {
    return {
      scheduledDate: isoLocalMatch[1],
      scheduledTime: `${isoLocalMatch[2]}:${isoLocalMatch[3]}`,
    }
  }
  const hhmmMatch = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clean)
  if (hhmmMatch) {
    return {
      scheduledDate: fallbackDate,
      scheduledTime: clean,
    }
  }
  return { scheduledDate: fallbackDate, scheduledTime: '' }
}

/**
 * Formats a stored `scheduledTime` (`HH:MM` or `YYYY-MM-DDTHH:MM`) for display
 * in local calendar date and time without timezone shifts.
 *
 * @param {string | null | undefined} rawScheduledTime
 * @returns {string}
 */
export function formatScheduledPickupDisplay(rawScheduledTime) {
  if (typeof rawScheduledTime !== 'string') {
    return ''
  }
  const clean = rawScheduledTime.trim()
  if (!clean) {
    return ''
  }
  const isoLocalMatch = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(clean)
  if (isoLocalMatch) {
    const localDate = parseLocalDateOnly(isoLocalMatch[1])
    if (localDate) {
      const timePart = `${isoLocalMatch[2]}:${isoLocalMatch[3]}`
      try {
        const dateLabel = localDate.toLocaleDateString('en-IN', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        })
        return `${dateLabel}, ${timePart}`
      } catch {
        return `${isoLocalMatch[1]} ${timePart}`
      }
    }
  }
  return clean
}

function parseScheduledTimeToDate(rawTime, nowDate) {
  if (typeof rawTime !== 'string') {
    return null
  }
  const clean = rawTime.trim()
  if (!clean) {
    return null
  }
  const hhmmMatch = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clean)
  if (hhmmMatch) {
    const hours = Number(hhmmMatch[1])
    const mins = Number(hhmmMatch[2])
    const target = new Date(nowDate.getTime())
    target.setHours(hours, mins, 0, 0)
    return target
  }
  const isoLocalMatch = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(clean)
  if (isoLocalMatch) {
    const year = Number(isoLocalMatch[1])
    const month = Number(isoLocalMatch[2]) - 1
    const day = Number(isoLocalMatch[3])
    const hours = Number(isoLocalMatch[4])
    const mins = Number(isoLocalMatch[5])
    const target = new Date(year, month, day, hours, mins, 0, 0)
    if (
      target.getFullYear() !== year ||
      target.getMonth() !== month ||
      target.getDate() !== day
    ) {
      return null
    }
    return target
  }
  return null
}

function formatValidationSummary(fieldErrors) {
  const entries = Object.values(fieldErrors).filter(Boolean)
  if (entries.length === 0) {
    return ''
  }
  if (entries.length === 1) {
    return entries[0]
  }
  return `Please fix the ${entries.length} highlighted fields below.`
}

/**
 * Validates service form input consistently for both initial order creation and
 * service amendments.
 *
 * @param {'dine-in' | 'takeaway' | 'room-service'} serviceType
 * @param {Record<string, unknown>} input
 * @param {{ tableCatalog?: Object, roomCatalog?: Object, nowDate?: Date }} [context]
 * @returns {{
 *   ok: boolean,
 *   fieldErrors: Record<string, string>,
 *   errorSummary: string,
 *   normalizedDetails: Object | null,
 * }}
 */
export function validateServiceFormInput(serviceType, input = {}, context = {}) {
  const fieldErrors = {}
  const safeInput = isPlainObject(input) ? input : {}
  const nowDate = context.nowDate instanceof Date ? context.nowDate : new Date()

  if (!isValidServiceType(serviceType)) {
    return {
      ok: false,
      fieldErrors: { serviceType: 'Please select Dine-In, Takeaway, or Room Service.' },
      errorSummary: 'Please select Dine-In, Takeaway, or Room Service.',
      normalizedDetails: null,
    }
  }

  if (serviceType === SERVICE_TYPES.DINE_IN) {
    const tableId = typeof safeInput.tableId === 'string' ? safeInput.tableId.trim() : ''
    const tables = Array.isArray(context.tableCatalog?.items) ? context.tableCatalog.items : []
    const matchedTable = tables.find((t) => t.id === tableId) || null

    if (!tableId) {
      fieldErrors.tableId = 'Select a table for Dine-In service.'
    } else if (tables.length > 0 && !matchedTable) {
      fieldErrors.tableId = 'Selected table is not available in the destination reference list.'
    }

    const rawGuestCount = safeInput.guestCount
    let parsedGuestCount = null
    if (typeof rawGuestCount === 'number') {
      if (Number.isInteger(rawGuestCount)) {
        parsedGuestCount = rawGuestCount
      }
    } else if (typeof rawGuestCount === 'string') {
      const trimmed = rawGuestCount.trim()
      if (/^\d+$/.test(trimmed)) {
        parsedGuestCount = Number.parseInt(trimmed, 10)
      }
    }

    if (
      parsedGuestCount === null ||
      !Number.isInteger(parsedGuestCount) ||
      parsedGuestCount < 1 ||
      parsedGuestCount > MAX_DINE_IN_GUEST_COUNT
    ) {
      fieldErrors.guestCount = `Guest count must be a whole number between 1 and ${MAX_DINE_IN_GUEST_COUNT}.`
    }

    const guestName =
      typeof safeInput.guestName === 'string' ? safeInput.guestName.trim() : ''
    if (guestName.length > MAX_GUEST_NAME_LENGTH) {
      fieldErrors.guestName = `Guest name must be ${MAX_GUEST_NAME_LENGTH} characters or fewer.`
    }

    const instructions =
      typeof safeInput.instructions === 'string' ? safeInput.instructions.trim() : ''
    if (instructions.length > MAX_INSTRUCTIONS_LENGTH) {
      fieldErrors.instructions = `Instructions must be ${MAX_INSTRUCTIONS_LENGTH} characters or fewer.`
    }

    if (Object.keys(fieldErrors).length > 0) {
      return {
        ok: false,
        fieldErrors,
        errorSummary: formatValidationSummary(fieldErrors),
        normalizedDetails: null,
      }
    }

    return {
      ok: true,
      fieldErrors: {},
      errorSummary: '',
      normalizedDetails: {
        tableId,
        tableCode: matchedTable?.code || (typeof safeInput.tableCode === 'string' ? safeInput.tableCode.trim() : tableId),
        tableLabel: matchedTable?.label || (typeof safeInput.tableLabel === 'string' ? safeInput.tableLabel.trim() : tableId),
        guestCount: parsedGuestCount,
        guestName,
        instructions,
      },
    }
  }

  if (serviceType === SERVICE_TYPES.TAKEAWAY) {
    const customerName =
      typeof safeInput.customerName === 'string' ? safeInput.customerName.trim() : ''
    if (customerName.length > MAX_GUEST_NAME_LENGTH) {
      fieldErrors.customerName = `Pickup name must be ${MAX_GUEST_NAME_LENGTH} characters or fewer.`
    }

    const phone = typeof safeInput.phone === 'string' ? safeInput.phone.trim() : ''
    if (phone) {
      const digitsOnly = phone.replace(/\D/g, '')
      if (!/^[0-9+\-\s()]+$/.test(phone) || digitsOnly.length < 7 || digitsOnly.length > 15) {
        fieldErrors.phone = 'Enter a valid phone number (7–15 digits) or leave blank.'
      }
    }

    const pickupPreference =
      typeof safeInput.pickupPreference === 'string' &&
      VALID_PICKUP_PREFERENCE_SET.has(safeInput.pickupPreference.trim())
        ? safeInput.pickupPreference.trim()
        : TAKEAWAY_PICKUP_PREFERENCES.ASAP

    let scheduledTime = ''
    if (pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED) {
      const hasExplicitDate = Object.prototype.hasOwnProperty.call(safeInput, 'scheduledDate')
      const rawTime =
        typeof safeInput.scheduledTime === 'string' ? safeInput.scheduledTime.trim() : ''

      if (hasExplicitDate) {
        const rawDate =
          typeof safeInput.scheduledDate === 'string' ? safeInput.scheduledDate.trim() : ''
        const todayLocal = formatLocalDateInputValue(nowDate)

        if (!rawDate) {
          fieldErrors.scheduledDate = 'Select a pickup date for Scheduled takeaway.'
        } else if (!parseLocalDateOnly(rawDate)) {
          fieldErrors.scheduledDate = 'Enter a valid pickup date.'
        } else if (rawDate < todayLocal) {
          fieldErrors.scheduledDate = 'Scheduled pickup date cannot be in the past.'
        }

        const timeMatch =
          /^([01]\d|2[0-3]):([0-5]\d)$/.exec(rawTime) ||
          /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):([0-5]\d)$/.exec(rawTime)
        if (!rawTime) {
          fieldErrors.scheduledTime = 'Select a future pickup time for Scheduled takeaway.'
        } else if (!timeMatch) {
          fieldErrors.scheduledTime = 'Enter a valid pickup time.'
        } else if (!fieldErrors.scheduledDate) {
          const combined = `${rawDate}T${timeMatch[1]}:${timeMatch[2]}`
          const parsedTime = parseScheduledTimeToDate(combined, nowDate)
          if (!parsedTime) {
            fieldErrors.scheduledTime = 'Enter a valid pickup date and time.'
          } else if (parsedTime.getTime() <= nowDate.getTime()) {
            fieldErrors.scheduledTime = 'Scheduled pickup time must be in the future.'
          } else {
            scheduledTime = combined
          }
        }
      } else if (!rawTime) {
        fieldErrors.scheduledTime = 'Select a future pickup time for Scheduled takeaway.'
      } else {
        const parsedTime = parseScheduledTimeToDate(rawTime, nowDate)
        if (!parsedTime) {
          fieldErrors.scheduledTime = 'Enter a valid pickup time.'
        } else if (parsedTime.getTime() <= nowDate.getTime()) {
          fieldErrors.scheduledTime = 'Scheduled pickup time must be in the future.'
        } else {
          scheduledTime = rawTime
        }
      }
    }

    const instructions =
      typeof safeInput.instructions === 'string' ? safeInput.instructions.trim() : ''
    if (instructions.length > MAX_INSTRUCTIONS_LENGTH) {
      fieldErrors.instructions = `Instructions must be ${MAX_INSTRUCTIONS_LENGTH} characters or fewer.`
    }

    if (Object.keys(fieldErrors).length > 0) {
      return {
        ok: false,
        fieldErrors,
        errorSummary: formatValidationSummary(fieldErrors),
        normalizedDetails: null,
      }
    }

    return {
      ok: true,
      fieldErrors: {},
      errorSummary: '',
      normalizedDetails: {
        takeawayToken: normalizeTakeawayToken(safeInput.takeawayToken),
        customerName,
        phone,
        pickupPreference,
        scheduledTime,
        instructions,
      },
    }
  }

  // Room Service
  const roomId = typeof safeInput.roomId === 'string' ? safeInput.roomId.trim() : ''
  const rooms = Array.isArray(context.roomCatalog?.items) ? context.roomCatalog.items : []
  const matchedRoom = rooms.find((r) => r.id === roomId) || null

  if (!roomId) {
    fieldErrors.roomId = 'Select a guest room for Room Service.'
  } else if (rooms.length > 0 && !matchedRoom) {
    fieldErrors.roomId = 'Selected room is not available in the destination reference list.'
  }

  const rawStayRef = typeof safeInput.stayRef === 'string' ? safeInput.stayRef.trim() : ''
  const stayRef = rawStayRef || matchedRoom?.mockStayRef || ''
  if (stayRef.length > MAX_STAY_REF_LENGTH) {
    fieldErrors.stayRef = `Stay/booking reference must be ${MAX_STAY_REF_LENGTH} characters or fewer.`
  }

  const guestName =
    typeof safeInput.guestName === 'string' ? safeInput.guestName.trim() : ''
  if (guestName.length > MAX_GUEST_NAME_LENGTH) {
    fieldErrors.guestName = `Guest name must be ${MAX_GUEST_NAME_LENGTH} characters or fewer.`
  }

  const instructions =
    typeof safeInput.instructions === 'string' ? safeInput.instructions.trim() : ''
  if (instructions.length > MAX_INSTRUCTIONS_LENGTH) {
    fieldErrors.instructions = `Instructions must be ${MAX_INSTRUCTIONS_LENGTH} characters or fewer.`
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      fieldErrors,
      errorSummary: formatValidationSummary(fieldErrors),
      normalizedDetails: null,
    }
  }

  return {
    ok: true,
    fieldErrors: {},
    errorSummary: '',
    normalizedDetails: {
      roomId,
      roomNumber: matchedRoom?.number || (typeof safeInput.roomNumber === 'string' ? safeInput.roomNumber.trim() : roomId),
      roomLabel: matchedRoom?.label || (typeof safeInput.roomLabel === 'string' ? safeInput.roomLabel.trim() : roomId),
      stayRef,
      isMockStayRef: Boolean(matchedRoom?.mockStayRef && stayRef === matchedRoom.mockStayRef),
      guestName,
      instructions,
    },
  }
}

/**
 * Computes canonical active destination key for conflict & draft lookup.
 *
 * @param {'dine-in' | 'takeaway' | 'room-service'} serviceType
 * @param {Object} details
 * @returns {string}
 */
export function buildDestinationKey(serviceType, details = {}) {
  if (serviceType === SERVICE_TYPES.DINE_IN) {
    return `dine-in:table:${details.tableId || ''}`
  }
  if (serviceType === SERVICE_TYPES.ROOM_SERVICE) {
    return `room-service:room:${details.roomId || ''}`
  }
  if (serviceType === SERVICE_TYPES.TAKEAWAY) {
    return `takeaway:token:${normalizeTakeawayToken(details.takeawayToken)}`
  }
  return ''
}

function normalizePersistedOrder(rawOrder, tracker) {
  if (!isPlainObject(rawOrder)) {
    tracker.recoveredCount += 1
    return null
  }
  const orderId = typeof rawOrder.orderId === 'string' ? rawOrder.orderId.trim() : ''
  const orderNumber = typeof rawOrder.orderNumber === 'string' ? rawOrder.orderNumber.trim() : ''
  const sessionId = typeof rawOrder.sessionId === 'string' ? rawOrder.sessionId.trim() : ''
  const serviceType = rawOrder.serviceType
  const status = VALID_ORDER_STATUS_SET.has(rawOrder.status) ? rawOrder.status : null

  if (!orderId || !orderNumber || !sessionId || !isValidServiceType(serviceType) || !status) {
    tracker.recoveredCount += 1
    return null
  }

  const rawDetails = isPlainObject(rawOrder.serviceDetails) ? rawOrder.serviceDetails : {}
  let serviceDetails
  if (serviceType === SERVICE_TYPES.DINE_IN) {
    const guestCount =
      typeof rawDetails.guestCount === 'number' &&
      Number.isInteger(rawDetails.guestCount) &&
      rawDetails.guestCount >= 1 &&
      rawDetails.guestCount <= MAX_DINE_IN_GUEST_COUNT
        ? rawDetails.guestCount
        : 1
    const tableId = typeof rawDetails.tableId === 'string' ? rawDetails.tableId.trim() : ''
    if (!tableId) {
      tracker.recoveredCount += 1
      return null
    }
    serviceDetails = {
      tableId,
      tableCode: typeof rawDetails.tableCode === 'string' ? rawDetails.tableCode.trim() : tableId,
      tableLabel: typeof rawDetails.tableLabel === 'string' ? rawDetails.tableLabel.trim() : tableId,
      guestCount,
      guestName: typeof rawDetails.guestName === 'string' ? rawDetails.guestName.trim() : '',
      instructions: typeof rawDetails.instructions === 'string' ? rawDetails.instructions.trim() : '',
    }
  } else if (serviceType === SERVICE_TYPES.TAKEAWAY) {
    const takeawayToken = normalizeTakeawayToken(rawDetails.takeawayToken)
    if (!takeawayToken) {
      tracker.recoveredCount += 1
      return null
    }
    const pickupPreference = VALID_PICKUP_PREFERENCE_SET.has(rawDetails.pickupPreference)
      ? rawDetails.pickupPreference
      : TAKEAWAY_PICKUP_PREFERENCES.ASAP
    serviceDetails = {
      takeawayToken,
      customerName: typeof rawDetails.customerName === 'string' ? rawDetails.customerName.trim() : '',
      phone: typeof rawDetails.phone === 'string' ? rawDetails.phone.trim() : '',
      pickupPreference,
      scheduledTime:
        pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED &&
        typeof rawDetails.scheduledTime === 'string'
          ? rawDetails.scheduledTime.trim()
          : '',
      instructions: typeof rawDetails.instructions === 'string' ? rawDetails.instructions.trim() : '',
    }
  } else {
    const roomId = typeof rawDetails.roomId === 'string' ? rawDetails.roomId.trim() : ''
    if (!roomId) {
      tracker.recoveredCount += 1
      return null
    }
    serviceDetails = {
      roomId,
      roomNumber: typeof rawDetails.roomNumber === 'string' ? rawDetails.roomNumber.trim() : roomId,
      roomLabel: typeof rawDetails.roomLabel === 'string' ? rawDetails.roomLabel.trim() : roomId,
      stayRef: typeof rawDetails.stayRef === 'string' ? rawDetails.stayRef.trim() : '',
      isMockStayRef: Boolean(rawDetails.isMockStayRef),
      guestName: typeof rawDetails.guestName === 'string' ? rawDetails.guestName.trim() : '',
      instructions: typeof rawDetails.instructions === 'string' ? rawDetails.instructions.trim() : '',
    }
  }

  const rawCartItems = Array.isArray(rawOrder.cart?.items) ? rawOrder.cart.items : []
  const { items: normalizedItems, skippedInvalidCount } = normalizeCartLines(rawCartItems)
  if (skippedInvalidCount > 0) {
    tracker.recoveredCount += skippedInvalidCount
  }

  const now = new Date().toISOString()
  const kotIds = Array.isArray(rawOrder.kotIds)
    ? rawOrder.kotIds.filter((k) => typeof k === 'string' && k.trim())
    : []
  const kotId =
    typeof rawOrder.kotId === 'string' && rawOrder.kotId.trim()
      ? rawOrder.kotId.trim()
      : kotIds[0] || null
  const billId =
    typeof rawOrder.billId === 'string' && rawOrder.billId.trim() ? rawOrder.billId.trim() : null

  const fulfillment = normalizeFulfillment(rawOrder.fulfillment, serviceType, serviceDetails)
  const serviceRevision =
    typeof rawOrder.serviceRevision === 'number' &&
    Number.isInteger(rawOrder.serviceRevision) &&
    rawOrder.serviceRevision >= 0
      ? rawOrder.serviceRevision
      : 0
  const serviceAmendmentHistory = cloneServiceAmendmentHistory(rawOrder.serviceAmendmentHistory)

  return {
    orderId,
    orderNumber,
    sessionId,
    status,
    serviceType,
    serviceDetails,
    fulfillment,
    serviceRevision,
    serviceAmendmentHistory,
    destinationKey: buildDestinationKey(serviceType, serviceDetails),
    generalInstructions:
      typeof rawOrder.generalInstructions === 'string'
        ? rawOrder.generalInstructions.trim().slice(0, MAX_INSTRUCTIONS_LENGTH)
        : serviceDetails.instructions || '',
    cart: {
      version: CART_SCHEMA_VERSION,
      updatedAt:
        typeof rawOrder.cart?.updatedAt === 'string' ? rawOrder.cart.updatedAt : null,
      items: normalizedItems,
    },
    kotId,
    kotIds: kotId && !kotIds.includes(kotId) ? [kotId, ...kotIds] : kotIds,
    submittedSnapshot: cloneSubmittedSnapshot(rawOrder.submittedSnapshot),
    serverId: typeof rawOrder.serverId === 'string' ? rawOrder.serverId.trim() : '',
    serverName: typeof rawOrder.serverName === 'string' ? rawOrder.serverName.trim() : '',
    submissionIdempotencyKey:
      typeof rawOrder.submissionIdempotencyKey === 'string' && rawOrder.submissionIdempotencyKey.trim()
        ? rawOrder.submissionIdempotencyKey.trim()
        : null,
    billId,
    billingStatus:
      billId || rawOrder.billingStatus === 'billed' || status === ORDER_STATUSES.BILLED
        ? 'billed'
        : 'unbilled',
    settlementStatus:
      rawOrder.settlementStatus === BILL_STATUSES.SETTLED
        ? BILL_STATUSES.SETTLED
        : BILL_STATUSES.UNSETTLED,
    confirmedAt: typeof rawOrder.confirmedAt === 'string' ? rawOrder.confirmedAt : null,
    billedAt: typeof rawOrder.billedAt === 'string' ? rawOrder.billedAt : null,
    settledAt: typeof rawOrder.settledAt === 'string' ? rawOrder.settledAt : null,
    cancelledAt: typeof rawOrder.cancelledAt === 'string' ? rawOrder.cancelledAt : null,
    cancelReason: typeof rawOrder.cancelReason === 'string' ? rawOrder.cancelReason : '',
    cancellationType: VALID_CANCELLATION_TYPE_SET.has(rawOrder.cancellationType)
      ? rawOrder.cancellationType
      : status === ORDER_STATUSES.CANCELLED
        ? kotId || isPlainObject(rawOrder.submittedSnapshot)
          ? CANCELLATION_TYPES.CONFIRMED_CANCEL
          : CANCELLATION_TYPES.DRAFT_DISCARD
        : null,
    priorKitchenStatus: VALID_KOT_STATUS_SET.has(rawOrder.priorKitchenStatus)
      ? rawOrder.priorKitchenStatus
      : null,
    cancelledByActorRef:
      typeof rawOrder.cancelledByActorRef === 'string' && rawOrder.cancelledByActorRef.trim()
        ? rawOrder.cancelledByActorRef.trim()
        : null,
    discardedDraftSnapshot: cloneDiscardedDraftSnapshot(rawOrder.discardedDraftSnapshot),
    createdAt: typeof rawOrder.createdAt === 'string' ? rawOrder.createdAt : now,
    updatedAt: typeof rawOrder.updatedAt === 'string' ? rawOrder.updatedAt : now,
  }
}

function normalizePersistedSession(rawSession, ordersById, tracker) {
  if (!isPlainObject(rawSession)) {
    tracker.recoveredCount += 1
    return null
  }
  const sessionId = typeof rawSession.sessionId === 'string' ? rawSession.sessionId.trim() : ''
  if (!sessionId || !isValidServiceType(rawSession.serviceType)) {
    tracker.recoveredCount += 1
    return null
  }
  const status = VALID_SESSION_STATUS_SET.has(rawSession.status)
    ? rawSession.status
    : SESSION_STATUSES.ACTIVE
  const dest = isPlainObject(rawSession.destination) ? rawSession.destination : {}
  const orderIds = Array.isArray(rawSession.orderIds)
    ? Array.from(new Set(rawSession.orderIds.filter((id) => typeof id === 'string' && ordersById[id])))
    : []
  const activeOrderId =
    typeof rawSession.activeOrderId === 'string' && ordersById[rawSession.activeOrderId]
      ? rawSession.activeOrderId
      : orderIds.find((id) => ordersById[id]?.status === ORDER_STATUSES.DRAFT) || null

  // Safely backfill session destination metadata from 008B linked orders if absent
  const firstOrder = orderIds.length > 0 ? ordersById[orderIds[0]] : null
  const fallbackDetails = firstOrder?.serviceDetails || {}

  const now = new Date().toISOString()
  return {
    sessionId,
    serviceType: rawSession.serviceType,
    status,
    destination: {
      tableId: typeof dest.tableId === 'string' ? dest.tableId.trim() : fallbackDetails.tableId || '',
      tableCode:
        typeof dest.tableCode === 'string' && dest.tableCode.trim()
          ? dest.tableCode.trim()
          : fallbackDetails.tableCode || '',
      tableLabel:
        typeof dest.tableLabel === 'string' && dest.tableLabel.trim()
          ? dest.tableLabel.trim()
          : fallbackDetails.tableLabel || '',
      guestCount:
        typeof dest.guestCount === 'number' && Number.isInteger(dest.guestCount) && dest.guestCount >= 1
          ? dest.guestCount
          : typeof fallbackDetails.guestCount === 'number'
            ? fallbackDetails.guestCount
            : null,
      guestName:
        typeof dest.guestName === 'string'
          ? dest.guestName.trim()
          : fallbackDetails.guestName || '',
      roomId: typeof dest.roomId === 'string' ? dest.roomId.trim() : fallbackDetails.roomId || '',
      roomNumber:
        typeof dest.roomNumber === 'string' && dest.roomNumber.trim()
          ? dest.roomNumber.trim()
          : fallbackDetails.roomNumber || '',
      roomLabel:
        typeof dest.roomLabel === 'string' && dest.roomLabel.trim()
          ? dest.roomLabel.trim()
          : fallbackDetails.roomLabel || '',
      stayRef: typeof dest.stayRef === 'string' ? dest.stayRef.trim() : fallbackDetails.stayRef || '',
      isMockStayRef:
        typeof dest.isMockStayRef === 'boolean'
          ? dest.isMockStayRef
          : Boolean(fallbackDetails.isMockStayRef),
      takeawayToken:
        normalizeTakeawayToken(dest.takeawayToken) ||
        normalizeTakeawayToken(fallbackDetails.takeawayToken),
      customerName:
        typeof dest.customerName === 'string'
          ? dest.customerName.trim()
          : fallbackDetails.customerName || '',
      phone: typeof dest.phone === 'string' ? dest.phone.trim() : fallbackDetails.phone || '',
    },
    activeOrderId,
    orderIds,
    createdAt: typeof rawSession.createdAt === 'string' ? rawSession.createdAt : now,
    updatedAt: typeof rawSession.updatedAt === 'string' ? rawSession.updatedAt : now,
    closedAt: typeof rawSession.closedAt === 'string' ? rawSession.closedAt : null,
    closeReason: typeof rawSession.closeReason === 'string' ? rawSession.closeReason : '',
  }
}

function normalizePersistedKot(rawKot, tracker) {
  if (!isPlainObject(rawKot)) {
    tracker.recoveredCount += 1
    return null
  }
  const kotId = typeof rawKot.kotId === 'string' ? rawKot.kotId.trim() : ''
  const kotNumber = typeof rawKot.kotNumber === 'string' ? rawKot.kotNumber.trim() : ''
  const orderId = typeof rawKot.orderId === 'string' ? rawKot.orderId.trim() : ''
  const orderNumber = typeof rawKot.orderNumber === 'string' ? rawKot.orderNumber.trim() : ''
  const sessionId = typeof rawKot.sessionId === 'string' ? rawKot.sessionId.trim() : ''
  const status = VALID_KOT_STATUS_SET.has(rawKot.status) ? rawKot.status : null
  if (!kotId || !kotNumber || !orderId || !sessionId || !status) {
    tracker.recoveredCount += 1
    return null
  }
  const now = new Date().toISOString()
  const kotServiceType = isValidServiceType(rawKot.serviceType)
    ? rawKot.serviceType
    : SERVICE_TYPES.DINE_IN
  const kotServiceDetails = isPlainObject(rawKot.serviceDetails)
    ? { ...rawKot.serviceDetails }
    : {}
  return {
    kotId,
    kotNumber,
    orderId,
    orderNumber: orderNumber || orderId,
    sessionId,
    serviceType: kotServiceType,
    destinationSummary:
      typeof rawKot.destinationSummary === 'string' ? rawKot.destinationSummary : '',
    serviceDetails: kotServiceDetails,
    fulfillment: normalizeFulfillment(rawKot.fulfillment, kotServiceType, kotServiceDetails),
    serviceAmendedAt:
      typeof rawKot.serviceAmendedAt === 'string' ? rawKot.serviceAmendedAt : null,
    amendmentNotice:
      typeof rawKot.amendmentNotice === 'string' ? rawKot.amendmentNotice : '',
    cancelReason: typeof rawKot.cancelReason === 'string' ? rawKot.cancelReason : '',
    priorStatus: VALID_KOT_STATUS_SET.has(rawKot.priorStatus) ? rawKot.priorStatus : null,
    cancelledByActorRef:
      typeof rawKot.cancelledByActorRef === 'string' && rawKot.cancelledByActorRef.trim()
        ? rawKot.cancelledByActorRef.trim()
        : null,
    generalInstructions:
      typeof rawKot.generalInstructions === 'string' ? rawKot.generalInstructions : '',
    status,
    items: Array.isArray(rawKot.items) ? rawKot.items.map((item) => ({ ...item })) : [],
    statusHistory: Array.isArray(rawKot.statusHistory)
      ? rawKot.statusHistory.map((h) => ({ ...h }))
      : [{ status, at: typeof rawKot.createdAt === 'string' ? rawKot.createdAt : now }],
    createdAt: typeof rawKot.createdAt === 'string' ? rawKot.createdAt : now,
    updatedAt: typeof rawKot.updatedAt === 'string' ? rawKot.updatedAt : now,
    fulfilledAt: typeof rawKot.fulfilledAt === 'string' ? rawKot.fulfilledAt : null,
    cancelledAt: typeof rawKot.cancelledAt === 'string' ? rawKot.cancelledAt : null,
  }
}

function normalizePersistedBill(rawBill, tracker) {
  if (!isPlainObject(rawBill)) {
    tracker.recoveredCount += 1
    return null
  }
  const billId = typeof rawBill.billId === 'string' ? rawBill.billId.trim() : ''
  const sessionId = typeof rawBill.sessionId === 'string' ? rawBill.sessionId.trim() : ''
  if (!billId || !sessionId) {
    tracker.recoveredCount += 1
    return null
  }
  const status = VALID_BILL_STATUS_SET.has(rawBill.status)
    ? rawBill.status
    : BILL_STATUSES.UNSETTLED
  const now = new Date().toISOString()
  const subtotalPaise =
    typeof rawBill.subtotalPaise === 'number' && Number.isFinite(rawBill.subtotalPaise)
      ? Math.round(rawBill.subtotalPaise)
      : toPaise(rawBill.subtotalINR || 0)

  return {
    billId,
    billNumber: typeof rawBill.billNumber === 'string' ? rawBill.billNumber : billId,
    sessionId,
    serviceType: isValidServiceType(rawBill.serviceType) ? rawBill.serviceType : SERVICE_TYPES.DINE_IN,
    destinationSummary:
      typeof rawBill.destinationSummary === 'string' ? rawBill.destinationSummary : '',
    destination: isPlainObject(rawBill.destination) ? { ...rawBill.destination } : {},
    orderIds: Array.isArray(rawBill.orderIds)
      ? rawBill.orderIds.filter((id) => typeof id === 'string' && id.trim())
      : [],
    orderNumbers: Array.isArray(rawBill.orderNumbers)
      ? rawBill.orderNumbers.filter((n) => typeof n === 'string' && n.trim())
      : [],
    subtotalPaise,
    subtotalINR: fromPaise(subtotalPaise),
    currency:
      typeof rawBill.currency === 'string' && rawBill.currency.trim()
        ? rawBill.currency.trim().toUpperCase()
        : 'INR',
    status,
    idempotencyKey:
      typeof rawBill.idempotencyKey === 'string' ? rawBill.idempotencyKey : null,
    payloadIdentity:
      typeof rawBill.payloadIdentity === 'string' && rawBill.payloadIdentity.trim()
        ? rawBill.payloadIdentity.trim()
        : null,
    settlementIdempotencyKey:
      typeof rawBill.settlementIdempotencyKey === 'string'
        ? rawBill.settlementIdempotencyKey
        : null,
    settlementPayloadIdentity:
      typeof rawBill.settlementPayloadIdentity === 'string' &&
      rawBill.settlementPayloadIdentity.trim()
        ? rawBill.settlementPayloadIdentity.trim()
        : null,
    settlementMethod: rawBill.settlementMethod === 'room-charge' && rawBill.serviceType === SERVICE_TYPES.ROOM_SERVICE && status === BILL_STATUSES.SETTLED ? 'room-charge' : undefined,
    roomChargeReference: typeof rawBill.roomChargeReference === 'string' ? rawBill.roomChargeReference : undefined,
    isMock: Boolean(rawBill.isMock),
    adapterSource: typeof rawBill.adapterSource === 'string' ? rawBill.adapterSource : '',
    createdAt: typeof rawBill.createdAt === 'string' ? rawBill.createdAt : now,
    settledAt: typeof rawBill.settledAt === 'string' ? rawBill.settledAt : null,
  }
}

/**
 * Loads the persisted POS session/order store from LocalStorage.
 * Never throws and never overwrites corrupted payloads on read.
 */
export function loadOrderSessionStore() {
  const storage = getSafeLocalStorage()
  if (!storage) {
    return {
      ok: false,
      store: createEmptyOrderSessionStore(),
      corrupted: false,
      warning: '',
      error: 'LocalStorage is unavailable in this environment.',
    }
  }

  let raw
  try {
    raw = storage.getItem(ORDER_SESSION_STORAGE_KEYS.STORE)
  } catch (error) {
    return {
      ok: false,
      store: createEmptyOrderSessionStore(),
      corrupted: false,
      warning: '',
      error: error instanceof Error ? error.message : 'Failed to read POS order state.',
    }
  }

  if (raw === null) {
    const store = createEmptyOrderSessionStore()
    loadedSnapshots.set(store, raw)
    return {
      ok: true,
      store,
      corrupted: false,
      warning: '',
      error: '',
    }
  }

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {
      ok: false,
      store: createEmptyOrderSessionStore(),
      corrupted: true,
      warning: '',
      error: 'Saved POS order state was corrupted and could not be loaded.',
    }
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      store: createEmptyOrderSessionStore(),
      corrupted: true,
      warning: '',
      error: 'Saved POS order state format was invalid and could not be loaded.',
    }
  }

  const tracker = { recoveredCount: 0 }
  const ordersById = {}
  const rawOrders = isPlainObject(parsed.ordersById) ? parsed.ordersById : {}
  for (const [key, entry] of Object.entries(rawOrders)) {
    const clean = normalizePersistedOrder(entry, tracker)
    if (clean) {
      ordersById[clean.orderId || key] = clean
    }
  }

  const sessionsById = {}
  const rawSessions = isPlainObject(parsed.sessionsById) ? parsed.sessionsById : {}
  for (const [key, entry] of Object.entries(rawSessions)) {
    const clean = normalizePersistedSession(entry, ordersById, tracker)
    if (clean) {
      sessionsById[clean.sessionId || key] = clean
    }
  }

  const kotsById = {}
  const rawKots = isPlainObject(parsed.kotsById) ? parsed.kotsById : {}
  for (const [key, entry] of Object.entries(rawKots)) {
    const clean = normalizePersistedKot(entry, tracker)
    if (clean) {
      kotsById[clean.kotId || key] = clean
    }
  }

  const billsById = {}
  const rawBills = isPlainObject(parsed.billsById) ? parsed.billsById : {}
  for (const [key, entry] of Object.entries(rawBills)) {
    const clean = normalizePersistedBill(entry, tracker)
    if (clean) {
      billsById[clean.billId || key] = clean
    }
  }

  // Ensure every valid order references an existing session (safely synthesize if orphaned during partial legacy recovery)
  for (const order of Object.values(ordersById)) {
    if (!sessionsById[order.sessionId]) {
      const now = new Date().toISOString()
      sessionsById[order.sessionId] = {
        sessionId: order.sessionId,
        serviceType: order.serviceType,
        status: SESSION_STATUSES.ACTIVE,
        destination: {
          tableId: order.serviceDetails?.tableId || '',
          tableCode: order.serviceDetails?.tableCode || '',
          tableLabel: order.serviceDetails?.tableLabel || '',
          guestCount: order.serviceDetails?.guestCount ?? null,
          guestName: order.serviceDetails?.guestName || '',
          roomId: order.serviceDetails?.roomId || '',
          roomNumber: order.serviceDetails?.roomNumber || '',
          roomLabel: order.serviceDetails?.roomLabel || '',
          stayRef: order.serviceDetails?.stayRef || '',
          isMockStayRef: Boolean(order.serviceDetails?.isMockStayRef),
          takeawayToken: order.serviceDetails?.takeawayToken || '',
          customerName: order.serviceDetails?.customerName || '',
          phone: order.serviceDetails?.phone || '',
        },
        activeOrderId: order.status === ORDER_STATUSES.DRAFT ? order.orderId : null,
        orderIds: [order.orderId],
        createdAt: order.createdAt || now,
        updatedAt: order.updatedAt || now,
        closedAt: null,
        closeReason: '',
      }
    } else if (!sessionsById[order.sessionId].orderIds.includes(order.orderId)) {
      sessionsById[order.sessionId].orderIds.push(order.orderId)
    }
  }

  const retiredTokens = {}
  const rawRetired = isPlainObject(parsed.retiredTokens) ? parsed.retiredTokens : {}
  for (const [tokenKey, info] of Object.entries(rawRetired)) {
    const cleanToken = normalizeTakeawayToken(info?.token || tokenKey)
    if (!cleanToken) {
      continue
    }
    retiredTokens[cleanToken] = {
      token: cleanToken,
      sessionId: typeof info?.sessionId === 'string' ? info.sessionId : '',
      orderId: typeof info?.orderId === 'string' ? info.orderId : '',
      retiredAt: typeof info?.retiredAt === 'string' ? info.retiredAt : new Date().toISOString(),
      reason: typeof info?.reason === 'string' ? info.reason : 'retired',
    }
  }

  const activeOrderId =
    typeof parsed.activeOrderId === 'string' &&
    ordersById[parsed.activeOrderId] &&
    ordersById[parsed.activeOrderId].status === ORDER_STATUSES.DRAFT
      ? parsed.activeOrderId
      : null

  const store = {
    version: ORDER_SESSION_SCHEMA_VERSION,
    nextOrderSeq:
      typeof parsed.nextOrderSeq === 'number' &&
      Number.isInteger(parsed.nextOrderSeq) &&
      parsed.nextOrderSeq >= 1
        ? parsed.nextOrderSeq
        : Object.keys(ordersById).length + 1,
    nextTokenSeq:
      typeof parsed.nextTokenSeq === 'number' &&
      Number.isInteger(parsed.nextTokenSeq) &&
      parsed.nextTokenSeq >= 101
        ? parsed.nextTokenSeq
        : 101,
    nextKotSeq:
      typeof parsed.nextKotSeq === 'number' &&
      Number.isInteger(parsed.nextKotSeq) &&
      parsed.nextKotSeq >= 1
        ? parsed.nextKotSeq
        : Object.keys(kotsById).length + 1,
    nextBillSeq:
      typeof parsed.nextBillSeq === 'number' &&
      Number.isInteger(parsed.nextBillSeq) &&
      parsed.nextBillSeq >= 1
        ? parsed.nextBillSeq
        : Object.keys(billsById).length + 1,
    activeOrderId,
    sessionsById,
    ordersById,
    kotsById,
    billsById,
    retiredTokens,
    tableOccupancyById: copyTableOccupancy(parsed.tableOccupancyById),
  }

  const warning =
    tracker.recoveredCount > 0
      ? `${tracker.recoveredCount} malformed order ${
          tracker.recoveredCount === 1 ? 'record was' : 'records were'
        } could not be restored.`
      : ''

  loadedSnapshots.set(store, raw)
  return {
    ok: true,
    store,
    corrupted: false,
    warning,
    error: '',
  }
}

/**
 * Persists the POS session/order store to LocalStorage.
 */
export function saveOrderSessionStore(store) {
  const writeError = getOrderStoreWriteError(store)
  if (writeError) return { ok: false, store, error: writeError }
  const storage = getSafeLocalStorage()
  if (!storage) {
    return {
      ok: false,
      store,
      error: 'LocalStorage is unavailable in this environment.',
    }
  }
  const cleanStore = cloneStore(store)
  try {
    const raw = JSON.stringify(cleanStore)
    storage.setItem(ORDER_SESSION_STORAGE_KEYS.STORE, raw)
    loadedSnapshots.set(cleanStore, raw)
    return {
      ok: true,
      store: cleanStore,
      error: '',
    }
  } catch (error) {
    return {
      ok: false,
      store,
      error: error instanceof Error ? error.message : 'Failed to save POS order state.',
    }
  }
}

export function updatePreviewTableOccupancy(store, tableCatalog, input, permissionAdapter) {
  const { tableId, status, guestCount } = input
  if (!canManagePreviewOccupancy(permissionAdapter)) {
    return { ok: false, store, error: 'Table occupancy changes are unavailable for this staff account.' }
  }
  const catalog = typeof tableCatalog?.list === 'function' ? tableCatalog.list() : tableCatalog
  const table = catalog?.items?.find(({ id }) => id === tableId)
  if (!table || !Object.values(TABLE_STATUS).includes(status)) {
    return { ok: false, store, error: 'Select a valid table and occupancy status.' }
  }
  const guests = Number(guestCount)
  if (status === TABLE_STATUS.OCCUPIED &&
      (!Number.isInteger(guests) || guests < 1 || guests > (table.seatCapacity ?? MAX_DINE_IN_GUEST_COUNT))) {
    return { ok: false, store, error: 'Enter a guest count within the seating capacity.' }
  }
  const previous = getTableOccupancy(store, tableId)
  const currentParty = previous?.status === TABLE_STATUS.OCCUPIED ? previous : null
  const nextStore = cloneStore(store)
  nextStore.tableOccupancyById[tableId] = status === TABLE_STATUS.OCCUPIED ? {
    status,
    guestCount: guests,
    serverName: currentParty?.serverName || permissionAdapter.actorLabel || '',
    sessionId: currentParty?.sessionId || '',
  } : { status }
  const session = nextStore.sessionsById[currentParty?.sessionId]
  if (status === TABLE_STATUS.OCCUPIED && session?.status === SESSION_STATUSES.ACTIVE &&
      session.serviceType === SERVICE_TYPES.DINE_IN && session.destination?.tableId === tableId) {
    session.destination.guestCount = guests
    session.updatedAt = new Date().toISOString()
  }
  const saved = saveOrderSessionStore(nextStore)
  return saved.ok ? saved : { ...saved, store }
}

function inspectPersistedBillingIntents() {
  const storage = getSafeLocalStorage()
  if (!storage) {
    return {
      ok: false,
      unreadable: true,
      corrupted: false,
      intents: [],
      error: 'LocalStorage is unavailable; cannot verify persisted billing intents.',
    }
  }
  let raw
  try {
    raw = storage.getItem(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS)
  } catch (error) {
    return {
      ok: false,
      unreadable: true,
      corrupted: false,
      intents: [],
      error:
        error instanceof Error
          ? `Unable to read persisted billing intents (${error.message}).`
          : 'Unable to read persisted billing intents.',
    }
  }
  if (raw === null) {
    return { ok: true, unreadable: false, corrupted: false, intents: [], error: '' }
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {
      ok: false,
      unreadable: false,
      corrupted: true,
      intents: [],
      error:
        'Persisted billing intent storage is corrupted. Manual billing reconciliation is required before modifying or resetting order state.',
    }
  }
  if (!isPlainObject(parsed) || parsed.version !== 1 || !isPlainObject(parsed.intentsByKey)) {
    return {
      ok: false,
      unreadable: false,
      corrupted: true,
      intents: [],
      error:
        'Persisted billing intent storage schema is invalid. Manual billing reconciliation is required before modifying or resetting order state.',
    }
  }

  const validIntentStatuses = new Set(['pending', 'uncertain', 'rejected_clean'])
  const intents = []
  for (const [key, entry] of Object.entries(parsed.intentsByKey)) {
    if (!isPlainObject(entry)) {
      return {
        ok: false,
        unreadable: false,
        corrupted: true,
        intents: [],
        error: `Persisted billing intent "${key}" is corrupted. Manual billing reconciliation is required before modifying or resetting order state.`,
      }
    }
    const intentKey = typeof entry.intentKey === 'string' ? entry.intentKey.trim() : ''
    const kind = entry.kind === 'bill' || entry.kind === 'settle' ? entry.kind : ''
    const payloadIdentity =
      typeof entry.payloadIdentity === 'string' ? entry.payloadIdentity.trim() : ''
    const sessionId = typeof entry.sessionId === 'string' ? entry.sessionId.trim() : ''
    const billId = typeof entry.billId === 'string' ? entry.billId.trim() : ''
    const validOrderIds =
      Array.isArray(entry.orderIds) &&
      entry.orderIds.every((id) => typeof id === 'string' && id.trim().length > 0)
    const validSubtotal =
      typeof entry.subtotalPaise === 'number' &&
      Number.isInteger(entry.subtotalPaise) &&
      entry.subtotalPaise >= 0
    if (
      !intentKey ||
      intentKey !== key ||
      !kind ||
      !payloadIdentity ||
      !sessionId ||
      !validIntentStatuses.has(entry.status) ||
      !validOrderIds ||
      !validSubtotal ||
      (kind === 'bill' && entry.orderIds.length === 0) ||
      (kind === 'settle' && !billId)
    ) {
      return {
        ok: false,
        unreadable: false,
        corrupted: true,
        intents: [],
        error: `Persisted billing intent "${key}" has invalid fields. Manual billing reconciliation is required before modifying or resetting order state.`,
      }
    }
    if (entry.handoffPayload !== undefined && entry.handoffPayload !== null) {
      if (
        !isPlainObject(entry.handoffPayload) ||
        (typeof entry.handoffPayload.sessionId === 'string'
          ? entry.handoffPayload.sessionId.trim()
          : '') !== sessionId ||
        (typeof entry.handoffPayload.payloadIdentity === 'string'
          ? entry.handoffPayload.payloadIdentity.trim()
          : '') !== payloadIdentity ||
        !Array.isArray(entry.handoffPayload.orderIds) ||
        entry.handoffPayload.orderIds.length === 0
      ) {
        return {
          ok: false,
          unreadable: false,
          corrupted: true,
          intents: [],
          error: `Persisted billing intent "${key}" has invalid handoff payload metadata. Manual billing reconciliation is required.`,
        }
      }
    }
    if (entry.settlementPayload !== undefined && entry.settlementPayload !== null) {
      if (
        !isPlainObject(entry.settlementPayload) ||
        (typeof entry.settlementPayload.billId === 'string'
          ? entry.settlementPayload.billId.trim()
          : '') !== billId ||
        (typeof entry.settlementPayload.payloadIdentity === 'string'
          ? entry.settlementPayload.payloadIdentity.trim()
          : '') !== payloadIdentity
      ) {
        return {
          ok: false,
          unreadable: false,
          corrupted: true,
          intents: [],
          error: `Persisted billing intent "${key}" has invalid settlement payload metadata. Manual billing reconciliation is required.`,
        }
      }
    }
    intents.push({
      ...entry,
      intentKey,
      kind,
      payloadIdentity,
      sessionId,
      billId,
      externalBillId: typeof entry.externalBillId === 'string' ? entry.externalBillId.trim() : '',
    })
  }

  return { ok: true, unreadable: false, corrupted: false, intents, error: '' }
}

function checkUnresolvedBillingIntentsInStorage(store, orderIds) {
  const targetSet = new Set(
    Array.isArray(orderIds)
      ? orderIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim())
      : [],
  )
  if (targetSet.size === 0) {
    return { ok: true, blockingIntent: null, error: '' }
  }
  const inspected = inspectPersistedBillingIntents()
  if (!inspected.ok) {
    return {
      ok: false,
      blockingIntent: null,
      error: inspected.error,
    }
  }

  const billsById = isPlainObject(store?.billsById) ? store.billsById : {}
  const billsList = Object.values(billsById)

  for (const entry of inspected.intents) {
    if (entry.status !== 'pending' && entry.status !== 'uncertain') {
      continue
    }

    if (entry.kind === 'bill') {
      const reconciledBill = billsList.some((b) => b && b.idempotencyKey === entry.intentKey)
      if (!reconciledBill && entry.orderIds.some((id) => targetSet.has(id.trim()))) {
        return {
          ok: false,
          blockingIntent: entry,
          error: `Order is locked by unresolved billing intent (${entry.intentKey}, ${entry.status}). Retry or reconcile billing before cancelling or changing routing.`,
        }
      }
    } else if (entry.kind === 'settle') {
      const linkedBill = billsById[entry.billId]
      const alreadySettled = Boolean(
        linkedBill &&
          linkedBill.status === BILL_STATUSES.SETTLED &&
          linkedBill.settlementIdempotencyKey === entry.intentKey,
      )
      const coveredOrders = Array.isArray(linkedBill?.orderIds)
        ? linkedBill.orderIds
        : entry.orderIds
      if (!alreadySettled && coveredOrders.some((id) => targetSet.has(String(id).trim()))) {
        return {
          ok: false,
          blockingIntent: entry,
          error: `Order is locked by unresolved settlement intent (${entry.intentKey}, ${entry.status}). Retry or reconcile settlement before cancelling or changing routing.`,
        }
      }
    }
  }

  return { ok: true, blockingIntent: null, error: '' }
}

/**
 * Resets corrupted POS order storage cleanly to an empty store under explicit
 * `orders.storage.recover` authorization and deliberate confirmation (`confirmed: true`).
 *
 * Fails closed and preserves both POS order storage and billing intent storage whenever:
 * - authorization or deliberate confirmation is missing;
 * - billing intent storage is unreadable, corrupted, or contains unresolved (`pending`/`uncertain`)
 *   or external-bill-referencing intents (requires manual reconciliation);
 * - POS order storage is healthy/non-corrupted (prevents destructive reset shortcuts).
 *
 * Never deletes `hrc_orders_billing_intents`.
 */
export function resetOrderSessionStore({ permissionAdapter, confirmed = false } = {}) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.RECOVER_STORAGE,
    'reset corrupted POS order storage',
  )
  if (!perm.ok) {
    return {
      ok: false,
      store: createEmptyOrderSessionStore(),
      error: perm.error,
    }
  }
  if (confirmed !== true) {
    return {
      ok: false,
      store: createEmptyOrderSessionStore(),
      error:
        'Deliberate recovery confirmation is required before resetting POS order storage.',
    }
  }

  const storage = getSafeLocalStorage()
  if (!storage) {
    return {
      ok: false,
      store: createEmptyOrderSessionStore(),
      error: 'LocalStorage is unavailable; cannot verify or reset POS order storage.',
    }
  }

  // Never wipe order state or delete billing intents when billing intents are unreadable,
  // corrupted, or unresolved (external outcome might be unresolved).
  const inspectedIntents = inspectPersistedBillingIntents()
  if (!inspectedIntents.ok) {
    return {
      ok: false,
      store: createEmptyOrderSessionStore(),
      error: inspectedIntents.error,
    }
  }
  const unresolvedIntent = inspectedIntents.intents.find(
    (entry) =>
      entry.status === 'pending' ||
      entry.status === 'uncertain' ||
      Boolean(entry.externalBillId),
  )
  if (unresolvedIntent) {
    return {
      ok: false,
      store: createEmptyOrderSessionStore(),
      error: `Cannot reset POS order storage while unresolved billing/settlement intent (${unresolvedIntent.intentKey}, ${unresolvedIntent.status}) exists. Manual reconciliation is required first.`,
    }
  }

  let rawStore
  try {
    rawStore = storage.getItem(ORDER_SESSION_STORAGE_KEYS.STORE)
  } catch (error) {
    return {
      ok: false,
      store: createEmptyOrderSessionStore(),
      error:
        error instanceof Error
          ? `Unable to verify POS order storage before reset (${error.message}).`
          : 'Unable to verify POS order storage before reset.',
    }
  }

  if (rawStore !== null) {
    const loaded = loadOrderSessionStore()
    if (loaded.ok && !loaded.corrupted) {
      return {
        ok: false,
        store: loaded.store,
        error:
          'POS order storage is not corrupted. Storage reset is restricted to confirmed recovery of corrupted storage.',
      }
    }
  }

  const empty = createEmptyOrderSessionStore()
  loadedSnapshots.set(empty, rawStore)
  const saved = saveOrderSessionStore(empty)
  return {
    ok: saved.ok,
    store: saved.ok ? saved.store : empty,
    error: saved.error,
  }
}

/**
 * Returns all saved DRAFT orders sorted most-recently-updated first.
 * Never fabricates confirmed/open/billed orders.
 *
 * @param {ReturnType<typeof createEmptyOrderSessionStore>} store
 * @returns {Array<Object>}
 */
export function listDraftOrders(store) {
  if (!store || !isPlainObject(store.ordersById)) {
    return []
  }
  return Object.values(store.ordersById)
    .filter((order) => order && order.status === ORDER_STATUSES.DRAFT)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
}

/**
 * Checks whether another active DRAFT order already occupies the target destination.
 * Takeaway orders always receive unique pickup tokens and therefore do not conflict on create.
 */
export function findActiveDraftConflict(
  store,
  serviceType,
  normalizedDetails,
  excludeOrderId = null,
) {
  const drafts = listDraftOrders(store)
  for (const order of drafts) {
    if (excludeOrderId && order.orderId === excludeOrderId) {
      continue
    }
    if (order.serviceType !== serviceType) {
      continue
    }
    if (
      serviceType === SERVICE_TYPES.DINE_IN &&
      order.serviceDetails?.tableId === normalizedDetails.tableId
    ) {
      return order
    }
    if (serviceType === SERVICE_TYPES.ROOM_SERVICE) {
      if (order.serviceDetails?.roomId === normalizedDetails.roomId) {
        return order
      }
      if (
        normalizedDetails.stayRef &&
        order.serviceDetails?.stayRef &&
        order.serviceDetails.stayRef.toUpperCase() ===
          normalizedDetails.stayRef.toUpperCase()
      ) {
        return order
      }
    }
  }
  return null
}

/**
 * Looks up an existing active DRAFT order by table, room/stay reference, or active takeaway token.
 * - Rejects retired takeaway tokens explicitly (never reactivates).
 * - Never matches non-draft orders.
 *
 * @param {Object} store
 * @param {{
 *   serviceType?: 'dine-in' | 'takeaway' | 'room-service',
 *   tableId?: string,
 *   roomId?: string,
 *   stayRef?: string,
 *   takeawayToken?: string,
 * }} query
 * @returns {{ ok: boolean, order: Object | null, retired: boolean, error: string }}
 */
export function lookupDraftOrder(store, query = {}) {
  const drafts = listDraftOrders(store)
  const serviceType = query?.serviceType

  if (serviceType === SERVICE_TYPES.TAKEAWAY || query?.takeawayToken !== undefined) {
    const token = normalizeTakeawayToken(query?.takeawayToken)
    if (!token) {
      return {
        ok: false,
        order: null,
        retired: false,
        error: 'Enter an active takeaway pickup token (for example, TK-101).',
      }
    }
    if (
      store?.retiredTokens &&
      Object.prototype.hasOwnProperty.call(store.retiredTokens, token)
    ) {
      return {
        ok: false,
        order: null,
        retired: true,
        error: `Takeaway token ${token} has been retired and cannot be reactivated.`,
      }
    }
    const matched =
      drafts.find(
        (order) =>
          order.serviceType === SERVICE_TYPES.TAKEAWAY &&
          normalizeTakeawayToken(order.serviceDetails?.takeawayToken) === token,
      ) || null

    if (!matched) {
      const submittedTokenMatch = Object.values(store?.ordersById || {}).find(
        (order) =>
          order &&
          order.status !== ORDER_STATUSES.DRAFT &&
          order.status !== ORDER_STATUSES.CANCELLED &&
          (normalizeTakeawayToken(order.serviceDetails?.takeawayToken) === token ||
            normalizeTakeawayToken(order.fulfillment?.linkedTakeawayToken) === token),
      )
      if (submittedTokenMatch) {
        return {
          ok: false,
          order: null,
          retired: false,
          error: `Takeaway token ${token} belongs to submitted order ${submittedTokenMatch.orderNumber}.`,
        }
      }
      return {
        ok: false,
        order: null,
        retired: false,
        error: `No unsubmitted takeaway order was found for token ${token}.`,
      }
    }
    return {
      ok: true,
      order: matched,
      retired: false,
      error: '',
    }
  }

  if (serviceType === SERVICE_TYPES.DINE_IN || query?.tableId) {
    const tableId = typeof query?.tableId === 'string' ? query.tableId.trim() : ''
    if (!tableId) {
      return {
        ok: false,
        order: null,
        retired: false,
        error: 'Select a table to look up its unsubmitted order.',
      }
    }
    const matched =
      drafts.find(
        (order) =>
          order.serviceType === SERVICE_TYPES.DINE_IN &&
          order.serviceDetails?.tableId === tableId,
      ) || null
    if (!matched) {
      return {
        ok: false,
        order: null,
        retired: false,
        error: 'No unsubmitted order was found for the selected table.',
      }
    }
    return {
      ok: true,
      order: matched,
      retired: false,
      error: '',
    }
  }

  if (serviceType === SERVICE_TYPES.ROOM_SERVICE || query?.roomId || query?.stayRef) {
    const roomId = typeof query?.roomId === 'string' ? query.roomId.trim() : ''
    const stayRef = typeof query?.stayRef === 'string' ? query.stayRef.trim().toUpperCase() : ''
    if (!roomId && !stayRef) {
      return {
        ok: false,
        order: null,
        retired: false,
        error: 'Select a room or enter a stay reference to look up an unsubmitted order.',
      }
    }
    const matched =
      drafts.find((order) => {
        if (order.serviceType !== SERVICE_TYPES.ROOM_SERVICE) {
          return false
        }
        if (roomId && order.serviceDetails?.roomId === roomId) {
          return true
        }
        if (
          stayRef &&
          order.serviceDetails?.stayRef &&
          order.serviceDetails.stayRef.toUpperCase() === stayRef
        ) {
          return true
        }
        return false
      }) || null

    if (!matched) {
      return {
        ok: false,
        order: null,
        retired: false,
        error: 'No unsubmitted order was found for that room or stay reference.',
      }
    }
    return {
      ok: true,
      order: matched,
      retired: false,
      error: '',
    }
  }

  return {
    ok: false,
    order: null,
    retired: false,
    error: 'Provide a table, room/stay reference, or takeaway token to look up.',
  }
}

/**
 * Formats a concise human-readable destination summary for sessions, KOTs, and billing.
 */
export function formatDestinationSummary(serviceType, details = {}) {
  if (serviceType === SERVICE_TYPES.DINE_IN) {
    const tablePart = details.tableCode || details.tableLabel || details.tableId || 'Table'
    const guestCount = details.guestCount
    if (typeof guestCount === 'number' && guestCount >= 1) {
      return `Dine-In · ${tablePart} · ${guestCount === 1 ? '1 guest' : `${guestCount} guests`}`
    }
    return `Dine-In · ${tablePart}`
  }
  if (serviceType === SERVICE_TYPES.TAKEAWAY) {
    const tokenPart = details.takeawayToken || 'Takeaway'
    const timingPart =
      details.pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED &&
      details.scheduledTime
        ? `Scheduled ${formatScheduledPickupDisplay(details.scheduledTime)}`
        : 'ASAP'
    const namePart = details.customerName ? ` · ${details.customerName}` : ''
    return `Takeaway · ${tokenPart} · ${timingPart}${namePart}`
  }
  if (serviceType === SERVICE_TYPES.ROOM_SERVICE) {
    const roomPart = details.roomNumber ? `Room ${details.roomNumber}` : details.roomId || 'Room'
    const stayPart = details.stayRef ? ` · ${details.stayRef}` : ''
    return `Room Service · ${roomPart}${stayPart}`
  }
  return ''
}

/**
 * Formats the effective operational routing summary, distinguishing table-linked
 * takeaway packaging (`Takeaway · TK-... · deliver to T-...`) from standard
 * Dine-In, Room Service, and standalone Takeaway.
 */
export function formatEffectiveDestinationSummary(
  serviceType,
  details = {},
  fulfillment = null,
) {
  if (
    serviceType === SERVICE_TYPES.DINE_IN &&
    fulfillment?.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY &&
    fulfillment?.linkedTakeawayToken
  ) {
    const tablePart =
      fulfillment.deliveryTableCode ||
      details.tableCode ||
      fulfillment.deliveryTableLabel ||
      details.tableLabel ||
      fulfillment.deliveryTableId ||
      details.tableId ||
      'Table'
    return `Takeaway · ${fulfillment.linkedTakeawayToken} · deliver to ${tablePart}`
  }
  return formatDestinationSummary(serviceType, details)
}

/**
 * Returns structured effective operational destination metadata for an order.
 */
export function getEffectiveOrderDestination(order) {
  if (!order) {
    return {
      serviceType: '',
      fulfillmentMethod: '',
      isTableLinkedTakeaway: false,
      summary: '',
      token: '',
      tableId: '',
      tableCode: '',
      roomId: '',
      roomNumber: '',
      stayRef: '',
    }
  }
  const fulfillment = normalizeFulfillment(
    order.fulfillment,
    order.serviceType,
    order.serviceDetails,
  )
  const isTableLinkedTakeaway =
    order.serviceType === SERVICE_TYPES.DINE_IN &&
    fulfillment.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY &&
    Boolean(fulfillment.linkedTakeawayToken)
  const token = isTableLinkedTakeaway
    ? fulfillment.linkedTakeawayToken
    : normalizeTakeawayToken(order.serviceDetails?.takeawayToken)

  return {
    serviceType: order.serviceType,
    fulfillmentMethod: fulfillment.method,
    isTableLinkedTakeaway,
    summary: formatEffectiveDestinationSummary(
      order.serviceType,
      order.serviceDetails,
      fulfillment,
    ),
    token,
    tableId: fulfillment.deliveryTableId || order.serviceDetails?.tableId || '',
    tableCode: fulfillment.deliveryTableCode || order.serviceDetails?.tableCode || '',
    roomId: order.serviceDetails?.roomId || '',
    roomNumber: order.serviceDetails?.roomNumber || '',
    stayRef: order.serviceDetails?.stayRef || '',
  }
}

/**
 * Formats a concise human-readable service summary label for headers, active orders, and lists.
 */
export function formatOrderServiceSummary(order) {
  if (!order || !order.serviceDetails) {
    return ''
  }
  return formatEffectiveDestinationSummary(
    order.serviceType,
    order.serviceDetails,
    order.fulfillment,
  )
}

/**
 * Finds an ACTIVE session matching a physical table, room/stay, or active takeaway token.
 * Never returns closed sessions or retired takeaway tokens.
 */
export function findActiveSessionByDestination(store, query = {}) {
  if (!store || !isPlainObject(store.sessionsById)) {
    return null
  }
  const serviceType = query?.serviceType
  const sessions = Object.values(store.sessionsById).filter(
    (s) => s && s.status === SESSION_STATUSES.ACTIVE,
  )

  if (serviceType === SERVICE_TYPES.DINE_IN) {
    const tableId = typeof query.tableId === 'string' ? query.tableId.trim() : ''
    if (!tableId) {
      return null
    }
    return (
      sessions.find(
        (s) => s.serviceType === SERVICE_TYPES.DINE_IN && s.destination?.tableId === tableId,
      ) || null
    )
  }

  if (serviceType === SERVICE_TYPES.ROOM_SERVICE) {
    const roomId = typeof query.roomId === 'string' ? query.roomId.trim() : ''
    const stayRef = typeof query.stayRef === 'string' ? query.stayRef.trim().toUpperCase() : ''
    if (!roomId && !stayRef) {
      return null
    }
    return (
      sessions.find((s) => {
        if (s.serviceType !== SERVICE_TYPES.ROOM_SERVICE) {
          return false
        }
        const sessRoom = s.destination?.roomId || ''
        const sessStay = (s.destination?.stayRef || '').toUpperCase()
        if (roomId && sessRoom !== roomId) {
          return false
        }
        if (stayRef && sessStay && sessStay !== stayRef) {
          return false
        }
        return Boolean(roomId ? sessRoom === roomId : sessStay === stayRef)
      }) || null
    )
  }

  if (serviceType === SERVICE_TYPES.TAKEAWAY) {
    const token = normalizeTakeawayToken(query.takeawayToken)
    if (!token || store.retiredTokens?.[token]) {
      return null
    }
    return (
      sessions.find(
        (s) =>
          s.serviceType === SERVICE_TYPES.TAKEAWAY &&
          normalizeTakeawayToken(s.destination?.takeawayToken) === token,
      ) || null
    )
  }

  return null
}

/**
 * Computes independent, non-overlapping lifecycle, kitchen, and billing/settlement
 * status descriptors for an order without misclassifying fulfilled-but-unbilled
 * or paid-but-uncollected orders.
 *
 * @param {Object | null | undefined} order
 * @param {Object | null | undefined} [kot]
 * @param {Object | null | undefined} [bill]
 */
export function getOrderIndependentStatuses(order, kot = null, bill = null) {
  if (!order) {
    return {
      lifecycle: { id: 'unknown', label: 'Unknown' },
      kitchen: { id: 'none', label: 'No KOT' },
      billing: { id: 'not-applicable', label: 'N/A' },
      isPriorRecord: false,
      isActiveRecord: false,
    }
  }

  let lifecycle
  if (order.status === ORDER_STATUSES.DRAFT) {
    lifecycle = { id: ORDER_STATUSES.DRAFT, label: 'Unsubmitted' }
  } else if (order.status === ORDER_STATUSES.DECLINED || kot?.status === KOT_STATUSES.DECLINED) {
    lifecycle = { id: ORDER_STATUSES.DECLINED, label: 'Declined' }
  } else if (order.status === ORDER_STATUSES.OPEN) {
    lifecycle = { id: ORDER_STATUSES.OPEN, label: 'Open (Confirmed)' }
  } else if (order.status === ORDER_STATUSES.BILLED) {
    lifecycle = { id: ORDER_STATUSES.BILLED, label: 'Billed' }
  } else if (order.status === ORDER_STATUSES.CANCELLED) {
    lifecycle = { id: ORDER_STATUSES.CANCELLED, label: 'Cancelled' }
  } else {
    lifecycle = { id: String(order.status || 'unknown'), label: String(order.status || 'Unknown') }
  }

  let kitchen
  if (!kot) {
    kitchen = {
      id: KITCHEN_FILTER_STATUSES.NONE,
      label: order.status === ORDER_STATUSES.DRAFT ? 'Not Sent' : 'No KOT',
    }
  } else if (kot.status === KOT_STATUSES.PENDING) {
    kitchen = { id: KOT_STATUSES.PENDING, label: 'Pending' }
  } else if (kot.status === KOT_STATUSES.PREPARING) {
    kitchen = { id: KOT_STATUSES.PREPARING, label: 'Preparing' }
  } else if (kot.status === KOT_STATUSES.READY) {
    kitchen = { id: KOT_STATUSES.READY, label: 'Ready' }
  } else if (kot.status === KOT_STATUSES.FULFILLED) {
    kitchen = { id: KOT_STATUSES.FULFILLED, label: 'Fulfilled' }
  } else if (kot.status === KOT_STATUSES.DECLINED) {
    kitchen = { id: KOT_STATUSES.DECLINED, label: 'Declined' }
  } else if (kot.status === KOT_STATUSES.CANCELLED) {
    kitchen = { id: KOT_STATUSES.CANCELLED, label: 'Cancelled' }
  } else {
    kitchen = { id: String(kot.status), label: String(kot.status) }
  }

  let billing
  if (order.status === ORDER_STATUSES.DRAFT) {
    billing = { id: BILLING_FILTER_STATES.NOT_APPLICABLE, label: 'Unsubmitted' }
  } else if (order.status === ORDER_STATUSES.CANCELLED) {
    billing = { id: BILLING_FILTER_STATES.NOT_APPLICABLE, label: 'Cancelled' }
  } else if (order.status === ORDER_STATUSES.DECLINED) {
    billing = { id: BILLING_FILTER_STATES.NOT_APPLICABLE, label: 'No charge' }
  } else if (order.status === ORDER_STATUSES.OPEN && !order.billId) {
    billing = { id: BILLING_FILTER_STATES.UNBILLED, label: 'Unbilled' }
  } else if (
    bill?.status === BILL_STATUSES.SETTLED ||
    order.settlementStatus === BILL_STATUSES.SETTLED
  ) {
    billing = { id: BILLING_FILTER_STATES.SETTLED, label: 'Settled' }
  } else {
    billing = { id: BILLING_FILTER_STATES.UNSETTLED, label: 'Awaiting Payment' }
  }

  // All services: paid-but-unfulfilled orders remain active until BOTH settled AND fulfilled.
  const isCompletedRecord =
    order.status === ORDER_STATUSES.BILLED &&
    billing.id === BILLING_FILTER_STATES.SETTLED &&
    kitchen.id === KOT_STATUSES.FULFILLED

  const isPriorRecord =
    order.status === ORDER_STATUSES.CANCELLED || order.status === ORDER_STATUSES.DECLINED || isCompletedRecord

  return {
    lifecycle,
    kitchen,
    billing,
    isPriorRecord,
    isActiveRecord: !isPriorRecord,
  }
}

/**
 * Computes a live operational summary for a session, including its orders, KOTs,
 * non-double-counted financial subtotals, whether a new round can be started,
 * and whether it can close.
 */
export function getSessionSummary(store, sessionId, menuItems = []) {
  const session = store?.sessionsById?.[sessionId] || null
  if (!session) {
    return null
  }
  const orders = (session.orderIds || [])
    .map((id) => store.ordersById?.[id])
    .filter(Boolean)
  const draftOrder = orders.find((o) => o.status === ORDER_STATUSES.DRAFT) || null
  const submittedOrders = orders.filter(
    (o) => o.status === ORDER_STATUSES.OPEN || o.status === ORDER_STATUSES.BILLED,
  )
  const openUnbilledOrders = orders.filter(
    (o) => o.status === ORDER_STATUSES.OPEN && !o.billId,
  )
  const billedOrders = orders.filter((o) => o.status === ORDER_STATUSES.BILLED && o.billId)
  const cancelledOrders = orders.filter((o) => o.status === ORDER_STATUSES.CANCELLED)
  const kots = submittedOrders
    .map((o) => (o.kotId ? store.kotsById?.[o.kotId] : null))
    .filter(Boolean)

  const sessionBills = Object.values(store?.billsById || {}).filter(
    (b) => b && b.sessionId === sessionId,
  )
  const unsettledBills = sessionBills.filter((b) => b.status !== BILL_STATUSES.SETTLED)
  const settledBills = sessionBills.filter((b) => b.status === BILL_STATUSES.SETTLED)

  let unbilledSubtotalPaise = 0
  for (const ord of openUnbilledOrders) {
    const snap = ord.submittedSnapshot
    const ordPaise =
      typeof snap?.subtotalPaise === 'number' && Number.isInteger(snap.subtotalPaise)
        ? snap.subtotalPaise
        : toPaise(snap?.subtotalINR || 0)
    unbilledSubtotalPaise += ordPaise
  }

  let billedUnsettledPaise = 0
  let settledPaise = 0
  const billIdsCounted = new Set()

  for (const bill of sessionBills) {
    billIdsCounted.add(bill.billId)
    const billPaise =
      typeof bill.subtotalPaise === 'number' && Number.isInteger(bill.subtotalPaise)
        ? bill.subtotalPaise
        : toPaise(bill.subtotalINR || 0)
    if (bill.status === BILL_STATUSES.SETTLED) {
      settledPaise += billPaise
    } else {
      billedUnsettledPaise += billPaise
    }
  }

  // Fallback only if a billed order references a bill missing from billsById (never double-count)
  for (const ord of billedOrders) {
    if (ord.billId && billIdsCounted.has(ord.billId)) {
      continue
    }
    const snap = ord.submittedSnapshot
    const ordPaise =
      typeof snap?.subtotalPaise === 'number' && Number.isInteger(snap.subtotalPaise)
        ? snap.subtotalPaise
        : toPaise(snap?.subtotalINR || 0)
    if (ord.settlementStatus === BILL_STATUSES.SETTLED) {
      settledPaise += ordPaise
    } else {
      billedUnsettledPaise += ordPaise
    }
  }

  let draftEstimatePaise = 0
  if (draftOrder) {
    const draftRec = reconcileCartWithCatalog(draftOrder.cart?.items || [], menuItems)
    draftEstimatePaise = draftRec.subtotalPaise
  }

  const activeOrders = []
  const priorOrders = []
  for (const ord of orders) {
    const kot = ord.kotId ? store.kotsById?.[ord.kotId] || null : null
    const bill = ord.billId ? store.billsById?.[ord.billId] || null : null
    const st = getOrderIndependentStatuses(ord, kot, bill)
    if (st.isPriorRecord) {
      priorOrders.push(ord)
    } else {
      activeOrders.push(ord)
    }
  }

  const closeCheck = canCloseServiceSession(store, sessionId)

  return {
    session,
    orders,
    activeOrders,
    priorOrders,
    draftOrder,
    submittedOrders,
    openUnbilledOrders,
    billedOrders,
    cancelledOrders,
    kots,
    sessionBills,
    unsettledBills,
    settledBills,
    unbilledSubtotalPaise,
    unbilledSubtotalINR: fromPaise(unbilledSubtotalPaise),
    billedUnsettledPaise,
    billedUnsettledINR: fromPaise(billedUnsettledPaise),
    settledPaise,
    settledINR: fromPaise(settledPaise),
    draftEstimatePaise,
    draftEstimateINR: fromPaise(draftEstimatePaise),
    canAddNewOrder: canSessionAcceptNewOrder(session, store.ordersById),
    canClose: closeCheck.ok,
    closeBlockReasons: closeCheck.reasons,
  }
}

/**
 * Retires a takeaway token immutably on a mutable cloned store if not already retired.
 */
export function retireTakeawayTokenOnStore(store, token, { sessionId = '', orderId = '', reason = 'retired', now } = {}) {
  const cleanToken = normalizeTakeawayToken(token)
  if (!cleanToken) {
    return
  }
  const timestamp = now || new Date().toISOString()
  if (!store.retiredTokens[cleanToken]) {
    store.retiredTokens[cleanToken] = {
      token: cleanToken,
      sessionId,
      orderId,
      retiredAt: timestamp,
      reason,
    }
  }
}

/**
 * Checks whether a takeaway session has satisfied retirement conditions:
 * settled (paid) AND collected/fulfilled (or cancelled).
 * Paid-but-uncollected takeaway remains active!
 */
export function retireTakeawaySessionIfEligible(store, sessionId, now) {
  const session = store?.sessionsById?.[sessionId]
  if (!session || session.serviceType !== SERVICE_TYPES.TAKEAWAY) {
    return false
  }
  const orders = (session.orderIds || []).map((id) => store.ordersById?.[id]).filter(Boolean)
  const primaryOrder = orders.find((o) => o.status !== ORDER_STATUSES.CANCELLED) || null
  if (!primaryOrder) {
    return false
  }
  const kot = primaryOrder.kotId ? store.kotsById?.[primaryOrder.kotId] : null
  const bill = primaryOrder.billId ? store.billsById?.[primaryOrder.billId] : null
  const isSettled =
    primaryOrder.settlementStatus === BILL_STATUSES.SETTLED ||
    bill?.status === BILL_STATUSES.SETTLED
  const isFulfilled = kot?.status === KOT_STATUSES.FULFILLED

  if (isSettled && isFulfilled) {
    const timestamp = now || new Date().toISOString()
    session.status = SESSION_STATUSES.CLOSED
    session.closedAt = timestamp
    session.updatedAt = timestamp
    session.closeReason = 'settled-and-fulfilled'
    retireTakeawayTokenOnStore(
      store,
      session.destination?.takeawayToken || primaryOrder.serviceDetails?.takeawayToken,
      {
        sessionId: session.sessionId,
        orderId: primaryOrder.orderId,
        reason: 'settled-and-fulfilled',
        now: timestamp,
      },
    )
    return true
  }
  return false
}

/**
 * Retires a table-linked takeaway token ONLY when the order is BOTH settled AND its
 * linked KOT is fulfilled (in either order), WITHOUT closing the parent Dine-In session.
 */
export function retireLinkedTakeawayTokenIfEligible(store, orderId, now) {
  const order = store?.ordersById?.[orderId]
  if (
    !order ||
    order.serviceType !== SERVICE_TYPES.DINE_IN ||
    order.fulfillment?.method !== FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY
  ) {
    return false
  }
  const linkedToken = normalizeTakeawayToken(order.fulfillment?.linkedTakeawayToken)
  if (!linkedToken || order.fulfillment?.tokenRetired) {
    return false
  }
  const kot = order.kotId ? store.kotsById?.[order.kotId] : null
  const bill = order.billId ? store.billsById?.[order.billId] : null
  const isSettled =
    order.settlementStatus === BILL_STATUSES.SETTLED ||
    bill?.status === BILL_STATUSES.SETTLED
  const isFulfilled = kot?.status === KOT_STATUSES.FULFILLED

  if (isSettled && isFulfilled) {
    const timestamp = now || new Date().toISOString()
    retireTakeawayTokenOnStore(store, linkedToken, {
      sessionId: order.sessionId,
      orderId: order.orderId,
      reason: 'settled-and-fulfilled',
      now: timestamp,
    })
    order.fulfillment.tokenRetired = true
    order.fulfillment.tokenRetiredAt = timestamp
    if (kot?.fulfillment) {
      kot.fulfillment.tokenRetired = true
      kot.fulfillment.tokenRetiredAt = timestamp
    }
    return true
  }
  return false
}

/**
 * Validates service form input and creates a DRAFT order.
 * - For Dine-In and Room Service: if an active session already exists at that destination
 *   with NO active draft, reuses that sessionId and creates a NEW independent order (round 2+)
 *   without requiring repeated customer details.
 * - If an unsubmitted order already exists at that destination, rejects with `conflictOrder`.
 * - For Takeaway: always creates a brand-new independent session + order + unique token.
 */
export function createDraftOrder(
  store,
  {
    serviceType,
    detailsInput = {},
    initialCartItems = [],
    requireExplicitTableSession = false,
    tableSessionId,
    tableCatalog,
    roomCatalog,
    nowDate,
    permissionAdapter,
  } = {},
) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.CREATE_ORDERS,
    'create an unsubmitted order',
  )
  if (!perm.ok) {
    return {
      ok: false,
      store,
      order: null,
      error: perm.error,
      fieldErrors: {},
      conflictOrder: null,
    }
  }

  // Check if Dine-In or Room Service targets an existing active session so repeated
  // guestCount / guest details can be inherited automatically when omitted
  const preInput = isPlainObject(detailsInput) ? { ...detailsInput } : {}
  let existingTargetSession = null
  if (serviceType === SERVICE_TYPES.DINE_IN && typeof preInput.tableId === 'string' && preInput.tableId.trim()) {
    existingTargetSession = findActiveSessionByDestination(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      tableId: preInput.tableId.trim(),
    })
    if (tableSessionId) {
      const matchingSessions = Object.values(store.sessionsById).filter((session) =>
        session?.status === SESSION_STATUSES.ACTIVE &&
        session.serviceType === SERVICE_TYPES.DINE_IN &&
        session.destination?.tableId === preInput.tableId.trim())
      if (matchingSessions.length !== 1 || existingTargetSession?.sessionId !== tableSessionId ||
          (permissionAdapter?.mode === 'preview' && !isCurrentTableParty(store, existingTargetSession))) {
        return {
          ok: false, store, order: null, fieldErrors: {}, conflictOrder: null,
          error: 'Review the table’s current dining session in Tables before adding a round.',
        }
      }
    } else if (existingTargetSession && (requireExplicitTableSession || canManagePreviewOccupancy(permissionAdapter))) {
      return {
        ok: false, store, order: null, fieldErrors: {}, conflictOrder: null,
        error: 'This table has an open dining session. Open Tables to add a round for the same party or resolve the earlier session.',
      }
    }
    if (existingTargetSession) {
      if (
        (preInput.guestCount === undefined || preInput.guestCount === null || preInput.guestCount === '') &&
        typeof existingTargetSession.destination?.guestCount === 'number'
      ) {
        preInput.guestCount = existingTargetSession.destination.guestCount
      }
      if (!preInput.guestName && existingTargetSession.destination?.guestName) {
        preInput.guestName = existingTargetSession.destination.guestName
      }
    }
  } else if (
    serviceType === SERVICE_TYPES.ROOM_SERVICE &&
    typeof preInput.roomId === 'string' &&
    preInput.roomId.trim()
  ) {
    existingTargetSession = findActiveSessionByDestination(store, {
      serviceType: SERVICE_TYPES.ROOM_SERVICE,
      roomId: preInput.roomId.trim(),
      stayRef: typeof preInput.stayRef === 'string' ? preInput.stayRef.trim() : '',
    })
    if (existingTargetSession) {
      if (!preInput.stayRef && existingTargetSession.destination?.stayRef) {
        preInput.stayRef = existingTargetSession.destination.stayRef
      }
      if (!preInput.guestName && existingTargetSession.destination?.guestName) {
        preInput.guestName = existingTargetSession.destination.guestName
      }
    }
  }

  const validation = validateServiceFormInput(serviceType, preInput, {
    tableCatalog,
    roomCatalog,
    nowDate,
  })
  if (!validation.ok) {
    return {
      ok: false,
      store,
      order: null,
      error: validation.errorSummary,
      fieldErrors: validation.fieldErrors,
      conflictOrder: null,
    }
  }

  const normalizedDetails = { ...validation.normalizedDetails }
  const conflictOrder = findActiveDraftConflict(store, serviceType, normalizedDetails)
  if (conflictOrder) {
    const label =
      serviceType === SERVICE_TYPES.DINE_IN
        ? normalizedDetails.tableCode || normalizedDetails.tableLabel
        : `Room ${normalizedDetails.roomNumber}`
    return {
      ok: false,
      store,
      order: null,
      error: `${label} already has an unsubmitted order (${conflictOrder.orderNumber}). Resume that order.`,
      fieldErrors: {},
      conflictOrder,
    }
  }

  const nextStore = cloneStore(store)
  const now = new Date().toISOString()
  const orderId = generateUniqueInternalId('ord', nextStore.ordersById)
  const { orderNumber, nextOrderSeq } = allocateOrderNumber(nextStore)
  nextStore.nextOrderSeq = nextOrderSeq

  if (serviceType === SERVICE_TYPES.TAKEAWAY) {
    const { takeawayToken, nextTokenSeq } = allocateTakeawayToken(nextStore)
    nextStore.nextTokenSeq = nextTokenSeq
    normalizedDetails.takeawayToken = takeawayToken
  }

  const { items: cleanInitialCart } = normalizeCartLines(initialCartItems)
  const destinationKey = buildDestinationKey(serviceType, normalizedDetails)

  let sessionId
  if (
    existingTargetSession &&
    (serviceType === SERVICE_TYPES.DINE_IN || serviceType === SERVICE_TYPES.ROOM_SERVICE) &&
    nextStore.sessionsById[existingTargetSession.sessionId]
  ) {
    sessionId = existingTargetSession.sessionId
    const targetSession = nextStore.sessionsById[sessionId]
    targetSession.orderIds.push(orderId)
    targetSession.activeOrderId = orderId
    targetSession.updatedAt = now
  } else {
    sessionId = generateUniqueInternalId('sess', nextStore.sessionsById)
    nextStore.sessionsById[sessionId] = {
      sessionId,
      serviceType,
      status: SESSION_STATUSES.ACTIVE,
      destination: {
        tableId: normalizedDetails.tableId || '',
        tableCode: normalizedDetails.tableCode || '',
        tableLabel: normalizedDetails.tableLabel || '',
        guestCount: normalizedDetails.guestCount ?? null,
        guestName: normalizedDetails.guestName || '',
        roomId: normalizedDetails.roomId || '',
        roomNumber: normalizedDetails.roomNumber || '',
        roomLabel: normalizedDetails.roomLabel || '',
        stayRef: normalizedDetails.stayRef || '',
        isMockStayRef: Boolean(normalizedDetails.isMockStayRef),
        takeawayToken: normalizedDetails.takeawayToken || '',
        customerName: normalizedDetails.customerName || '',
        phone: normalizedDetails.phone || '',
      },
      activeOrderId: orderId,
      orderIds: [orderId],
      createdAt: now,
      updatedAt: now,
      closedAt: null,
      closeReason: '',
    }
  }

  const orderRecord = {
    orderId,
    orderNumber,
    sessionId,
    status: ORDER_STATUSES.DRAFT,
    serviceType,
    serviceDetails: normalizedDetails,
    fulfillment: deriveDefaultFulfillment(serviceType, normalizedDetails),
    serviceRevision: 0,
    serviceAmendmentHistory: [],
    destinationKey,
    generalInstructions: normalizedDetails.instructions || '',
    cart: {
      version: CART_SCHEMA_VERSION,
      updatedAt: cleanInitialCart.length > 0 ? now : null,
      items: cleanInitialCart,
    },
    kotId: null,
    kotIds: [],
    submittedSnapshot: null,
    submissionIdempotencyKey: null,
    billId: null,
    billingStatus: 'unbilled',
    settlementStatus: BILL_STATUSES.UNSETTLED,
    confirmedAt: null,
    billedAt: null,
    settledAt: null,
    cancelledAt: null,
    cancelReason: '',
    cancellationType: null,
    priorKitchenStatus: null,
    cancelledByActorRef: null,
    discardedDraftSnapshot: null,
    createdAt: now,
    updatedAt: now,
  }

  nextStore.ordersById[orderId] = orderRecord
  nextStore.activeOrderId = orderId
  if (serviceType === SERVICE_TYPES.DINE_IN) {
    associateTableParty(nextStore, sessionId, normalizedDetails, permissionAdapter)
  }

  const saved = saveOrderSessionStore(nextStore)
  if (!saved.ok) {
    return {
      ok: false,
      store,
      order: null,
      error: saved.error,
      fieldErrors: {},
      conflictOrder: null,
    }
  }

  return {
    ok: true,
    store: saved.store,
    order: saved.store.ordersById[orderId],
    error: '',
    fieldErrors: {},
    conflictOrder: null,
  }
}

/**
 * Creates a brand-new independent DRAFT order inside an existing active Dine-In or Room Service
 * session without requiring staff to re-enter party/stay/customer details.
 */
export function createNewOrderInSession(
  store,
  sessionId,
  { instructions = '', permissionAdapter } = {},
) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.CREATE_ORDERS,
    'start a new order in an active session',
  )
  if (!perm.ok) {
    return { ok: false, store, order: null, error: perm.error, conflictOrder: null }
  }

  const session = store?.sessionsById?.[sessionId] || null
  if (!session || session.status !== SESSION_STATUSES.ACTIVE) {
    return {
      ok: false,
      store,
      order: null,
      error: 'Active service session could not be found.',
      conflictOrder: null,
    }
  }

  if (session.serviceType === SERVICE_TYPES.TAKEAWAY) {
    return {
      ok: false,
      store,
      order: null,
      error: 'Takeaway allows only one order per session and token. Start a new Takeaway order instead.',
      conflictOrder: null,
    }
  }

  if (session.serviceType === SERVICE_TYPES.DINE_IN &&
      permissionAdapter?.mode === 'preview' && !isCurrentTableParty(store, session)) {
    return {
      ok: false, store, order: null, conflictOrder: null,
      error: 'This dining session belongs to an earlier party. Review its orders and close the session before starting a new order.',
    }
  }

  const existingDraft = (session.orderIds || [])
    .map((id) => store.ordersById?.[id])
    .find((o) => o && o.status === ORDER_STATUSES.DRAFT)
  if (existingDraft) {
    return {
      ok: false,
      store,
      order: null,
      error: `Session already has an unsubmitted order (${existingDraft.orderNumber}). Resume that order.`,
      conflictOrder: existingDraft,
    }
  }

  const cleanInstructions =
    typeof instructions === 'string' ? instructions.trim().slice(0, MAX_INSTRUCTIONS_LENGTH) : ''

  const dest = session.destination || {}
  const serviceDetails =
    session.serviceType === SERVICE_TYPES.DINE_IN
      ? {
          tableId: dest.tableId,
          tableCode: dest.tableCode || dest.tableId,
          tableLabel: dest.tableLabel || dest.tableId,
          guestCount: dest.guestCount || 1,
          guestName: dest.guestName || '',
          instructions: cleanInstructions,
        }
      : {
          roomId: dest.roomId,
          roomNumber: dest.roomNumber || dest.roomId,
          roomLabel: dest.roomLabel || dest.roomId,
          stayRef: dest.stayRef || '',
          isMockStayRef: Boolean(dest.isMockStayRef),
          guestName: dest.guestName || '',
          instructions: cleanInstructions,
        }

  const nextStore = cloneStore(store)
  const now = new Date().toISOString()
  const orderId = generateUniqueInternalId('ord', nextStore.ordersById)
  const { orderNumber, nextOrderSeq } = allocateOrderNumber(nextStore)
  nextStore.nextOrderSeq = nextOrderSeq

  const orderRecord = {
    orderId,
    orderNumber,
    sessionId,
    status: ORDER_STATUSES.DRAFT,
    serviceType: session.serviceType,
    serviceDetails,
    fulfillment: deriveDefaultFulfillment(session.serviceType, serviceDetails),
    serviceRevision: 0,
    serviceAmendmentHistory: [],
    destinationKey: buildDestinationKey(session.serviceType, serviceDetails),
    generalInstructions: cleanInstructions,
    cart: {
      version: CART_SCHEMA_VERSION,
      updatedAt: null,
      items: [],
    },
    kotId: null,
    kotIds: [],
    submittedSnapshot: null,
    submissionIdempotencyKey: null,
    billId: null,
    billingStatus: 'unbilled',
    settlementStatus: BILL_STATUSES.UNSETTLED,
    confirmedAt: null,
    billedAt: null,
    settledAt: null,
    cancelledAt: null,
    cancelReason: '',
    cancellationType: null,
    priorKitchenStatus: null,
    cancelledByActorRef: null,
    discardedDraftSnapshot: null,
    createdAt: now,
    updatedAt: now,
  }

  nextStore.sessionsById[sessionId].orderIds.push(orderId)
  if (session.serviceType === SERVICE_TYPES.DINE_IN) {
    associateTableParty(nextStore, sessionId, serviceDetails, permissionAdapter)
  }
  nextStore.sessionsById[sessionId].activeOrderId = orderId
  nextStore.sessionsById[sessionId].updatedAt = now
  nextStore.ordersById[orderId] = orderRecord
  nextStore.activeOrderId = orderId

  const saved = saveOrderSessionStore(nextStore)
  if (!saved.ok) {
    return { ok: false, store, order: null, error: saved.error, conflictOrder: null }
  }

  return {
    ok: true,
    store: saved.store,
    order: saved.store.ordersById[orderId],
    error: '',
    conflictOrder: null,
  }
}

/**
 * Sets an existing DRAFT order as the active workspace order and persists.
 */
export function resumeDraftOrder(store, orderId, { permissionAdapter } = {}) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.MODIFY_ORDERS,
    'resume an unsubmitted order',
  )
  if (!perm.ok) {
    return { ok: false, store, order: null, error: perm.error }
  }

  const target = store?.ordersById?.[orderId] || null
  if (!target || target.status !== ORDER_STATUSES.DRAFT) {
    return {
      ok: false,
      store,
      order: null,
      error: 'Selected order could not be found.',
    }
  }

  const nextStore = cloneStore(store)
  nextStore.activeOrderId = orderId
  const saved = saveOrderSessionStore(nextStore)
  if (!saved.ok) {
    return { ok: false, store, order: null, error: saved.error }
  }
  return {
    ok: true,
    store: saved.store,
    order: saved.store.ordersById[orderId],
    error: '',
  }
}

/**
 * Clears the currently focused activeOrderId without deleting or altering any draft order.
 */
export function clearActiveDraftSelection(store) {
  if (!store || store.activeOrderId === null) {
    return { ok: true, store, error: '' }
  }
  const nextStore = cloneStore(store)
  nextStore.activeOrderId = null
  const saved = saveOrderSessionStore(nextStore)
  if (!saved.ok) {
    return { ok: false, store, error: saved.error }
  }
  return { ok: true, store: saved.store, error: '' }
}

/**
 * Updates service type/details for an existing DRAFT order while preserving the exact
 * same `orderId`, `orderNumber`, and `cart`.
 *
 * Multi-order session isolation:
 * - If the draft belongs to a session that already has other orders (`orderIds.length > 1`),
 *   changing service type or destination safely DETACHES ONLY the draft into a matching active
 *   session (if any, with no active draft) or a brand-new session, NEVER mutating the original
 *   session or its submitted/other orders.
 * - Rejects conflicts with any other active draft (never merges).
 * - Keeps active takeaway token when staying on takeaway; retires token immutably when leaving.
 */
export function updateDraftOrderService(
  store,
  orderId,
  {
    serviceType,
    detailsInput = {},
    requireExplicitTableSession = false,
    tableCatalog,
    roomCatalog,
    nowDate,
    permissionAdapter,
  } = {},
) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.MODIFY_ORDERS,
    'amend order service details',
  )
  if (!perm.ok) {
    return {
      ok: false,
      store,
      order: null,
      error: perm.error,
      fieldErrors: {},
      conflictOrder: null,
    }
  }

  const existingOrder = store?.ordersById?.[orderId] || null
  if (!existingOrder) {
    return {
      ok: false,
      store,
      order: null,
      error: 'Unsubmitted order could not be found.',
      fieldErrors: {},
      conflictOrder: null,
    }
  }
  if (!isOrderEditable(existingOrder)) {
    return {
      ok: false,
      store,
      order: null,
      error: 'Only unsubmitted orders can have their service details amended.',
      fieldErrors: {},
      conflictOrder: null,
    }
  }

  const validation = validateServiceFormInput(serviceType, detailsInput, {
    tableCatalog,
    roomCatalog,
    nowDate,
  })
  if (!validation.ok) {
    return {
      ok: false,
      store,
      order: null,
      error: validation.errorSummary,
      fieldErrors: validation.fieldErrors,
      conflictOrder: null,
    }
  }

  const normalizedDetails = { ...validation.normalizedDetails }
  const conflictOrder = findActiveDraftConflict(
    store,
    serviceType,
    normalizedDetails,
    orderId,
  )
  if (conflictOrder) {
    const label =
      serviceType === SERVICE_TYPES.DINE_IN
        ? normalizedDetails.tableCode || normalizedDetails.tableLabel
        : `Room ${normalizedDetails.roomNumber}`
    return {
      ok: false,
      store,
      order: null,
      error: `${label} already has another unsubmitted order (${conflictOrder.orderNumber}). Switch to that order.`,
      fieldErrors: {},
      conflictOrder,
    }
  }

  const nextStore = cloneStore(store)
  const targetOrder = nextStore.ordersById[orderId]
  const originalSession = nextStore.sessionsById[targetOrder.sessionId] || null
  const now = new Date().toISOString()

  const previousServiceType = targetOrder.serviceType
  const previousToken = normalizeTakeawayToken(targetOrder.serviceDetails?.takeawayToken)

  if (previousServiceType === SERVICE_TYPES.TAKEAWAY && serviceType === SERVICE_TYPES.TAKEAWAY) {
    if (previousToken) {
      normalizedDetails.takeawayToken = previousToken
    } else {
      const { takeawayToken, nextTokenSeq } = allocateTakeawayToken(nextStore)
      nextStore.nextTokenSeq = nextTokenSeq
      normalizedDetails.takeawayToken = takeawayToken
    }
  } else if (
    previousServiceType === SERVICE_TYPES.TAKEAWAY &&
    serviceType !== SERVICE_TYPES.TAKEAWAY
  ) {
    retireTakeawayTokenOnStore(nextStore, previousToken, {
      sessionId: targetOrder.sessionId,
      orderId,
      reason: 'service-changed',
      now,
    })
  } else if (
    previousServiceType !== SERVICE_TYPES.TAKEAWAY &&
    serviceType === SERVICE_TYPES.TAKEAWAY
  ) {
    const { takeawayToken, nextTokenSeq } = allocateTakeawayToken(nextStore)
    nextStore.nextTokenSeq = nextTokenSeq
    normalizedDetails.takeawayToken = takeawayToken
  }

  const nextDestinationKey = buildDestinationKey(serviceType, normalizedDetails)
  const destinationChanged =
    targetOrder.serviceType !== serviceType ||
    targetOrder.destinationKey !== nextDestinationKey ||
    (serviceType === SERVICE_TYPES.ROOM_SERVICE &&
      (targetOrder.serviceDetails?.stayRef || '').toUpperCase() !==
        (normalizedDetails.stayRef || '').toUpperCase())

  const previousTableId = existingOrder.serviceDetails?.tableId
  const nextTableId = normalizedDetails.tableId
  if (serviceType === SERVICE_TYPES.DINE_IN && destinationChanged &&
      (requireExplicitTableSession || canManagePreviewOccupancy(permissionAdapter)) &&
      findActiveSessionByDestination(store, { serviceType, tableId: nextTableId })) {
    return {
      ok: false, store, order: null, fieldErrors: {}, conflictOrder: null,
      error: 'This table has an open dining session. Choose another table or review the session in Tables.',
    }
  }

  const hasOtherOrdersInSession = Boolean(
    originalSession &&
      Array.isArray(originalSession.orderIds) &&
      originalSession.orderIds.some((id) => id !== orderId),
  )

  targetOrder.serviceType = serviceType
  targetOrder.serviceDetails = normalizedDetails
  targetOrder.fulfillment = deriveDefaultFulfillment(serviceType, normalizedDetails)
  targetOrder.destinationKey = nextDestinationKey
  targetOrder.generalInstructions = normalizedDetails.instructions || ''
  targetOrder.updatedAt = now

  if (originalSession) {
    if (hasOtherOrdersInSession && !destinationChanged) {
      // Only order-level instructions/details changed within the same destination/session
      originalSession.updatedAt = now
    } else if (hasOtherOrdersInSession && destinationChanged) {
      // Safely detach ONLY the draft from the multi-order session without mutating other orders
      originalSession.orderIds = originalSession.orderIds.filter((id) => id !== orderId)
      if (originalSession.activeOrderId === orderId) {
        originalSession.activeOrderId = null
      }
      originalSession.updatedAt = now

      const existingTargetSession =
        serviceType === SERVICE_TYPES.TAKEAWAY
          ? null
          : findActiveSessionByDestination(nextStore, {
              serviceType,
              tableId: normalizedDetails.tableId,
              roomId: normalizedDetails.roomId,
              stayRef: normalizedDetails.stayRef,
            })

      if (existingTargetSession && existingTargetSession.sessionId !== originalSession.sessionId) {
        targetOrder.sessionId = existingTargetSession.sessionId
        existingTargetSession.orderIds.push(orderId)
        existingTargetSession.activeOrderId = orderId
        existingTargetSession.updatedAt = now
      } else {
        const newSessionId = generateUniqueInternalId('sess', nextStore.sessionsById)
        targetOrder.sessionId = newSessionId
        nextStore.sessionsById[newSessionId] = {
          sessionId: newSessionId,
          serviceType,
          status: SESSION_STATUSES.ACTIVE,
          destination: {
            tableId: normalizedDetails.tableId || '',
            tableCode: normalizedDetails.tableCode || '',
            tableLabel: normalizedDetails.tableLabel || '',
            guestCount: normalizedDetails.guestCount ?? null,
            guestName: normalizedDetails.guestName || '',
            roomId: normalizedDetails.roomId || '',
            roomNumber: normalizedDetails.roomNumber || '',
            roomLabel: normalizedDetails.roomLabel || '',
            stayRef: normalizedDetails.stayRef || '',
            isMockStayRef: Boolean(normalizedDetails.isMockStayRef),
            takeawayToken: normalizedDetails.takeawayToken || '',
            customerName: normalizedDetails.customerName || '',
            phone: normalizedDetails.phone || '',
          },
          activeOrderId: orderId,
          orderIds: [orderId],
          createdAt: now,
          updatedAt: now,
          closedAt: null,
          closeReason: '',
        }
      }
    } else {
      // Single-order session: check if moving into an existing active Dine-In/Room session
      const existingTargetSession =
        destinationChanged && serviceType !== SERVICE_TYPES.TAKEAWAY
          ? findActiveSessionByDestination(nextStore, {
              serviceType,
              tableId: normalizedDetails.tableId,
              roomId: normalizedDetails.roomId,
              stayRef: normalizedDetails.stayRef,
            })
          : null

      if (existingTargetSession && existingTargetSession.sessionId !== originalSession.sessionId) {
        delete nextStore.sessionsById[originalSession.sessionId]
        targetOrder.sessionId = existingTargetSession.sessionId
        existingTargetSession.orderIds.push(orderId)
        existingTargetSession.activeOrderId = orderId
        existingTargetSession.updatedAt = now
      } else {
        originalSession.serviceType = serviceType
        originalSession.destination = {
          tableId: normalizedDetails.tableId || '',
          tableCode: normalizedDetails.tableCode || '',
          tableLabel: normalizedDetails.tableLabel || '',
          guestCount: normalizedDetails.guestCount ?? null,
          guestName: normalizedDetails.guestName || '',
          roomId: normalizedDetails.roomId || '',
          roomNumber: normalizedDetails.roomNumber || '',
          roomLabel: normalizedDetails.roomLabel || '',
          stayRef: normalizedDetails.stayRef || '',
          isMockStayRef: Boolean(normalizedDetails.isMockStayRef),
          takeawayToken: normalizedDetails.takeawayToken || '',
          customerName: normalizedDetails.customerName || '',
          phone: normalizedDetails.phone || '',
        }
        originalSession.updatedAt = now
      }
    }
  }

  if (canManagePreviewOccupancy(permissionAdapter) && destinationChanged) {
    // A draft route correction preserves physical seating at the original table.
    if (!hasOtherOrdersInSession && previousTableId && previousTableId !== nextTableId) {
      const previous = getTableOccupancy(nextStore, previousTableId)
      if (previous && previous.sessionId === originalSession?.sessionId) previous.sessionId = ''
    }
    if (serviceType === SERVICE_TYPES.DINE_IN) {
      associateTableParty(nextStore, targetOrder.sessionId, normalizedDetails, permissionAdapter)
    }
  }

  const saved = saveOrderSessionStore(nextStore)
  if (!saved.ok) {
    return {
      ok: false,
      store,
      order: null,
      error: saved.error,
      fieldErrors: {},
      conflictOrder: null,
    }
  }

  return {
    ok: true,
    store: saved.store,
    order: saved.store.ordersById[orderId],
    error: '',
    fieldErrors: {},
    conflictOrder: null,
  }
}

/**
 * Reconciles an order's cart against the live catalog ONLY when the order is editable (`draft`).
 * Non-editable orders return frozen submitted snapshot (or 008B locked line summaries) without
 * reconciling or permitting edits.
 */
export function reconcileOrderCart(order, catalogItems) {
  if (!order) {
    return reconcileCartWithCatalog([], catalogItems)
  }
  if (!isOrderEditable(order)) {
    const snapshotItems = Array.isArray(order.submittedSnapshot?.items)
      ? order.submittedSnapshot.items
      : null
    const lines = snapshotItems
      ? snapshotItems.map((item) => ({
          itemId: item.itemId,
          quantity: item.quantity,
          kitchenNote: item.kitchenNote || '',
          status: 'locked',
          isOrderable: true,
          name: item.name || 'Menu Item',
          unitPrice: item.unitPrice ?? fromPaise(item.unitPricePaise || 0),
          unitPricePaise: item.unitPricePaise ?? toPaise(item.unitPrice || 0),
          lineTotal: item.lineTotal ?? fromPaise(item.lineTotalPaise || 0),
          lineTotalPaise: item.lineTotalPaise ?? toPaise(item.lineTotal || 0),
          currency: item.currency || 'INR',
          dietary: item.dietary || 'unknown',
          portion: item.portion || '',
          kitchenStation: item.kitchenStation || '',
          menuIds: item.menuIds || [],
          priceChanged: false,
          previousPrice: null,
          nameChanged: false,
          previousName: null,
          issues: [],
          statusMessage: '',
        }))
      : (Array.isArray(order.cart?.items) ? order.cart.items : []).map((line) => {
          const unitPricePaise = toPaise(line.snapshot?.price || 0)
          const lineTotalPaise = unitPricePaise * line.quantity
          return {
            itemId: line.itemId,
            quantity: line.quantity,
            kitchenNote: line.kitchenNote || '',
            status: 'locked',
            isOrderable: true,
            name: line.snapshot?.name || 'Menu Item',
            unitPrice: fromPaise(unitPricePaise),
            unitPricePaise,
            lineTotal: fromPaise(lineTotalPaise),
            lineTotalPaise,
            currency: line.snapshot?.currency || 'INR',
            dietary: line.snapshot?.dietary || 'unknown',
            portion: line.snapshot?.portion || '',
            kitchenStation: line.snapshot?.kitchenStation || '',
            menuIds: line.snapshot?.menuIds || [],
            priceChanged: false,
            previousPrice: null,
            nameChanged: false,
            previousName: null,
            issues: [],
            statusMessage: '',
          }
        })

    const totalQuantity = lines.reduce((sum, l) => sum + l.quantity, 0)
    const subtotalPaise = lines.reduce((sum, l) => sum + l.lineTotalPaise, 0)
    return {
      lines,
      lineCount: lines.length,
      totalQuantity,
      orderableQuantity: totalQuantity,
      subtotalPaise,
      subtotalINR: fromPaise(subtotalPaise),
      unavailableCount: 0,
      deletedCount: 0,
      editedCount: 0,
      hasBlockingIssues: false,
      hasChanges: false,
    }
  }
  const items = Array.isArray(order.cart?.items) ? order.cart.items : []
  return reconcileCartWithCatalog(items, catalogItems)
}

function applyOrderCartMutation(
  store,
  orderId,
  mutatorFn,
  { permissionAdapter, actionDescription = 'modify the order cart' } = {},
) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.MODIFY_ORDERS,
    actionDescription,
  )
  if (!perm.ok) {
    return { ok: false, store, order: null, error: perm.error }
  }

  const existingOrder = store?.ordersById?.[orderId] || null
  if (!existingOrder) {
    return {
      ok: false,
      store,
      order: null,
      error: 'Select or create an unsubmitted order before editing cart items.',
    }
  }
  if (!isOrderEditable(existingOrder)) {
    return {
      ok: false,
      store,
      order: null,
      error: 'Only unsubmitted orders can have their cart lines modified.',
    }
  }

  const currentItems = Array.isArray(existingOrder.cart?.items)
    ? existingOrder.cart.items
    : []
  const cartResult = mutatorFn(currentItems)
  if (!cartResult || !cartResult.ok) {
    return {
      ok: false,
      store,
      order: existingOrder,
      error: cartResult?.error || 'Failed to update order cart.',
    }
  }

  const now = new Date().toISOString()
  const nextStore = cloneStore(store)
  const targetOrder = nextStore.ordersById[orderId]
  targetOrder.cart = {
    version: CART_SCHEMA_VERSION,
    updatedAt: now,
    items: cartResult.items,
  }
  targetOrder.updatedAt = now

  const saved = saveOrderSessionStore(nextStore)
  if (!saved.ok) {
    return {
      ok: false,
      store,
      order: existingOrder,
      error: saved.error,
    }
  }

  return {
    ok: true,
    store: saved.store,
    order: saved.store.ordersById[orderId],
    error: '',
  }
}

export function addItemToOrderCart(store, orderId, item, quantity = 1, options = {}) {
  return applyOrderCartMutation(
    store,
    orderId,
    (items) => addItemToCart(item, quantity, items, { persist: false }),
    { ...options, actionDescription: 'add items to the order' },
  )
}

export function incrementOrderCartItem(store, orderId, itemId, options = {}) {
  return applyOrderCartMutation(
    store,
    orderId,
    (items) =>
      incrementCartItem(itemId, items, {
        catalogItems: options.catalogItems,
        persist: false,
      }),
    { ...options, actionDescription: 'increment order item quantity' },
  )
}

export function decrementOrderCartItem(store, orderId, itemId, options = {}) {
  return applyOrderCartMutation(
    store,
    orderId,
    (items) => decrementCartItem(itemId, items, { persist: false }),
    { ...options, actionDescription: 'decrement order item quantity' },
  )
}

export function updateOrderCartItemQuantity(store, orderId, itemId, quantity, options = {}) {
  return applyOrderCartMutation(
    store,
    orderId,
    (items) =>
      updateCartItemQuantity(itemId, quantity, items, {
        catalogItems: options.catalogItems,
        persist: false,
      }),
    { ...options, actionDescription: 'update order item quantity' },
  )
}

export function removeOrderCartItem(store, orderId, itemId, options = {}) {
  return applyOrderCartMutation(
    store,
    orderId,
    (items) => removeCartItem(itemId, items, { persist: false }),
    { ...options, actionDescription: 'remove items from the order' },
  )
}

export function clearOrderCart(store, orderId, options = {}) {
  return applyOrderCartMutation(
    store,
    orderId,
    (items) => clearCart(items, { persist: false }),
    { ...options, actionDescription: 'clear the order cart' },
  )
}

export function removeUnavailableOrderCartItems(
  store,
  orderId,
  catalogItems,
  options = {},
) {
  return applyOrderCartMutation(
    store,
    orderId,
    (items) => removeUnavailableCartItems(catalogItems, items, { persist: false }),
    { ...options, actionDescription: 'remove unavailable items from the order' },
  )
}

export function acknowledgeOrderCartChanges(
  store,
  orderId,
  catalogItems,
  options = {},
) {
  return applyOrderCartMutation(
    store,
    orderId,
    (items) => acknowledgeCartChanges(catalogItems, items, { persist: false }),
    { ...options, actionDescription: 'accept catalog updates in the order' },
  )
}

/**
 * Inspects legacy unassociated cart storage (`hrc_orders_cart`) without mutating
 * or silently attaching it to any customer/order.
 */
export function inspectLegacyCart() {
  const loaded = loadCart()
  if (loaded.corrupted) {
    return {
      status: 'corrupted',
      items: [],
      updatedAt: null,
      error: loaded.error,
      warning: loaded.warning,
    }
  }
  if (!loaded.ok) {
    return {
      status: 'unavailable',
      items: [],
      updatedAt: null,
      error: loaded.error,
      warning: loaded.warning,
    }
  }
  if (loaded.items.length === 0) {
    return {
      status: 'none',
      items: [],
      updatedAt: loaded.updatedAt,
      error: '',
      warning: loaded.warning,
    }
  }
  return {
    status: 'pending-recovery',
    items: loaded.items,
    updatedAt: loaded.updatedAt,
    error: '',
    warning: loaded.warning,
  }
}

/**
 * Explicitly attaches unassociated legacy cart lines to a newly validated draft order,
 * clearing `hrc_orders_cart` only after the new order is persisted.
 */
export function attachLegacyCartToNewOrder(store, params = {}) {
  const legacyItems = Array.isArray(params.legacyItems) ? params.legacyItems : []
  const created = createDraftOrder(store, {
    ...params,
    initialCartItems: legacyItems,
  })
  if (!created.ok) {
    return { ...created, legacyCleared: false }
  }
  const cleared = clearCart([])
  return {
    ...created,
    legacyCleared: cleared.ok,
  }
}

/**
 * Explicitly merges unassociated legacy cart lines into a chosen existing editable draft order,
 * deduplicating by `itemId` and clearing `hrc_orders_cart` only after persistence succeeds.
 */
export function attachLegacyCartToExistingDraft(
  store,
  targetOrderId,
  legacyItems = [],
  { permissionAdapter } = {},
) {
  const { items: normalizedLegacy } = normalizeCartLines(legacyItems)
  if (normalizedLegacy.length === 0) {
    return {
      ok: false,
      store,
      order: null,
      legacyCleared: false,
      error: 'Legacy cart has no valid items to attach.',
    }
  }

  const mutated = applyOrderCartMutation(
    store,
    targetOrderId,
    (existingItems) => {
      const merged = normalizeCartLines([...existingItems, ...normalizedLegacy])
      return { ok: true, items: merged.items, error: '' }
    },
    { permissionAdapter, actionDescription: 'add saved cart items to an existing order' },
  )

  if (!mutated.ok) {
    return { ...mutated, legacyCleared: false }
  }

  const cleared = clearCart([])
  return {
    ...mutated,
    legacyCleared: cleared.ok,
  }
}

/**
 * Explicitly discards the unassociated legacy cart (`hrc_orders_cart`).
 */
export function discardLegacyCart({ permissionAdapter } = {}) {
  if (browserOrdersWriteIsUnlocked()) return { ok: false, error: ORDERS_WRITE_LOCK_ERROR }
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.CANCEL_ORDERS,
    'discard the legacy cart',
  )
  if (!perm.ok) {
    return { ok: false, error: perm.error }
  }
  const cleared = clearCart([])
  return { ok: cleared.ok, error: cleared.error }
}

/**
 * Updates per-line kitchen preparation note on an editable DRAFT order cart line.
 */
export function updateOrderCartItemNote(
  store,
  orderId,
  itemId,
  kitchenNote,
  options = {},
) {
  return applyOrderCartMutation(
    store,
    orderId,
    (items) => updateCartItemNote(itemId, kitchenNote, items, { persist: false }),
    { ...options, actionDescription: 'update item kitchen note' },
  )
}

/**
 * Updates general kitchen/service instructions on an editable DRAFT order.
 */
export function updateDraftOrderInstructions(
  store,
  orderId,
  instructions,
  { permissionAdapter } = {},
) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.MODIFY_ORDERS,
    'update order instructions',
  )
  if (!perm.ok) {
    return { ok: false, store, order: null, error: perm.error }
  }

  const existingOrder = store?.ordersById?.[orderId] || null
  if (!existingOrder) {
    return { ok: false, store, order: null, error: 'Order could not be found.' }
  }
  if (!isOrderEditable(existingOrder)) {
    return {
      ok: false,
      store,
      order: null,
      error: 'Submitted orders are read-only and cannot be edited.',
    }
  }

  const cleanInstructions = typeof instructions === 'string' ? instructions.trim() : ''
  if (cleanInstructions.length > MAX_INSTRUCTIONS_LENGTH) {
    return {
      ok: false,
      store,
      order: existingOrder,
      error: `Instructions must be ${MAX_INSTRUCTIONS_LENGTH} characters or fewer.`,
    }
  }

  const now = new Date().toISOString()
  const nextStore = cloneStore(store)
  const targetOrder = nextStore.ordersById[orderId]
  targetOrder.generalInstructions = cleanInstructions
  targetOrder.serviceDetails.instructions = cleanInstructions
  targetOrder.updatedAt = now

  const saved = saveOrderSessionStore(nextStore)
  if (!saved.ok) {
    return { ok: false, store, order: existingOrder, error: saved.error }
  }

  return {
    ok: true,
    store: saved.store,
    order: saved.store.ordersById[orderId],
    error: '',
  }
}

/**
 * Confirms a validated DRAFT order and sends a single immutable initial KOT to the kitchen.
 *
 * - Task 009 approved model: one order = one initial KOT; subsequent rounds create new orders.
 * - Re-reconciles cart against live catalog, blocking unavailable/deleted/unacknowledged edits.
 * - Prevents duplicate submissions via status guard + idempotency key.
 * - Clears editable cart and flips status to `open` ONLY after storage persistence succeeds.
 */
export function confirmDraftOrderToKitchen(
  store,
  orderId,
  {
    catalogItems = [],
    idempotencyKey = '',
    generalInstructions,
    permissionAdapter,
  } = {},
) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.CONFIRM_ORDERS,
    'confirm and send an order to the kitchen',
  )
  if (!perm.ok) {
    return {
      ok: false,
      duplicatePrevented: false,
      idempotentReplay: false,
      store,
      order: null,
      kot: null,
      error: perm.error,
    }
  }

  const existingOrder = store?.ordersById?.[orderId] || null
  if (!existingOrder) {
    return {
      ok: false,
      duplicatePrevented: false,
      idempotentReplay: false,
      store,
      order: null,
      kot: null,
      error: 'Order could not be found.',
    }
  }

  const cleanIdempotencyKey =
    typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : null

  if (existingOrder.status !== ORDER_STATUSES.DRAFT) {
    const existingKot = existingOrder.kotId ? store.kotsById?.[existingOrder.kotId] || null : null
    if (
      cleanIdempotencyKey &&
      existingOrder.submissionIdempotencyKey === cleanIdempotencyKey &&
      existingOrder.status === ORDER_STATUSES.OPEN
    ) {
      return {
        ok: true,
        duplicatePrevented: true,
        idempotentReplay: true,
        store,
        order: existingOrder,
        kot: existingKot,
        error: '',
      }
    }
    return {
      ok: false,
      duplicatePrevented: true,
      idempotentReplay: false,
      store,
      order: existingOrder,
      kot: existingKot,
      error: `Order ${existingOrder.orderNumber} is already ${existingOrder.status} and cannot be submitted again.`,
    }
  }

  const session = store?.sessionsById?.[existingOrder.sessionId] || null
  if (!session || session.status !== SESSION_STATUSES.ACTIVE) {
    return {
      ok: false,
      duplicatePrevented: false,
      idempotentReplay: false,
      store,
      order: existingOrder,
      kot: null,
      error: 'Order session is missing or already closed.',
    }
  }

  if (session.serviceType === SERVICE_TYPES.DINE_IN && permissionAdapter?.mode === 'preview' &&
      !isCurrentTableParty(store, session)) {
    return {
      ok: false, store, order: existingOrder, kot: null,
      error: 'This order belongs to an earlier party. Review the dining session in Tables.',
    }
  }

  if (existingOrder.serviceType === SERVICE_TYPES.TAKEAWAY) {
    const token = normalizeTakeawayToken(existingOrder.serviceDetails?.takeawayToken)
    if (!token || store?.retiredTokens?.[token]) {
      return {
        ok: false,
        duplicatePrevented: false,
        idempotentReplay: false,
        store,
        order: existingOrder,
        kot: null,
        error: 'Takeaway token is missing or retired; cannot submit order.',
      }
    }
  }

  const reconciled = reconcileCartWithCatalog(existingOrder.cart?.items || [], catalogItems)
  if (reconciled.lineCount === 0 || reconciled.orderableQuantity <= 0) {
    return {
      ok: false,
      duplicatePrevented: false,
      idempotentReplay: false,
      store,
      order: existingOrder,
      kot: null,
      error: 'Add at least one available menu item before confirming to kitchen.',
    }
  }
  if (reconciled.hasBlockingIssues) {
    return {
      ok: false,
      duplicatePrevented: false,
      idempotentReplay: false,
      store,
      order: existingOrder,
      kot: null,
      error: 'Remove unavailable or deleted menu items before sending to kitchen.',
    }
  }
  if (reconciled.editedCount > 0) {
    return {
      ok: false,
      duplicatePrevented: false,
      idempotentReplay: false,
      store,
      order: existingOrder,
      kot: null,
      error: 'Accept pending menu price or name updates before sending to kitchen.',
    }
  }

  const resolvedInstructions =
    typeof generalInstructions === 'string'
      ? generalInstructions.trim()
      : existingOrder.generalInstructions || existingOrder.serviceDetails?.instructions || ''
  if (resolvedInstructions.length > MAX_INSTRUCTIONS_LENGTH) {
    return {
      ok: false,
      duplicatePrevented: false,
      idempotentReplay: false,
      store,
      order: existingOrder,
      kot: null,
      error: `Instructions must be ${MAX_INSTRUCTIONS_LENGTH} characters or fewer.`,
    }
  }

  const nextStore = cloneStore(store)
  const now = new Date().toISOString()
  const kotId = generateUniqueInternalId('kot', nextStore.kotsById)
  const { kotNumber, nextKotSeq } = allocateKotNumber(nextStore)
  nextStore.nextKotSeq = nextKotSeq

  const targetOrder = nextStore.ordersById[orderId]
  const targetSession = nextStore.sessionsById[targetOrder.sessionId]

  const frozenDetails = {
    ...targetOrder.serviceDetails,
    instructions: resolvedInstructions,
  }
  const destinationSummary = formatDestinationSummary(targetOrder.serviceType, frozenDetails)

  const frozenItems = reconciled.lines.map((line) => ({
    itemId: line.itemId,
    name: line.name,
    quantity: line.quantity,
    unitPricePaise: line.unitPricePaise,
    unitPrice: line.unitPrice,
    lineTotalPaise: line.lineTotalPaise,
    lineTotal: line.lineTotal,
    currency: line.currency || 'INR',
    dietary: line.dietary || 'unknown',
    portion: line.portion || '',
    kitchenStation: line.kitchenStation || '',
    menuIds: Array.isArray(line.menuIds) ? [...line.menuIds] : [],
    kitchenNote: line.kitchenNote || '',
  }))

  const snapshot = {
    orderId: targetOrder.orderId,
    orderNumber: targetOrder.orderNumber,
    sessionId: targetOrder.sessionId,
    serviceType: targetOrder.serviceType,
    destinationSummary,
    serviceDetails: { ...frozenDetails },
    generalInstructions: resolvedInstructions,
    items: frozenItems,
    totalQuantity: reconciled.totalQuantity,
    subtotalPaise: reconciled.subtotalPaise,
    subtotalINR: reconciled.subtotalINR,
    currency: 'INR',
    confirmedAt: now,
  }

  const kotRecord = {
    kotId,
    kotNumber,
    orderId: targetOrder.orderId,
    orderNumber: targetOrder.orderNumber,
    sessionId: targetOrder.sessionId,
    serviceType: targetOrder.serviceType,
    destinationSummary,
    serviceDetails: { ...frozenDetails },
    fulfillment: deriveDefaultFulfillment(targetOrder.serviceType, frozenDetails),
    serviceAmendedAt: null,
    amendmentNotice: '',
    generalInstructions: resolvedInstructions,
    status: KOT_STATUSES.PENDING,
    items: frozenItems.map((item) => ({ ...item })),
    statusHistory: [{ status: KOT_STATUSES.PENDING, at: now }],
    createdAt: now,
    updatedAt: now,
    fulfilledAt: null,
    cancelledAt: null,
    cancelReason: '',
    priorStatus: null,
    cancelledByActorRef: null,
  }

  targetOrder.status = ORDER_STATUSES.OPEN
  targetOrder.serverId = permissionAdapter?.actorRef?.trim() || ''
  targetOrder.serverName = targetOrder.serverId ? permissionAdapter?.actorLabel?.trim() || '' : ''
  targetOrder.serviceDetails = frozenDetails
  targetOrder.fulfillment = deriveDefaultFulfillment(targetOrder.serviceType, frozenDetails)
  targetOrder.generalInstructions = resolvedInstructions
  targetOrder.kotId = kotId
  targetOrder.kotIds = [kotId]
  targetOrder.submittedSnapshot = snapshot
  targetOrder.submissionIdempotencyKey = cleanIdempotencyKey
  targetOrder.confirmedAt = now
  targetOrder.updatedAt = now
  targetOrder.cart = {
    version: CART_SCHEMA_VERSION,
    updatedAt: now,
    items: [],
  }

  if (targetSession && targetSession.activeOrderId === orderId) {
    targetSession.activeOrderId = null
    targetSession.updatedAt = now
  }
  if (nextStore.activeOrderId === orderId) {
    nextStore.activeOrderId = null
  }
  nextStore.kotsById[kotId] = kotRecord

  const saved = saveOrderSessionStore(nextStore)
  if (!saved.ok) {
    return {
      ok: false,
      duplicatePrevented: false,
      idempotentReplay: false,
      store,
      order: existingOrder,
      kot: null,
      error: saved.error,
    }
  }

  return {
    ok: true,
    duplicatePrevented: false,
    idempotentReplay: false,
    store: saved.store,
    order: saved.store.ordersById[orderId],
    kot: saved.store.kotsById[kotId],
    error: '',
  }
}

/**
 * Advances a KOT status along the strictly guarded lifecycle:
 * `pending` -> `preparing` -> `ready` -> `fulfilled`.
 *
 * When a Takeaway KOT becomes `fulfilled` and its linked order is already `settled`,
 * automatically retires the takeaway token and closes the takeaway session.
 */
export function advanceKotStatus(
  store,
  kotId,
  nextStatus,
  { permissionAdapter, scopedOnly = false } = {},
) {
  const scopedPermission = nextStatus === KOT_STATUSES.FULFILLED
    ? ORDERS_PERMISSIONS.FULFILL_ORDERS
    : ORDERS_PERMISSIONS.PREPARE_KITCHEN
  const allowedPermission = scopedOnly || hasOrderPermission(permissionAdapter, scopedPermission)
    ? scopedPermission
    : ORDERS_PERMISSIONS.ADVANCE_KITCHEN
  const perm = guardOrderPermission(
    permissionAdapter,
    allowedPermission,
    'update kitchen order status',
  )
  if (!perm.ok) {
    return { ok: false, store, kot: null, error: perm.error }
  }

  const existingKot = store?.kotsById?.[kotId] || null
  if (!existingKot) {
    return { ok: false, store, kot: null, error: 'Kitchen ticket (KOT) could not be found.' }
  }

  const allowedNext = ALLOWED_KOT_TRANSITIONS[existingKot.status] || []
  if (!allowedNext.includes(nextStatus)) {
    return {
      ok: false,
      store,
      kot: existingKot,
      error: `Invalid KOT transition from "${existingKot.status}" to "${nextStatus}".`,
    }
  }

  const nextStore = cloneStore(store)
  const now = new Date().toISOString()
  const targetKot = nextStore.kotsById[kotId]
  targetKot.status = nextStatus
  targetKot.updatedAt = now
  targetKot.statusHistory.push({ status: nextStatus, at: now, actorRef: permissionAdapter?.actorRef || null })
  if (nextStatus === KOT_STATUSES.FULFILLED) {
    targetKot.fulfilledAt = now
  }

  retireTakeawaySessionIfEligible(nextStore, targetKot.sessionId, now)
  retireLinkedTakeawayTokenIfEligible(nextStore, targetKot.orderId, now)

  const saved = saveOrderSessionStore(nextStore)
  if (!saved.ok) {
    return { ok: false, store, kot: existingKot, error: saved.error }
  }

  return {
    ok: true,
    store: saved.store,
    kot: saved.store.kotsById[kotId],
    error: '',
  }
}

/**
 * Records a kitchen decision without rewriting the submitted order or its bill.
 * An issued bill remains linked for reconciliation.
 */
export function declineKitchenOrder(store, kotId, { permissionAdapter } = {}) {
  const perm = guardOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.PREPARE_KITCHEN, 'decline a kitchen order')
  const kot = store?.kotsById?.[kotId]
  const order = store?.ordersById?.[kot?.orderId]
  const session = store?.sessionsById?.[order?.sessionId]
  if (!perm.ok) return { ok: false, store, error: perm.error }
  if (kot?.status !== KOT_STATUSES.PENDING || !order?.submittedSnapshot ||
      order.kotId !== kotId || kot.sessionId !== session?.sessionId ||
      session?.status !== SESSION_STATUSES.ACTIVE || !session.orderIds.includes(order.orderId) ||
      ![ORDER_STATUSES.OPEN, ORDER_STATUSES.BILLED].includes(order.status)) {
    return { ok: false, store, error: 'Only a pending kitchen order can be declined.' }
  }

  const hasBill = Boolean(order.billId || order.status === ORDER_STATUSES.BILLED ||
    order.settlementStatus === BILL_STATUSES.SETTLED)
  if (!hasBill && !checkUnresolvedBillingIntentsInStorage(store, [order.orderId]).ok) {
    return { ok: false, store, error: 'Reconcile the outstanding billing request before declining this order.' }
  }

  const nextStore = cloneStore(store)
  const nextKot = nextStore.kotsById[kotId]
  const nextOrder = nextStore.ordersById[order.orderId]
  const nextSession = nextStore.sessionsById[session.sessionId]
  const now = new Date().toISOString()
  nextKot.status = KOT_STATUSES.DECLINED
  nextKot.updatedAt = nextOrder.updatedAt = nextSession.updatedAt = now
  nextKot.statusHistory.push({ status: KOT_STATUSES.DECLINED, at: now, actorRef: permissionAdapter?.actorRef || null })
  if (!hasBill) {
    nextOrder.status = ORDER_STATUSES.DECLINED
    if (session.serviceType === SERVICE_TYPES.TAKEAWAY) {
      nextSession.status = SESSION_STATUSES.CLOSED
      nextSession.closedAt = now
      nextSession.closeReason = 'kitchen-declined'
    }
    const token = nextOrder.fulfillment?.linkedTakeawayToken ||
      (session.serviceType === SERVICE_TYPES.TAKEAWAY ? session.destination?.takeawayToken : '')
    if (token) {
      retireTakeawayTokenOnStore(nextStore, token, { sessionId: session.sessionId, orderId: order.orderId, reason: 'kitchen-declined', now })
      for (const record of [nextOrder, nextKot]) {
        record.fulfillment.tokenRetired = true
        record.fulfillment.tokenRetiredAt = now
      }
    }
  }
  const saved = saveOrderSessionStore(nextStore)
  return saved.ok ? { ok: true, store: saved.store, error: '' } : { ok: false, store, error: saved.error }
}

/**
 * Cancels a DRAFT order (explicit draft discard) or an unbilled non-fulfilled OPEN order.
 * - Requires `orders.cancel` permission.
 * - Confirmed orders require a nonblank bounded reason (no synthetic default) and valid linked KOT/session.
 * - Draft orders allow optional reason (defaulting clearly to draft discard) and capture an optional
 *   discarded draft item estimate without creating any KOT, bill, or charges.
 * - Rejects billed, settled, fulfilled, duplicate-cancelled, stale, or inconsistent orders.
 * - Preserves original submittedSnapshot, KOT items/history, and routing/amendment history.
 * - Retires standalone/linked takeaway tokens without ever auto-closing Dine-In or Room Service sessions.
 */
export function cancelOrder(
  store,
  orderId,
  {
    reason = '',
    actorRef = '',
    expectedStatus,
    expectedKotStatus,
    expectedUpdatedAt,
    expectedServiceRevision,
    permissionAdapter,
  } = {},
) {
  const fail = (error, extra = {}) => ({
    ok: false,
    stale: Boolean(extra.stale),
    store,
    order: extra.order ?? null,
    kot: extra.kot ?? null,
    session: extra.session ?? null,
    fieldErrors: extra.fieldErrors || {},
    warning: '',
    error,
  })

  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.CANCEL_ORDERS,
    'cancel an order',
  )
  if (!perm.ok) {
    return fail(perm.error)
  }

  const existingOrder = store?.ordersById?.[orderId] || null
  if (!existingOrder) {
    return fail('Order record could not be found.')
  }
  if (existingOrder.status === ORDER_STATUSES.CANCELLED) {
    return fail('Order is already cancelled.', { order: existingOrder })
  }

  const linkedBill = existingOrder.billId ? store?.billsById?.[existingOrder.billId] || null : null
  const anyCoveringBill =
    Object.values(store?.billsById || {}).find(
      (b) => b && Array.isArray(b.orderIds) && b.orderIds.includes(orderId),
    ) || null

  if (
    existingOrder.settlementStatus === BILL_STATUSES.SETTLED ||
    linkedBill?.status === BILL_STATUSES.SETTLED ||
    anyCoveringBill?.status === BILL_STATUSES.SETTLED
  ) {
    return fail('Settled orders are locked and cannot be cancelled here.', {
      order: existingOrder,
    })
  }

  if (
    existingOrder.billId ||
    existingOrder.status === ORDER_STATUSES.BILLED ||
    existingOrder.billingStatus === 'billed' ||
    anyCoveringBill
  ) {
    return fail('Billed orders are locked and cannot be cancelled here.', {
      order: existingOrder,
    })
  }

  const intentGuard = checkUnresolvedBillingIntentsInStorage(store, [orderId])
  if (!intentGuard.ok) {
    return fail(intentGuard.error, {
      order: existingOrder,
    })
  }

  const isDraft = existingOrder.status === ORDER_STATUSES.DRAFT
  const session = store?.sessionsById?.[existingOrder.sessionId] || null
  const linkedKot = existingOrder.kotId ? store?.kotsById?.[existingOrder.kotId] || null : null
  const cleanReason = typeof reason === 'string' ? reason.trim() : ''

  if (
    expectedStatus !== undefined &&
    expectedStatus !== null &&
    existingOrder.status !== expectedStatus
  ) {
    return fail(
      'Order status changed elsewhere before cancellation was confirmed. Review the latest order state.',
      { stale: true, order: existingOrder, kot: linkedKot, session },
    )
  }

  if (
    expectedUpdatedAt !== undefined &&
    expectedUpdatedAt !== null &&
    existingOrder.updatedAt !== expectedUpdatedAt
  ) {
    return fail(
      'Order record was updated elsewhere before cancellation was confirmed. Review the latest order state.',
      { stale: true, order: existingOrder, kot: linkedKot, session },
    )
  }

  if (
    expectedServiceRevision !== undefined &&
    expectedServiceRevision !== null &&
    (existingOrder.serviceRevision || 0) !== Number(expectedServiceRevision)
  ) {
    return fail(
      'Order service routing changed elsewhere before cancellation was confirmed. Review the latest routing.',
      { stale: true, order: existingOrder, kot: linkedKot, session },
    )
  }

  let finalReason
  let priorKitchenStatus = null
  let prepWarning = ''

  if (isDraft) {
    if (existingOrder.kotId || linkedKot) {
      return fail(
        'This order has a kitchen ticket. Review it before discarding.',
        { order: existingOrder, kot: linkedKot, session },
      )
    }
    if (
      !session ||
      session.status !== SESSION_STATUSES.ACTIVE ||
      (Array.isArray(session.orderIds) && !session.orderIds.includes(existingOrder.orderId))
    ) {
      return fail(
        'Order service session is missing, closed, or inconsistent; cannot discard this order safely.',
        { order: existingOrder, session },
      )
    }
    if (cleanReason.length > MAX_CANCEL_REASON_LENGTH) {
      return fail(
        `Discard note must be ${MAX_CANCEL_REASON_LENGTH} characters or fewer.`,
        {
          order: existingOrder,
          session,
          fieldErrors: {
            reason: `Discard note must be ${MAX_CANCEL_REASON_LENGTH} characters or fewer.`,
          },
        },
      )
    }
    finalReason = cleanReason || DRAFT_DISCARD_DEFAULT_REASON
  } else {
    if (
      existingOrder.status !== ORDER_STATUSES.OPEN ||
      !isPlainObject(existingOrder.submittedSnapshot)
    ) {
      return fail('Only unsubmitted orders and open, unbilled orders can be cancelled.', {
        order: existingOrder,
        kot: linkedKot,
        session,
      })
    }
    if (
      !session ||
      session.status !== SESSION_STATUSES.ACTIVE ||
      (Array.isArray(session.orderIds) && !session.orderIds.includes(existingOrder.orderId))
    ) {
      return fail(
        'Order service session is missing, closed, or inconsistent; cannot cancel safely.',
        { order: existingOrder, kot: linkedKot, session },
      )
    }
    if (
      !existingOrder.kotId ||
      !linkedKot ||
      linkedKot.orderId !== existingOrder.orderId ||
      linkedKot.sessionId !== existingOrder.sessionId
    ) {
      return fail(
        'Linked kitchen ticket (KOT) is missing or inconsistent; cannot cancel safely.',
        { order: existingOrder, kot: linkedKot, session },
      )
    }
    if (linkedKot.status === KOT_STATUSES.FULFILLED) {
      return fail('Fulfilled kitchen orders cannot be cancelled.', {
        order: existingOrder,
        kot: linkedKot,
        session,
      })
    }
    if (linkedKot.status === KOT_STATUSES.CANCELLED) {
      return fail(
        'Linked kitchen ticket is already cancelled (inconsistent order state); cannot cancel safely.',
        { order: existingOrder, kot: linkedKot, session },
      )
    }
    if (
      linkedKot.status !== KOT_STATUSES.PENDING &&
      linkedKot.status !== KOT_STATUSES.PREPARING &&
      linkedKot.status !== KOT_STATUSES.READY
    ) {
      return fail('Kitchen ticket status is invalid for cancellation.', {
        order: existingOrder,
        kot: linkedKot,
        session,
      })
    }
    if (
      expectedKotStatus !== undefined &&
      expectedKotStatus !== null &&
      linkedKot.status !== expectedKotStatus
    ) {
      return fail(
        `Kitchen status changed (${linkedKot.status}) before cancellation was confirmed. Review the latest kitchen status.`,
        { stale: true, order: existingOrder, kot: linkedKot, session },
      )
    }
    if (!cleanReason) {
      return fail('Cancellation reason is required for confirmed orders.', {
        order: existingOrder,
        kot: linkedKot,
        session,
        fieldErrors: {
          reason: 'Enter a nonblank cancellation reason.',
        },
      })
    }
    if (cleanReason.length > MAX_CANCEL_REASON_LENGTH) {
      return fail(
        `Cancellation reason must be ${MAX_CANCEL_REASON_LENGTH} characters or fewer.`,
        {
          order: existingOrder,
          kot: linkedKot,
          session,
          fieldErrors: {
            reason: `Cancellation reason must be ${MAX_CANCEL_REASON_LENGTH} characters or fewer.`,
          },
        },
      )
    }
    finalReason = cleanReason
    priorKitchenStatus = linkedKot.status
    if (
      priorKitchenStatus === KOT_STATUSES.PREPARING ||
      priorKitchenStatus === KOT_STATUSES.READY
    ) {
      prepWarning =
        'Preparation had already started/completed — review food waste and manager authorization per host policy.'
    }
  }

  const cleanActorRef =
    typeof actorRef === 'string' && actorRef.trim()
      ? actorRef.trim()
      : typeof permissionAdapter?.actorRef === 'string' && permissionAdapter.actorRef.trim()
        ? permissionAdapter.actorRef.trim()
        : null

  const nextStore = cloneStore(store)
  const now = new Date().toISOString()
  const targetOrder = nextStore.ordersById[orderId]

  if (isDraft) {
    const rawDraftItems = Array.isArray(existingOrder.cart?.items) ? existingOrder.cart.items : []
    if (rawDraftItems.length > 0) {
      const snapItems = rawDraftItems.map((line) => {
        const qty = Number.isInteger(line.quantity) && line.quantity > 0 ? line.quantity : 0
        const unitPricePaise = toPaise(line.snapshot?.price || 0)
        const lineTotalPaise = unitPricePaise * qty
        return {
          itemId: line.itemId,
          name: line.snapshot?.name || 'Menu Item',
          quantity: qty,
          unitPricePaise,
          unitPrice: fromPaise(unitPricePaise),
          lineTotalPaise,
          lineTotal: fromPaise(lineTotalPaise),
          kitchenStation: line.snapshot?.kitchenStation || '',
          portion: line.snapshot?.portion || '',
          kitchenNote: line.kitchenNote || '',
        }
      })
      const totalQuantity = snapItems.reduce((sum, item) => sum + item.quantity, 0)
      const subtotalPaise = snapItems.reduce((sum, item) => sum + item.lineTotalPaise, 0)
      targetOrder.discardedDraftSnapshot = {
        items: snapItems,
        totalQuantity,
        subtotalPaise,
        subtotalINR: fromPaise(subtotalPaise),
        capturedAt: now,
        notSubmitted: true,
      }
    } else {
      targetOrder.discardedDraftSnapshot = null
    }
  }

  targetOrder.status = ORDER_STATUSES.CANCELLED
  targetOrder.cancelledAt = now
  targetOrder.cancelReason = finalReason
  targetOrder.cancellationType = isDraft
    ? CANCELLATION_TYPES.DRAFT_DISCARD
    : CANCELLATION_TYPES.CONFIRMED_CANCEL
  targetOrder.priorKitchenStatus = priorKitchenStatus
  targetOrder.cancelledByActorRef = cleanActorRef
  targetOrder.updatedAt = now
  targetOrder.cart = {
    version: CART_SCHEMA_VERSION,
    updatedAt: now,
    items: [],
  }

  if (!isDraft && targetOrder.kotId && nextStore.kotsById[targetOrder.kotId]) {
    const kot = nextStore.kotsById[targetOrder.kotId]
    kot.priorStatus = priorKitchenStatus
    kot.status = KOT_STATUSES.CANCELLED
    kot.cancelledAt = now
    kot.cancelReason = finalReason
    kot.cancelledByActorRef = cleanActorRef
    kot.updatedAt = now
    kot.statusHistory.push({
      status: KOT_STATUSES.CANCELLED,
      priorStatus: priorKitchenStatus,
      reason: finalReason,
      ...(cleanActorRef ? { actorRef: cleanActorRef } : {}),
      at: now,
    })
  }

  const targetSession = nextStore.sessionsById[targetOrder.sessionId]
  const retirementReason = isDraft ? 'draft-discarded' : 'cancelled'
  if (targetSession) {
    if (targetSession.activeOrderId === orderId) {
      targetSession.activeOrderId = null
    }
    targetSession.updatedAt = now
    if (targetOrder.serviceType === SERVICE_TYPES.TAKEAWAY) {
      targetSession.status = SESSION_STATUSES.CLOSED
      targetSession.closedAt = now
      targetSession.closeReason = retirementReason
      retireTakeawayTokenOnStore(
        nextStore,
        targetOrder.serviceDetails?.takeawayToken || targetSession.destination?.takeawayToken,
        {
          sessionId: targetSession.sessionId,
          orderId,
          reason: retirementReason,
          now,
        },
      )
    } else if (
      targetOrder.fulfillment?.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY &&
      targetOrder.fulfillment?.linkedTakeawayToken
    ) {
      retireTakeawayTokenOnStore(nextStore, targetOrder.fulfillment.linkedTakeawayToken, {
        sessionId: targetSession.sessionId,
        orderId,
        reason: retirementReason,
        now,
      })
      targetOrder.fulfillment.tokenRetired = true
      targetOrder.fulfillment.tokenRetiredAt = now
      if (targetOrder.kotId && nextStore.kotsById[targetOrder.kotId]?.fulfillment) {
        nextStore.kotsById[targetOrder.kotId].fulfillment.tokenRetired = true
        nextStore.kotsById[targetOrder.kotId].fulfillment.tokenRetiredAt = now
      }
    }
  }

  if (nextStore.activeOrderId === orderId) {
    nextStore.activeOrderId = null
  }

  const saved = saveOrderSessionStore(nextStore)
  if (!saved.ok) {
    return fail(saved.error, {
      order: existingOrder,
      kot: linkedKot,
      session,
    })
  }

  const savedOrder = saved.store.ordersById[orderId]
  return {
    ok: true,
    stale: false,
    store: saved.store,
    order: savedOrder,
    kot: savedOrder.kotId ? saved.store.kotsById[savedOrder.kotId] || null : null,
    session: saved.store.sessionsById[savedOrder.sessionId] || null,
    fieldErrors: {},
    warning: prepWarning,
    error: '',
  }
}

/**
 * Evaluates whether a service session can be explicitly closed by staff.
 * Requires zero outstanding drafts, zero unfulfilled KOTs, and zero unbilled or unsettled orders.
 */
export function canCloseServiceSession(store, sessionId) {
  const session = store?.sessionsById?.[sessionId] || null
  if (!session) {
    return { ok: false, reasons: ['Session not found.'] }
  }
  if (session.status !== SESSION_STATUSES.ACTIVE) {
    return { ok: false, reasons: ['Session is already closed.'] }
  }

  const reasons = []
  const orderIds = session.orderIds || []
  const orders = orderIds
    .map((id) => store.ordersById?.[id])
    .filter(Boolean)
  if (orders.length !== orderIds.length || orders.some((order) => order.sessionId !== sessionId)) {
    reasons.push('An order could not be matched to this session. Reconcile the session records before closing.')
  }
  const billing = checkUnresolvedBillingIntentsInStorage(store, orderIds)
  if (!billing.ok) {
    reasons.push(billing.blockingIntent
      ? 'A billing request is unresolved. Retry it or reconcile the payment with Billing before closing.'
      : billing.error)
  }

  const drafts = orders.filter((o) => o.status === ORDER_STATUSES.DRAFT)
  if (drafts.length > 0) {
    reasons.push(
      `Complete or discard ${drafts.length === 1 ? 'the unsubmitted order' : 'these unsubmitted orders'} (${drafts.map((d) => formatStaffOrderNumber(d.orderNumber)).join(', ')}) before closing.`,
    )
  }

  const unbilledOpen = orders.filter((o) => o.status === ORDER_STATUSES.OPEN && !o.billId)
  if (unbilledOpen.length > 0) {
    reasons.push(
      `Bill and settle ${unbilledOpen.length} unbilled ${unbilledOpen.length === 1 ? 'order' : 'orders'} (${unbilledOpen.map((o) => formatStaffOrderNumber(o.orderNumber)).join(', ')}).`,
    )
  }

  const unsettledBilled = orders.filter(
    (o) => o.status === ORDER_STATUSES.BILLED && o.settlementStatus !== BILL_STATUSES.SETTLED,
  )
  if (unsettledBilled.length > 0) {
    reasons.push(
      `Settle billing for ${unsettledBilled.map((o) => formatStaffOrderNumber(o.orderNumber)).join(', ')}.`,
    )
  }

  const billedDeclines = orders.filter((order) => order.billId &&
    store.kotsById?.[order.kotId]?.status === KOT_STATUSES.DECLINED)
  if (billedDeclines.length > 0) {
    reasons.push(`Reconcile billing for declined orders ${billedDeclines.map((order) => formatStaffOrderNumber(order.orderNumber)).join(', ')} with Billing before closing.`)
  }
  const unfulfilledOrders = orders.filter((o) => {
    if (o.status !== ORDER_STATUSES.OPEN && o.status !== ORDER_STATUSES.BILLED) {
      return false
    }
    const kot = o.kotId ? store.kotsById?.[o.kotId] : null
    return !kot || ![KOT_STATUSES.FULFILLED, KOT_STATUSES.DECLINED].includes(kot.status)
  })
  if (unfulfilledOrders.length > 0) {
    reasons.push(
      `Finish preparing and mark ${unfulfilledOrders.map((o) => formatStaffOrderNumber(o.orderNumber)).join(', ')} served, collected or delivered.`,
    )
  }

  return {
    ok: reasons.length === 0,
    reasons,
  }
}

/**
 * Explicitly closes an active service session when staff confirms party/service completion.
 * Rejects closing if any drafts, unfulfilled KOTs, or unbilled/unsettled orders remain.
 * Never claims to check out an external PMS hotel stay for Room Service.
 */
export function closeServiceSession(
  store,
  sessionId,
  { reason = 'staff-closed', permissionAdapter } = {},
) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.CLOSE_SESSIONS,
    'close a service session',
  )
  if (!perm.ok) {
    return { ok: false, store, session: null, error: perm.error, reasons: [perm.error] }
  }

  const check = canCloseServiceSession(store, sessionId)
  if (!check.ok) {
    return {
      ok: false,
      store,
      session: store?.sessionsById?.[sessionId] || null,
      error: check.reasons[0] || 'Session cannot be closed yet.',
      reasons: check.reasons,
    }
  }

  const nextStore = cloneStore(store)
  const now = new Date().toISOString()
  const session = nextStore.sessionsById[sessionId]
  session.status = SESSION_STATUSES.CLOSED
  session.closedAt = now
  session.updatedAt = now
  session.closeReason = typeof reason === 'string' && reason.trim() ? reason.trim() : 'staff-closed'
  session.activeOrderId = null

  if (session.serviceType === SERVICE_TYPES.TAKEAWAY && session.destination?.takeawayToken) {
    retireTakeawayTokenOnStore(nextStore, session.destination.takeawayToken, {
      sessionId,
      reason: session.closeReason,
      now,
    })
  }

  const saved = saveOrderSessionStore(nextStore)
  if (!saved.ok) {
    return {
      ok: false,
      store,
      session: store?.sessionsById?.[sessionId] || null,
      error: saved.error,
      reasons: [saved.error],
    }
  }

  return {
    ok: true,
    store: saved.store,
    session: saved.store.sessionsById[sessionId],
    error: '',
    reasons: [],
  }
}

function matchesSearchFilter(textParts, searchQuery) {
  const q = typeof searchQuery === 'string' ? searchQuery.trim().toLowerCase() : ''
  if (!q) {
    return true
  }
  return textParts.some((part) => typeof part === 'string' && part.toLowerCase().includes(q))
}

function getSessionSearchableFields(session) {
  const dest = session?.destination || {}
  return [
    session?.sessionId,
    dest.tableCode,
    dest.tableLabel,
    dest.tableId,
    dest.roomNumber,
    dest.roomLabel,
    dest.stayRef,
    dest.takeawayToken,
    dest.guestName,
    dest.customerName,
    dest.phone,
  ]
}

export function formatStaffOrderNumber(orderNumber) {
  const match = /^ORD-(\d+)$/.exec(orderNumber ?? '')
  return match ? `#${match[1].replace(/^0+(?=\d)/, '').padStart(3, '0')}` : orderNumber ?? ''
}

function getOrderSearchableFields(order, kot = null, bill = null) {
  const d = order?.serviceDetails || {}
  const f = order?.fulfillment || {}
  const historyRefs = []
  if (Array.isArray(order?.serviceAmendmentHistory)) {
    for (const entry of order.serviceAmendmentHistory) {
      for (const side of [entry?.previous, entry?.current]) {
        if (!side) {
          continue
        }
        if (side.token) {
          historyRefs.push(side.token)
        }
        if (side.serviceDetails) {
          historyRefs.push(
            side.serviceDetails.tableCode,
            side.serviceDetails.tableLabel,
            side.serviceDetails.roomNumber,
            side.serviceDetails.stayRef,
            side.serviceDetails.takeawayToken,
            side.serviceDetails.guestName,
            side.serviceDetails.customerName,
          )
        }
        if (side.fulfillment?.linkedTakeawayToken) {
          historyRefs.push(side.fulfillment.linkedTakeawayToken)
        }
      }
    }
  }
  const snapDetails = order?.submittedSnapshot?.serviceDetails || {}
  return [
    order?.orderNumber,
    formatStaffOrderNumber(order?.orderNumber),
    order?.orderId,
    kot?.kotNumber,
    kot?.kotId,
    bill?.billNumber,
    bill?.billId,
    order?.billId,
    order?.cancelReason,
    order?.submittedSnapshot?.destinationSummary,
    snapDetails.tableCode,
    snapDetails.tableLabel,
    snapDetails.roomNumber,
    snapDetails.stayRef,
    snapDetails.takeawayToken,
    d.tableCode,
    d.tableLabel,
    d.tableId,
    d.roomNumber,
    d.roomLabel,
    d.stayRef,
    d.takeawayToken,
    d.guestName,
    d.customerName,
    d.phone,
    f.linkedTakeawayToken,
    f.deliveryTableCode,
    f.deliveryTableLabel,
    f.deliveryTableId,
    ...historyRefs,
  ]
}

/**
 * Queries active service sessions and orders with search and independent filters
 * (service type, order lifecycle, kitchen status, billing/settlement state).
 *
 * - Preserves full session context (`summary.orders`) whenever at least one order
 *   in the session matches, and identifies matching order IDs (`matchedOrderIds`).
 * - Detects retired takeaway token queries without reactivating retired tokens.
/**
 * Pure internal query helper (caller must enforce `orders.view` before invoking).
 */
function selectActiveSessionsAndOrdersInternal(store, options = {}) {
  const {
    searchQuery = '',
    serviceType = 'all',
    orderStatus = 'all',
    kitchenStatus = 'all',
    billingState = 'all',
    menuItems = [],
  } = options || {}

  if (!store || !isPlainObject(store.sessionsById)) {
    return {
      ok: true,
      error: '',
      sessions: [],
      retiredTokenMatch: null,
      historyMatchCount: 0,
      totalActiveSessions: 0,
    }
  }

  const cleanSearch = typeof searchQuery === 'string' ? searchQuery.trim() : ''
  const normalizedTokenQuery = normalizeTakeawayToken(cleanSearch)
  const retiredTokenMatch =
    normalizedTokenQuery && store.retiredTokens?.[normalizedTokenQuery]
      ? { ...store.retiredTokens[normalizedTokenQuery] }
      : null

  const allActiveSessions = Object.values(store.sessionsById)
    .filter((s) => s && s.status === SESSION_STATUSES.ACTIVE)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))

  const hasOrderLevelFilter =
    orderStatus !== 'all' || kitchenStatus !== 'all' || billingState !== 'all'
  const hasAnyFilter =
    Boolean(cleanSearch) || serviceType !== 'all' || hasOrderLevelFilter

  const results = []
  for (const session of allActiveSessions) {
    if (serviceType !== 'all' && session.serviceType !== serviceType) {
      continue
    }

    const summary = getSessionSummary(store, session.sessionId, menuItems)
    if (!summary) {
      continue
    }

    const sessionMatchesSearch = cleanSearch
      ? matchesSearchFilter(getSessionSearchableFields(session), cleanSearch)
      : true

    const matchedOrderIds = []
    for (const ord of summary.orders) {
      const kot = ord.kotId ? store.kotsById?.[ord.kotId] || null : null
      const bill = ord.billId ? store.billsById?.[ord.billId] || null : null
      const statuses = getOrderIndependentStatuses(ord, kot, bill)

      const orderMatchesSearch = cleanSearch
        ? sessionMatchesSearch ||
          matchesSearchFilter(getOrderSearchableFields(ord, kot, bill), cleanSearch)
        : true
      const matchesLifecycle = orderStatus === 'all' || ord.status === orderStatus
      const matchesKitchen =
        kitchenStatus === 'all' || statuses.kitchen.id === kitchenStatus
      const matchesBilling =
        billingState === 'all' || statuses.billing.id === billingState

      if (orderMatchesSearch && matchesLifecycle && matchesKitchen && matchesBilling) {
        matchedOrderIds.push(ord.orderId)
      }
    }

    const includeSession =
      summary.orders.length === 0
        ? sessionMatchesSearch && !hasOrderLevelFilter
        : matchedOrderIds.length > 0

    if (!includeSession) {
      continue
    }

    results.push({
      ...summary,
      matchedOrderIds,
      hasActiveFilterCriteria: hasAnyFilter,
    })
  }

  let historyMatchCount = 0
  if (results.length === 0 && cleanSearch) {
    historyMatchCount = selectOrderHistoryInternal(store, {
      searchQuery: cleanSearch,
      serviceType,
    }).length
  }

  return {
    ok: true,
    error: '',
    sessions: results,
    retiredTokenMatch,
    historyMatchCount,
    totalActiveSessions: allActiveSessions.length,
  }
}

/**
 * Multi-criteria active session/order query for Active Orders view.
 * - Preserves full session context (`orders`) while marking `matchedOrderIds`.
 * - Separates active records from prior settled/cancelled orders in summaries.
 * - Fails closed unless `permissionAdapter` grants `orders.view`.
 */
export function queryActiveSessionsAndOrders(store, options = {}) {
  const perm = guardOrderPermission(
    options?.permissionAdapter,
    ORDERS_PERMISSIONS.VIEW_ORDERS,
    'view active orders and sessions',
  )
  if (!perm.ok) {
    return {
      ok: false,
      error: perm.error,
      sessions: [],
      retiredTokenMatch: null,
      historyMatchCount: 0,
      totalActiveSessions: 0,
    }
  }
  return selectActiveSessionsAndOrdersInternal(store, options)
}

/**
 * Lists active service sessions (and their orders/KOTs/bills) for Active Orders view.
 * Fails closed (`[]`) unless `permissionAdapter` grants `orders.view`.
 */
export function listActiveSessionsAndOrders(store, options = {}) {
  const result = queryActiveSessionsAndOrders(store, options)
  return result.ok ? result.sessions : []
}

/**
 * Pure internal order-inspection builder (caller must enforce `orders.view` before invoking).
 */
function buildOrderInspectionDetailInternal(store, orderId, { menuItems = [] } = {}) {

  const cleanId = typeof orderId === 'string' ? orderId.trim() : ''
  const order = cleanId && store?.ordersById?.[cleanId] ? store.ordersById[cleanId] : null
  if (!order) {
    return {
      ok: false,
      error: 'Order record could not be found.',
      detail: null,
    }
  }

  const session = store?.sessionsById?.[order.sessionId] || null
  const kot = order.kotId ? store?.kotsById?.[order.kotId] || null : null
  const bill = order.billId ? store?.billsById?.[order.billId] || null : null
  const statuses = getOrderIndependentStatuses(order, kot, bill)
  const isDraft = order.status === ORDER_STATUSES.DRAFT

  let lineSource
  let items = []
  let totalQuantity = 0
  let subtotalPaise = 0
  let reconciledMeta = null
  let snapshotNote

  if (isDraft) {
    lineSource = 'draft-cart'
    const reconciled = reconcileOrderCart(order, menuItems)
    reconciledMeta = {
      hasBlockingIssues: reconciled.hasBlockingIssues,
      hasChanges: reconciled.hasChanges,
      unavailableCount: reconciled.unavailableCount,
      deletedCount: reconciled.deletedCount,
      editedCount: reconciled.editedCount,
    }
    items = reconciled.lines.map((line) => ({
      itemId: line.itemId,
      name: line.name,
      quantity: line.quantity,
      unitPricePaise: line.unitPricePaise,
      unitPrice: line.unitPrice,
      lineTotalPaise: line.lineTotalPaise,
      lineTotal: line.lineTotal,
      kitchenStation: line.kitchenStation || '',
      portion: line.portion || '',
      kitchenNote: line.kitchenNote || '',
      status: line.status,
      priceChanged: Boolean(line.priceChanged),
      previousPrice: line.previousPrice ?? null,
      nameChanged: Boolean(line.nameChanged),
      previousName: line.previousName ?? null,
      statusMessage: line.statusMessage || '',
    }))
    totalQuantity = reconciled.totalQuantity
    subtotalPaise = reconciled.subtotalPaise
    snapshotNote =
      'This order has not been sent to the kitchen.'
  } else if (order.submittedSnapshot) {
    lineSource = 'submitted-snapshot'
    const snap = order.submittedSnapshot
    const snapItems = Array.isArray(snap.items) ? snap.items : []
    items = snapItems.map((item) => {
      const unitPricePaise =
        typeof item.unitPricePaise === 'number' && Number.isInteger(item.unitPricePaise)
          ? item.unitPricePaise
          : toPaise(item.unitPrice || 0)
      const lineTotalPaise =
        typeof item.lineTotalPaise === 'number' && Number.isInteger(item.lineTotalPaise)
          ? item.lineTotalPaise
          : unitPricePaise * (item.quantity || 0)
      return {
        itemId: item.itemId,
        name: item.name || 'Menu Item',
        quantity: item.quantity || 0,
        unitPricePaise,
        unitPrice: fromPaise(unitPricePaise),
        lineTotalPaise,
        lineTotal: fromPaise(lineTotalPaise),
        kitchenStation: item.kitchenStation || '',
        portion: item.portion || '',
        kitchenNote: item.kitchenNote || '',
        status: 'locked',
        priceChanged: false,
        previousPrice: null,
        nameChanged: false,
        previousName: null,
        statusMessage: '',
      }
    })
    totalQuantity =
      typeof snap.totalQuantity === 'number'
        ? snap.totalQuantity
        : items.reduce((sum, line) => sum + line.quantity, 0)
    subtotalPaise =
      typeof snap.subtotalPaise === 'number' && Number.isInteger(snap.subtotalPaise)
        ? snap.subtotalPaise
        : items.reduce((sum, line) => sum + line.lineTotalPaise, 0)
    snapshotNote =
      'Immutable submitted snapshot (read-only) — unit prices and item names remain frozen from confirmation.'
  } else if (
    order.status === ORDER_STATUSES.CANCELLED &&
    order.discardedDraftSnapshot?.items?.length > 0
  ) {
    lineSource = 'discarded-draft-snapshot'
    const draftSnap = order.discardedDraftSnapshot
    items = draftSnap.items.map((item) => ({
      itemId: item.itemId,
      name: item.name || 'Menu Item',
      quantity: item.quantity || 0,
      unitPricePaise: item.unitPricePaise || 0,
      unitPrice: item.unitPrice || fromPaise(item.unitPricePaise || 0),
      lineTotalPaise: item.lineTotalPaise || 0,
      lineTotal: item.lineTotal || fromPaise(item.lineTotalPaise || 0),
      kitchenStation: item.kitchenStation || '',
      portion: item.portion || '',
      kitchenNote: item.kitchenNote || '',
      status: 'discarded-draft',
      priceChanged: false,
      previousPrice: null,
      nameChanged: false,
      previousName: null,
      statusMessage: '',
    }))
    totalQuantity = draftSnap.totalQuantity || 0
    subtotalPaise = draftSnap.subtotalPaise || 0
    snapshotNote =
      'Discarded unsubmitted draft (never sent to kitchen — no KOT, bill, or charges created). Estimated draft item values shown from discard time.'
  } else {
    lineSource = 'none'
    snapshotNote =
      order.status === ORDER_STATUSES.CANCELLED
        ? 'Discarded before kitchen submission.'
        : 'No submitted item snapshot recorded for this order.'
  }

  const originalServiceType = order.submittedSnapshot?.serviceType || order.serviceType
  const originalDetails =
    !isDraft && order.submittedSnapshot?.serviceDetails
      ? { ...order.submittedSnapshot.serviceDetails }
      : { ...(order.serviceDetails || {}) }
  const originalServiceSummary =
    (!isDraft && order.submittedSnapshot?.destinationSummary) ||
    formatDestinationSummary(originalServiceType, originalDetails)

  const currentDetails = { ...(order.serviceDetails || {}) }
  const currentFulfillment = normalizeFulfillment(
    order.fulfillment,
    order.serviceType,
    currentDetails,
  )
  const currentServiceSummary = formatEffectiveDestinationSummary(
    order.serviceType,
    currentDetails,
    currentFulfillment,
  )

  const serviceAmendmentHistory = cloneServiceAmendmentHistory(order.serviceAmendmentHistory)
  const hasServiceAmendments =
    serviceAmendmentHistory.length > 0 ||
    currentFulfillment.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY

  const generalInstructions =
    !isDraft && typeof order.submittedSnapshot?.generalInstructions === 'string'
      ? order.submittedSnapshot.generalInstructions
      : order.generalInstructions || currentDetails.instructions || ''

  const kotHistory = Array.isArray(kot?.statusHistory)
    ? kot.statusHistory.map((entry) => ({
        status: entry.status,
        at: entry.at,
        priorStatus: entry.priorStatus || null,
        reason: entry.reason || '',
        actorRef: entry.actorRef || null,
      }))
    : []

  const isDraftDiscard =
    order.status === ORDER_STATUSES.CANCELLED &&
    (order.cancellationType === CANCELLATION_TYPES.DRAFT_DISCARD ||
      (!order.kotId && !order.submittedSnapshot))

  const cancellationAudit =
    order.status === ORDER_STATUSES.CANCELLED
      ? {
          cancellationType: isDraftDiscard
            ? CANCELLATION_TYPES.DRAFT_DISCARD
            : CANCELLATION_TYPES.CONFIRMED_CANCEL,
          isDraftDiscard,
          cancelledAt: order.cancelledAt || null,
          cancelReason: order.cancelReason || '',
          priorKitchenStatus: order.priorKitchenStatus || kot?.priorStatus || null,
          actorRef: order.cancelledByActorRef || kot?.cancelledByActorRef || null,
        }
      : null

  return {
    ok: true,
    error: '',
    detail: {
      order,
      session,
      kot,
      bill,
      statuses,
      isDraft,
      isReadOnly: !isDraft,
      isDraftDiscard,
      cancellationAudit,
      lineSource,
      snapshotNote,
      reconciledMeta,
      items,
      totalQuantity,
      subtotalPaise,
      subtotalINR: fromPaise(subtotalPaise),
      generalInstructions,
      serviceSummary: currentServiceSummary,
      currentServiceSummary,
      originalServiceSummary,
      originalServiceType,
      originalServiceDetails: originalDetails,
      serviceDetails: currentDetails,
      fulfillment: currentFulfillment,
      hasServiceAmendments,
      serviceAmendmentHistory,
      kotHistory,
    },
  }
}

/**
 * Builds a pure read-only inspection view for an individual order, strictly separating
 * editable drafts (reconciled against live catalog) from submitted orders (using their
 * immutable `submittedSnapshot` rather than live catalog). Never creates KOTs or bills.
 * Fails closed unless `permissionAdapter` grants `orders.view`.
 */
export function getOrderInspectionDetail(
  store,
  orderId,
  { menuItems = [], permissionAdapter } = {},
) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.VIEW_ORDERS,
    'inspect order details',
  )
  if (!perm.ok) {
    return { ok: false, error: perm.error, detail: null }
  }
  return buildOrderInspectionDetailInternal(store, orderId, { menuItems })
}

/**
 * Pure internal session-inspection builder (caller must enforce `orders.view` before invoking).
 */
function buildSessionInspectionDetailInternal(store, sessionId, { menuItems = [] } = {}) {

  const cleanId = typeof sessionId === 'string' ? sessionId.trim() : ''
  const summary = cleanId ? getSessionSummary(store, cleanId, menuItems) : null
  if (!summary) {
    return {
      ok: false,
      error: 'Service session record could not be found.',
      detail: null,
    }
  }

  const orderRows = summary.orders.map((ord) => {
    const kot = ord.kotId ? store?.kotsById?.[ord.kotId] || null : null
    const bill = ord.billId ? store?.billsById?.[ord.billId] || null : null
    const statuses = getOrderIndependentStatuses(ord, kot, bill)
    const isDraft = ord.status === ORDER_STATUSES.DRAFT
    const draftRec = isDraft
      ? reconcileOrderCart(ord, menuItems)
      : null
    const subtotalPaise = isDraft
      ? draftRec?.subtotalPaise || 0
      : typeof ord.submittedSnapshot?.subtotalPaise === 'number'
        ? ord.submittedSnapshot.subtotalPaise
        : toPaise(ord.submittedSnapshot?.subtotalINR || 0)
    const totalQuantity = isDraft
      ? draftRec?.totalQuantity || 0
      : ord.submittedSnapshot?.totalQuantity || 0

    return {
      order: ord,
      kot,
      bill,
      statuses,
      isDraft,
      totalQuantity,
      subtotalPaise,
      subtotalINR: fromPaise(subtotalPaise),
    }
  })

  return {
    ok: true,
    error: '',
    detail: {
      ...summary,
      destinationSummary: formatDestinationSummary(
        summary.session.serviceType,
        summary.session.destination,
      ),
      orderRows,
    },
  }
}

/**
 * Builds a pure read-only inspection view for an entire service session,
 * including non-double-counted financial subtotals and order breakdowns.
 * Fails closed unless `permissionAdapter` grants `orders.view`.
 */
export function getSessionInspectionDetail(
  store,
  sessionId,
  { menuItems = [], permissionAdapter } = {},
) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.VIEW_ORDERS,
    'inspect session details',
  )
  if (!perm.ok) {
    return { ok: false, error: perm.error, detail: null }
  }
  return buildSessionInspectionDetailInternal(store, sessionId, { menuItems })
}

/**
 * Pure internal KOT selector (caller must enforce `orders.kitchen.view` before invoking).
 */
function selectKitchenTicketsInternal(store, { includeCompleted = false } = {}) {
  if (!store || !isPlainObject(store.kotsById)) {
    return []
  }
  const all = Object.values(store.kotsById).filter(Boolean)
  if (includeCompleted) {
    return all
      .filter(
        (k) =>
          [KOT_STATUSES.FULFILLED, KOT_STATUSES.CANCELLED, KOT_STATUSES.DECLINED].includes(k.status),
      )
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
  }
  return all
    .filter(
      (k) =>
        k.status === KOT_STATUSES.PENDING ||
        k.status === KOT_STATUSES.PREPARING ||
        k.status === KOT_STATUSES.READY,
    )
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
}

/**
 * Lists persisted Kitchen Order Tickets (KOTs) ordered oldest-first for active queue
 * or newest-first when viewing completed/cancelled tickets.
 * Fails closed (`[]`) unless `permissionAdapter` grants `orders.kitchen.view`.
 */
export function listKitchenTickets(
  store,
  { includeCompleted = false, permissionAdapter } = {},
) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.VIEW_KITCHEN,
    'view kitchen orders',
  )
  if (!perm.ok) {
    return []
  }
  return selectKitchenTicketsInternal(store, { includeCompleted })
}

/**
 * Pure internal order-history selector (caller must enforce `orders.view` before invoking).
 */
function selectOrderHistoryInternal(
  store,
  { searchQuery = '', serviceType = 'all', statusFilter = 'all' } = {},
) {
  if (!store || !isPlainObject(store.ordersById)) {
    return []
  }

  return Object.values(store.ordersById)
    .filter((order) => {
      if (!order) {
        return false
      }
      if (serviceType !== 'all' && order.serviceType !== serviceType) {
        return false
      }
      const isCancelled = order.status === ORDER_STATUSES.CANCELLED
      const kot = order.kotId ? store.kotsById?.[order.kotId] || null : null
      const bill = order.billId ? store.billsById?.[order.billId] || null : null
      const isSettled =
        order.settlementStatus === BILL_STATUSES.SETTLED ||
        bill?.status === BILL_STATUSES.SETTLED
      const isSettledAndFulfilled =
        order.status === ORDER_STATUSES.BILLED &&
        isSettled &&
        kot?.status === KOT_STATUSES.FULFILLED

      const isDeclined = kot?.status === KOT_STATUSES.DECLINED
      if (!isCancelled && !isSettledAndFulfilled && !isDeclined) {
        return false
      }
      if (statusFilter === 'completed' && !isSettledAndFulfilled) {
        return false
      }
      if (statusFilter === 'declined' && !isDeclined) return false
      if (statusFilter === 'cancelled' && !isCancelled) {
        return false
      }
      return true
    })
    .filter((order) => {
      const kot = order.kotId ? store.kotsById?.[order.kotId] || null : null
      const bill = order.billId ? store.billsById?.[order.billId] || null : null
      return matchesSearchFilter(getOrderSearchableFields(order, kot, bill), searchQuery)
    })
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
}

/**
 * Lists completed (settled AND fulfilled) and cancelled orders for Order History.
 * Paid-but-unfulfilled orders and uncompleted orders in closed sessions are excluded.
 * Fails closed (`[]`) unless `permissionAdapter` grants `orders.view`.
 */
export function listOrderHistory(
  store,
  { searchQuery = '', serviceType = 'all', statusFilter = 'all', permissionAdapter } = {},
) {
  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.VIEW_ORDERS,
    'view order history',
  )
  if (!perm.ok) {
    return []
  }
  return selectOrderHistoryInternal(store, { searchQuery, serviceType, statusFilter })
}

function buildSessionDestinationFromDetails(serviceType, normalizedDetails = {}) {
  return {
    tableId: normalizedDetails.tableId || '',
    tableCode: normalizedDetails.tableCode || '',
    tableLabel: normalizedDetails.tableLabel || '',
    guestCount: normalizedDetails.guestCount ?? null,
    guestName: normalizedDetails.guestName || '',
    roomId: normalizedDetails.roomId || '',
    roomNumber: normalizedDetails.roomNumber || '',
    roomLabel: normalizedDetails.roomLabel || '',
    stayRef: normalizedDetails.stayRef || '',
    isMockStayRef: Boolean(normalizedDetails.isMockStayRef),
    takeawayToken:
      serviceType === SERVICE_TYPES.TAKEAWAY
        ? normalizeTakeawayToken(normalizedDetails.takeawayToken)
        : '',
    customerName: normalizedDetails.customerName || '',
    phone: normalizedDetails.phone || '',
  }
}

function buildAmendmentSnapshotSide(order) {
  const details = { ...(order.serviceDetails || {}) }
  const fulfillment = normalizeFulfillment(order.fulfillment, order.serviceType, details)
  const token =
    fulfillment.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY
      ? fulfillment.linkedTakeawayToken
      : normalizeTakeawayToken(details.takeawayToken)
  return {
    serviceType: order.serviceType,
    sessionId: order.sessionId,
    destinationSummary: formatEffectiveDestinationSummary(
      order.serviceType,
      details,
      fulfillment,
    ),
    destinationKey: order.destinationKey || buildDestinationKey(order.serviceType, details),
    serviceDetails: details,
    fulfillment,
    token: token || '',
  }
}

/**
 * Amends operational service, packaging/fulfillment, or destination routing for an existing
 * confirmed OPEN unbilled order (or whole Dine-In table party) before KOT fulfillment.
 *
 * Strictly preserves:
 * - `orderId`, `orderNumber`, `kotId`, `kotNumber`
 * - `submittedSnapshot` (original service, details, items, prices, notes, confirmation timestamp)
 * - `kot.items`, `kot.status`, `kot.statusHistory`, `kot.createdAt` (no re-preparation)
 * - No financial edits.
 */
export function amendConfirmedOrderService(
  store,
  {
    orderId,
    amendmentMode,
    transferScope,
    serviceType,
    fulfillmentMethod,
    detailsInput = {},
    reason = '',
    confirmSameCustomer = false,
    confirmWholeSessionTransfer = false,
    expectedRevision,
    requestId = '',
    actorRef = '',
    tableCatalog,
    roomCatalog,
    nowDate,
    permissionAdapter,
  } = {},
) {
  const fail = (error, extra = {}) => ({
    ok: false,
    idempotentReplay: false,
    stale: false,
    store,
    order: extra.order ?? null,
    kot: extra.kot ?? null,
    session: extra.session ?? null,
    fieldErrors: extra.fieldErrors || {},
    error,
  })

  const perm = guardOrderPermission(
    permissionAdapter,
    ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE,
    'amend confirmed order service or routing',
  )
  if (!perm.ok) {
    return fail(perm.error)
  }

  const existingOrder = store?.ordersById?.[orderId] || null
  if (!existingOrder) {
    return fail('Order record could not be found.')
  }

  const cleanRequestId =
    typeof requestId === 'string' && requestId.trim() ? requestId.trim() : ''
  if (
    cleanRequestId &&
    Array.isArray(existingOrder.serviceAmendmentHistory) &&
    existingOrder.serviceAmendmentHistory.some((h) => h && h.requestId === cleanRequestId)
  ) {
    const existingKot = existingOrder.kotId
      ? store?.kotsById?.[existingOrder.kotId] || null
      : null
    const existingSession = store?.sessionsById?.[existingOrder.sessionId] || null
    return {
      ok: true,
      idempotentReplay: true,
      stale: false,
      store,
      order: existingOrder,
      kot: existingKot,
      session: existingSession,
      fieldErrors: {},
      error: '',
    }
  }

  const cleanReason = typeof reason === 'string' ? reason.trim() : ''
  if (!cleanReason) {
    return fail('Amendment reason is required.', {
      order: existingOrder,
      fieldErrors: { reason: 'Enter a brief reason for this service/routing amendment.' },
    })
  }
  if (cleanReason.length > MAX_INSTRUCTIONS_LENGTH) {
    return fail(`Amendment reason must be ${MAX_INSTRUCTIONS_LENGTH} characters or fewer.`, {
      order: existingOrder,
      fieldErrors: {
        reason: `Amendment reason must be ${MAX_INSTRUCTIONS_LENGTH} characters or fewer.`,
      },
    })
  }

  if (existingOrder.status === ORDER_STATUSES.DRAFT) {
    return fail(
      'Resume this order to edit its service details.',
      { order: existingOrder },
    )
  }
  if (existingOrder.status === ORDER_STATUSES.CANCELLED) {
    return fail('Cancelled orders cannot be amended.', { order: existingOrder })
  }
  if (existingOrder.billId || existingOrder.status === ORDER_STATUSES.BILLED) {
    return fail('Billed or settled orders are locked and cannot have service or routing amended.', {
      order: existingOrder,
    })
  }
  const amendIntentGuard = checkUnresolvedBillingIntentsInStorage(store, [orderId])
  if (!amendIntentGuard.ok) {
    return fail(amendIntentGuard.error, {
      order: existingOrder,
    })
  }
  if (existingOrder.status !== ORDER_STATUSES.OPEN || !existingOrder.submittedSnapshot) {
    return fail('Only confirmed open unbilled orders can be amended.', { order: existingOrder })
  }

  const sourceSession = store?.sessionsById?.[existingOrder.sessionId] || null
  if (!sourceSession || sourceSession.status !== SESSION_STATUSES.ACTIVE) {
    return fail('Order service session is missing or closed; cannot amend.', {
      order: existingOrder,
      session: sourceSession,
    })
  }

  const existingKot = existingOrder.kotId ? store?.kotsById?.[existingOrder.kotId] || null : null
  if (!existingKot || existingKot.orderId !== existingOrder.orderId) {
    return fail('Linked kitchen ticket (KOT) is missing or inconsistent; cannot amend safely.', {
      order: existingOrder,
      kot: existingKot,
      session: sourceSession,
    })
  }
  if (
    existingKot.status !== KOT_STATUSES.PENDING &&
    existingKot.status !== KOT_STATUSES.PREPARING &&
    existingKot.status !== KOT_STATUSES.READY
  ) {
    return fail(
      `Kitchen ticket ${existingKot.kotNumber} is already ${existingKot.status} and cannot be amended.`,
      {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
      },
    )
  }

  const currentRevision =
    Number.isInteger(existingOrder.serviceRevision) && existingOrder.serviceRevision >= 0
      ? existingOrder.serviceRevision
      : 0
  if (
    expectedRevision !== undefined &&
    expectedRevision !== null &&
    Number(expectedRevision) !== currentRevision
  ) {
    return {
      ok: false,
      idempotentReplay: false,
      stale: true,
      store,
      order: existingOrder,
      kot: existingKot,
      session: sourceSession,
      fieldErrors: {},
      error:
        'Order service routing was updated elsewhere (stale revision). Review the latest routing before saving.',
    }
  }

  const currentFulfillment = normalizeFulfillment(
    existingOrder.fulfillment,
    existingOrder.serviceType,
    existingOrder.serviceDetails,
  )

  let resolvedMode = amendmentMode
  if (!resolvedMode) {
    if (fulfillmentMethod === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY) {
      resolvedMode = 'table-linked-takeaway'
    } else if (transferScope === 'whole-session') {
      resolvedMode = 'whole-session-table-move'
    } else if (
      existingOrder.serviceType === SERVICE_TYPES.DINE_IN &&
      currentFulfillment.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY &&
      serviceType === SERVICE_TYPES.DINE_IN &&
      (!detailsInput?.tableId || detailsInput.tableId === existingOrder.serviceDetails?.tableId)
    ) {
      resolvedMode = 'return-to-dine-in'
    } else {
      resolvedMode = 'transfer-order'
    }
  }

  const cleanActorRef =
    typeof actorRef === 'string' && actorRef.trim()
      ? actorRef.trim()
      : typeof permissionAdapter?.actorRef === 'string' && permissionAdapter.actorRef.trim()
        ? permissionAdapter.actorRef.trim()
        : null

  const safeDetailsInput = isPlainObject(detailsInput) ? detailsInput : {}

  // MODE 1: Dine-In -> Table-Linked Takeaway (stays in same Dine-In session & table bill)
  if (resolvedMode === 'table-linked-takeaway') {
    if (
      existingOrder.serviceType !== SERVICE_TYPES.DINE_IN ||
      sourceSession.serviceType !== SERVICE_TYPES.DINE_IN
    ) {
      return fail('Table-linked takeaway packaging is only valid for active Dine-In orders.', {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
      })
    }

    const takeawayTimingCheck = validateServiceFormInput(
      SERVICE_TYPES.TAKEAWAY,
      {
        pickupPreference: safeDetailsInput.pickupPreference || TAKEAWAY_PICKUP_PREFERENCES.ASAP,
        ...(Object.prototype.hasOwnProperty.call(safeDetailsInput, 'scheduledDate')
          ? { scheduledDate: safeDetailsInput.scheduledDate }
          : {}),
        scheduledTime: safeDetailsInput.scheduledTime || '',
        instructions: safeDetailsInput.instructions || '',
      },
      { nowDate },
    )
    if (!takeawayTimingCheck.ok) {
      return fail(takeawayTimingCheck.errorSummary, {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
        fieldErrors: takeawayTimingCheck.fieldErrors,
      })
    }

    const nextPref = takeawayTimingCheck.normalizedDetails.pickupPreference
    const nextScheduled = takeawayTimingCheck.normalizedDetails.scheduledTime
    const nextPackNote = takeawayTimingCheck.normalizedDetails.instructions

    if (
      currentFulfillment.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY &&
      !currentFulfillment.tokenRetired &&
      currentFulfillment.pickupPreference === nextPref &&
      currentFulfillment.scheduledTime === nextScheduled &&
      (currentFulfillment.instructions || '') === nextPackNote
    ) {
      return fail('No service or packaging change detected (already table-linked takeaway).', {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
      })
    }

    const nextStore = cloneStore(store)
    const now = new Date().toISOString()
    const targetOrder = nextStore.ordersById[orderId]
    const targetKot = nextStore.kotsById[existingKot.kotId]
    const targetSession = nextStore.sessionsById[sourceSession.sessionId]

    const prevSide = buildAmendmentSnapshotSide(targetOrder)

    let linkedToken =
      currentFulfillment.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY &&
      !currentFulfillment.tokenRetired
        ? normalizeTakeawayToken(currentFulfillment.linkedTakeawayToken)
        : ''
    if (!linkedToken) {
      const allocated = allocateTakeawayToken(nextStore)
      nextStore.nextTokenSeq = allocated.nextTokenSeq
      linkedToken = allocated.takeawayToken
    }

    const nextFulfillment = {
      method: FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY,
      packaging: 'takeaway',
      routing: 'table',
      linkedTakeawayToken: linkedToken,
      deliveryTableId: targetOrder.serviceDetails.tableId,
      deliveryTableCode: targetOrder.serviceDetails.tableCode,
      deliveryTableLabel: targetOrder.serviceDetails.tableLabel,
      pickupPreference: nextPref,
      scheduledTime: nextScheduled,
      instructions: nextPackNote,
      tokenRetired: false,
      tokenRetiredAt: null,
    }

    targetOrder.fulfillment = nextFulfillment
    targetOrder.serviceRevision = currentRevision + 1
    targetOrder.updatedAt = now

    const nextSide = buildAmendmentSnapshotSide(targetOrder)
    targetOrder.serviceAmendmentHistory.push({
      amendmentId: generateUniqueInternalId('amend', {}),
      requestId: cleanRequestId || generateUniqueInternalId('req', {}),
      revision: targetOrder.serviceRevision,
      scope: 'order',
      reason: cleanReason,
      actorRef: cleanActorRef,
      amendedAt: now,
      previous: prevSide,
      current: nextSide,
    })

    targetKot.fulfillment = { ...nextFulfillment }
    targetKot.destinationSummary = nextSide.destinationSummary
    targetKot.serviceAmendedAt = now
    targetKot.amendmentNotice = KOT_AMENDMENT_NOTICE
    targetKot.updatedAt = now

    targetSession.updatedAt = now

    const saved = saveOrderSessionStore(nextStore)
    if (!saved.ok) {
      return fail(saved.error, {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
      })
    }

    return {
      ok: true,
      idempotentReplay: false,
      stale: false,
      store: saved.store,
      order: saved.store.ordersById[orderId],
      kot: saved.store.kotsById[existingKot.kotId],
      session: saved.store.sessionsById[sourceSession.sessionId],
      fieldErrors: {},
      error: '',
    }
  }

  // MODE 2: Return Table-Linked Takeaway -> Normal Dine-In (same session, retires linked token)
  if (resolvedMode === 'return-to-dine-in') {
    if (
      existingOrder.serviceType !== SERVICE_TYPES.DINE_IN ||
      currentFulfillment.method !== FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY
    ) {
      return fail('Only orders currently set to table-linked takeaway can return to normal Dine-In.', {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
      })
    }

    const nextStore = cloneStore(store)
    const now = new Date().toISOString()
    const targetOrder = nextStore.ordersById[orderId]
    const targetKot = nextStore.kotsById[existingKot.kotId]
    const targetSession = nextStore.sessionsById[sourceSession.sessionId]

    const prevSide = buildAmendmentSnapshotSide(targetOrder)
    if (currentFulfillment.linkedTakeawayToken) {
      retireTakeawayTokenOnStore(nextStore, currentFulfillment.linkedTakeawayToken, {
        sessionId: targetOrder.sessionId,
        orderId,
        reason: 'returned-to-dine-in',
        now,
      })
    }

    const nextFulfillment = deriveDefaultFulfillment(
      SERVICE_TYPES.DINE_IN,
      targetOrder.serviceDetails,
    )
    targetOrder.fulfillment = nextFulfillment
    targetOrder.serviceRevision = currentRevision + 1
    targetOrder.updatedAt = now

    const nextSide = buildAmendmentSnapshotSide(targetOrder)
    targetOrder.serviceAmendmentHistory.push({
      amendmentId: generateUniqueInternalId('amend', {}),
      requestId: cleanRequestId || generateUniqueInternalId('req', {}),
      revision: targetOrder.serviceRevision,
      scope: 'order',
      reason: cleanReason,
      actorRef: cleanActorRef,
      amendedAt: now,
      previous: prevSide,
      current: nextSide,
    })

    targetKot.fulfillment = { ...nextFulfillment }
    targetKot.destinationSummary = nextSide.destinationSummary
    targetKot.serviceAmendedAt = now
    targetKot.amendmentNotice = KOT_AMENDMENT_NOTICE
    targetKot.updatedAt = now

    targetSession.updatedAt = now

    const saved = saveOrderSessionStore(nextStore)
    if (!saved.ok) {
      return fail(saved.error, {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
      })
    }

    return {
      ok: true,
      idempotentReplay: false,
      stale: false,
      store: saved.store,
      order: saved.store.ordersById[orderId],
      kot: saved.store.kotsById[existingKot.kotId],
      session: saved.store.sessionsById[sourceSession.sessionId],
      fieldErrors: {},
      error: '',
    }
  }

  // MODE 3: Whole Dine-In Party Table Move (preserves sessionId, all eligible orders & linked tokens)
  if (resolvedMode === 'whole-session-table-move') {
    if (
      existingOrder.serviceType !== SERVICE_TYPES.DINE_IN ||
      sourceSession.serviceType !== SERVICE_TYPES.DINE_IN
    ) {
      return fail('Whole-party table moves are only supported for active Dine-In sessions.', {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
      })
    }
    if (confirmWholeSessionTransfer !== true) {
      return fail('Explicit confirmation is required to move the entire Dine-In session.', {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
      })
    }

    const tableCheck = validateServiceFormInput(
      SERVICE_TYPES.DINE_IN,
      {
        tableId: safeDetailsInput.tableId,
        guestCount:
          safeDetailsInput.guestCount !== undefined && safeDetailsInput.guestCount !== ''
            ? safeDetailsInput.guestCount
            : sourceSession.destination?.guestCount || existingOrder.serviceDetails?.guestCount || 1,
        guestName:
          safeDetailsInput.guestName !== undefined
            ? safeDetailsInput.guestName
            : sourceSession.destination?.guestName || '',
        instructions: existingOrder.serviceDetails?.instructions || '',
      },
      { tableCatalog, nowDate },
    )
    if (!tableCheck.ok) {
      return fail(tableCheck.errorSummary, {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
        fieldErrors: tableCheck.fieldErrors,
      })
    }

    const nextDetails = tableCheck.normalizedDetails
    if (nextDetails.tableId === sourceSession.destination?.tableId) {
      return fail('Select a different target table to move this Dine-In session.', {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
        fieldErrors: { tableId: 'Select a different destination table.' },
      })
    }

    const previewOccupancy = canManagePreviewOccupancy(permissionAdapter)
    const sourceOccupancy = previewOccupancy
      ? getTableOccupancy(store, sourceSession.destination?.tableId)
      : null
    const targetOccupancy = previewOccupancy ? getTableOccupancy(store, nextDetails.tableId) : null
    if (targetOccupancy && targetOccupancy.status !== TABLE_STATUS.AVAILABLE) {
      return fail('Choose a table marked Available before moving the party.', {
        order: existingOrder, kot: existingKot, session: sourceSession,
      })
    }
    if (sourceOccupancy && !isCurrentTableParty(store, sourceSession)) {
      return fail('This party has already left the table. Resolve the existing session before moving orders.', {
        order: existingOrder, kot: existingKot, session: sourceSession,
      })
    }

    const occupyingSession = findActiveSessionByDestination(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      tableId: nextDetails.tableId,
    })
    if (occupyingSession && occupyingSession.sessionId !== sourceSession.sessionId) {
      return fail(
        `${nextDetails.tableCode || nextDetails.tableLabel} is currently occupied by another active session. Choose an unoccupied table.`,
        {
          order: existingOrder,
          kot: existingKot,
          session: sourceSession,
          fieldErrors: { tableId: 'Target table is already occupied by another active session.' },
        },
      )
    }

    const draftConflict = findActiveDraftConflict(store, SERVICE_TYPES.DINE_IN, nextDetails)
    if (draftConflict) {
      return fail(
        `${nextDetails.tableCode || nextDetails.tableLabel} has an unsubmitted order (${draftConflict.orderNumber}); complete or discard that order before moving the session.`,
        {
          order: existingOrder,
          kot: existingKot,
          session: sourceSession,
          fieldErrors: { tableId: 'Target table has a conflicting unsubmitted order.' },
        },
      )
    }

    // Verify ALL orders in the session are safe to move together (no partial moves)
    const sessionOrderIds = Array.isArray(sourceSession.orderIds) ? sourceSession.orderIds : []
    if (sessionOrderIds.length === 0) {
      return fail('Session has no orders to transfer.', {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
      })
    }
    for (const sessOrdId of sessionOrderIds) {
      const ord = store.ordersById?.[sessOrdId]
      if (!ord) {
        return fail(`Session order "${sessOrdId}" is missing; refusing partial table transfer.`, {
          order: existingOrder,
          kot: existingKot,
          session: sourceSession,
        })
      }
      if (ord.status !== ORDER_STATUSES.OPEN || ord.billId) {
        return fail(
          `Cannot move whole session because ${ord.orderNumber} is ${ord.billId ? 'already billed' : ord.status}.`,
          {
            order: existingOrder,
            kot: existingKot,
            session: sourceSession,
          },
        )
      }
      const ordKot = ord.kotId ? store.kotsById?.[ord.kotId] || null : null
      if (
        !ordKot ||
        (ordKot.status !== KOT_STATUSES.PENDING &&
          ordKot.status !== KOT_STATUSES.PREPARING &&
          ordKot.status !== KOT_STATUSES.READY)
      ) {
        return fail(
          `Cannot move whole session because ${ord.orderNumber}'s kitchen ticket is ${ordKot ? ordKot.status : 'missing'}.`,
          {
            order: existingOrder,
            kot: existingKot,
            session: sourceSession,
          },
        )
      }
    }
    const wholeSessionIntentGuard = checkUnresolvedBillingIntentsInStorage(store, sessionOrderIds)
    if (!wholeSessionIntentGuard.ok) {
      return fail(wholeSessionIntentGuard.error, {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
      })
    }

    const nextStore = cloneStore(store)
    const now = new Date().toISOString()
    const targetSession = nextStore.sessionsById[sourceSession.sessionId]

    targetSession.destination = {
      ...targetSession.destination,
      tableId: nextDetails.tableId,
      tableCode: nextDetails.tableCode,
      tableLabel: nextDetails.tableLabel,
      guestCount: nextDetails.guestCount,
      guestName: nextDetails.guestName,
    }
    targetSession.updatedAt = now
    if (previewOccupancy) {
      associateTableParty(nextStore, targetSession.sessionId, nextDetails, permissionAdapter)
      if (sourceOccupancy) {
        nextStore.tableOccupancyById[nextDetails.tableId].serverName = sourceOccupancy.serverName
        nextStore.tableOccupancyById[sourceSession.destination.tableId] = { status: TABLE_STATUS.CLEANING }
      }
    }

    for (const sessOrdId of targetSession.orderIds) {
      const ord = nextStore.ordersById[sessOrdId]
      const kot = nextStore.kotsById[ord.kotId]
      const prevSide = buildAmendmentSnapshotSide(ord)

      ord.serviceDetails = {
        ...ord.serviceDetails,
        tableId: nextDetails.tableId,
        tableCode: nextDetails.tableCode,
        tableLabel: nextDetails.tableLabel,
        guestCount: nextDetails.guestCount,
        guestName: nextDetails.guestName,
      }
      ord.destinationKey = buildDestinationKey(SERVICE_TYPES.DINE_IN, ord.serviceDetails)
      // Preserve linkedTakeawayToken if held; update delivery table routing
      ord.fulfillment = {
        ...ord.fulfillment,
        deliveryTableId: nextDetails.tableId,
        deliveryTableCode: nextDetails.tableCode,
        deliveryTableLabel: nextDetails.tableLabel,
      }
      const ordRev =
        Number.isInteger(ord.serviceRevision) && ord.serviceRevision >= 0
          ? ord.serviceRevision
          : 0
      ord.serviceRevision = ordRev + 1
      ord.updatedAt = now

      const nextSide = buildAmendmentSnapshotSide(ord)
      ord.serviceAmendmentHistory.push({
        amendmentId: generateUniqueInternalId('amend', {}),
        requestId: cleanRequestId || generateUniqueInternalId('req', {}),
        revision: ord.serviceRevision,
        scope: 'whole-session',
        reason: cleanReason,
        actorRef: cleanActorRef,
        amendedAt: now,
        previous: prevSide,
        current: nextSide,
      })

      kot.serviceDetails = { ...ord.serviceDetails }
      kot.fulfillment = { ...ord.fulfillment }
      kot.destinationSummary = nextSide.destinationSummary
      kot.serviceAmendedAt = now
      kot.amendmentNotice = KOT_AMENDMENT_NOTICE
      kot.updatedAt = now
    }

    const saved = saveOrderSessionStore(nextStore)
    if (!saved.ok) {
      return fail(saved.error, {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
      })
    }

    return {
      ok: true,
      idempotentReplay: false,
      stale: false,
      store: saved.store,
      order: saved.store.ordersById[orderId],
      kot: saved.store.kotsById[existingKot.kotId],
      session: saved.store.sessionsById[sourceSession.sessionId],
      fieldErrors: {},
      error: '',
    }
  }

  // MODE 4: Individual Order Cross-Service or Destination Transfer
  if (resolvedMode !== 'transfer-order') {
    return fail(`Unsupported amendment mode "${resolvedMode}".`, {
      order: existingOrder,
      kot: existingKot,
      session: sourceSession,
    })
  }

  const targetServiceType = serviceType
  const validation = validateServiceFormInput(targetServiceType, safeDetailsInput, {
    tableCatalog,
    roomCatalog,
    nowDate,
  })
  if (!validation.ok) {
    return fail(validation.errorSummary, {
      order: existingOrder,
      kot: existingKot,
      session: sourceSession,
      fieldErrors: validation.fieldErrors,
    })
  }

  const nextDetails = { ...validation.normalizedDetails }
  const sourceActorName = (
    existingOrder.serviceDetails?.guestName ||
    existingOrder.serviceDetails?.customerName ||
    ''
  )
    .trim()
    .toLowerCase()

  // Same-service Takeaway -> Takeaway (preserve active token, update pickup details)
  if (
    existingOrder.serviceType === SERVICE_TYPES.TAKEAWAY &&
    targetServiceType === SERVICE_TYPES.TAKEAWAY
  ) {
    const activeToken = normalizeTakeawayToken(existingOrder.serviceDetails?.takeawayToken)
    if (!activeToken || store?.retiredTokens?.[activeToken]) {
      return fail('Takeaway token is missing or retired; cannot amend.', {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
      })
    }
    nextDetails.takeawayToken = activeToken

    const cur = existingOrder.serviceDetails || {}
    if (
      (cur.customerName || '') === nextDetails.customerName &&
      (cur.phone || '') === nextDetails.phone &&
      (cur.pickupPreference || TAKEAWAY_PICKUP_PREFERENCES.ASAP) === nextDetails.pickupPreference &&
      (cur.scheduledTime || '') === nextDetails.scheduledTime &&
      (cur.instructions || '') === nextDetails.instructions
    ) {
      return fail('No takeaway detail changes detected.', {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
      })
    }

    const nextStore = cloneStore(store)
    const now = new Date().toISOString()
    const targetOrder = nextStore.ordersById[orderId]
    const targetKot = nextStore.kotsById[existingKot.kotId]
    const targetSession = nextStore.sessionsById[sourceSession.sessionId]

    const prevSide = buildAmendmentSnapshotSide(targetOrder)
    targetOrder.serviceDetails = nextDetails
    targetOrder.fulfillment = deriveDefaultFulfillment(SERVICE_TYPES.TAKEAWAY, nextDetails)
    targetOrder.destinationKey = buildDestinationKey(SERVICE_TYPES.TAKEAWAY, nextDetails)
    targetOrder.serviceRevision = currentRevision + 1
    targetOrder.updatedAt = now

    const nextSide = buildAmendmentSnapshotSide(targetOrder)
    targetOrder.serviceAmendmentHistory.push({
      amendmentId: generateUniqueInternalId('amend', {}),
      requestId: cleanRequestId || generateUniqueInternalId('req', {}),
      revision: targetOrder.serviceRevision,
      scope: 'order',
      reason: cleanReason,
      actorRef: cleanActorRef,
      amendedAt: now,
      previous: prevSide,
      current: nextSide,
    })

    targetSession.destination = {
      ...targetSession.destination,
      customerName: nextDetails.customerName,
      phone: nextDetails.phone,
    }
    targetSession.updatedAt = now

    targetKot.serviceDetails = { ...nextDetails }
    targetKot.fulfillment = { ...targetOrder.fulfillment }
    targetKot.destinationSummary = nextSide.destinationSummary
    targetKot.serviceAmendedAt = now
    targetKot.amendmentNotice = KOT_AMENDMENT_NOTICE
    targetKot.updatedAt = now

    const saved = saveOrderSessionStore(nextStore)
    if (!saved.ok) {
      return fail(saved.error, {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
      })
    }

    return {
      ok: true,
      idempotentReplay: false,
      stale: false,
      store: saved.store,
      order: saved.store.ordersById[orderId],
      kot: saved.store.kotsById[existingKot.kotId],
      session: saved.store.sessionsById[sourceSession.sessionId],
      fieldErrors: {},
      error: '',
    }
  }

  // Target: Dine-In (from Takeaway, Room Service, or individual order from another table)
  let targetSessionId = null
  let createNewTargetSession = false
  let targetFulfillment = null

  if (targetServiceType === SERVICE_TYPES.DINE_IN) {
    if (
      existingOrder.serviceType === SERVICE_TYPES.DINE_IN &&
      nextDetails.tableId === existingOrder.serviceDetails?.tableId
    ) {
      return fail(
        'Order is already assigned to this table. Use Table-Linked Takeaway or select a different table.',
        {
          order: existingOrder,
          kot: existingKot,
          session: sourceSession,
        },
      )
    }

    const draftConflict = findActiveDraftConflict(
      store,
      SERVICE_TYPES.DINE_IN,
      nextDetails,
      orderId,
    )
    if (draftConflict) {
      return fail(
        `${nextDetails.tableCode || nextDetails.tableLabel} has an unsubmitted order (${draftConflict.orderNumber}); complete or discard that order before transferring.`,
        {
          order: existingOrder,
          kot: existingKot,
          session: sourceSession,
          fieldErrors: { tableId: 'Target table has a conflicting unsubmitted order.' },
        },
      )
    }

    const activeTarget = findActiveSessionByDestination(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      tableId: nextDetails.tableId,
    })

    if (activeTarget && activeTarget.sessionId !== sourceSession.sessionId) {
      if (permissionAdapter?.mode === 'preview' && !isCurrentTableParty(store, activeTarget)) {
        return fail('The target table has an unresolved earlier dining session.', {
          order: existingOrder, kot: existingKot, session: sourceSession,
        })
      }
      const targetName = (activeTarget.destination?.guestName || '').trim().toLowerCase()
      if (!sourceActorName || !targetName) {
        return fail(
          `${nextDetails.tableCode || nextDetails.tableLabel} already has an active dining session, and same-customer identity cannot be verified without matching guest names on both records. Transfer to an unoccupied table or update guest identity first.`,
          {
            order: existingOrder,
            kot: existingKot,
            session: sourceSession,
            fieldErrors: {
              tableId: 'Cannot safely verify same customer on occupied target table.',
            },
          },
        )
      }
      if (sourceActorName !== targetName) {
        return fail(
          `Guest/customer name does not match the active party at ${nextDetails.tableCode || nextDetails.tableLabel}; refusing to merge unrelated parties.`,
          {
            order: existingOrder,
            kot: existingKot,
            session: sourceSession,
            fieldErrors: { tableId: 'Target table belongs to a different party.' },
          },
        )
      }
      if (confirmSameCustomer !== true) {
        return fail(
          `${nextDetails.tableCode || nextDetails.tableLabel} has an active session for ${activeTarget.destination.guestName}. Confirm same customer before associating this order.`,
          {
            order: existingOrder,
            kot: existingKot,
            session: sourceSession,
            fieldErrors: { confirmSameCustomer: 'Confirm same customer to attach to active table session.' },
          },
        )
      }
      targetSessionId = activeTarget.sessionId
      // Align operational Dine-In fields with target session without overwriting target metadata
      nextDetails.tableId = activeTarget.destination.tableId
      nextDetails.tableCode = activeTarget.destination.tableCode
      nextDetails.tableLabel = activeTarget.destination.tableLabel
      nextDetails.guestCount = activeTarget.destination.guestCount || nextDetails.guestCount
      nextDetails.guestName = activeTarget.destination.guestName || nextDetails.guestName
    } else {
      createNewTargetSession = true
    }

    // If an individual Dine-In order with table-linked takeaway moves tables, routing follows table without reallocating token
    if (
      existingOrder.serviceType === SERVICE_TYPES.DINE_IN &&
      currentFulfillment.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY &&
      !currentFulfillment.tokenRetired &&
      currentFulfillment.linkedTakeawayToken
    ) {
      targetFulfillment = {
        ...currentFulfillment,
        deliveryTableId: nextDetails.tableId,
        deliveryTableCode: nextDetails.tableCode,
        deliveryTableLabel: nextDetails.tableLabel,
      }
    } else {
      targetFulfillment = deriveDefaultFulfillment(SERVICE_TYPES.DINE_IN, nextDetails)
    }
  } else if (targetServiceType === SERVICE_TYPES.ROOM_SERVICE) {
    const cleanStayRef = (nextDetails.stayRef || '').trim().toUpperCase()
    if (!cleanStayRef) {
      return fail('A valid stay/booking reference is required for Room Service transfers.', {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
        fieldErrors: { stayRef: 'Stay/booking reference is required.' },
      })
    }

    if (
      existingOrder.serviceType === SERVICE_TYPES.ROOM_SERVICE &&
      nextDetails.roomId === existingOrder.serviceDetails?.roomId &&
      cleanStayRef === (existingOrder.serviceDetails?.stayRef || '').trim().toUpperCase()
    ) {
      return fail('Order is already assigned to this room and stay reference.', {
        order: existingOrder,
        kot: existingKot,
        session: sourceSession,
      })
    }

    const draftConflict = findActiveDraftConflict(
      store,
      SERVICE_TYPES.ROOM_SERVICE,
      nextDetails,
      orderId,
    )
    if (draftConflict) {
      return fail(
        `Room ${nextDetails.roomNumber} or stay ${nextDetails.stayRef} has a conflicting unsubmitted order (${draftConflict.orderNumber}).`,
        {
          order: existingOrder,
          kot: existingKot,
          session: sourceSession,
          fieldErrors: { roomId: 'Target room/stay has a conflicting unsubmitted order.' },
        },
      )
    }

    const activeRoomSessions = Object.values(store.sessionsById || {}).filter(
      (s) => s && s.status === SESSION_STATUSES.ACTIVE && s.serviceType === SERVICE_TYPES.ROOM_SERVICE,
    )
    const conflictingRoom = activeRoomSessions.find(
      (s) =>
        s.sessionId !== sourceSession.sessionId &&
        s.destination?.roomId === nextDetails.roomId &&
        (s.destination?.stayRef || '').trim().toUpperCase() !== cleanStayRef,
    )
    if (conflictingRoom) {
      return fail(
        `Room ${nextDetails.roomNumber} is currently active under stay ${conflictingRoom.destination?.stayRef || 'another stay'}; refusing to associate with an unrelated guest.`,
        {
          order: existingOrder,
          kot: existingKot,
          session: sourceSession,
          fieldErrors: { stayRef: 'Room is occupied by a different stay reference.' },
        },
      )
    }

    const conflictingStay = activeRoomSessions.find(
      (s) =>
        s.sessionId !== sourceSession.sessionId &&
        (s.destination?.stayRef || '').trim().toUpperCase() === cleanStayRef &&
        s.destination?.roomId !== nextDetails.roomId,
    )
    if (conflictingStay) {
      return fail(
        `Stay ${nextDetails.stayRef} is already active on Room ${conflictingStay.destination?.roomNumber || conflictingStay.destination?.roomId}; ambiguous room/stay destination.`,
        {
          order: existingOrder,
          kot: existingKot,
          session: sourceSession,
          fieldErrors: { roomId: 'Stay reference belongs to a different active room.' },
        },
      )
    }

    const matchingRoomSession = activeRoomSessions.find(
      (s) =>
        s.sessionId !== sourceSession.sessionId &&
        s.destination?.roomId === nextDetails.roomId &&
        (s.destination?.stayRef || '').trim().toUpperCase() === cleanStayRef,
    )

    if (matchingRoomSession) {
      const targetName = (matchingRoomSession.destination?.guestName || '').trim().toLowerCase()
      if (sourceActorName && targetName && sourceActorName !== targetName) {
        return fail(
          `Guest name conflicts with the active Room ${nextDetails.roomNumber} session (${matchingRoomSession.destination.guestName}); refusing to associate unrelated guest.`,
          {
            order: existingOrder,
            kot: existingKot,
            session: sourceSession,
            fieldErrors: { guestName: 'Guest name does not match active room stay.' },
          },
        )
      }
      if (confirmSameCustomer !== true) {
        return fail(
          `Room ${nextDetails.roomNumber} (${nextDetails.stayRef}) already has an active Room Service session. Confirm same stay/guest before associating this order.`,
          {
            order: existingOrder,
            kot: existingKot,
            session: sourceSession,
            fieldErrors: {
              confirmSameCustomer: 'Confirm same stay/guest to attach to active room session.',
            },
          },
        )
      }
      targetSessionId = matchingRoomSession.sessionId
      nextDetails.guestName = matchingRoomSession.destination?.guestName || nextDetails.guestName
      nextDetails.isMockStayRef = Boolean(matchingRoomSession.destination?.isMockStayRef)
    } else {
      createNewTargetSession = true
    }

    targetFulfillment = deriveDefaultFulfillment(SERVICE_TYPES.ROOM_SERVICE, nextDetails)
  } else {
    // Target: Standalone Takeaway (from Dine-In or Room Service) -> always new independent session + new token
    createNewTargetSession = true
  }

  const nextStore = cloneStore(store)
  const now = new Date().toISOString()
  const targetOrder = nextStore.ordersById[orderId]
  const targetKot = nextStore.kotsById[existingKot.kotId]
  const nextSourceSession = nextStore.sessionsById[sourceSession.sessionId]

  const prevSide = buildAmendmentSnapshotSide(targetOrder)

  // Retire old standalone or table-linked takeaway token when leaving its scope
  if (existingOrder.serviceType === SERVICE_TYPES.TAKEAWAY) {
    const oldToken = normalizeTakeawayToken(existingOrder.serviceDetails?.takeawayToken)
    if (oldToken) {
      retireTakeawayTokenOnStore(nextStore, oldToken, {
        sessionId: nextSourceSession.sessionId,
        orderId,
        reason: `transferred-to-${targetServiceType}`,
        now,
      })
    }
  } else if (
    currentFulfillment.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY &&
    currentFulfillment.linkedTakeawayToken &&
    targetServiceType !== SERVICE_TYPES.DINE_IN
  ) {
    retireTakeawayTokenOnStore(nextStore, currentFulfillment.linkedTakeawayToken, {
      sessionId: nextSourceSession.sessionId,
      orderId,
      reason: `transferred-to-${targetServiceType}`,
      now,
    })
  }

  if (targetServiceType === SERVICE_TYPES.TAKEAWAY) {
    const allocated = allocateTakeawayToken(nextStore)
    nextStore.nextTokenSeq = allocated.nextTokenSeq
    nextDetails.takeawayToken = allocated.takeawayToken
    targetFulfillment = deriveDefaultFulfillment(SERVICE_TYPES.TAKEAWAY, nextDetails)
  }

  // Detach ONLY this order from source session
  nextSourceSession.orderIds = nextSourceSession.orderIds.filter((id) => id !== orderId)
  if (nextSourceSession.activeOrderId === orderId) {
    nextSourceSession.activeOrderId = null
  }
  nextSourceSession.updatedAt = now
  if (nextSourceSession.orderIds.length === 0) {
    nextSourceSession.status = SESSION_STATUSES.CLOSED
    nextSourceSession.closedAt = now
    nextSourceSession.closeReason = 'transferred-out'
  }

  let resolvedTargetSession
  if (createNewTargetSession) {
    const newSessionId = generateUniqueInternalId('sess', nextStore.sessionsById)
    resolvedTargetSession = {
      sessionId: newSessionId,
      serviceType: targetServiceType,
      status: SESSION_STATUSES.ACTIVE,
      destination: buildSessionDestinationFromDetails(targetServiceType, nextDetails),
      activeOrderId: null,
      orderIds: [orderId],
      createdAt: now,
      updatedAt: now,
      closedAt: null,
      closeReason: '',
    }
    nextStore.sessionsById[newSessionId] = resolvedTargetSession
  } else {
    resolvedTargetSession = nextStore.sessionsById[targetSessionId]
    resolvedTargetSession.orderIds.push(orderId)
    resolvedTargetSession.updatedAt = now
  }

  targetOrder.sessionId = resolvedTargetSession.sessionId
  targetOrder.serviceType = targetServiceType
  targetOrder.serviceDetails = nextDetails
  targetOrder.fulfillment = targetFulfillment
  targetOrder.destinationKey = buildDestinationKey(targetServiceType, nextDetails)
  targetOrder.serviceRevision = currentRevision + 1
  targetOrder.updatedAt = now

  const nextSide = buildAmendmentSnapshotSide(targetOrder)
  targetOrder.serviceAmendmentHistory.push({
    amendmentId: generateUniqueInternalId('amend', {}),
    requestId: cleanRequestId || generateUniqueInternalId('req', {}),
    revision: targetOrder.serviceRevision,
    scope: 'order',
    reason: cleanReason,
    actorRef: cleanActorRef,
    amendedAt: now,
    previous: prevSide,
    current: nextSide,
  })

  targetKot.sessionId = resolvedTargetSession.sessionId
  targetKot.serviceType = targetServiceType
  targetKot.serviceDetails = { ...nextDetails }
  targetKot.fulfillment = { ...targetFulfillment }
  targetKot.destinationSummary = nextSide.destinationSummary
  targetKot.serviceAmendedAt = now
  targetKot.amendmentNotice = KOT_AMENDMENT_NOTICE
  targetKot.updatedAt = now

  const saved = saveOrderSessionStore(nextStore)
  if (!saved.ok) {
    return fail(saved.error, {
      order: existingOrder,
      kot: existingKot,
      session: sourceSession,
    })
  }

  return {
    ok: true,
    idempotentReplay: false,
    stale: false,
    store: saved.store,
    order: saved.store.ordersById[orderId],
    kot: saved.store.kotsById[existingKot.kotId],
    session: saved.store.sessionsById[resolvedTargetSession.sessionId],
    fieldErrors: {},
    error: '',
  }
}
