import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import menuItemsSeed from '../../data/menuItems.seed.json' with { type: 'json' }
import {
  createDraftOrder,
  createEmptyOrderSessionStore,
} from '../../services/orderSessionService.js'
import { createDemoPreviewPermissionAdapter, ORDERS_RUNTIME_MODES } from '../../services/ordersPermissionAdapter.js'
import {
  extractMenuCategories,
  extractMenuSubcategories,
  getMenuDefinitions,
  getMenuItemsForMenu,
  groupMenuItemsByCategory,
  ORDERS_STORAGE_KEYS,
} from '../../services/ordersService.js'
import { listServiceRooms, listServiceTables, SERVICE_TYPES } from '../../services/serviceSelectionService.js'
import {
  BROWSE_MENU_STORAGE_KEY,
  formatFormValidationSummary,
  groupSubcategoriesByCategory,
  loadSelectedBrowseMenuId,
  makeSubcategorySelectionKey,
  resolveManageDefaultScope,
  saveSelectedBrowseMenuId,
} from './components/filterControls.js'
import {
  computeMasonryLayout,
  ensureFocusedMasonryControlVisible,
} from './components/masonryLayout.js'
import {
  fitTitleElement,
  fitTitleToBox,
  segmentNonbreakingText,
  tokenizeTitleForWrapping,
} from './components/textLayout.js'

let viteServer
let MenuItemCard
let CategorySidebar
let MenuGrid
let MenuManagementView
let FloatingCart
let CartDrawer
let MenuItemForm
let OrdersPage

before(async () => {
  viteServer = await createServer({
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
  })
  MenuItemCard = (
    await viteServer.ssrLoadModule('/src/modules/orders/components/MenuItemCard.jsx')
  ).default
  CategorySidebar = (
    await viteServer.ssrLoadModule('/src/modules/orders/components/CategorySidebar.jsx')
  ).default
  MenuGrid = (
    await viteServer.ssrLoadModule('/src/modules/orders/components/MenuGrid.jsx')
  ).default
  MenuManagementView = (
    await viteServer.ssrLoadModule('/src/modules/orders/components/MenuManagementView.jsx')
  ).default
  MenuItemForm = (
    await viteServer.ssrLoadModule('/src/modules/orders/components/MenuItemForm.jsx')
  ).default
  FloatingCart = (
    await viteServer.ssrLoadModule('/src/modules/orders/components/FloatingCart.jsx')
  ).default
  CartDrawer = (
    await viteServer.ssrLoadModule('/src/modules/orders/components/CartDrawer.jsx')
  ).default
  OrdersPage = (
    await viteServer.ssrLoadModule('/src/modules/orders/OrdersPage.jsx')
  ).default
})

after(async () => {
  if (viteServer) {
    await viteServer.close()
  }
})

describe('Task 007B-3 UI component regression checks', () => {
  it('renders compact equal-size POS Browse cards without photos and with accessible details dialog trigger and isolated cart controls', () => {
    const paneer = getMenuItemsForMenu(menuItemsSeed, 'restaurant').find(
      (i) => i.id === 'menu-str-01',
    )

    const collapsedHtml = renderToStaticMarkup(
      React.createElement(MenuItemCard, {
        item: paneer,
        cartQuantity: 0,
        onAddToCart: () => {},
      }),
    )

    assert.match(collapsedHtml, /orders-pos-card/)
    assert.match(collapsedHtml, /aria-haspopup="dialog"/)
    assert.match(collapsedHtml, /Show details for Paneer Tikka Angara/)
    assert.equal(/<img /i.test(collapsedHtml), false)
    assert.equal(collapsedHtml.includes('Photo Coming Soon'), false)
    assert.ok(collapsedHtml.includes('+ Add'))
    assert.match(collapsedHtml, /data-card-interactive="true"/)
    assert.equal(/allergen/i.test(collapsedHtml), false)

    // With cart quantity > 0, renders independent quantity stepper and in-cart state
    const inCartHtml = renderToStaticMarkup(
      React.createElement(MenuItemCard, {
        item: paneer,
        cartQuantity: 2,
        onAddToCart: () => {},
        onIncrementCartItem: () => {},
        onDecrementCartItem: () => {},
      }),
    )
    assert.match(inCartHtml, /orders-pos-card--in-cart/)
    assert.match(inCartHtml, /orders-qty-stepper/)
    assert.match(inCartHtml, /Increase quantity of Paneer Tikka Angara/)
    assert.match(inCartHtml, /Decrease quantity of Paneer Tikka Angara/)

    // Unavailable item in cart disables increment button while allowing decrement/remove
    const unavailableInCartHtml = renderToStaticMarkup(
      React.createElement(MenuItemCard, {
        item: { ...paneer, available: false },
        cartQuantity: 1,
        onAddToCart: () => {},
        onIncrementCartItem: () => {},
        onDecrementCartItem: () => {},
      }),
    )
    assert.match(unavailableInCartHtml, /Unavailable/)
    assert.match(
      unavailableInCartHtml,
      /<button type="button" class="orders-qty-stepper__btn" disabled="" aria-disabled="true" aria-label="Increase quantity of Paneer Tikka Angara"/,
    )
    assert.match(
      unavailableInCartHtml,
      /<button type="button" class="orders-qty-stepper__btn" aria-label="Remove Paneer Tikka Angara from order"/,
    )
  })

  it('nests subcategory checkboxes directly under selected parent categories only', () => {
    const categories = extractMenuCategories(menuItemsSeed, 'restaurant')
    const selectedCategoryIds = ['starters', 'drinks']
    const subs = extractMenuSubcategories(menuItemsSeed, 'restaurant', selectedCategoryIds)
    const grouped = groupSubcategoriesByCategory(subs)
    const selectedSubKeys = [makeSubcategorySelectionKey('starters', 'soups')]

    const html = renderToStaticMarkup(
      React.createElement(CategorySidebar, {
        sidebarId: 'orders-browse-sidebar',
        headingId: 'orders-categories-heading',
        title: 'Restaurant Categories',
        totalCount: 44,
        categories,
        selectedCategoryIds,
        groupedSubcategories: grouped,
        selectedSubcategoryIds: selectedSubKeys,
        onSelectAllCategories: () => {},
        onToggleCategory: () => {},
        onToggleSubcategory: () => {},
        onResetSubcategories: () => {},
      }),
    )

    // Subcategories appear nested inside parent <li>s, never in a detached bottom panel
    assert.equal(html.includes('orders-sidebar__subcategories'), false)
    assert.match(html, /aria-label="Starters subcategories"/)
    assert.match(html, /aria-label="Drinks subcategories"/)
    assert.equal(html.includes('aria-label="Main Course subcategories"'), false)
    assert.equal(html.includes('aria-label="Desserts subcategories"'), false)

    // Soups is checked under Starters; All Sections reset button is available
    assert.match(html, /All Sections/)
  })

  it('renders MenuGrid in taxonomy order with regular equal-size POS cards even for singleton subcategories', () => {
    const singleItem = getMenuItemsForMenu(menuItemsSeed, 'cafe').filter(
      (i) => i.categoryId === 'pizza' && i.subcategoryId === 'non-veg-pizzas',
    )
    const singleGrouped = groupMenuItemsByCategory(singleItem, 'cafe')

    const html = renderToStaticMarkup(
      React.createElement(MenuGrid, {
        items: singleItem,
        groupedCategories: singleGrouped,
        totalCatalogCount: 55,
        hasActiveFilters: true,
        onResetFilters: () => {},
        onAddToCart: () => {},
      }),
    )

    assert.match(html, /orders-pos-grid/)
    assert.match(html, /data-item-count="1"/)
    assert.equal(html.includes('orders-menu-grid--masonry'), false)
    assert.equal(html.includes('orders-item-card--horizontal'), false)
  })

  it('defaults Manage view to active browse menu with prominent Restaurant/Café selectors and secondary All/Shared options', () => {
    const defs = getMenuDefinitions()
    const cafeStatsCount = getMenuItemsForMenu(menuItemsSeed, 'cafe').length

    const html = renderToStaticMarkup(
      React.createElement(MenuManagementView, {
        menuItems: menuItemsSeed,
        menuDefinitions: defs,
        activeBrowseMenuId: 'cafe',
        onCreateItem: () => ({ ok: true }),
        onUpdateItem: () => ({ ok: true }),
        onToggleAvailability: () => ({ ok: true }),
        onDeleteItem: () => ({ ok: true }),
        onBackToBrowse: () => {},
      }),
    )

    // Prominent menu switchers matching Browse, with Café active by default
    assert.match(html, /orders-menu-switch__btn orders-menu-switch__btn--active/)
    assert.ok(html.includes(`Showing <strong>${cafeStatsCount}</strong> of <strong>${cafeStatsCount}</strong> Café records`))
    assert.ok(html.includes('Café Categories'))

    // Secondary Central Catalog Views include All Catalog & Shared (Both), neither active by default
    assert.match(html, /Central Catalog Views/)
    assert.match(html, /All Catalog/)
    assert.match(html, /Shared \(Both\)/)
    assert.equal(
      html.includes('orders-filter-pill--active" aria-pressed="true"><span>All Catalog'),
      false,
    )

    // Shared records retain their shared badge when viewed inside Café scope
    assert.match(html, /Shared, 2 Menus/)
    // No price/sort UI
    assert.equal(/orders-price-input|orders-sort-select/.test(html), false)
  })

  it('renders OrdersPage landing overview in preview mode with accessible Manage Menu and no oversized hero or price/sort UI', () => {
    const html = renderToStaticMarkup(
      React.createElement(OrdersPage, { runtimeMode: ORDERS_RUNTIME_MODES.PREVIEW }),
    )
    assert.equal(html.includes('orders-cart-trigger'), false)
    assert.equal(html.includes('orders-hero'), false)
    assert.match(html, /Restaurant &amp; Café Operations/)
    assert.match(html, /New Order/)
    assert.match(html, /Manage Menu/)
    assert.equal(/orders-price-input|orders-sort-select/.test(html), false)
    assert.equal(html.includes('inert=""'), false)
  })
})

describe('Task 007B-4 FloatingCart & CartDrawer UI regression checks', () => {
  it('renders FloatingCart compact mobile summary bar (empty, populated, attention) and hides when drawer is open', () => {
    const emptyHtml = renderToStaticMarkup(
      React.createElement(FloatingCart, {
        isDrawerOpen: false,
        activeOrderNumber: 'ORD-0001',
        reconciledCart: { totalQuantity: 0, subtotalINR: 0, hasChanges: false },
        onOpenDrawer: () => {},
      }),
    )
    assert.match(emptyHtml, /orders-mobile-cart-bar/)
    assert.match(emptyHtml, /ORD-0001<\/span>0 items/)
    assert.match(emptyHtml, />View Cart<\/button>/)

    const attentionHtml = renderToStaticMarkup(
      React.createElement(FloatingCart, {
        isDrawerOpen: false,
        activeOrderNumber: 'ORD-0002',
        reconciledCart: { totalQuantity: 3, subtotalINR: 720, hasChanges: true },
        onOpenDrawer: () => {},
      }),
    )
    assert.match(attentionHtml, /orders-mobile-cart-bar--attention/)
    assert.match(attentionHtml, /orders-floating-cart__dot/)
    assert.match(attentionHtml, /3 items/)
    assert.match(attentionHtml, /₹720/)
    assert.match(attentionHtml, /requires attention/)

    const drawerOpenHtml = renderToStaticMarkup(
      React.createElement(FloatingCart, {
        isDrawerOpen: true,
        activeOrderNumber: 'ORD-0002',
        reconciledCart: { totalQuantity: 3, subtotalINR: 720, hasChanges: false },
        onOpenDrawer: () => {},
      }),
    )
    assert.equal(drawerOpenHtml, '')
  })

  it('renders CartDrawer reconciliation warnings, excluded blocked subtotals, corrupted-storage recovery, and no checkout/order creation', () => {
    const defs = getMenuDefinitions()
    const corruptedHtml = renderToStaticMarkup(
      React.createElement(CartDrawer, {
        isOpen: true,
        reconciledCart: {
          lines: [],
          lineCount: 0,
          totalQuantity: 0,
          orderableQuantity: 0,
          subtotalINR: 0,
          unavailableCount: 0,
          deletedCount: 0,
          editedCount: 0,
          hasBlockingIssues: false,
          hasChanges: false,
        },
        menuDefinitions: defs,
        cartError: '',
        isCorruptedStorage: true,
        onClose: () => {},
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
    assert.match(corruptedHtml, /role="dialog"/)
    assert.match(corruptedHtml, /aria-modal="true"/)
    assert.match(corruptedHtml, /Reset Saved Cart/)
    assert.match(corruptedHtml, /Cart is empty/)

    const reconciledHtml = renderToStaticMarkup(
      React.createElement(CartDrawer, {
        isOpen: true,
        reconciledCart: {
          lines: [
            {
              itemId: 'menu-str-01',
              quantity: 2,
              status: 'available',
              isOrderable: true,
              name: 'Paneer Tikka Angara',
              unitPrice: 380,
              lineTotal: 760,
              currency: 'INR',
              dietary: 'veg',
              portion: '6 pcs',
              kitchenStation: 'Tandoor',
              menuIds: ['restaurant'],
              priceChanged: true,
              previousPrice: 345,
              nameChanged: false,
              previousName: null,
              issues: ['price-changed'],
              statusMessage: '',
            },
            {
              itemId: 'shared-brd-01',
              quantity: 1,
              status: 'unavailable',
              isOrderable: false,
              name: 'Herb Garlic Bread',
              unitPrice: 185,
              lineTotal: 185,
              currency: 'INR',
              dietary: 'veg',
              portion: '4 pcs',
              kitchenStation: 'Oven',
              menuIds: ['restaurant', 'cafe'],
              priceChanged: false,
              previousPrice: null,
              nameChanged: false,
              previousName: null,
              issues: ['unavailable'],
              statusMessage: 'Currently unavailable. Cannot add more; remove or wait until restocked.',
            },
            {
              itemId: 'deleted-item-1',
              quantity: 1,
              status: 'deleted',
              isOrderable: false,
              name: 'Removed Seasonal Drink',
              unitPrice: 120,
              lineTotal: 120,
              currency: 'INR',
              dietary: 'vegan',
              portion: '',
              kitchenStation: '',
              menuIds: ['cafe'],
              priceChanged: false,
              previousPrice: null,
              nameChanged: false,
              previousName: null,
              issues: ['deleted'],
              statusMessage: 'Removed from menu catalog. Remove this item from cart.',
            },
          ],
          lineCount: 3,
          totalQuantity: 4,
          orderableQuantity: 2,
          subtotalINR: 760,
          unavailableCount: 1,
          deletedCount: 1,
          editedCount: 1,
          hasBlockingIssues: true,
          hasChanges: true,
        },
        menuDefinitions: defs,
        onClose: () => {},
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
    assert.match(reconciledHtml, /Menu status changed:/)
    assert.match(reconciledHtml, /Remove unavailable \(2\)/)
    assert.match(reconciledHtml, /Catalog updated:/)
    assert.match(reconciledHtml, /Accept updates/)
    assert.match(reconciledHtml, /Unavailable/)
    assert.match(reconciledHtml, /Removed from menu/)
    assert.match(reconciledHtml, /Excluded/)
    assert.match(reconciledHtml, /was ₹345/)
    assert.match(reconciledHtml, /Active Items \(2 of 4\)/)
    assert.match(reconciledHtml, /₹760/)
    assert.match(
      reconciledHtml,
      /disabled="" aria-disabled="true" aria-label="Increase quantity of Herb Garlic Bread"/,
    )
    assert.match(
      reconciledHtml,
      /disabled="" aria-disabled="true" aria-label="Increase quantity of Removed Seasonal Drink"/,
    )
    assert.match(reconciledHtml, /Clear Cart/)
    assert.match(reconciledHtml, /Continue Browsing/)
    assert.match(reconciledHtml, /Remove unavailable or removed items and accept catalog updates before order review/)
    assert.match(reconciledHtml, /disabled="" aria-disabled="true"[^>]*>Review Order/)
    assert.equal(/Place Order|Checkout/i.test(reconciledHtml), false)
  })
})

describe('Task 007B-5 mobile-first refinements, browse persistence, and preview favicon', () => {
  it('persists selected browse menu safely under a separate LocalStorage key with fallback', () => {
    const defs = getMenuDefinitions()
    const originalWindow = globalThis.window

    try {
      // 1. Missing window falls back cleanly without throwing
      delete globalThis.window
      assert.equal(loadSelectedBrowseMenuId(defs), 'restaurant')
      assert.equal(saveSelectedBrowseMenuId('cafe'), false)

      // 2. Valid persisted selection loads and preserves catalog/cart keys
      const store = new Map()
      globalThis.window = {
        localStorage: {
          getItem(key) {
            return store.has(key) ? store.get(key) : null
          },
          setItem(key, value) {
            store.set(key, String(value))
          },
        },
      }

      assert.equal(loadSelectedBrowseMenuId(defs), 'restaurant')
      assert.equal(saveSelectedBrowseMenuId('cafe'), true)
      assert.equal(store.get(BROWSE_MENU_STORAGE_KEY), 'cafe')
      assert.equal(store.has(ORDERS_STORAGE_KEYS.MENU_ITEMS), false)
      assert.equal(loadSelectedBrowseMenuId(defs), 'cafe')

      // 3. Invalid or unknown stored menu ID falls back safely without mutating storage
      store.set(BROWSE_MENU_STORAGE_KEY, 'unknown-menu')
      assert.equal(loadSelectedBrowseMenuId(defs), 'restaurant')
      assert.equal(store.get(BROWSE_MENU_STORAGE_KEY), 'unknown-menu')

      // 4. Storage errors never throw
      globalThis.window = {
        localStorage: {
          getItem() {
            throw new Error('SecurityError')
          },
          setItem() {
            throw new Error('QuotaExceededError')
          },
        },
      }
      assert.equal(loadSelectedBrowseMenuId(defs), 'restaurant')
      assert.equal(saveSelectedBrowseMenuId('cafe'), false)

      // 5. OrdersPage initializes from persisted browse menu when active draft exists while Manage preserves scope behavior
      const cafeStore = new Map([[BROWSE_MENU_STORAGE_KEY, 'cafe']])
      globalThis.window = {
        localStorage: {
          getItem(key) {
            return cafeStore.has(key) ? cafeStore.get(key) : null
          },
          setItem(key, value) {
            cafeStore.set(key, String(value))
          },
        },
      }
      createDraftOrder(createEmptyOrderSessionStore(), {
        serviceType: SERVICE_TYPES.DINE_IN,
        detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
        tableCatalog: listServiceTables(),
        roomCatalog: listServiceRooms(),
        permissionAdapter: createDemoPreviewPermissionAdapter(),
      })
      const cafePageHtml = renderToStaticMarkup(
        React.createElement(OrdersPage, { runtimeMode: ORDERS_RUNTIME_MODES.PREVIEW }),
      )
      assert.match(cafePageHtml, /Café Menu/)
      assert.match(
        cafePageHtml,
        /orders-menu-switch__btn orders-menu-switch__btn--active" aria-label="Café Menu" aria-pressed="true"><span class="orders-menu-switch__title"><span class="orders-menu-switch__title-full">Café Menu<\/span><span class="orders-menu-switch__title-compact" aria-hidden="true">Café<\/span><\/span>/,
      )
      assert.equal(resolveManageDefaultScope('cafe', defs), 'cafe')
    } finally {
      if (originalWindow === undefined) {
        delete globalThis.window
      } else {
        globalThis.window = originalWindow
      }
    }
  })

  it('removes item/section count subtitles from Restaurant/Café selectors while preserving accessibility and management scopes', () => {
    const defs = getMenuDefinitions()
    const originalWindow = globalThis.window
    try {
      const store = new Map()
      globalThis.window = {
        localStorage: {
          getItem: (k) => (store.has(k) ? store.get(k) : null),
          setItem: (k, v) => store.set(k, String(v)),
        },
      }
      createDraftOrder(createEmptyOrderSessionStore(), {
        serviceType: SERVICE_TYPES.DINE_IN,
        detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
        tableCatalog: listServiceTables(),
        roomCatalog: listServiceRooms(),
        permissionAdapter: createDemoPreviewPermissionAdapter(),
      })
      const browseHtml = renderToStaticMarkup(
        React.createElement(OrdersPage, { runtimeMode: ORDERS_RUNTIME_MODES.PREVIEW }),
      )
      assert.equal(browseHtml.includes('orders-menu-switch__meta'), false)
      assert.equal(/\d+ items · \d+ sections/.test(browseHtml), false)
      assert.match(browseHtml, /orders-view-bar__tabs/)
      assert.match(browseHtml, /Browse Menu/)
      assert.match(browseHtml, /Manage Menu/)
    } finally {
      if (originalWindow === undefined) {
        delete globalThis.window
      } else {
        globalThis.window = originalWindow
      }
    }

    const manageHtml = renderToStaticMarkup(
      React.createElement(MenuManagementView, {
        menuItems: menuItemsSeed,
        menuDefinitions: defs,
        activeBrowseMenuId: 'restaurant',
        onCreateItem: () => ({ ok: true }),
        onUpdateItem: () => ({ ok: true }),
        onToggleAvailability: () => ({ ok: true }),
        onDeleteItem: () => ({ ok: true }),
        onBackToBrowse: () => {},
      }),
    )
    assert.equal(manageHtml.includes('orders-menu-switch__meta'), false)
    assert.equal(/\d+ items · \d+ sections/.test(manageHtml), false)
    assert.equal(manageHtml.includes('orders-manage__subtitle'), false)
    assert.match(manageHtml, /Central Catalog Views/)
    assert.match(manageHtml, /All Catalog/)
    assert.match(manageHtml, /Shared \(Both\)/)
  })

  it('removes redundant form helper copy while preserving meaningful shared-item warnings and avoiding duplicate alert markup', () => {
    const defs = getMenuDefinitions()
    const sharedItem = menuItemsSeed.find((i) => i.id === 'shared-brd-01')

    const editSharedHtml = renderToStaticMarkup(
      React.createElement(MenuItemForm, {
        mode: 'edit',
        initialItem: sharedItem,
        defaultMenuId: 'restaurant',
        menuDefinitions: defs,
        onSubmit: () => ({ ok: true }),
        onCancel: () => {},
      }),
    )

    assert.equal(editSharedHtml.includes('orders-form__help'), false)
    assert.match(editSharedHtml, /Shared Catalog Item:/)
    assert.equal((editSharedHtml.match(/role="alert"/g) || []).length, 0)

    assert.equal(
      formatFormValidationSummary({ name: 'Dish or beverage name is required.' }),
      'Dish or beverage name is required.',
    )
    assert.equal(
      formatFormValidationSummary({
        name: 'Dish or beverage name is required.',
        price: 'Price in INR is required.',
      }),
      'Please fix the 2 highlighted fields below.',
    )
    assert.equal(
      formatFormValidationSummary({}, 'Storage failed'),
      'Storage failed',
    )
  })

  it('emits data-item-count on MenuGrid grids, includes favicon in module preview, and enforces responsive CSS safeguards', () => {
    const cafeDrinks = getMenuItemsForMenu(menuItemsSeed, 'cafe').filter(
      (i) => i.categoryId === 'drinks',
    )
    const grouped = groupMenuItemsByCategory(cafeDrinks, 'cafe')
    const gridHtml = renderToStaticMarkup(
      React.createElement(MenuGrid, {
        items: cafeDrinks,
        groupedCategories: grouped,
        totalCatalogCount: 55,
        hasActiveFilters: false,
        onResetFilters: () => {},
        onAddToCart: () => {},
      }),
    )
    assert.match(gridHtml, /data-item-count="2"/)
    assert.match(gridHtml, /data-item-count="4"/)

    const previewHtml = readFileSync(
      new URL('../../../orders-preview.html', import.meta.url),
      'utf8',
    )
    assert.match(previewHtml, /<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg" \/>/)

    const css = readFileSync(new URL('./orders.css', import.meta.url), 'utf8')
    assert.match(css, /\.orders-menu-grid\s*\{[\s\S]*?align-items:\s*start;/)
    assert.match(css, /\.orders-metric dt\s*\{[\s\S]*?overflow-wrap:\s*normal;\s*word-break:\s*normal;/)
    assert.match(css, /@media \(max-width:\s*479px\)/)
    assert.match(css, /@media \(max-width:\s*639px\)/)
    assert.match(css, /@media \(max-width:\s*1023px\)/)
    assert.match(css, /min-height:\s*44px/)
    assert.match(css, /env\(safe-area-inset-bottom,\s*0px\)/)
    assert.equal(
      /\.orders-menu-switch\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(css),
      false,
    )
  })
})

describe('Task 007B-6 narrow labels, navigation compaction, badge alignment, and form accessibility', () => {
  it('retains accessible full menu names alongside compact Restaurant/Café labels and reduces unused desktop/mobile chrome', () => {
    const defs = getMenuDefinitions()
    const originalWindow = globalThis.window
    let browseHtml
    try {
      const store = new Map()
      globalThis.window = {
        localStorage: {
          getItem: (k) => (store.has(k) ? store.get(k) : null),
          setItem: (k, v) => store.set(k, String(v)),
        },
      }
      createDraftOrder(createEmptyOrderSessionStore(), {
        serviceType: SERVICE_TYPES.DINE_IN,
        detailsInput: { tableId: 'mock-table-01', guestCount: 2 },
        tableCatalog: listServiceTables(),
        roomCatalog: listServiceRooms(),
        permissionAdapter: createDemoPreviewPermissionAdapter(),
      })
      browseHtml = renderToStaticMarkup(
        React.createElement(OrdersPage, { runtimeMode: ORDERS_RUNTIME_MODES.PREVIEW }),
      )
    } finally {
      if (originalWindow === undefined) {
        delete globalThis.window
      } else {
        globalThis.window = originalWindow
      }
    }
    assert.match(
      browseHtml,
      /aria-label="Restaurant Menu"[^>]*>.*?<span class="orders-menu-switch__title-full">Restaurant Menu<\/span><span class="orders-menu-switch__title-compact" aria-hidden="true">Restaurant<\/span>/,
    )
    assert.match(
      browseHtml,
      /aria-label="Café Menu"[^>]*>.*?<span class="orders-menu-switch__title-full">Café Menu<\/span><span class="orders-menu-switch__title-compact" aria-hidden="true">Café<\/span>/,
    )

    const manageHtml = renderToStaticMarkup(
      React.createElement(MenuManagementView, {
        menuItems: menuItemsSeed,
        menuDefinitions: defs,
        activeBrowseMenuId: 'restaurant',
        onCreateItem: () => ({ ok: true }),
        onUpdateItem: () => ({ ok: true }),
        onToggleAvailability: () => ({ ok: true }),
        onDeleteItem: () => ({ ok: true }),
        onBackToBrowse: () => {},
      }),
    )
    assert.match(manageHtml, /orders-manage__back-btn/)
    assert.match(manageHtml, /\+ Add Menu Item/)
    assert.match(manageHtml, /All Catalog/)
    assert.match(manageHtml, /Shared \(Both\)/)
    assert.match(
      manageHtml,
      /aria-label="Café Menu"[^>]*>.*?<span class="orders-menu-switch__title-compact" aria-hidden="true">Café<\/span>/,
    )

    const css = readFileSync(new URL('./orders.css', import.meta.url), 'utf8')
    assert.match(css, /\.orders-view-bar\s*\{[\s\S]*?width:\s*fit-content;/)
    assert.match(css, /\.orders-menu-switch__title-compact\s*\{\s*display:\s*none;\s*\}/)
    assert.match(
      css,
      /@media \(max-width:\s*639px\)[\s\S]*?\.orders-menu-switch__title-full\s*\{\s*display:\s*none;\s*\}[\s\S]*?\.orders-menu-switch__title-compact\s*\{\s*display:\s*inline;\s*\}/,
    )
    assert.match(
      css,
      /@media \(max-width:\s*639px\)[\s\S]*?\.orders-view-bar\s*~\s*\.orders-manage\s+\.orders-manage__back-btn\s*\{\s*display:\s*none;\s*\}/,
    )
    assert.match(css, /@media \(max-width:\s*900px\)/)
    assert.match(css, /\.orders-availability\s*\{[\s\S]*?margin-left:\s*auto;/)
    assert.match(css, /calc\(88px \+ env\(safe-area-inset-bottom,\s*0px\)\)/)
  })

  it('wires form field associations and uses decimal text inputs for price and prep validation', () => {
    const defs = getMenuDefinitions()
    const createHtml = renderToStaticMarkup(
      React.createElement(MenuItemForm, {
        mode: 'create',
        defaultMenuId: 'restaurant',
        menuDefinitions: defs,
        onSubmit: () => ({ ok: true }),
        onCancel: () => {},
      }),
    )

    assert.match(createHtml, /id="orders-form-price" type="text" inputMode="decimal"/)
    assert.match(createHtml, /id="orders-form-prep" type="text" inputMode="decimal"/)
    assert.match(createHtml, /id="orders-form-restaurant-included"/)
    assert.match(createHtml, /id="orders-form-cafe-included"/)
    assert.match(createHtml, /id="orders-form-restaurant-category"/)
    assert.match(createHtml, /id="orders-form-restaurant-subcategory"/)
    assert.equal((createHtml.match(/role="alert"/g) || []).length, 0)
  })
})

describe('Task 007B-6A non-spanning card widths and independent vertical masonry flow', () => {
  it('renders Restaurant Drinks including Jamun Kala Khatta Fizz and filtered singletons in a regular non-spanning grid', () => {
    const restaurantDrinks = getMenuItemsForMenu(menuItemsSeed, 'restaurant').filter(
      (i) => i.categoryId === 'drinks',
    )
    const drinksGrouped = groupMenuItemsByCategory(restaurantDrinks, 'restaurant')
    const drinksHtml = renderToStaticMarkup(
      React.createElement(MenuGrid, {
        items: restaurantDrinks,
        groupedCategories: drinksGrouped,
        totalCatalogCount: 55,
        hasActiveFilters: false,
        onResetFilters: () => {},
        onAddToCart: () => {},
      }),
    )

    assert.ok(drinksHtml.includes('Jamun Kala Khatta Fizz'))
    assert.match(drinksHtml, /data-item-count="3"/)
    assert.match(drinksHtml, /data-item-count="2"/)
    assert.match(drinksHtml, /data-item-count="4"/)
    assert.equal(drinksHtml.includes('orders-item-card--horizontal'), false)
    assert.equal(drinksHtml.includes('orders-menu-grid--masonry'), false)

    // Filtering down to Jamun Kala Khatta Fizz alone preserves regular POS grid
    const jamunOnly = restaurantDrinks.filter((i) => i.id === 'rest-drk-02')
    const jamunGrouped = groupMenuItemsByCategory(jamunOnly, 'restaurant')
    const jamunHtml = renderToStaticMarkup(
      React.createElement(MenuGrid, {
        items: jamunOnly,
        groupedCategories: jamunGrouped,
        totalCatalogCount: 55,
        hasActiveFilters: true,
        onResetFilters: () => {},
        onAddToCart: () => {},
      }),
    )
    assert.match(jamunHtml, /orders-pos-grid/)
    assert.match(jamunHtml, /data-item-count="1"/)
    assert.equal(jamunHtml.includes('orders-item-card--horizontal'), false)

    // Ungrouped flat MenuGrid with 1 item also uses regular POS grid
    const flatHtml = renderToStaticMarkup(
      React.createElement(MenuGrid, {
        items: jamunOnly,
        totalCatalogCount: 55,
        hasActiveFilters: true,
        onResetFilters: () => {},
        onAddToCart: () => {},
      }),
    )
    assert.match(flatHtml, /orders-pos-grid/)
    assert.equal(flatHtml.includes('orders-item-card--horizontal'), false)
  })

  it('computes independent shortest-column masonry flow without blank row-height gaps or neighbor stretching', () => {
    // 4-column desktop: card 0 expanded to 500px, cards 1..3 collapsed at 280px, cards 4..6 collapsed at 280px
    const layout4 = computeMasonryLayout({
      heights: [500, 280, 280, 280, 280, 280, 280],
      containerWidth: 890,
      colCount: 4,
      columnGap: 14,
      rowGap: 14,
    })

    // Uniform card width = (890 - 42) / 4 = 212
    assert.equal(layout4.cardWidth, 212)
    assert.deepEqual(
      layout4.positions.map((p) => p.column),
      [0, 1, 2, 3, 1, 2, 3],
    )
    // Cards 4..6 flow directly under cards 1..3 at top = 280 + 14 = 294 (not pushed down to 514!)
    assert.equal(layout4.positions[4].top, 294)
    assert.equal(layout4.positions[5].top, 294)
    assert.equal(layout4.positions[6].top, 294)
    assert.equal(layout4.totalHeight, 294 + 280)

    // 2-column mobile (e.g. 3 items in Mocktails: Mojito expanded, Sparkler collapsed, Jamun trailing)
    const layout2Expanded = computeMasonryLayout({
      heights: [460, 260, 260],
      containerWidth: 340,
      colCount: 2,
      columnGap: 10,
      rowGap: 10,
    })
    assert.equal(layout2Expanded.cardWidth, 165)
    assert.deepEqual(layout2Expanded.positions, [
      { left: 0, top: 0, column: 0 },
      { left: 175, top: 0, column: 1 },
      { left: 175, top: 270, column: 1 },
    ])
    assert.equal(layout2Expanded.totalHeight, 530)

    // Subpixel jitter tolerance (<2px) keeps natural left-to-right flow for collapsed rows
    const layoutSubpixel = computeMasonryLayout({
      heights: [280.4, 279.8, 280.0, 280.1, 280.0],
      containerWidth: 890,
      colCount: 4,
      columnGap: 14,
      rowGap: 14,
    })
    assert.equal(layoutSubpixel.positions[4].column, 0)
  })

  it('enforces non-spanning CSS rules, independent card heights, responsive desktop 3-col, mobile 2-col, and masonry hooks', () => {
    const css = readFileSync(new URL('./orders.css', import.meta.url), 'utf8')
    assert.equal(css.includes(':last-child:nth-child(odd)'), false)
    assert.match(css, /\.orders-menu-grid--masonry\s*\{[\s\S]*?display:\s*block;[\s\S]*?position:\s*relative;/)
    assert.match(css, /\.orders-menu-grid--masonry\s*>\s*\.orders-item-card\s*\{[\s\S]*?position:\s*absolute;[\s\S]*?width:\s*var\(--orders-masonry-card-width\);/)
    assert.equal(/\.orders-item-card\s*\{[^}]*height:\s*100%;/.test(css), false)
    assert.match(css, /@media \(max-width:\s*1199px\)[\s\S]*?--orders-grid-cols:\s*3;[\s\S]*?grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/)
    assert.match(css, /@media \(max-width:\s*767px\)[\s\S]*?--orders-grid-cols:\s*2;[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/)
    assert.match(css, /@media \(max-width:\s*639px\)[\s\S]*?\.orders-menu-grid--cols-1[\s\S]*?--orders-grid-cols:\s*2;[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/)
    assert.match(css, /@media \(max-width:\s*479px\)[\s\S]*?\.orders-menu-grid--cols-1[\s\S]*?--orders-grid-cols:\s*2;[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/)
  })
})

describe('Task 007B-6B final responsive polishing, INR formatting, badges, clearance, and masonry focus', () => {
  it('formats INR consistently across browse cards, management rows, floating cart, and cart drawer', () => {
    const defs = getMenuDefinitions()
    const fractionalItem = {
      ...menuItemsSeed.find((i) => i.id === 'menu-str-01'),
      price: 99.5,
    }
    const wholeItem = {
      ...menuItemsSeed.find((i) => i.id === 'shared-drk-02'),
      price: 85,
    }

    const browseFractionalHtml = renderToStaticMarkup(
      React.createElement(MenuItemCard, {
        item: fractionalItem,
        cartQuantity: 1,
        onAddToCart: () => {},
      }),
    )
    const browseWholeHtml = renderToStaticMarkup(
      React.createElement(MenuItemCard, {
        item: wholeItem,
        cartQuantity: 0,
        onAddToCart: () => {},
      }),
    )
    assert.ok(browseFractionalHtml.includes('₹99.50'))
    assert.equal(/₹99\.5(?!0)/.test(browseFractionalHtml), false)
    assert.ok(browseWholeHtml.includes('₹85'))
    assert.equal(/₹85\.00/.test(browseWholeHtml), false)

    const manageHtml = renderToStaticMarkup(
      React.createElement(MenuManagementView, {
        menuItems: [wholeItem, fractionalItem],
        menuDefinitions: defs,
        activeBrowseMenuId: 'restaurant',
        onCreateItem: () => ({ ok: true }),
        onUpdateItem: () => ({ ok: true }),
        onToggleAvailability: () => ({ ok: true }),
        onDeleteItem: () => ({ ok: true }),
        onBackToBrowse: () => {},
      }),
    )
    assert.ok(manageHtml.includes('₹85'))
    assert.ok(manageHtml.includes('₹99.50'))
    assert.equal(/₹99\.5(?!0)/.test(manageHtml), false)

    const floatingHtml = renderToStaticMarkup(
      React.createElement(FloatingCart, {
        isExpanded: true,
        isDrawerOpen: false,
        reconciledCart: { totalQuantity: 3, subtotalINR: 284.5, hasChanges: false },
        onExpand: () => {},
        onCollapse: () => {},
        onOpenDrawer: () => {},
      }),
    )
    assert.ok(floatingHtml.includes('₹284.50'))

    const drawerHtml = renderToStaticMarkup(
      React.createElement(CartDrawer, {
        isOpen: true,
        reconciledCart: {
          lines: [
            {
              itemId: fractionalItem.id,
              quantity: 1,
              status: 'available',
              isOrderable: true,
              name: fractionalItem.name,
              unitPrice: 99.5,
              lineTotal: 99.5,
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
            {
              itemId: wholeItem.id,
              quantity: 1,
              status: 'available',
              isOrderable: true,
              name: wholeItem.name,
              unitPrice: 85,
              lineTotal: 85,
              currency: 'INR',
              dietary: 'vegan',
              portion: '330 ml',
              kitchenStation: 'Beverage',
              menuIds: ['restaurant', 'cafe'],
              priceChanged: false,
              previousPrice: null,
              nameChanged: false,
              previousName: null,
              issues: [],
              statusMessage: '',
            },
          ],
          lineCount: 2,
          totalQuantity: 2,
          orderableQuantity: 2,
          subtotalINR: 184.5,
          unavailableCount: 0,
          deletedCount: 0,
          editedCount: 0,
          hasBlockingIssues: false,
          hasChanges: false,
        },
        menuDefinitions: defs,
        onClose: () => {},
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
    assert.ok(drawerHtml.includes('₹99.50'))
    assert.ok(drawerHtml.includes('₹85'))
    assert.ok(drawerHtml.includes('₹184.50'))
    assert.equal(/₹(99|184)\.5(?!0)/.test(drawerHtml), false)
  })

  it('renders compact mobile badge labels with accessible full meanings, full dish names, and consistent collapsed card styling', () => {
    const longItem = menuItemsSeed.find((i) => i.id === 'cafe-piz-02')
    const unknownItem = {
      ...menuItemsSeed.find((i) => i.id === 'menu-str-04'),
      dietary: 'unknown',
      dietaryTags: ['gluten-free'],
    }

    const longHtml = renderToStaticMarkup(
      React.createElement(MenuItemCard, {
        item: longItem,
        cartQuantity: 0,
        onAddToCart: () => {},
      }),
    )
    const escapedLongName = longItem.name
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
    assert.ok(longHtml.includes(`title="${escapedLongName}"`))
    assert.ok(longHtml.includes(`aria-label="Show details for ${escapedLongName}"`))
    assert.ok(longHtml.includes(`aria-label="Add ${escapedLongName} to order"`))
    assert.match(longHtml, /title="Vegetarian"/)
    assert.match(longHtml, /orders-badge-label-full">Veg<\/span>/)
    assert.match(longHtml, /orders-badge-label-compact" aria-hidden="true">Veg<\/span>/)

    const unknownHtml = renderToStaticMarkup(
      React.createElement(MenuItemCard, {
        item: unknownItem,
        cartQuantity: 0,
        onAddToCart: () => {},
      }),
    )
    assert.match(unknownHtml, /orders-badge-label-full">Dietary Unknown<\/span>/)
    assert.match(unknownHtml, /orders-badge-label-compact" aria-hidden="true">Unk\.<\/span>/)
    assert.match(unknownHtml, /Unavailable/)
    assert.match(unknownHtml, /Gluten-Free/)

    const css = readFileSync(new URL('./orders.css', import.meta.url), 'utf8')
    // Consistent equal-size POS card styling & reserved clamped title height
    assert.match(css, /\.orders-pos-card__title\s*\{[\s\S]*?--orders-title-lines:\s*2;[\s\S]*?-webkit-line-clamp:\s*var\(--orders-title-lines\);/)
    assert.match(css, /\.orders-pos-card__title\[data-title-fitted='true'\]\s*\{[\s\S]*?display:\s*block;[\s\S]*?-webkit-line-clamp:\s*unset;/)
    // Readable 320px badge sizing and single-line compact labels
    assert.match(css, /@media \(max-width:\s*479px\)[\s\S]*?\.orders-badge-label-full[\s\S]*?clip:\s*rect\(0,\s*0,\s*0,\s*0\);/)
    assert.match(css, /@media \(max-width:\s*359px\)/)
    // Mobile/tablet collapsible filters and responsive POS grid columns
    assert.match(css, /@media \(max-width:\s*1199px\)[\s\S]*?\.orders-pos-grid\s*\{[\s\S]*?grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/)
    assert.match(css, /@media \(max-width:\s*767px\)[\s\S]*?\.orders-pos-grid\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/)
    assert.match(css, /\.orders-page--mobile-bar\s*\{[\s\S]*?padding-bottom:\s*calc\(88px \+ env\(safe-area-inset-bottom,\s*0px\)\);/)
  })

  it('keeps focused masonry controls visible when layout shifts on resize without moving DOM nodes', () => {
    const originalWindow = globalThis.window
    try {
      globalThis.window = { innerHeight: 700 }

      let scrolledCalls = 0
      const focusedButton = {
        getBoundingClientRect: () => ({ top: 620, bottom: 660 }),
        scrollIntoView: () => {
          scrolledCalls += 1
        },
      }
      const offTopButton = {
        getBoundingClientRect: () => ({ top: -24, bottom: 16 }),
        scrollIntoView: () => {
          scrolledCalls += 1
        },
      }
      const visibleButton = {
        getBoundingClientRect: () => ({ top: 200, bottom: 244 }),
        scrollIntoView: () => {
          scrolledCalls += 1
        },
      }
      const outsideButton = {
        getBoundingClientRect: () => ({ top: 680, bottom: 720 }),
        scrollIntoView: () => {
          scrolledCalls += 1
        },
      }

      const container = {
        contains(target) {
          return target === focusedButton || target === offTopButton || target === visibleButton
        },
      }

      // Obscured behind bottom floating cart clearance (700 - 112 = 588 < 660) -> scrolls into view
      assert.equal(
        ensureFocusedMasonryControlVisible(container, focusedButton, { bottomClearancePx: 112 }),
        true,
      )
      assert.equal(scrolledCalls, 1)

      // Scrolled above top edge -> scrolls into view
      assert.equal(
        ensureFocusedMasonryControlVisible(container, offTopButton, { bottomClearancePx: 112 }),
        true,
      )
      assert.equal(scrolledCalls, 2)

      // Already clearly visible -> no unnecessary scroll
      assert.equal(
        ensureFocusedMasonryControlVisible(container, visibleButton, { bottomClearancePx: 112 }),
        false,
      )
      assert.equal(scrolledCalls, 2)

      // Outside container -> ignored
      assert.equal(
        ensureFocusedMasonryControlVisible(container, outsideButton, { bottomClearancePx: 112 }),
        false,
      )
      assert.equal(scrolledCalls, 2)
    } finally {
      if (originalWindow === undefined) {
        delete globalThis.window
      } else {
        globalThis.window = originalWindow
      }
    }
  })
})

describe('Task 007B-6C text wrapping, complete-word ellipsis, and exact collapsed card dimensions', () => {
  it('keeps measurement groups nonbreaking (including parenthesized quantities) while preserving natural word wrapping and accessible names', () => {
    assert.deepEqual(segmentNonbreakingText('Pepsi (330 ml)'), [
      { text: 'Pepsi ', nowrap: false },
      { text: '(330 ml)', nowrap: true },
    ])
    assert.deepEqual(segmentNonbreakingText('Packaged Natural Mineral Water (1 L)'), [
      { text: 'Packaged Natural Mineral Water ', nowrap: false },
      { text: '(1 L)', nowrap: true },
    ])
    assert.deepEqual(segmentNonbreakingText('Whole Wheat Tawa Chapati (2 pcs)'), [
      { text: 'Whole Wheat Tawa Chapati ', nowrap: false },
      { text: '(2 pcs)', nowrap: true },
    ])
    assert.deepEqual(segmentNonbreakingText('10 inch (6 slices)'), [
      { text: '10 inch', nowrap: true },
      { text: ' ', nowrap: false },
      { text: '(6 slices)', nowrap: true },
    ])
    // Parenthesized words (non-measurement) remain wrappable at spaces
    assert.deepEqual(segmentNonbreakingText('Tandoori Roti (Whole Wheat)'), [
      { text: 'Tandoori Roti (Whole Wheat)', nowrap: false },
    ])
    // Trailing ellipsis stays glued to nonbreaking measurement tokens
    assert.deepEqual(segmentNonbreakingText('Sparkling Water (750 ml)…'), [
      { text: 'Sparkling Water ', nowrap: false },
      { text: '(750 ml)…', nowrap: true },
    ])

    const pepsi = menuItemsSeed.find((i) => i.id === 'shared-drk-02')
    const chapati = menuItemsSeed.find((i) => i.id === 'rest-brd-04')
    const tandooriRoti = menuItemsSeed.find((i) => i.id === 'menu-brd-03')

    const pepsiCardHtml = renderToStaticMarkup(
      React.createElement(MenuItemCard, {
        item: pepsi,
        cartQuantity: 1,
        onAddToCart: () => {},
        onIncrementCartItem: () => {},
        onDecrementCartItem: () => {},
      }),
    )
    assert.match(pepsiCardHtml, /title="Pepsi \(330 ml\)"/)
    assert.match(pepsiCardHtml, /aria-label="Pepsi \(330 ml\), ₹85, Available"/)
    assert.match(pepsiCardHtml, /<span class="orders-nowrap">\(330 ml\)<\/span>/)

    const rotiCardHtml = renderToStaticMarkup(
      React.createElement(MenuItemCard, {
        item: tandooriRoti,
        cartQuantity: 0,
        onAddToCart: () => {},
      }),
    )
    assert.equal(rotiCardHtml.includes('<span class="orders-nowrap">(Whole Wheat)</span>'), false)

    const defs = getMenuDefinitions()
    const drawerHtml = renderToStaticMarkup(
      React.createElement(CartDrawer, {
        isOpen: true,
        reconciledCart: {
          lines: [
            {
              itemId: chapati.id,
              quantity: 2,
              status: 'available',
              isOrderable: true,
              name: chapati.name,
              unitPrice: chapati.price,
              lineTotal: chapati.price * 2,
              currency: 'INR',
              dietary: chapati.dietary,
              portion: chapati.portion,
              kitchenStation: chapati.kitchenStation,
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
          totalQuantity: 2,
          orderableQuantity: 2,
          subtotalINR: chapati.price * 2,
          unavailableCount: 0,
          deletedCount: 0,
          editedCount: 0,
          hasBlockingIssues: false,
          hasChanges: false,
        },
        menuDefinitions: defs,
        onClose: () => {},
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
    assert.match(drawerHtml, /<span class="orders-nowrap">\(2 pcs\)<\/span>/)
    assert.match(drawerHtml, /<span class="orders-nowrap">2 pcs<\/span>/)
  })

  it('computes complete-word ellipsis from actual width and reserved lines, responds to resize, and handles exceptionally long tokens without overflow', () => {
    const charWidthPx = 8
    function simulateBoxMeasure(availableWidth, reservedLines) {
      return (candidateTokens, { allowWordBreak }) => {
        const lines = []
        let currentWidth = 0

        for (let i = 0; i < candidateTokens.length; i += 1) {
          const token = candidateTokens[i]
          const tokenWidth = token.text.length * charWidthPx
          const spaceWidth = i > 0 && token.hasLeadingSpace ? charWidthPx : 0

          if (tokenWidth > availableWidth) {
            if (!allowWordBreak) {
              return false
            }
            if (currentWidth > 0) {
              lines.push(currentWidth)
            }
            let remaining = tokenWidth
            while (remaining > availableWidth) {
              lines.push(availableWidth)
              remaining -= availableWidth
            }
            currentWidth = remaining
            continue
          }

          if (currentWidth === 0) {
            currentWidth = tokenWidth
          } else if (currentWidth + spaceWidth + tokenWidth <= availableWidth) {
            currentWidth += spaceWidth + tokenWidth
          } else {
            lines.push(currentWidth)
            currentWidth = tokenWidth
          }
        }

        if (currentWidth > 0) {
          lines.push(currentWidth)
        }
        return lines.length <= reservedLines
      }
    }

    // 1. Short title fits completely without truncation
    const shortRes = fitTitleToBox('Butter Croissant', {
      availableWidth: 148,
      reservedLines: 2,
      measure: simulateBoxMeasure(148, 2),
    })
    assert.deepEqual(shortRes, { text: 'Butter Croissant', isTruncated: false })

    // 2. Long multi-word title truncates strictly on complete words and strips dangling connectors
    const longTitle = 'Charred Mushroom & Caramelized Onion Pizza (10")'
    const narrowDesktopRes = fitTitleToBox(longTitle, {
      availableWidth: 148, // ~18 chars per line
      reservedLines: 2,
      measure: simulateBoxMeasure(148, 2),
    })
    assert.equal(narrowDesktopRes.isTruncated, true)
    assert.equal(narrowDesktopRes.text.endsWith('…'), true)
    assert.equal(narrowDesktopRes.text.includes('&…'), false)
    // No mid-word slicing: every word before '…' is a complete token from the original title
    const strippedWords = narrowDesktopRes.text.slice(0, -1).split(' ')
    const originalTokens = tokenizeTitleForWrapping(longTitle).map((t) => t.text)
    for (let i = 0; i < strippedWords.length; i += 1) {
      assert.equal(strippedWords[i], originalTokens[i])
    }

    // 3. Widening width or increasing reserved lines (e.g. mobile 3-line mode) fits more / full title
    const mobileThreeLineRes = fitTitleToBox(longTitle, {
      availableWidth: 148,
      reservedLines: 3,
      measure: simulateBoxMeasure(148, 3),
    })
    assert.deepEqual(mobileThreeLineRes, { text: longTitle, isTruncated: false })

    // 4. Arbitrary newly added long name keeps parenthesized measurement atomic
    const customName = 'Hyderabadi Subz Dum Handi Biryani (500 g)'
    const customRes = fitTitleToBox(customName, {
      availableWidth: 148,
      reservedLines: 2,
      measure: simulateBoxMeasure(148, 2),
    })
    assert.equal(customRes.isTruncated, true)
    assert.equal(customRes.text.includes('(500'), false)
    assert.equal(customRes.text, 'Hyderabadi Subz Dum Handi Biryani…')

    // 5. Multi-word title with an exceptionally long second token drops the second word cleanly
    const secondLongRes = fitTitleToBox('Chef SupercalifragilisticexpialidociousSpecial', {
      availableWidth: 120,
      reservedLines: 2,
      measure: simulateBoxMeasure(120, 2),
    })
    assert.deepEqual(secondLongRes, { text: 'Chef…', isTruncated: true })

    // 6. Single exceptionally long unbreakable token wraps when it fits within reserved lines,
    // and truncates with prefix+'…' without overflowing when it exceeds reserved lines
    const twoLineToken = 'Abcdefghijklmnopqrstuvwx' // 24 chars * 8px = 192px (fits 2 lines of 120px)
    const twoLineRes = fitTitleToBox(twoLineToken, {
      availableWidth: 120,
      reservedLines: 2,
      measure: simulateBoxMeasure(120, 2),
    })
    assert.deepEqual(twoLineRes, { text: twoLineToken, isTruncated: false })

    const extremeToken = 'A'.repeat(64) // 512px > 2 lines of 120px (30 chars max)
    const extremeRes = fitTitleToBox(extremeToken, {
      availableWidth: 120,
      reservedLines: 2,
      measure: simulateBoxMeasure(120, 2),
    })
    assert.equal(extremeRes.isTruncated, true)
    assert.equal(extremeRes.text.endsWith('…'), true)
    assert.ok(extremeRes.text.length <= 30)
  })

  it('measures live title elements via DOM probe and wires ResizeObserver + font-loading listeners in MenuItemCard', () => {
    const originalWindow = globalThis.window
    const originalDocument = globalThis.document

    try {
      const probeMock = {
        isConnected: true,
        style: {},
        _text: '',
        set textContent(val) {
          this._text = val
        },
        get textContent() {
          return this._text
        },
        setAttribute() {},
        appendChild(node) {
          this._text += node.textContent || ''
        },
        get scrollWidth() {
          // Simulate 8px per char single-line unless overflowWrap === 'break-word'
          if (this.style.overflowWrap === 'break-word') {
            return Math.min(parseFloat(this.style.width) || 0, this._text.length * 8)
          }
          const maxWord = this._text
            .split(/\s+/)
            .reduce((max, w) => Math.max(max, w.length * 8), 0)
          return Math.max(maxWord, 0)
        },
        get scrollHeight() {
          const width = parseFloat(this.style.width) || 148
          const lineHeight = parseFloat(this.style.lineHeight) || 20
          const words = this._text.split(/\s+/).filter(Boolean)
          let lines = 1
          let lineW = 0
          for (const w of words) {
            const wPx = w.length * 8
            if (lineW === 0) {
              lineW = wPx
            } else if (lineW + 8 + wPx <= width) {
              lineW += 8 + wPx
            } else {
              lines += 1
              lineW = wPx
            }
          }
          return lines * lineHeight
        },
      }

      globalThis.document = {
        body: {
          appendChild() {},
        },
        createElement(tag) {
          if (tag === 'span') {
            return { style: {}, textContent: '' }
          }
          return probeMock
        },
        createTextNode(text) {
          return { textContent: text }
        },
      }
      globalThis.window = {
        getComputedStyle() {
          return {
            paddingLeft: '0px',
            paddingRight: '0px',
            fontFamily: 'Georgia',
            fontSize: '16px',
            fontWeight: '700',
            fontStyle: 'normal',
            letterSpacing: 'normal',
            wordSpacing: 'normal',
            lineHeight: '20px',
            getPropertyValue(prop) {
              if (prop === '--orders-title-lines') return '2'
              if (prop === '--orders-title-line-height') return '1.26'
              return ''
            },
          }
        },
      }

      const titleEl = {
        clientWidth: 148,
        getBoundingClientRect: () => ({ width: 148 }),
      }

      const measured = fitTitleElement(
        titleEl,
        'Charred Mushroom & Caramelized Onion Pizza (10")',
      )
      assert.ok(measured)
      assert.equal(measured.isTruncated, true)
      assert.equal(measured.text.endsWith('…'), true)
      assert.equal(measured.text.includes('Carameliz…'), false)
    } finally {
      if (originalWindow === undefined) {
        delete globalThis.window
      } else {
        globalThis.window = originalWindow
      }
      if (originalDocument === undefined) {
        delete globalThis.document
      } else {
        globalThis.document = originalDocument
      }
    }

    const cardSource = readFileSync(
      new URL('./components/MenuItemCard.jsx', import.meta.url),
      'utf8',
    )
    assert.match(cardSource, /useLayoutEffect/)
    assert.match(cardSource, /ResizeObserver/)
    assert.match(cardSource, /document\.fonts/)
    assert.match(cardSource, /loadingdone/)
    assert.match(cardSource, /data-title-fitted/)
  })

  it('enforces 1024px Accompaniments sidebar fit, exact collapsed card height parity, and aligned collapsed masonry rows', () => {
    const css = readFileSync(new URL('./orders.css', import.meta.url), 'utf8')

    // Nonbreaking helper & no auto-hyphenation
    assert.match(css, /\.orders-nowrap\s*\{[\s\S]*?white-space:\s*nowrap;[\s\S]*?overflow-wrap:\s*normal;[\s\S]*?word-break:\s*normal;/)
    assert.match(css, /\.orders-page\s*\{[\s\S]*?hyphens:\s*none;/)

    // 1024px compact sidebar preserves 224px column while tightening internal spacing for Accompaniments
    assert.match(
      css,
      /@media \(max-width:\s*1199px\)[\s\S]*?\.orders-browse-layout\s*\{[\s\S]*?grid-template-columns:\s*224px minmax\(0,\s*1fr\);[\s\S]*?\.orders-sidebar__panel\s*\{[\s\S]*?padding:\s*10px 8px;[\s\S]*?\.orders-category-option\s*\{[\s\S]*?padding:\s*5px 6px;[\s\S]*?gap:\s*5px;[\s\S]*?font-size:\s*0\.8rem;/,
    )

    // Exact collapsed card height parity: header min-height, fitted title un-clamp, action vs stepper box height
    assert.match(css, /\.orders-item-card__header\s*\{[\s\S]*?min-height:\s*24px;/)
    assert.match(css, /\.orders-item-card__title\[data-title-fitted='true'\]\s*\{[\s\S]*?display:\s*block;[\s\S]*?-webkit-line-clamp:\s*unset;/)
    assert.match(css, /\.orders-item-card__footer\s*\{[\s\S]*?min-height:\s*46px;/)
    assert.match(css, /\.orders-item-card__action\s*\{[\s\S]*?box-sizing:\s*border-box;[\s\S]*?height:\s*36px;[\s\S]*?min-height:\s*36px;/)
    assert.match(css, /\.orders-qty-stepper--compact\s*\{[\s\S]*?box-sizing:\s*border-box;[\s\S]*?height:\s*36px;/)
    assert.match(css, /\.orders-qty-stepper--compact \.orders-qty-stepper__btn\s*\{[\s\S]*?height:\s*100%;/)

    // <= 1023px mobile/tablet parity for 44px action & stepper controls
    assert.match(
      css,
      /@media \(width < 1024px\)[\s\S]*?\.orders-item-card__action\s*\{[\s\S]*?height:\s*44px;[\s\S]*?min-height:\s*44px;[\s\S]*?\.orders-item-card \.orders-qty-stepper--compact\s*\{[\s\S]*?height:\s*44px;[\s\S]*?min-height:\s*44px;[\s\S]*?\.orders-item-card \.orders-qty-stepper__btn\s*\{[\s\S]*?height:\s*100%;/,
    )

    // Collapsed masonry with identical card heights aligns every row cleanly in original sequence
    const collapsedLayout = computeMasonryLayout({
      heights: [266, 266, 266, 266, 266, 266, 266, 266],
      containerWidth: 890,
      colCount: 4,
      columnGap: 14,
      rowGap: 14,
    })
    assert.deepEqual(
      collapsedLayout.positions.map((p) => p.column),
      [0, 1, 2, 3, 0, 1, 2, 3],
    )
    assert.deepEqual(
      collapsedLayout.positions.slice(0, 4).map((p) => p.top),
      [0, 0, 0, 0],
    )
    assert.deepEqual(
      collapsedLayout.positions.slice(4, 8).map((p) => p.top),
      [280, 280, 280, 280],
    )
  })
})
