import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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
  BILLING_FILTER_STATES,
  cancelOrder,
  closeServiceSession,
  confirmDraftOrderToKitchen,
  createDraftOrder,
  createEmptyOrderSessionStore,
  createNewOrderInSession,
  getOrderIndependentStatuses,
  getOrderInspectionDetail,
  getSessionInspectionDetail,
  KITCHEN_FILTER_STATUSES,
  KOT_STATUSES,
  listActiveSessionsAndOrders,
  listOrderHistory,
  ORDER_STATUSES,
  queryActiveSessionsAndOrders,
  resumeDraftOrder,
  updateDraftOrderInstructions,
  updateOrderCartItemNote,
} from '../../services/orderSessionService.js'
import { resolveDrawerReturnFocus } from './components/cartFocusTrap.js'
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

describe('Task 011A granular role-independent permission adapter', () => {
  it('supports arbitrary host-defined capability callbacks/grants and prevents legacy escalation', () => {
    // Role-independent host callback (no hardcoded role names anywhere)
    const hostCallbackAdapter = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      actorLabel: 'Host Floor Inspector',
      hasPermission: (cap) =>
        cap === ORDERS_PERMISSIONS.VIEW_ORDERS || cap === ORDERS_PERMISSIONS.CREATE_ORDERS,
    })
    assert.equal(hostCallbackAdapter.isFailClosed, false)
    assert.equal(hostCallbackAdapter.canViewOrders, true)
    assert.equal(hostCallbackAdapter.canCreateOrders, true)
    assert.equal(hostCallbackAdapter.canCancelOrders, false)
    assert.equal(hostCallbackAdapter.canSettleBilling, false)

    // View-only grant never grants mutation rights
    const viewOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.VIEW_ORDERS]: true },
    })
    assert.equal(viewOnly.canViewOrders, true)
    assert.equal(viewOnly.canCreateOrders, false)
    assert.equal(viewOnly.canModifyOrders, false)
    assert.equal(viewOnly.canCancelOrders, false)
    assert.equal(viewOnly.canCloseSessions, false)
    assert.equal(viewOnly.canRequestBilling, false)
    assert.equal(viewOnly.canSettleBilling, false)
    assert.equal(viewOnly.canManageOrders, false)
    assert.equal(viewOnly.canManageMenu, false)

    // Explicit granular deny or missing granular key never elevated by legacy MANAGE_ORDERS
    const mixedLegacyAndGranular = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {
        [ORDERS_PERMISSIONS.MANAGE_ORDERS]: true,
        [ORDERS_PERMISSIONS.CANCEL_ORDERS]: false,
        [ORDERS_PERMISSIONS.SETTLE_BILLING]: false,
      },
    })
    assert.equal(mixedLegacyAndGranular.canManageOrders, true)
    assert.equal(mixedLegacyAndGranular.canCancelOrders, false)
    assert.equal(mixedLegacyAndGranular.canSettleBilling, false)
    assert.equal(mixedLegacyAndGranular.canViewOrders, false) // missing in granular map -> fail closed
    assert.equal(mixedLegacyAndGranular.canCloseSessions, false)

    // Pure-legacy map safely allows orders.view read-only, while failing closed on granular mutations
    const pureLegacy = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.MANAGE_ORDERS]: true },
    })
    assert.equal(pureLegacy.canViewOrders, true)
    assert.equal(pureLegacy.canCancelOrders, false)
    assert.equal(pureLegacy.canCloseSessions, false)
    assert.equal(pureLegacy.canRequestBilling, false)
    assert.equal(pureLegacy.canSettleBilling, false)

    // Fail-closed default integrated adapter
    const failClosed = createOrdersPermissionAdapter({ mode: ORDERS_RUNTIME_MODES.INTEGRATED })
    assert.equal(failClosed.isFailClosed, true)
    assert.equal(hasOrderPermission(failClosed, ORDERS_PERMISSIONS.VIEW_ORDERS), false)
  })
})

describe('Task 011A snapshot immutability, draft separation, session totals, search/filters, and boundaries', () => {
  const tableCatalog = listServiceTables()
  const roomCatalog = listServiceRooms()
  const previewAuth = createDemoPreviewPermissionAdapter()
  const mockBilling = createDemoPreviewBillingAdapter()

  it('preserves immutable submitted snapshot after catalog changes and separates draft vs confirmed data', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    const paneer = { ...menuItemsSeed.find((i) => i.id === 'menu-str-01'), price: 240 }
    const garlicBread = { ...menuItemsSeed.find((i) => i.id === 'shared-brd-01'), price: 150 }
    const initialCatalog = menuItemsSeed.map((m) =>
      m.id === paneer.id ? paneer : m.id === garlicBread.id ? garlicBread : m,
    )

    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 3, guestName: 'Vikram' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 2, {
      permissionAdapter: previewAuth,
    }).store
    store = updateOrderCartItemNote(store, d1.order.orderId, paneer.id, 'Extra charred', {
      permissionAdapter: previewAuth,
    }).store
    store = updateDraftOrderInstructions(store, d1.order.orderId, 'Serve hot', {
      permissionAdapter: previewAuth,
    }).store

    const c1 = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: initialCatalog,
      permissionAdapter: previewAuth,
    })
    store = c1.store
    store = advanceKotStatus(store, c1.kot.kotId, KOT_STATUSES.PREPARING, {
      permissionAdapter: previewAuth,
    }).store

    // Create a second round (draft) in the same session
    const d2 = createNewOrderInSession(store, d1.order.sessionId, {
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(d2.store, d2.order.orderId, garlicBread, 1, {
      permissionAdapter: previewAuth,
    }).store

    // Mutate catalog: rename + reprice paneer & garlicBread, mark paneer unavailable
    const changedCatalog = initialCatalog.map((item) => {
      if (item.id === paneer.id) {
        return { ...item, name: 'Renamed Luxury Paneer', price: 999, available: false }
      }
      if (item.id === garlicBread.id) {
        return { ...item, name: 'Updated Garlic Bread', price: 210 }
      }
      return item
    })

    const beforeDump = JSON.stringify(storage._dump())
    const kotCountBefore = Object.keys(store.kotsById).length
    const billCountBefore = Object.keys(store.billsById).length

    // Confirmed order detail uses frozen submitted snapshot, NOT changed catalog
    const confirmedDetail = getOrderInspectionDetail(store, d1.order.orderId, {
      menuItems: changedCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(confirmedDetail.ok, true)
    assert.equal(confirmedDetail.detail.isDraft, false)
    assert.equal(confirmedDetail.detail.isReadOnly, true)
    assert.equal(confirmedDetail.detail.lineSource, 'submitted-snapshot')
    assert.equal(confirmedDetail.detail.items[0].name, paneer.name)
    assert.equal(confirmedDetail.detail.items[0].unitPrice, 240)
    assert.equal(confirmedDetail.detail.items[0].lineTotal, 480)
    assert.equal(confirmedDetail.detail.subtotalINR, 480)
    assert.equal(confirmedDetail.detail.items[0].kitchenNote, 'Extra charred')
    assert.equal(confirmedDetail.detail.generalInstructions, 'Serve hot')
    assert.equal(confirmedDetail.detail.kot.kotNumber, 'KOT-0001')
    assert.equal(confirmedDetail.detail.kotHistory.length, 2) // pending -> preparing

    // Draft order detail uses live catalog estimate and clearly separates draft state
    const draftDetail = getOrderInspectionDetail(store, d2.order.orderId, {
      menuItems: changedCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(draftDetail.ok, true)
    assert.equal(draftDetail.detail.isDraft, true)
    assert.equal(draftDetail.detail.isReadOnly, false)
    assert.equal(draftDetail.detail.lineSource, 'draft-cart')
    assert.equal(draftDetail.detail.items[0].name, 'Updated Garlic Bread')
    assert.equal(draftDetail.detail.items[0].unitPrice, 210)
    assert.equal(draftDetail.detail.items[0].priceChanged, true)
    assert.equal(draftDetail.detail.kot, null)

    // Viewing generated ZERO new KOTs, ZERO new bills, ZERO storage writes
    assert.equal(Object.keys(store.kotsById).length, kotCountBefore)
    assert.equal(Object.keys(store.billsById).length, billCountBefore)
    assert.equal(JSON.stringify(storage._dump()), beforeDump)
  })

  it('computes non-double-counted session subtotals across settled, unsettled, unbilled, draft, and cancelled orders', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    const paneer = { ...menuItemsSeed.find((i) => i.id === 'menu-str-01'), price: 300 }
    const pepsi = { ...menuItemsSeed.find((i) => i.id === 'shared-drk-02'), price: 90 }
    const bread = { ...menuItemsSeed.find((i) => i.id === 'shared-brd-01'), price: 150 }
    const catalog = menuItemsSeed.map((m) =>
      m.id === paneer.id ? paneer : m.id === pepsi.id ? pepsi : m.id === bread.id ? bread : m,
    )

    let store = createEmptyOrderSessionStore()
    // Ord 1: Billed & Settled (300)
    const o1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-02', guestCount: 4 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(o1.store, o1.order.orderId, paneer, 1, { permissionAdapter: previewAuth }).store
    const c1 = confirmDraftOrderToKitchen(store, o1.order.orderId, { catalogItems: catalog, permissionAdapter: previewAuth })
    store = advanceKotStatus(c1.store, c1.kot.kotId, KOT_STATUSES.PREPARING, { permissionAdapter: previewAuth }).store
    store = advanceKotStatus(store, c1.kot.kotId, KOT_STATUSES.READY, { permissionAdapter: previewAuth }).store
    store = advanceKotStatus(store, c1.kot.kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: previewAuth }).store
    const b1 = requestOrderBilling(store, {
      sessionId: o1.order.sessionId,
      orderIds: [o1.order.orderId],
      idempotencyKey: 'b1',
      billingAdapter: mockBilling,
      permissionAdapter: previewAuth,
    })
    store = settleOrderBill(b1.store, {
      billId: b1.bill.billId,
      idempotencyKey: 's1',
      billingAdapter: mockBilling,
      permissionAdapter: previewAuth,
    }).store

    // Ord 2: Billed & Unsettled (180)
    const o2 = createNewOrderInSession(store, o1.order.sessionId, { permissionAdapter: previewAuth })
    store = addItemToOrderCart(o2.store, o2.order.orderId, pepsi, 2, { permissionAdapter: previewAuth }).store
    const c2 = confirmDraftOrderToKitchen(store, o2.order.orderId, { catalogItems: catalog, permissionAdapter: previewAuth })
    const b2 = requestOrderBilling(c2.store, {
      sessionId: o1.order.sessionId,
      orderIds: [o2.order.orderId],
      idempotencyKey: 'b2',
      billingAdapter: mockBilling,
      permissionAdapter: previewAuth,
    })
    store = b2.store

    // Ord 3: Open, KOT fulfilled, STILL UNBILLED (150) -> must NOT be misclassified as settled/completed
    const o3 = createNewOrderInSession(store, o1.order.sessionId, { permissionAdapter: previewAuth })
    store = addItemToOrderCart(o3.store, o3.order.orderId, bread, 1, { permissionAdapter: previewAuth }).store
    const c3 = confirmDraftOrderToKitchen(store, o3.order.orderId, { catalogItems: catalog, permissionAdapter: previewAuth })
    store = advanceKotStatus(c3.store, c3.kot.kotId, KOT_STATUSES.PREPARING, { permissionAdapter: previewAuth }).store
    store = advanceKotStatus(store, c3.kot.kotId, KOT_STATUSES.READY, { permissionAdapter: previewAuth }).store
    store = advanceKotStatus(store, c3.kot.kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: previewAuth }).store

    // Ord 4: Cancelled after confirmation (300) -> must be excluded from ALL totals
    const o4 = createNewOrderInSession(store, o1.order.sessionId, { permissionAdapter: previewAuth })
    store = addItemToOrderCart(o4.store, o4.order.orderId, paneer, 1, { permissionAdapter: previewAuth }).store
    store = confirmDraftOrderToKitchen(store, o4.order.orderId, { catalogItems: catalog, permissionAdapter: previewAuth }).store
    store = cancelOrder(store, o4.order.orderId, {
      reason: 'Guest cancelled round',
      permissionAdapter: previewAuth,
    }).store

    // Ord 5: Active Draft (90)
    const o5 = createNewOrderInSession(store, o1.order.sessionId, { permissionAdapter: previewAuth })
    store = addItemToOrderCart(o5.store, o5.order.orderId, pepsi, 1, { permissionAdapter: previewAuth }).store

    const sessDetail = getSessionInspectionDetail(store, o1.order.sessionId, {
      menuItems: catalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(sessDetail.ok, true)
    assert.equal(sessDetail.detail.unbilledSubtotalPaise, 15000)
    assert.equal(sessDetail.detail.billedUnsettledPaise, 18000)
    assert.equal(sessDetail.detail.settledPaise, 30000)
    assert.equal(sessDetail.detail.draftEstimatePaise, 9000)

    // Verify independent statuses for Ord 3 (open + fulfilled KOT + unbilled)
    const o3Statuses = getOrderIndependentStatuses(
      store.ordersById[o3.order.orderId],
      store.kotsById[c3.kot.kotId],
      null,
    )
    assert.equal(o3Statuses.lifecycle.id, ORDER_STATUSES.OPEN)
    assert.equal(o3Statuses.kitchen.id, KOT_STATUSES.FULFILLED)
    assert.equal(o3Statuses.billing.id, BILLING_FILTER_STATES.UNBILLED)
    assert.equal(o3Statuses.isActiveRecord, true)
    assert.equal(o3Statuses.isPriorRecord, false)

    // ActiveOrdersView query filtering preserves full session context while identifying matches
    const qUnbilled = queryActiveSessionsAndOrders(store, {
      billingState: BILLING_FILTER_STATES.UNBILLED,
      menuItems: catalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(qUnbilled.ok, true)
    assert.equal(qUnbilled.sessions.length, 1)
    assert.deepEqual(qUnbilled.sessions[0].matchedOrderIds, [o3.order.orderId])
    assert.equal(qUnbilled.sessions[0].orders.length, 5) // session context preserved

    const qByBill = queryActiveSessionsAndOrders(store, {
      searchQuery: b2.bill.billNumber,
      menuItems: catalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(qByBill.sessions.length, 1)
    assert.deepEqual(qByBill.sessions[0].matchedOrderIds, [o2.order.orderId])

    const qReadyKitchen = queryActiveSessionsAndOrders(store, {
      kitchenStatus: KITCHEN_FILTER_STATUSES.READY,
      menuItems: catalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(qReadyKitchen.sessions.length, 0)
  })

  it('handles retired tokens, history boundaries, takeaway round block, and missing records cleanly', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')

    let store = createEmptyOrderSessionStore()
    const tk1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap', customerName: 'Neha' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(tk1.store, tk1.order.orderId, paneer, 1, { permissionAdapter: previewAuth }).store
    const c1 = confirmDraftOrderToKitchen(store, tk1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    })
    store = c1.store

    // Cannot add round to submitted takeaway order
    assert.equal(
      createNewOrderInSession(store, tk1.order.sessionId, { permissionAdapter: previewAuth }).ok,
      false,
    )

    // Settle + fulfill takeaway -> retires TK-101 & moves to history
    const bill = requestOrderBilling(store, {
      sessionId: tk1.order.sessionId,
      orderIds: [tk1.order.orderId],
      billingAdapter: mockBilling,
      permissionAdapter: previewAuth,
    })
    store = settleOrderBill(bill.store, {
      billId: bill.bill.billId,
      billingAdapter: mockBilling,
      permissionAdapter: previewAuth,
    }).store
    store = advanceKotStatus(store, c1.kot.kotId, KOT_STATUSES.PREPARING, { permissionAdapter: previewAuth }).store
    store = advanceKotStatus(store, c1.kot.kotId, KOT_STATUSES.READY, { permissionAdapter: previewAuth }).store
    store = advanceKotStatus(store, c1.kot.kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: previewAuth }).store

    // Retired token is NOT in active sessions, triggers retiredTokenMatch, and IS in history
    const retiredSearch = queryActiveSessionsAndOrders(store, {
      searchQuery: 'TK-101',
      permissionAdapter: previewAuth,
    })
    assert.equal(retiredSearch.sessions.length, 0)
    assert.equal(retiredSearch.retiredTokenMatch?.token, 'TK-101')
    assert.equal(
      listOrderHistory(store, { searchQuery: 'TK-101', permissionAdapter: previewAuth }).length,
      1,
    )
    assert.equal(listActiveSessionsAndOrders(store, { permissionAdapter: previewAuth }).length, 0)

    // Cannot add a round to retired token session
    assert.equal(
      createNewOrderInSession(store, tk1.order.sessionId, { permissionAdapter: previewAuth }).ok,
      false,
    )

    // Missing records return clean errors without throwing
    assert.equal(
      getOrderInspectionDetail(store, 'ord_missing', { permissionAdapter: previewAuth }).ok,
      false,
    )
    assert.equal(
      getSessionInspectionDetail(store, 'sess_missing', { permissionAdapter: previewAuth }).ok,
      false,
    )
    assert.equal(
      getOrderInspectionDetail(null, '', { permissionAdapter: previewAuth }).ok,
      false,
    )

    // Cancelled-before-submit draft handles missing submittedSnapshot cleanly
    const tk2 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    const cancelledDraft = cancelOrder(tk2.store, tk2.order.orderId, { permissionAdapter: previewAuth })
    const cancelledDetail = getOrderInspectionDetail(cancelledDraft.store, tk2.order.orderId, {
      permissionAdapter: previewAuth,
    })
    assert.equal(cancelledDetail.ok, true)
    assert.equal(cancelledDetail.detail.lineSource, 'none')
    assert.equal(cancelledDetail.detail.items.length, 0)
  })

  it('blocks unauthorized reads/mutations at service layer and preserves resume/add round behavior when permitted', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')

    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.ROOM_SERVICE,
      detailsInput: { roomId: 'mock-room-201', stayRef: 'MOCK-STAY-201' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 1, { permissionAdapter: previewAuth }).store
    const c1 = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    })
    store = c1.store

    const viewOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.VIEW_ORDERS]: true },
    })
    const failClosed = createOrdersPermissionAdapter({ mode: ORDERS_RUNTIME_MODES.INTEGRATED })

    // Fail-closed denies read queries and inspection details
    assert.equal(
      queryActiveSessionsAndOrders(store, { permissionAdapter: failClosed }).ok,
      false,
    )
    assert.equal(
      getOrderInspectionDetail(store, d1.order.orderId, { permissionAdapter: failClosed }).ok,
      false,
    )
    assert.equal(
      getSessionInspectionDetail(store, d1.order.sessionId, { permissionAdapter: failClosed }).ok,
      false,
    )

    // View-only permits inspection but denies ALL mutations
    assert.equal(
      queryActiveSessionsAndOrders(store, { permissionAdapter: viewOnly }).ok,
      true,
    )
    assert.equal(
      getOrderInspectionDetail(store, d1.order.orderId, { permissionAdapter: viewOnly }).ok,
      true,
    )
    assert.equal(
      createNewOrderInSession(store, d1.order.sessionId, { permissionAdapter: viewOnly }).ok,
      false,
    )
    assert.equal(
      cancelOrder(store, d1.order.orderId, { permissionAdapter: viewOnly }).ok,
      false,
    )
    assert.equal(
      requestOrderBilling(store, {
        sessionId: d1.order.sessionId,
        orderIds: [d1.order.orderId],
        billingAdapter: mockBilling,
        permissionAdapter: viewOnly,
      }).ok,
      false,
    )
    assert.equal(
      closeServiceSession(store, d1.order.sessionId, { permissionAdapter: viewOnly }).ok,
      false,
    )

    // Permitted create + modify permissions add round and resume draft without regression
    const floorCreateModify = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {
        [ORDERS_PERMISSIONS.VIEW_ORDERS]: true,
        [ORDERS_PERMISSIONS.CREATE_ORDERS]: true,
        [ORDERS_PERMISSIONS.MODIFY_ORDERS]: true,
      },
    })
    const round2 = createNewOrderInSession(store, d1.order.sessionId, {
      permissionAdapter: floorCreateModify,
    })
    assert.equal(round2.ok, true)
    assert.equal(round2.order.sessionId, d1.order.sessionId)
    // Duplicate draft blocked in same session
    assert.equal(
      createNewOrderInSession(round2.store, d1.order.sessionId, {
        permissionAdapter: floorCreateModify,
      }).ok,
      false,
    )
    const resumed = resumeDraftOrder(round2.store, round2.order.orderId, {
      permissionAdapter: floorCreateModify,
    })
    assert.equal(resumed.ok, true)
    assert.equal(resumed.store.activeOrderId, round2.order.orderId)
  })
})

describe('Task 011A UI rendering, permission visibility, detail dialog accessibility, and CSS invariants', () => {
  let viteServer
  let OrdersPage
  let ActiveOrdersView
  let OrderSessionDetailDialog

  before(async () => {
    viteServer = await createServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true },
    })
    OrdersPage = (await viteServer.ssrLoadModule('/src/modules/orders/OrdersPage.jsx')).default
    ActiveOrdersView = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/ActiveOrdersView.jsx')
    ).default
    OrderSessionDetailDialog = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/OrderSessionDetailDialog.jsx')
    ).default
  })

  after(async () => {
    if (viteServer) {
      await viteServer.close()
    }
  })

  it('gates compact cancellation and service amendment independently in integrated mode', () => {
    globalThis.window = { localStorage: createMockLocalStorage() }
    const permissionAdapter = createDemoPreviewPermissionAdapter()
    const created = createDraftOrder(createEmptyOrderSessionStore(), {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-02', guestCount: 2 },
      tableCatalog: listServiceTables(),
      roomCatalog: listServiceRooms(),
      permissionAdapter,
    })
    assert.equal(created.ok, true, created.error)
    const orderId = created.order.orderId
    const withItem = addItemToOrderCart(created.store, orderId, menuItemsSeed[0], 1, { permissionAdapter })
    assert.equal(withItem.ok, true, withItem.error)
    const confirmed = confirmDraftOrderToKitchen(withItem.store, orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter,
    })
    assert.equal(confirmed.ok, true, confirmed.error)
    const permissions = ORDERS_PERMISSIONS
    for (const canCancel of [false, true]) {
      for (const canAmend of [false, true]) {
        const adapter = createOrdersPermissionAdapter({
          mode: ORDERS_RUNTIME_MODES.INTEGRATED,
          grants: {
            [permissions.VIEW_ORDERS]: true,
            [permissions.CANCEL_ORDERS]: canCancel,
            [permissions.AMEND_ORDER_SERVICE]: canAmend,
          },
        })
        const cancel = (options) => cancelOrder(confirmed.store, orderId, {
          ...options, permissionAdapter: adapter,
        })
        const html = renderToStaticMarkup(React.createElement(OrderSessionDetailDialog, {
          compact: true,
          dialogState: { mode: 'order', orderId },
          orderStore: confirmed.store,
          menuItems: menuItemsSeed,
          permissionAdapter: adapter,
          onCancelOrder: cancel,
          onAmendOrderService: () => {},
        }))
        assert.equal(html.includes('>Cancel Order</summary>'), canCancel)
        assert.equal(html.includes('>Edit Service</button>'), canAmend)
        assert.equal(cancel({ reason: 'Guest changed plans' }).ok, canCancel)
      }
    }
  })

  it('enforces view-only vs full-demo visibility in ActiveOrdersView and OrdersPage without exposing unauthorized details', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const tableCatalog = listServiceTables()
    const roomCatalog = listServiceRooms()
    const previewAuth = createDemoPreviewPermissionAdapter()
    const paneer = { ...menuItemsSeed.find((i) => i.id === 'menu-str-01'), price: 245 }
    const catalog = menuItemsSeed.map((m) => (m.id === paneer.id ? paneer : m))

    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2, guestName: 'Ananya' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 2, {
      permissionAdapter: previewAuth,
    }).store
    store = updateOrderCartItemNote(store, d1.order.orderId, paneer.id, 'No onion', {
      permissionAdapter: previewAuth,
    }).store
    const c1 = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: catalog,
      permissionAdapter: previewAuth,
    })
    store = c1.store

    // Fail-closed ActiveOrdersView never renders session/order details even if store is passed
    const failClosed = createOrdersPermissionAdapter({ mode: ORDERS_RUNTIME_MODES.INTEGRATED })
    const blockedHtml = renderToStaticMarkup(
      React.createElement(ActiveOrdersView, {
        orderStore: store,
        menuItems: catalog,
        permissionAdapter: failClosed,
        canManageOrders: true, // even if stale boolean is true, permissionAdapter wins!
      }),
    )
    assert.match(blockedHtml, /Permission denied/)
    assert.equal(blockedHtml.includes('#001'), false)
    assert.equal(blockedHtml.includes('Ananya'), false)

    // View-only ActiveOrdersView renders details/filters/search/inspect buttons but NO mutation buttons
    const viewOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.VIEW_ORDERS]: true },
    })
    const viewOnlyHtml = renderToStaticMarkup(
      React.createElement(ActiveOrdersView, {
        orderStore: store,
        menuItems: catalog,
        permissionAdapter: viewOnly,
        billingAdapter: createDemoPreviewBillingAdapter(),
      }),
    )
    assert.match(viewOnlyHtml, /#001/)
    assert.match(viewOnlyHtml, /Session Details/)
    assert.match(viewOnlyHtml, /Inspect details for #001/)
    assert.match(viewOnlyHtml, /Order Lifecycle/)
    assert.match(viewOnlyHtml, /Kitchen Status/)
    assert.match(viewOnlyHtml, /Billing \/ Settlement/)
    assert.equal(viewOnlyHtml.includes('+ New Order'), false)
    assert.equal(viewOnlyHtml.includes('+ Add Round / Order'), false)
    assert.equal(viewOnlyHtml.includes('Close Session'), false)
    assert.equal(viewOnlyHtml.includes('Simulate Billing'), false)
    assert.equal(/>Cancel Order<\/button>/.test(viewOnlyHtml), false)
    assert.equal(/>Discard Order<\/button>/.test(viewOnlyHtml), false)

    // Full preview adapter exposes mutation actions alongside inspection controls
    const previewActiveHtml = renderToStaticMarkup(
      React.createElement(ActiveOrdersView, {
        orderStore: store,
        menuItems: catalog,
        permissionAdapter: previewAuth,
        billingAdapter: createDemoPreviewBillingAdapter(),
      }),
    )
    assert.match(previewActiveHtml, /\+ New Order/)
    assert.match(previewActiveHtml, /\+ Add Round \/ Order/)
    assert.match(previewActiveHtml, /Close Session/)
    assert.match(previewActiveHtml, /Simulate Billing/)
    assert.match(previewActiveHtml, />Cancel Order<\/button>/)
    assert.match(previewActiveHtml, /Session Details/)
    assert.match(previewActiveHtml, /Inspect details for #001/)

    // Session Detail Dialog renders non-double-counted financial boxes & order breakdown
    const sessionDialogHtml = renderToStaticMarkup(
      React.createElement(OrderSessionDetailDialog, {
        dialogState: { mode: 'session', sessionId: d1.order.sessionId },
        orderStore: store,
        menuItems: catalog,
        permissionAdapter: viewOnly,
        canViewOrders: true,
      }),
    )
    assert.match(sessionDialogHtml, /Session Item Subtotals/)
    assert.match(sessionDialogHtml, /Unbilled Submitted/)
    assert.match(sessionDialogHtml, /₹490/)
    assert.match(sessionDialogHtml, /Inspect Order/)

    // OrdersPage with view-only grant enables Active Orders tile and keeps New Order disabled
    const viewOnlyPageHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, { permissionAdapter: viewOnly }),
    )
    assert.match(viewOnlyPageHtml, /Read-Only Active Orders Access/)
    assert.match(viewOnlyPageHtml, /1 Session, 1 Order/)

    // OrderSessionDetailDialog renders accessible modal with frozen snapshot after catalog change
    const mutatedCatalog = catalog.map((m) =>
      m.id === paneer.id ? { ...m, name: 'Mutated Name', price: 999 } : m,
    )
    const orderDialogHtml = renderToStaticMarkup(
      React.createElement(OrderSessionDetailDialog, {
        dialogState: { mode: 'order', orderId: d1.order.orderId },
        orderStore: store,
        menuItems: mutatedCatalog,
        permissionAdapter: viewOnly,
        canViewOrders: true,
        canModifyOrders: false,
      }),
    )
    assert.match(orderDialogHtml, /role="dialog"/)
    assert.match(orderDialogHtml, /aria-modal="true"/)
    assert.match(orderDialogHtml, /#001/)
    assert.match(orderDialogHtml, /KOT-0001/)
    assert.match(orderDialogHtml, /No onion/)
    assert.match(orderDialogHtml, /₹245/)
    assert.match(orderDialogHtml, /₹490/)
    assert.equal(orderDialogHtml.includes('Mutated Name'), false)
    assert.equal(orderDialogHtml.includes('₹999'), false)
    assert.equal(orderDialogHtml.includes('Resume Order'), false)

    // Missing record in dialog shows clean error without throwing
    const missingDialogHtml = renderToStaticMarkup(
      React.createElement(OrderSessionDetailDialog, {
        dialogState: { mode: 'order', orderId: 'ord_nonexistent' },
        orderStore: store,
        permissionAdapter: viewOnly,
        canViewOrders: true,
      }),
    )
    assert.match(missingDialogHtml, /Order record could not be found/)

    // Zero CSS transitions preserved
    const css = readFileSync(new URL('./orders.css', import.meta.url), 'utf8')
    const nonNoneTransitions = css
      .split(/\r?\n/)
      .filter((line) => /^\s*transition:\s+(?!none;)/.test(line))
    assert.deepEqual(nonNoneTransitions, [])
  })

  it('renders OrderSessionDetailDialog outside inert/aria-hidden backdrop-scope in OrdersPage while keeping ActiveOrdersView background inert', () => {
    const VOID_TAGS = new Set([
      'area',
      'base',
      'br',
      'col',
      'embed',
      'hr',
      'img',
      'input',
      'link',
      'meta',
      'param',
      'source',
      'track',
      'wbr',
    ])

    function parseAttributes(attrText) {
      const attrs = Object.create(null)
      const attrRegex = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
      let match
      while ((match = attrRegex.exec(attrText)) !== null) {
        const name = match[1].toLowerCase()
        const value = match[2] ?? match[3] ?? match[4] ?? ''
        attrs[name] = value
      }
      return attrs
    }

    function collectHtmlNodes(html) {
      const nodes = []
      const stack = []
      const tagRegex = /<\/?([a-zA-Z0-9-]+)([^>]*)>/g
      let match
      while ((match = tagRegex.exec(html)) !== null) {
        const raw = match[0]
        const tag = match[1].toLowerCase()
        if (raw.startsWith('</')) {
          for (let idx = stack.length - 1; idx >= 0; idx -= 1) {
            if (stack[idx].tag === tag) {
              stack.length = idx
              break
            }
          }
          continue
        }
        const selfClosing = raw.endsWith('/>') || VOID_TAGS.has(tag)
        const attrs = parseAttributes(match[2] || '')
        const node = {
          tag,
          attrs,
          ancestors: stack.map((item) => ({ tag: item.tag, attrs: item.attrs })),
        }
        nodes.push(node)
        if (!selfClosing) {
          stack.push({ tag, attrs })
        }
      }
      return nodes
    }

    function hasClass(node, className) {
      const cls = node.attrs.class || ''
      return cls.split(/\s+/).includes(className)
    }

    function assertModalOutsideInertAncestors(html, expectedTitleFragment) {
      const nodes = collectHtmlNodes(html)
      const backdropScopes = nodes.filter((n) => hasClass(n, 'orders-page__backdrop-scope'))
      assert.equal(backdropScopes.length, 1)
      assert.equal('inert' in backdropScopes[0].attrs, true)
      assert.equal(backdropScopes[0].attrs['aria-hidden'], 'true')

      const opsViews = nodes.filter((n) => hasClass(n, 'orders-ops-view'))
      assert.equal(opsViews.length, 1)
      assert.equal(
        opsViews[0].ancestors.some((a) => (a.attrs.class || '').split(/\s+/).includes('orders-page__backdrop-scope')),
        true,
        'ActiveOrdersView background must remain inside inert backdrop-scope',
      )

      const overlays = nodes.filter((n) => hasClass(n, 'orders-modal-overlay'))
      assert.equal(overlays.length, 1)
      const dialogs = nodes.filter((n) => n.attrs.role === 'dialog')
      assert.equal(dialogs.length, 1)
      assert.equal(dialogs[0].attrs['aria-modal'], 'true')

      for (const modalNode of [overlays[0], dialogs[0]]) {
        assert.equal(
          modalNode.ancestors.some((a) => a.tag === 'main' && (a.attrs.class || '').split(/\s+/).includes('orders-page')),
          true,
          'Modal must remain inside main.orders-page for CSS tokens',
        )
        const blockingAncestors = modalNode.ancestors.filter(
          (a) =>
            'inert' in a.attrs ||
            a.attrs['aria-hidden'] === 'true' ||
            (a.attrs.class || '').split(/\s+/).includes('orders-page__backdrop-scope'),
        )
        assert.deepEqual(
          blockingAncestors,
          [],
          'Modal overlay and dialog must NOT have any inert, aria-hidden, or backdrop-scope ancestor',
        )
      }

      assert.equal(html.includes(expectedTitleFragment), true)
    }

    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const tableCatalog = listServiceTables()
    const roomCatalog = listServiceRooms()
    const previewAuth = createDemoPreviewPermissionAdapter()
    const viewOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.VIEW_ORDERS]: true },
    })
    const failClosed = createOrdersPermissionAdapter({ mode: ORDERS_RUNTIME_MODES.INTEGRATED })
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')

    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2, guestName: 'Meera' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 1, {
      permissionAdapter: previewAuth,
    }).store
    const confirmed = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    })
    store = confirmed.store
    const draftRound = createNewOrderInSession(store, d1.order.sessionId, {
      permissionAdapter: previewAuth,
    })
    assert.equal(draftRound.ok, true)

    // 1. Order inspection modal open in OrdersPage (authorized modify -> Resume Order shown)
    const draftOrderPageHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, {
        runtimeMode: ORDERS_RUNTIME_MODES.PREVIEW,
        permissionAdapter: previewAuth,
        initialActiveView: ORDERS_WORKSPACE_VIEWS.ACTIVE_ORDERS,
        initialInspectionDialogState: {
          mode: 'order',
          orderId: draftRound.order.orderId,
          sessionId: null,
        },
      }),
    )
    assertModalOutsideInertAncestors(draftOrderPageHtml, '#002')
    assert.match(draftOrderPageHtml, /View Session Summary/)
    assert.match(draftOrderPageHtml, /Resume Order/)

    // 2. View-only user inspects draft order -> dialog non-inert, Resume Order hidden
    const viewOnlyDraftPageHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, {
        permissionAdapter: viewOnly,
        initialActiveView: ORDERS_WORKSPACE_VIEWS.ACTIVE_ORDERS,
        initialInspectionDialogState: {
          mode: 'order',
          orderId: draftRound.order.orderId,
          sessionId: null,
        },
      }),
    )
    assertModalOutsideInertAncestors(viewOnlyDraftPageHtml, '#002')
    assert.match(viewOnlyDraftPageHtml, /View Session Summary/)
    assert.equal(viewOnlyDraftPageHtml.includes('Resume Order'), false)

    // 3. Session inspection modal open in OrdersPage
    const sessionPageHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, {
        permissionAdapter: viewOnly,
        initialActiveView: ORDERS_WORKSPACE_VIEWS.ACTIVE_ORDERS,
        initialInspectionDialogState: {
          mode: 'session',
          orderId: null,
          sessionId: d1.order.sessionId,
        },
      }),
    )
    assertModalOutsideInertAncestors(sessionPageHtml, 'Orders in This Session')
    assert.match(sessionPageHtml, /Inspect Order/)

    // 4. Closed inspection modal -> background NOT inert/aria-hidden, no dialog
    const closedPageHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, {
        permissionAdapter: viewOnly,
        initialActiveView: ORDERS_WORKSPACE_VIEWS.ACTIVE_ORDERS,
      }),
    )
    const closedNodes = collectHtmlNodes(closedPageHtml)
    const closedBackdrop = closedNodes.find((n) => hasClass(n, 'orders-page__backdrop-scope'))
    assert.ok(closedBackdrop)
    assert.equal('inert' in closedBackdrop.attrs, false)
    assert.equal(closedBackdrop.attrs['aria-hidden'], undefined)
    assert.equal(closedNodes.some((n) => n.attrs.role === 'dialog'), false)

    // 5. Fail-closed adapter ignores active-orders initialView and inspection state
    const failClosedHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, {
        permissionAdapter: failClosed,
        initialActiveView: ORDERS_WORKSPACE_VIEWS.ACTIVE_ORDERS,
        initialInspectionDialogState: {
          mode: 'order',
          orderId: confirmed.order.orderId,
        },
      }),
    )
    const failClosedNodes = collectHtmlNodes(failClosedHtml)
    assert.equal(failClosedNodes.some((n) => n.attrs.role === 'dialog'), false)
    assert.equal(failClosedHtml.includes(confirmed.order.orderNumber), false)
    assert.equal(failClosedHtml.includes('inert=""'), false)

    // 6. Focus restoration skips triggers inside [inert] and restores once inert is removed
    let isInert = true
    const triggerBtn = {
      isConnected: true,
      disabled: false,
      get inert() {
        return isInert
      },
      focus() {},
      getAttribute() {
        return null
      },
      hasAttribute(attr) {
        return attr === 'inert' && isInert
      },
      closest(selector) {
        return isInert && selector.includes('[inert]') ? {} : null
      },
    }
    assert.equal(resolveDrawerReturnFocus({ triggerElement: triggerBtn }), null)
    isInert = false
    assert.equal(resolveDrawerReturnFocus({ triggerElement: triggerBtn }), triggerBtn)
  })
})
