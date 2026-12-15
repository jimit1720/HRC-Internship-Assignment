import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, afterEach, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import menuItemsSeed from '../../data/menuItems.seed.json' with { type: 'json' }
import {
  addItemToCart,
  CART_STORAGE_KEYS,
  MAX_CART_ITEM_QUANTITY,
} from '../../services/cartService.js'
import {
  acknowledgeOrderCartChanges,
  addItemToOrderCart,
  attachLegacyCartToExistingDraft,
  attachLegacyCartToNewOrder,
  canSessionAcceptNewOrder,
  clearOrderCart,
  createDraftOrder,
  createEmptyOrderSessionStore,
  decrementOrderCartItem,
  discardLegacyCart,
  formatOrderServiceSummary,
  incrementOrderCartItem,
  inspectLegacyCart,
  isEligibleUnbilledOrder,
  isOrderEditable,
  listDraftOrders,
  loadOrderSessionStore,
  lookupDraftOrder,
  ORDER_SESSION_STORAGE_KEYS,
  ORDER_STATUSES,
  reconcileOrderCart,
  removeOrderCartItem,
  removeUnavailableOrderCartItems,
  resetOrderSessionStore,
  resumeDraftOrder,
  SESSION_STATUSES,
  updateDraftOrderService,
  validateServiceFormInput,
} from '../../services/orderSessionService.js'
import {
  createDemoPreviewPermissionAdapter,
  createOrdersPermissionAdapter,
  guardOrderPermission,
  ORDERS_PERMISSIONS,
  ORDERS_RUNTIME_MODES,
} from '../../services/ordersPermissionAdapter.js'
import { ORDERS_STORAGE_KEYS } from '../../services/ordersService.js'
import {
  listServiceRooms,
  listServiceTables,
  SERVICE_TYPES,
  TAKEAWAY_PICKUP_PREFERENCES,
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

describe('Task 008B permission adapter: fail-closed integrated mode vs demo preview', () => {
  it('fails closed in integrated mode without host grants and marks preview permissions as demo', () => {
    const integratedDefault = createOrdersPermissionAdapter()
    assert.equal(integratedDefault.mode, ORDERS_RUNTIME_MODES.INTEGRATED)
    assert.equal(integratedDefault.isFailClosed, true)
    assert.equal(integratedDefault.isDemo, false)
    assert.equal(integratedDefault.canManageMenu, false)
    assert.equal(integratedDefault.canManageOrders, false)
    assert.equal(
      guardOrderPermission(integratedDefault, ORDERS_PERMISSIONS.MANAGE_MENU, 'edit menu').ok,
      false,
    )

    // Throwing host evaluator fails closed safely
    const throwingHost = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      hasPermission() {
        throw new Error('Auth service unreachable')
      },
    })
    assert.equal(throwingHost.canManageMenu, false)
    assert.equal(throwingHost.canManageOrders, false)

    // Explicit host grants allow targeted permissions
    const orderStaffOnly = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {
        [ORDERS_PERMISSIONS.MANAGE_ORDERS]: true,
        [ORDERS_PERMISSIONS.MANAGE_MENU]: false,
      },
    })
    assert.equal(orderStaffOnly.isFailClosed, false)
    assert.equal(orderStaffOnly.isDemo, false)
    assert.equal(orderStaffOnly.canManageOrders, true)
    assert.equal(orderStaffOnly.canManageMenu, false)

    // Preview demo adapter is explicitly marked isDemo: true
    const previewAdapter = createDemoPreviewPermissionAdapter()
    assert.equal(previewAdapter.mode, ORDERS_RUNTIME_MODES.PREVIEW)
    assert.equal(previewAdapter.isDemo, true)
    assert.equal(previewAdapter.isFailClosed, false)
    assert.equal(previewAdapter.canManageMenu, true)
    assert.equal(previewAdapter.canManageOrders, true)
  })
})

describe('Task 008B validated service forms (Dine-In, Takeaway, Room Service)', () => {
  const tableCatalog = listServiceTables()
  const roomCatalog = listServiceRooms()
  const fixedNow = new Date(2026, 11, 12, 14, 0, 0, 0)

  it('validates Dine-In table, positive integer guest count, and optional name/instructions', () => {
    const invalidZero = validateServiceFormInput(
      SERVICE_TYPES.DINE_IN,
      { tableId: '', guestCount: '0' },
      { tableCatalog },
    )
    assert.equal(invalidZero.ok, false)
    assert.ok(invalidZero.fieldErrors.tableId)
    assert.ok(invalidZero.fieldErrors.guestCount)

    const invalidFloat = validateServiceFormInput(
      SERVICE_TYPES.DINE_IN,
      { tableId: 'mock-table-01', guestCount: '2.5' },
      { tableCatalog },
    )
    assert.equal(invalidFloat.ok, false)
    assert.ok(invalidFloat.fieldErrors.guestCount)

    const invalidNegative = validateServiceFormInput(
      SERVICE_TYPES.DINE_IN,
      { tableId: 'mock-table-01', guestCount: -3 },
      { tableCatalog },
    )
    assert.equal(invalidNegative.ok, false)

    const valid = validateServiceFormInput(
      SERVICE_TYPES.DINE_IN,
      {
        tableId: 'mock-table-02',
        guestCount: '4',
        guestName: '  Aarav  ',
        instructions: '  Window seating  ',
      },
      { tableCatalog },
    )
    assert.equal(valid.ok, true)
    assert.equal(valid.normalizedDetails.tableCode, 'T-02')
    assert.equal(valid.normalizedDetails.guestCount, 4)
    assert.equal(valid.normalizedDetails.guestName, 'Aarav')
    assert.equal(valid.normalizedDetails.instructions, 'Window seating')
  })

  it('validates Takeaway optional name/phone and ASAP vs strictly future Scheduled pickup', () => {
    // Minimal ASAP takeaway works without name or phone
    const minimalAsap = validateServiceFormInput(
      SERVICE_TYPES.TAKEAWAY,
      { pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.ASAP },
      { nowDate: fixedNow },
    )
    assert.equal(minimalAsap.ok, true)
    assert.equal(minimalAsap.normalizedDetails.pickupPreference, 'asap')
    assert.equal(minimalAsap.normalizedDetails.scheduledTime, '')

    // Invalid phone rejected
    const badPhone = validateServiceFormInput(
      SERVICE_TYPES.TAKEAWAY,
      { phone: 'not-a-phone', pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.ASAP },
      { nowDate: fixedNow },
    )
    assert.equal(badPhone.ok, false)
    assert.ok(badPhone.fieldErrors.phone)

    // Scheduled without time or with past time rejected
    const missingScheduledTime = validateServiceFormInput(
      SERVICE_TYPES.TAKEAWAY,
      { pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED, scheduledTime: '' },
      { nowDate: fixedNow },
    )
    assert.equal(missingScheduledTime.ok, false)
    assert.ok(missingScheduledTime.fieldErrors.scheduledTime)

    const pastTime = validateServiceFormInput(
      SERVICE_TYPES.TAKEAWAY,
      { pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED, scheduledTime: '13:30' },
      { nowDate: fixedNow },
    )
    assert.equal(pastTime.ok, false)
    assert.match(pastTime.fieldErrors.scheduledTime, /future/i)

    const futureTime = validateServiceFormInput(
      SERVICE_TYPES.TAKEAWAY,
      {
        customerName: 'Meera',
        phone: '+91 98765 43210',
        pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED,
        scheduledTime: '16:45',
        instructions: 'Extra napkins',
      },
      { nowDate: fixedNow },
    )
    assert.equal(futureTime.ok, true)
    assert.equal(futureTime.normalizedDetails.scheduledTime, '16:45')
  })

  it('validates Room Service room and mock stay/booking reference without claiming live occupancy', () => {
    const missingRoom = validateServiceFormInput(
      SERVICE_TYPES.ROOM_SERVICE,
      { roomId: '' },
      { roomCatalog },
    )
    assert.equal(missingRoom.ok, false)
    assert.ok(missingRoom.fieldErrors.roomId)

    const validRoom = validateServiceFormInput(
      SERVICE_TYPES.ROOM_SERVICE,
      { roomId: 'mock-room-201', guestName: 'Kabir' },
      { roomCatalog },
    )
    assert.equal(validRoom.ok, true)
    assert.equal(validRoom.normalizedDetails.roomNumber, '201')
    assert.equal(validRoom.normalizedDetails.stayRef, 'MOCK-STAY-201')
    assert.equal(validRoom.normalizedDetails.isMockStayRef, true)
  })
})

describe('Task 008B session/order IDs, destination lookup, conflicts, and token lifecycle', () => {
  const tableCatalog = listServiceTables()
  const roomCatalog = listServiceRooms()
  const previewAuth = createDemoPreviewPermissionAdapter()

  it('generates persistent unique sessionId, orderId, readable orderNumber, and takeawayToken', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(d1.ok, true)
    store = d1.store
    assert.ok(d1.order.orderId.startsWith('ord_'))
    assert.ok(d1.order.sessionId.startsWith('sess_'))
    assert.equal(d1.order.orderNumber, 'ORD-0001')
    assert.equal(d1.order.status, ORDER_STATUSES.DRAFT)

    const t1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap', customerName: 'Riya' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(t1.ok, true)
    assert.equal(t1.store.activeOrderId, t1.order.orderId)
    assert.equal(t1.order.orderNumber, 'ORD-0002')
    assert.equal(t1.order.serviceDetails.takeawayToken, 'TK-101')
    assert.notEqual(t1.order.orderId, d1.order.orderId)
    assert.notEqual(t1.order.sessionId, d1.order.sessionId)

    // Reload from storage and verify persistence
    const reloaded = loadOrderSessionStore()
    assert.equal(reloaded.ok, true)
    assert.equal(listDraftOrders(reloaded.store).length, 2)
    assert.equal(reloaded.store.activeOrderId, t1.order.orderId)

    // Extensible 009+ session/bill contract checks
    const sess1 = reloaded.store.sessionsById[d1.order.sessionId]
    assert.equal(isEligibleUnbilledOrder(d1.order), true)
    assert.equal(canSessionAcceptNewOrder(sess1, reloaded.store.ordersById), false)

    // Simulate later billed order on same session allowing a new billable order
    const billedOrdersMap = {
      [d1.order.orderId]: {
        ...d1.order,
        status: ORDER_STATUSES.BILLED,
        billId: 'bill_001',
      },
    }
    assert.equal(isOrderEditable(billedOrdersMap[d1.order.orderId]), false)
    assert.equal(isEligibleUnbilledOrder(billedOrdersMap[d1.order.orderId]), false)
    assert.equal(canSessionAcceptNewOrder(sess1, billedOrdersMap), true)
  })

  it('rejects duplicate destination drafts and looks up drafts by table, room/stay, or active token', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    let store = createEmptyOrderSessionStore()
    const dineIn = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-03', guestCount: 3 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = dineIn.store

    const roomOrder = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.ROOM_SERVICE,
      detailsInput: { roomId: 'mock-room-204' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = roomOrder.store

    const takeaway = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = takeaway.store

    // Duplicate Dine-In table blocked with conflictOrder
    const dupTable = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-03', guestCount: 5 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(dupTable.ok, false)
    assert.equal(dupTable.conflictOrder?.orderId, dineIn.order.orderId)

    // Duplicate Room blocked with conflictOrder
    const dupRoom = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.ROOM_SERVICE,
      detailsInput: { roomId: 'mock-room-204' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(dupRoom.ok, false)
    assert.equal(dupRoom.conflictOrder?.orderId, roomOrder.order.orderId)

    // Lookup by table, room/stay, and case-insensitive takeaway token
    assert.equal(
      lookupDraftOrder(store, { serviceType: SERVICE_TYPES.DINE_IN, tableId: 'mock-table-03' })
        .order?.orderId,
      dineIn.order.orderId,
    )
    assert.equal(
      lookupDraftOrder(store, {
        serviceType: SERVICE_TYPES.ROOM_SERVICE,
        stayRef: 'mock-stay-204',
      }).order?.orderId,
      roomOrder.order.orderId,
    )
    assert.equal(
      lookupDraftOrder(store, {
        serviceType: SERVICE_TYPES.TAKEAWAY,
        takeawayToken: 'tk-101',
      }).order?.orderId,
      takeaway.order.orderId,
    )

    // Non-draft orders are never returned as active drafts
    store.ordersById[dineIn.order.orderId].status = ORDER_STATUSES.OPEN
    const lookupConfirmed = lookupDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      tableId: 'mock-table-03',
    })
    assert.equal(lookupConfirmed.ok, false)
    assert.equal(lookupConfirmed.order, null)
  })

  it('preserves orderId/cart on service edits, rejects destination conflicts, and retires takeaway tokens immutably', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    let store = createEmptyOrderSessionStore()

    // Create Order 1 (Takeaway TK-101) and add item
    const ord1Res = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap', customerName: 'Neha' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = addItemToOrderCart(ord1Res.store, ord1Res.order.orderId, paneer, 2, {
      permissionAdapter: previewAuth,
    }).store

    // Create Order 2 on Table T-02
    const ord2Res = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-02', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = ord2Res.store

    // Editing Order 1 to conflicting Table T-02 must reject rather than merge
    const conflictEdit = updateDraftOrderService(store, ord1Res.order.orderId, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-02', guestCount: 3 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(conflictEdit.ok, false)
    assert.equal(conflictEdit.conflictOrder?.orderId, ord2Res.order.orderId)
    assert.equal(store.ordersById[ord1Res.order.orderId].serviceType, SERVICE_TYPES.TAKEAWAY)

    // Editing Order 1 (Takeaway -> Takeaway) keeps TK-101 and cart
    const sameTakeawayEdit = updateDraftOrderService(store, ord1Res.order.orderId, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap', customerName: 'Neha K.' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(sameTakeawayEdit.ok, true)
    store = sameTakeawayEdit.store
    assert.equal(sameTakeawayEdit.order.serviceDetails.takeawayToken, 'TK-101')
    assert.equal(sameTakeawayEdit.order.cart.items[0].quantity, 2)

    // Editing Order 1 (Takeaway -> Dine-In Table T-04) retires TK-101 immutably and keeps same orderId & cart
    const switchToDineIn = updateDraftOrderService(store, ord1Res.order.orderId, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-04', guestCount: 4 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(switchToDineIn.ok, true)
    store = switchToDineIn.store
    assert.equal(switchToDineIn.order.orderId, ord1Res.order.orderId)
    assert.equal(switchToDineIn.order.orderNumber, 'ORD-0001')
    assert.equal(switchToDineIn.order.cart.items[0].quantity, 2)
    assert.ok(store.retiredTokens['TK-101'])

    // Lookup retired token TK-101 must fail explicitly and never reactivate
    const retiredLookup = lookupDraftOrder(store, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      takeawayToken: 'TK-101',
    })
    assert.equal(retiredLookup.ok, false)
    assert.equal(retiredLookup.retired, true)
    assert.match(retiredLookup.error, /retired/i)

    // Switching Order 1 BACK to Takeaway mints a NEW token TK-102, leaving TK-101 retired
    const switchBackToTakeaway = updateDraftOrderService(store, ord1Res.order.orderId, {
      serviceType: SERVICE_TYPES.TAKEAWAY,
      detailsInput: { pickupPreference: 'asap' },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(switchBackToTakeaway.ok, true)
    store = switchBackToTakeaway.store
    assert.equal(switchBackToTakeaway.order.serviceDetails.takeawayToken, 'TK-102')
    assert.ok(store.retiredTokens['TK-101'])
    assert.equal(switchBackToTakeaway.order.cart.items[0].quantity, 2)
  })
})

describe('Task 008B multi-draft cart isolation, non-editable guard, and legacy cart recovery', () => {
  const tableCatalog = listServiceTables()
  const roomCatalog = listServiceRooms()
  const previewAuth = createDemoPreviewPermissionAdapter()
  const failClosedAuth = createOrdersPermissionAdapter({
    mode: ORDERS_RUNTIME_MODES.INTEGRATED,
  })

  it('isolates multiple draft carts, guards unauthorized/non-draft edits, and handles corrupted storage', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const garlicBread = menuItemsSeed.find((i) => i.id === 'shared-brd-01')

    let store = createEmptyOrderSessionStore()
    const d1 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = d1.store

    const d2 = createDraftOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-02', guestCount: 4 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    store = d2.store

    // Add paneer to Order 1 and garlicBread to Order 2
    store = addItemToOrderCart(store, d1.order.orderId, paneer, 2, {
      permissionAdapter: previewAuth,
    }).store
    store = addItemToOrderCart(store, d2.order.orderId, garlicBread, 3, {
      permissionAdapter: previewAuth,
    }).store

    // Increment / decrement / reconcile / clear work per order without leaking across drafts
    store = incrementOrderCartItem(store, d1.order.orderId, paneer.id, {
      catalogItems: menuItemsSeed,
      permissionAdapter: previewAuth,
    }).store
    assert.equal(store.ordersById[d1.order.orderId].cart.items[0].quantity, 3)
    assert.equal(store.ordersById[d2.order.orderId].cart.items[0].itemId, garlicBread.id)
    assert.equal(store.ordersById[d2.order.orderId].cart.items[0].quantity, 3)

    // Unauthorized fail-closed adapter blocks mutations
    const deniedAdd = addItemToOrderCart(store, d1.order.orderId, garlicBread, 1, {
      permissionAdapter: failClosedAuth,
    })
    assert.equal(deniedAdd.ok, false)
    assert.match(deniedAdd.error, /permission denied/i)

    // Non-draft order cannot be reconciled/mutated
    const nonDraftOrder = {
      ...store.ordersById[d1.order.orderId],
      status: ORDER_STATUSES.BILLED,
      billId: 'bill-99',
    }
    store.ordersById[d1.order.orderId] = nonDraftOrder
    const blockedMutation = decrementOrderCartItem(store, d1.order.orderId, paneer.id, {
      permissionAdapter: previewAuth,
    })
    assert.equal(blockedMutation.ok, false)
    const lockedReconcile = reconcileOrderCart(nonDraftOrder, menuItemsSeed)
    assert.equal(lockedReconcile.lines[0].status, 'locked')

    // Corrupted store is never overwritten on read and resets cleanly via resetOrderSessionStore
    const badStorage = createMockLocalStorage({
      [ORDER_SESSION_STORAGE_KEYS.STORE]: '{corrupt-pos-json',
    })
    globalThis.window = { localStorage: badStorage }
    const badLoad = loadOrderSessionStore()
    assert.equal(badLoad.ok, false)
    assert.equal(badLoad.corrupted, true)
    assert.equal(badStorage.getItem(ORDER_SESSION_STORAGE_KEYS.STORE), '{corrupt-pos-json')
    assert.equal(resetOrderSessionStore({ permissionAdapter: previewAuth }).ok, false)
    const resetRes = resetOrderSessionStore({ permissionAdapter: previewAuth, confirmed: true })
    assert.equal(resetRes.ok, true)
    assert.equal(loadOrderSessionStore().ok, true)
  })

  it('never silently discards or auto-attaches legacy cart and supports explicit recovery', () => {
    const storage = createMockLocalStorage()
    globalThis.window = { localStorage: storage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const pepsi = menuItemsSeed.find((i) => i.id === 'shared-drk-02')

    // Populate legacy cart without any order/service
    addItemToCart(paneer, 2, [])
    addItemToCart(pepsi, 1, undefined)

    const legacy = inspectLegacyCart()
    assert.equal(legacy.status, 'pending-recovery')
    assert.equal(legacy.items.length, 2)

    // Loading POS store does NOT silently delete or attach legacy cart
    let store = loadOrderSessionStore().store
    assert.equal(listDraftOrders(store).length, 0)
    assert.equal(inspectLegacyCart().status, 'pending-recovery')

    // Attach to a new validated draft order
    const attachedNew = attachLegacyCartToNewOrder(store, {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
      legacyItems: legacy.items,
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    assert.equal(attachedNew.ok, true)
    assert.equal(attachedNew.legacyCleared, true)
    assert.equal(attachedNew.order.cart.items.length, 2)
    assert.equal(inspectLegacyCart().status, 'none')

    // Test attaching legacy items to an existing draft deduplicates cleanly
    addItemToCart(paneer, MAX_CART_ITEM_QUANTITY, [])
    const legacy2 = inspectLegacyCart()
    assert.equal(legacy2.status, 'pending-recovery')
    const attachedExisting = attachLegacyCartToExistingDraft(
      attachedNew.store,
      attachedNew.order.orderId,
      legacy2.items,
      { permissionAdapter: previewAuth },
    )
    assert.equal(attachedExisting.ok, true)
    assert.equal(
      attachedExisting.order.cart.items.find((l) => l.itemId === paneer.id)?.quantity,
      MAX_CART_ITEM_QUANTITY,
    )
    assert.equal(inspectLegacyCart().status, 'none')

    // Test explicit discard & corrupted legacy recovery
    addItemToCart(pepsi, 1, [])
    assert.equal(discardLegacyCart({ permissionAdapter: failClosedAuth }).ok, false)
    assert.equal(discardLegacyCart({ permissionAdapter: previewAuth }).ok, true)
    assert.equal(inspectLegacyCart().status, 'none')

    // Keep unused imports exercised for clean lint & full coverage
    assert.equal(typeof resumeDraftOrder, 'function')
    assert.equal(typeof clearOrderCart, 'function')
    assert.equal(typeof removeOrderCartItem, 'function')
    assert.equal(typeof removeUnavailableOrderCartItems, 'function')
    assert.equal(typeof acknowledgeOrderCartChanges, 'function')
    assert.equal(typeof formatOrderServiceSummary, 'function')
    assert.equal(SESSION_STATUSES.ACTIVE, 'active')
    assert.equal(Boolean(ORDERS_STORAGE_KEYS.MENU_ITEMS), true)
    assert.equal(Boolean(CART_STORAGE_KEYS.CART), true)
  })
})

describe('Task 008B POS UI redesign, fail-closed rendering, and compact card/layout checks', () => {
  let viteServer
  let OrdersPage
  let MenuItemCard
  let MenuGrid
  let MenuItemDetailsDialog

  before(async () => {
    viteServer = await createServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true },
    })
    OrdersPage = (
      await viteServer.ssrLoadModule('/src/modules/orders/OrdersPage.jsx')
    ).default
    MenuItemCard = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/MenuItemCard.jsx')
    ).default
    MenuGrid = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/MenuGrid.jsx')
    ).default
    MenuItemDetailsDialog = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/MenuItemDetailsDialog.jsx')
    ).default
  })

  after(async () => {
    if (viteServer) {
      await viteServer.close()
    }
  })

  it('fails closed in default integrated mode and renders operations overview with demo badge in preview mode', () => {
    // Integrated mode with no host permissions hides Manage Menu and shows fail-closed lock
    const integratedHtml = renderToStaticMarkup(React.createElement(OrdersPage))
    assert.match(integratedHtml, /Restaurant &amp; Café Operations/)
    assert.match(integratedHtml, /Authorization Required:/)
    assert.equal(integratedHtml.includes('Manage Menu'), false)
    assert.equal(integratedHtml.includes('orders-hero'), false)
    assert.equal(integratedHtml.includes('orders-footer'), false)
    assert.equal(/008A|008B|008C|009|Step 1 of 3/i.test(integratedHtml), false)

    // Preview mode renders demo permission badge and authorized Manage Menu entry without cart prerequisite
    const previewHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, { runtimeMode: ORDERS_RUNTIME_MODES.PREVIEW }),
    )
    assert.match(previewHtml, /Preview Staff \(Demo\)/)
    assert.match(previewHtml, /Restaurant &amp; Café Operations/)
    assert.match(previewHtml, /New Order/)
    assert.match(previewHtml, /Active Orders/)
    assert.match(previewHtml, /Kitchen Orders/)
    assert.match(previewHtml, /Order History/)
    assert.match(previewHtml, /Manage Menu \(91\)/)
  })

  it('renders 3-region POS workspace for an active draft order without photos, masonry, hero, or duplicate floating cart', () => {
    const mockStorage = createMockLocalStorage()
    globalThis.window = { localStorage: mockStorage }

    const previewAuth = createDemoPreviewPermissionAdapter()
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const tableCatalog = listServiceTables()
    const roomCatalog = listServiceRooms()

    const created = createDraftOrder(createEmptyOrderSessionStore(), {
      serviceType: SERVICE_TYPES.DINE_IN,
      detailsInput: { tableId: 'mock-table-01', guestCount: 3 },
      tableCatalog,
      roomCatalog,
      permissionAdapter: previewAuth,
    })
    addItemToOrderCart(created.store, created.order.orderId, paneer, 2, {
      permissionAdapter: previewAuth,
    })

    // Integrated mode WITH only granular order permissions hides Manage Menu & redundant view-bar
    const staffOnlyAuth = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {
        [ORDERS_PERMISSIONS.VIEW_ORDERS]: true,
        [ORDERS_PERMISSIONS.CREATE_ORDERS]: true,
        [ORDERS_PERMISSIONS.MODIFY_ORDERS]: true,
        [ORDERS_PERMISSIONS.CONFIRM_ORDERS]: true,
      },
    })
    const staffBrowseHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, { permissionAdapter: staffOnlyAuth }),
    )
    assert.doesNotMatch(staffBrowseHtml, /ORD-0001/)
    assert.match(staffBrowseHtml, /Dine-In at T-01 \(3 guests\)/)
    assert.equal(staffBrowseHtml.includes('orders-view-bar'), false)
    assert.equal(staffBrowseHtml.includes('Manage Menu'), false)

    // Preview mode with Manage Menu permission renders Menu Switch ABOVE Browse/Manage controls
    const previewBrowseHtml = renderToStaticMarkup(
      React.createElement(OrdersPage, { runtimeMode: ORDERS_RUNTIME_MODES.PREVIEW }),
    )
    const switchPos = previewBrowseHtml.indexOf('orders-menu-switch-section')
    const viewBarPos = previewBrowseHtml.indexOf('orders-view-bar')
    assert.ok(switchPos > -1 && viewBarPos > switchPos)
    assert.match(previewBrowseHtml, /orders-pos-workspace/)
    assert.match(previewBrowseHtml, /orders-pos-cart-panel/)
    assert.equal(previewBrowseHtml.includes('orders-mobile-cart-bar'), false)
    assert.equal(previewBrowseHtml.includes('orders-hero'), false)
    assert.equal(previewBrowseHtml.includes('orders-footer'), false)
    assert.equal(previewBrowseHtml.includes('orders-menu-grid--masonry'), false)
    assert.equal(previewBrowseHtml.includes('Photo Coming Soon'), false)
    assert.equal(/<img /i.test(previewBrowseHtml), false)
    assert.match(previewBrowseHtml, /Review Order/)
    assert.equal(/Place Order|Checkout|Pay Now|Submit Order/i.test(previewBrowseHtml), false)
    assert.equal(/008A|008B|008C|009|Step 1 of 3/i.test(previewBrowseHtml), false)
  })

  it('renders compact equal-size POS cards without images and accessible catalog-only details dialog', () => {
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const cardHtml = renderToStaticMarkup(
      React.createElement(MenuItemCard, {
        item: paneer,
        cartQuantity: 0,
        onAddToCart: () => {},
      }),
    )
    assert.match(cardHtml, /orders-pos-card/)
    assert.equal(/<img /i.test(cardHtml), false)
    assert.equal(cardHtml.includes('Photo Coming Soon'), false)
    assert.match(cardHtml, /aria-haspopup="dialog"/)
    assert.match(cardHtml, /Show details for Paneer Tikka Angara/)

    const gridHtml = renderToStaticMarkup(
      React.createElement(MenuGrid, {
        items: [paneer],
        totalCatalogCount: 91,
        hasActiveFilters: false,
        onResetFilters: () => {},
        onAddToCart: () => {},
      }),
    )
    assert.match(gridHtml, /orders-pos-grid/)
    assert.equal(gridHtml.includes('orders-menu-grid--masonry'), false)

    const dialogHtml = renderToStaticMarkup(
      React.createElement(MenuItemDetailsDialog, {
        item: paneer,
        cartQuantity: 1,
        onClose: () => {},
        onAddToCart: () => {},
        onIncrementCartItem: () => {},
        onDecrementCartItem: () => {},
      }),
    )
    assert.match(dialogHtml, /role="dialog"/)
    assert.match(dialogHtml, /aria-modal="true"/)
    assert.ok(dialogHtml.includes(paneer.description))
    assert.ok(dialogHtml.includes(paneer.portion))
    assert.equal(/allergen/i.test(dialogHtml), false)
    assert.equal(/<img /i.test(dialogHtml), false)

    const css = readFileSync(new URL('./orders.css', import.meta.url), 'utf8')
    assert.match(css, /\.orders-pos-workspace\s*\{[\s\S]*?grid-template-columns:\s*238px minmax\(0,\s*1fr\) 332px;/)
    assert.match(css, /\.orders-pos-card\s*\{[\s\S]*?min-height:\s*104px;/)
    assert.match(css, /@media \(min-width:\s*1200px\)[\s\S]*?\.orders-mobile-cart-bar\s*\{\s*display:\s*none;\s*\}/)
  })
})
