import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import {
  BILLING_INTENT_SCHEMA_VERSION,
  BILLING_INTENT_STATUSES,
  createBillingHandoffAdapter,
  createDemoPreviewBillingAdapter,
  executeBillingIntent,
  executeSettlementIntent,
  loadBillingIntentStore,
  reconcileBillingIntentsWithStore,
} from '../../services/orderBillingContract.js'
import {
  ORDER_SESSION_STORAGE_KEYS,
  amendConfirmedOrderService,
  addItemToOrderCart,
  cancelOrder,
  confirmDraftOrderToKitchen,
  createDraftOrder,
  createEmptyOrderSessionStore,
  loadOrderSessionStore,
  resetOrderSessionStore,
} from '../../services/orderSessionService.js'
import {
  createDemoPreviewPermissionAdapter,
  createOrdersPermissionAdapter,
  ORDERS_PERMISSIONS,
  ORDERS_RUNTIME_MODES,
} from '../../services/ordersPermissionAdapter.js'
import {
  createDemoPreviewRoomCatalogAdapter,
  createDemoPreviewTableCatalogAdapter,
  SERVICE_TYPES,
} from '../../services/serviceSelectionService.js'
import menuItemsSeed from '../../data/menuItems.seed.json' with { type: 'json' }

function createMockLocalStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      map.set(key, String(value))
    },
    removeItem(key) {
      map.delete(key)
    },
    clear() {
      map.clear()
    },
  }
}

describe('Task 014 (ORD-014-01) empty-string storage corruption, recovery & billing fail-closed regression', () => {
  const tableCatalog = createDemoPreviewTableCatalogAdapter()
  const roomCatalog = createDemoPreviewRoomCatalogAdapter()
  const previewAuth = createDemoPreviewPermissionAdapter()
  const recoverAuth = createOrdersPermissionAdapter({
    mode: ORDERS_RUNTIME_MODES.INTEGRATED,
    grants: { [ORDERS_PERMISSIONS.RECOVER_STORAGE]: true },
  })
  const fullStaffAuth = createOrdersPermissionAdapter({
    mode: ORDERS_RUNTIME_MODES.INTEGRATED,
    grants: {
      [ORDERS_PERMISSIONS.VIEW_ORDERS]: true,
      [ORDERS_PERMISSIONS.CREATE_ORDERS]: true,
      [ORDERS_PERMISSIONS.MODIFY_ORDERS]: true,
      [ORDERS_PERMISSIONS.CONFIRM_ORDERS]: true,
      [ORDERS_PERMISSIONS.CANCEL_ORDERS]: true,
      [ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE]: true,
      [ORDERS_PERMISSIONS.REQUEST_BILLING]: true,
      [ORDERS_PERMISSIONS.SETTLE_BILLING]: true,
      [ORDERS_PERMISSIONS.RECOVER_STORAGE]: true,
    },
  })

  let viteServer
  let OrdersPage

  before(async () => {
    viteServer = await createServer({
      server: { middlewareMode: true },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true },
    })
    OrdersPage = (await viteServer.ssrLoadModule('/src/modules/orders/OrdersPage.jsx')).default
  })

  after(async () => {
    delete globalThis.window
    if (viteServer) {
      await viteServer.close()
    }
  })

  it('treats null as absent and empty/whitespace strings as corrupted in loadOrderSessionStore without overwriting storage', () => {
    const absentStorage = createMockLocalStorage()
    globalThis.window = { localStorage: absentStorage }
    const absent = loadOrderSessionStore()
    assert.equal(absent.ok, true)
    assert.equal(absent.corrupted, false)
    assert.equal(absentStorage.getItem(ORDER_SESSION_STORAGE_KEYS.STORE), null)

    for (const emptyRaw of ['', '   ']) {
      const storage = createMockLocalStorage({
        [ORDER_SESSION_STORAGE_KEYS.STORE]: emptyRaw,
      })
      globalThis.window = { localStorage: storage }
      const loaded = loadOrderSessionStore()
      assert.equal(loaded.ok, false)
      assert.equal(loaded.corrupted, true)
      assert.match(loaded.error, /corrupted/i)
      assert.equal(storage.getItem(ORDER_SESSION_STORAGE_KEYS.STORE), emptyRaw)
    }
  })

  it('treats null as absent and empty/whitespace strings as corrupted in loadBillingIntentStore and fails closed across billing/order mutations', () => {
    const absentStorage = createMockLocalStorage()
    globalThis.window = { localStorage: absentStorage }
    const absentIntents = loadBillingIntentStore()
    assert.equal(absentIntents.ok, true)
    assert.equal(absentIntents.corrupted, false)
    assert.equal(absentIntents.unreadable, false)
    assert.deepEqual(absentIntents.store.intentsByKey, {})

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    let store = createEmptyOrderSessionStore()
    const created = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: fullStaffAuth,
    })
    store = addItemToOrderCart(created.store, created.order.orderId, paneer, 1, {
      permissionAdapter: fullStaffAuth,
    }).store
    const confirmed = confirmDraftOrderToKitchen(store, created.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: fullStaffAuth,
    })
    store = confirmed.store

    let adapterCalls = 0
    const countingAdapter = createBillingHandoffAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      generateBill: () => {
        adapterCalls += 1
        return { ok: true, externalBillId: 'EXT-SHOULD-NOT-RUN' }
      },
      settleBill: () => {
        adapterCalls += 1
        return { ok: true }
      },
    })

    for (const emptyRaw of ['', '  \n ']) {
      const storage = createMockLocalStorage({
        [ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS]: emptyRaw,
      })
      globalThis.window = { localStorage: storage }

      const loadedIntents = loadBillingIntentStore()
      assert.equal(loadedIntents.ok, false)
      assert.equal(loadedIntents.corrupted, true)
      assert.equal(loadedIntents.unreadable, false)
      assert.equal(loadedIntents.store, null)

      const reconciled = reconcileBillingIntentsWithStore(store)
      assert.equal(reconciled.ok, false)
      assert.equal(reconciled.corrupted, true)

      const billed = executeBillingIntent(store, {
        sessionId: created.order.sessionId,
        billingAdapter: countingAdapter,
        permissionAdapter: fullStaffAuth,
      })
      assert.equal(billed.ok, false)
      assert.equal(billed.storageError, true)
      assert.equal(adapterCalls, 0)

      const settled = executeSettlementIntent(store, {
        billId: 'bill_missing',
        billingAdapter: countingAdapter,
        permissionAdapter: fullStaffAuth,
      })
      assert.equal(settled.ok, false)
      assert.equal(settled.storageError, true)
      assert.equal(adapterCalls, 0)

      // inspectPersistedBillingIntents must also fail closed on empty-string intent storage
      const cancelled = cancelOrder(store, created.order.orderId, {
        reason: 'Guest changed mind',
        permissionAdapter: fullStaffAuth,
      })
      assert.equal(cancelled.ok, false)
      assert.match(cancelled.error, /corrupted|manual billing reconciliation/i)

      const amended = amendConfirmedOrderService(store, {
        orderId: created.order.orderId,
        amendmentMode: 'same_service_details',
        serviceType: SERVICE_TYPES.TAKEAWAY,
        detailsInput: { pickupPreference: 'asap' },
        reason: 'Guest requested pickup update',
        tableCatalog,
        roomCatalog,
        permissionAdapter: fullStaffAuth,
      })
      assert.equal(amended.ok, false)
      assert.match(amended.error, /corrupted|manual billing reconciliation/i)

      assert.equal(storage.getItem(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS), emptyRaw)
    }
  })

  it('handles storage recovery on empty-string STORE while preserving unresolved and rejected_clean billing intents', () => {
    const unresolvedPayload = JSON.stringify({
      version: BILLING_INTENT_SCHEMA_VERSION,
      intentsByKey: {
        bill_intent_pending_empty_store: {
          intentKey: 'bill_intent_pending_empty_store',
          kind: 'bill',
          sessionId: 'sess_1',
          billId: '',
          orderIds: ['ord_1'],
          orderNumbers: ['ORD-0001'],
          subtotalPaise: 22500,
          subtotalINR: 225,
          currency: 'INR',
          payloadIdentity: 'v2:pending',
          status: BILLING_INTENT_STATUSES.PENDING,
          externalBillId: '',
          externalBillNumber: '',
          lastError: 'In flight',
        },
      },
    })

    // Empty STORE + unresolved billing intent -> blocked and both keys preserved
    const blockedStorage = createMockLocalStorage({
      [ORDER_SESSION_STORAGE_KEYS.STORE]: '',
      [ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS]: unresolvedPayload,
    })
    globalThis.window = { localStorage: blockedStorage }
    const blockedByPending = resetOrderSessionStore({
      permissionAdapter: recoverAuth,
      confirmed: true,
    })
    assert.equal(blockedByPending.ok, false)
    assert.match(blockedByPending.error, /manual reconciliation/i)
    assert.equal(blockedStorage.getItem(ORDER_SESSION_STORAGE_KEYS.STORE), '')
    assert.equal(
      blockedStorage.getItem(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS),
      unresolvedPayload,
    )

    // Empty STORE + empty BILLING_INTENTS -> blocked and both keys preserved
    const bothEmptyStorage = createMockLocalStorage({
      [ORDER_SESSION_STORAGE_KEYS.STORE]: '',
      [ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS]: '',
    })
    globalThis.window = { localStorage: bothEmptyStorage }
    const blockedByEmptyIntents = resetOrderSessionStore({
      permissionAdapter: recoverAuth,
      confirmed: true,
    })
    assert.equal(blockedByEmptyIntents.ok, false)
    assert.match(blockedByEmptyIntents.error, /manual billing reconciliation/i)
    assert.equal(bothEmptyStorage.getItem(ORDER_SESSION_STORAGE_KEYS.STORE), '')
    assert.equal(bothEmptyStorage.getItem(ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS), '')

    // Empty STORE + clean rejected_clean intent -> authorized & confirmed reset succeeds, intent preserved
    const cleanPayload = JSON.stringify({
      version: BILLING_INTENT_SCHEMA_VERSION,
      intentsByKey: {
        bill_intent_clean_empty_store: {
          intentKey: 'bill_intent_clean_empty_store',
          kind: 'bill',
          sessionId: 'sess_1',
          billId: '',
          orderIds: ['ord_1'],
          orderNumbers: ['ORD-0001'],
          subtotalPaise: 22500,
          subtotalINR: 225,
          currency: 'INR',
          payloadIdentity: 'v2:clean',
          status: BILLING_INTENT_STATUSES.REJECTED_CLEAN,
          externalBillId: '',
          externalBillNumber: '',
          lastError: 'Cleanly rejected',
        },
      },
    })
    const recoverableStorage = createMockLocalStorage({
      [ORDER_SESSION_STORAGE_KEYS.STORE]: '',
      [ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS]: cleanPayload,
    })
    globalThis.window = { localStorage: recoverableStorage }
    assert.equal(resetOrderSessionStore({ permissionAdapter: recoverAuth }).ok, false)
    const recovered = resetOrderSessionStore({
      permissionAdapter: recoverAuth,
      confirmed: true,
    })
    assert.equal(recovered.ok, true, recovered.error)
    assert.equal(loadOrderSessionStore().ok, true)
    assert.equal(
      loadBillingIntentStore().store.intentsByKey.bill_intent_clean_empty_store.status,
      BILLING_INTENT_STATUSES.REJECTED_CLEAN,
    )
  })

  it('surfaces corrupted storage alert in OrdersPage SSR when POS store is empty string and enforces integrated fail-closed host mode', () => {
    const storage = createMockLocalStorage({
      [ORDER_SESSION_STORAGE_KEYS.STORE]: '',
      [ORDER_SESSION_STORAGE_KEYS.BILLING_INTENTS]: '',
    })
    globalThis.window = { localStorage: storage }

    const previewCorruptHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, {
        runtimeMode: ORDERS_RUNTIME_MODES.PREVIEW,
        permissionAdapter: previewAuth,
        billingAdapter: createDemoPreviewBillingAdapter(),
        tableAdapter: tableCatalog,
        roomAdapter: roomCatalog,
      }),
    )
    assert.equal(previewCorruptHtml.includes('Recover Corrupted Storage'), true)
    assert.equal(previewCorruptHtml.includes('corrupted'), true)

    // Integrated mode with no adapters fails closed without leaking preview data
    const integratedHtml = renderToStaticMarkup(React.createElement(OrdersPage))
    assert.equal(integratedHtml.includes('Permission Required'), true)
    assert.equal(integratedHtml.includes('Start New Order'), false)
  })
})
