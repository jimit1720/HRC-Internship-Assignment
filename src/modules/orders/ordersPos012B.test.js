import assert from 'node:assert/strict'
import { after, afterEach, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import menuItemsSeed from '../../data/menuItems.seed.json' with { type: 'json' }
import { addItemToCart } from '../../services/cartService.js'
import {
  BILLING_INTENT_SCHEMA_VERSION,
  BILLING_INTENT_STATUSES,
  createBillingHandoffAdapter,
  createDemoPreviewBillingAdapter,
  executeBillingIntent,
  executeSettlementIntent,
  loadBillingIntentStore,
} from '../../services/orderBillingContract.js'
import {
  createOrdersHostAdapters,
  ORDERS_HOST_CONTRACT_VERSION,
} from '../../services/ordersHostContract.js'
import {
  acknowledgeOrderCartChanges,
  addItemToOrderCart,
  advanceKotStatus,
  cancelOrder,
  clearOrderCart,
  confirmDraftOrderToKitchen,
  createDraftOrder,
  createEmptyOrderSessionStore,
  createNewOrderInSession,
  decrementOrderCartItem,
  discardLegacyCart,
  getOrderInspectionDetail,
  getSessionInspectionDetail,
  incrementOrderCartItem,
  KOT_STATUSES,
  listActiveSessionsAndOrders,
  listKitchenTickets,
  listOrderHistory,
  loadOrderSessionStore,
  ORDER_SESSION_STORAGE_KEYS,
  queryActiveSessionsAndOrders,
  reconcileOrderCart,
  removeOrderCartItem,
  removeUnavailableOrderCartItems,
  resetOrderSessionStore,
  resumeDraftOrder,
  saveOrderSessionStore,
  updateDraftOrderInstructions,
  updateDraftOrderService,
  updateOrderCartItemNote,
  updateOrderCartItemQuantity,
} from '../../services/orderSessionService.js'
import {
  createDemoPreviewPermissionAdapter,
  createOrdersPermissionAdapter,
  guardOrderPermission,
  hasOrderPermission,
  ORDERS_PERMISSIONS,
  ORDERS_RUNTIME_MODES,
} from '../../services/ordersPermissionAdapter.js'
import {
  createMenuItem,
  deleteMenuItem,
  toggleMenuItemAvailability,
  updateMenuItem,
} from '../../services/ordersService.js'
import {
  createDemoPreviewRoomCatalogAdapter,
  createDemoPreviewTableCatalogAdapter,
  createHostRoomCatalogAdapter,
  createHostTableCatalogAdapter,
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

describe('Task 012B granular direct service guards, partial maps, legacy compatibility, and dynamic callbacks', () => {
  const tableCatalog = listServiceTables()
  const roomCatalog = listServiceRooms()
  const previewAuth = createDemoPreviewPermissionAdapter()
  const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')

  it('enforces distinct granular capabilities for create, modify, confirm, kitchen view/advance, cancel/discard, and menu view/manage', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    const createOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.CREATE_ORDERS]: true },
    })
    const modifyOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.MODIFY_ORDERS]: true },
    })
    const confirmOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.CONFIRM_ORDERS]: true },
    })
    const kitchenViewOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.VIEW_KITCHEN]: true },
    })
    const kitchenAdvanceOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.ADVANCE_KITCHEN]: true },
    })
    const cancelOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.CANCEL_ORDERS]: true },
    })
    const menuViewOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.VIEW_MENU]: true },
    })
    const menuManageOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.MANAGE_MENU]: true },
    })

    let store = createEmptyOrderSessionStore()

    // Direct create without adapter fails closed
    assert.equal(
      createDraftOrder(store, {
        serviceType: SERVICE_TYPES.DINE_IN,
        detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
        tableCatalog,
        roomCatalog,
      }).ok,
      false,
    )

    // createOnly creates draft, blocked from modify/confirm/cancel/kitchen
    const created = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: createOnly,
    })
    assert.equal(created.ok, true)
    store = created.store
    const orderId = created.order.orderId

    assert.equal(
      addItemToOrderCart(store, orderId, paneer, 1, { permissionAdapter: createOnly }).ok,
      false,
    )
    assert.equal(resumeDraftOrder(store, orderId, { permissionAdapter: createOnly }).ok, false)
    assert.equal(
      updateDraftOrderService(store, orderId, {
        serviceType: SERVICE_TYPES.DINE_IN,
        detailsInput: { tableId: 'mock-table-02', guestCount: 4 },
        tableCatalog,
        roomCatalog,
        permissionAdapter: createOnly,
      }).ok,
      false,
    )
    assert.equal(
      updateDraftOrderInstructions(store, orderId, 'Less oil', {
        permissionAdapter: createOnly,
      }).ok,
      false,
    )
    assert.equal(
      confirmDraftOrderToKitchen(store, orderId, {
        catalogItems: menuItemsSeed,
        permissionAdapter: createOnly,
      }).ok,
      false,
    )

    // modifyOnly performs resume, cart mutations, notes, instructions, and draft routing, but cannot create or confirm
    assert.equal(
      createDraftOrder(store, {
        serviceType: SERVICE_TYPES.TAKEAWAY,
        detailsInput: { pickupPreference: 'asap' },
        tableCatalog,
        roomCatalog,
        permissionAdapter: modifyOnly,
      }).ok,
      false,
    )
    assert.equal(
      createNewOrderInSession(store, created.order.sessionId, {
        permissionAdapter: modifyOnly,
      }).ok,
      false,
    )
    assert.equal(resumeDraftOrder(store, orderId, { permissionAdapter: modifyOnly }).ok, true)
    const added = addItemToOrderCart(store, orderId, paneer, 1, {
      permissionAdapter: modifyOnly,
    })
    assert.equal(added.ok, true)
    const incremented = incrementOrderCartItem(added.store, orderId, paneer.id, {
      catalogItems: menuItemsSeed,
      permissionAdapter: modifyOnly,
    })
    assert.equal(incremented.ok, true)
    const updatedQty = updateOrderCartItemQuantity(incremented.store, orderId, paneer.id, 3, {
      catalogItems: menuItemsSeed,
      permissionAdapter: modifyOnly,
    })
    assert.equal(updatedQty.ok, true)
    const decremented = decrementOrderCartItem(updatedQty.store, orderId, paneer.id, {
      permissionAdapter: modifyOnly,
    })
    assert.equal(decremented.ok, true)
    const noted = updateOrderCartItemNote(decremented.store, orderId, paneer.id, 'Extra charred', {
      permissionAdapter: modifyOnly,
    })
    assert.equal(noted.ok, true)
    const routed = updateDraftOrderService(noted.store, orderId, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-02', guestCount: 3 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: modifyOnly,
    })
    assert.equal(routed.ok, true)
    const instructed = updateDraftOrderInstructions(routed.store, orderId, 'Serve starters first', {
      permissionAdapter: modifyOnly,
    })
    assert.equal(instructed.ok, true)
    assert.equal(
      removeUnavailableOrderCartItems(instructed.store, orderId, menuItemsSeed, {
        permissionAdapter: modifyOnly,
      }).ok,
      true,
    )
    assert.equal(
      acknowledgeOrderCartChanges(instructed.store, orderId, menuItemsSeed, {
        permissionAdapter: modifyOnly,
      }).ok,
      true,
    )
    store = instructed.store

    assert.equal(
      confirmDraftOrderToKitchen(store, orderId, {
        catalogItems: menuItemsSeed,
        permissionAdapter: modifyOnly,
      }).ok,
      false,
    )
    assert.equal(
      cancelOrder(store, orderId, { reason: 'No perm', permissionAdapter: modifyOnly }).ok,
      false,
    )

    // confirmOnly confirms draft, blocked from cart/kitchen/cancel
    assert.equal(
      removeOrderCartItem(store, orderId, paneer.id, { permissionAdapter: confirmOnly }).ok,
      false,
    )
    assert.equal(clearOrderCart(store, orderId, { permissionAdapter: confirmOnly }).ok, false)
    const confirmed = confirmDraftOrderToKitchen(store, orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: confirmOnly,
    })
    assert.equal(confirmed.ok, true)
    store = confirmed.store

    // Kitchen view vs advance separation
    assert.equal(
      listKitchenTickets(store, { permissionAdapter: kitchenViewOnly }).length,
      1,
    )
    assert.equal(
      listKitchenTickets(store, { permissionAdapter: kitchenAdvanceOnly }).length,
      0,
    )
    assert.equal(
      advanceKotStatus(store, confirmed.kot.kotId, KOT_STATUSES.PREPARING, {
        permissionAdapter: kitchenViewOnly,
      }).ok,
      false,
    )
    const advanced = advanceKotStatus(store, confirmed.kot.kotId, KOT_STATUSES.PREPARING, {
      permissionAdapter: kitchenAdvanceOnly,
    })
    assert.equal(advanced.ok, true)
    assert.equal(advanced.kot.status, KOT_STATUSES.PREPARING)

    // Legacy discard requires CANCEL_ORDERS; whole-store recovery requires RECOVER_STORAGE + confirmation
    addItemToCart(paneer, 1, [])
    assert.equal(discardLegacyCart({ permissionAdapter: modifyOnly }).ok, false)
    assert.equal(discardLegacyCart({ permissionAdapter: cancelOnly }).ok, true)
    assert.equal(resetOrderSessionStore({ permissionAdapter: modifyOnly, confirmed: true }).ok, false)
    assert.equal(resetOrderSessionStore({ permissionAdapter: cancelOnly, confirmed: true }).ok, false)
    const recoverOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.RECOVER_STORAGE]: true },
    })
    assert.equal(resetOrderSessionStore({ permissionAdapter: recoverOnly }).ok, false)
    storage.setItem(ORDER_SESSION_STORAGE_KEYS.STORE, '{corrupt-pos-json')
    assert.equal(resetOrderSessionStore({ permissionAdapter: recoverOnly, confirmed: true }).ok, true)

    // Menu CRUD direct service guards fail closed without MANAGE_MENU
    assert.equal(
      createMenuItem({
        name: 'Denied Dish',
        price: 100,
        dietary: 'veg',
        menuMemberships: { restaurant: { categoryId: 'starters', subcategoryId: 'soups' } },
      }, menuItemsSeed).ok,
      false,
    )
    assert.equal(
      createMenuItem(
        {
          name: 'View Only Denied',
          price: 100,
          dietary: 'veg',
          menuMemberships: { restaurant: { categoryId: 'starters', subcategoryId: 'soups' } },
        },
        menuItemsSeed,
        { permissionAdapter: menuViewOnly },
      ).ok,
      false,
    )
    assert.equal(
      updateMenuItem(paneer.id, { price: 999 }, menuItemsSeed, {
        permissionAdapter: menuViewOnly,
      }).ok,
      false,
    )
    assert.equal(
      toggleMenuItemAvailability(paneer.id, false, menuItemsSeed, {
        permissionAdapter: menuViewOnly,
      }).ok,
      false,
    )
    assert.equal(
      deleteMenuItem(paneer.id, menuItemsSeed, { permissionAdapter: menuViewOnly }).ok,
      false,
    )
    const createdByMenuAdmin = createMenuItem(
      {
        name: 'Permitted Herb Soup',
        price: 185,
        dietary: 'veg',
        available: true,
        menuMemberships: { restaurant: { categoryId: 'starters', subcategoryId: 'soups' } },
      },
      [...menuItemsSeed],
      { permissionAdapter: menuManageOnly },
    )
    assert.equal(createdByMenuAdmin.ok, true)
    assert.equal(
      toggleMenuItemAvailability(createdByMenuAdmin.item.id, false, createdByMenuAdmin.items, {
        permissionAdapter: menuManageOnly,
      }).ok,
      true,
    )
    assert.equal(
      updateMenuItem(
        createdByMenuAdmin.item.id,
        { price: 195 },
        createdByMenuAdmin.items,
        { permissionAdapter: menuManageOnly },
      ).ok,
      true,
    )
    assert.equal(
      deleteMenuItem(createdByMenuAdmin.item.id, createdByMenuAdmin.items, {
        permissionAdapter: menuManageOnly,
      }).ok,
      true,
    )
    // Suppress unused import lint warning while verifying preview adapter works
    assert.equal(previewAuth.isDemo, true)
  })

  it('prevents legacy privilege elevation, honors explicit deny, and evaluates dynamic callbacks live', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    // Pure legacy MANAGE_ORDERS grants ONLY read-only orders.view, never mutations or kitchen/menu views
    const pureLegacy = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.MANAGE_ORDERS]: true },
    })
    assert.equal(pureLegacy.canViewOrders, true)
    assert.equal(pureLegacy.canCreateOrders, false)
    assert.equal(pureLegacy.canModifyOrders, false)
    assert.equal(pureLegacy.canConfirmOrders, false)
    assert.equal(pureLegacy.canViewKitchen, false)
    assert.equal(pureLegacy.canAdvanceKitchen, false)
    assert.equal(pureLegacy.canViewMenu, false)
    assert.equal(pureLegacy.canManageMenu, false)

    const store = createEmptyOrderSessionStore()
    assert.equal(
      createDraftOrder(store, {
        serviceType: SERVICE_TYPES.TAKEAWAY,
        detailsInput: { pickupPreference: 'asap' },
        tableCatalog,
        roomCatalog,
        permissionAdapter: pureLegacy,
      }).ok,
      false,
    )

    // Explicit false in mixed legacy + granular map always denies
    const explicitDeny = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {
        [ORDERS_PERMISSIONS.MANAGE_ORDERS]: true,
        [ORDERS_PERMISSIONS.CREATE_ORDERS]: false,
        [ORDERS_PERMISSIONS.MODIFY_ORDERS]: false,
        [ORDERS_PERMISSIONS.CONFIRM_ORDERS]: false,
        [ORDERS_PERMISSIONS.VIEW_KITCHEN]: false,
        [ORDERS_PERMISSIONS.ADVANCE_KITCHEN]: false,
        [ORDERS_PERMISSIONS.VIEW_MENU]: false,
        [ORDERS_PERMISSIONS.MANAGE_MENU]: false,
      },
    })
    for (const perm of Object.values(ORDERS_PERMISSIONS)) {
      if (perm !== ORDERS_PERMISSIONS.MANAGE_ORDERS) {
        assert.equal(hasOrderPermission(explicitDeny, perm), false)
      }
    }

    // Dynamic host callback evaluated live without caching
    const granted = new Set([ORDERS_PERMISSIONS.CREATE_ORDERS])
    const dynamicAdapter = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      hasPermission: (cap) => granted.has(cap),
    })
    assert.equal(hasOrderPermission(dynamicAdapter, ORDERS_PERMISSIONS.CREATE_ORDERS), true)
    assert.equal(hasOrderPermission(dynamicAdapter, ORDERS_PERMISSIONS.CONFIRM_ORDERS), false)

    // Grant dynamically mid-session -> allowed
    granted.add(ORDERS_PERMISSIONS.CONFIRM_ORDERS)
    assert.equal(
      guardOrderPermission(dynamicAdapter, ORDERS_PERMISSIONS.CONFIRM_ORDERS, 'confirm').ok,
      true,
    )
    // Revoke dynamically mid-session -> denied immediately
    granted.delete(ORDERS_PERMISSIONS.CREATE_ORDERS)
    assert.equal(
      createDraftOrder(store, {
        serviceType: SERVICE_TYPES.TAKEAWAY,
        detailsInput: { pickupPreference: 'asap' },
        tableCatalog,
        roomCatalog,
        permissionAdapter: dynamicAdapter,
      }).ok,
      false,
    )
  })

  it('fails closed in integrated host adapter contracts and keeps mock destinations confined to preview', () => {
    const integratedBundle = createOrdersHostAdapters()
    assert.equal(integratedBundle.contractVersion, ORDERS_HOST_CONTRACT_VERSION)
    assert.equal(integratedBundle.mode, ORDERS_RUNTIME_MODES.INTEGRATED)
    assert.equal(integratedBundle.permissionAdapter.isFailClosed, true)
    assert.equal(integratedBundle.billingAdapter.isConnected, false)
    assert.equal(integratedBundle.billingAdapter.isMock, false)
    assert.equal(integratedBundle.tableAdapter.isConnected, false)
    assert.equal(integratedBundle.tableAdapter.isMock, false)
    assert.equal(integratedBundle.roomAdapter.isConnected, false)
    assert.equal(integratedBundle.roomAdapter.isMock, false)
    assert.deepEqual(integratedBundle.hostDependencies, {
      adminPermissionsConnected: false,
      billingConnected: false,
      tablesConnected: false,
      roomsPmsConnected: false,
    })

    const disconnectedTables = listServiceTables(createHostTableCatalogAdapter())
    const disconnectedRooms = listServiceRooms(createHostRoomCatalogAdapter())
    assert.equal(disconnectedTables.ok, false)
    assert.deepEqual(disconnectedTables.items, [])
    assert.equal(disconnectedTables.isMock, false)
    assert.equal(disconnectedRooms.ok, false)
    assert.deepEqual(disconnectedRooms.items, [])
    assert.equal(disconnectedRooms.isMock, false)

    const previewBundle = createOrdersHostAdapters({ mode: ORDERS_RUNTIME_MODES.PREVIEW })
    assert.equal(previewBundle.permissionAdapter.isDemo, true)
    assert.equal(previewBundle.billingAdapter.isMock, true)
    assert.equal(previewBundle.tableAdapter.isMock, true)
    assert.equal(previewBundle.roomAdapter.isMock, true)
    assert.ok(listServiceTables(previewBundle.tableAdapter).items.length > 0)
    assert.ok(listServiceRooms(previewBundle.roomAdapter).items.length > 0)
  })
})

describe('Task 012B UI restricted navigation, landing guards, and view/mutation separation', () => {
  let viteServer
  let OrdersPage
  let KitchenOrdersView
  let MenuManagementView
  let ReviewOrderView
  let CartDrawer

  before(async () => {
    viteServer = await createServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true },
    })
    OrdersPage = (await viteServer.ssrLoadModule('/src/modules/orders/OrdersPage.jsx')).default
    KitchenOrdersView = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/KitchenOrdersView.jsx')
    ).default
    MenuManagementView = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/MenuManagementView.jsx')
    ).default
    ReviewOrderView = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/ReviewOrderView.jsx')
    ).default
    CartDrawer = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/CartDrawer.jsx')
    ).default
  })

  after(async () => {
    if (viteServer) {
      await viteServer.close()
    }
  })

  it('blocks restricted initialActiveView bypasses and prevents pure-legacy auto-browse on drafts', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const previewAuth = createDemoPreviewPermissionAdapter()
    const tableCatalog = listServiceTables()
    const roomCatalog = listServiceRooms()
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')

    const created = createDraftOrder(createEmptyOrderSessionStore(), {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    const confirmed = confirmDraftOrderToKitchen(
      addItemToOrderCart(created.store, created.order.orderId, paneer, 1, {
        permissionAdapter: previewAuth,
      }).store,
      created.order.orderId,
      { catalogItems: menuItemsSeed, permissionAdapter: previewAuth },
    )
    // Also create a draft so activeOrderId points to a draft in storage
    const draft2 = createDraftOrder(confirmed.store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.ok(storage.getItem(ORDER_SESSION_STORAGE_KEYS.STORE))

    // Pure-legacy adapter must NOT auto-open BROWSE on initial draft and cannot bypass into KITCHEN/MANAGE
    const pureLegacy = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.MANAGE_ORDERS]: true },
    })
    for (const attemptedView of [
      ORDERS_WORKSPACE_VIEWS.BROWSE,
      ORDERS_WORKSPACE_VIEWS.REVIEW,
      ORDERS_WORKSPACE_VIEWS.KITCHEN,
      ORDERS_WORKSPACE_VIEWS.MANAGE,
    ]) {
      const html = renderToStaticMarkup(
        React.createElement(OrdersPage, {
          permissionAdapter: pureLegacy,
          initialActiveView: attemptedView,
        }),
      )
      assert.match(html, /Restaurant &amp; Café Operations/)
      assert.match(html, /Read-Only Active Orders Access:/)
      assert.equal(html.includes('Place Order'), false)
      assert.equal(html.includes('Start Preparing'), false)
      assert.equal(html.includes('Staff Menu Management'), false)
    }

    // Fail-closed integrated OrdersPage blocks all restricted views including Active Orders & History
    const failClosed = createOrdersPermissionAdapter({ mode: ORDERS_RUNTIME_MODES.INTEGRATED })
    for (const attemptedView of [
      ORDERS_WORKSPACE_VIEWS.ACTIVE_ORDERS,
      ORDERS_WORKSPACE_VIEWS.HISTORY,
      ORDERS_WORKSPACE_VIEWS.KITCHEN,
      ORDERS_WORKSPACE_VIEWS.MANAGE,
      ORDERS_WORKSPACE_VIEWS.BROWSE,
      ORDERS_WORKSPACE_VIEWS.REVIEW,
    ]) {
      const html = renderToStaticMarkup(
        React.createElement(OrdersPage, {
          permissionAdapter: failClosed,
          initialActiveView: attemptedView,
        }),
      )
      assert.match(html, /Authorization Required:/)
      assert.equal(html.includes('KOT-0001'), false)
      assert.equal(html.includes(draft2.order.orderNumber), false)
    }

    // Dynamic permission callback works inside OrdersPage initial render
    let allowKitchen = true
    const dynamicKitchen = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      hasPermission: (cap) => allowKitchen && cap === ORDERS_PERMISSIONS.VIEW_KITCHEN,
    })
    const allowedHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, {
        permissionAdapter: dynamicKitchen,
        initialActiveView: ORDERS_WORKSPACE_VIEWS.KITCHEN,
      }),
    )
    assert.match(allowedHtml, /Kitchen Orders \(KOT\)/)
    assert.match(allowedHtml, /KOT-0001/)
    assert.equal(allowedHtml.includes('Start Preparing'), false)

    allowKitchen = false
    const revokedHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, {
        permissionAdapter: dynamicKitchen,
        initialActiveView: ORDERS_WORKSPACE_VIEWS.KITCHEN,
      }),
    )
    assert.match(revokedHtml, /Restaurant &amp; Café Operations/)
    assert.equal(revokedHtml.includes('KOT-0001'), false)
  })

  it('enforces view vs mutation separation in KitchenOrdersView, MenuManagementView, ReviewOrderView, and CartDrawer', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const previewAuth = createDemoPreviewPermissionAdapter()
    const tableCatalog = listServiceTables()
    const roomCatalog = listServiceRooms()
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')

    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 1, {
      permissionAdapter: previewAuth,
    }).store
    const conf = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    })

    // KitchenOrdersView: denied without VIEW_KITCHEN, read-only with VIEW_KITCHEN only
    const noKitchen = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.VIEW_ORDERS]: true },
    })
    const deniedKitchenHtml = renderToStaticMarkup(
      React.createElement(KitchenOrdersView, {
        orderStore: conf.store,
        permissionAdapter: noKitchen,
        canManageOrders: true,
      }),
    )
    assert.match(deniedKitchenHtml, /Permission denied/)
    assert.equal(deniedKitchenHtml.includes('KOT-0001'), false)

    const viewKitchenOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.VIEW_KITCHEN]: true },
    })
    const readOnlyKitchenHtml = renderToStaticMarkup(
      React.createElement(KitchenOrdersView, {
        orderStore: conf.store,
        permissionAdapter: viewKitchenOnly,
        canManageOrders: true,
      }),
    )
    assert.match(readOnlyKitchenHtml, /Read-Only Kitchen View:/)
    assert.match(readOnlyKitchenHtml, /KOT-0001/)
    assert.equal(readOnlyKitchenHtml.includes('Start Preparing'), false)

    // MenuManagementView: denied without VIEW_MENU/MANAGE_MENU, read-only with VIEW_MENU only
    const deniedMenuHtml = renderToStaticMarkup(
      React.createElement(MenuManagementView, {
        menuItems: menuItemsSeed,
        menuDefinitions: [],
        activeBrowseMenuId: 'restaurant',
        permissionAdapter: noKitchen,
        canManageMenu: true,
      }),
    )
    assert.match(deniedMenuHtml, /Permission denied/)
    assert.equal(deniedMenuHtml.includes('Paneer Tikka Angara'), false)

    const viewMenuOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.VIEW_MENU]: true },
    })
    const readOnlyMenuHtml = renderToStaticMarkup(
      React.createElement(MenuManagementView, {
        menuItems: menuItemsSeed,
        menuDefinitions: [],
        activeBrowseMenuId: 'restaurant',
        permissionAdapter: viewMenuOnly,
        canManageMenu: true,
      }),
    )
    assert.match(readOnlyMenuHtml, /Menu Catalog \(Read-Only\)/)
    assert.match(readOnlyMenuHtml, /Read-Only Menu Access:/)
    assert.equal(readOnlyMenuHtml.includes('+ Add Menu Item'), false)
    assert.equal(readOnlyMenuHtml.includes('>Edit</button>'), false)
    assert.equal(readOnlyMenuHtml.includes('>Delete</button>'), false)

    // ReviewOrderView & CartDrawer honor modify vs confirm separation
    const modifyNoConfirm = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {
        [ORDERS_PERMISSIONS.MODIFY_ORDERS]: true,
        [ORDERS_PERMISSIONS.CONFIRM_ORDERS]: false,
      },
    })
    const draftOrder = store.ordersById[d1.order.orderId]
    const rec = reconcileOrderCart(draftOrder, menuItemsSeed)
    const reviewHtml = renderToStaticMarkup(
      React.createElement(ReviewOrderView, {
        activeOrder: draftOrder,
        reconciledCart: rec,
        permissionAdapter: modifyNoConfirm,
        canManageOrders: true,
      }),
    )
    assert.match(reviewHtml, /disabled=""[^>]*>Place Order/)
    assert.match(reviewHtml, /aria-disabled="true"[^>]*>Place Order/)

    const confirmNoModify = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {
        [ORDERS_PERMISSIONS.MODIFY_ORDERS]: false,
        [ORDERS_PERMISSIONS.CONFIRM_ORDERS]: true,
      },
    })
    const drawerHtml = renderToStaticMarkup(
      React.createElement(CartDrawer, {
        isOpen: true,
        activeOrder: draftOrder,
        reconciledCart: rec,
        permissionAdapter: confirmNoModify,
        canManageOrders: true,
      }),
    )
    assert.equal(drawerHtml.includes('Clear Cart'), false)
    assert.match(drawerHtml, /You can review and confirm this order/)
  })
})

describe('Task 012B-FIX regression tests: recovery/reset separation, fail-closed reads, and integrated host boundary', () => {
  const tableCatalog = listServiceTables()
  const roomCatalog = listServiceRooms()
  const previewAuth = createDemoPreviewPermissionAdapter()
  const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')

  let viteServer
  let OrdersPage
  let ServiceEntryView
  let ActiveOrdersView
  let KitchenOrdersView
  let OrderHistoryView
  let OrderSessionDetailDialog
  let InlineServiceAmendmentEditor

  before(async () => {
    viteServer = await createServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true },
    })
    OrdersPage = (await viteServer.ssrLoadModule('/src/modules/orders/OrdersPage.jsx')).default
    ServiceEntryView = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/ServiceEntryView.jsx')
    ).default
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
    InlineServiceAmendmentEditor = (
      await viteServer.ssrLoadModule(
        '/src/modules/orders/components/InlineServiceAmendmentEditor.jsx',
      )
    ).default
  })

  after(async () => {
    if (viteServer) {
      await viteServer.close()
    }
  })

  it('Finding 1: separates orders.storage.recover, honors explicit deny precedence, blocks unconfirmed/healthy wipes, and never deletes unresolved or corrupt billing intents', () => {
    const storage = createMockLocalStorage({
      [ORDER_SESSION_STORAGE_KEYS.STORE]: '{corrupted-store-json',
    })
    globalThis.window = { localStorage: storage }

    const cancelOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.CANCEL_ORDERS]: true },
    })
    const pureLegacy = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.MANAGE_ORDERS]: true },
    })
    const recoverOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.RECOVER_STORAGE]: true },
    })
    const previewNoRecover = createDemoPreviewPermissionAdapter({ recoverStorage: false })

    assert.equal(pureLegacy.canRecoverStorage, false)
    assert.equal(cancelOnly.canRecoverStorage, false)
    assert.equal(recoverOnly.canRecoverStorage, true)
    assert.equal(previewAuth.canRecoverStorage, true)
    assert.equal(previewNoRecover.canRecoverStorage, false)

    // Cancel-only, pure-legacy, and preview with recoverStorage:false are rejected
    assert.equal(resetOrderSessionStore({ permissionAdapter: cancelOnly, confirmed: true }).ok, false)
    assert.equal(resetOrderSessionStore({ permissionAdapter: pureLegacy, confirmed: true }).ok, false)
    assert.equal(
      resetOrderSessionStore({ permissionAdapter: previewNoRecover, confirmed: true }).ok,
      false,
    )

    // Explicit deny precedence when both callback and grants are provided
    const callbackAllowsGrantsDenies = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      hasPermission: () => true,
      grants: { [ORDERS_PERMISSIONS.RECOVER_STORAGE]: false },
    })
    const grantsAllowCallbackDenies = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      hasPermission: () => false,
      grants: { [ORDERS_PERMISSIONS.RECOVER_STORAGE]: true },
    })
    assert.equal(
      resetOrderSessionStore({ permissionAdapter: callbackAllowsGrantsDenies, confirmed: true }).ok,
      false,
    )
    assert.equal(
      resetOrderSessionStore({ permissionAdapter: grantsAllowCallbackDenies, confirmed: true }).ok,
      false,
    )

    // Unconfirmed reset fails closed even with RECOVER_STORAGE
    assert.equal(resetOrderSessionStore({ permissionAdapter: recoverOnly }).ok, false)
    assert.equal(
      resetOrderSessionStore({ permissionAdapter: recoverOnly, confirmed: false }).ok,
      false,
    )
    assert.equal(storage.getItem(ORDER_SESSION_STORAGE_KEYS.STORE), '{corrupted-store-json')

    // Unresolved (uncertain / pending) billing intent blocks reset and is NEVER deleted
    const uncertainIntentPayload = JSON.stringify({
      version: BILLING_INTENT_SCHEMA_VERSION,
      intentsByKey: {
        bill_intent_uncertain_1: {
          intentKey: 'bill_intent_uncertain_1',
          kind: 'bill',
          sessionId: 'sess_1',
          billId: '',
          orderIds: ['ord_1'],
          orderNumbers: ['ORD-0001'],
          subtotalPaise: 24500,
          subtotalINR: 245,
          currency: 'INR',
          payloadIdentity: 'v2:abc',
          status: BILLING_INTENT_STATUSES.UNCERTAIN,
          externalBillId: '',
          externalBillNumber: '',
          lastError: 'Network timeout',
        },
      },
    })
    storage.setItem(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS, uncertainIntentPayload)
    const blockedByUncertain = resetOrderSessionStore({
      permissionAdapter: recoverOnly,
      confirmed: true,
    })
    assert.equal(blockedByUncertain.ok, false)
    assert.match(blockedByUncertain.error, /manual reconciliation/i)
    assert.equal(storage.getItem(ORDER_SESSION_STORAGE_KEYS.STORE), '{corrupted-store-json')
    assert.equal(
      storage.getItem(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS),
      uncertainIntentPayload,
    )

    // Corrupt / unreadable billing intent storage also blocks reset and is NEVER deleted
    storage.setItem(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS, '{corrupt-intents-json')
    const blockedByCorruptIntents = resetOrderSessionStore({
      permissionAdapter: recoverOnly,
      confirmed: true,
    })
    assert.equal(blockedByCorruptIntents.ok, false)
    assert.match(blockedByCorruptIntents.error, /manual billing reconciliation/i)
    assert.equal(storage.getItem(ORDER_SESSION_STORAGE_KEYS.STORE), '{corrupted-store-json')
    assert.equal(storage.getItem(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS), '{corrupt-intents-json')

    // Clean rejected_clean intent permits confirmed corrupted store reset while preserving intent record
    const rejectedCleanPayload = JSON.stringify({
      version: BILLING_INTENT_SCHEMA_VERSION,
      intentsByKey: {
        bill_intent_clean_1: {
          intentKey: 'bill_intent_clean_1',
          kind: 'bill',
          sessionId: 'sess_1',
          billId: '',
          orderIds: ['ord_1'],
          orderNumbers: ['ORD-0001'],
          subtotalPaise: 24500,
          subtotalINR: 245,
          currency: 'INR',
          payloadIdentity: 'v2:clean',
          status: BILLING_INTENT_STATUSES.REJECTED_CLEAN,
          externalBillId: '',
          externalBillNumber: '',
          lastError: 'Clean rejection',
        },
      },
    })
    storage.setItem(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS, rejectedCleanPayload)
    const recovered = resetOrderSessionStore({
      permissionAdapter: recoverOnly,
      confirmed: true,
    })
    assert.equal(recovered.ok, true)
    assert.equal(loadOrderSessionStore().ok, true)
    assert.equal(loadBillingIntentStore().store.intentsByKey.bill_intent_clean_1.status, 'rejected_clean')

    // Healthy non-corrupted store with active order cannot be wiped via resetOrderSessionStore
    const d1 = createDraftOrder(createEmptyOrderSessionStore(), {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    saveOrderSessionStore(d1.store)
    const blockedHealthyWipe = resetOrderSessionStore({
      permissionAdapter: recoverOnly,
      confirmed: true,
    })
    assert.equal(blockedHealthyWipe.ok, false)
    assert.match(blockedHealthyWipe.error, /not corrupted/i)
    assert.ok(loadOrderSessionStore().store.ordersById[d1.order.orderId])

    // UI alignment: ServiceEntryView hides recovery button for cancelOnly, shows deliberate recovery for recoverOnly
    const cancelEntryHtml = renderToStaticMarkup(
      React.createElement(ServiceEntryView, {
        orderStore: createEmptyOrderSessionStore(),
        menuItems: menuItemsSeed,
        tableCatalog,
        roomCatalog,
        permissionAdapter: cancelOnly,
        isStoreCorrupted: true,
        storeError: 'Saved POS order state was corrupted.',
        onResetCorruptedStore: () => ({ ok: true }),
      }),
    )
    assert.equal(cancelEntryHtml.includes('Recover Corrupted Storage'), false)
    assert.equal(cancelEntryHtml.includes('Reset Saved Drafts'), false)

    const recoverEntryHtml = renderToStaticMarkup(
      React.createElement(ServiceEntryView, {
        orderStore: createEmptyOrderSessionStore(),
        menuItems: menuItemsSeed,
        tableCatalog,
        roomCatalog,
        permissionAdapter: recoverOnly,
        isStoreCorrupted: true,
        storeError: 'Saved POS order state was corrupted.',
        onResetCorruptedStore: () => ({ ok: true }),
      }),
    )
    assert.match(recoverEntryHtml, /Recover Corrupted Storage/)

    // OrdersPage on corrupted store exposes recovery only in preview (or explicit RECOVER_STORAGE grant)
    storage.setItem(ORDER_SESSION_STORAGE_KEYS.STORE, '{corrupted-store-json')
    const cancelPageHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, { permissionAdapter: cancelOnly }),
    )
    assert.equal(cancelPageHtml.includes('Recover Corrupted Storage'), false)
    const previewCorruptPageHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, { runtimeMode: ORDERS_RUNTIME_MODES.PREVIEW }),
    )
    assert.match(previewCorruptPageHtml, /Recover Corrupted Storage/)
  })

  it('Finding 2: fails closed on omitted/denied permissionAdapter across all exposed operational reads and standalone UI views', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const demoBilling = createDemoPreviewBillingAdapter()

    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap', customerName: 'Ria' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 1, {
      permissionAdapter: previewAuth,
    }).store
    const conf = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    })
    store = conf.store

    const d2 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap', customerName: 'Kabir' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(d2.store, d2.order.orderId, paneer, 1, {
      permissionAdapter: previewAuth,
    }).store
    const conf2 = confirmDraftOrderToKitchen(store, d2.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    })
    store = conf2.store

    // Complete order 2 so history has a record
    const billed = executeBillingIntent(store, {
      sessionId: d2.order.sessionId,
      orderIds: [d2.order.orderId],
      billingAdapter: demoBilling,
      permissionAdapter: previewAuth,
    })
    assert.equal(billed.ok, true)
    const settled = executeSettlementIntent(billed.store, {
      billId: billed.bill.billId,
      billingAdapter: demoBilling,
      permissionAdapter: previewAuth,
    })
    assert.equal(settled.ok, true)
    store = settled.store
    store = advanceKotStatus(store, conf2.kot.kotId, KOT_STATUSES.PREPARING, {
      permissionAdapter: previewAuth,
    }).store
    store = advanceKotStatus(store, conf2.kot.kotId, KOT_STATUSES.READY, {
      permissionAdapter: previewAuth,
    }).store
    store = advanceKotStatus(store, conf2.kot.kotId, KOT_STATUSES.FULFILLED, {
      permissionAdapter: previewAuth,
    }).store

    const denied = createOrdersPermissionAdapter({ mode: ORDERS_RUNTIME_MODES.INTEGRATED })
    const viewOrdersOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.VIEW_ORDERS]: true },
    })
    const viewKitchenOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: { [ORDERS_PERMISSIONS.VIEW_KITCHEN]: true },
    })

    // Omitted permissionAdapter fails closed on ALL 6 exposed operational reads
    assert.deepEqual(listKitchenTickets(store), [])
    assert.deepEqual(listKitchenTickets(store, { includeCompleted: true }), [])
    assert.deepEqual(listOrderHistory(store), [])
    assert.equal(queryActiveSessionsAndOrders(store).ok, false)
    assert.deepEqual(queryActiveSessionsAndOrders(store).sessions, [])
    assert.deepEqual(listActiveSessionsAndOrders(store), [])
    assert.equal(getOrderInspectionDetail(store, d1.order.orderId).ok, false)
    assert.equal(getSessionInspectionDetail(store, d1.order.sessionId).ok, false)

    // Wrong/denied permissionAdapter also fails closed
    assert.deepEqual(listKitchenTickets(store, { permissionAdapter: viewOrdersOnly }), [])
    assert.deepEqual(listOrderHistory(store, { permissionAdapter: viewKitchenOnly }), [])
    assert.equal(
      queryActiveSessionsAndOrders(store, { permissionAdapter: viewKitchenOnly }).ok,
      false,
    )
    assert.deepEqual(
      listActiveSessionsAndOrders(store, { permissionAdapter: viewKitchenOnly }),
      [],
    )
    assert.equal(
      getOrderInspectionDetail(store, d1.order.orderId, { permissionAdapter: denied }).ok,
      false,
    )
    assert.equal(
      getSessionInspectionDetail(store, d1.order.sessionId, { permissionAdapter: denied }).ok,
      false,
    )

    // Least-privilege explicit read adapters succeed without privilege elevation
    assert.equal(listKitchenTickets(store, { permissionAdapter: viewKitchenOnly }).length, 1)
    assert.equal(listOrderHistory(store, { permissionAdapter: viewOrdersOnly }).length, 1)
    assert.equal(
      queryActiveSessionsAndOrders(store, { permissionAdapter: viewOrdersOnly }).sessions.length,
      1,
    )
    assert.equal(
      listActiveSessionsAndOrders(store, { permissionAdapter: viewOrdersOnly }).length,
      1,
    )
    assert.equal(
      getOrderInspectionDetail(store, d1.order.orderId, { permissionAdapter: viewOrdersOnly }).ok,
      true,
    )
    assert.equal(
      getSessionInspectionDetail(store, d1.order.sessionId, { permissionAdapter: viewOrdersOnly })
        .ok,
      true,
    )

    // Standalone UI views fail closed when permissionAdapter is omitted
    const omittedHistoryHtml = renderToStaticMarkup(
      React.createElement(OrderHistoryView, { orderStore: store }),
    )
    assert.match(omittedHistoryHtml, /Permission denied/)
    assert.equal(omittedHistoryHtml.includes(d2.order.orderNumber), false)

    const omittedKitchenHtml = renderToStaticMarkup(
      React.createElement(KitchenOrdersView, { orderStore: store }),
    )
    assert.match(omittedKitchenHtml, /Permission denied/)
    assert.equal(omittedKitchenHtml.includes(conf.kot.kotNumber), false)

    const omittedActiveHtml = renderToStaticMarkup(
      React.createElement(ActiveOrdersView, { orderStore: store, menuItems: menuItemsSeed }),
    )
    assert.match(omittedActiveHtml, /Permission denied/)
    assert.equal(omittedActiveHtml.includes(d1.order.orderNumber), false)

    const omittedDialogHtml = renderToStaticMarkup(
      React.createElement(OrderSessionDetailDialog, {
        dialogState: { mode: 'order', orderId: d1.order.orderId },
        orderStore: store,
        menuItems: menuItemsSeed,
      }),
    )
    assert.match(omittedDialogHtml, /Permission denied/)
    assert.equal(omittedDialogHtml.includes(d1.order.orderNumber), false)
  })

  it('Finding 3: rejects preview/demo/mock adapters in integrated createOrdersHostAdapters & OrdersPage props while preserving valid host and preview paths', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    const demoPerm = createDemoPreviewPermissionAdapter()
    const demoBill = createDemoPreviewBillingAdapter()
    const demoTables = createDemoPreviewTableCatalogAdapter()
    const demoRooms = createDemoPreviewRoomCatalogAdapter()

    // 1. Factory integrated mode rejects/replaces explicit preview/demo/mock adapters
    const rejectedBundle = createOrdersHostAdapters({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      permissionAdapter: demoPerm,
      billingAdapter: demoBill,
      tableAdapter: demoTables,
      roomAdapter: demoRooms,
    })
    assert.equal(rejectedBundle.permissionAdapter.isFailClosed, true)
    assert.equal(rejectedBundle.permissionAdapter.isDemo, false)
    assert.equal(rejectedBundle.billingAdapter.isConnected, false)
    assert.equal(rejectedBundle.billingAdapter.isMock, false)
    assert.equal(rejectedBundle.tableAdapter.isConnected, false)
    assert.equal(rejectedBundle.tableAdapter.isMock, false)
    assert.deepEqual(listServiceTables(rejectedBundle.tableAdapter).items, [])
    assert.equal(rejectedBundle.roomAdapter.isConnected, false)
    assert.equal(rejectedBundle.roomAdapter.isMock, false)
    assert.deepEqual(listServiceRooms(rejectedBundle.roomAdapter).items, [])
    assert.deepEqual(rejectedBundle.rejectedPreviewAdapters, {
      permission: true,
      billing: true,
      table: true,
      room: true,
    })
    assert.deepEqual(rejectedBundle.hostDependencies, {
      adminPermissionsConnected: false,
      billingConnected: false,
      tablesConnected: false,
      roomsPmsConnected: false,
    })

    // Also rejects custom integrated-mode wrappers marked with isMock/isDemo/mode=preview
    const disguisedBundle = createOrdersHostAdapters({
      permissionAdapter: { mode: 'preview', hasPermission: () => true },
      billingAdapter: createBillingHandoffAdapter({
        mode: ORDERS_RUNTIME_MODES.INTEGRATED,
        isMock: true,
        generateBill: () => ({ ok: true, billId: 'BAD-1' }),
      }),
      tableAdapter: createHostTableCatalogAdapter({
        isMock: true,
        list: () => [{ id: 'bad-t1', code: 'T1' }],
      }),
      roomAdapter: createHostRoomCatalogAdapter({
        isMock: true,
        list: () => [{ id: 'bad-r1', number: '101' }],
      }),
    })
    assert.equal(disguisedBundle.permissionAdapter.isFailClosed, true)
    assert.equal(disguisedBundle.billingAdapter.isConnected, false)
    assert.deepEqual(listServiceTables(disguisedBundle.tableAdapter).items, [])
    assert.deepEqual(listServiceRooms(disguisedBundle.roomAdapter).items, [])

    // 2. Direct OrdersPage integrated prop path enforces identical boundary
    const created = createDraftOrder(createEmptyOrderSessionStore(), {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    const conf = confirmDraftOrderToKitchen(
      addItemToOrderCart(created.store, created.order.orderId, paneer, 1, {
        permissionAdapter: previewAuth,
      }).store,
      created.order.orderId,
      { catalogItems: menuItemsSeed, permissionAdapter: previewAuth },
    )
    saveOrderSessionStore(conf.store)

    const bypassedIntegratedPageHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, {
        permissionAdapter: demoPerm,
        billingAdapter: demoBill,
        tableAdapter: demoTables,
        roomAdapter: demoRooms,
        initialActiveView: ORDERS_WORKSPACE_VIEWS.ACTIVE_ORDERS,
      }),
    )
    assert.match(bypassedIntegratedPageHtml, /Authorization Required:/)
    assert.equal(bypassedIntegratedPageHtml.includes('Preview Staff (Demo)'), false)
    assert.equal(bypassedIntegratedPageHtml.includes(conf.order.orderNumber), false)

    // With legitimate integrated create permission + rejected mock tables, integrated OrdersPage does NOT expose mock tables
    const createIntegratedAuth = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {
        [ORDERS_PERMISSIONS.VIEW_ORDERS]: true,
        [ORDERS_PERMISSIONS.CREATE_ORDERS]: true,
      },
    })
    const rejectedTablesPageHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, {
        permissionAdapter: createIntegratedAuth,
        tableAdapter: demoTables,
        roomAdapter: demoRooms,
        billingAdapter: demoBill,
      }),
    )
    assert.equal(rejectedTablesPageHtml.includes('mock-table-01'), false)
    assert.equal(rejectedTablesPageHtml.includes('Mock Table Reference'), false)
    assert.equal(rejectedTablesPageHtml.includes('MOCK-STAY'), false)

    // InlineServiceAmendmentEditor without catalogs never falls back to static mock tables/rooms
    const inlineNoCatalogHtml = renderToStaticMarkup(
      React.createElement(InlineServiceAmendmentEditor, {
        order: conf.store.ordersById[conf.order.orderId],
        orderStore: conf.store,
      }),
    )
    assert.equal(inlineNoCatalogHtml.includes('mock-table-01'), false)
    assert.equal(inlineNoCatalogHtml.includes('mock-room-101'), false)

    // 3. Legitimate explicit integrated host adapters work end-to-end
    const hostPerm = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {
        [ORDERS_PERMISSIONS.VIEW_ORDERS]: true,
        [ORDERS_PERMISSIONS.CREATE_ORDERS]: true,
        [ORDERS_PERMISSIONS.REQUEST_BILLING]: true,
      },
    })
    const hostBill = createBillingHandoffAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      sourceId: 'host-folio-billing',
      generateBill: () => ({ ok: true, billId: 'HOST-BILL-1', billNumber: 'HOST-BILL-1' }),
    })
    const hostTables = createHostTableCatalogAdapter({
      sourceId: 'host-pms-tables',
      list: () => [{ id: 'host-t-10', code: 'H-10', label: 'Host Table 10', seatCapacity: 4 }],
    })
    const hostRooms = createHostRoomCatalogAdapter({
      sourceId: 'host-pms-rooms',
      list: () => [{ id: 'host-r-501', number: '501', label: 'Suite 501' }],
    })

    const validHostBundle = createOrdersHostAdapters({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      permissionAdapter: hostPerm,
      billingAdapter: hostBill,
      tableAdapter: hostTables,
      roomAdapter: hostRooms,
    })
    assert.deepEqual(validHostBundle.hostDependencies, {
      adminPermissionsConnected: true,
      billingConnected: true,
      tablesConnected: true,
      roomsPmsConnected: true,
    })
    assert.equal(listServiceTables(validHostBundle.tableAdapter).isMock, false)
    assert.equal(listServiceTables(validHostBundle.tableAdapter).items[0].isMock, false)
    assert.equal(listServiceRooms(validHostBundle.roomAdapter).isMock, false)

    const validHostPageHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, {
        permissionAdapter: hostPerm,
        billingAdapter: hostBill,
        tableAdapter: hostTables,
        roomAdapter: hostRooms,
        initialActiveView: ORDERS_WORKSPACE_VIEWS.ACTIVE_ORDERS,
      }),
    )
    assert.match(validHostPageHtml, /Send to Billing/)
    assert.equal(validHostPageHtml.includes('Simulate Billing'), false)

    // 4. Standalone preview mode regression check
    const previewBundle = createOrdersHostAdapters({ mode: ORDERS_RUNTIME_MODES.PREVIEW })
    assert.equal(previewBundle.permissionAdapter.isDemo, true)
    assert.equal(previewBundle.billingAdapter.isMock, true)
    assert.equal(previewBundle.tableAdapter.isMock, true)
    assert.equal(previewBundle.roomAdapter.isMock, true)

    const previewPageHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, {
        runtimeMode: ORDERS_RUNTIME_MODES.PREVIEW,
        initialActiveView: ORDERS_WORKSPACE_VIEWS.ACTIVE_ORDERS,
      }),
    )
    assert.match(previewPageHtml, /Preview Staff \(Demo\)/)
    assert.match(previewPageHtml, /Simulate Billing/)
  })
})
