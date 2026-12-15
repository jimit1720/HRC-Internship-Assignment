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
  confirmDraftOrderToKitchen,
  createDraftOrder,
  createEmptyOrderSessionStore,
  createNewOrderInSession,
  formatOrderServiceSummary,
  FULFILLMENT_METHODS,
  getOrderInspectionDetail,
  KOT_STATUSES,
  listKitchenTickets,
  listOrderHistory,
  loadOrderSessionStore,
  lookupDraftOrder,
  ORDER_SESSION_STORAGE_KEYS,
  queryActiveSessionsAndOrders,
  saveOrderSessionStore,
  SESSION_STATUSES,
} from '../../services/orderSessionService.js'
import {
  createDemoPreviewPermissionAdapter,
  createOrdersPermissionAdapter,
  hasOrderPermission,
  ORDERS_PERMISSIONS,
  ORDERS_RUNTIME_MODES,
} from '../../services/ordersPermissionAdapter.js'
import {
  listServiceRooms,
  listServiceTables,
  ORDERS_WORKSPACE_VIEWS,
  SERVICE_TYPES,
  TAKEAWAY_PICKUP_PREFERENCES,
} from '../../services/serviceSelectionService.js'

function createMockLocalStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null
    },
    setItem(key, value) {
      store.set(key, String(value))
    },
    removeItem(key) {
      store.delete(key)
    },
    clear() {
      store.clear()
    },
    _dump() {
      return Object.fromEntries(store.entries())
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
  const draftRes = createDraftOrder(store, {
    serviceType,
    detailsInput,
    tableCatalog,
    roomCatalog,
    permissionAdapter,
  })
  assert.equal(draftRes.ok, true, draftRes.error)
  const addRes = addItemToOrderCart(draftRes.store, draftRes.order.orderId, item, quantity, {
    permissionAdapter,
  })
  assert.equal(addRes.ok, true, addRes.error)
  const confRes = confirmDraftOrderToKitchen(addRes.store, draftRes.order.orderId, {
    catalogItems: menuItemsSeed,
    permissionAdapter,
  })
  assert.equal(confRes.ok, true, confRes.error)
  return confRes
}

describe('Task 011B table-linked takeaway, inline amendments, and safe transfers', () => {
  it('converts a confirmed Dine-In order to table-linked takeaway with combined table bill and no duplicate KOT/order', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const tableCatalog = listServiceTables()
    const roomCatalog = listServiceRooms()
    const auth = createDemoPreviewPermissionAdapter()
    const billing = createDemoPreviewBillingAdapter()

    // Create a standalone takeaway draft to occupy TK-101 so linked token must not collide
    let store = createEmptyOrderSessionStore()
    const standaloneDraft = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { customerName: 'Walk-in' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    })
    assert.equal(standaloneDraft.order.serviceDetails.takeawayToken, 'TK-101')
    store = standaloneDraft.store

    // Round 1 at Table T-01 (confirmed & preparing)
    const r1 = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2, guestName: 'Rohan' },
      itemIndex: 0,
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    store = r1.store

    // Round 2 at Table T-01 (confirmed & advancing to preparing)
    const r2Draft = createNewOrderInSession(store, r1.order.sessionId, {
      permissionAdapter: auth,
    })
    assert.equal(r2Draft.ok, true)
    store = addItemToOrderCart(r2Draft.store, r2Draft.order.orderId, menuItemsSeed[1], 1, {
      permissionAdapter: auth,
    }).store
    const r2 = confirmDraftOrderToKitchen(store, r2Draft.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: auth,
    })
    assert.equal(r2.ok, true)
    store = advanceKotStatus(r2.store, r2.kot.kotId, KOT_STATUSES.PREPARING, {
      permissionAdapter: auth,
    }).store

    const beforeOrderCount = Object.keys(store.ordersById).length
    const beforeKotCount = Object.keys(store.kotsById).length
    const originalSnapshot = structuredClone(store.ordersById[r2.order.orderId].submittedSnapshot)
    const originalConfirmedAt = store.ordersById[r2.order.orderId].confirmedAt

    // Amend Round 2 to table-linked takeaway
    const amendRes = amendConfirmedOrderService(store, {
      orderId: r2.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      detailsInput: { pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.ASAP },
      reason: 'Guest wants second round packed to go at table',
      expectedRevision: 0,
      requestId: 'req-pack-r2',
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    })
    assert.equal(amendRes.ok, true, amendRes.error)
    store = amendRes.store

    // Same counts, IDs, snapshot, KOT stage, and timestamps preserved
    assert.equal(Object.keys(store.ordersById).length, beforeOrderCount)
    assert.equal(Object.keys(store.kotsById).length, beforeKotCount)
    const amendedOrder = store.ordersById[r2.order.orderId]
    const amendedKot = store.kotsById[r2.kot.kotId]
    assert.equal(amendedOrder.orderId, r2.order.orderId)
    assert.equal(amendedOrder.orderNumber, r2.order.orderNumber)
    assert.equal(amendedOrder.kotId, r2.kot.kotId)
    assert.equal(amendedOrder.confirmedAt, originalConfirmedAt)
    assert.deepEqual(amendedOrder.submittedSnapshot, originalSnapshot)

    // Billing/session stays dine-in at same session & table, with unique non-colliding linked token
    assert.equal(amendedOrder.serviceType, SERVICE_TYPES.DINE_IN)
    assert.equal(amendedOrder.sessionId, r1.order.sessionId)
    assert.equal(amendedOrder.fulfillment.method, FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY)
    assert.equal(amendedOrder.fulfillment.linkedTakeawayToken, 'TK-102')
    assert.notEqual(amendedOrder.fulfillment.linkedTakeawayToken, 'TK-101')
    assert.equal(formatOrderServiceSummary(amendedOrder), 'Takeaway · TK-102 · deliver to T-01')

    // KOT preserves status/items and shows updated routing + amendment notice
    assert.equal(amendedKot.status, KOT_STATUSES.PREPARING)
    assert.equal(amendedKot.kotNumber, r2.kot.kotNumber)
    assert.equal(amendedKot.destinationSummary, 'Takeaway · TK-102 · deliver to T-01')
    assert.match(amendedKot.amendmentNotice, /same ticket — no re-preparation/i)

    // Search by linked token finds the Dine-In session, not misclassified as independent takeaway
    const byToken = queryActiveSessionsAndOrders(store, {
      searchQuery: 'TK-102',
      permissionAdapter: auth,
    })
    assert.equal(byToken.ok, true)
    assert.equal(byToken.sessions.length, 1)
    assert.equal(byToken.sessions[0].session.sessionId, r1.order.sessionId)

    const misclassified = queryActiveSessionsAndOrders(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      searchQuery: 'TK-102',
      permissionAdapter: auth,
    })
    assert.equal(misclassified.sessions.length, 0)

    // Reject token-based resume of submitted linked order
    const draftLookup = lookupDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      takeawayToken: 'TK-102',
    })
    assert.equal(draftLookup.ok, false)
    assert.match(draftLookup.error, /submitted order/i)

    // Combined table bill includes BOTH Round 1 (normal Dine-In) and Round 2 (table-linked takeaway)
    const billRes = requestOrderBilling(store, {
      sessionId: r1.order.sessionId,
      idempotencyKey: 'bill-combined-t01',
      billingAdapter: billing,
      permissionAdapter: auth,
    })
    assert.equal(billRes.ok, true, billRes.error)
    assert.equal(billRes.bill.orderIds.length, 2)
    assert.ok(billRes.bill.orderIds.includes(r1.order.orderId))
    assert.ok(billRes.bill.orderIds.includes(r2.order.orderId))

    // Inspection shows original vs current routing and audit history with no fabricated actor identity
    const detailRes = getOrderInspectionDetail(store, r2.order.orderId, {
      menuItems: menuItemsSeed,
      permissionAdapter: auth,
    })
    assert.equal(detailRes.ok, true)
    assert.equal(detailRes.detail.currentServiceSummary, 'Takeaway · TK-102 · deliver to T-01')
    assert.match(detailRes.detail.originalServiceSummary, /Dine-In · T-01/)
    assert.equal(detailRes.detail.serviceAmendmentHistory.length, 1)
    assert.equal(detailRes.detail.serviceAmendmentHistory[0].actorRef, null)
  })

  it('reverses table-linked takeaway back to normal Dine-In, retires old token, and allocates fresh token on re-pack', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const tableCatalog = listServiceTables()
    const roomCatalog = listServiceRooms()
    const auth = createDemoPreviewPermissionAdapter()

    let store = createEmptyOrderSessionStore()
    const conf = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-02', guestCount: 3, guestName: 'Meera' },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    store = conf.store

    const pack1 = amendConfirmedOrderService(store, {
      orderId: conf.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: 'Guest initially asked for takeaway',
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    })
    assert.equal(pack1.ok, true)
    const firstToken = pack1.order.fulfillment.linkedTakeawayToken
    assert.equal(firstToken, 'TK-101')
    store = pack1.store

    const rev = amendConfirmedOrderService(store, {
      orderId: conf.order.orderId,
      amendmentMode: 'return-to-dine-in',
      reason: 'Guest decided to dine at table instead',
      expectedRevision: 1,
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    })
    assert.equal(rev.ok, true, rev.error)
    store = rev.store
    assert.equal(rev.order.sessionId, conf.order.sessionId)
    assert.equal(rev.order.fulfillment.method, FULFILLMENT_METHODS.TABLE_SERVICE)
    assert.equal(rev.order.fulfillment.linkedTakeawayToken, '')
    assert.ok(store.retiredTokens[firstToken])
    assert.match(rev.kot.destinationSummary, /^Dine-In · T-02/)

    // Re-pack allocates fresh token (never reuses retired TK-101)
    const pack2 = amendConfirmedOrderService(store, {
      orderId: conf.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: 'Guest changed mind again for packing',
      expectedRevision: 2,
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    })
    assert.equal(pack2.ok, true, pack2.error)
    assert.equal(pack2.order.fulfillment.linkedTakeawayToken, 'TK-102')
    assert.notEqual(pack2.order.fulfillment.linkedTakeawayToken, firstToken)
  })

  it('retires linked token only when BOTH settled and fulfilled (in either order) without closing Dine-In session, and on cancellation', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const tableCatalog = listServiceTables()
    const roomCatalog = listServiceRooms()
    const auth = createDemoPreviewPermissionAdapter()
    const billing = createDemoPreviewBillingAdapter()

    let store = createEmptyOrderSessionStore()
    // Case A: Settled first -> Fulfilled second
    const a = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2, guestName: 'A' },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    store = amendConfirmedOrderService(a.store, {
      orderId: a.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: 'Pack A',
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    }).store
    const tokenA = store.ordersById[a.order.orderId].fulfillment.linkedTakeawayToken

    const billA = requestOrderBilling(store, {
      sessionId: a.order.sessionId,
      billingAdapter: billing,
      permissionAdapter: auth,
    })
    store = settleOrderBill(billA.store, {
      billId: billA.bill.billId,
      billingAdapter: billing,
      permissionAdapter: auth,
    }).store
    // Paid but not fulfilled -> token must NOT retire yet
    assert.equal(Boolean(store.retiredTokens[tokenA]), false)
    assert.equal(store.sessionsById[a.order.sessionId].status, SESSION_STATUSES.ACTIVE)

    store = advanceKotStatus(store, a.kot.kotId, KOT_STATUSES.PREPARING, { permissionAdapter: auth }).store
    store = advanceKotStatus(store, a.kot.kotId, KOT_STATUSES.READY, { permissionAdapter: auth }).store
    store = advanceKotStatus(store, a.kot.kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: auth }).store
    // Now BOTH settled + fulfilled -> token retires, Dine-In session stays ACTIVE!
    assert.ok(store.retiredTokens[tokenA])
    assert.equal(store.ordersById[a.order.orderId].fulfillment.tokenRetired, true)
    assert.equal(store.sessionsById[a.order.sessionId].status, SESSION_STATUSES.ACTIVE)

    // Case B: Fulfilled first -> Settled second
    const b = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-02', guestCount: 2, guestName: 'B' },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    store = amendConfirmedOrderService(b.store, {
      orderId: b.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: 'Pack B',
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    }).store
    const tokenB = store.ordersById[b.order.orderId].fulfillment.linkedTakeawayToken

    store = advanceKotStatus(store, b.kot.kotId, KOT_STATUSES.PREPARING, { permissionAdapter: auth }).store
    store = advanceKotStatus(store, b.kot.kotId, KOT_STATUSES.READY, { permissionAdapter: auth }).store
    store = advanceKotStatus(store, b.kot.kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: auth }).store
    // Fulfilled but unsettled -> token must NOT retire yet
    assert.equal(Boolean(store.retiredTokens[tokenB]), false)

    const billB = requestOrderBilling(store, {
      sessionId: b.order.sessionId,
      billingAdapter: billing,
      permissionAdapter: auth,
    })
    store = settleOrderBill(billB.store, {
      billId: billB.bill.billId,
      billingAdapter: billing,
      permissionAdapter: auth,
    }).store
    assert.ok(store.retiredTokens[tokenB])
    assert.equal(store.sessionsById[b.order.sessionId].status, SESSION_STATUSES.ACTIVE)

    // Case C: Cancellation retires linked token without closing table session
    const c = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-03', guestCount: 2, guestName: 'C' },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    store = amendConfirmedOrderService(c.store, {
      orderId: c.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: 'Pack C',
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    }).store
    const tokenC = store.ordersById[c.order.orderId].fulfillment.linkedTakeawayToken
    const cancelRes = cancelOrder(store, c.order.orderId, {
      reason: 'Guest cancelled',
      permissionAdapter: auth,
    })
    assert.equal(cancelRes.ok, true)
    assert.ok(cancelRes.store.retiredTokens[tokenC])
    assert.equal(cancelRes.store.sessionsById[c.order.sessionId].status, SESSION_STATUSES.ACTIVE)
  })

  it('moves whole Dine-In party preserving sessionId, combined orders, and linked token routing, while rejecting unsafe/occupied targets', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const tableCatalog = listServiceTables()
    const roomCatalog = listServiceRooms()
    const auth = createDemoPreviewPermissionAdapter()
    const billing = createDemoPreviewBillingAdapter()

    let store = createEmptyOrderSessionStore()
    const o1 = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 4, guestName: 'Kapoor' },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    store = o1.store
    const o2Draft = createNewOrderInSession(store, o1.order.sessionId, { permissionAdapter: auth })
    store = addItemToOrderCart(o2Draft.store, o2Draft.order.orderId, menuItemsSeed[2], 1, {
      permissionAdapter: auth,
    }).store
    const o2 = confirmDraftOrderToKitchen(store, o2Draft.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: auth,
    })
    store = amendConfirmedOrderService(o2.store, {
      orderId: o2.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: 'Pack dessert to go',
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    }).store
    const linkedToken = store.ordersById[o2.order.orderId].fulfillment.linkedTakeawayToken

    // Occupy Table T-02 with another party
    const otherParty = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-02', guestCount: 2, guestName: 'Other' },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    store = otherParty.store

    // Reject moving onto occupied Table T-02
    const occupiedFail = amendConfirmedOrderService(store, {
      orderId: o1.order.orderId,
      amendmentMode: 'whole-session-table-move',
      detailsInput: { tableId: 'mock-table-02', guestCount: 4, guestName: 'Kapoor' },
      confirmWholeSessionTransfer: true,
      reason: 'Move to T-02',
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    })
    assert.equal(occupiedFail.ok, false)
    assert.match(occupiedFail.error, /occupied/i)

    // Reject without explicit whole-session confirmation
    const unconfirmedFail = amendConfirmedOrderService(store, {
      orderId: o1.order.orderId,
      amendmentMode: 'whole-session-table-move',
      detailsInput: { tableId: 'mock-table-04', guestCount: 4, guestName: 'Kapoor' },
      confirmWholeSessionTransfer: false,
      reason: 'Move to T-04',
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    })
    assert.equal(unconfirmedFail.ok, false)

    // Move whole party safely to unoccupied Table T-04
    const moveRes = amendConfirmedOrderService(store, {
      orderId: o1.order.orderId,
      amendmentMode: 'whole-session-table-move',
      detailsInput: { tableId: 'mock-table-04', guestCount: 4, guestName: 'Kapoor' },
      confirmWholeSessionTransfer: true,
      reason: 'Party moved to quieter alcove T-04',
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    })
    assert.equal(moveRes.ok, true, moveRes.error)
    store = moveRes.store

    // Same session ID preserved, both orders moved, linked token preserved without reallocation
    assert.equal(store.ordersById[o1.order.orderId].sessionId, o1.order.sessionId)
    assert.equal(store.ordersById[o2.order.orderId].sessionId, o1.order.sessionId)
    assert.equal(store.sessionsById[o1.order.sessionId].destination.tableId, 'mock-table-04')
    assert.equal(store.ordersById[o2.order.orderId].fulfillment.linkedTakeawayToken, linkedToken)
    assert.equal(
      formatOrderServiceSummary(store.ordersById[o2.order.orderId]),
      `Takeaway · ${linkedToken} · deliver to T-04`,
    )
    assert.equal(
      store.kotsById[o2.kot.kotId].destinationSummary,
      `Takeaway · ${linkedToken} · deliver to T-04`,
    )

    // Combined billing still groups both orders at T-04
    const billRes = requestOrderBilling(store, {
      sessionId: o1.order.sessionId,
      billingAdapter: billing,
      permissionAdapter: auth,
    })
    assert.equal(billRes.ok, true, billRes.error)
    assert.equal(billRes.bill.orderIds.length, 2)

    // Reject whole-session move if session has an unsafe record (e.g. billed order)
    const unsafeMove = amendConfirmedOrderService(billRes.store, {
      orderId: o1.order.orderId,
      amendmentMode: 'whole-session-table-move',
      detailsInput: { tableId: 'mock-table-03', guestCount: 4, guestName: 'Kapoor' },
      confirmWholeSessionTransfer: true,
      reason: 'Should fail because billed',
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    })
    assert.equal(unsafeMove.ok, false)
  })

  it('handles cross-service transfers, room/stay isolation, active-target identity guards, and KOT.sessionId consistency', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const tableCatalog = listServiceTables()
    const roomCatalog = listServiceRooms()
    const auth = createDemoPreviewPermissionAdapter()
    const billing = createDemoPreviewBillingAdapter()

    let store = createEmptyOrderSessionStore()
    // Standalone Takeaway TK-101 for Vikram
    const ta = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { customerName: 'Vikram', phone: '9876543210' },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    store = ta.store
    assert.equal(ta.order.serviceDetails.takeawayToken, 'TK-101')

    // Same takeaway detail edit preserves TK-101
    const taDetailEdit = amendConfirmedOrderService(store, {
      orderId: ta.order.orderId,
      amendmentMode: 'transfer-order',
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { customerName: 'Vikram Singh', phone: '9876543210' },
      reason: 'Updated full name for pickup',
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    })
    assert.equal(taDetailEdit.ok, true, taDetailEdit.error)
    store = taDetailEdit.store
    assert.equal(store.ordersById[ta.order.orderId].serviceDetails.takeawayToken, 'TK-101')

    // Active Dine-In session at T-01 for Ananya
    const dineIn = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2, guestName: 'Ananya' },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    store = dineIn.store

    // Reject transferring Vikram's Takeaway into Ananya's active Table T-01
    const diffPartyFail = amendConfirmedOrderService(store, {
      orderId: ta.order.orderId,
      amendmentMode: 'transfer-order',
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2, guestName: 'Vikram Singh' },
      confirmSameCustomer: true,
      reason: 'Attempted merge into T-01',
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    })
    assert.equal(diffPartyFail.ok, false)
    assert.match(diffPartyFail.error, /does not match|different party/i)

    // Transfer Vikram's Takeaway to Room 101 (MOCK-STAY-101) -> retires TK-101, updates KOT.sessionId
    const toRoom = amendConfirmedOrderService(store, {
      orderId: ta.order.orderId,
      amendmentMode: 'transfer-order',
      serviceType: SERVICE_TYPES.ROOM_SERVICE,
      detailsInput: { roomId: 'mock-room-101', stayRef: 'MOCK-STAY-101', guestName: 'Vikram Singh' },
      reason: 'Guest checked into Room 101 and asked for delivery to room',
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    })
    assert.equal(toRoom.ok, true, toRoom.error)
    store = toRoom.store
    assert.ok(store.retiredTokens['TK-101'])
    assert.equal(store.sessionsById[ta.order.sessionId].status, SESSION_STATUSES.CLOSED)
    const roomSessionId = toRoom.order.sessionId
    assert.equal(store.kotsById[ta.kot.kotId].sessionId, roomSessionId)

    // Reject associating another order into Room 101 with a different stayRef
    const otherDineIn = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-03', guestCount: 1, guestName: 'Stranger' },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    store = otherDineIn.store
    const wrongStayFail = amendConfirmedOrderService(store, {
      orderId: otherDineIn.order.orderId,
      amendmentMode: 'transfer-order',
      serviceType: SERVICE_TYPES.ROOM_SERVICE,
      detailsInput: { roomId: 'mock-room-101', stayRef: 'OTHER-STAY-999', guestName: 'Stranger' },
      confirmSameCustomer: true,
      reason: 'Wrong stay',
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    })
    assert.equal(wrongStayFail.ok, false)
    assert.match(wrongStayFail.error, /unrelated guest|active under stay/i)

    // Transfer Room 101 order -> independent Takeaway -> new session & fresh TK-102, KOT.sessionId updated
    const roomToTa = amendConfirmedOrderService(store, {
      orderId: ta.order.orderId,
      amendmentMode: 'transfer-order',
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { customerName: 'Vikram Singh' },
      reason: 'Guest departing early, pack for counter pickup',
      tableCatalog,
      roomCatalog,
      permissionAdapter: auth,
    })
    assert.equal(roomToTa.ok, true, roomToTa.error)
    store = roomToTa.store
    const newTaSessionId = roomToTa.order.sessionId
    const newTaToken = roomToTa.order.serviceDetails.takeawayToken
    assert.equal(newTaToken, 'TK-102')
    assert.notEqual(newTaSessionId, roomSessionId)
    assert.equal(store.kotsById[ta.kot.kotId].sessionId, newTaSessionId)

    // Verify KOT fulfillment + bill settlement now retire TK-102 via updated KOT.sessionId!
    store = advanceKotStatus(store, ta.kot.kotId, KOT_STATUSES.PREPARING, { permissionAdapter: auth }).store
    store = advanceKotStatus(store, ta.kot.kotId, KOT_STATUSES.READY, { permissionAdapter: auth }).store
    store = advanceKotStatus(store, ta.kot.kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: auth }).store
    const taBill = requestOrderBilling(store, {
      sessionId: newTaSessionId,
      billingAdapter: billing,
      permissionAdapter: auth,
    })
    store = settleOrderBill(taBill.store, {
      billId: taBill.bill.billId,
      billingAdapter: billing,
      permissionAdapter: auth,
    }).store
    assert.ok(store.retiredTokens['TK-102'])
    assert.equal(store.sessionsById[newTaSessionId].status, SESSION_STATUSES.CLOSED)
  })

  it('enforces orders.service.amend fail-closed permission, rejects forbidden states, and preserves persistence/idempotency/no-consume-on-failure', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const tableCatalog = listServiceTables()
    const roomCatalog = listServiceRooms()
    const auth = createDemoPreviewPermissionAdapter()

    // Permission checks: missing/false orders.service.amend fails closed even if modifyOrders/manageOrders is true
    const withoutAmend = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {
        [ORDERS_PERMISSIONS.VIEW_ORDERS]: true,
        [ORDERS_PERMISSIONS.MODIFY_ORDERS]: true,
        [ORDERS_PERMISSIONS.MANAGE_ORDERS]: true,
        [ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE]: false,
      },
    })
    assert.equal(hasOrderPermission(withoutAmend, ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE), false)

    const withAmend = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      actorRef: 'host-user-77',
      grants: {
        [ORDERS_PERMISSIONS.VIEW_ORDERS]: true,
        [ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE]: true,
      },
    })
    assert.equal(hasOrderPermission(withAmend, ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE), true)

    let store = createEmptyOrderSessionStore()
    const conf = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2, guestName: 'Neha' },
      permissionAdapter: auth,
      tableCatalog,
      roomCatalog,
    })
    store = conf.store

    // Unauthorized denied
    const unauthRes = amendConfirmedOrderService(store, {
      orderId: conf.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: 'Unauthorized attempt',
      tableCatalog,
      roomCatalog,
      permissionAdapter: withoutAmend,
    })
    assert.equal(unauthRes.ok, false)
    assert.match(unauthRes.error, /Permission denied/i)

    // Missing reason rejected
    const noReasonRes = amendConfirmedOrderService(store, {
      orderId: conf.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: '   ',
      tableCatalog,
      roomCatalog,
      permissionAdapter: withAmend,
    })
    assert.equal(noReasonRes.ok, false)

    // Failed LocalStorage save must NOT consume nextTokenSeq or mutate state
    const seqBeforeFailure = store.nextTokenSeq
    globalThis.window = {
      localStorage: {
        getItem: (k) => storage.getItem(k),
        setItem: () => {
          throw new Error('QuotaExceededError')
        },
        removeItem: (k) => storage.removeItem(k),
      },
    }
    const failedSaveRes = amendConfirmedOrderService(store, {
      orderId: conf.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: 'Will fail on save',
      tableCatalog,
      roomCatalog,
      permissionAdapter: withAmend,
    })
    assert.equal(failedSaveRes.ok, false)
    assert.equal(failedSaveRes.store.nextTokenSeq, seqBeforeFailure)
    assert.equal(
      failedSaveRes.store.ordersById[conf.order.orderId].fulfillment.method,
      FULFILLMENT_METHODS.TABLE_SERVICE,
    )

    // Restore working storage and perform valid amendment with idempotency key & host actorRef
    globalThis.window = { localStorage: storage }
    const okRes = amendConfirmedOrderService(store, {
      orderId: conf.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: 'Pack for table',
      expectedRevision: 0,
      requestId: 'idemp-1',
      tableCatalog,
      roomCatalog,
      permissionAdapter: withAmend,
    })
    assert.equal(okRes.ok, true, okRes.error)
    store = okRes.store
    assert.equal(okRes.order.serviceAmendmentHistory[0].actorRef, 'host-user-77')

    // Idempotent repeat returns replay without duplicate audit or new token
    const replayRes = amendConfirmedOrderService(store, {
      orderId: conf.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: 'Pack for table',
      expectedRevision: 0,
      requestId: 'idemp-1',
      tableCatalog,
      roomCatalog,
      permissionAdapter: withAmend,
    })
    assert.equal(replayRes.ok, true)
    assert.equal(replayRes.idempotentReplay, true)
    assert.equal(replayRes.store.ordersById[conf.order.orderId].serviceAmendmentHistory.length, 1)

    // Stale revision rejected
    const staleRes = amendConfirmedOrderService(store, {
      orderId: conf.order.orderId,
      amendmentMode: 'return-to-dine-in',
      reason: 'Stale attempt',
      expectedRevision: 0,
      requestId: 'idemp-2',
      tableCatalog,
      roomCatalog,
      permissionAdapter: withAmend,
    })
    assert.equal(staleRes.ok, false)
    assert.equal(staleRes.stale, true)

    // Reload persistence preserves fulfillment, revision, audit history, and KOT amendment notice
    const reloaded = loadOrderSessionStore()
    assert.equal(reloaded.ok, true)
    const reloadedOrder = reloaded.store.ordersById[conf.order.orderId]
    assert.equal(reloadedOrder.fulfillment.method, FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY)
    assert.equal(reloadedOrder.fulfillment.linkedTakeawayToken, 'TK-101')
    assert.equal(reloadedOrder.serviceRevision, 1)
    assert.equal(reloadedOrder.serviceAmendmentHistory.length, 1)
    assert.match(
      reloaded.store.kotsById[conf.kot.kotId].amendmentNotice,
      /same ticket — no re-preparation/i,
    )

    // Legacy v2 record without new fields loads cleanly with backward-compatible defaults
    const rawDump = JSON.parse(storage.getItem(ORDER_SESSION_STORAGE_KEYS.STORE))
    delete rawDump.ordersById[conf.order.orderId].fulfillment
    delete rawDump.ordersById[conf.order.orderId].serviceRevision
    delete rawDump.ordersById[conf.order.orderId].serviceAmendmentHistory
    storage.setItem(ORDER_SESSION_STORAGE_KEYS.STORE, JSON.stringify(rawDump))
    const legacyReload = loadOrderSessionStore()
    assert.equal(legacyReload.ok, true)
    assert.equal(
      legacyReload.store.ordersById[conf.order.orderId].fulfillment.method,
      FULFILLMENT_METHODS.TABLE_SERVICE,
    )
    assert.equal(legacyReload.store.ordersById[conf.order.orderId].serviceRevision, 0)
    assert.deepEqual(legacyReload.store.ordersById[conf.order.orderId].serviceAmendmentHistory, [])

    // Fulfilled KOT cannot be amended
    store = advanceKotStatus(store, conf.kot.kotId, KOT_STATUSES.PREPARING, { permissionAdapter: auth }).store
    store = advanceKotStatus(store, conf.kot.kotId, KOT_STATUSES.READY, { permissionAdapter: auth }).store
    store = advanceKotStatus(store, conf.kot.kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: auth }).store
    const fulfilledFail = amendConfirmedOrderService(store, {
      orderId: conf.order.orderId,
      amendmentMode: 'return-to-dine-in',
      reason: 'Too late',
      tableCatalog,
      roomCatalog,
      permissionAdapter: withAmend,
    })
    assert.equal(fulfilledFail.ok, false)
    assert.match(fulfilledFail.error, /fulfilled/i)

    // Order history preserves record & search by current or historical token
    const hist = listOrderHistory(store, { searchQuery: 'TK-101', permissionAdapter: auth })
    assert.equal(hist.length, 0) // open unbilled in active dine-in session
    assert.equal(
      listKitchenTickets(store, { includeCompleted: true, permissionAdapter: auth }).length,
      1,
    )
  })
})

describe('Task 011B UI inline amendment controls, permission gating, and routing display', () => {
  let viteServer
  let OrdersPage
  let ActiveOrdersView
  let KitchenOrdersView
  let OrderSessionDetailDialog
  let InlineServiceAmendmentEditor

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
    OrderSessionDetailDialog = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/OrderSessionDetailDialog.jsx')
    ).default
    InlineServiceAmendmentEditor = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/InlineServiceAmendmentEditor.jsx')
    ).default
  })

  after(async () => {
    if (viteServer) {
      await viteServer.close()
    }
  })

  it('renders linked takeaway routing, amendment notice, audit history, and gates inline edit buttons on orders.service.amend', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const tableCatalog = listServiceTables()
    const roomCatalog = listServiceRooms()
    const previewAuth = createDemoPreviewPermissionAdapter()

    let store = createEmptyOrderSessionStore()
    const conf = setupConfirmedOrder({
      store,
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2, guestName: 'Kiran' },
      permissionAdapter: previewAuth,
      tableCatalog,
      roomCatalog,
    })
    store = amendConfirmedOrderService(conf.store, {
      orderId: conf.order.orderId,
      amendmentMode: 'table-linked-takeaway',
      reason: 'Guest asked to pack at table',
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    }).store
    saveOrderSessionStore(store)

    // ActiveOrdersView shows 'Takeaway · TK-101 · deliver to T-01'
    const activeHtml = renderToStaticMarkup(
      React.createElement(ActiveOrdersView, {
        orderStore: store,
        menuItems: menuItemsSeed,
        permissionAdapter: previewAuth,
      }),
    )
    assert.match(activeHtml, /Takeaway \(TK-101 to T-01\)/)

    // KitchenOrdersView shows current routing, amendment notice, and Amend Routing button when authorized
    const kitchenAuthHtml = renderToStaticMarkup(
      React.createElement(KitchenOrdersView, {
        orderStore: store,
        tableCatalog,
        roomCatalog,
        permissionAdapter: previewAuth,
        canManageOrders: true,
        onAmendOrderService: () => ({ ok: true }),
      }),
    )
    assert.match(kitchenAuthHtml, /Takeaway \(TK-101 to T-01\)/)
    assert.match(kitchenAuthHtml, /Same ticket — no re-preparation/i)
    assert.match(kitchenAuthHtml, /Amend Routing/)

    // KitchenOrdersView hides Amend Routing button when orders.service.amend is false
    const kitchenNoAmend = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {
        [ORDERS_PERMISSIONS.VIEW_ORDERS]: true,
        [ORDERS_PERMISSIONS.VIEW_KITCHEN]: true,
        [ORDERS_PERMISSIONS.ADVANCE_KITCHEN]: true,
        [ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE]: false,
      },
    })
    const kitchenNoAmendHtml = renderToStaticMarkup(
      React.createElement(KitchenOrdersView, {
        orderStore: store,
        tableCatalog,
        roomCatalog,
        permissionAdapter: kitchenNoAmend,
        canManageOrders: true,
        onAmendOrderService: () => ({ ok: true }),
      }),
    )
    assert.equal(kitchenNoAmendHtml.includes('Amend Routing'), false)

    // OrderSessionDetailDialog shows original vs current routing, audit history, and gates Amend button
    const dialogAuthHtml = renderToStaticMarkup(
      React.createElement(OrderSessionDetailDialog, {
        dialogState: { mode: 'order', orderId: conf.order.orderId },
        orderStore: store,
        menuItems: menuItemsSeed,
        tableCatalog,
        roomCatalog,
        permissionAdapter: previewAuth,
        onAmendOrderService: () => ({ ok: true }),
      }),
    )
    assert.match(dialogAuthHtml, /Current Routing/)
    assert.match(dialogAuthHtml, /Original Routing \(At Confirmation\)/)
    assert.match(dialogAuthHtml, /Takeaway \(TK-101 to T-01\)/)
    assert.match(dialogAuthHtml, /Service &amp; Routing Audit History/)
    assert.match(dialogAuthHtml, /Guest asked to pack at table/)
    assert.match(dialogAuthHtml, /Amend Service \/ Routing/)

    const dialogNoAmendHtml = renderToStaticMarkup(
      React.createElement(OrderSessionDetailDialog, {
        dialogState: { mode: 'order', orderId: conf.order.orderId },
        orderStore: store,
        menuItems: menuItemsSeed,
        tableCatalog,
        roomCatalog,
        permissionAdapter: kitchenNoAmend,
        onAmendOrderService: () => ({ ok: true }),
      }),
    )
    assert.equal(dialogNoAmendHtml.includes('Amend Service / Routing'), false)

    // OrdersPage keeps OrderSessionDetailDialog as sibling of inert backdrop-scope
    const pageHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, {
        runtimeMode: ORDERS_RUNTIME_MODES.PREVIEW,
        permissionAdapter: previewAuth,
        initialActiveView: ORDERS_WORKSPACE_VIEWS.ACTIVE_ORDERS,
        initialInspectionDialogState: { mode: 'order', orderId: conf.order.orderId },
      }),
    )
    assert.match(pageHtml, /inert=""/)
    assert.match(pageHtml, /Amend Service \/ Routing/)

    // InlineServiceAmendmentEditor renders inline fields, required reason, and pre-save billing/session confirmation
    const inlineHtml = renderToStaticMarkup(
      React.createElement(InlineServiceAmendmentEditor, {
        order: store.ordersById[conf.order.orderId],
        orderStore: store,
        tableCatalog,
        roomCatalog,
      }),
    )
    assert.match(inlineHtml, /Edit Service/)
    assert.match(inlineHtml, /Reason for change/)
    assert.match(inlineHtml, /Billing:/)
    assert.match(inlineHtml, /Save changes/)
    assert.match(inlineHtml, /Cancel/)
  })
})
