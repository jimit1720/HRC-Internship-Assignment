import assert from 'node:assert/strict'
import { test } from 'node:test'
import menu from '../../data/menuItems.seed.json' with { type: 'json' }
import {
  addItemToOrderCart, advanceKotStatus, confirmDraftOrderToKitchen, createDraftOrder,
  createEmptyOrderSessionStore, declineKitchenOrder, getOrderIndependentStatuses,
  KOT_STATUSES, listOrderHistory, loadOrderSessionStore,
} from '../../services/orderSessionService.js'
import {
  createBillingHandoffAdapter, createDemoPreviewBillingAdapter, executeBillingIntent, executeSettlementIntent,
} from '../../services/orderBillingContract.js'
import { createDemoPreviewRoomCatalogAdapter, createDemoPreviewTableCatalogAdapter, SERVICE_TYPES } from '../../services/serviceSelectionService.js'
import { belongsToBusinessDay, orderBelongsToStaff, orderPaymentLabel, selectCompactActiveOrders } from './compactOrders.js'
import { createPreviewRolePermissions, decodeWorkspaceLocation, encodeWorkspaceLocation, WORKSPACE_VIEWS } from './ordersWorkspace.js'

const waiter = createPreviewRolePermissions('waiter')
const cashier = createPreviewRolePermissions('cashier')
const chef = createPreviewRolePermissions('chef')

function setup(context) {
  const storage = new Map()
  globalThis.window = { localStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  } }
  context.after(() => { delete globalThis.window })
}

function place(permissionAdapter, serviceType = SERVICE_TYPES.DINE_IN) {
  const draft = createDraftOrder(createEmptyOrderSessionStore(), {
    serviceType, permissionAdapter,
    detailsInput: serviceType === SERVICE_TYPES.DINE_IN
      ? { tableId: 'mock-table-01', guestCount: 2 }
      : { roomId: 'mock-room-201', stayRef: 'MOCK-STAY-201' },
    tableCatalog: createDemoPreviewTableCatalogAdapter(),
    roomCatalog: createDemoPreviewRoomCatalogAdapter(),
  })
  assert.equal(draft.ok, true, draft.error)
  const added = addItemToOrderCart(draft.store, draft.order.orderId, menu.find((item) => item.id === 'menu-str-01'), 1, { permissionAdapter })
  assert.equal(added.ok, true, added.error)
  const result = confirmDraftOrderToKitchen(added.store, draft.order.orderId, { catalogItems: menu, permissionAdapter })
  assert.equal(result.ok, true, result.error)
  return result
}

function next(store, kotId, state, permissionAdapter) {
  const result = advanceKotStatus(store, kotId, state, { permissionAdapter, scopedOnly: true })
  assert.equal(result.ok, true, result.error)
  return result.store
}

function billOrder(store, orderId, billingAdapter) {
  const result = executeBillingIntent(store, { orderIds: [orderId], billingAdapter, permissionAdapter: cashier })
  assert.equal(result.ok, true, result.error)
  return result
}

function statuses(store, orderId) {
  const order = store.ordersById[orderId]
  return getOrderIndependentStatuses(order, store.kotsById[order.kotId], store.billsById[order.billId])
}

test('the placing user owns the order across reloads and kitchen transitions', (context) => {
  setup(context)
  const { store, order, kot } = place(cashier)
  assert.equal(order.serverName, cashier.actorLabel)
  assert.equal(orderBelongsToStaff(order, cashier.actorRef), true)
  assert.equal(orderBelongsToStaff(order, waiter.actorRef), false)
  assert.equal(orderBelongsToStaff({}, cashier.actorRef), false)
  assert.equal(orderBelongsToStaff({ serverName: cashier.actorLabel }, cashier.actorRef), false)
  const legacyOrder = { ...order, orderId: 'legacy-order', serverId: '', serverName: '' }
  const mixed = { ...store, ordersById: { ...store.ordersById, [legacyOrder.orderId]: legacyOrder } }
  const filters = { scope: 'mine', service: 'all', search: '' }
  const rowIds = (filter, actor) => selectCompactActiveOrders(mixed, filter, actor.actorRef).map((row) => row.order.orderId)
  assert.deepEqual(rowIds(filters, cashier), [order.orderId])
  assert.deepEqual(rowIds(filters, waiter), [])
  assert.deepEqual(rowIds({ ...filters, scope: 'all' }, waiter), [order.orderId, legacyOrder.orderId])
  for (const actor of [waiter, cashier]) {
    assert.equal(advanceKotStatus(store, kot.kotId, KOT_STATUSES.PREPARING, { permissionAdapter: actor }).ok, false)
    assert.equal(declineKitchenOrder(store, kot.kotId, { permissionAdapter: actor }).ok, false)
  }
  const cooking = next(store, kot.kotId, KOT_STATUSES.PREPARING, chef)
  assert.equal(declineKitchenOrder(cooking, kot.kotId, { permissionAdapter: chef }).ok, false)
  const ready = next(cooking, kot.kotId, KOT_STATUSES.READY, chef)
  assert.equal(advanceKotStatus(ready, kot.kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: chef }).ok, false)
  next(ready, kot.kotId, KOT_STATUSES.FULFILLED, cashier)
  assert.equal(loadOrderSessionStore().store.ordersById[order.orderId].serverId, cashier.actorRef)
  assert.equal(statuses(loadOrderSessionStore().store, order.orderId).isActiveRecord, true)
})

test('ordinary declines preserve history and billed declines retain the financial obligation', (context) => {
  setup(context)
  const orderOne = place(waiter)
  const declined = declineKitchenOrder(orderOne.store, orderOne.kot.kotId, { permissionAdapter: chef })
  assert.equal(declined.ok, true, declined.error)
  assert.equal(statuses(declined.store, orderOne.order.orderId).isActiveRecord, false)
  assert.deepEqual(declined.store.ordersById[orderOne.order.orderId].submittedSnapshot, orderOne.order.submittedSnapshot)
  assert.equal(listOrderHistory(declined.store, { permissionAdapter: waiter, statusFilter: 'declined' }).length, 1)
  const orderTwo = place(waiter)
  const billingAdapter = createDemoPreviewBillingAdapter()
  const billed = billOrder(orderTwo.store, orderTwo.order.orderId, billingAdapter)
  const paid = executeSettlementIntent(billed.store, { billId: billed.bill.billId, billingAdapter, permissionAdapter: cashier })
  assert.equal(paid.ok, true, paid.error)
  assert.equal(statuses(paid.store, orderTwo.order.orderId).isActiveRecord, true)
  const result = declineKitchenOrder(paid.store, orderTwo.kot.kotId, { permissionAdapter: chef })
  assert.equal(result.ok, true, result.error)
  assert.equal(statuses(result.store, orderTwo.order.orderId).isActiveRecord, true)
  assert.equal(statuses(result.store, orderTwo.order.orderId).kitchen.id, KOT_STATUSES.DECLINED)
  assert.equal(result.store.billsById[billed.bill.billId].status, 'settled')
  assert.equal(listOrderHistory(result.store, { permissionAdapter: cashier, statusFilter: 'declined' }).length, 1)
})

test('preview room charge persists and completion still requires delivery', (context) => {
  setup(context)
  const { store, order, kot } = place(waiter, SERVICE_TYPES.ROOM_SERVICE)
  const billingAdapter = createDemoPreviewBillingAdapter()
  const billed = billOrder(store, order.orderId, billingAdapter)
  const result = executeSettlementIntent(billed.store, { billId: billed.bill.billId, billingAdapter, permissionAdapter: cashier, settlementMethod: 'room-charge' })
  assert.equal(result.ok, true, result.error)
  const persisted = loadOrderSessionStore().store
  assert.equal(orderPaymentLabel(persisted.billsById[billed.bill.billId]), 'Charged to Room')
  assert.equal(statuses(persisted, order.orderId).isActiveRecord, true)
  const cooking = next(persisted, kot.kotId, KOT_STATUSES.PREPARING, chef)
  const ready = next(cooking, kot.kotId, KOT_STATUSES.READY, chef)
  const delivered = next(ready, kot.kotId, KOT_STATUSES.FULFILLED, waiter)
  assert.equal(statuses(delivered, order.orderId).isActiveRecord, false)
  assert.equal(listOrderHistory(delivered, { permissionAdapter: waiter }).length, 1)
  assert.equal(delivered.sessionsById[order.sessionId].status, 'active')
})

test('room charge requires host support and a matching confirmation', (context) => {
  setup(context)
  const { store, order } = place(waiter, SERVICE_TYPES.ROOM_SERVICE)
  const billed = billOrder(store, order.orderId, createDemoPreviewBillingAdapter())
  const billId = billed.bill.billId
  const unavailable = createBillingHandoffAdapter({ generateBill: () => ({ ok: true, billId }) })
  assert.equal(executeSettlementIntent(billed.store, { billId, billingAdapter: unavailable, permissionAdapter: cashier, settlementMethod: 'room-charge' }).ok, false)

  const adapter = createBillingHandoffAdapter({
    generateBill: () => ({ ok: true, billId }),
    chargeRoom: () => ({ ok: true, roomChargeReference: 'test-confirmation', roomId: 'other-room', stayRef: 'other-stay' }),
  })
  const cleanStore = { ...billed.store, billsById: { [billId]: { ...billed.bill, destination: {
    ...billed.bill.destination, isMockStayRef: false,
  } } } }
  const result = executeSettlementIntent(cleanStore, { billId, billingAdapter: adapter, permissionAdapter: cashier, settlementMethod: 'room-charge' })
  assert.equal(result.ok, false)
  assert.equal(result.uncertainOutcome, true)
  assert.equal(result.store.billsById[billId].status, 'unsettled')
  assert.equal(executeSettlementIntent(cleanStore, { billId, billingAdapter: adapter, permissionAdapter: cashier, settlementMethod: 'payment' }).conflict, true)
})

test('detail routes restore their section and daily history respects the cutoff', () => {
  for (const view of [WORKSPACE_VIEWS.ACTIVE_ORDERS, WORKSPACE_VIEWS.HISTORY]) {
    assert.deepEqual(decodeWorkspaceLocation(encodeWorkspaceLocation(view, 'ord_one')), { view, orderId: 'ord_one' })
  }
  assert.equal(belongsToBusinessDay(new Date(2026, 11, 13, 22), new Date(2026, 11, 14, 3), 240), true)
  assert.equal(belongsToBusinessDay(new Date(2026, 11, 13, 22), new Date(2026, 11, 14, 4), 240), false)
})
