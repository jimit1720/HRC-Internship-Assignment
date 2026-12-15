import assert from 'node:assert/strict'
import { after, afterEach, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { getMenuItems } from '../../services/ordersService.js'
import {
  BILLING_INTENT_STATUSES,
  buildBillingPayloadIdentity,
  buildLegacyBillingPayloadIdentity,
  buildLegacySettlementPayloadIdentity,
  buildSettlementPayloadIdentity,
  createBillingHandoffAdapter,
  createDemoPreviewBillingAdapter,
  executeBillingIntent,
  executeSettlementIntent,
  loadBillingIntentStore,
  reconcileBillingIntentsWithStore,
  requestOrderBilling,
  settleOrderBill,
  validateBillingSelection,
} from '../../services/orderBillingContract.js'
import {
  addItemToOrderCart,
  amendConfirmedOrderService,
  cancelOrder,
  confirmDraftOrderToKitchen,
  createDraftOrder,
  createEmptyOrderSessionStore,
  createNewOrderInSession,
  loadOrderSessionStore,
  ORDER_SESSION_STORAGE_KEYS,
  ORDER_STATUSES,
  saveOrderSessionStore,
} from '../../services/orderSessionService.js'
import {
  createOrdersPermissionAdapter,
  ORDERS_PERMISSIONS,
  ORDERS_RUNTIME_MODES,
} from '../../services/ordersPermissionAdapter.js'
import {
  listServiceRooms,
  listServiceTables,
  SERVICE_TYPES,
} from '../../services/serviceSelectionService.js'

const menuItemsSeed = getMenuItems()
const tableCatalog = listServiceTables()
const roomCatalog = listServiceRooms()

const billingAuth = createOrdersPermissionAdapter({
  mode: ORDERS_RUNTIME_MODES.INTEGRATED,
  grants: {
    [ORDERS_PERMISSIONS.MANAGE_ORDERS]: true,
    [ORDERS_PERMISSIONS.VIEW_ORDERS]: true,
    [ORDERS_PERMISSIONS.CREATE_ORDERS]: true,
    [ORDERS_PERMISSIONS.MODIFY_ORDERS]: true,
    [ORDERS_PERMISSIONS.CONFIRM_ORDERS]: true,
    [ORDERS_PERMISSIONS.CANCEL_ORDERS]: true,
    [ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE]: true,
    [ORDERS_PERMISSIONS.VIEW_KITCHEN]: true,
    [ORDERS_PERMISSIONS.ADVANCE_KITCHEN]: true,
    [ORDERS_PERMISSIONS.CLOSE_SESSIONS]: true,
    [ORDERS_PERMISSIONS.REQUEST_BILLING]: true,
    [ORDERS_PERMISSIONS.SETTLE_BILLING]: true,
  },
})

const originalWindow = globalThis.window

afterEach(() => {
  if (originalWindow === undefined) {
    delete globalThis.window
  } else {
    globalThis.window = originalWindow
  }
})

function createMockLocalStorage() {
  const data = new Map()
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null
    },
    setItem(key, value) {
      data.set(key, String(value))
    },
    removeItem(key) {
      data.delete(key)
    },
    clear() {
      data.clear()
    },
  }
}

function createTrackingIdempotentBillingAdapter({
  throwOnGenerateOnce = false,
  throwOnSettleOnce = false,
} = {}) {
  let generateCalls = 0
  let settleCalls = 0
  let nextBillSeq = 1
  let pendingGenerateThrow = throwOnGenerateOnce
  let pendingSettleThrow = throwOnSettleOnce
  const billsByKey = new Map()
  const settlementsByKey = new Map()

  const adapter = createBillingHandoffAdapter({
    mode: ORDERS_RUNTIME_MODES.INTEGRATED,
    sourceId: 'test-idempotent-billing',
    generateBill(payload) {
      generateCalls += 1
      if (pendingGenerateThrow) {
        pendingGenerateThrow = false
        throw new Error('Simulated network timeout after external call')
      }
      const key = payload.idempotencyKey || ''
      const identity = payload.payloadIdentity || buildBillingPayloadIdentity(payload)
      if (key && billsByKey.has(key)) {
        const existing = billsByKey.get(key)
        if (existing.identity !== identity) {
          return { ok: false, error: 'External payload conflict for idempotencyKey' }
        }
        return { ok: true, billId: existing.billId, billNumber: existing.billNumber }
      }
      const billId = `EXT-BILL-${String(nextBillSeq).padStart(4, '0')}`
      nextBillSeq += 1
      const response = { ok: true, billId, billNumber: billId }
      if (key) {
        billsByKey.set(key, { identity, ...response })
      }
      return response
    },
    settleBill(payload) {
      settleCalls += 1
      if (pendingSettleThrow) {
        pendingSettleThrow = false
        throw new Error('Simulated network timeout during settlement')
      }
      const key = payload.idempotencyKey || ''
      const identity = payload.payloadIdentity || ''
      if (key && settlementsByKey.has(key)) {
        const existing = settlementsByKey.get(key)
        if (existing.identity !== identity) {
          return { ok: false, error: 'External settlement payload conflict' }
        }
        return { ok: true }
      }
      if (key) {
        settlementsByKey.set(key, { identity })
      }
      return { ok: true }
    },
  })

  return {
    adapter,
    getStats: () => ({
      generateCalls,
      settleCalls,
      uniqueExternalBills: billsByKey.size,
      uniqueExternalSettlements: settlementsByKey.size,
    }),
  }
}

describe('Task 012A: Dine-In grouping, scope validation, and idempotent billing/settlement intents', () => {
  it('groups all eligible Dine-In orders including table-linked takeaway and rejects partial/silent separate Dine-In bills', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const pepsi = menuItemsSeed.find((i) => i.id === 'shared-drk-02')
    let store = createEmptyOrderSessionStore()

    // Order 1: regular Dine-In at T-01
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2, guestName: 'Rao' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 1, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    // Order 2: round 2 converted to table-linked takeaway in the same Dine-In session
    const d2 = createNewOrderInSession(store, d1.order.sessionId, {
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(d2.store, d2.order.orderId, pepsi, 2, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, d2.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store
    const linkedRes = amendConfirmedOrderService(store, {
      orderId: d2.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: 'Pack drinks to go with table',
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    assert.equal(linkedRes.ok, true, linkedRes.error)
    store = linkedRes.store

    // Partial Dine-In selection (omitting table-linked takeaway order) must be rejected
    const partialRes = validateBillingSelection(store, {
      sessionId: d1.order.sessionId,
      orderIds: [d1.order.orderId],
    })
    assert.equal(partialRes.ok, false)
    assert.match(partialRes.error, /group all eligible/i)

    // Grouping all eligible orders succeeds with exact integer paise
    const grouped = validateBillingSelection(store, {
      sessionId: d1.order.sessionId,
    })
    assert.equal(grouped.ok, true, grouped.error)
    assert.deepEqual(grouped.handoffPayload.orderIds, [d1.order.orderId, d2.order.orderId])
    assert.equal(
      grouped.handoffPayload.subtotalPaise,
      paneer.price * 100 + pepsi.price * 200,
    )
    assert.ok(grouped.handoffPayload.payloadIdentity)

    // Even passing reversed orderIds yields the same canonical order & payloadIdentity
    const reversed = validateBillingSelection(store, {
      sessionId: d1.order.sessionId,
      orderIds: [d2.order.orderId, d1.order.orderId],
    })
    assert.equal(reversed.ok, true, reversed.error)
    assert.deepEqual(reversed.handoffPayload.orderIds, [d1.order.orderId, d2.order.orderId])
    assert.equal(reversed.handoffPayload.payloadIdentity, grouped.handoffPayload.payloadIdentity)
  })

  it('rejects drafts, cancelled, already billed, mixed sessions/stays/routing, and invalid Takeaway/Room selections', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const pepsi = menuItemsSeed.find((i) => i.id === 'shared-drk-02')
    let store = createEmptyOrderSessionStore()

    // Dine-In draft + confirmed + cancelled
    const dineDraft = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(dineDraft.store, dineDraft.order.orderId, paneer, 1, {
      permissionAdapter: billingAuth,
    }).store
    assert.equal(
      validateBillingSelection(store, { orderIds: [dineDraft.order.orderId] }).ok,
      false,
    )

    const dineCancelled = confirmDraftOrderToKitchen(store, dineDraft.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    })
    store = cancelOrder(dineCancelled.store, dineDraft.order.orderId, {
      reason: 'Guest changed mind',
      permissionAdapter: billingAuth,
    }).store
    assert.equal(
      validateBillingSelection(store, { orderIds: [dineDraft.order.orderId] }).ok,
      false,
    )

    // Room Service same session allows selecting 1 or 2; mixing stay/room fails
    const r1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.ROOM_SERVICE,
      detailsInput: { roomId: 'mock-room-201', stayRef: 'MOCK-STAY-201' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(r1.store, r1.order.orderId, paneer, 1, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, r1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    const r2 = createNewOrderInSession(store, r1.order.sessionId, {
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(r2.store, r2.order.orderId, pepsi, 1, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, r2.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    // Empty explicit orderIds array must fail
    assert.equal(
      validateBillingSelection(store, { sessionId: r1.order.sessionId, orderIds: [] }).ok,
      false,
    )
    // Selecting 1 Room order succeeds
    assert.equal(
      validateBillingSelection(store, {
        sessionId: r1.order.sessionId,
        orderIds: [r2.order.orderId],
      }).ok,
      true,
    )

    // Takeaway strictly 1 order
    const tk1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(tk1.store, tk1.order.orderId, paneer, 1, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, tk1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    // Mixed room + takeaway fails
    assert.equal(
      validateBillingSelection(store, {
        orderIds: [r1.order.orderId, tk1.order.orderId],
      }).ok,
      false,
    )
    // Stale/missing order ID fails
    assert.equal(
      validateBillingSelection(store, {
        orderIds: ['ord_nonexistent'],
      }).ok,
      false,
    )
    // Conflicting routing inside Takeaway fails
    const corruptedRoutingStore = {
      ...store,
      ordersById: {
        ...store.ordersById,
        [tk1.order.orderId]: {
          ...store.ordersById[tk1.order.orderId],
          fulfillment: {
            ...store.ordersById[tk1.order.orderId].fulfillment,
            routing: 'table',
          },
        },
      },
    }
    const badRoutingRes = validateBillingSelection(corruptedRoutingStore, {
      orderIds: [tk1.order.orderId],
    })
    assert.equal(badRoutingRes.ok, false)
    assert.match(badRoutingRes.error, /routing/i)

    // Already billed order fails
    const { adapter } = createTrackingIdempotentBillingAdapter()
    const billed = requestOrderBilling(store, {
      sessionId: tk1.order.sessionId,
      orderIds: [tk1.order.orderId],
      idempotencyKey: 'tk-1',
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(billed.ok, true)
    assert.equal(
      validateBillingSelection(billed.store, { orderIds: [tk1.order.orderId] }).ok,
      false,
    )
  })

  it('recovers safely with identical intent keys after external success + local save failure + reload (billing and settlement)', () => {
    const baseStorage = createMockLocalStorage()
    let failOrderStoreWrites = false
    const storage = {
      getItem: (k) => baseStorage.getItem(k),
      setItem: (k, v) => {
        if (failOrderStoreWrites && k === ORDER_SESSION_STORAGE_KEYS.STORE) {
          throw new Error('QuotaExceededError: simulated local save failure')
        }
        baseStorage.setItem(k, v)
      },
      removeItem: (k) => baseStorage.removeItem(k),
      clear: () => baseStorage.clear(),
    }
    globalThis.window = { localStorage: storage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-02', guestCount: 3 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 2, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    const { adapter, getStats } = createTrackingIdempotentBillingAdapter()

    // 1. Billing: external succeeds, local save fails
    failOrderStoreWrites = true
    const failedLocalBill = executeBillingIntent(store, {
      sessionId: d1.order.sessionId,
      orderIds: [d1.order.orderId],
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(failedLocalBill.ok, false)
    assert.equal(failedLocalBill.uncertainOutcome, true)
    assert.equal(failedLocalBill.localSaveFailed, true)
    assert.equal(failedLocalBill.externalBillId, 'EXT-BILL-0001')
    assert.equal(getStats().generateCalls, 1)
    assert.equal(getStats().uniqueExternalBills, 1)

    const persistedIntentKey = failedLocalBill.intentKey
    assert.ok(persistedIntentKey)
    assert.equal(
      loadBillingIntentStore().store.intentsByKey[persistedIntentKey].status,
      BILLING_INTENT_STATUSES.UNCERTAIN,
    )

    // 2. Simulate reload before retry & storage recovery
    failOrderStoreWrites = false
    const reloaded = loadOrderSessionStore()
    assert.equal(reloaded.ok, true)
    assert.equal(reloaded.store.ordersById[d1.order.orderId].status, ORDER_STATUSES.OPEN)

    const retryBill = executeBillingIntent(reloaded.store, {
      sessionId: d1.order.sessionId,
      orderIds: [d1.order.orderId],
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(retryBill.ok, true, retryBill.error)
    assert.equal(retryBill.reusedIntent, true)
    assert.equal(retryBill.intentKey, persistedIntentKey)
    assert.equal(retryBill.bill.billId, 'EXT-BILL-0001')
    // External adapter received same idempotencyKey -> still only 1 unique external bill!
    assert.equal(getStats().generateCalls, 2)
    assert.equal(getStats().uniqueExternalBills, 1)
    assert.equal(Object.keys(loadBillingIntentStore().store.intentsByKey).length, 0)

    // Replay of requestOrderBilling with same key after local persistence makes 0 adapter calls
    const replayBill = requestOrderBilling(retryBill.store, {
      sessionId: d1.order.sessionId,
      orderIds: [d1.order.orderId],
      idempotencyKey: persistedIntentKey,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(replayBill.ok, true)
    assert.equal(replayBill.idempotentReplay, true)
    assert.equal(getStats().generateCalls, 2)

    // 3. Settlement: external succeeds, local save fails -> reload -> retry reuses same settlement intent key
    failOrderStoreWrites = true
    const failedLocalSettle = executeSettlementIntent(retryBill.store, {
      billId: retryBill.bill.billId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(failedLocalSettle.ok, false)
    assert.equal(failedLocalSettle.uncertainOutcome, true)
    assert.equal(failedLocalSettle.localSaveFailed, true)
    assert.equal(getStats().settleCalls, 1)
    assert.equal(getStats().uniqueExternalSettlements, 1)

    const settleIntentKey = failedLocalSettle.intentKey
    assert.ok(settleIntentKey)

    failOrderStoreWrites = false
    const reloadedAfterSettleFail = loadOrderSessionStore().store
    const retrySettle = executeSettlementIntent(reloadedAfterSettleFail, {
      billId: retryBill.bill.billId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(retrySettle.ok, true, retrySettle.error)
    assert.equal(retrySettle.reusedIntent, true)
    assert.equal(retrySettle.intentKey, settleIntentKey)
    assert.equal(getStats().settleCalls, 2)
    assert.equal(getStats().uniqueExternalSettlements, 1)
    assert.equal(Object.keys(loadBillingIntentStore().store.intentsByKey).length, 0)

    // Replay settleOrderBill with same key makes 0 extra adapter calls
    const replaySettle = settleOrderBill(retrySettle.store, {
      billId: retryBill.bill.billId,
      idempotencyKey: settleIntentKey,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(replaySettle.ok, true)
    assert.equal(replaySettle.idempotentReplay, true)
    assert.equal(getStats().settleCalls, 2)
  })

  it('reuses intent key after lost response (thrown error), rejects payload conflicts, and mints new key for later round', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const pepsi = menuItemsSeed.find((i) => i.id === 'shared-drk-02')
    let store = createEmptyOrderSessionStore()

    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-03', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 1, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    const { adapter, getStats } = createTrackingIdempotentBillingAdapter({
      throwOnGenerateOnce: true,
    })

    // Attempt 1: lost response (adapter throws)
    const lostRes = executeBillingIntent(store, {
      sessionId: d1.order.sessionId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(lostRes.ok, false)
    assert.equal(lostRes.uncertainOutcome, true)
    const firstKey = lostRes.intentKey
    assert.ok(firstKey)
    assert.equal(getStats().generateCalls, 1)

    // Add a new order while firstKey is still unresolved -> must block conflicting selection change!
    const d2Conflict = createNewOrderInSession(store, d1.order.sessionId, {
      permissionAdapter: billingAuth,
    })
    const storeWithUnresolvedConflict = confirmDraftOrderToKitchen(
      addItemToOrderCart(d2Conflict.store, d2Conflict.order.orderId, pepsi, 1, {
        permissionAdapter: billingAuth,
      }).store,
      d2Conflict.order.orderId,
      { catalogItems: menuItemsSeed, permissionAdapter: billingAuth },
    ).store
    const conflictAttempt = executeBillingIntent(storeWithUnresolvedConflict, {
      sessionId: d1.order.sessionId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(conflictAttempt.ok, false)
    assert.equal(conflictAttempt.conflict, true)
    assert.equal(getStats().generateCalls, 1)

    // Retry original unresolved intent on original store -> reuses firstKey and succeeds
    const retryOk = executeBillingIntent(store, {
      sessionId: d1.order.sessionId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(retryOk.ok, true, retryOk.error)
    assert.equal(retryOk.reusedIntent, true)
    assert.equal(retryOk.intentKey, firstKey)
    assert.equal(getStats().generateCalls, 2)
    store = retryOk.store

    // Later new eligible round d3 in the same Dine-In session
    const d3 = createNewOrderInSession(store, d1.order.sessionId, {
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(d3.store, d3.order.orderId, pepsi, 1, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, d3.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    // Reusing firstKey for d3 (or omitting orderIds when d3 exists) must be rejected as conflict (0 adapter calls)
    const keyReuseDifferentOrders = requestOrderBilling(store, {
      sessionId: d1.order.sessionId,
      orderIds: [d3.order.orderId],
      idempotencyKey: firstKey,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(keyReuseDifferentOrders.ok, false)
    assert.equal(keyReuseDifferentOrders.conflict, true)
    assert.equal(getStats().generateCalls, 2)

    const keyReuseNoOrderIdsWithNewRound = requestOrderBilling(store, {
      sessionId: d1.order.sessionId,
      idempotencyKey: firstKey,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(keyReuseNoOrderIdsWithNewRound.ok, false)
    assert.equal(keyReuseNoOrderIdsWithNewRound.conflict, true)
    assert.equal(getStats().generateCalls, 2)

    // Executing billing intent for later round d3 allocates a NEW intent key and succeeds
    const round2Res = executeBillingIntent(store, {
      sessionId: d1.order.sessionId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(round2Res.ok, true, round2Res.error)
    assert.equal(round2Res.reusedIntent, false)
    assert.notEqual(round2Res.intentKey, firstKey)
    assert.deepEqual(round2Res.bill.orderIds, [d3.order.orderId])
    assert.equal(getStats().generateCalls, 3)
    assert.equal(getStats().uniqueExternalBills, 2)

    // Cross-bill settlement idempotency key conflict check
    const settle1 = executeSettlementIntent(round2Res.store, {
      billId: retryOk.bill.billId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(settle1.ok, true)
    const settleConflict = settleOrderBill(settle1.store, {
      billId: round2Res.bill.billId,
      idempotencyKey: settle1.intentKey,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(settleConflict.ok, false)
    assert.equal(settleConflict.conflict, true)
    assert.equal(getStats().settleCalls, 1)
  })

  it('demo preview adapter honors idempotencyKey and rejects payload conflicts', () => {
    const demoAdapter = createDemoPreviewBillingAdapter()
    const payloadA = {
      sessionId: 'sess_1',
      serviceType: SERVICE_TYPES.DINE_IN,
      orderIds: ['ord_1'],
      subtotalPaise: 10000,
      items: [{ orderId: 'ord_1', itemId: 'i1', quantity: 1, unitPricePaise: 10000, lineTotalPaise: 10000 }],
      suggestedBillSeq: 1,
      idempotencyKey: 'demo-key-1',
    }
    const res1 = demoAdapter.generateBill(payloadA)
    const res2 = demoAdapter.generateBill({ ...payloadA, suggestedBillSeq: 9 })
    assert.equal(res1.ok, true)
    assert.equal(res2.ok, true)
    assert.equal(res2.billId, res1.billId)

    const conflict = demoAdapter.generateBill({
      ...payloadA,
      orderIds: ['ord_2'],
      items: [{ orderId: 'ord_2', itemId: 'i1', quantity: 1, unitPricePaise: 10000, lineTotalPaise: 10000 }],
    })
    assert.equal(conflict.ok, false)
    assert.match(conflict.error, /conflicting payload/i)
  })
})

describe('Task 012A UI rendering for pending retry billing/settlement intents', () => {
  let viteServer
  let ActiveOrdersView
  let OrdersPage

  before(async () => {
    viteServer = await createServer({
      server: { middlewareMode: true },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true },
    })
    ActiveOrdersView = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/ActiveOrdersView.jsx')
    ).default
    OrdersPage = (await viteServer.ssrLoadModule('/src/modules/orders/OrdersPage.jsx')).default
  })

  after(async () => {
    await viteServer?.close()
  })

  it('renders pending retry state when unresolved billing or settlement intent exists and clean labels otherwise', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')

    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 1, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store
    saveOrderSessionStore(store)

    const demoBilling = createDemoPreviewBillingAdapter()
    const normalHtml = renderToStaticMarkup(
      React.createElement(ActiveOrdersView, {
        orderStore: store,
        menuItems: menuItemsSeed,
        permissionAdapter: billingAuth,
        billingAdapter: demoBilling,
      }),
    )
    assert.match(normalHtml, /Simulate Billing/)

    const retryHtml = renderToStaticMarkup(
      React.createElement(ActiveOrdersView, {
        orderStore: store,
        menuItems: menuItemsSeed,
        permissionAdapter: billingAuth,
        billingAdapter: demoBilling,
        unresolvedBillingIntents: [
          {
            intentKey: 'bill_intent_abc123',
            kind: 'bill',
            sessionId: d1.order.sessionId,
            status: 'uncertain',
          },
        ],
      }),
    )
    assert.match(retryHtml, /Pending billing retry/)
    assert.doesNotMatch(retryHtml, /bill_intent_abc123/)
    assert.match(retryHtml, /Retry Simulated Billing/)

    // Also verify pending settlement retry rendering
    const billedRes = requestOrderBilling(store, {
      sessionId: d1.order.sessionId,
      orderIds: [d1.order.orderId],
      idempotencyKey: 'ui-bill-key',
      billingAdapter: demoBilling,
      permissionAdapter: billingAuth,
    })
    assert.equal(billedRes.ok, true)
    const settleRetryHtml = renderToStaticMarkup(
      React.createElement(ActiveOrdersView, {
        orderStore: billedRes.store,
        menuItems: menuItemsSeed,
        permissionAdapter: billingAuth,
        billingAdapter: demoBilling,
        unresolvedBillingIntents: [
          {
            intentKey: 'settle_intent_xyz789',
            kind: 'settle',
            billId: billedRes.bill.billId,
            status: 'uncertain',
          },
        ],
      }),
    )
    assert.match(settleRetryHtml, /Payment retry pending/)
    assert.match(settleRetryHtml, /Retry Simulated Payment/)

    const pageHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, {
        permissionAdapter: billingAuth,
        billingAdapter: demoBilling,
      }),
    )
    assert.match(pageHtml, /Orders|Service/)
  })

  it('prioritizes original retry in UI and keeps new Dine-In rounds excluded until resolved, plus fail-closed intent storage alert', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const pepsi = menuItemsSeed.find((i) => i.id === 'shared-drk-02')

    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 1, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    const d2 = createNewOrderInSession(store, d1.order.sessionId, {
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(d2.store, d2.order.orderId, pepsi, 1, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, d2.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    const demoBilling = createDemoPreviewBillingAdapter()
    const htmlWithNewRound = renderToStaticMarkup(
      React.createElement(ActiveOrdersView, {
        orderStore: store,
        menuItems: menuItemsSeed,
        permissionAdapter: billingAuth,
        billingAdapter: demoBilling,
        unresolvedBillingIntents: [
          {
            intentKey: 'bill_intent_orig1',
            kind: 'bill',
            sessionId: d1.order.sessionId,
            orderIds: [d1.order.orderId],
            orderNumbers: [d1.order.orderNumber],
            subtotalPaise: paneer.price * 100,
            subtotalINR: paneer.price,
            status: 'uncertain',
          },
        ],
      }),
    )
    assert.match(htmlWithNewRound, /Pending billing retry:/)
    assert.doesNotMatch(htmlWithNewRound, /bill_intent_orig1/)
    assert.match(htmlWithNewRound, /New round\(s\) #002 remain excluded/)
    assert.match(htmlWithNewRound, /Pending retry subtotal:/)

    const blockedHtml = renderToStaticMarkup(
      React.createElement(ActiveOrdersView, {
        orderStore: store,
        menuItems: menuItemsSeed,
        permissionAdapter: billingAuth,
        billingAdapter: demoBilling,
        billingIntentError: 'Persisted billing intent storage is corrupted.',
      }),
    )
    assert.match(blockedHtml, /Billing intent storage blocked:/)
    assert.match(blockedHtml, /Persisted billing intent storage is corrupted\./)
  })
})

describe('Task 012A-FIX regression tests for all four review findings', () => {
  it('Finding 1: resolves recovery deadlock after external success + local save failure even when new Dine-In round appears, and blocks cancel/routing changes on affected orders', () => {
    const baseStorage = createMockLocalStorage()
    let failOrderStoreWrites = false
    const storage = {
      getItem: (k) => baseStorage.getItem(k),
      setItem: (k, v) => {
        if (failOrderStoreWrites && k === ORDER_SESSION_STORAGE_KEYS.STORE) {
          throw new Error('QuotaExceededError: simulated save failure')
        }
        baseStorage.setItem(k, v)
      },
      removeItem: (k) => baseStorage.removeItem(k),
      clear: () => baseStorage.clear(),
    }
    globalThis.window = { localStorage: storage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const pepsi = menuItemsSeed.find((i) => i.id === 'shared-drk-02')

    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 1, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    const seenPayloads = []
    let calls = 0
    const billsByKey = new Map()
    const adapter = createBillingHandoffAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      generateBill(payload) {
        calls += 1
        seenPayloads.push(payload)
        if (billsByKey.has(payload.idempotencyKey)) {
          const prev = billsByKey.get(payload.idempotencyKey)
          assert.equal(payload.payloadIdentity, prev.identity)
          return { ok: true, billId: prev.billId, billNumber: prev.billId }
        }
        const billId = `EXT-FIX-${billsByKey.size + 1}`
        billsByKey.set(payload.idempotencyKey, {
          identity: payload.payloadIdentity,
          billId,
        })
        return { ok: true, billId, billNumber: billId }
      },
    })

    // 1. External bill succeeds, local store write fails -> UNCERTAIN intent persisted with immutable handoffPayload
    failOrderStoreWrites = true
    const firstAttempt = executeBillingIntent(store, {
      sessionId: d1.order.sessionId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(firstAttempt.ok, false)
    assert.equal(firstAttempt.uncertainOutcome, true)
    assert.equal(firstAttempt.localSaveFailed, true)
    assert.equal(calls, 1)
    const origKey = firstAttempt.intentKey
    const persistedIntent = loadBillingIntentStore().store.intentsByKey[origKey]
    assert.equal(persistedIntent.status, BILLING_INTENT_STATUSES.UNCERTAIN)
    assert.deepEqual(persistedIntent.handoffPayload.orderIds, [d1.order.orderId])

    // 2. Storage recovers and a NEW confirmed Dine-In round d2 is added in the same session!
    failOrderStoreWrites = false
    const d2 = createNewOrderInSession(store, d1.order.sessionId, {
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(d2.store, d2.order.orderId, pepsi, 2, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, d2.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    // 3. Cancellation and service routing amendments on unresolved affected order d1 are blocked!
    const cancelBlocked = cancelOrder(store, d1.order.orderId, {
      reason: 'Guest left',
      permissionAdapter: billingAuth,
    })
    assert.equal(cancelBlocked.ok, false)
    assert.match(cancelBlocked.error, /unresolved billing intent/i)

    const amendBlocked = amendConfirmedOrderService(store, {
      orderId: d1.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: 'Pack it',
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    assert.equal(amendBlocked.ok, false)
    assert.match(amendBlocked.error, /unresolved billing intent/i)

    const wholeMoveBlocked = amendConfirmedOrderService(store, {
      orderId: d2.order.orderId,
      amendmentMode: 'whole-session-table-move',
      confirmWholeSessionTransfer: true,
      detailsInput: { tableId: 'mock-table-02' },
      reason: 'Move party',
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    assert.equal(wholeMoveBlocked.ok, false)
    assert.match(wholeMoveBlocked.error, /unresolved billing intent/i)

    // 4. Retrying original intent via exact intentKey (with d2 present in store) succeeds with exact original key & payload!
    const retryRes = executeBillingIntent(store, {
      sessionId: d1.order.sessionId,
      intentKey: origKey,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(retryRes.ok, true, retryRes.error)
    assert.equal(retryRes.intentKey, origKey)
    assert.equal(retryRes.reusedIntent, true)
    assert.equal(retryRes.bill.billId, 'EXT-FIX-1')
    assert.deepEqual(retryRes.bill.orderIds, [d1.order.orderId])
    assert.equal(calls, 2)
    assert.equal(billsByKey.size, 1)
    assert.deepEqual(seenPayloads[1].orderIds, [d1.order.orderId])
    assert.equal(seenPayloads[1].payloadIdentity, seenPayloads[0].payloadIdentity)
    assert.equal(seenPayloads[1].subtotalPaise, seenPayloads[0].subtotalPaise)

    // New round d2 remains open & unbilled until billed by a NEW intent (strict grouping still applies)
    assert.equal(retryRes.store.ordersById[d2.order.orderId].status, ORDER_STATUSES.OPEN)
    assert.equal(retryRes.store.ordersById[d2.order.orderId].billId, null)

    const d2BillRes = executeBillingIntent(retryRes.store, {
      sessionId: d1.order.sessionId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(d2BillRes.ok, true, d2BillRes.error)
    assert.notEqual(d2BillRes.intentKey, origKey)
    assert.deepEqual(d2BillRes.bill.orderIds, [d2.order.orderId])
    assert.equal(calls, 3)
    assert.equal(billsByKey.size, 2)

    // 5. Target integrity guard: if an unresolved intent's order was tampered/cancelled in store, retry fails closed & preserves uncertainty
    const tamperedStore = createEmptyOrderSessionStore()
    const t1 = createDraftOrder(tamperedStore, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-03', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    let tStore = addItemToOrderCart(t1.store, t1.order.orderId, paneer, 1, {
      permissionAdapter: billingAuth,
    }).store
    tStore = confirmDraftOrderToKitchen(tStore, t1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    failOrderStoreWrites = true
    const failT = executeBillingIntent(tStore, {
      sessionId: t1.order.sessionId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(failT.uncertainOutcome, true)
    failOrderStoreWrites = false

    const mutatedStore = {
      ...tStore,
      ordersById: {
        ...tStore.ordersById,
        [t1.order.orderId]: {
          ...tStore.ordersById[t1.order.orderId],
          status: ORDER_STATUSES.CANCELLED,
        },
      },
    }
    const callsBeforeTamperRetry = calls
    const tamperedRetry = executeBillingIntent(mutatedStore, {
      sessionId: t1.order.sessionId,
      intentKey: failT.intentKey,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(tamperedRetry.ok, false)
    assert.equal(tamperedRetry.conflict, true)
    assert.equal(tamperedRetry.uncertainOutcome, true)
    assert.equal(calls, callsBeforeTamperRetry)
    assert.equal(
      loadBillingIntentStore().store.intentsByKey[failT.intentKey].status,
      BILLING_INTENT_STATUSES.UNCERTAIN,
    )
  })

  it('Finding 2: fails closed on corrupted or transient unreadable intent storage without minting new keys, and recovers when writable', () => {
    const baseStorage = createMockLocalStorage()
    let throwReads = false
    let failWrites = false
    const storage = {
      getItem: (k) => {
        if (throwReads && k === ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS) {
          throw new Error('Transient IndexedDB/localStorage read error')
        }
        return baseStorage.getItem(k)
      },
      setItem: (k, v) => {
        if (failWrites && k === ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS) {
          throw new Error('Simulated intent write failure')
        }
        baseStorage.setItem(k, v)
      },
      removeItem: (k) => baseStorage.removeItem(k),
      clear: () => baseStorage.clear(),
    }
    globalThis.window = { localStorage: storage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 1, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    let adapterCalls = 0
    let throwOnce = true
    const adapter = createBillingHandoffAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      generateBill(payload) {
        adapterCalls += 1
        if (throwOnce) {
          throwOnce = false
          throw new Error('Network drop')
        }
        return { ok: true, billId: 'EXT-REC-1', billNumber: 'EXT-REC-1', key: payload.idempotencyKey }
      },
    })

    // Initial uncertain attempt
    const first = executeBillingIntent(store, {
      sessionId: d1.order.sessionId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(first.ok, false)
    assert.equal(first.uncertainOutcome, true)
    assert.equal(adapterCalls, 1)
    const savedRawIntents = baseStorage.getItem(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS)

    // Transient read failure: must fail closed, 0 external calls, never overwrite stored intent or mint new key
    throwReads = true
    assert.equal(loadBillingIntentStore().ok, false)
    assert.equal(reconcileBillingIntentsWithStore(store).ok, false)
    const duringReadErr = executeBillingIntent(store, {
      sessionId: d1.order.sessionId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(duringReadErr.ok, false)
    assert.equal(duringReadErr.storageError, true)
    assert.equal(adapterCalls, 1)
    assert.equal(baseStorage.getItem(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS), savedRawIntents)
    assert.equal(
      cancelOrder(store, d1.order.orderId, { reason: 'Cancel', permissionAdapter: billingAuth }).ok,
      false,
    )

    // Storage becomes readable again -> original intent recovered with exact same key
    throwReads = false
    const recovered = executeBillingIntent(store, {
      sessionId: d1.order.sessionId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(recovered.ok, true, recovered.error)
    assert.equal(recovered.intentKey, first.intentKey)
    assert.equal(recovered.reusedIntent, true)
    assert.equal(adapterCalls, 2)

    // Corrupted JSON / schema / record in intent storage must ALSO fail closed without wiping storage
    const d2 = createDraftOrder(recovered.store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    let tkStore = addItemToOrderCart(d2.store, d2.order.orderId, paneer, 1, {
      permissionAdapter: billingAuth,
    }).store
    tkStore = confirmDraftOrderToKitchen(tkStore, d2.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    for (const corruptValue of [
      '{not-json',
      JSON.stringify({ version: 99, intentsByKey: {} }),
      JSON.stringify({ version: 1, intentsByKey: { bad_key: { intentKey: 'bad_key', kind: 'bill' } } }),
    ]) {
      baseStorage.setItem(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS, corruptValue)
      const loadedCorrupt = loadBillingIntentStore()
      assert.equal(loadedCorrupt.ok, false)
      assert.equal(loadedCorrupt.corrupted, true)
      assert.equal(loadedCorrupt.store, null)
      const blockedExec = executeBillingIntent(tkStore, {
        sessionId: d2.order.sessionId,
        billingAdapter: adapter,
        permissionAdapter: billingAuth,
      })
      assert.equal(blockedExec.ok, false)
      assert.equal(blockedExec.storageError, true)
      assert.equal(adapterCalls, 2)
      assert.equal(baseStorage.getItem(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS), corruptValue)
    }
  })

  it('Finding 3: canonical identity covers destination/routing/metadata/currency and maintains legacy v1 intent & replay compatibility', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')

    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 1, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    const basePayload = validateBillingSelection(store, { sessionId: d1.order.sessionId }).handoffPayload
    const idBase = buildBillingPayloadIdentity(basePayload)

    // Volatile fields must not alter identity
    assert.equal(
      buildBillingPayloadIdentity({
        ...basePayload,
        suggestedBillSeq: 99,
        createdAt: '2099-01-01T00:00:00.000Z',
        idempotencyKey: 'volatile-key',
      }),
      idBase,
    )

    // Materially relevant fields must alter identity
    assert.notEqual(
      buildBillingPayloadIdentity({
        ...basePayload,
        destination: { ...basePayload.destination, tableId: 'mock-table-02' },
      }),
      idBase,
    )
    assert.notEqual(
      buildBillingPayloadIdentity({ ...basePayload, currency: 'USD' }),
      idBase,
    )
    assert.notEqual(
      buildBillingPayloadIdentity({
        ...basePayload,
        orders: [{ ...basePayload.orders[0], fulfillmentMethod: 'table-linked-takeaway' }],
      }),
      idBase,
    )
    assert.notEqual(
      buildBillingPayloadIdentity({
        ...basePayload,
        items: [{ ...basePayload.items[0], name: 'Renamed Dish' }],
      }),
      idBase,
    )

    // Legacy v1 unresolved billing intent must retry using exact legacy key without minting a new key
    const legacyIdentity = buildLegacyBillingPayloadIdentity(basePayload)
    const legacyKey = 'bill_intent_legacy_001'
    storage.setItem(
      ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS,
      JSON.stringify({
        version: 1,
        intentsByKey: {
          [legacyKey]: {
            intentKey: legacyKey,
            kind: 'bill',
            sessionId: d1.order.sessionId,
            billId: '',
            orderIds: [d1.order.orderId],
            subtotalPaise: basePayload.subtotalPaise,
            payloadIdentity: legacyIdentity,
            status: BILLING_INTENT_STATUSES.UNCERTAIN,
            externalBillId: '',
            externalBillNumber: '',
            lastError: 'Pre-upgrade timeout',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        },
      }),
    )

    const seenBilling = []
    const seenSettlement = []
    const legacyAdapter = createBillingHandoffAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      generateBill(payload) {
        seenBilling.push(payload)
        return { ok: true, billId: 'EXT-LEG-1', billNumber: 'EXT-LEG-1' }
      },
      settleBill(payload) {
        seenSettlement.push(payload)
        return { ok: true }
      },
    })

    const retryLegacyBill = executeBillingIntent(store, {
      sessionId: d1.order.sessionId,
      billingAdapter: legacyAdapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(retryLegacyBill.ok, true, retryLegacyBill.error)
    assert.equal(retryLegacyBill.intentKey, legacyKey)
    assert.equal(retryLegacyBill.reusedIntent, true)
    assert.equal(seenBilling.length, 1)
    assert.equal(seenBilling[0].idempotencyKey, legacyKey)
    assert.equal(seenBilling[0].payloadIdentity, legacyIdentity)

    // Replay of legacy v1 bill succeeds cleanly without false identity mismatch
    const legacyBillReplay = requestOrderBilling(retryLegacyBill.store, {
      sessionId: d1.order.sessionId,
      orderIds: [d1.order.orderId],
      idempotencyKey: legacyKey,
      billingAdapter: legacyAdapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(legacyBillReplay.ok, true)
    assert.equal(legacyBillReplay.idempotentReplay, true)
    assert.equal(seenBilling.length, 1)

    // Legacy v1 unresolved settlement intent must also retry with exact legacy key without minting a new key
    const legacySettleIdentity = buildLegacySettlementPayloadIdentity(retryLegacyBill.bill)
    const legacySettleKey = 'settle_intent_legacy_001'
    storage.setItem(
      ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS,
      JSON.stringify({
        version: 1,
        intentsByKey: {
          [legacySettleKey]: {
            intentKey: legacySettleKey,
            kind: 'settle',
            sessionId: d1.order.sessionId,
            billId: retryLegacyBill.bill.billId,
            orderIds: [d1.order.orderId],
            subtotalPaise: retryLegacyBill.bill.subtotalPaise,
            payloadIdentity: legacySettleIdentity,
            status: BILLING_INTENT_STATUSES.UNCERTAIN,
            externalBillId: '',
            externalBillNumber: '',
            lastError: 'Pre-upgrade settle timeout',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        },
      }),
    )

    // Settlement identity checks
    assert.notEqual(
      buildSettlementPayloadIdentity({ ...retryLegacyBill.bill, currency: 'EUR' }),
      buildSettlementPayloadIdentity(retryLegacyBill.bill),
    )

    const retryLegacySettle = executeSettlementIntent(retryLegacyBill.store, {
      billId: retryLegacyBill.bill.billId,
      billingAdapter: legacyAdapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(retryLegacySettle.ok, true, retryLegacySettle.error)
    assert.equal(retryLegacySettle.intentKey, legacySettleKey)
    assert.equal(retryLegacySettle.reusedIntent, true)
    assert.equal(seenSettlement.length, 1)
    assert.equal(seenSettlement[0].idempotencyKey, legacySettleKey)
    assert.equal(seenSettlement[0].payloadIdentity, legacySettleIdentity)
  })

  it('Finding 4: treats success without billId, malformed/ambiguous outcomes, and non-definitive rejections as uncertain (never allowing supersession)', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const pepsi = menuItemsSeed.find((i) => i.id === 'shared-drk-02')

    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: billingAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 1, {
      permissionAdapter: billingAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: billingAuth,
    }).store

    const responseQueue = [
      { ok: true, billId: '' }, // success without valid billId
      'not-an-object', // malformed response
      { ok: true, billId: 'B-AMBIG', uncertain: true }, // contradictory uncertain success
      { ok: false, error: 'Ambiguous gateway failure' }, // missing definitiveNoSideEffect
      { ok: true, billId: 'EXT-F4-1', billNumber: 'EXT-F4-1' },
    ]
    const seenKeys = []
    const adapter = createBillingHandoffAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      generateBill(payload) {
        seenKeys.push(payload.idempotencyKey)
        return responseQueue.shift()
      },
      settleBill: (() => {
        const settleQueue = [
          null, // malformed
          { ok: false, error: 'Unknown settlement error' }, // non-definitive rejection
          { ok: false, uncertain: false, definitiveNoSideEffect: true, error: 'Pre-flight validation' },
          { ok: true },
        ]
        return () => settleQueue.shift()
      })(),
    })

    // First 4 uncertain/malformed responses must all keep UNCERTAIN and reuse the exact same key
    for (let i = 0; i < 4; i += 1) {
      const res = executeBillingIntent(store, {
        sessionId: d1.order.sessionId,
        billingAdapter: adapter,
        permissionAdapter: billingAuth,
      })
      assert.equal(res.ok, false)
      assert.equal(res.uncertainOutcome, true)
      assert.equal(
        loadBillingIntentStore().store.intentsByKey[seenKeys[0]].status,
        BILLING_INTENT_STATUSES.UNCERTAIN,
      )
    }
    assert.equal(new Set(seenKeys).size, 1)

    // Adding a new round while UNCERTAIN cannot supersede with a new key on non-matching selection
    const d2 = createNewOrderInSession(store, d1.order.sessionId, {
      permissionAdapter: billingAuth,
    })
    const storeWithD2 = confirmDraftOrderToKitchen(
      addItemToOrderCart(d2.store, d2.order.orderId, pepsi, 1, {
        permissionAdapter: billingAuth,
      }).store,
      d2.order.orderId,
      { catalogItems: menuItemsSeed, permissionAdapter: billingAuth },
    ).store
    const blockedSupersede = executeBillingIntent(storeWithD2, {
      sessionId: d1.order.sessionId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(blockedSupersede.ok, false)
    assert.equal(blockedSupersede.conflict, true)
    assert.equal(seenKeys.length, 4)

    // Retry succeeds with the same key
    const billOk = executeBillingIntent(storeWithD2, {
      sessionId: d1.order.sessionId,
      intentKey: seenKeys[0],
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(billOk.ok, true, billOk.error)
    assert.equal(billOk.intentKey, seenKeys[0])
    assert.equal(seenKeys.length, 5)

    // Settlement: malformed & ambiguous failures stay UNCERTAIN, never downgraded;
    // definitive no-side-effect on a fresh intent permits REJECTED_CLEAN, while prior UNCERTAIN stays UNCERTAIN
    const s1 = executeSettlementIntent(billOk.store, {
      billId: billOk.bill.billId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(s1.ok, false)
    assert.equal(s1.uncertainOutcome, true)
    const settleKey = s1.intentKey
    assert.equal(
      loadBillingIntentStore().store.intentsByKey[settleKey].status,
      BILLING_INTENT_STATUSES.UNCERTAIN,
    )

    const s2 = executeSettlementIntent(billOk.store, {
      billId: billOk.bill.billId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(s2.ok, false)
    assert.equal(s2.uncertainOutcome, true)
    assert.equal(s2.intentKey, settleKey)
    assert.equal(
      loadBillingIntentStore().store.intentsByKey[settleKey].status,
      BILLING_INTENT_STATUSES.UNCERTAIN,
    )

    // Even a subsequent definitive rejection does not erase prior uncertainty unless fresh intent; retry succeeds
    const s3 = executeSettlementIntent(billOk.store, {
      billId: billOk.bill.billId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(s3.ok, false)
    assert.equal(s3.intentKey, settleKey)
    assert.equal(
      loadBillingIntentStore().store.intentsByKey[settleKey].status,
      BILLING_INTENT_STATUSES.UNCERTAIN,
    )

    const s4 = executeSettlementIntent(billOk.store, {
      billId: billOk.bill.billId,
      billingAdapter: adapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(s4.ok, true, s4.error)
    assert.equal(s4.intentKey, settleKey)

    // Fresh billing intent receiving explicit definitiveNoSideEffect IS marked REJECTED_CLEAN and permits supersession
    const cleanRejectAdapter = createBillingHandoffAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      generateBill() {
        return {
          ok: false,
          uncertain: false,
          definitiveNoSideEffect: true,
          error: 'Explicit pre-billing validation rejected',
        }
      },
    })
    const cleanFail = executeBillingIntent(s4.store, {
      sessionId: d1.order.sessionId,
      billingAdapter: cleanRejectAdapter,
      permissionAdapter: billingAuth,
    })
    assert.equal(cleanFail.ok, false)
    assert.equal(cleanFail.uncertainOutcome, false)
    assert.equal(
      loadBillingIntentStore().store.intentsByKey[cleanFail.intentKey].status,
      BILLING_INTENT_STATUSES.REJECTED_CLEAN,
    )

    // Superseding with a new selection + new key succeeds after REJECTED_CLEAN
    const d3 = createNewOrderInSession(s4.store, d1.order.sessionId, {
      permissionAdapter: billingAuth,
    })
    const s4WithD3 = confirmDraftOrderToKitchen(
      addItemToOrderCart(d3.store, d3.order.orderId, pepsi, 1, {
        permissionAdapter: billingAuth,
      }).store,
      d3.order.orderId,
      { catalogItems: menuItemsSeed, permissionAdapter: billingAuth },
    ).store
    const supersededRes = executeBillingIntent(s4WithD3, {
      sessionId: d1.order.sessionId,
      billingAdapter: createDemoPreviewBillingAdapter(),
      permissionAdapter: billingAuth,
    })
    assert.equal(supersededRes.ok, true, supersededRes.error)
    assert.notEqual(supersededRes.intentKey, cleanFail.intentKey)
  })
})
