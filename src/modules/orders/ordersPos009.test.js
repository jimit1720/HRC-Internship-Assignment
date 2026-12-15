import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, afterEach, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import menuItemsSeed from '../../data/menuItems.seed.json' with { type: 'json' }
import { addItemToCart } from '../../services/cartService.js'
import {
  createBillingHandoffAdapter,
  createDemoPreviewBillingAdapter,
  requestOrderBilling,
  settleOrderBill,
  validateBillingSelection,
} from '../../services/orderBillingContract.js'
import {
  addItemToOrderCart,
  advanceKotStatus,
  cancelOrder,
  canCloseServiceSession,
  canSessionAcceptNewOrder,
  closeServiceSession,
  confirmDraftOrderToKitchen,
  createDraftOrder,
  createEmptyOrderSessionStore,
  createNewOrderInSession,
  findActiveSessionByDestination,
  inspectLegacyCart,
  KOT_STATUSES,
  listActiveSessionsAndOrders,
  listKitchenTickets,
  listOrderHistory,
  loadOrderSessionStore,
  lookupDraftOrder,
  ORDER_SESSION_SCHEMA_VERSION,
  ORDER_SESSION_STORAGE_KEYS,
  ORDER_STATUSES,
  reconcileOrderCart,
  SESSION_STATUSES,
  updateDraftOrderInstructions,
  updateDraftOrderService,
  updateOrderCartItemNote,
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
  SERVICE_TYPES,
} from '../../services/serviceSelectionService.js'

function createMockLocalStorage(initial = {}, options = {}) {
  const store = new Map(Object.entries(initial))
  return {
    getItem(key) {
      if (options.throwOnGet || (options.throwOnGetKey && key === options.throwOnGetKey)) {
        throw new Error('SecurityError: storage read blocked')
      }
      return store.has(key) ? store.get(key) : null
    },
    setItem(key, value) {
      if (options.throwOnSet || (options.throwOnKey && key === options.throwOnKey)) {
        throw new Error('QuotaExceededError: storage write failed')
      }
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

describe('Task 009 multi-order sessions, one KOT per order, immutability, and idempotency', () => {
  const tableCatalog = listServiceTables()
  const roomCatalog = listServiceRooms()
  const previewAuth = createDemoPreviewPermissionAdapter()

  it('creates one unique order + one initial KOT per confirmation, freezes snapshots, prevents duplicates, and adds independent rounds in same session', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    const paneer = { ...menuItemsSeed.find((i) => i.id === 'menu-str-01'), price: 99.5 }
    const garlicBread = { ...menuItemsSeed.find((i) => i.id === 'shared-brd-01'), price: 185 }
    const catalog = menuItemsSeed.map((m) =>
      m.id === paneer.id ? paneer : m.id === garlicBread.id ? garlicBread : m,
    )

    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 4, guestName: 'Rohan' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(d1.ok, true)
    store = d1.store

    store = addItemToOrderCart(store, d1.order.orderId, paneer, 3, {
      permissionAdapter: previewAuth,
    }).store
    store = updateOrderCartItemNote(store, d1.order.orderId, paneer.id, 'Less spicy please', {
      permissionAdapter: previewAuth,
    }).store
    store = updateDraftOrderInstructions(store, d1.order.orderId, 'Serve starters first', {
      permissionAdapter: previewAuth,
    }).store

    const confirm1 = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: catalog,
      idempotencyKey: 'key-round-1',
      permissionAdapter: previewAuth,
    })
    assert.equal(confirm1.ok, true)
    assert.equal(confirm1.order.orderNumber, 'ORD-0001')
    assert.equal(confirm1.order.status, ORDER_STATUSES.OPEN)
    assert.equal(confirm1.order.cart.items.length, 0)
    assert.equal(confirm1.kot.kotNumber, 'KOT-0001')
    assert.equal(confirm1.kot.status, KOT_STATUSES.PENDING)
    assert.deepEqual(confirm1.order.kotIds, [confirm1.kot.kotId])
    assert.equal(confirm1.order.submittedSnapshot.subtotalPaise, 29850)
    assert.equal(confirm1.order.submittedSnapshot.subtotalINR, 298.5)
    assert.equal(confirm1.kot.items[0].kitchenNote, 'Less spicy please')
    assert.equal(confirm1.kot.generalInstructions, 'Serve starters first')
    store = confirm1.store

    // Idempotent retry & double submission never create a second KOT or mutate snapshots
    const replay = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: catalog,
      idempotencyKey: 'key-round-1',
      permissionAdapter: previewAuth,
    })
    assert.equal(replay.ok, true)
    assert.equal(replay.idempotentReplay, true)
    assert.equal(Object.keys(replay.store.kotsById).length, 1)

    const dupSubmit = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: catalog,
      idempotencyKey: 'different-key',
      permissionAdapter: previewAuth,
    })
    assert.equal(dupSubmit.ok, false)
    assert.equal(dupSubmit.duplicatePrevented, true)
    assert.equal(Object.keys(dupSubmit.store.kotsById).length, 1)

    // Mutating live catalog price/name does NOT alter submitted order snapshot or KOT
    const mutatedCatalog = catalog.map((item) =>
      item.id === paneer.id ? { ...item, name: 'Renamed Paneer', price: 999 } : item,
    )
    const lockedRec = reconcileOrderCart(store.ordersById[d1.order.orderId], mutatedCatalog)
    assert.equal(lockedRec.lines[0].name, paneer.name)
    assert.equal(lockedRec.lines[0].unitPrice, 99.5)
    assert.equal(lockedRec.lines[0].kitchenNote, 'Less spicy please')

    // Session remains active and accepts a SECOND independent order even BEFORE billing
    const sess = store.sessionsById[d1.order.sessionId]
    assert.equal(canSessionAcceptNewOrder(sess, store.ordersById), true)

    const d2 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01' }, // guestCount omitted -> inherited from active session
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(d2.ok, true)
    assert.equal(d2.order.sessionId, d1.order.sessionId)
    assert.notEqual(d2.order.orderId, d1.order.orderId)
    assert.equal(d2.order.orderNumber, 'ORD-0002')
    assert.equal(d2.order.serviceDetails.guestCount, 4)
    store = d2.store

    store = addItemToOrderCart(store, d2.order.orderId, garlicBread, 2, {
      permissionAdapter: previewAuth,
    }).store
    const confirm2 = confirmDraftOrderToKitchen(store, d2.order.orderId, {
      catalogItems: mutatedCatalog,
      idempotencyKey: 'key-round-2',
      permissionAdapter: previewAuth,
    })
    assert.equal(confirm2.ok, true)
    assert.equal(confirm2.kot.kotNumber, 'KOT-0002')
    assert.notEqual(confirm2.kot.kotId, confirm1.kot.kotId)
    assert.deepEqual(confirm2.order.kotIds, [confirm2.kot.kotId])
    assert.equal(confirm2.store.sessionsById[d1.order.sessionId].orderIds.length, 2)
  })

  it('preserves draft & editable cart atomically when storage fails on confirmation', () => {
    let failWrites = false
    const storage = createMockLocalStorage()
    const atomicStorage = {
      getItem: (k) => storage.getItem(k),
      setItem: (k, v) => {
        if (failWrites) {
          throw new Error('QuotaExceededError: disk full')
        }
        storage.setItem(k, v)
      },
      removeItem: (k) => storage.removeItem(k),
      clear: () => storage.clear(),
    }
    globalThis.window = { localStorage: atomicStorage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    let store = createEmptyOrderSessionStore()
    store = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    }).store
    const ordId = store.activeOrderId
    store = addItemToOrderCart(store, ordId, paneer, 2, {
      permissionAdapter: previewAuth,
    }).store

    // Simulate storage write failure during confirmation
    failWrites = true
    const failedConfirm = confirmDraftOrderToKitchen(store, ordId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    })
    assert.equal(failedConfirm.ok, false)
    assert.match(failedConfirm.error, /QuotaExceededError/)
    assert.equal(failedConfirm.store.ordersById[ordId].status, ORDER_STATUSES.DRAFT)
    assert.equal(failedConfirm.store.ordersById[ordId].cart.items.length, 1)
    assert.equal(Object.keys(failedConfirm.store.kotsById).length, 0)
  })

  it('safely detaches only the draft on service change in a multi-order session without mutating prior orders', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const garlicBread = menuItemsSeed.find((i) => i.id === 'shared-brd-01')

    let store = createEmptyOrderSessionStore()
    const r1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(r1.store, r1.order.orderId, paneer, 1, {
      permissionAdapter: previewAuth,
    }).store
    store = confirmDraftOrderToKitchen(store, r1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    }).store

    // Start round 2 in the SAME session
    const r2 = createNewOrderInSession(store, r1.order.sessionId, {
      permissionAdapter: previewAuth,
    })
    assert.equal(r2.ok, true)
    store = addItemToOrderCart(r2.store, r2.order.orderId, garlicBread, 2, {
      permissionAdapter: previewAuth,
    }).store

    // Move draft r2 to Table T-03: must detach ONLY r2, keep r2's orderId/orderNumber/cart,
    // and leave r1 & original session untouched at Table T-01
    const moved = updateDraftOrderService(store, r2.order.orderId, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-03', guestCount: 5 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(moved.ok, true)
    assert.equal(moved.order.orderId, r2.order.orderId)
    assert.equal(moved.order.orderNumber, r2.order.orderNumber)
    assert.equal(moved.order.cart.items[0].quantity, 2)
    assert.notEqual(moved.order.sessionId, r1.order.sessionId)

    const origSess = moved.store.sessionsById[r1.order.sessionId]
    assert.equal(origSess.destination.tableId, 'mock-table-01')
    assert.deepEqual(origSess.orderIds, [r1.order.orderId])
    assert.equal(moved.store.ordersById[r1.order.orderId].serviceDetails.tableId, 'mock-table-01')
    assert.equal(moved.store.ordersById[r2.order.orderId].serviceDetails.tableId, 'mock-table-03')

    // Confirmed order service edit remains blocked
    const confirmedEdit = updateDraftOrderService(moved.store, r1.order.orderId, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-04', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(confirmedEdit.ok, false)
  })

  it('safely migrates 008B v1 persisted store and preserves legacy cart recovery untouched', () => {
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const legacyV1Store = {
      version: 1,
      nextOrderSeq: 2,
      nextTokenSeq: 102,
      activeOrderId: 'ord_legacy_1',
      sessionsById: {
        sess_legacy_1: {
          sessionId: 'sess_legacy_1',
          serviceType: SERVICE_TYPES.DINE_IN,
          status: SESSION_STATUSES.ACTIVE,
          destination: {
            tableId: 'mock-table-02',
            roomId: '',
            stayRef: '',
            takeawayToken: '',
          },
          activeOrderId: 'ord_legacy_1',
          orderIds: ['ord_legacy_1'],
          createdAt: '2026-12-11T10:00:00.000Z',
          updatedAt: '2026-12-11T10:00:00.000Z',
          closedAt: null,
        },
      },
      ordersById: {
        ord_legacy_1: {
          orderId: 'ord_legacy_1',
          orderNumber: 'ORD-0001',
          sessionId: 'sess_legacy_1',
          status: ORDER_STATUSES.DRAFT,
          serviceType: SERVICE_TYPES.DINE_IN,
          serviceDetails: {
            tableId: 'mock-table-02',
            tableCode: 'T-02',
            tableLabel: 'Table 02 · Garden Banquette',
            guestCount: 3,
            guestName: 'Meera',
            instructions: 'Corner table',
          },
          cart: {
            version: 1,
            updatedAt: '2026-12-11T10:01:00.000Z',
            items: [
              {
                itemId: paneer.id,
                quantity: 2,
                snapshot: {
                  name: paneer.name,
                  price: paneer.price,
                  currency: 'INR',
                  dietary: paneer.dietary,
                  portion: paneer.portion,
                  kitchenStation: paneer.kitchenStation,
                  menuIds: paneer.menuIds,
                },
              },
            ],
          },
          kotIds: [],
          billId: null,
        },
      },
      retiredTokens: {
        'TK-101': { token: 'TK-101', sessionId: 'sess_old', orderId: 'ord_old', reason: 'service-changed' },
      },
    }

    const storage = createMockLocalStorage({
      [ORDER_SESSION_STORAGE_KEYS.STORE]: JSON.stringify(legacyV1Store),
    })
    globalThis.window = { localStorage: storage }
    addItemToCart(menuItemsSeed.find((i) => i.id === 'shared-drk-02'), 1, [])

    const loaded = loadOrderSessionStore()
    assert.equal(loaded.ok, true)
    assert.equal(loaded.store.version, ORDER_SESSION_SCHEMA_VERSION)
    assert.equal(loaded.store.activeOrderId, 'ord_legacy_1')
    assert.equal(loaded.store.sessionsById.sess_legacy_1.destination.guestCount, 3)
    assert.equal(loaded.store.sessionsById.sess_legacy_1.destination.guestName, 'Meera')
    assert.equal(loaded.store.ordersById.ord_legacy_1.cart.items[0].quantity, 2)
    assert.ok(loaded.store.retiredTokens['TK-101'])
    assert.ok(loaded.store.kotsById)
    assert.ok(loaded.store.billsById)
    // Legacy cart remains unattached & intact
    assert.equal(inspectLegacyCart().status, 'pending-recovery')
  })
})

describe('Task 009 KOT transitions, billing handoff contract, takeaway lifecycle, and close guard', () => {
  const tableCatalog = listServiceTables()
  const roomCatalog = listServiceRooms()
  const previewAuth = createDemoPreviewPermissionAdapter()
  const viewOrdersOnly = createOrdersPermissionAdapter({
    mode: ORDERS_RUNTIME_MODES.INTEGRATED,
    grants: { [ORDERS_PERMISSIONS.VIEW_ORDERS]: true },
  })
  const viewKitchenOnly = createOrdersPermissionAdapter({
    mode: ORDERS_RUNTIME_MODES.INTEGRATED,
    grants: { [ORDERS_PERMISSIONS.VIEW_KITCHEN]: true },
  })
  const mockBilling = createDemoPreviewBillingAdapter()
  const failClosedAuth = createOrdersPermissionAdapter({ mode: ORDERS_RUNTIME_MODES.INTEGRATED })

  it('enforces guarded KOT transitions, Dine-In grouped billing, post-bill rounds, and close guard', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const pepsi = menuItemsSeed.find((i) => i.id === 'shared-drk-02')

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
    const c1 = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    })
    store = c1.store

    const d2 = createNewOrderInSession(store, d1.order.sessionId, {
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(d2.store, d2.order.orderId, pepsi, 2, {
      permissionAdapter: previewAuth,
    }).store
    const c2 = confirmDraftOrderToKitchen(store, d2.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    })
    store = c2.store

    // Guarded KOT transitions: cannot skip pending -> fulfilled
    assert.equal(
      advanceKotStatus(store, c1.kot.kotId, KOT_STATUSES.FULFILLED, {
        permissionAdapter: previewAuth,
      }).ok,
      false,
    )
    store = advanceKotStatus(store, c1.kot.kotId, KOT_STATUSES.PREPARING, {
      permissionAdapter: previewAuth,
    }).store
    store = advanceKotStatus(store, c1.kot.kotId, KOT_STATUSES.READY, {
      permissionAdapter: previewAuth,
    }).store
    store = advanceKotStatus(store, c1.kot.kotId, KOT_STATUSES.FULFILLED, {
      permissionAdapter: previewAuth,
    }).store

    // Dine-In billing groups all eligible unbilled submitted orders in same session
    const billed = requestOrderBilling(store, {
      sessionId: d1.order.sessionId,
      idempotencyKey: 'bill-group-1',
      billingAdapter: mockBilling,
      permissionAdapter: previewAuth,
    })
    assert.equal(billed.ok, true)
    assert.deepEqual(billed.bill.orderIds, [d1.order.orderId, d2.order.orderId])
    assert.equal(
      billed.bill.subtotalPaise,
      paneer.price * 100 + pepsi.price * 200,
    )
    store = billed.store

    // Billing alone does NOT close the table session!
    assert.equal(store.sessionsById[d1.order.sessionId].status, SESSION_STATUSES.ACTIVE)

    // Duplicate billing of locked orders rejected; idempotent replay returns existing bill
    assert.equal(
      requestOrderBilling(store, {
        sessionId: d1.order.sessionId,
        idempotencyKey: 'bill-group-1',
        billingAdapter: mockBilling,
        permissionAdapter: previewAuth,
      }).idempotentReplay,
      true,
    )
    assert.equal(
      validateBillingSelection(store, { orderIds: [d1.order.orderId] }).ok,
      false,
    )

    // Subsequent order after bill forms a NEW group in the same active session
    const d3 = createNewOrderInSession(store, d1.order.sessionId, {
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(d3.store, d3.order.orderId, pepsi, 1, {
      permissionAdapter: previewAuth,
    }).store
    const c3 = confirmDraftOrderToKitchen(store, d3.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    })
    store = c3.store

    const secondGroupValidation = validateBillingSelection(store, {
      sessionId: d1.order.sessionId,
    })
    assert.equal(secondGroupValidation.ok, true)
    assert.deepEqual(secondGroupValidation.handoffPayload.orderIds, [d3.order.orderId])

    // Close guard blocks closing while d3 is unbilled and KOT-2/KOT-3 are unfulfilled and bill-1 unsettled
    const blockedClose = canCloseServiceSession(store, d1.order.sessionId)
    assert.equal(blockedClose.ok, false)
    assert.ok(blockedClose.reasons.length >= 2)
    assert.equal(
      closeServiceSession(store, d1.order.sessionId, { permissionAdapter: previewAuth }).ok,
      false,
    )

    // Complete remaining KOTs, bill d3, and settle both bills -> now close succeeds!
    store = advanceKotStatus(store, c2.kot.kotId, KOT_STATUSES.PREPARING, { permissionAdapter: previewAuth }).store
    store = advanceKotStatus(store, c2.kot.kotId, KOT_STATUSES.READY, { permissionAdapter: previewAuth }).store
    store = advanceKotStatus(store, c2.kot.kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: previewAuth }).store

    store = advanceKotStatus(store, c3.kot.kotId, KOT_STATUSES.PREPARING, { permissionAdapter: previewAuth }).store
    store = advanceKotStatus(store, c3.kot.kotId, KOT_STATUSES.READY, { permissionAdapter: previewAuth }).store
    store = advanceKotStatus(store, c3.kot.kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: previewAuth }).store

    const billed2 = requestOrderBilling(store, {
      sessionId: d1.order.sessionId,
      idempotencyKey: 'bill-group-2',
      billingAdapter: mockBilling,
      permissionAdapter: previewAuth,
    })
    assert.equal(billed2.ok, true)
    store = billed2.store

    store = settleOrderBill(store, {
      billId: billed.bill.billId,
      idempotencyKey: 'settle-1',
      billingAdapter: mockBilling,
      permissionAdapter: previewAuth,
    }).store
    store = settleOrderBill(store, {
      billId: billed2.bill.billId,
      idempotencyKey: 'settle-2',
      billingAdapter: mockBilling,
      permissionAdapter: previewAuth,
    }).store

    const closedRes = closeServiceSession(store, d1.order.sessionId, {
      permissionAdapter: previewAuth,
    })
    assert.equal(closedRes.ok, true)
    assert.equal(closedRes.session.status, SESSION_STATUSES.CLOSED)
    assert.equal(listOrderHistory(closedRes.store, { permissionAdapter: viewOrdersOnly }).length, 3)
  })

  it('enforces Room Service selectable billing & isolation and prevents mixing sessions/stays/services', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const pepsi = menuItemsSeed.find((i) => i.id === 'shared-drk-02')

    let store = createEmptyOrderSessionStore()
    const r1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.ROOM_SERVICE,
      detailsInput: { roomId: 'mock-room-201', stayRef: 'MOCK-STAY-201' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(r1.store, r1.order.orderId, paneer, 1, { permissionAdapter: previewAuth }).store
    store = confirmDraftOrderToKitchen(store, r1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    }).store

    const r2 = createNewOrderInSession(store, r1.order.sessionId, { permissionAdapter: previewAuth })
    store = addItemToOrderCart(r2.store, r2.order.orderId, pepsi, 1, { permissionAdapter: previewAuth }).store
    store = confirmDraftOrderToKitchen(store, r2.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    }).store

    // Another room session
    const otherRoom = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.ROOM_SERVICE,
      detailsInput: { roomId: 'mock-room-101', stayRef: 'MOCK-STAY-101' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(otherRoom.store, otherRoom.order.orderId, pepsi, 1, { permissionAdapter: previewAuth }).store
    store = confirmDraftOrderToKitchen(store, otherRoom.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    }).store

    // Draft order in another table
    const draftDineIn = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-04', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = draftDineIn.store

    // Room Service allows billing just 1 selected order (leaving r2 unbilled)
    const singleRoomBill = requestOrderBilling(store, {
      sessionId: r1.order.sessionId,
      orderIds: [r1.order.orderId],
      idempotencyKey: 'room-bill-1',
      billingAdapter: mockBilling,
      permissionAdapter: previewAuth,
    })
    assert.equal(singleRoomBill.ok, true)
    assert.deepEqual(singleRoomBill.bill.orderIds, [r1.order.orderId])
    store = singleRoomBill.store

    // Reject mixing rooms/stays, mixing sessions, or billing drafts
    assert.equal(
      validateBillingSelection(store, {
        orderIds: [r2.order.orderId, otherRoom.order.orderId],
      }).ok,
      false,
    )
    assert.equal(
      validateBillingSelection(store, {
        orderIds: [draftDineIn.order.orderId],
      }).ok,
      false,
    )

    // Unconnected integrated billing adapter fails closed
    const unconnectedBilling = createBillingHandoffAdapter({ mode: ORDERS_RUNTIME_MODES.INTEGRATED })
    const failedIntegratedBill = requestOrderBilling(store, {
      sessionId: r1.order.sessionId,
      orderIds: [r2.order.orderId],
      billingAdapter: unconnectedBilling,
      permissionAdapter: previewAuth,
    })
    assert.equal(failedIntegratedBill.ok, false)

    // Fail-closed permission adapter blocks billing & KOT transitions
    assert.equal(
      requestOrderBilling(store, {
        sessionId: r1.order.sessionId,
        orderIds: [r2.order.orderId],
        billingAdapter: mockBilling,
        permissionAdapter: failClosedAuth,
      }).ok,
      false,
    )
  })

  it('enforces separate Takeaway tokens, paid-uncollected active status, retirement on settled+fulfilled or cancel, and single order per token', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    let store = createEmptyOrderSessionStore()

    // Takeaway 1 -> TK-101
    const t1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap', customerName: 'Asha' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(t1.order.serviceDetails.takeawayToken, 'TK-101')
    store = addItemToOrderCart(t1.store, t1.order.orderId, paneer, 1, {
      permissionAdapter: previewAuth,
    }).store
    const c1 = confirmDraftOrderToKitchen(store, t1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    })
    store = c1.store

    // Cannot create a second order under the same takeaway session
    const blockedSecond = createNewOrderInSession(store, t1.order.sessionId, {
      permissionAdapter: previewAuth,
    })
    assert.equal(blockedSecond.ok, false)
    assert.equal(canSessionAcceptNewOrder(store.sessionsById[t1.order.sessionId], store.ordersById), false)

    // Bill and settle TK-101 BEFORE fulfilling KOT -> paid uncollected remains ACTIVE!
    const billRes = requestOrderBilling(store, {
      sessionId: t1.order.sessionId,
      orderIds: [t1.order.orderId],
      idempotencyKey: 'tk-bill-1',
      billingAdapter: mockBilling,
      permissionAdapter: previewAuth,
    })
    assert.equal(billRes.ok, true)
    store = settleOrderBill(billRes.store, {
      billId: billRes.bill.billId,
      idempotencyKey: 'tk-settle-1',
      billingAdapter: mockBilling,
      permissionAdapter: previewAuth,
    }).store

    assert.equal(store.sessionsById[t1.order.sessionId].status, SESSION_STATUSES.ACTIVE)
    assert.equal(Boolean(store.retiredTokens['TK-101']), false)
    assert.equal(listActiveSessionsAndOrders(store, { permissionAdapter: viewOrdersOnly }).length, 1)

    // Fulfilling KOT now completes BOTH settled + fulfilled -> retires TK-101 & closes session!
    store = advanceKotStatus(store, c1.kot.kotId, KOT_STATUSES.PREPARING, { permissionAdapter: previewAuth }).store
    store = advanceKotStatus(store, c1.kot.kotId, KOT_STATUSES.READY, { permissionAdapter: previewAuth }).store
    store = advanceKotStatus(store, c1.kot.kotId, KOT_STATUSES.FULFILLED, { permissionAdapter: previewAuth }).store

    assert.equal(store.sessionsById[t1.order.sessionId].status, SESSION_STATUSES.CLOSED)
    assert.ok(store.retiredTokens['TK-101'])
    assert.equal(
      lookupDraftOrder(store, { serviceType: SERVICE_TYPES.TAKEAWAY, takeawayToken: 'TK-101' }).retired,
      true,
    )
    assert.equal(
      findActiveSessionByDestination(store, { serviceType: SERVICE_TYPES.TAKEAWAY, takeawayToken: 'TK-101' }),
      null,
    )

    // New purchase issues a fresh token TK-102; cancelling it also retires TK-102 permanently
    const t2 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(t2.order.serviceDetails.takeawayToken, 'TK-102')
    const cancelled = cancelOrder(t2.store, t2.order.orderId, {
      permissionAdapter: previewAuth,
    })
    assert.equal(cancelled.ok, true)
    assert.ok(cancelled.store.retiredTokens['TK-102'])
    assert.equal(cancelled.store.sessionsById[t2.order.sessionId].status, SESSION_STATUSES.CLOSED)
    assert.equal(
      listKitchenTickets(store, { includeCompleted: true, permissionAdapter: viewKitchenOnly }).length,
      1,
    )
  })
})

describe('Task 009 UI views, explicit destination choice, automatic session lookup, and zero transitions', () => {
  let viteServer
  let ServiceDetailsForm
  let ReviewOrderView
  let ActiveOrdersView
  let KitchenOrdersView
  let OrderHistoryView

  before(async () => {
    viteServer = await createServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true },
    })
    ServiceDetailsForm = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/ServiceDetailsForm.jsx')
    ).default
    ReviewOrderView = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/ReviewOrderView.jsx')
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
  })

  after(async () => {
    if (viteServer) {
      await viteServer.close()
    }
  })

  it('renders ServiceDetailsForm with no preselected destination and shows active session details automatically without repeating guest count', () => {
    const tableCatalog = listServiceTables()
    const roomCatalog = listServiceRooms()
    const previewAuth = createDemoPreviewPermissionAdapter()

    const freshHtml = renderToStaticMarkup(
      React.createElement(ServiceDetailsForm, {
        mode: 'create',
        orderStore: createEmptyOrderSessionStore(),
        tableCatalog,
        roomCatalog,
        onSubmit: () => {},
      }),
    )
    assert.match(freshHtml, /<option value="" selected="">Select a table<\/option>/)
    assert.match(freshHtml, /Guest Count/)

    // Pre-existing active Dine-In session with open order (no draft)
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-02', guestCount: 5, guestName: 'Kiran' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 1, { permissionAdapter: previewAuth }).store
    store = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    }).store

    const matchedHtml = renderToStaticMarkup(
      React.createElement(ServiceDetailsForm, {
        mode: 'create',
        orderStore: store,
        initialServiceType: SERVICE_TYPES.DINE_IN,
        initialDetails: { tableId: 'mock-table-02' },
        tableCatalog,
        roomCatalog,
        onSubmit: () => {},
      }),
    )
    assert.match(matchedHtml, /Active Dining Session Found/)
    assert.match(matchedHtml, /5 guests/)
    assert.match(matchedHtml, /Kiran/)
    assert.match(matchedHtml, /#001/)
    assert.match(matchedHtml, /Start New Order on Session &amp; Open Menu/)
    assert.equal(matchedHtml.includes('Guest Count'), false)
  })

  it('renders ReviewOrderView, ActiveOrdersView, KitchenOrdersView, OrderHistoryView and enforces instant CSS with 390px 2-col & Accompaniments fit', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }
    const tableCatalog = listServiceTables()
    const roomCatalog = listServiceRooms()
    const previewAuth = createDemoPreviewPermissionAdapter()
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')

    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(d1.store, d1.order.orderId, paneer, 2, { permissionAdapter: previewAuth }).store
    const draftOrder = store.ordersById[d1.order.orderId]
    const rec = reconcileOrderCart(draftOrder, menuItemsSeed)

    const reviewHtml = renderToStaticMarkup(
      React.createElement(ReviewOrderView, {
        activeOrder: draftOrder,
        reconciledCart: rec,
        canManageOrders: true,
      }),
    )
    assert.match(reviewHtml, /Order Review/)
    assert.match(reviewHtml, /Place Order/)
    assert.match(reviewHtml, /Item note for/)

    const confirmed = confirmDraftOrderToKitchen(store, d1.order.orderId, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    })
    store = confirmed.store

    const activeHtml = renderToStaticMarkup(
      React.createElement(ActiveOrdersView, {
        orderStore: store,
        menuItems: menuItemsSeed,
        permissionAdapter: previewAuth,
        canManageOrders: true,
        billingAdapter: createDemoPreviewBillingAdapter(),
      }),
    )
    assert.match(activeHtml, /#001/)
    assert.match(activeHtml, /KOT-0001/)
    assert.match(activeHtml, /\+ Add Round \/ Order/)
    assert.match(activeHtml, /Simulate Billing/)

    const kitchenHtml = renderToStaticMarkup(
      React.createElement(KitchenOrdersView, {
        orderStore: store,
        permissionAdapter: previewAuth,
        canManageOrders: true,
      }),
    )
    assert.match(kitchenHtml, /KOT-0001/)
    assert.match(kitchenHtml, /Start Preparing/)

    const historyHtml = renderToStaticMarkup(
      React.createElement(OrderHistoryView, {
        orderStore: store,
        permissionAdapter: createOrdersPermissionAdapter({
          mode: ORDERS_RUNTIME_MODES.INTEGRATED,
          grants: { [ORDERS_PERMISSIONS.VIEW_ORDERS]: true },
        }),
      }),
    )
    assert.match(historyHtml, /Order History/)

    const css = readFileSync(new URL('./orders.css', import.meta.url), 'utf8')
    // No non-none CSS transitions remain
    const nonNoneTransitions = css
      .split(/\r?\n/)
      .filter((line) => /^\s*transition:\s+(?!none;)/.test(line))
    assert.deepEqual(nonNoneTransitions, [])
    assert.match(css, /transition:\s*none;\s*animation:\s*none;\s*scroll-behavior:\s*auto;/)
    // 390px 2-column grid (479px breakpoint uses 2 cols, 359px uses 1 col)
    assert.match(css, /@media \(max-width:\s*479px\)[\s\S]*?\.orders-pos-grid\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/)
    assert.match(css, /@media \(max-width:\s*359px\)[\s\S]*?\.orders-pos-grid\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\);/)
    // Accompaniments sidebar fit
    assert.match(css, /\.orders-pos-workspace\s*\{[\s\S]*?grid-template-columns:\s*238px minmax\(0,\s*1fr\) 332px;/)
  })
})
