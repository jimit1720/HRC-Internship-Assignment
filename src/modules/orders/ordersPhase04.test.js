import assert from 'node:assert/strict'
import { test } from 'node:test'
import menu from '../../data/menuItems.seed.json' with { type: 'json' }
import {
  addItemToOrderCart, confirmDraftOrderToKitchen, createDraftOrder, createEmptyOrderSessionStore,
  loadOrderSessionStore, updatePreviewTableOccupancy,
} from '../../services/orderSessionService.js'
import {
  createBillingHandoffAdapter, executeSettlementIntent,
} from '../../services/orderBillingContract.js'
import { createDemoPreviewTableCatalogAdapter, SERVICE_TYPES as S } from '../../services/serviceSelectionService.js'
import { TABLE_STATUS } from '../../services/tableOccupancy.js'
import { canPayForTakeawayAtPlacement, payForPlacedTakeaway } from './orderPlacement.js'
import { createPreviewRolePermissions, WORKSPACE_VIEWS as W, workspacePlacementView } from './ordersWorkspace.js'

const waiter = createPreviewRolePermissions('waiter')
const cashier = createPreviewRolePermissions('cashier')
const tableCatalog = createDemoPreviewTableCatalogAdapter()
const tableId = 'mock-table-01'
const paneer = menu.find(({ id }) => id === 'menu-str-01')

function setup(context) {
  const storage = new Map()
  globalThis.window = { localStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  } }
  context.after(() => { delete globalThis.window })
  return createEmptyOrderSessionStore()
}

function create(store, serviceType, detailsInput, tableSessionId) {
  const result = createDraftOrder(store, {
    serviceType, detailsInput, tableSessionId, tableCatalog, requireExplicitTableSession: true,
    permissionAdapter: waiter,
  })
  if (!result.ok) return result
  return addItemToOrderCart(result.store, result.order.orderId, paneer, 1, { permissionAdapter: waiter })
}

function submit(draft, store = draft.store, idempotencyKey = 'placement') {
  return confirmDraftOrderToKitchen(store, draft.order.orderId, {
    catalogItems: menu, generalInstructions: 'Serve together', permissionAdapter: waiter, idempotencyKey,
  })
}

test('eligible table rounds preserve a shared session, independent KOTs and prior-party isolation', (context) => {
  const first = create(setup(context), S.DINE_IN, { tableId, guestCount: 2 })
  assert.ok(first.ok, first.error)
  const placed = submit(first)
  assert.ok(placed.ok, placed.error)

  const wrongTarget = create(placed.store, S.DINE_IN, { tableId }, 'stale-session')
  assert.equal(wrongTarget.ok, false)
  const round = create(placed.store, S.DINE_IN, { tableId }, first.order.sessionId)
  assert.ok(round.ok, round.error)
  assert.equal(round.order.sessionId, first.order.sessionId)
  const next = submit(round)
  assert.ok(next.ok, next.error)
  assert.notEqual(next.kot.kotId, placed.kot.kotId)
  assert.equal(next.store.sessionsById[first.order.sessionId].orderIds.length, 2)

  const pending = create(next.store, S.DINE_IN, { tableId }, first.order.sessionId)
  assert.ok(pending.ok, pending.error)
  const cleaning = updatePreviewTableOccupancy(pending.store, tableCatalog, {
    tableId, status: TABLE_STATUS.CLEANING,
  }, waiter)
  assert.ok(cleaning.ok, cleaning.error)
  assert.equal(submit(pending, cleaning.store).ok, false)
  assert.equal(create(cleaning.store, S.DINE_IN, { tableId }, first.order.sessionId).ok, false)
  assert.deepEqual(cleaning.store.ordersById[first.order.orderId].submittedSnapshot, placed.order.submittedSnapshot)
})

test('standalone takeaways allocate fresh tokens and replay cannot create another KOT', (context) => {
  const first = create(setup(context), S.TAKEAWAY, {})
  assert.ok(first.ok, first.error)
  const placed = submit(first)
  assert.ok(placed.ok, placed.error)
  const reopened = loadOrderSessionStore().store
  assert.equal(submit(first, reopened, 'fresh-click').duplicatePrevented, true)
  assert.equal(submit(first, reopened).idempotentReplay, true)
  const newOrder = create(reopened, S.TAKEAWAY, { takeawayToken: first.order.serviceDetails.takeawayToken })
  assert.ok(newOrder.ok, newOrder.error)
  assert.notEqual(newOrder.order.serviceDetails.takeawayToken, first.order.serviceDetails.takeawayToken)
  assert.notEqual(newOrder.order.sessionId, first.order.sessionId)
  assert.equal(Object.keys(newOrder.store.kotsById).length, 1)
})

test('prepayment requires both permissions and a settlement callback and preserves kitchen state', (context) => {
  const placed = submit(create(setup(context), S.TAKEAWAY, {}))
  assert.ok(placed.ok, placed.error)
  let generateCalls = 0
  let settleCalls = 0
  function generateBill() {
    generateCalls += 1
    return { ok: true, billId: 'takeaway-bill' }
  }
  const billing = createBillingHandoffAdapter({
    generateBill,
    settleBill() {
      settleCalls += 1
      return { ok: true, settlementReference: 'cashier-confirmation' }
    },
  })
  assert.equal(canPayForTakeawayAtPlacement(placed.store, placed.order, billing, waiter), false)
  assert.equal(payForPlacedTakeaway(placed.store, placed.order, billing, waiter).ok, false)
  assert.equal(payForPlacedTakeaway(placed.store, placed.order, createBillingHandoffAdapter({ generateBill }), cashier).ok, false)
  assert.equal(generateCalls, 0)
  const paid = payForPlacedTakeaway(placed.store, placed.order, billing, cashier)
  assert.equal(paid.ok, true)
  assert.equal(generateCalls, 1)
  assert.equal(settleCalls, 1)
  assert.equal(Object.values(paid.store.billsById)[0].status, 'settled')
  assert.deepEqual(paid.store.kotsById, placed.store.kotsById)
  assert.deepEqual(paid.store.ordersById[placed.order.orderId].submittedSnapshot, placed.order.submittedSnapshot)
})

test('uncertain placement payment preserves the bill and supports the original settlement retry', (context) => {
  const placed = submit(create(setup(context), S.TAKEAWAY, {}))
  assert.ok(placed.ok, placed.error)
  const keys = []
  const billing = createBillingHandoffAdapter({
    generateBill: () => ({ ok: true, billId: 'pending-payment' }),
    settleBill(payload) {
      keys.push(payload.idempotencyKey)
      return keys.length === 1 ? { ok: false, uncertain: true } : { ok: true, settlementReference: 'confirmed' }
    },
  })
  const failed = payForPlacedTakeaway(placed.store, placed.order, billing, cashier)
  assert.equal(failed.ok, false)
  const bill = Object.values(failed.store.billsById)[0]
  assert.equal(bill.status, 'unsettled')
  assert.deepEqual(loadOrderSessionStore().store.kotsById, placed.store.kotsById)
  const retry = executeSettlementIntent(failed.store, { billId: bill.billId, billingAdapter: billing, permissionAdapter: cashier })
  assert.ok(retry.ok, retry.error)
  assert.equal(keys.length, 2)
  assert.equal(keys[0], keys[1])
})

test('staff return to the authorized landing view after placement', () => {
  for (const role of ['admin', 'manager', 'cashier']) {
    assert.equal(workspacePlacementView(createPreviewRolePermissions(role), role), W.DASHBOARD)
  }
  assert.equal(workspacePlacementView(waiter, 'waiter'), W.SERVICE_SELECTION)
  assert.equal(workspacePlacementView(cashier, 'Waiter'), W.SERVICE_SELECTION)
})
