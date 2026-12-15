import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import menu from '../../data/menuItems.seed.json' with { type: 'json' }
import {
  addItemToOrderCart,
  advanceKotStatus,
  confirmDraftOrderToKitchen,
  createDraftOrder,
  createEmptyOrderSessionStore,
  KOT_STATUSES,
} from '../../services/orderSessionService.js'
import { createOrdersPermissionAdapter, ORDERS_PERMISSIONS as P } from '../../services/ordersPermissionAdapter.js'
import { createDemoPreviewTableCatalogAdapter, SERVICE_TYPES } from '../../services/serviceSelectionService.js'
import {
  WORKSPACE_VIEWS as W,
  canOpenWorkspaceView,
  createPreviewRolePermissions,
  decodeWorkspaceLocation,
  defaultWorkspaceView,
  encodeWorkspaceLocation,
} from './ordersWorkspace.js'

let vite
let OrdersPage
let OrdersWorkspacePage

before(async () => {
  vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true } })
  OrdersPage = (await vite.ssrLoadModule('/src/modules/orders/OrdersPage.jsx')).default
  OrdersWorkspacePage = (await vite.ssrLoadModule('/src/modules/orders/OrdersWorkspacePage.jsx')).default
})

after(async () => {
  await vite?.close()
})

test('the five preview roles resolve authorized destinations and explicit permissions', () => {
  for (const [role, destination, manage, pay] of [
    ['admin', W.DASHBOARD, true, true],
    ['manager', W.DASHBOARD, true, true],
    ['waiter', W.SERVICE_SELECTION, false, false],
    ['cashier', W.DASHBOARD, false, true],
    ['chef', W.KITCHEN, false, false],
  ]) {
    const adapter = createPreviewRolePermissions(role)
    assert.equal(adapter.actorRef, `demo-${role}`)
    assert.equal(defaultWorkspaceView(adapter), destination)
    assert.equal(canOpenWorkspaceView(adapter, W.MANAGE), manage)
    assert.equal(adapter.hasPermission(P.SETTLE_BILLING), pay)
    assert.equal(adapter.hasPermission(P.PREPARE_KITCHEN), role === 'chef')
    assert.equal(canOpenWorkspaceView(adapter, W.TABLES), role !== 'chef')
    assert.equal(canOpenWorkspaceView(adapter, W.REVIEW), role !== 'chef')
    assert.equal(canOpenWorkspaceView(adapter, W.KITCHEN), true)
    assert.equal(canOpenWorkspaceView(adapter, 'constructor'), false)
  }
  const review = encodeWorkspaceLocation(W.REVIEW, 'ord_existing')
  assert.deepEqual(decodeWorkspaceLocation(review), { view: W.REVIEW, orderId: 'ord_existing' })
})

test('only the chef can prepare and only the floor can fulfill the same stored ticket', (context) => {
  const storage = new Map()
  globalThis.window = { localStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  } }
  context.after(() => { delete globalThis.window })
  const floor = createPreviewRolePermissions('waiter')
  const chef = createPreviewRolePermissions('chef')
  const draft = createDraftOrder(createEmptyOrderSessionStore(), {
    serviceType: SERVICE_TYPES.DINE_IN,
    detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
    tableCatalog: createDemoPreviewTableCatalogAdapter(),
    permissionAdapter: floor,
  })
  assert.equal(draft.ok, true, draft.error)
  const id = draft.order.orderId
  const added = addItemToOrderCart(draft.store, id, menu.find((item) => item.id === 'menu-str-01'), 1, { permissionAdapter: floor })
  assert.equal(added.ok, true, added.error)
  const submitted = confirmDraftOrderToKitchen(added.store, id, {
    catalogItems: menu,
    idempotencyKey: 'workspace-review-test',
    permissionAdapter: floor,
  })
  assert.equal(submitted.ok, true, submitted.error)
  const kotId = submitted.kot.kotId
  assert.match(advanceKotStatus(submitted.store, kotId, KOT_STATUSES.PREPARING, { permissionAdapter: floor }).error, /Permission denied/)
  const preparing = advanceKotStatus(submitted.store, kotId, KOT_STATUSES.PREPARING, { permissionAdapter: chef })
  assert.equal(preparing.ok, true, preparing.error)
  const ready = advanceKotStatus(preparing.store, kotId, KOT_STATUSES.READY, { permissionAdapter: chef })
  assert.equal(ready.ok, true, ready.error)
  assert.match(advanceKotStatus(ready.store, kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: chef }).error, /Permission denied/)
  assert.equal(advanceKotStatus(ready.store, kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: floor }).ok, true)
})

test('standalone exposes role selection while the host rejects preview adapters and controls identity', () => {
  const markup = (component, props) => renderToStaticMarkup(React.createElement(component, props))
  const standalone = markup(OrdersPage, { workspace: true, previewRoleSelector: true, runtimeMode: 'preview' })
  assert.match(standalone, /Preview role/)
  assert.match(standalone, /Demo Admin/)
  assert.ok(/<a aria-current="page"[^>]*>.*?<span>Dashboard<\/span><\/a>/.test(standalone))
  const restricted = markup(OrdersWorkspacePage, { permissionAdapter: createPreviewRolePermissions('admin') })
  assert.match(restricted, /Staff access required/)
  assert.doesNotMatch(restricted, /Preview role|Manage Menu|Asha Shah/)
  const host = markup(OrdersWorkspacePage, {
    actorRole: 'Host Supervisor',
    permissionAdapter: createOrdersPermissionAdapter({ actorLabel: 'Host User', grants: { [P.VIEW_MENU]: true } }),
    initialActiveView: W.MANAGE,
  })
  assert.match(host, /Host User/)
  assert.match(host, /Host Supervisor/)
  assert.ok(/<a aria-current="page"[^>]*>.*?<span>Menu<\/span><\/a>/.test(host))
  assert.doesNotMatch(host, /Preview role|Manage Menu/)
})
