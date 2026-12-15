import assert from 'node:assert/strict'
import { test } from 'node:test'
import menu from '../../data/menuItems.seed.json' with { type: 'json' }
import {
  addItemToOrderCart, advanceKotStatus, amendConfirmedOrderService, closeServiceSession, confirmDraftOrderToKitchen, createDraftOrder,
  createEmptyOrderSessionStore, createNewOrderInSession, formatStaffOrderNumber, getSessionInspectionDetail,
  KOT_STATUSES, loadOrderSessionStore, updateDraftOrderService,
  updatePreviewTableOccupancy,
} from '../../services/orderSessionService.js'
import {
  createBillingHandoffAdapter, createDemoPreviewBillingAdapter, executeBillingIntent, executeSettlementIntent,
} from '../../services/orderBillingContract.js'
import { createOrdersHostAdapters } from '../../services/ordersHostContract.js'
import { createOrdersPermissionAdapter, ORDERS_PERMISSIONS as P } from '../../services/ordersPermissionAdapter.js'
import { createDemoPreviewTableCatalogAdapter, SERVICE_TYPES } from '../../services/serviceSelectionService.js'
import { getTableOccupancy, TABLE_STATUS as STATUS } from '../../services/tableOccupancy.js'
import { selectOrdersDashboard } from './ordersDashboard.js'
import { selectCompactActiveOrders } from './compactOrders.js'
import {
  canOpenWorkspaceView, createPreviewRolePermissions, decodeWorkspaceLocation, encodeWorkspaceLocation, WORKSPACE_VIEWS as W,
} from './ordersWorkspace.js'
import { selectWorkspaceTables } from './tableWorkspace.js'

const waiter = createPreviewRolePermissions('waiter')
const cashier = createPreviewRolePermissions('cashier')
const chef = createPreviewRolePermissions('chef')
const catalog = createDemoPreviewTableCatalogAdapter()
const billingAdapter = createDemoPreviewBillingAdapter()
const tableId = 'mock-table-01'

test('guest changes persist with the current session and respect capacity without rewriting submitted orders', (context) => {
  const placed = place(create(setup(context), 'mock-table-02'))
  const id = placed.order.sessionId
  const admin = createPreviewRolePermissions('admin')
  const update = (guestCount) => updatePreviewTableOccupancy(placed.store, catalog,
    { tableId: 'mock-table-02', guestCount, status: STATUS.OCCUPIED }, admin)
  assert.match(update(5).error, /seating capacity/i)
  assert.match(update(1.5).error, /seating capacity/i)
  const changed = update(3)
  assert.equal(changed.ok, true, changed.error)
  const reload = loadOrderSessionStore().store
  assert.equal(getTableOccupancy(reload, 'mock-table-02').sessionId, id)
  assert.equal(getTableOccupancy(reload, 'mock-table-02').guestCount, 3)
  assert.equal(reload.sessionsById[id].destination.guestCount, 3)
  assert.deepEqual(reload.ordersById[placed.order.orderId].submittedSnapshot, placed.order.submittedSnapshot)
  const round = createNewOrderInSession(reload, id, { permissionAdapter: waiter })
  assert.equal(round.order.serviceDetails.guestCount, 3)
})

test('session inspection reports drafts, unfinished orders and unresolved billing to an administrator', (context) => {
  const placed = place(create(setup(context), 'mock-table-02'))
  const sessionId = placed.order.sessionId
  const permissionAdapter = createPreviewRolePermissions('admin')
  const draft = createNewOrderInSession(placed.store, sessionId, { permissionAdapter })
  const inspect = () => getSessionInspectionDetail(draft.store, sessionId, { permissionAdapter }).detail
  assert.match(inspect().closeBlockReasons.join(' '), /complete or discard the unsubmitted order/i)
  assert.match(inspect().closeBlockReasons.join(' '), /bill and settle/i)
  assert.match(inspect().closeBlockReasons.join(' '), /finish preparing/i)
  const options = { sessionId, permissionAdapter }
  const request = executeBillingIntent(draft.store, {
    ...options,
    billingAdapter: createBillingHandoffAdapter({ mode: 'integrated', generateBill: () => ({ ok: false, uncertain: true }) }),
  })
  assert.equal(request.uncertainOutcome, true, request.error)
  assert.match(inspect().closeBlockReasons.join(' '), /billing request is unresolved/i)
  const blocked = closeServiceSession(draft.store, sessionId, { permissionAdapter })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.store, draft.store)
  assert.match(blocked.reasons.join(' '), /retry it or reconcile/i)
})

test('short order display is unique across digit boundaries and Active Orders accepts both references', (context) => {
  const numbers = ['ORD-0005', 'ORD-0100', 'ORD-0999', 'ORD-1000', 'ORD-10000', 'ORD-90071992547409931']
  const displayed = numbers.map(formatStaffOrderNumber)
  assert.deepEqual(displayed, ['#005', '#100', '#999', '#1000', '#10000', '#90071992547409931'])
  assert.equal(new Set(displayed).size, numbers.length)
  assert.equal(formatStaffOrderNumber('LEGACY-10'), 'LEGACY-10')
  const placed = place(create(setup(context)))
  for (const search of ['#001', 'ORD-0001']) {
    const rows = selectCompactActiveOrders(placed.store, { scope: 'all', service: 'all', search }, cashier.actorRef)
    assert.deepEqual(rows.map(({ order }) => order.orderId), [placed.order.orderId])
  }
})

function setup(context) {
  const storage = new Map()
  globalThis.window = { localStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  } }
  context.after(() => { delete globalThis.window })
  return createEmptyOrderSessionStore()
}

function change(store, status, guestCount, adapter = waiter) {
  return updatePreviewTableOccupancy(store, catalog, { tableId, status, guestCount }, adapter)
}

function create(store, id = tableId) {
  return createDraftOrder(store, {
    serviceType: SERVICE_TYPES.DINE_IN, tableCatalog: catalog, permissionAdapter: waiter,
    detailsInput: { tableId: id, guestCount: 2 },
  })
}

function place(draft) {
  assert.equal(draft.ok, true, draft.error)
  const id = draft.order.orderId
  const added = addItemToOrderCart(draft.store, id, menu.find(({ id }) => id === 'menu-str-01'), 1,
    { permissionAdapter: waiter })
  assert.equal(added.ok, true, added.error)
  const result = confirmDraftOrderToKitchen(added.store, id, { catalogItems: menu, permissionAdapter: waiter })
  assert.equal(result.ok, true, result.error)
  return result
}

test('floor staff can seat, clean, release and correct occupancy with persisted guest and server data', (context) => {
  const initial = setup(context)
  for (const role of ['admin', 'manager', 'cashier', 'waiter']) {
    assert.equal(change(initial, STATUS.OCCUPIED, 2, createPreviewRolePermissions(role)).ok, true)
  }
  assert.equal(change(initial, STATUS.OCCUPIED, 3).ok, false)
  const seated = change(initial, STATUS.OCCUPIED, 2)
  assert.deepEqual(getTableOccupancy(loadOrderSessionStore().store, tableId), {
    status: STATUS.OCCUPIED, guestCount: 2, serverName: waiter.actorLabel, sessionId: '',
  })
  const corrected = change(seated.store, STATUS.OCCUPIED, 1, cashier)
  assert.equal(getTableOccupancy(corrected.store, tableId).serverName, waiter.actorLabel)
  const cleaning = change(corrected.store, STATUS.CLEANING)
  assert.deepEqual(getTableOccupancy(cleaning.store, tableId), { status: STATUS.CLEANING })
  const released = change(cleaning.store, STATUS.AVAILABLE)
  assert.equal(released.ok, true, released.error)
  assert.deepEqual(getTableOccupancy(loadOrderSessionStore().store, tableId), { status: STATUS.AVAILABLE })
  assert.deepEqual(released.store.sessionsById, {})
})

test('preview mutations reject kitchen, read-only and integrated actors and the host has no demo tables', (context) => {
  const store = setup(context)
  const host = createOrdersPermissionAdapter({ grants: { [P.MANAGE_OCCUPANCY]: true, [P.VIEW_TABLES]: true } })
  for (const actor of [chef, host, undefined, createOrdersPermissionAdapter({ mode: 'preview', grants: { [P.VIEW_TABLES]: true } })]) {
    const result = updatePreviewTableOccupancy(store, catalog, { tableId, status: STATUS.OCCUPIED, guestCount: 1 }, actor)
    assert.equal(result.ok, false)
    assert.equal(result.store, store)
  }
  const integrated = createOrdersHostAdapters({ mode: 'integrated', tableAdapter: catalog })
  assert.deepEqual(integrated.tableAdapter.list().items, [])
  const integratedRows = selectWorkspaceTables(catalog.list(), store, { showSessions: true, previewOccupancy: false })
  assert.ok(integratedRows.every(({ status, occupancy }) => !status && !occupancy))
})

test('new table orders auto-seat and explicit additional rounds stay with the same party', (context) => {
  const placed = place(create(setup(context)))
  const { sessionId } = placed.order
  const occupancy = getTableOccupancy(loadOrderSessionStore().store, tableId)
  assert.equal(occupancy.sessionId, sessionId)
  assert.equal(occupancy.status, STATUS.OCCUPIED)
  assert.match(create(placed.store).error, /open dining session/i)
  const round = createNewOrderInSession(placed.store, sessionId, { permissionAdapter: waiter })
  assert.equal(round.ok, true, round.error)
  assert.equal(round.order.sessionId, sessionId)
  assert.deepEqual(round.store.sessionsById[sessionId].orderIds, [placed.order.orderId, round.order.orderId])
  const movedDraft = create(round.store, 'mock-table-02')
  const merge = updateDraftOrderService(movedDraft.store, movedDraft.order.orderId, {
    serviceType: SERVICE_TYPES.DINE_IN, tableCatalog: catalog, permissionAdapter: waiter,
    detailsInput: { tableId, guestCount: 2 },
  })
  assert.equal(merge.ok, false)
})

test('turnover preserves unpaid financial records and blocks reuse until the earlier session is reconciled', (context) => {
  const { store, order, kot } = place(create(setup(context)))
  const billed = executeBillingIntent(store, { orderIds: [order.orderId], billingAdapter, permissionAdapter: cashier })
  assert.equal(billed.ok, true, billed.error)
  const cleaning = change(billed.store, STATUS.CLEANING)
  const released = change(cleaning.store, STATUS.AVAILABLE)
  const reseated = change(released.store, STATUS.OCCUPIED, 1)
  assert.equal(reseated.ok, true, reseated.error)
  assert.deepEqual(reseated.store.billsById, billed.store.billsById)
  assert.deepEqual(reseated.store.ordersById, billed.store.ordersById)
  assert.deepEqual(reseated.store.sessionsById, billed.store.sessionsById)
  const reloaded = loadOrderSessionStore().store
  assert.equal(create(reloaded).ok, false)
  assert.equal(createNewOrderInSession(reloaded, order.sessionId, { permissionAdapter: waiter }).ok, false)
  assert.equal(closeServiceSession(reloaded, order.sessionId, { permissionAdapter: waiter }).ok, false)
  const paid = executeSettlementIntent(reloaded, { billId: billed.bill.billId, billingAdapter, permissionAdapter: cashier })
  assert.equal(paid.ok, true, paid.error)
  assert.deepEqual(getTableOccupancy(paid.store, tableId), getTableOccupancy(reloaded, tableId))
  const cooking = advanceKotStatus(paid.store, kot.kotId, KOT_STATUSES.PREPARING, { permissionAdapter: chef })
  const ready = advanceKotStatus(cooking.store, kot.kotId, KOT_STATUSES.READY, { permissionAdapter: chef })
  const served = advanceKotStatus(ready.store, kot.kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: waiter })
  const closed = closeServiceSession(served.store, order.sessionId, { permissionAdapter: waiter })
  assert.equal(closed.ok, true, closed.error)
  const nextParty = create(closed.store)
  assert.equal(nextParty.ok, true, nextParty.error)
  assert.notEqual(nextParty.order.sessionId, order.sessionId)
  assert.equal(nextParty.store.billsById[billed.bill.billId].status, 'settled')
  assert.equal(nextParty.store.ordersById[order.orderId].sessionId, order.sessionId)
})

test('legacy open sessions require an explicit round and do not acquire occupancy until selected', (context) => {
  const legacy = createDraftOrder(setup(context), {
    serviceType: SERVICE_TYPES.DINE_IN, tableCatalog: catalog,
    detailsInput: { tableId, guestCount: 2 },
    permissionAdapter: createOrdersPermissionAdapter({ grants: { [P.CREATE_ORDERS]: true } }),
  })
  assert.equal(legacy.ok, true, legacy.error)
  const { store, order } = place(legacy)
  assert.equal(getTableOccupancy(store, tableId), null)
  assert.equal(create(store).ok, false)
  const resumed = createNewOrderInSession(store, order.sessionId, { permissionAdapter: waiter })
  assert.equal(resumed.ok, true, resumed.error)
  assert.equal(getTableOccupancy(resumed.store, tableId).sessionId, order.sessionId)
})

test('dashboard records correct chart counts, splits settlements and handles empty data', () => {
  const now = new Date(2026, 11, 15, 12, 0)
  const early = new Date(2026, 11, 15, 6, 31).toISOString()
  const older = new Date(2026, 11, 15, 6, 29).toISOString()
  const snapshot = { subtotalPaise: 50000 }
  const data = selectOrdersDashboard({
    ordersById: {
      first: { confirmedAt: older, submittedSnapshot: snapshot },
      second: { confirmedAt: early, submittedSnapshot: snapshot, kotId: 'ready' },
      draft: { status: 'draft' },
    },
    billsById: {
      normal: { status: 'settled', settledAt: early },
      room: { status: 'settled', settledAt: early, settlementMethod: 'room-charge' },
      unpaid: { status: 'unsettled', settledAt: early },
      old: { status: 'settled', settledAt: older },
    },
    sessionsById: { dining: { status: 'active', serviceType: SERVICE_TYPES.DINE_IN } },
    kotsById: { ready: { status: KOT_STATUSES.READY }, cooking: { status: KOT_STATUSES.PREPARING } },
  }, [{ status: STATUS.CLEANING }, { status: STATUS.OCCUPIED }], { now, cutoffMinutes: 390, showKitchen: true })
  assert.equal(data.submitted, 1)
  assert.equal(data.subtotalPaise, 50000)
  assert.deepEqual(data.bars[0], { time: '06:30', count: 1 })
  assert.equal(data.paid, 1)
  assert.equal(data.charged, 1)
  assert.equal(data.openDining, 1)
  assert.equal(data.occupancy.Cleaning, 1)
  assert.equal(data.kitchen['Ready for fulfillment'], 1)
  assert.equal(data.recent[0].progress, 'Ready')
  const empty = selectOrdersDashboard(null, [], { now })
  assert.deepEqual(empty.recent, [])
  assert.ok(empty.bars.every(({ count }) => count === 0))
  assert.equal(empty.tableCount, 0)
})

test('dashboard grants and table route state remain scoped to authorized users', () => {
  for (const role of ['waiter', 'chef', 'cashier', 'manager', 'admin']) {
    assert.equal(canOpenWorkspaceView(createPreviewRolePermissions(role), W.DASHBOARD), !['waiter', 'chef'].includes(role))
  }
  const incompleteHost = createOrdersPermissionAdapter({ grants: { [P.VIEW_DASHBOARD]: true } })
  assert.equal(canOpenWorkspaceView(incompleteHost, W.DASHBOARD), false)
  const url = encodeWorkspaceLocation(W.TABLES, 'table/café', STATUS.OCCUPIED)
  assert.deepEqual(decodeWorkspaceLocation(url), { view: W.TABLES, orderId: 'table/café', tableFilter: STATUS.OCCUPIED })
  assert.deepEqual(decodeWorkspaceLocation('tables/all/%XY'), { view: W.TABLES, orderId: null })
})

test('moving a confirmed party preserves the session and transfers its physical occupancy', (context) => {
  const placed = place(create(setup(context)))
  const target = 'mock-table-02'
  const move = (store) => amendConfirmedOrderService(store, {
    orderId: placed.order.orderId, amendmentMode: 'whole-session-table-move',
    detailsInput: { tableId: target, guestCount: 2 }, confirmWholeSessionTransfer: true,
    reason: 'Guest request', tableCatalog: catalog, permissionAdapter: cashier,
  })
  const occupiedTarget = updatePreviewTableOccupancy(placed.store, catalog,
    { tableId: target, status: STATUS.OCCUPIED, guestCount: 2 }, cashier)
  assert.match(move(occupiedTarget.store).error, /marked Available/)
  const moved = move(placed.store)
  assert.equal(moved.ok, true, moved.error)
  assert.equal(moved.order.sessionId, placed.order.sessionId)
  assert.equal(moved.kot.kotId, placed.kot.kotId)
  assert.equal(getTableOccupancy(moved.store, tableId).status, STATUS.CLEANING)
  assert.equal(getTableOccupancy(moved.store, target).serverName, waiter.actorLabel)
  assert.equal(getTableOccupancy(moved.store, target).sessionId, placed.order.sessionId)
})
