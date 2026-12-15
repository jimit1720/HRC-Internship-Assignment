import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import menuItemsSeed from '../../data/menuItems.seed.json' with { type: 'json' }
import {
  acknowledgeCartChanges,
  addItemToCart,
  CART_SCHEMA_VERSION,
  CART_STORAGE_KEYS,
  clearCart,
  decrementCartItem,
  incrementCartItem,
  isValidCartQuantity,
  loadCart,
  MAX_CART_ITEM_QUANTITY,
  reconcileCartWithCatalog,
  removeCartItem,
  removeUnavailableCartItems,
  saveCart,
  updateCartItemQuantity,
} from '../../services/cartService.js'
import {
  getFocusableElements,
  resolveDrawerReturnFocus,
  trapFocusOnTab,
} from './components/cartFocusTrap.js'
import { createDemoPreviewPermissionAdapter } from '../../services/ordersPermissionAdapter.js'
import {
  createMenuItem,
  deleteMenuItem,
  getMenuItemsForMenu,
  ORDERS_STORAGE_KEYS,
  toggleMenuItemAvailability,
  updateMenuItem,
} from '../../services/ordersService.js'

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

describe('Shared cart service: add, increment/decrement, remove, and clear', () => {
  it('adds available items, increments/decrements quantities, removes lines, and clears cart', () => {
    const mockStorage = createMockLocalStorage()
    globalThis.window = { localStorage: mockStorage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const coffee = menuItemsSeed.find((i) => i.id === 'menu-caf-01')

    const add1 = addItemToCart(paneer, 1, [])
    assert.equal(add1.ok, true)
    assert.equal(add1.items.length, 1)
    assert.equal(add1.line.quantity, 1)

    const add2 = addItemToCart(coffee, 2, add1.items)
    assert.equal(add2.ok, true)
    assert.equal(add2.items.length, 2)

    const inc = incrementCartItem(paneer.id, add2.items, { catalogItems: menuItemsSeed })
    assert.equal(inc.ok, true)
    assert.equal(inc.line.quantity, 2)

    let reconciled = reconcileCartWithCatalog(inc.items, menuItemsSeed)
    assert.equal(reconciled.totalQuantity, 4)
    assert.equal(reconciled.subtotalINR, paneer.price * 2 + coffee.price * 2)

    // Decrement paneer from 2 -> 1
    const dec1 = decrementCartItem(paneer.id, inc.items)
    assert.equal(dec1.ok, true)
    assert.equal(dec1.line.quantity, 1)

    // Decrement paneer from 1 -> removes line completely
    const dec2 = decrementCartItem(paneer.id, dec1.items)
    assert.equal(dec2.ok, true)
    assert.equal(dec2.items.length, 1)
    assert.equal(dec2.items[0].itemId, coffee.id)

    // Explicit remove
    const rem = removeCartItem(coffee.id, dec2.items)
    assert.equal(rem.ok, true)
    assert.deepEqual(rem.items, [])

    // Add again and clear
    const readded = addItemToCart(paneer, 3, rem.items)
    assert.equal(readded.ok, true)
    const cleared = clearCart(readded.items)
    assert.equal(cleared.ok, true)
    assert.deepEqual(cleared.items, [])

    const reloaded = loadCart()
    assert.equal(reloaded.ok, true)
    assert.deepEqual(reloaded.items, [])
  })

  it('rejects adding unavailable items while keeping cart state unchanged', () => {
    const mockStorage = createMockLocalStorage()
    globalThis.window = { localStorage: mockStorage }

    const unavailableArancini = menuItemsSeed.find((i) => i.id === 'menu-str-04')
    assert.equal(unavailableArancini.available, false)

    const res = addItemToCart(unavailableArancini, 1, [])
    assert.equal(res.ok, false)
    assert.match(res.error, /unavailable/i)
    assert.deepEqual(res.items, [])
    assert.equal(mockStorage.getItem(CART_STORAGE_KEYS.CART), null)
  })
})

describe('Shared cart deduplication across Restaurant and Café menus', () => {
  it('never duplicates shared item records when switching menus and computes combined INR totals', () => {
    const mockStorage = createMockLocalStorage()
    globalThis.window = { localStorage: mockStorage }

    // Shared item projected from Restaurant menu, then same item projected from Café menu
    const restProjectedGarlicBread = getMenuItemsForMenu(
      menuItemsSeed,
      'restaurant',
    ).find((i) => i.id === 'shared-brd-01')
    const cafeProjectedGarlicBread = getMenuItemsForMenu(
      menuItemsSeed,
      'cafe',
    ).find((i) => i.id === 'shared-brd-01')

    assert.ok(restProjectedGarlicBread)
    assert.ok(cafeProjectedGarlicBread)
    assert.notEqual(
      restProjectedGarlicBread.categoryId,
      cafeProjectedGarlicBread.categoryId,
    )

    const step1 = addItemToCart(restProjectedGarlicBread, 1, [])
    assert.equal(step1.ok, true)
    assert.equal(step1.items.length, 1)

    const step2 = addItemToCart(cafeProjectedGarlicBread, 2, step1.items)
    assert.equal(step2.ok, true)
    assert.equal(step2.items.length, 1)
    assert.equal(step2.items[0].itemId, 'shared-brd-01')
    assert.equal(step2.items[0].quantity, 3)

    // Add a Restaurant-only dish and a Café-only dish
    const restOnly = getMenuItemsForMenu(menuItemsSeed, 'restaurant').find(
      (i) => i.id === 'menu-str-01',
    )
    const cafeOnly = getMenuItemsForMenu(menuItemsSeed, 'cafe').find(
      (i) => i.id === 'cafe-piz-01',
    )

    const step3 = addItemToCart(restOnly, 1, step2.items)
    const step4 = addItemToCart(cafeOnly, 1, step3.items)
    assert.equal(step4.ok, true)
    assert.equal(step4.items.length, 3)

    const reconciled = reconcileCartWithCatalog(step4.items, menuItemsSeed)
    assert.equal(reconciled.lineCount, 3)
    assert.equal(reconciled.totalQuantity, 5)
    assert.equal(
      reconciled.subtotalINR,
      restProjectedGarlicBread.price * 3 + restOnly.price + cafeOnly.price,
    )
  })
})

describe('Reload persistence, separate storage key, and catalog reconciliation', () => {
  it('persists cart across reloads under separate key without touching menu catalog storage', () => {
    const mockStorage = createMockLocalStorage({
      [ORDERS_STORAGE_KEYS.MENU_ITEMS]: '[]',
    })
    globalThis.window = { localStorage: mockStorage }

    const basque = menuItemsSeed.find((i) => i.id === 'shared-des-01') // ₹355
    const pepsi = menuItemsSeed.find((i) => i.id === 'shared-drk-02') // ₹85

    const s1 = addItemToCart(basque, 2)
    assert.equal(s1.ok, true)
    const s2 = addItemToCart(pepsi, 1)
    assert.equal(s2.ok, true)

    assert.equal(mockStorage.getItem(ORDERS_STORAGE_KEYS.MENU_ITEMS), '[]')
    const rawSaved = mockStorage.getItem(CART_STORAGE_KEYS.CART)
    assert.ok(rawSaved)
    const parsedSaved = JSON.parse(rawSaved)
    assert.equal(parsedSaved.version, CART_SCHEMA_VERSION)
    assert.equal(parsedSaved.items.length, 2)

    // Simulate reload by loading from storage cleanly
    const reloaded = loadCart()
    assert.equal(reloaded.ok, true)
    assert.equal(reloaded.items.length, 2)
    assert.equal(reloaded.items[0].quantity, 2)
    assert.equal(reloaded.items[1].quantity, 1)

    const reconciled = reconcileCartWithCatalog(reloaded.items, menuItemsSeed)
    assert.equal(reconciled.subtotalINR, 355 * 2 + 85)
  })

  it('reconciles unavailable, deleted, and price-edited items non-destructively', () => {
    const mockStorage = createMockLocalStorage()
    globalThis.window = { localStorage: mockStorage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01') // ₹345
    const garlicBread = menuItemsSeed.find((i) => i.id === 'shared-brd-01') // ₹185
    const pepsi = menuItemsSeed.find((i) => i.id === 'shared-drk-02') // ₹85

    let cart = addItemToCart(paneer, 2, []).items
    cart = addItemToCart(garlicBread, 1, cart).items
    cart = addItemToCart(pepsi, 3, cart).items

    // Simulate catalog changes:
    // - paneer price updated 345 -> 380 & renamed
    // - garlicBread toggled unavailable
    // - pepsi deleted from catalog
    const mutatedCatalog = menuItemsSeed
      .filter((i) => i.id !== pepsi.id)
      .map((i) => {
        if (i.id === paneer.id) {
          return { ...i, price: 380, name: 'Paneer Tikka Angara (Special)' }
        }
        if (i.id === garlicBread.id) {
          return { ...i, available: false }
        }
        return i
      })

    const reconciled = reconcileCartWithCatalog(cart, mutatedCatalog)
    assert.equal(reconciled.lineCount, 3)
    assert.equal(reconciled.totalQuantity, 6)
    assert.equal(reconciled.orderableQuantity, 2)
    assert.equal(reconciled.subtotalINR, 380 * 2)
    assert.equal(reconciled.unavailableCount, 1)
    assert.equal(reconciled.deletedCount, 1)
    assert.equal(reconciled.editedCount, 1)
    assert.equal(reconciled.hasBlockingIssues, true)
    assert.equal(reconciled.hasChanges, true)

    const paneerLine = reconciled.lines.find((l) => l.itemId === paneer.id)
    assert.equal(paneerLine.priceChanged, true)
    assert.equal(paneerLine.previousPrice, 345)
    assert.equal(paneerLine.nameChanged, true)

    // Cannot increment unavailable item or deleted item when checked against live catalog
    const incUnavailable = incrementCartItem(garlicBread.id, cart, {
      catalogItems: mutatedCatalog,
    })
    assert.equal(incUnavailable.ok, false)
    assert.match(incUnavailable.error, /unavailable/i)

    const incDeleted = incrementCartItem(pepsi.id, cart, {
      catalogItems: mutatedCatalog,
    })
    assert.equal(incDeleted.ok, false)
    assert.match(incDeleted.error, /no longer on the menu/i)

    // Acknowledge edits syncs snapshot; removeUnavailableCartItems clears blocked lines only
    const acked = acknowledgeCartChanges(mutatedCatalog, cart)
    assert.equal(acked.ok, true)
    const afterAck = reconcileCartWithCatalog(acked.items, mutatedCatalog)
    assert.equal(afterAck.editedCount, 0)
    assert.equal(afterAck.hasBlockingIssues, true)

    const cleaned = removeUnavailableCartItems(mutatedCatalog, acked.items)
    assert.equal(cleaned.ok, true)
    assert.equal(cleaned.removedCount, 2)
    assert.equal(cleaned.items.length, 1)
    assert.equal(cleaned.items[0].itemId, paneer.id)
  })
})

describe('Invalid quantities and LocalStorage failure resilience', () => {
  it('rejects invalid quantities in add, update, and saveCart without mutating cart', () => {
    const mockStorage = createMockLocalStorage()
    globalThis.window = { localStorage: mockStorage }

    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')
    const initial = addItemToCart(paneer, 2, [])
    assert.equal(initial.ok, true)

    const invalidQuantities = [
      0,
      -1,
      -10,
      1.5,
      NaN,
      Infinity,
      -Infinity,
      '2',
      null,
      {},
      MAX_CART_ITEM_QUANTITY + 1,
    ]

    for (const badQty of invalidQuantities) {
      assert.equal(isValidCartQuantity(badQty), false)

      const addBad = addItemToCart(paneer, badQty, initial.items)
      assert.equal(addBad.ok, false)
      assert.equal(addBad.items[0].quantity, 2)

      const updBad = updateCartItemQuantity(paneer.id, badQty, initial.items)
      assert.equal(updBad.ok, false)
      assert.equal(updBad.items[0].quantity, 2)
    }

    // Overflowing cumulative quantity on add is rejected
    const overflowAdd = addItemToCart(paneer, MAX_CART_ITEM_QUANTITY, initial.items)
    assert.equal(overflowAdd.ok, false)
    assert.equal(overflowAdd.items[0].quantity, 2)

    // saveCart rejects duplicate IDs or malformed entries atomically
    const dupSave = saveCart([initial.items[0], initial.items[0]])
    assert.equal(dupSave.ok, false)
    assert.match(dupSave.error, /Duplicate cart entry/i)

    const invalidSave = saveCart([{ itemId: 'menu-str-01', quantity: 0, snapshot: { name: 'X', price: 10 } }])
    assert.equal(invalidSave.ok, false)
  })

  it('handles storage read/write failures and corrupted JSON safely without crashing', () => {
    const paneer = menuItemsSeed.find((i) => i.id === 'menu-str-01')

    // 1. Missing window.localStorage
    delete globalThis.window
    const noStorageLoad = loadCart()
    assert.equal(noStorageLoad.ok, false)
    assert.deepEqual(noStorageLoad.items, [])
    const noStorageAdd = addItemToCart(paneer, 1, [])
    assert.equal(noStorageAdd.ok, false)
    assert.deepEqual(noStorageAdd.items, [])

    // 2. Corrupted JSON is reported without overwriting stored payload
    const corruptStorage = createMockLocalStorage({
      [CART_STORAGE_KEYS.CART]: '{broken-cart-json',
    })
    globalThis.window = { localStorage: corruptStorage }
    const corruptLoad = loadCart()
    assert.equal(corruptLoad.ok, false)
    assert.equal(corruptLoad.corrupted, true)
    assert.deepEqual(corruptLoad.items, [])
    assert.equal(corruptStorage.getItem(CART_STORAGE_KEYS.CART), '{broken-cart-json')

    // 3. Partial corruption skips invalid entries while merging/preserving valid ones
    const partialStorage = createMockLocalStorage({
      [CART_STORAGE_KEYS.CART]: JSON.stringify({
        version: 1,
        items: [
          null,
          { itemId: '', quantity: 2, snapshot: { name: 'Bad', price: 50 } },
          { itemId: 'bad-qty', quantity: -3, snapshot: { name: 'Bad Qty', price: 50 } },
          {
            itemId: paneer.id,
            quantity: 2,
            snapshot: { name: paneer.name, price: paneer.price },
          },
        ],
      }),
    })
    globalThis.window = { localStorage: partialStorage }
    const partialLoad = loadCart()
    assert.equal(partialLoad.ok, true)
    assert.equal(partialLoad.skippedInvalidCount, 3)
    assert.equal(partialLoad.items.length, 1)
    assert.equal(partialLoad.items[0].itemId, paneer.id)

    // 4. Write failure (QuotaExceededError) leaves prior storage and caller cart intact
    const initialSerialized = JSON.stringify({
      version: 1,
      updatedAt: '2026-12-10T10:00:00.000Z',
      items: partialLoad.items,
    })
    const writeFailStorage = createMockLocalStorage(
      { [CART_STORAGE_KEYS.CART]: initialSerialized },
      { throwOnSet: true },
    )
    globalThis.window = { localStorage: writeFailStorage }

    const failedInc = incrementCartItem(paneer.id, partialLoad.items)
    assert.equal(failedInc.ok, false)
    assert.match(failedInc.error, /QuotaExceededError/i)
    assert.equal(failedInc.items[0].quantity, 2)
    assert.equal(writeFailStorage.getItem(CART_STORAGE_KEYS.CART), initialSerialized)

    const failedClear = clearCart(partialLoad.items)
    assert.equal(failedClear.ok, false)
    assert.equal(failedClear.items.length, 1)
    assert.equal(writeFailStorage.getItem(CART_STORAGE_KEYS.CART), initialSerialized)

    // 5. Storage read exception handled safely
    const readFailStorage = createMockLocalStorage({}, { throwOnGet: true })
    globalThis.window = { localStorage: readFailStorage }
    const readFailLoad = loadCart()
    assert.equal(readFailLoad.ok, false)
    assert.match(readFailLoad.error, /SecurityError/i)
    assert.deepEqual(readFailLoad.items, [])
  })

  it('synchronizes shared cart across CRUD create, edit, availability toggle, and delete flows', () => {
    const mockStorage = createMockLocalStorage()
    globalThis.window = { localStorage: mockStorage }
    const previewAuth = createDemoPreviewPermissionAdapter()

    // 1. Create a shared item in the central catalog
    const created = createMenuItem(
      {
        name: 'Artisan Cold Brew Tonic',
        price: 210,
        dietary: 'vegan',
        available: true,
        menuMemberships: {
          restaurant: { categoryId: 'drinks', subcategoryId: 'coolers' },
          cafe: { categoryId: 'coffee', subcategoryId: 'cold-brew-iced' },
        },
      },
      [...menuItemsSeed],
      { permissionAdapter: previewAuth },
    )
    assert.equal(created.ok, true)
    let catalog = created.items

    // 2. Add from Restaurant projection, then from Café projection -> single deduplicated cart line
    const restView = getMenuItemsForMenu(catalog, 'restaurant').find(
      (i) => i.id === created.item.id,
    )
    const cafeView = getMenuItemsForMenu(catalog, 'cafe').find(
      (i) => i.id === created.item.id,
    )
    let cart = addItemToCart(restView, 1, []).items
    cart = addItemToCart(cafeView, 2, cart).items
    assert.equal(cart.length, 1)
    assert.equal(cart[0].quantity, 3)

    // 3. Edit price, name, and membership -> cart reconciles live price/name/menuIds immediately
    const edited = updateMenuItem(
      created.item.id,
      {
        name: 'Citrus Cold Brew Tonic',
        price: 240,
        menuMemberships: {
          cafe: { categoryId: 'coffee', subcategoryId: 'cold-brew-iced' },
        },
      },
      catalog,
      { permissionAdapter: previewAuth },
    )
    assert.equal(edited.ok, true)
    catalog = edited.items

    let reconciled = reconcileCartWithCatalog(cart, catalog)
    assert.equal(reconciled.editedCount, 1)
    assert.equal(reconciled.subtotalINR, 720)
    assert.equal(reconciled.lines[0].name, 'Citrus Cold Brew Tonic')
    assert.equal(reconciled.lines[0].previousPrice, 210)
    assert.deepEqual(reconciled.lines[0].menuIds, ['cafe'])

    cart = acknowledgeCartChanges(catalog, cart).items
    assert.equal(reconcileCartWithCatalog(cart, catalog).editedCount, 0)

    // 4. Toggle unavailable -> excluded from subtotal, then toggle back available -> restored
    const toggledOff = toggleMenuItemAvailability(created.item.id, false, catalog, {
      permissionAdapter: previewAuth,
    })
    assert.equal(toggledOff.ok, true)
    catalog = toggledOff.items
    reconciled = reconcileCartWithCatalog(cart, catalog)
    assert.equal(reconciled.unavailableCount, 1)
    assert.equal(reconciled.subtotalINR, 0)

    const toggledOn = toggleMenuItemAvailability(created.item.id, true, catalog, {
      permissionAdapter: previewAuth,
    })
    assert.equal(toggledOn.ok, true)
    catalog = toggledOn.items
    reconciled = reconcileCartWithCatalog(cart, catalog)
    assert.equal(reconciled.unavailableCount, 0)
    assert.equal(reconciled.subtotalINR, 720)

    // 5. Delete item -> marked deleted in cart and removed cleanly via removeUnavailableCartItems
    const deleted = deleteMenuItem(created.item.id, catalog, {
      permissionAdapter: previewAuth,
    })
    assert.equal(deleted.ok, true)
    catalog = deleted.items
    reconciled = reconcileCartWithCatalog(cart, catalog)
    assert.equal(reconciled.deletedCount, 1)
    assert.equal(reconciled.subtotalINR, 0)

    const cleaned = removeUnavailableCartItems(catalog, cart)
    assert.equal(cleaned.ok, true)
    assert.equal(cleaned.removedCount, 1)
    assert.deepEqual(cleaned.items, [])
  })

  it('recovers cleanly from corrupted LocalStorage payloads upon explicit reset without losing new writes', () => {
    for (const badPayload of ['{not-json', JSON.stringify({ version: 1, items: 'not-an-array' })]) {
      const storage = createMockLocalStorage({
        [CART_STORAGE_KEYS.CART]: badPayload,
      })
      globalThis.window = { localStorage: storage }

      const initial = loadCart()
      assert.equal(initial.ok, false)
      assert.equal(initial.corrupted, true)
      assert.deepEqual(initial.items, [])
      // Never overwrites corrupted payload during read
      assert.equal(storage.getItem(CART_STORAGE_KEYS.CART), badPayload)

      // Explicit reset recovers storage to clean versioned empty cart
      const reset = clearCart(initial.items)
      assert.equal(reset.ok, true)
      assert.deepEqual(reset.items, [])

      const afterReset = loadCart()
      assert.equal(afterReset.ok, true)
      assert.equal(afterReset.corrupted, false)
      assert.deepEqual(afterReset.items, [])
    }
  })
})

describe('Task 007B-4 CartDrawer focus trap and return-focus helpers', () => {
  function createFocusNode({
    id,
    disabled = false,
    hidden = false,
    ariaHidden = false,
    tabindex = null,
    connected = true,
    onFocus,
  }) {
    const node = {
      id,
      disabled,
      isConnected: connected,
      focused: false,
      getAttribute(name) {
        if (name === 'tabindex') {
          return tabindex
        }
        if (name === 'aria-hidden') {
          return ariaHidden ? 'true' : null
        }
        return null
      },
      hasAttribute(name) {
        return name === 'hidden' && hidden
      },
      closest(selector) {
        if (hidden && selector.includes('[hidden]')) {
          return node
        }
        if (ariaHidden && selector.includes('[aria-hidden="true"]')) {
          return node
        }
        return null
      },
      focus() {
        node.focused = true
        onFocus?.(node)
      },
    }
    return node
  }

  it('traps Tab and Shift+Tab inside drawer container and ignores disabled/hidden controls', () => {
    let activeElement = null
    const setActive = (node) => {
      activeElement = node
    }

    const closeBtn = createFocusNode({ id: 'close', onFocus: setActive })
    const disabledInc = createFocusNode({ id: 'inc-blocked', disabled: true, onFocus: setActive })
    const hiddenEl = createFocusNode({ id: 'hidden-btn', hidden: true, onFocus: setActive })
    const removeBtn = createFocusNode({ id: 'remove', onFocus: setActive })
    const continueBtn = createFocusNode({ id: 'continue', onFocus: setActive })

    const nodes = [closeBtn, disabledInc, hiddenEl, removeBtn, continueBtn]
    const container = {
      focused: false,
      focus() {
        container.focused = true
        activeElement = container
      },
      contains(target) {
        return target === container || nodes.includes(target)
      },
      querySelectorAll() {
        return nodes
      },
    }
    const mockDoc = {
      get activeElement() {
        return activeElement
      },
      contains(target) {
        return Boolean(target?.isConnected)
      },
    }

    const focusable = getFocusableElements(container)
    assert.deepEqual(
      focusable.map((n) => n.id),
      ['close', 'remove', 'continue'],
    )

    // Tab on last element wraps to first
    activeElement = continueBtn
    let prevented = false
    const wrappedForward = trapFocusOnTab(
      { key: 'Tab', shiftKey: false, preventDefault: () => { prevented = true } },
      container,
      mockDoc,
    )
    assert.equal(wrappedForward, true)
    assert.equal(prevented, true)
    assert.equal(activeElement, closeBtn)

    // Shift+Tab on first element wraps to last
    prevented = false
    const wrappedBackward = trapFocusOnTab(
      { key: 'Tab', shiftKey: true, preventDefault: () => { prevented = true } },
      container,
      mockDoc,
    )
    assert.equal(wrappedBackward, true)
    assert.equal(prevented, true)
    assert.equal(activeElement, continueBtn)

    // Tab on middle element does not intercept
    activeElement = removeBtn
    prevented = false
    const middleTab = trapFocusOnTab(
      { key: 'Tab', shiftKey: false, preventDefault: () => { prevented = true } },
      container,
      mockDoc,
    )
    assert.equal(middleTab, false)
    assert.equal(prevented, false)

    // External focus pulls back to first (Tab) or last (Shift+Tab)
    activeElement = createFocusNode({ id: 'outside', onFocus: setActive })
    prevented = false
    const pulledIn = trapFocusOnTab(
      { key: 'Tab', shiftKey: false, preventDefault: () => { prevented = true } },
      container,
      mockDoc,
    )
    assert.equal(pulledIn, true)
    assert.equal(prevented, true)
    assert.equal(activeElement, closeBtn)
  })

  it('restores focus to actual trigger when usable or safe fallback when trigger is unmounted', () => {
    const viewCartTrigger = createFocusNode({ id: 'view-cart', connected: true })
    const unmountedAlertTrigger = createFocusNode({ id: 'alert-open-cart', connected: false })
    const collapsedFallback = createFocusNode({ id: 'collapsed-cart', connected: true })
    const disabledFallback = createFocusNode({ id: 'disabled-fallback', disabled: true, connected: true })

    assert.equal(
      resolveDrawerReturnFocus({
        triggerElement: viewCartTrigger,
        fallbackElement: collapsedFallback,
      }),
      viewCartTrigger,
    )

    assert.equal(
      resolveDrawerReturnFocus({
        triggerElement: unmountedAlertTrigger,
        fallbackElement: collapsedFallback,
      }),
      collapsedFallback,
    )

    assert.equal(
      resolveDrawerReturnFocus({
        triggerElement: unmountedAlertTrigger,
        fallbackElement: disabledFallback,
      }),
      null,
    )
  })
})
