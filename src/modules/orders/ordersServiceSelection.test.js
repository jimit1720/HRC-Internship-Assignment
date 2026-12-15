import assert from 'node:assert/strict'
import { after, afterEach, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import menuItemsSeed from '../../data/menuItems.seed.json' with { type: 'json' }
import serviceDestinationsMock from '../../data/serviceDestinations.mock.json' with { type: 'json' }
import {
  acknowledgeCartChanges,
  addItemToCart,
  CART_STORAGE_KEYS,
  reconcileCartWithCatalog,
  removeUnavailableCartItems,
} from '../../services/cartService.js'
import { ORDERS_STORAGE_KEYS } from '../../services/ordersService.js'
import {
  createEmptyServiceDraft,
  createRoomCatalogAdapter,
  createTableCatalogAdapter,
  defaultRoomCatalogAdapter,
  defaultTableCatalogAdapter,
  evaluateCartServiceProgressionGate,
  getServiceDraftSection,
  getServiceTypeDefinition,
  getServiceTypeDefinitions,
  isValidServiceType,
  listServiceRooms,
  listServiceTables,
  loadServiceDraft,
  ORDERS_WORKSPACE_VIEWS,
  resetServiceDraft,
  selectDraftServiceType,
  SERVICE_DRAFT_SCHEMA_VERSION,
  SERVICE_DRAFT_STORAGE_KEYS,
  SERVICE_TYPE_IDS,
  SERVICE_TYPES,
  TAKEAWAY_PICKUP_PREFERENCES,
  transitionOrdersWorkspaceState,
  updateServiceDraftSection,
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

describe('Task 008A service type identifiers and replaceable mock adapters', () => {
  it('exposes stable dine-in, takeaway, and room-service identifiers and metadata', () => {
    assert.deepEqual(SERVICE_TYPE_IDS, ['dine-in', 'takeaway', 'room-service'])
    assert.equal(SERVICE_TYPES.DINE_IN, 'dine-in')
    assert.equal(SERVICE_TYPES.TAKEAWAY, 'takeaway')
    assert.equal(SERVICE_TYPES.ROOM_SERVICE, 'room-service')

    assert.equal(isValidServiceType('dine-in'), true)
    assert.equal(isValidServiceType('takeaway'), true)
    assert.equal(isValidServiceType('room-service'), true)
    assert.equal(isValidServiceType('delivery'), false)
    assert.equal(isValidServiceType(null), false)

    const defs = getServiceTypeDefinitions()
    assert.equal(defs.length, 3)
    assert.deepEqual(
      defs.map((d) => d.id),
      ['dine-in', 'takeaway', 'room-service'],
    )
    assert.equal(getServiceTypeDefinition('room-service')?.label, 'Room Service')
    assert.equal(getServiceTypeDefinition('unknown'), null)
  })

  it('keeps mock table/room data clearly labeled without live occupancy and supports replaceable adapters', () => {
    assert.equal(serviceDestinationsMock.isMockPlaceholder, true)
    assert.match(serviceDestinationsMock.placeholderNotice, /mock/i)

    const tablesRes = listServiceTables(defaultTableCatalogAdapter)
    assert.equal(tablesRes.ok, true)
    assert.equal(tablesRes.isMock, true)
    assert.ok(tablesRes.items.length >= 4)
    for (const table of tablesRes.items) {
      assert.equal(table.isMock, true)
      assert.equal('occupied' in table, false)
      assert.equal('vacant' in table, false)
      assert.equal('status' in table, false)
    }

    const roomsRes = listServiceRooms(defaultRoomCatalogAdapter)
    assert.equal(roomsRes.ok, true)
    assert.equal(roomsRes.isMock, true)
    assert.ok(roomsRes.items.length >= 4)
    for (const room of roomsRes.items) {
      assert.equal(room.isMock, true)
      assert.equal('occupied' in room, false)
      assert.equal('guestCheckedIn' in room, false)
      assert.equal('status' in room, false)
    }

    // Replaceable adapter overrides mock catalog cleanly
    const customTableAdapter = createTableCatalogAdapter({
      sourceId: 'custom-floor-adapter',
      isMock: false,
      notice: 'Custom test table feed.',
      list: () => [
        { id: 't-99', code: 'T-99', label: 'Patio 99', zone: 'Patio', seatCapacity: 4, isMock: false },
        { id: 't-99', code: 'T-99', label: 'Duplicate ignored' },
        { id: '', code: 'BAD' },
      ],
    })
    const customTables = listServiceTables(customTableAdapter)
    assert.equal(customTables.ok, true)
    assert.equal(customTables.isMock, false)
    assert.equal(customTables.source, 'custom-floor-adapter')
    assert.equal(customTables.items.length, 1)
    assert.equal(customTableAdapter.findById('t-99')?.code, 'T-99')

    // Failing adapter fails safely without throwing
    const failingRoomAdapter = createRoomCatalogAdapter(() => {
      throw new Error('Rooms adapter offline')
    })
    const failedRooms = listServiceRooms(failingRoomAdapter)
    assert.equal(failedRooms.ok, false)
    assert.deepEqual(failedRooms.items, [])
    assert.match(failedRooms.error, /Rooms adapter offline/)
  })
})

describe('Task 008A service draft state, isolation, and LocalStorage recovery', () => {
  it('isolates service-specific values and per-service instructions across service type switches', () => {
    const mockStorage = createMockLocalStorage({
      [ORDERS_STORAGE_KEYS.MENU_ITEMS]: '[]',
      [CART_STORAGE_KEYS.CART]: '[]',
    })
    globalThis.window = { localStorage: mockStorage }

    let draft = createEmptyServiceDraft()
    assert.equal(draft.version, SERVICE_DRAFT_SCHEMA_VERSION)
    assert.equal(draft.selectedServiceType, null)
    assert.equal('orderId' in draft, false)
    assert.equal('paymentStatus' in draft, false)

    // Populate dine-in draft values
    let res = selectDraftServiceType(SERVICE_TYPES.DINE_IN, draft)
    assert.equal(res.ok, true)
    draft = res.draft

    res = updateServiceDraftSection(
      SERVICE_TYPES.DINE_IN,
      {
        tableId: 'mock-table-02',
        tableLabel: 'Table 02 · Garden Banquette',
        guestCount: 4,
        guestName: 'Aarav',
        instructions: 'Serve starters together',
      },
      draft,
    )
    assert.equal(res.ok, true)
    draft = res.draft

    // Switch to takeaway and populate takeaway values without touching dineIn
    res = selectDraftServiceType(SERVICE_TYPES.TAKEAWAY, draft)
    assert.equal(res.ok, true)
    draft = res.draft

    res = updateServiceDraftSection(
      SERVICE_TYPES.TAKEAWAY,
      {
        customerName: 'Meera',
        phone: '9876543210',
        pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED,
        scheduledTime: '19:30',
        instructions: 'Pack chutney separately',
      },
      draft,
    )
    assert.equal(res.ok, true)
    draft = res.draft

    // Switch to room-service and populate roomService values without touching dineIn or takeaway
    res = selectDraftServiceType(SERVICE_TYPES.ROOM_SERVICE, draft)
    assert.equal(res.ok, true)
    draft = res.draft

    res = updateServiceDraftSection(
      SERVICE_TYPES.ROOM_SERVICE,
      {
        roomId: 'mock-room-201',
        roomNumber: '201',
        guestName: 'Kabir',
        instructions: 'Ring bell once',
      },
      draft,
    )
    assert.equal(res.ok, true)
    assert.equal(res.draft.selectedServiceType, SERVICE_TYPES.ROOM_SERVICE)
    assert.equal(res.draft.roomService.roomNumber, '201')

    // Reload from storage and verify every service section remained isolated
    const reloaded = loadServiceDraft()
    assert.equal(reloaded.ok, true)
    assert.equal(reloaded.draft.selectedServiceType, SERVICE_TYPES.ROOM_SERVICE)
    assert.deepEqual(getServiceDraftSection(reloaded.draft, SERVICE_TYPES.DINE_IN), {
      tableId: 'mock-table-02',
      tableLabel: 'Table 02 · Garden Banquette',
      guestCount: 4,
      guestName: 'Aarav',
      instructions: 'Serve starters together',
    })
    assert.deepEqual(getServiceDraftSection(reloaded.draft, SERVICE_TYPES.TAKEAWAY), {
      customerName: 'Meera',
      phone: '9876543210',
      pickupPreference: 'scheduled',
      scheduledTime: '19:30',
      instructions: 'Pack chutney separately',
    })
    assert.deepEqual(getServiceDraftSection(reloaded.draft, SERVICE_TYPES.ROOM_SERVICE), {
      roomId: 'mock-room-201',
      roomNumber: '201',
      guestName: 'Kabir',
      instructions: 'Ring bell once',
    })

    // Cart and menu catalog keys were never modified
    assert.equal(mockStorage.getItem(ORDERS_STORAGE_KEYS.MENU_ITEMS), '[]')
    assert.equal(mockStorage.getItem(CART_STORAGE_KEYS.CART), '[]')
    assert.ok(mockStorage.getItem(SERVICE_DRAFT_STORAGE_KEYS.DRAFT))
  })

  it('handles invalid inputs, storage failures, partial corruption, and full corruption recovery safely', () => {
    // 1. Missing window.localStorage
    delete globalThis.window
    const noStorage = loadServiceDraft()
    assert.equal(noStorage.ok, false)
    assert.equal(noStorage.draft.selectedServiceType, null)

    // 2. Corrupted JSON does not overwrite storage on read and recovers via resetServiceDraft
    for (const badPayload of ['{broken-draft', JSON.stringify(['unexpected-array'])]) {
      const storage = createMockLocalStorage({
        [SERVICE_DRAFT_STORAGE_KEYS.DRAFT]: badPayload,
      })
      globalThis.window = { localStorage: storage }

      const loaded = loadServiceDraft()
      assert.equal(loaded.ok, false)
      assert.equal(loaded.corrupted, true)
      assert.equal(loaded.draft.selectedServiceType, null)
      assert.equal(storage.getItem(SERVICE_DRAFT_STORAGE_KEYS.DRAFT), badPayload)

      const reset = resetServiceDraft()
      assert.equal(reset.ok, true)
      const afterReset = loadServiceDraft()
      assert.equal(afterReset.ok, true)
      assert.equal(afterReset.corrupted, false)
    }

    // 3. Partial field corruption recovers valid fields and warns without crashing
    const partialStorage = createMockLocalStorage({
      [SERVICE_DRAFT_STORAGE_KEYS.DRAFT]: JSON.stringify({
        version: 1,
        selectedServiceType: 'teleport',
        dineIn: {
          tableId: 'mock-table-01',
          guestCount: -3,
          guestName: 'Rohan',
        },
        takeaway: {
          customerName: 'Neha',
          pickupPreference: 'express',
        },
        roomService: 'corrupted-section',
      }),
    })
    globalThis.window = { localStorage: partialStorage }
    const partialLoaded = loadServiceDraft()
    assert.equal(partialLoaded.ok, true)
    assert.equal(partialLoaded.corrupted, false)
    assert.ok(partialLoaded.recoveredFieldsCount >= 4)
    assert.match(partialLoaded.warning, /reset to safe defaults/i)
    assert.equal(partialLoaded.draft.selectedServiceType, null)
    assert.equal(partialLoaded.draft.dineIn.tableId, 'mock-table-01')
    assert.equal(partialLoaded.draft.dineIn.guestCount, null)
    assert.equal(partialLoaded.draft.dineIn.guestName, 'Rohan')
    assert.equal(partialLoaded.draft.takeaway.customerName, 'Neha')
    assert.equal(partialLoaded.draft.takeaway.pickupPreference, 'asap')

    // 4. Write failure rolls back cleanly without mutating caller draft
    const writeFailStorage = createMockLocalStorage({}, { throwOnSet: true })
    globalThis.window = { localStorage: writeFailStorage }
    const base = createEmptyServiceDraft()
    const failedSelect = selectDraftServiceType(SERVICE_TYPES.DINE_IN, base)
    assert.equal(failedSelect.ok, false)
    assert.equal(failedSelect.draft.selectedServiceType, null)
    assert.match(failedSelect.error, /QuotaExceededError/i)

    // 5. Invalid patch field rejected without mutating draft
    const invalidPatch = updateServiceDraftSection(
      SERVICE_TYPES.DINE_IN,
      { guestCount: 0 },
      base,
      { persist: false },
    )
    assert.equal(invalidPatch.ok, false)
    assert.equal(invalidPatch.draft.dineIn.guestCount, null)
  })
})

describe('Task 008A cart progression gating and workspace navigation state', () => {
  it('gates progression on empty/corrupted carts, unresolved unavailable/deleted items, and pending catalog updates', () => {
    const mockStorage = createMockLocalStorage()
    globalThis.window = { localStorage: mockStorage }

    // Empty cart blocked
    const emptyGate = evaluateCartServiceProgressionGate(
      reconcileCartWithCatalog([], menuItemsSeed),
    )
    assert.equal(emptyGate.canProceed, false)
    assert.ok(emptyGate.reasons.includes('empty-cart'))

    // Corrupted cart blocked
    const corruptedGate = evaluateCartServiceProgressionGate(
      reconcileCartWithCatalog([], menuItemsSeed),
      { isCorruptedCart: true },
    )
    assert.equal(corruptedGate.canProceed, false)
    assert.ok(corruptedGate.reasons.includes('corrupted-cart'))

    // Populate cart with two items, then simulate catalog unavailability + price update
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const garlicBread = menuItemsSeed.find((i) => i.id === 'shared-brd-01')
    let cart = addItemToCart(paneer, 1, []).items
    cart = addItemToCart(garlicBread, 1, cart).items

    const mutatedCatalog = menuItemsSeed.map((item) => {
      if (item.id === paneer.id) {
        return { ...item, price: item.price + 25 }
      }
      if (item.id === garlicBread.id) {
        return { ...item, available: false }
      }
      return item
    })

    // Blocked on BOTH unresolved unavailable item AND pending catalog update
    let reconciled = reconcileCartWithCatalog(cart, mutatedCatalog)
    let gate = evaluateCartServiceProgressionGate(reconciled)
    assert.equal(gate.canProceed, false)
    assert.deepEqual(gate.reasons, [
      'unresolved-unavailable-items',
      'pending-catalog-updates',
    ])

    // Navigation transition blocks entry while gate fails
    const blockedNav = transitionOrdersWorkspaceState(
      { activeView: ORDERS_WORKSPACE_VIEWS.BROWSE, isCartOpen: true },
      { type: 'OPEN_SERVICE_SELECTION', reconciledCart: reconciled },
    )
    assert.equal(blockedNav.activeView, ORDERS_WORKSPACE_VIEWS.BROWSE)
    assert.equal(blockedNav.isCartOpen, true)
    assert.ok(blockedNav.navigationError.length > 0)

    // Remove unavailable item -> still blocked on pending catalog update!
    cart = removeUnavailableCartItems(mutatedCatalog, cart).items
    reconciled = reconcileCartWithCatalog(cart, mutatedCatalog)
    gate = evaluateCartServiceProgressionGate(reconciled)
    assert.equal(gate.canProceed, false)
    assert.deepEqual(gate.reasons, ['pending-catalog-updates'])

    // Acknowledge catalog updates -> gate passes!
    cart = acknowledgeCartChanges(mutatedCatalog, cart).items
    reconciled = reconcileCartWithCatalog(cart, mutatedCatalog)
    gate = evaluateCartServiceProgressionGate(reconciled)
    assert.equal(gate.canProceed, true)
    assert.deepEqual(gate.reasons, [])

    // Navigation succeeds -> opens service-selection, closes drawer; back to cart/menu preserves state
    const entered = transitionOrdersWorkspaceState(
      { activeView: ORDERS_WORKSPACE_VIEWS.BROWSE, isCartOpen: true },
      { type: 'OPEN_SERVICE_SELECTION', reconciledCart: reconciled },
    )
    assert.equal(entered.activeView, ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION)
    assert.equal(entered.isCartOpen, false)
    assert.equal(entered.navigationError, '')

    const backToCart = transitionOrdersWorkspaceState(entered, { type: 'BACK_TO_CART' })
    assert.equal(backToCart.isCartOpen, true)
    assert.equal(backToCart.activeView, ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION)

    const backToMenu = transitionOrdersWorkspaceState(entered, { type: 'BACK_TO_MENU' })
    assert.equal(backToMenu.activeView, ORDERS_WORKSPACE_VIEWS.BROWSE)
    assert.equal(backToMenu.isCartOpen, false)
  })
})

describe('Task 008A CartDrawer gating and ServiceSelectionView UI regression checks', () => {
  let viteServer
  let CartDrawer
  let ServiceSelectionView

  before(async () => {
    viteServer = await createServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true },
    })
    CartDrawer = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/CartDrawer.jsx')
    ).default
    ServiceSelectionView = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/ServiceSelectionView.jsx')
    ).default
  })

  after(async () => {
    if (viteServer) {
      await viteServer.close()
    }
  })

  it('renders CartDrawer Continue to Service enabled for valid reconciled cart and disabled when gated', () => {
    const validReconciled = {
      lines: [
        {
          itemId: 'menu-str-01',
          quantity: 1,
          status: 'available',
          isOrderable: true,
          name: 'Paneer Tikka Angara',
          unitPrice: 345,
          lineTotal: 345,
          currency: 'INR',
          dietary: 'veg',
          portion: '6 pcs',
          kitchenStation: 'Tandoor',
          menuIds: ['restaurant'],
          priceChanged: false,
          previousPrice: null,
          nameChanged: false,
          previousName: null,
          issues: [],
          statusMessage: '',
        },
      ],
      lineCount: 1,
      totalQuantity: 1,
      orderableQuantity: 1,
      subtotalINR: 345,
      unavailableCount: 0,
      deletedCount: 0,
      editedCount: 0,
      hasBlockingIssues: false,
      hasChanges: false,
    }

    const validHtml = renderToStaticMarkup(
      React.createElement(CartDrawer, {
        isOpen: true,
        reconciledCart: validReconciled,
        menuDefinitions: [],
        onClose: () => {},
        onProceedToService: () => {},
        onDismissError: () => {},
        onDismissWarning: () => {},
        onIncrementItem: () => {},
        onDecrementItem: () => {},
        onRemoveItem: () => {},
        onClearCart: () => ({ ok: true }),
        onRemoveUnavailableItems: () => {},
        onAcknowledgeChanges: () => {},
      }),
    )
    assert.match(validHtml, /Review Order/)
    assert.equal(/disabled="" aria-disabled="true"[^>]*>Review Order/.test(validHtml), false)
    assert.match(validHtml, /Continue Browsing/)
    assert.equal(/Place Order|Checkout/i.test(validHtml), false)

    const pendingEditHtml = renderToStaticMarkup(
      React.createElement(CartDrawer, {
        isOpen: true,
        reconciledCart: {
          ...validReconciled,
          editedCount: 1,
          hasChanges: true,
        },
        menuDefinitions: [],
        onClose: () => {},
        onProceedToService: () => {},
        onDismissError: () => {},
        onDismissWarning: () => {},
        onIncrementItem: () => {},
        onDecrementItem: () => {},
        onRemoveItem: () => {},
        onClearCart: () => ({ ok: true }),
        onRemoveUnavailableItems: () => {},
        onAcknowledgeChanges: () => {},
      }),
    )
    assert.match(pendingEditHtml, /disabled="" aria-disabled="true"[^>]*>Review Order/)
    assert.match(pendingEditHtml, /Accept pending catalog price or name updates/i)
  })

  it('renders ServiceSelectionView overview and inline expanded service choices with explicit selection and no fake submission', () => {
    const overviewHtml = renderToStaticMarkup(
      React.createElement(ServiceSelectionView, {
        orderStore: {
          version: 2,
          nextOrderSeq: 1,
          nextTokenSeq: 101,
          nextKotSeq: 1,
          nextBillSeq: 1,
          activeOrderId: null,
          sessionsById: {},
          ordersById: {},
          kotsById: {},
          billsById: {},
          retiredTokens: {},
        },
        draftOrders: [],
        menuItems: menuItemsSeed,
        tableCatalog: listServiceTables(),
        roomCatalog: listServiceRooms(),
        canManageOrders: true,
        canManageMenu: true,
        onCreateOrder: () => {},
        onResumeDraft: () => {},
        onOpenManageMenu: () => {},
      }),
    )

    assert.match(overviewHtml, /Restaurant &amp; Café Operations/)
    assert.match(overviewHtml, /New Order/)
    assert.match(overviewHtml, /Active Orders/)
    assert.match(overviewHtml, /Kitchen Orders/)
    assert.match(overviewHtml, /Order History/)
    assert.match(overviewHtml, /Manage Menu \(91\)/)
    assert.equal(/008A|008B|008C|009|Step 1 of 3/i.test(overviewHtml), false)
    assert.equal(/Place Order|Checkout|Pay Now|Submit Order/i.test(overviewHtml), false)

    // Inline expanded New Order hides other tiles and renders 3 horizontal service choices with no preselected table
    const expandedHtml = renderToStaticMarkup(
      React.createElement(ServiceSelectionView, {
        orderStore: {
          version: 2,
          nextOrderSeq: 1,
          nextTokenSeq: 101,
          nextKotSeq: 1,
          nextBillSeq: 1,
          activeOrderId: null,
          sessionsById: {},
          ordersById: {},
          kotsById: {},
          billsById: {},
          retiredTokens: {},
        },
        draftOrders: [],
        menuItems: menuItemsSeed,
        tableCatalog: listServiceTables(),
        roomCatalog: listServiceRooms(),
        canManageOrders: true,
        canManageMenu: true,
        initialExpandedNewOrder: true,
        onCreateOrder: () => {},
        onResumeDraft: () => {},
        onOpenManageMenu: () => {},
      }),
    )
    assert.match(expandedHtml, /role="radiogroup"/)
    assert.match(expandedHtml, /data-service-type="dine-in"/)
    assert.match(expandedHtml, /data-service-type="takeaway"/)
    assert.match(expandedHtml, /data-service-type="room-service"/)
    assert.match(expandedHtml, /<option value="" selected="">Select a table<\/option>/)
    assert.match(expandedHtml, /T-01 \(2 seats, Window Two-Top\)/)
    assert.doesNotMatch(expandedHtml, /Mock Table Reference:/)
    assert.equal(expandedHtml.includes('orders-overview-grid'), false)

    // Corrupted draft storage renders explicit recovery button only with recovery capability
    const corruptedHtml = renderToStaticMarkup(
      React.createElement(ServiceSelectionView, {
        orderStore: {
          version: 1,
          nextOrderSeq: 1,
          nextTokenSeq: 101,
          activeOrderId: null,
          sessionsById: {},
          ordersById: {},
          retiredTokens: {},
        },
        draftOrders: [],
        menuItems: menuItemsSeed,
        tableCatalog: listServiceTables(),
        roomCatalog: listServiceRooms(),
        canManageOrders: true,
        canRecoverStorage: true,
        isStoreCorrupted: true,
        onResetCorruptedStore: () => {},
      }),
    )
    assert.match(corruptedHtml, /Recover Corrupted Storage/)
  })
})
