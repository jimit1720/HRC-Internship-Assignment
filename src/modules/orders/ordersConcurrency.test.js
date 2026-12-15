import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers'
import {
  cancelOrder,
  createDraftOrder,
  loadOrderSessionStore,
  ORDER_SESSION_STORAGE_KEYS,
  sameOrderRecord,
  sameOrderStoreSnapshot,
} from '../../services/orderSessionService.js'
import { executeBillingIntent, settleOrderBill } from '../../services/orderBillingContract.js'
import { createDemoPreviewPermissionAdapter } from '../../services/ordersPermissionAdapter.js'
import { SERVICE_TYPES } from '../../services/serviceSelectionService.js'
import {
  ORDERS_WRITE_LOCK_ERROR,
  STALE_ORDERS_ERROR,
  withOrdersWriteLock,
} from '../../services/ordersWriteLock.js'

// The queue and storage guards run here. The production Chrome replay exercises
// actual IndexedDB transaction scheduling across separate browser tabs.
function browserFixture(context) {
  const storage = new Map()
  let failOpen = false
  const localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  }
  const indexedDB = {
    open() {
      const request = {
        result: {
          close() {},
          transaction(_store, mode) {
            assert.equal(mode, 'readwrite')
            const transaction = {
              objectStore() {
                return {
                  get() {
                    const acquire = {}
                    setImmediate(() => {
                      acquire.onsuccess()
                      transaction.oncomplete()
                    })
                    return acquire
                  },
                }
              },
            }
            return transaction
          },
        },
      }
      setImmediate(() => {
        if (failOpen) request.onerror()
        else request.onsuccess()
      })
      return request
    },
  }
  for (const [name, value] of Object.entries({ document: {}, window: { localStorage }, indexedDB })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    context.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else delete globalThis[name]
    })
  }
  return { storage, failLock: () => { failOpen = true } }
}

const permissionAdapter = createDemoPreviewPermissionAdapter()
const createTakeaway = (store, customerName) => createDraftOrder(store, {
  detailsInput: { customerName, pickupPreference: 'asap' },
  permissionAdapter,
  serviceType: SERVICE_TYPES.TAKEAWAY,
})

test('serializing independent order creations preserves both orders, sessions and pickup tokens', async (context) => {
  browserFixture(context)
  const create = (name) => withOrdersWriteLock(() => createTakeaway(loadOrderSessionStore().store, name))
  const [first, second] = await Promise.all([create('First'), create('Second')])
  assert.equal(first.ok, true, first.error)
  assert.equal(second.ok, true, second.error)
  const refreshed = loadOrderSessionStore().store
  assert.deepEqual(Object.values(refreshed.ordersById).map(({ serviceDetails }) => serviceDetails.customerName), ['First', 'Second'])
  assert.equal(Object.keys(refreshed.sessionsById).length, 2)
  assert.notEqual(first.order.serviceDetails.takeawayToken, second.order.serviceDetails.takeawayToken)
  assert.notEqual(first.order.orderNumber, second.order.orderNumber)
  assert.equal(sameOrderRecord(first.store, refreshed, first.order.orderId), true)
})

test('a stale store cannot overwrite newer orders or same-record cancellation history', async (context) => {
  const { storage } = browserFixture(context)
  const initial = loadOrderSessionStore().store
  const created = await withOrdersWriteLock(() => createTakeaway(initial, 'First'))
  const updated = await withOrdersWriteLock(() => cancelOrder(loadOrderSessionStore().store,
    created.order.orderId, { permissionAdapter }))
  assert.equal(updated.ok, true, updated.error)
  const persisted = storage.get(ORDER_SESSION_STORAGE_KEYS.STORE)
  const stale = await withOrdersWriteLock(() => createTakeaway(created.store, 'Stale tab'))
  assert.equal(stale.ok, false)
  assert.equal(stale.error, STALE_ORDERS_ERROR)
  assert.equal(storage.get(ORDER_SESSION_STORAGE_KEYS.STORE), persisted)
  const current = loadOrderSessionStore().store
  assert.equal(current.ordersById[created.order.orderId].cancellationType, 'draft-discard')
  assert.equal(sameOrderStoreSnapshot(current, updated.store), true)
  assert.equal(sameOrderRecord(current, created.store, created.order.orderId), false)
})

test('a stale billing action cannot change intent storage or invoke an adapter', async (context) => {
  const { storage } = browserFixture(context)
  const stale = loadOrderSessionStore().store
  const fresh = await withOrdersWriteLock(() => createTakeaway(stale, 'First'))
  const failIfCalled = () => assert.fail('the adapter was called for a stale snapshot')
  const billingAdapter = { isConnected: true, generateBill: failIfCalled, settleBill: failIfCalled }
  const errors = await withOrdersWriteLock(() => [
    executeBillingIntent(stale, { sessionId: fresh.order.sessionId, orderIds: [fresh.order.orderId], billingAdapter, permissionAdapter }).error,
    settleOrderBill(stale, { billId: 'test', billingAdapter, permissionAdapter }).error,
  ])
  assert.deepEqual(errors, [STALE_ORDERS_ERROR, STALE_ORDERS_ERROR])
  assert.equal(storage.has(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS), false)
})

test('browser mutations fail closed without the lock or when storage coordination is unavailable', async (context) => {
  const { storage, failLock } = browserFixture(context)
  const initial = loadOrderSessionStore().store
  assert.equal(createTakeaway(initial, 'Unlocked').error, ORDERS_WRITE_LOCK_ERROR)
  failLock()
  await assert.rejects(withOrdersWriteLock(() => assert.fail('failed lock allowed a write')))
  assert.equal(storage.size, 0)
})
