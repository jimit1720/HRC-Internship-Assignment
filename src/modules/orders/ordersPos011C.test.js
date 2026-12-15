import assert from 'node:assert/strict'
import { after, afterEach, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import menuItemsSeed from '../../data/menuItems.seed.json' with { type: 'json' }
import {
  createDemoPreviewBillingAdapter,
  requestOrderBilling,
  settleOrderBill,
} from '../../services/orderBillingContract.js'
import {
  addItemToOrderCart,
  advanceKotStatus,
  amendConfirmedOrderService,
  cancelOrder,
  CANCELLATION_TYPES,
  confirmDraftOrderToKitchen,
  createDraftOrder,
  createEmptyOrderSessionStore,
  createNewOrderInSession,
  DRAFT_DISCARD_DEFAULT_REASON,
  getOrderIndependentStatuses,
  getOrderInspectionDetail,
  KOT_STATUSES,
  listKitchenTickets,
  listOrderHistory,
  loadOrderSessionStore,
  MAX_CANCEL_REASON_LENGTH,
  ORDER_STATUSES,
  saveOrderSessionStore,
  SESSION_STATUSES,
} from '../../services/orderSessionService.js'
import {
  createDemoPreviewPermissionAdapter,
  createOrdersPermissionAdapter,
  ORDERS_PERMISSIONS,
  ORDERS_RUNTIME_MODES,
} from '../../services/ordersPermissionAdapter.js'
import {
  listServiceRooms,
  listServiceTables,
  ORDERS_WORKSPACE_VIEWS,
  SERVICE_TYPES,
} from '../../services/serviceSelectionService.js'

function createMockLocalStorage(initial = {}, { failSetItem = false } = {}) {
  const store = new Map(Object.entries(initial))
  let shouldFailSet = failSetItem
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null
    },
    setItem(key, value) {
      if (shouldFailSet) {
        throw new Error('QuotaExceededError: simulated storage write failure')
      }
      store.set(key, String(value))
    },
    removeItem(key) {
      store.delete(key)
    },
    clear() {
      store.clear()
    },
    _setFailWrite(flag) {
      shouldFailSet = Boolean(flag)
    },
  }
}

const originalWindow = globalThis.window

afterEach(() => {
  if (originalWindow === undefined) {
    delete globalThis.window
  } else {
    globalThis.window = originalWindow
  }
})

function setupConfirmedOrder({
  store,
  serviceType = SERVICE_TYPES.DINE_IN,
  detailsInput,
  itemIndex = 0,
  quantity = 2,
  permissionAdapter,
  tableCatalog,
  roomCatalog,
}) {
  const item = menuItemsSeed[itemIndex]
  const draft = createDraftOrder(store, {
    serviceType,
    detailsInput,
    tableCatalog,
    roomCatalog,
    permissionAdapter,
  })
  assert.equal(draft.ok, true, draft.error)
  const added = addItemToOrderCart(draft.store, draft.order.orderId, item, quantity, {
    catalogItems: menuItemsSeed,
    permissionAdapter,
  })
  assert.equal(added.ok, true, added.error)
  const confirmed = confirmDraftOrderToKitchen(added.store, draft.order.orderId, {
    catalogItems: menuItemsSeed,
    permissionAdapter,
  })
  assert.equal(confirmed.ok, true, confirmed.error)
  return confirmed
}

describe('Task 011C cancellation safeguards, audit preservation, and atomic rollback', () => {
  const tableCatalog = listServiceTables()
  const roomCatalog = listServiceRooms()

  it('requires nonblank bounded reason for confirmed cancellation and blocks synthetic defaults', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const auth = createDemoPreviewPermissionAdapter()

    let store = createEmptyOrderSessionStore()
    const conf = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2, guestName: 'Rao' },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    store = conf.store

    const noReason = cancelOrder(store, conf.order.orderId, { permissionAdapter: auth })
    assert.equal(noReason.ok, false)
    assert.match(noReason.error, /reason is required/i)
    assert.ok(noReason.fieldErrors?.reason)

    const blankReason = cancelOrder(store, conf.order.orderId, {
      reason: '   \t\n ',
      permissionAdapter: auth,
    })
    assert.equal(blankReason.ok, false)
    assert.match(blankReason.error, /reason is required/i)

    const longReason = cancelOrder(store, conf.order.orderId, {
      reason: 'x'.repeat(MAX_CANCEL_REASON_LENGTH + 1),
      permissionAdapter: auth,
    })
    assert.equal(longReason.ok, false)
    assert.match(longReason.error, new RegExp(String(MAX_CANCEL_REASON_LENGTH)))
    assert.equal(store.ordersById[conf.order.orderId].status, ORDER_STATUSES.OPEN)
  })

  it('allows unbilled cancellation from pending, preparing, and ready with prep warnings and audit metadata', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const hostAuth = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {
        [ORDERS_PERMISSIONS.MANAGE_ORDERS]: true,
        [ORDERS_PERMISSIONS.VIEW_ORDERS]: true,
        [ORDERS_PERMISSIONS.CREATE_ORDERS]: true,
        [ORDERS_PERMISSIONS.MODIFY_ORDERS]: true,
        [ORDERS_PERMISSIONS.CONFIRM_ORDERS]: true,
        [ORDERS_PERMISSIONS.CANCEL_ORDERS]: true,
        [ORDERS_PERMISSIONS.ADVANCE_KITCHEN]: true,
      },
      actorLabel: 'Floor Supervisor',
      actorRef: 'staff-42',
    })
    const authNoActorRef = createDemoPreviewPermissionAdapter()

    let store = createEmptyOrderSessionStore()
    // 1. Pending cancellation (with authenticated actorRef)
    const pendingConf = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      permissionAdapter: hostAuth,
      tableCatalog,
      roomCatalog,
    })
    store = pendingConf.store
    const pendingCancel = cancelOrder(store, pendingConf.order.orderId, {
      reason: 'Guest left before kitchen start',
      permissionAdapter: hostAuth,
    })
    assert.equal(pendingCancel.ok, true, pendingCancel.error)
    assert.equal(pendingCancel.warning, '')
    assert.equal(pendingCancel.order.priorKitchenStatus, KOT_STATUSES.PENDING)
    assert.equal(pendingCancel.order.cancelledByActorRef, 'staff-42')
    assert.equal(pendingCancel.order.cancellationType, CANCELLATION_TYPES.CONFIRMED_CANCEL)
    assert.equal(pendingCancel.kot.status, KOT_STATUSES.CANCELLED)
    assert.equal(pendingCancel.kot.priorStatus, KOT_STATUSES.PENDING)
    assert.equal(pendingCancel.kot.cancelReason, 'Guest left before kitchen start')
    assert.equal(pendingCancel.kot.cancelledByActorRef, 'staff-42')
    store = pendingCancel.store

    // 2. Preparing cancellation (without actorRef -> must stay null, never fabricated)
    const prepConf = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-02', guestCount: 3 },
      permissionAdapter: authNoActorRef,
      tableCatalog,
      roomCatalog,
    })
    store = advanceKotStatus(prepConf.store, prepConf.kot.kotId, KOT_STATUSES.PREPARING, {
      permissionAdapter: authNoActorRef,
    }).store
    const prepCancel = cancelOrder(store, prepConf.order.orderId, {
      reason: 'Ingredient allergy discovered',
      permissionAdapter: authNoActorRef,
    })
    assert.equal(prepCancel.ok, true, prepCancel.error)
    assert.match(prepCancel.warning, /food waste/i)
    assert.equal(prepCancel.order.priorKitchenStatus, KOT_STATUSES.PREPARING)
    assert.equal(prepCancel.order.cancelledByActorRef, null)
    assert.equal(prepCancel.kot.priorStatus, KOT_STATUSES.PREPARING)
    store = prepCancel.store

    // 3. Ready cancellation (with warning)
    const readyConf = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.ROOM_SERVICE,
      detailsInput: { roomId: 'mock-room-201', stayRef: 'MOCK-STAY-201' },
      permissionAdapter: hostAuth,
      tableCatalog,
      roomCatalog,
    })
    store = advanceKotStatus(readyConf.store, readyConf.kot.kotId, KOT_STATUSES.PREPARING, {
      permissionAdapter: hostAuth,
    }).store
    store = advanceKotStatus(store, readyConf.kot.kotId, KOT_STATUSES.READY, {
      permissionAdapter: hostAuth,
    }).store
    const readyCancel = cancelOrder(store, readyConf.order.orderId, {
      reason: 'Guest checked out early',
      permissionAdapter: hostAuth,
    })
    assert.equal(readyCancel.ok, true, readyCancel.error)
    assert.match(readyCancel.warning, /manager authorization/i)
    assert.equal(readyCancel.order.priorKitchenStatus, KOT_STATUSES.READY)
    assert.equal(readyCancel.kot.statusHistory.at(-1)?.priorStatus, KOT_STATUSES.READY)
    assert.equal(readyCancel.kot.statusHistory.at(-1)?.reason, 'Guest checked out early')

    // Reload persistence preserves audit metadata
    const reloaded = loadOrderSessionStore()
    assert.equal(reloaded.ok, true)
    assert.equal(
      reloaded.store.ordersById[pendingConf.order.orderId].cancelledByActorRef,
      'staff-42',
    )
    assert.equal(
      reloaded.store.ordersById[prepConf.order.orderId].priorKitchenStatus,
      KOT_STATUSES.PREPARING,
    )
    assert.equal(reloaded.store.ordersById[prepConf.order.orderId].cancelledByActorRef, null)
    assert.equal(
      reloaded.store.kotsById[readyConf.kot.kotId].cancelReason,
      'Guest checked out early',
    )
  })

  it('rejects billed, settled, fulfilled, duplicate, stale, inconsistent, and unauthorized cancellations', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const auth = createDemoPreviewPermissionAdapter()
    const billing = createDemoPreviewBillingAdapter()
    const viewOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.VIEW_ORDERS]: true },
    })

    let store = createEmptyOrderSessionStore()
    // Unauthorized
    const c1 = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    store = c1.store
    const unauthRes = cancelOrder(store, c1.order.orderId, {
      reason: 'Try cancel',
      permissionAdapter: viewOnly,
    })
    assert.equal(unauthRes.ok, false)
    assert.match(unauthRes.error, /permission/i)

    // Stale KOT status
    const storePrep = advanceKotStatus(store, c1.kot.kotId, KOT_STATUSES.PREPARING, {
      permissionAdapter: auth,
    }).store
    const staleKot = cancelOrder(storePrep, c1.order.orderId, {
      reason: 'Cancel while stale',
      expectedStatus: ORDER_STATUSES.OPEN,
      expectedKotStatus: KOT_STATUSES.PENDING,
      permissionAdapter: auth,
    })
    assert.equal(staleKot.ok, false)
    assert.equal(staleKot.stale, true)

    // Billed order rejected
    const billed = requestOrderBilling(storePrep, {
      sessionId: c1.order.sessionId,
      orderIds: [c1.order.orderId],
      idempotencyKey: 'bill-c1',
      billingAdapter: billing,
      permissionAdapter: auth,
    })
    assert.equal(billed.ok, true)
    const billedFail = cancelOrder(billed.store, c1.order.orderId, {
      reason: 'Too late',
      permissionAdapter: auth,
    })
    assert.equal(billedFail.ok, false)
    assert.match(billedFail.error, /billed/i)

    // Settled order rejected
    const settled = settleOrderBill(billed.store, {
      billId: billed.bill.billId,
      idempotencyKey: 'settle-c1',
      billingAdapter: billing,
      permissionAdapter: auth,
    })
    assert.equal(settled.ok, true)
    const settledFail = cancelOrder(settled.store, c1.order.orderId, {
      reason: 'Settled cancel attempt',
      permissionAdapter: auth,
    })
    assert.equal(settledFail.ok, false)
    assert.match(settledFail.error, /settled/i)

    // Fulfilled unbilled order rejected
    const c2 = setupConfirmedOrder({
      store: settled.store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-02', guestCount: 2 },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    let s2 = advanceKotStatus(c2.store, c2.kot.kotId, KOT_STATUSES.PREPARING, {
      permissionAdapter: auth,
    }).store
    s2 = advanceKotStatus(s2, c2.kot.kotId, KOT_STATUSES.READY, { permissionAdapter: auth }).store
    s2 = advanceKotStatus(s2, c2.kot.kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: auth }).store
    const fulfilledFail = cancelOrder(s2, c2.order.orderId, {
      reason: 'Already served',
      permissionAdapter: auth,
    })
    assert.equal(fulfilledFail.ok, false)
    assert.match(fulfilledFail.error, /fulfilled/i)

    // Inconsistent missing KOT rejected
    const c3 = setupConfirmedOrder({
      store: s2,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-03', guestCount: 2 },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    const brokenStore = structuredClone(c3.store)
    delete brokenStore.kotsById[c3.kot.kotId]
    const inconsistentFail = cancelOrder(brokenStore, c3.order.orderId, {
      reason: 'Broken KOT',
      permissionAdapter: auth,
    })
    assert.equal(inconsistentFail.ok, false)
    assert.match(inconsistentFail.error, /missing or inconsistent/i)

    // Duplicate cancellation rejected
    const validCancel = cancelOrder(c3.store, c3.order.orderId, {
      reason: 'First cancel',
      permissionAdapter: auth,
    })
    assert.equal(validCancel.ok, true)
    const dupFail = cancelOrder(validCancel.store, c3.order.orderId, {
      reason: 'Second cancel',
      permissionAdapter: auth,
    })
    assert.equal(dupFail.ok, false)
    assert.match(dupFail.error, /already cancelled/i)
  })

  it('handles draft discard with optional reason, discarded item estimate, token retirement, session isolation, preserved snapshots, and storage rollback', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const auth = createDemoPreviewPermissionAdapter()
    const withAmend = createDemoPreviewPermissionAdapter({ amendOrderService: true })

    let store = createEmptyOrderSessionStore()

    // Dine-In session with 2 orders: Order 1 confirmed + amended to linked takeaway; Order 2 draft with items
    const o1 = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 4, guestName: 'Mehta' },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    const amended = amendConfirmedOrderService(o1.store, {
      orderId: o1.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: 'Pack round 1',
      tableCatalog,
      roomCatalog,
      permissionAdapter: withAmend,
    })
    assert.equal(amended.ok, true)
    const linkedToken = amended.order.fulfillment.linkedTakeawayToken
    store = amended.store

    const o2Draft = createNewOrderInSession(store, o1.order.sessionId, { permissionAdapter: auth })
    store = addItemToOrderCart(o2Draft.store, o2Draft.order.orderId, menuItemsSeed[2], 2, {
      catalogItems: menuItemsSeed,
      permissionAdapter: auth,
    }).store

    // Discard non-empty draft without reason -> defaults to draft discard & captures discardedDraftSnapshot
    const discarded = cancelOrder(store, o2Draft.order.orderId, { permissionAdapter: auth })
    assert.equal(discarded.ok, true, discarded.error)
    assert.equal(discarded.order.cancelReason, DRAFT_DISCARD_DEFAULT_REASON)
    assert.equal(discarded.order.cancellationType, CANCELLATION_TYPES.DRAFT_DISCARD)
    assert.equal(discarded.order.priorKitchenStatus, null)
    assert.equal(discarded.order.kotId, null)
    assert.ok(discarded.order.discardedDraftSnapshot)
    assert.equal(discarded.order.discardedDraftSnapshot.notSubmitted, true)
    assert.equal(discarded.order.discardedDraftSnapshot.totalQuantity, 2)
    assert.equal(discarded.store.sessionsById[o1.order.sessionId].status, SESSION_STATUSES.ACTIVE)
    // Unrelated order 1 untouched
    assert.equal(discarded.store.ordersById[o1.order.orderId].status, ORDER_STATUSES.OPEN)

    const discardedDetail = getOrderInspectionDetail(discarded.store, o2Draft.order.orderId, {
      permissionAdapter: auth,
    })
    assert.equal(discardedDetail.ok, true)
    assert.equal(discardedDetail.detail.lineSource, 'discarded-draft-snapshot')
    assert.equal(discardedDetail.detail.isDraftDiscard, true)
    assert.equal(discardedDetail.detail.items.length, 1)

    // Storage failure rollback on cancelling confirmed Order 1
    storage._setFailWrite(true)
    const failedSave = cancelOrder(discarded.store, o1.order.orderId, {
      reason: 'Storage will fail',
      permissionAdapter: auth,
    })
    assert.equal(failedSave.ok, false)
    assert.equal(failedSave.store.ordersById[o1.order.orderId].status, ORDER_STATUSES.OPEN)
    assert.equal(failedSave.store.retiredTokens[linkedToken], undefined)
    storage._setFailWrite(false)

    // Valid cancel of confirmed Order 1 preserves frozen submittedSnapshot, KOT history, amendment history,
    // retires linked takeaway token, and keeps Dine-In session open
    const o1Cancel = cancelOrder(discarded.store, o1.order.orderId, {
      reason: 'Guest cancelled packed item',
      permissionAdapter: auth,
    })
    assert.equal(o1Cancel.ok, true, o1Cancel.error)
    assert.ok(o1Cancel.store.retiredTokens[linkedToken])
    assert.equal(o1Cancel.order.fulfillment.tokenRetired, true)
    assert.equal(o1Cancel.store.sessionsById[o1.order.sessionId].status, SESSION_STATUSES.ACTIVE)
    assert.ok(o1Cancel.order.submittedSnapshot)
    assert.equal(o1Cancel.order.submittedSnapshot.items.length, 1)
    assert.equal(o1Cancel.order.serviceAmendmentHistory.length, 1)
    assert.equal(o1Cancel.kot.items.length, 1)
    assert.equal(o1Cancel.kot.statusHistory.length, 2)

    // Standalone Takeaway cancellation retires token and closes takeaway session
    const tk = setupConfirmedOrder({
      store: o1Cancel.store,
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap', customerName: 'Neha' },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    const tkToken = tk.order.serviceDetails.takeawayToken
    const tkCancel = cancelOrder(tk.store, tk.order.orderId, {
      reason: 'Customer left counter',
      permissionAdapter: auth,
    })
    assert.equal(tkCancel.ok, true)
    assert.ok(tkCancel.store.retiredTokens[tkToken])
    assert.equal(tkCancel.store.sessionsById[tk.order.sessionId].status, SESSION_STATUSES.CLOSED)
  })
})

describe('Task 011C paid-unfulfilled classification and history boundaries across all services', () => {
  const tableCatalog = listServiceTables()
  const roomCatalog = listServiceRooms()

  it('keeps paid-but-unfulfilled orders active for Dine-In, Room Service, Takeaway, and Linked Takeaway until BOTH settled AND fulfilled, and rejects closed-session bypass', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const auth = createDemoPreviewPermissionAdapter()
    const withAmend = createDemoPreviewPermissionAdapter({ amendOrderService: true })
    const billing = createDemoPreviewBillingAdapter()

    let store = createEmptyOrderSessionStore()

    // 1. Dine-In paid-but-unfulfilled
    const dine = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    const dineB = requestOrderBilling(dine.store, {
      sessionId: dine.order.sessionId,
      orderIds: [dine.order.orderId],
      idempotencyKey: 'b-dine',
      billingAdapter: billing,
      permissionAdapter: auth,
    })
    store = settleOrderBill(dineB.store, {
      billId: dineB.bill.billId,
      idempotencyKey: 's-dine',
      billingAdapter: billing,
      permissionAdapter: auth,
    }).store

    // 2. Room Service paid-but-unfulfilled
    const room = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.ROOM_SERVICE,
      detailsInput: { roomId: 'mock-room-201', stayRef: 'MOCK-STAY-201' },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    const roomB = requestOrderBilling(room.store, {
      sessionId: room.order.sessionId,
      orderIds: [room.order.orderId],
      idempotencyKey: 'b-room',
      billingAdapter: billing,
      permissionAdapter: auth,
    })
    store = settleOrderBill(roomB.store, {
      billId: roomB.bill.billId,
      idempotencyKey: 's-room',
      billingAdapter: billing,
      permissionAdapter: auth,
    }).store

    // 3. Standalone Takeaway paid-but-unfulfilled
    const tk = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap' },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    const tkB = requestOrderBilling(tk.store, {
      sessionId: tk.order.sessionId,
      orderIds: [tk.order.orderId],
      idempotencyKey: 'b-tk',
      billingAdapter: billing,
      permissionAdapter: auth,
    })
    store = settleOrderBill(tkB.store, {
      billId: tkB.bill.billId,
      idempotencyKey: 's-tk',
      billingAdapter: billing,
      permissionAdapter: auth,
    }).store

    // 4. Table-Linked Takeaway paid-but-unfulfilled
    const linkedRaw = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-02', guestCount: 3 },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    const linkedAmend = amendConfirmedOrderService(linkedRaw.store, {
      orderId: linkedRaw.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: 'Pack table 2 order',
      tableCatalog,
      roomCatalog,
      permissionAdapter: withAmend,
    })
    assert.equal(linkedAmend.ok, true)
    const linkedB = requestOrderBilling(linkedAmend.store, {
      sessionId: linkedAmend.order.sessionId,
      orderIds: [linkedAmend.order.orderId],
      idempotencyKey: 'b-linked',
      billingAdapter: billing,
      permissionAdapter: auth,
    })
    store = settleOrderBill(linkedB.store, {
      billId: linkedB.bill.billId,
      idempotencyKey: 's-linked',
      billingAdapter: billing,
      permissionAdapter: auth,
    }).store

    // Every single paid-but-unfulfilled order MUST be active and NOT in history
    for (const id of [
      dine.order.orderId,
      room.order.orderId,
      tk.order.orderId,
      linkedAmend.order.orderId,
    ]) {
      const ord = store.ordersById[id]
      const kot = store.kotsById[ord.kotId]
      const bill = store.billsById[ord.billId]
      const st = getOrderIndependentStatuses(ord, kot, bill)
      assert.equal(st.isActiveRecord, true, `Expected ${ord.orderNumber} to remain active`)
      assert.equal(st.isPriorRecord, false, `Expected ${ord.orderNumber} NOT to be prior`)
    }
    const viewOrdersOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.VIEW_ORDERS]: true },
    })
    assert.equal(listOrderHistory(store, { permissionAdapter: viewOrdersOnly }).length, 0)

    // Closed-session bypass check: even if a session is forcibly marked closed while an order is NOT fulfilled+settled,
    // listOrderHistory must NOT admit it.
    const forcedClosedStore = structuredClone(store)
    forcedClosedStore.sessionsById[dine.order.sessionId].status = SESSION_STATUSES.CLOSED
    assert.equal(
      listOrderHistory(forcedClosedStore, { permissionAdapter: viewOrdersOnly }).length,
      0,
    )

    // Fulfill Dine-In and Room Service KOTs -> now those 2 enter history; unfulfilled Takeaway & Linked Takeaway stay active
    store = advanceKotStatus(store, dine.kot.kotId, KOT_STATUSES.PREPARING, { permissionAdapter: auth }).store
    store = advanceKotStatus(store, dine.kot.kotId, KOT_STATUSES.READY, { permissionAdapter: auth }).store
    store = advanceKotStatus(store, dine.kot.kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: auth }).store

    store = advanceKotStatus(store, room.kot.kotId, KOT_STATUSES.PREPARING, { permissionAdapter: auth }).store
    store = advanceKotStatus(store, room.kot.kotId, KOT_STATUSES.READY, { permissionAdapter: auth }).store
    store = advanceKotStatus(store, room.kot.kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: auth }).store

    assert.equal(listOrderHistory(store, { permissionAdapter: viewOrdersOnly }).length, 2)
    assert.equal(
      listOrderHistory(store, { statusFilter: 'completed', permissionAdapter: viewOrdersOnly }).length,
      2,
    )
    assert.equal(
      listOrderHistory(store, { statusFilter: 'cancelled', permissionAdapter: viewOrdersOnly }).length,
      0,
    )
    assert.equal(
      listOrderHistory(store, {
        serviceType: SERVICE_TYPES.ROOM_SERVICE,
        permissionAdapter: viewOrdersOnly,
      }).length,
      1,
    )

    // Unauthorized permissionAdapter fails closed in listOrderHistory
    const noView = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {},
    })
    assert.equal(listOrderHistory(store, { permissionAdapter: noView }).length, 0)
  })
})

describe('Task 011C UI rendering for cancelled KOT, read-only OrderHistoryView, and modal outside inert backdrop', () => {
  let viteServer
  let OrdersPage
  let ActiveOrdersView
  let KitchenOrdersView
  let OrderHistoryView
  let OrderSessionDetailDialog

  before(async () => {
    viteServer = await createServer({
      server: { middlewareMode: true },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true },
    })
    OrdersPage = (await viteServer.ssrLoadModule('/src/modules/orders/OrdersPage.jsx')).default
    ActiveOrdersView = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/ActiveOrdersView.jsx')
    ).default
    KitchenOrdersView = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/KitchenOrdersView.jsx')
    ).default
    OrderHistoryView = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/OrderHistoryView.jsx')
    ).default
    OrderSessionDetailDialog = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/OrderSessionDetailDialog.jsx')
    ).default
  })

  after(async () => {
    await viteServer?.close()
  })

  it('renders cancelled KOT audit info, paid-unfulfilled active notice, read-only History with zero mutation controls, and History modal outside inert backdrop', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const tableCatalog = listServiceTables()
    const roomCatalog = listServiceRooms()
    const auth = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.PREVIEW,
      isDemo: true,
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
        [ORDERS_PERMISSIONS.REQUEST_BILLING]: true,
        [ORDERS_PERMISSIONS.SETTLE_BILLING]: true,
      },
      actorRef: 'mgr-07',
    })
    const billing = createDemoPreviewBillingAdapter()

    let store = createEmptyOrderSessionStore()
    // Confirmed Dine-In amended table move then cancelled
    const c1 = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    store = amendConfirmedOrderService(c1.store, {
      orderId: c1.order.orderId,
      amendmentMode: 'whole-session-table-move',
      detailsInput: { tableId: 'mock-table-02', guestCount: 2 },
      reason: 'Moved to patio',
      confirmWholeSessionTransfer: true,
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    }).store
    store = advanceKotStatus(store, c1.kot.kotId, KOT_STATUSES.PREPARING, {
      permissionAdapter: auth,
    }).store
    store = cancelOrder(store, c1.order.orderId, {
      reason: 'Guest left suddenly',
      permissionAdapter: auth,
    }).store

    // Paid-but-unfulfilled Dine-In order remains in ActiveOrdersView
    const c2 = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-03', guestCount: 2 },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    const b2 = requestOrderBilling(c2.store, {
      sessionId: c2.order.sessionId,
      orderIds: [c2.order.orderId],
      idempotencyKey: 'b2-ui',
      billingAdapter: billing,
      permissionAdapter: auth,
    })
    store = settleOrderBill(b2.store, {
      billId: b2.bill.billId,
      idempotencyKey: 's2-ui',
      billingAdapter: billing,
      permissionAdapter: auth,
    }).store

    // Draft discarded with items
    const d3 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    })
    store = addItemToOrderCart(d3.store, d3.order.orderId, menuItemsSeed[0], 1, {
      catalogItems: menuItemsSeed,
      permissionAdapter: auth,
    }).store
    store = cancelOrder(store, d3.order.orderId, { permissionAdapter: auth }).store

    saveOrderSessionStore(store)

    // ActiveOrdersView shows paid-unfulfilled note
    const activeHtml = renderToStaticMarkup(
      React.createElement(ActiveOrdersView, {
        orderStore: store,
        menuItems: menuItemsSeed,
        permissionAdapter: auth,
        billingAdapter: billing,
      }),
    )
    assert.match(activeHtml, /Paid\. Awaiting fulfillment/)
    assert.match(activeHtml, /Guest left suddenly/)

    // KitchenOrdersView cancelled ticket audit
    const viewKitchenOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.VIEW_KITCHEN]: true },
    })
    const completedTickets = listKitchenTickets(store, {
      includeCompleted: true,
      permissionAdapter: viewKitchenOnly,
    })
    assert.equal(completedTickets.length, 1)
    assert.equal(completedTickets[0].status, KOT_STATUSES.CANCELLED)
    assert.equal(completedTickets[0].priorStatus, KOT_STATUSES.PREPARING)
    assert.equal(completedTickets[0].cancelReason, 'Guest left suddenly')
    assert.equal(completedTickets[0].cancelledByActorRef, 'mgr-07')
    assert.equal(completedTickets[0].items.length, 1)
    assert.ok(completedTickets[0].amendmentNotice)
    const kitchenHtml = renderToStaticMarkup(
      React.createElement(KitchenOrdersView, {
        orderStore: store,
        permissionAdapter: auth,
        initialShowCompleted: true,
      }),
    )
    assert.match(kitchenHtml, /Fulfilled \/ Cancelled/)
    assert.match(kitchenHtml, /Guest left suddenly/)
    assert.match(kitchenHtml, /Prior stage:\s*preparing/i)
    assert.match(kitchenHtml, /mgr-07/)
    assert.match(kitchenHtml, /Routing Amended:/)

    // OrderHistoryView with permission gating
    const noViewAuth = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {},
    })
    const deniedHistoryHtml = renderToStaticMarkup(
      React.createElement(OrderHistoryView, {
        orderStore: store,
        permissionAdapter: noViewAuth,
      }),
    )
    assert.match(deniedHistoryHtml, /Permission denied/)

    const historyHtml = renderToStaticMarkup(
      React.createElement(OrderHistoryView, {
        orderStore: store,
        menuItems: menuItemsSeed,
        permissionAdapter: auth,
      }),
    )
    assert.match(historyHtml, /All Records/)
    assert.match(historyHtml, /Completed/)
    assert.match(historyHtml, /Cancelled \(Confirmed\)/)
    assert.match(historyHtml, /Discarded Before Submission/)
    assert.match(historyHtml, /Guest left suddenly/)
    assert.match(historyHtml, /Prior Kitchen Stage: preparing/)
    assert.match(historyHtml, /mgr-07/)
    assert.match(historyHtml, /Original routing:/)
    assert.match(historyHtml, /Inspect Details/)
    // Zero mutation controls in OrderHistoryView
    assert.equal(historyHtml.includes('Resume Order'), false)
    assert.equal(historyHtml.includes('Amend Service'), false)
    assert.equal(historyHtml.includes('Simulate Billing'), false)
    assert.equal(historyHtml.includes('Simulate Payment'), false)
    assert.equal(historyHtml.includes('Close Session'), false)
    assert.equal(/>Cancel Order<\/button>/.test(historyHtml), false)
    assert.equal(/>Discard Order<\/button>/.test(historyHtml), false)

    // Read-only OrderSessionDetailDialog in History suppresses amendment & resume controls
    const dialogHtml = renderToStaticMarkup(
      React.createElement(OrderSessionDetailDialog, {
        dialogState: { mode: 'order', orderId: c1.order.orderId },
        orderStore: store,
        menuItems: menuItemsSeed,
        permissionAdapter: auth,
        readOnly: true,
      }),
    )
    assert.match(dialogHtml, /Cancelled Order Record \(Read-Only\)/)
    assert.match(dialogHtml, /Guest left suddenly/)
    assert.match(dialogHtml, /Prior Kitchen Status/)
    assert.match(dialogHtml, /mgr-07/)
    assert.equal(dialogHtml.includes('Amend Service / Routing'), false)
    assert.equal(dialogHtml.includes('Resume Order'), false)

    // OrdersPage renders History modal outside inert backdrop-scope
    const historyModalPageHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, {
        runtimeMode: ORDERS_RUNTIME_MODES.PREVIEW,
        permissionAdapter: auth,
        initialActiveView: ORDERS_WORKSPACE_VIEWS.HISTORY,
        initialInspectionDialogState: { mode: 'order', orderId: c1.order.orderId },
      }),
    )
    assert.match(historyModalPageHtml, /orders-page__backdrop-scope" aria-hidden="true" inert=""/)
    assert.match(historyModalPageHtml, /role="dialog"/)
    assert.match(historyModalPageHtml, /Guest left suddenly/)
    assert.equal(historyModalPageHtml.includes('Amend Service / Routing'), false)
  })
})
