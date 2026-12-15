import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import menuItemsSeed from '../../data/menuItems.seed.json' with { type: 'json' }
import menuTaxonomy from '../../data/menuTaxonomy.json' with { type: 'json' }
import { createDemoPreviewPermissionAdapter } from '../../services/ordersPermissionAdapter.js'
import {
  createMenuItem,
  DEFAULT_MENU_ID,
  deleteMenuItem,
  extractCatalogCategories,
  extractCatalogDietaryOptions,
  extractCatalogSubcategories,
  extractMenuCategories,
  extractMenuDietaryOptions,
  extractMenuSubcategories,
  filterCatalogItems,
  filterMenuItems,
  formatINR,
  generateUniqueMenuItemId,
  getCatalogStats,
  getItemMenuMembership,
  getMenuDefinitions,
  getMenuItems,
  getMenuItemsForMenu,
  getMenuStats,
  getSharedMenuIds,
  groupMenuItemsByCategory,
  isSharedMenuItem,
  MENU_SCHEMA_VERSION,
  MENU_SORT_OPTIONS,
  migrateMenuCatalog,
  ORDERS_STORAGE_KEYS,
  saveMenuItems,
  sortMenuItems,
  toggleMenuItemAvailability,
  updateMenuItem,
  validateMenuItemInput,
  validateMenuItemTaxonomyMemberships,
  validatePriceRange,
} from '../../services/ordersService.js'
import {
  buildSubcategoryIdsByCategory,
  makeSubcategorySelectionKey,
  packSubcategoryRows,
  resolveManageDefaultScope,
} from './components/filterControls.js'
import {
  allowsRepositoryOnlyAttribution,
  isSafeLocalImagePath,
  resolveMenuHeaderBackground,
  resolveMenuItemMedia,
} from './data/menuImages.js'
import manifest from './data/menuImageManifest.json' with { type: 'json' }

function createMockLocalStorage(initial = {}, options = {}) {
  const store = new Map(Object.entries(initial))
  return {
    getItem(key) {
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

describe('Central catalog, taxonomy, desserts, and dietary integrity', () => {
  it('preserves all 20 Task004 stable IDs with unique IDs and SKUs', () => {
    const legacyIds = [
      'menu-str-01',
      'menu-str-02',
      'menu-str-03',
      'menu-str-04',
      'menu-main-01',
      'menu-main-02',
      'menu-main-03',
      'menu-main-04',
      'menu-brd-01',
      'menu-brd-02',
      'menu-brd-03',
      'menu-bev-01',
      'menu-bev-02',
      'menu-bev-03',
      'menu-caf-01',
      'menu-caf-02',
      'menu-caf-03',
      'menu-des-01',
      'menu-des-02',
      'menu-des-03',
    ]

    const ids = new Set()
    const skus = new Set()
    for (const item of menuItemsSeed) {
      assert.ok(!ids.has(item.id), `Duplicate id: ${item.id}`)
      assert.ok(!skus.has(item.sku), `Duplicate sku: ${item.sku}`)
      ids.add(item.id)
      skus.add(item.sku)
    }

    for (const legacyId of legacyIds) {
      assert.ok(ids.has(legacyId), `Missing preserved Task004 ID: ${legacyId}`)
    }
  })

  it('defines exact ordered categories for Restaurant and Café with Drinks last', () => {
    const defs = getMenuDefinitions()
    const restaurant = defs.find((m) => m.id === 'restaurant')
    const cafe = defs.find((m) => m.id === 'cafe')

    assert.ok(restaurant)
    assert.ok(cafe)

    assert.deepEqual(
      restaurant.categories.map((c) => c.id),
      [
        'starters',
        'mains',
        'rice-dal',
        'breads',
        'accompaniments',
        'desserts',
        'drinks',
      ],
    )
    assert.equal(restaurant.categories.at(-1).id, 'drinks')

    assert.deepEqual(
      cafe.categories.map((c) => c.id),
      [
        'pizza',
        'pasta',
        'burgers',
        'sandwiches',
        'snacks-fries',
        'bakery',
        'desserts',
        'coffee',
        'tea',
        'drinks',
      ],
    )
    assert.equal(cafe.categories.at(-1).id, 'drinks')
    assert.equal(DEFAULT_MENU_ID, 'restaurant')
    assert.equal(menuTaxonomy.schemaVersion, MENU_SCHEMA_VERSION)
    assert.equal(MENU_SCHEMA_VERSION, 4)
  })

  it('avoids veg+vegan tag contradictions, honey+vegan issues, and unsupported allergen claims', () => {
    for (const item of menuItemsSeed) {
      const text = `${item.name} ${item.description}`.toLowerCase()
      if (text.includes('honey')) {
        assert.notEqual(
          item.dietary,
          'vegan',
          `Honey item ${item.id} must not be classified as vegan`,
        )
        assert.ok(
          !item.dietaryTags.includes('vegan'),
          `Honey item ${item.id} must not have vegan tag`,
        )
      }

      assert.ok(
        !(item.dietaryTags.includes('veg') && item.dietaryTags.includes('vegan')),
        `Item ${item.id} must not carry both veg and vegan tags`,
      )
      assert.ok(
        !item.dietaryTags.includes('gluten-free'),
        `Item ${item.id} must not carry unsupported gluten-free allergen claim`,
      )
      if (item.dietary === 'vegan') {
        assert.deepEqual(item.dietaryTags, ['vegan'])
      }
    }
  })

  it('expands dessert variety naturally in both menus with stable shared records and honest placeholders', () => {
    const restDesserts = getMenuItemsForMenu(menuItemsSeed, 'restaurant').filter(
      (i) => i.categoryId === 'desserts',
    )
    const cafeDesserts = getMenuItemsForMenu(menuItemsSeed, 'cafe').filter(
      (i) => i.categoryId === 'desserts',
    )

    assert.ok(restDesserts.length >= 6)
    assert.ok(cafeDesserts.length >= 6)

    for (const newId of [
      'rest-des-05',
      'rest-des-06',
      'shared-des-01',
      'shared-des-02',
      'cafe-des-03',
      'cafe-des-04',
    ]) {
      const item = menuItemsSeed.find((entry) => entry.id === newId)
      assert.ok(item, `Missing expanded dessert ${newId}`)
      const media = resolveMenuItemMedia(item)
      assert.equal(media.src, null, `New dessert ${newId} should use honest placeholder until 005C/D`)
      assert.equal(media.credit, null)
    }

    const basque = menuItemsSeed.find((i) => i.id === 'shared-des-01')
    assert.equal(getItemMenuMembership(basque, 'restaurant')?.categoryId, 'desserts')
    assert.equal(getItemMenuMembership(basque, 'cafe')?.categoryId, 'desserts')
  })

  it('includes required Restaurant section contents (soups/salads, no rice/dal in mains, named combos, breads, accompaniments)', () => {
    const restItems = getMenuItemsForMenu(menuItemsSeed, 'restaurant')
    const starters = restItems.filter((i) => i.categoryId === 'starters')
    const mains = restItems.filter((i) => i.categoryId === 'mains')
    const riceDal = restItems.filter((i) => i.categoryId === 'rice-dal')
    const breads = restItems.filter((i) => i.categoryId === 'breads')
    const accompaniments = restItems.filter((i) => i.categoryId === 'accompaniments')

    assert.ok(starters.some((i) => i.subcategoryId === 'soups'))
    assert.ok(starters.some((i) => i.subcategoryId === 'salads'))

    for (const mainItem of mains) {
      assert.ok(
        !/\b(dal|biryani|pulao|jeera rice|basmati rice)\b/i.test(mainItem.name),
        `Main Course item ${mainItem.name} should not be a rice/dal dish`,
      )
    }

    assert.ok(riceDal.some((i) => i.subcategoryId === 'dal-dishes'))
    assert.ok(riceDal.some((i) => i.subcategoryId === 'rice-biryani'))
    assert.ok(riceDal.some((i) => i.subcategoryId === 'rice-dal-combos'))

    const breadNames = breads.map((b) => b.name.toLowerCase()).join(' | ')
    for (const term of ['chapati', 'tandoori', 'naan', 'paratha', 'garlic bread']) {
      assert.ok(breadNames.includes(term), `Breads missing ${term}`)
    }

    const accNames = accompaniments.map((a) => a.name.toLowerCase()).join(' | ')
    for (const term of ['papad', 'chaas', 'lassi', 'curd', 'raita']) {
      assert.ok(accNames.includes(term), `Accompaniments missing ${term}`)
    }
    for (const movedTerm of ['water', 'pepsi', 'coca-cola', 'thums up']) {
      assert.ok(
        !accNames.includes(movedTerm),
        `Accompaniments should no longer contain ${movedTerm}`,
      )
    }

    const drinks = restItems.filter((i) => i.categoryId === 'drinks')
    const drinkNames = drinks.map((d) => d.name.toLowerCase()).join(' | ')
    for (const movedTerm of ['water', 'pepsi', 'coca-cola', 'thums up']) {
      assert.ok(drinkNames.includes(movedTerm), `Restaurant Drinks missing ${movedTerm}`)
    }
  })
})

describe('Contextual filters, price validation, and within-group sorting', () => {
  it('supports shared items as a single record with different categories per menu', () => {
    const arancini = menuItemsSeed.find((i) => i.id === 'menu-str-04')
    const garlicBread = menuItemsSeed.find((i) => i.id === 'shared-brd-01')
    const pepsi = menuItemsSeed.find((i) => i.id === 'shared-drk-02')

    assert.equal(getItemMenuMembership(arancini, 'restaurant')?.categoryId, 'starters')
    assert.equal(getItemMenuMembership(arancini, 'cafe')?.categoryId, 'snacks-fries')

    assert.equal(getItemMenuMembership(garlicBread, 'restaurant')?.categoryId, 'breads')
    assert.equal(getItemMenuMembership(garlicBread, 'cafe')?.categoryId, 'snacks-fries')

    assert.equal(getItemMenuMembership(pepsi, 'restaurant')?.categoryId, 'drinks')
    assert.equal(getItemMenuMembership(pepsi, 'restaurant')?.subcategoryId, 'water-aerated')
    assert.equal(getItemMenuMembership(pepsi, 'cafe')?.categoryId, 'drinks')
    assert.equal(getItemMenuMembership(pepsi, 'cafe')?.subcategoryId, 'water-aerated')

    const pizza = menuItemsSeed.find((i) => i.id === 'cafe-piz-01')
    assert.equal(getItemMenuMembership(pizza, 'restaurant'), null)
    assert.equal(getItemMenuMembership(pizza, 'cafe')?.categoryId, 'pizza')
  })

  it('computes selected menu stats as total, available, unavailable only and matches category sums', () => {
    for (const menuId of ['restaurant', 'cafe']) {
      const stats = getMenuStats(menuItemsSeed, menuId)
      assert.deepEqual(Object.keys(stats).sort(), [
        'availableCount',
        'totalCount',
        'unavailableCount',
      ])
      assert.equal(stats.availableCount + stats.unavailableCount, stats.totalCount)

      const categories = extractMenuCategories(menuItemsSeed, menuId)
      const sumTotal = categories.reduce((acc, c) => acc + c.totalCount, 0)
      const sumAvailable = categories.reduce((acc, c) => acc + c.availableCount, 0)
      assert.equal(sumTotal, stats.totalCount)
      assert.equal(sumAvailable, stats.availableCount)
    }
  })

  it('extracts contextual subcategories and dietary options from actual scoped items', () => {
    assert.deepEqual(extractMenuSubcategories(menuItemsSeed, 'restaurant', 'all'), [])
    const starterSubs = extractMenuSubcategories(menuItemsSeed, 'restaurant', 'starters')
    assert.deepEqual(
      starterSubs.map((s) => s.id),
      ['soups', 'salads', 'tandoor-small-plates'],
    )

    // Bakery has no non-veg items and no gluten-free items
    const bakeryDietary = extractMenuDietaryOptions(menuItemsSeed, {
      menuId: 'cafe',
      categoryId: 'bakery',
    }).map((d) => d.id)
    assert.deepEqual(bakeryDietary, ['all', 'veg', 'vegan'])

    // Indian Curries has veg and non-veg, but no vegan items
    const curryDietary = extractMenuDietaryOptions(menuItemsSeed, {
      menuId: 'restaurant',
      categoryId: 'mains',
      subcategoryId: 'indian-curries',
    }).map((d) => d.id)
    assert.deepEqual(curryDietary, ['all', 'veg', 'non-veg'])
  })

  it('validates min/max price ranges and filters within valid bounds', () => {
    assert.equal(validatePriceRange('', '').valid, true)
    assert.equal(validatePriceRange('0', '200').valid, true)
    assert.equal(validatePriceRange('-5', '200').valid, false)
    assert.equal(validatePriceRange('abc', '').valid, false)
    assert.equal(validatePriceRange('500', '200').valid, false)

    const filtered = filterMenuItems(menuItemsSeed, {
      menuId: 'cafe',
      minPrice: 150,
      maxPrice: 200,
    })
    assert.ok(filtered.length > 0)
    for (const item of filtered) {
      assert.ok(item.price >= 150 && item.price <= 200)
    }
  })

  it('groups filtered items by data-driven category & subcategory order and sorts within ordered groups', () => {
    const restGroups = groupMenuItemsByCategory(menuItemsSeed, 'restaurant', {
      sortBy: 'price-asc',
    })
    assert.deepEqual(
      restGroups.map((g) => g.id),
      [
        'starters',
        'mains',
        'rice-dal',
        'breads',
        'accompaniments',
        'desserts',
        'drinks',
      ],
    )
    assert.deepEqual(
      restGroups[0].subcategories.map((s) => s.id),
      ['soups', 'salads', 'tandoor-small-plates'],
    )

    for (const group of restGroups) {
      for (const sub of group.subcategories) {
        for (let i = 1; i < sub.items.length; i += 1) {
          assert.ok(sub.items[i - 1].price <= sub.items[i].price)
        }
      }
    }

    const nameDescSorted = sortMenuItems(
      [
        { id: '1', name: 'Beta', price: 100 },
        { id: '2', name: 'Alpha', price: 200 },
        { id: '3', name: 'Gamma', price: 150 },
      ],
      'name-desc',
    )
    assert.deepEqual(
      nameDescSorted.map((i) => i.name),
      ['Gamma', 'Beta', 'Alpha'],
    )
  })
})

describe('Safe versioned migration (v1/v2 -> v3) and LocalStorage resilience', () => {
  it('seeds v3 catalog and writes schema metadata when storage is empty', () => {
    const mockStorage = createMockLocalStorage()
    globalThis.window = { localStorage: mockStorage }

    const loaded = getMenuItems()
    assert.equal(loaded.length, menuItemsSeed.length)

    const meta = JSON.parse(mockStorage.getItem(ORDERS_STORAGE_KEYS.MENU_CATALOG_META))
    assert.equal(meta.version, MENU_SCHEMA_VERSION)
  })

  it('preserves intentional empty array [] during v1/v2 -> v3 migration without re-seeding', () => {
    for (const initial of [
      { [ORDERS_STORAGE_KEYS.MENU_ITEMS]: '[]' },
      {
        [ORDERS_STORAGE_KEYS.MENU_ITEMS]: '[]',
        [ORDERS_STORAGE_KEYS.MENU_CATALOG_META]: JSON.stringify({ version: 2 }),
      },
    ]) {
      const mockStorage = createMockLocalStorage(initial)
      globalThis.window = { localStorage: mockStorage }

      const loaded = getMenuItems()
      assert.deepEqual(loaded, [])
      assert.equal(mockStorage.getItem(ORDERS_STORAGE_KEYS.MENU_ITEMS), '[]')

      const meta = JSON.parse(mockStorage.getItem(ORDERS_STORAGE_KEYS.MENU_CATALOG_META))
      assert.equal(meta.version, MENU_SCHEMA_VERSION)
    }
  })

  it('migrates v1 persisted customizations, preserves deletions, fixes honey-vegan bug, strips unsupported GF, and merges v2+v3 dishes', () => {
    const legacyV1Catalog = [
      {
        id: 'menu-str-01',
        sku: 'STR-101',
        name: 'Chef Signature Paneer Tikka',
        categoryId: 'starters',
        category: 'Starters',
        price: 389,
        currency: 'INR',
        dietary: 'veg',
        dietaryTags: ['veg', 'gluten-free'],
        available: false,
        prepTimeMins: 15,
        portion: '6 pcs',
        kitchenStation: 'Tandoor',
        spiceLevel: 'Medium',
        description: 'Customized description preserved across upgrade.',
      },
      {
        id: 'menu-str-02',
        sku: 'STR-102',
        name: 'Crispy Lotus Stem Honey Chilli',
        categoryId: 'starters',
        category: 'Starters',
        price: 325,
        currency: 'INR',
        dietary: 'vegan',
        dietaryTags: ['vegan', 'veg'],
        available: true,
        prepTimeMins: 12,
        portion: '220 g',
        kitchenStation: 'Wok',
        spiceLevel: 'Medium',
        description: 'Crisp sliced lotus stem tossed with toasted sesame, spring onion, crushed red chilli, and maple-ginger glaze.',
      },
      {
        id: 'menu-main-01',
        sku: 'MNS-201',
        name: 'Dal Tadka & Jeera Rice Bowl',
        categoryId: 'mains',
        category: 'Main Course',
        price: 399,
        currency: 'INR',
        dietary: 'veg',
        dietaryTags: ['veg', 'gluten-free'],
        available: true,
      },
      {
        id: 'custom-cafe-01',
        sku: 'CUS-901',
        name: 'Custom Almond Croissant',
        categoryId: 'cafe-bakery',
        category: 'Cafe & Bakery',
        price: 230,
        currency: 'INR',
        dietary: 'veg',
        dietaryTags: ['veg'],
        available: true,
      },
    ]

    const mockStorage = createMockLocalStorage({
      [ORDERS_STORAGE_KEYS.MENU_ITEMS]: JSON.stringify(legacyV1Catalog),
    })
    globalThis.window = { localStorage: mockStorage }

    const migrated = getMenuItems()

    const customPaneer = migrated.find((i) => i.id === 'menu-str-01')
    assert.equal(customPaneer.name, 'Chef Signature Paneer Tikka')
    assert.equal(customPaneer.price, 389)
    assert.equal(customPaneer.available, false)
    assert.equal(customPaneer.description, 'Customized description preserved across upgrade.')
    assert.ok(!customPaneer.dietaryTags.includes('gluten-free'))

    const honeyLotus = migrated.find((i) => i.id === 'menu-str-02')
    assert.equal(honeyLotus.dietary, 'veg')
    assert.ok(!honeyLotus.dietaryTags.includes('vegan'))

    const dalBowl = migrated.find((i) => i.id === 'menu-main-01')
    assert.equal(dalBowl.price, 399)
    assert.equal(dalBowl.menuMemberships.restaurant.categoryId, 'rice-dal')

    const customCroissant = migrated.find((i) => i.id === 'custom-cafe-01')
    assert.equal(customCroissant.menuMemberships.cafe.categoryId, 'bakery')

    assert.equal(migrated.find((i) => i.id === 'menu-str-04'), undefined)
    assert.equal(migrated.find((i) => i.id === 'menu-des-03'), undefined)
    assert.equal(migrated.find((i) => i.id === 'menu-main-02'), undefined)

    assert.ok(migrated.find((i) => i.id === 'cafe-piz-01'))
    assert.ok(migrated.find((i) => i.id === 'rest-rd-01'))
    assert.ok(migrated.find((i) => i.id === 'rest-des-05'))
    assert.ok(migrated.find((i) => i.id === 'shared-des-01'))

    const secondRun = migrateMenuCatalog(migrated, MENU_SCHEMA_VERSION)
    assert.equal(secondRun.migrated, false)
    assert.equal(secondRun.items.length, migrated.length)
  })

  it('migrates v2 -> v3 preserving v2 edits & deletions, cleaning vegan+veg tags, and adding new v3 desserts only', () => {
    const v2Persisted = [
      {
        id: 'rest-str-05',
        sku: 'STR-105',
        name: 'Custom Roasted Tomato Soup',
        categoryId: 'starters',
        category: 'Starters',
        price: 240,
        currency: 'INR',
        dietary: 'vegan',
        dietaryTags: ['vegan', 'veg', 'gluten-free'],
        available: true,
        menuMemberships: {
          restaurant: { categoryId: 'starters', subcategoryId: 'soups' },
        },
      },
      // Note: cafe-piz-01, menu-str-01, etc. intentionally deleted by staff in v2
    ]

    const mockStorage = createMockLocalStorage({
      [ORDERS_STORAGE_KEYS.MENU_ITEMS]: JSON.stringify(v2Persisted),
      [ORDERS_STORAGE_KEYS.MENU_CATALOG_META]: JSON.stringify({ version: 2 }),
    })
    globalThis.window = { localStorage: mockStorage }

    const migrated = getMenuItems()

    const soup = migrated.find((i) => i.id === 'rest-str-05')
    assert.equal(soup.name, 'Custom Roasted Tomato Soup')
    assert.equal(soup.price, 240)
    assert.equal(soup.dietary, 'vegan')
    assert.deepEqual(soup.dietaryTags, ['vegan'])

    // Deleted v1/v2 items stay deleted
    assert.equal(migrated.find((i) => i.id === 'cafe-piz-01'), undefined)
    assert.equal(migrated.find((i) => i.id === 'menu-str-01'), undefined)

    // Newly introduced v3 desserts are merged in
    assert.ok(migrated.find((i) => i.id === 'rest-des-05'))
    assert.ok(migrated.find((i) => i.id === 'rest-des-06'))
    assert.ok(migrated.find((i) => i.id === 'shared-des-01'))
    assert.ok(migrated.find((i) => i.id === 'shared-des-02'))
    assert.ok(migrated.find((i) => i.id === 'cafe-des-03'))
    assert.ok(migrated.find((i) => i.id === 'cafe-des-04'))
    assert.equal(migrated.length, 7)

    // Idempotent on subsequent load
    const reloaded = getMenuItems()
    assert.equal(reloaded.length, 7)
  })

  it('rejects veg+vegan contradictions in saveMenuItems and keeps v3 deletions deleted', () => {
    const subset = menuItemsSeed.slice(0, 5)
    const mockStorage = createMockLocalStorage()
    globalThis.window = { localStorage: mockStorage }

    const saveResult = saveMenuItems(subset)
    assert.equal(saveResult.ok, true)

    const loaded = getMenuItems()
    assert.equal(loaded.length, 5)

    const badVeganVeg = saveMenuItems([
      {
        id: 'bad-1',
        name: 'Contradictory Veg+Vegan Dish',
        price: 100,
        dietary: 'veg',
        dietaryTags: ['veg', 'vegan'],
      },
    ])
    assert.equal(badVeganVeg.ok, false)

    const badVeganWithVegTag = saveMenuItems([
      {
        id: 'bad-2',
        name: 'Contradictory Vegan With Veg Tag',
        price: 100,
        dietary: 'vegan',
        dietaryTags: ['vegan', 'veg'],
      },
    ])
    assert.equal(badVeganWithVegTag.ok, false)
    assert.equal(getMenuItems().length, 5)
  })

  it('handles partial corruption without losing valid records and handles failed storage writes safely', () => {
    const partialCorrupt = [
      null,
      { id: '', name: 'Missing ID', price: 100 },
      { id: 'bad-price', name: 'Negative', price: -10 },
      {
        id: 'valid-custom-1',
        sku: 'CUS-001',
        name: 'Valid Preserved Dish',
        price: 250,
        dietary: 'veg',
        dietaryTags: ['veg'],
        available: true,
        menuMemberships: {
          restaurant: { categoryId: 'starters', subcategoryId: 'soups' },
        },
      },
    ]

    const migratedPartial = migrateMenuCatalog(partialCorrupt, MENU_SCHEMA_VERSION)
    assert.equal(migratedPartial.validInputCount, 1)
    assert.equal(migratedPartial.items.length, 1)
    assert.equal(migratedPartial.items[0].id, 'valid-custom-1')

    // Failed storage writes never crash getMenuItems and return clean failure in saveMenuItems
    const readOnlyStorage = createMockLocalStorage({}, { throwOnSet: true })
    globalThis.window = { localStorage: readOnlyStorage }

    const loadedWhenWriteFails = getMenuItems()
    assert.equal(loadedWhenWriteFails.length, menuItemsSeed.length)

    const saveFailed = saveMenuItems(menuItemsSeed.slice(0, 2))
    assert.equal(saveFailed.ok, false)
    assert.match(saveFailed.error, /QuotaExceededError/i)
  })

  it('rolls back MENU_ITEMS on meta write failure and preserves v3 deletions when meta is missing', () => {
    const v2Initial = JSON.stringify([
      {
        id: 'rest-str-05',
        sku: 'STR-105',
        name: 'Custom Soup',
        price: 225,
        dietary: 'vegan',
        dietaryTags: ['vegan'],
        available: true,
        menuMemberships: {
          restaurant: { categoryId: 'starters', subcategoryId: 'soups' },
        },
      },
    ])
    const v2Meta = JSON.stringify({ version: 2 })

    const metaFailStorage = createMockLocalStorage(
      {
        [ORDERS_STORAGE_KEYS.MENU_ITEMS]: v2Initial,
        [ORDERS_STORAGE_KEYS.MENU_CATALOG_META]: v2Meta,
      },
      { throwOnKey: ORDERS_STORAGE_KEYS.MENU_CATALOG_META },
    )
    globalThis.window = { localStorage: metaFailStorage }

    // getMenuItems returns migrated items in-memory but rolls back MENU_ITEMS when meta write fails
    const migratedInMemory = getMenuItems()
    assert.equal(migratedInMemory.length, 7)
    assert.equal(metaFailStorage.getItem(ORDERS_STORAGE_KEYS.MENU_ITEMS), v2Initial)
    assert.equal(metaFailStorage.getItem(ORDERS_STORAGE_KEYS.MENU_CATALOG_META), v2Meta)

    // saveMenuItems fails atomically and rolls back MENU_ITEMS when meta write fails
    const saveMetaFail = saveMenuItems(menuItemsSeed.slice(0, 2))
    assert.equal(saveMetaFail.ok, false)
    assert.equal(metaFailStorage.getItem(ORDERS_STORAGE_KEYS.MENU_ITEMS), v2Initial)
    assert.equal(metaFailStorage.getItem(ORDERS_STORAGE_KEYS.MENU_CATALOG_META), v2Meta)

    // Already-v3 catalog with missing meta does not resurrect deleted v3 desserts
    const v3WithoutRestDes06 = [
      menuItemsSeed.find((i) => i.id === 'rest-des-05'),
    ]
    const missingMetaV3Storage = createMockLocalStorage({
      [ORDERS_STORAGE_KEYS.MENU_ITEMS]: JSON.stringify(v3WithoutRestDes06),
    })
    globalThis.window = { localStorage: missingMetaV3Storage }

    const loadedV3 = getMenuItems()
    assert.equal(loadedV3.length, 1)
    assert.equal(loadedV3[0].id, 'rest-des-05')
  })

  it('falls back safely on corrupted storage without overwriting stored data', () => {
    const mockStorage = createMockLocalStorage({
      [ORDERS_STORAGE_KEYS.MENU_ITEMS]: '{corrupted-json',
    })
    globalThis.window = { localStorage: mockStorage }

    const loaded = getMenuItems()
    assert.equal(loaded.length, menuItemsSeed.length)
    assert.equal(mockStorage.getItem(ORDERS_STORAGE_KEYS.MENU_ITEMS), '{corrupted-json')
  })
})

describe('Image path safety, override credit decoupling, and license attribution', () => {
  it('rejects protocol-relative, backslash, traversal, SVG data, and external URLs', () => {
    assert.equal(isSafeLocalImagePath('/images/dish.jpg'), true)
    assert.equal(isSafeLocalImagePath('./assets/dish.webp'), true)
    assert.equal(isSafeLocalImagePath('data:image/png;base64,iVBORw0KGgo='), true)

    assert.equal(isSafeLocalImagePath('//evil.com/dish.jpg'), false)
    assert.equal(isSafeLocalImagePath('/\\evil.com/dish.jpg'), false)
    assert.equal(isSafeLocalImagePath('\\server\\share\\dish.jpg'), false)
    assert.equal(isSafeLocalImagePath('./assets\\dish.jpg'), false)
    assert.equal(isSafeLocalImagePath('https://example.com/dish.jpg'), false)
    assert.equal(isSafeLocalImagePath('http://example.com/dish.jpg'), false)
    assert.equal(isSafeLocalImagePath('javascript:alert(1)'), false)
    assert.equal(isSafeLocalImagePath('/../secret/dish.jpg'), false)
    assert.equal(isSafeLocalImagePath('data:image/svg+xml;base64,PHN2Zz4='), false)
  })

  it('omits manifest photo credits when an item overrides item.image locally and rejects unsafe overrides', () => {
    const itemWithOverride = {
      id: 'menu-str-01',
      name: 'Paneer Tikka Angara',
      category: 'Starters',
      image: '/custom/paneer-custom.jpg',
    }
    const resolvedOverride = resolveMenuItemMedia(itemWithOverride)
    assert.equal(resolvedOverride.src, '/custom/paneer-custom.jpg')
    assert.equal(resolvedOverride.credit, null)
    assert.equal(resolvedOverride.isOverride, true)
    assert.equal(resolvedOverride.alt, 'Paneer Tikka Angara — Starters')

    const itemWithUnsafeOverride = {
      id: 'menu-str-01',
      name: 'Paneer Tikka Angara',
      category: 'Starters',
      image: '//evil.com/paneer.jpg',
    }
    const resolvedUnsafe = resolveMenuItemMedia(itemWithUnsafeOverride)
    assert.equal(resolvedUnsafe.src, null)
    assert.equal(resolvedUnsafe.credit, null)
  })

  it('distinguishes repo-only attribution licenses from attribution-required licenses and resolves missing backgrounds to null', () => {
    assert.equal(allowsRepositoryOnlyAttribution(manifest.items['menu-main-03'].license), true)
    assert.equal(allowsRepositoryOnlyAttribution(manifest.items['menu-str-04'].license), true)
    assert.equal(allowsRepositoryOnlyAttribution(manifest.items['menu-str-01'].license), false)
    assert.equal(allowsRepositoryOnlyAttribution(manifest.items['menu-str-02'].license), false)

    assert.deepEqual(resolveMenuHeaderBackground('restaurant'), {
      src: null,
      fileName: 'restaurant-background.webp',
    })
    assert.deepEqual(resolveMenuHeaderBackground('cafe'), {
      src: null,
      fileName: 'cafe-background.webp',
    })
  })
})

describe('Menu item management CRUD, taxonomy validation, shared membership, and persistence', () => {
  const previewAuth = createDemoPreviewPermissionAdapter()

  it('creates single-menu and shared items with stable unique custom IDs and persists immediately', () => {
    const mockStorage = createMockLocalStorage()
    globalThis.window = { localStorage: mockStorage }

    const initial = getMenuItems()
    const createdRest = createMenuItem(
      {
        name: 'Smoked Garlic Naan',
        price: '125.50',
        dietary: 'veg',
        available: true,
        sku: 'BRD-901',
        portion: '2 pcs',
        kitchenStation: 'Tandoor',
        prepTimeMins: '8',
        spiceLevel: 'Mild',
        description: 'Charred clay-oven flatbread brushed with roasted garlic butter.',
        menuMemberships: {
          restaurant: { categoryId: 'breads', subcategoryId: 'garlic-breads' },
        },
      },
      initial,
      { permissionAdapter: previewAuth },
    )

    assert.equal(createdRest.ok, true)
    assert.ok(createdRest.item.id.startsWith('custom-rest-'))
    assert.equal(createdRest.item.price, 125.5)
    assert.deepEqual(createdRest.item.dietaryTags, ['veg'])
    assert.equal(resolveMenuItemMedia(createdRest.item).src, null)
    assert.equal(isSharedMenuItem(createdRest.item), false)
    assert.deepEqual(getSharedMenuIds(createdRest.item), ['restaurant'])

    const createdShared = createMenuItem(
      {
        name: 'Smoked Garlic Naan',
        price: 140,
        dietary: 'vegan',
        available: true,
        menuMemberships: {
          restaurant: { categoryId: 'breads', subcategoryId: 'garlic-breads' },
          cafe: { categoryId: 'snacks-fries', subcategoryId: 'small-bites' },
        },
      },
      createdRest.items,
      { permissionAdapter: previewAuth },
    )

    assert.equal(createdShared.ok, true)
    assert.ok(createdShared.item.id.startsWith('custom-shared-'))
    assert.notEqual(createdShared.item.id, createdRest.item.id)
    assert.equal(isSharedMenuItem(createdShared.item), true)
    assert.deepEqual(getSharedMenuIds(createdShared.item), ['restaurant', 'cafe'])

    // Verify collision-free ID generator against existing seed IDs
    const generatedNonColliding = generateUniqueMenuItemId(
      'Paneer Tikka Angara',
      createdShared.items,
      { restaurant: { categoryId: 'starters', subcategoryId: 'tandoor-small-plates' } },
    )
    assert.ok(generatedNonColliding.startsWith('custom-rest-'))
    assert.equal(menuItemsSeed.some((s) => s.id === generatedNonColliding), false)

    // Reload from storage and verify both Restaurant and Café projections
    const reloaded = getMenuItems()
    assert.equal(reloaded.length, initial.length + 2)
    const restProjected = getMenuItemsForMenu(reloaded, 'restaurant').find(
      (i) => i.id === createdShared.item.id,
    )
    const cafeProjected = getMenuItemsForMenu(reloaded, 'cafe').find(
      (i) => i.id === createdShared.item.id,
    )
    assert.equal(restProjected?.categoryId, 'breads')
    assert.equal(restProjected?.subcategoryId, 'garlic-breads')
    assert.equal(cafeProjected?.categoryId, 'snacks-fries')
    assert.equal(cafeProjected?.subcategoryId, 'small-bites')
  })

  it('edits shared items once, keeps stable IDs and image overrides, and updates dietary tags cleanly', () => {
    const seededShared = {
      ...menuItemsSeed.find((i) => i.id === 'shared-des-01'),
      image: '/custom/basque-cheesecake.jpg',
      imageAlt: 'Custom burnt Basque cheesecake',
    }
    const mockStorage = createMockLocalStorage({
      [ORDERS_STORAGE_KEYS.MENU_ITEMS]: JSON.stringify([seededShared]),
      [ORDERS_STORAGE_KEYS.MENU_CATALOG_META]: JSON.stringify({ version: MENU_SCHEMA_VERSION }),
    })
    globalThis.window = { localStorage: mockStorage }

    const current = getMenuItems()
    const updated = updateMenuItem(
      'shared-des-01',
      {
        name: 'Plant-Based Basque Cheesecake',
        price: 399,
        dietary: 'vegan',
        available: false,
        menuMemberships: {
          restaurant: { categoryId: 'desserts', subcategoryId: 'patisserie' },
          cafe: { categoryId: 'desserts', subcategoryId: 'tarts-cheesecakes' },
        },
      },
      current,
      { permissionAdapter: previewAuth },
    )

    assert.equal(updated.ok, true)
    assert.equal(updated.item.id, 'shared-des-01')
    assert.equal(updated.item.image, '/custom/basque-cheesecake.jpg')
    assert.equal(updated.item.imageAlt, 'Custom burnt Basque cheesecake')
    assert.equal(updated.item.dietary, 'vegan')
    assert.deepEqual(updated.item.dietaryTags, ['vegan'])
    assert.equal(updated.item.available, false)

    const reloaded = getMenuItems()
    assert.equal(reloaded.length, 1)
    assert.equal(
      getMenuItemsForMenu(reloaded, 'restaurant')[0].name,
      'Plant-Based Basque Cheesecake',
    )
    assert.equal(
      getMenuItemsForMenu(reloaded, 'cafe')[0].subcategoryId,
      'tarts-cheesecakes',
    )
  })

  it('toggles availability immediately and preserves existing custom records', () => {
    const customLegacyRecord = {
      id: 'custom-legacy-01',
      sku: 'CUS-001',
      name: 'House Special Seasonal Broth',
      categoryId: 'seasonal-specials',
      category: 'Seasonal Specials',
      price: 210,
      currency: 'INR',
      dietary: 'veg',
      dietaryTags: ['veg'],
      available: true,
      menuMemberships: {
        restaurant: { categoryId: 'seasonal-specials' },
      },
    }
    const regularRecord = menuItemsSeed.find((i) => i.id === 'menu-str-01')

    const mockStorage = createMockLocalStorage({
      [ORDERS_STORAGE_KEYS.MENU_ITEMS]: JSON.stringify([customLegacyRecord, regularRecord]),
      [ORDERS_STORAGE_KEYS.MENU_CATALOG_META]: JSON.stringify({ version: MENU_SCHEMA_VERSION }),
    })
    globalThis.window = { localStorage: mockStorage }

    const loaded = getMenuItems()
    const toggled = toggleMenuItemAvailability('custom-legacy-01', undefined, loaded, {
      permissionAdapter: previewAuth,
    })
    assert.equal(toggled.ok, true)
    assert.equal(toggled.item.available, false)

    const afterCreate = createMenuItem(
      {
        name: 'Tamarind Cooler',
        price: 165,
        dietary: 'vegan',
        menuMemberships: {
          cafe: { categoryId: 'drinks', subcategoryId: 'mocktails-coolers' },
        },
      },
      toggled.items,
      { permissionAdapter: previewAuth },
    )
    assert.equal(afterCreate.ok, true)

    const reloaded = getMenuItems()
    const preservedCustom = reloaded.find((i) => i.id === 'custom-legacy-01')
    assert.ok(preservedCustom)
    assert.equal(preservedCustom.categoryId, 'seasonal-specials')
    assert.equal(preservedCustom.available, false)
  })

  it('deletes shared items from both menus and preserves intentional empty catalog []', () => {
    const sharedItem = menuItemsSeed.find((i) => i.id === 'shared-drk-02')
    const mockStorage = createMockLocalStorage({
      [ORDERS_STORAGE_KEYS.MENU_ITEMS]: JSON.stringify([sharedItem]),
      [ORDERS_STORAGE_KEYS.MENU_CATALOG_META]: JSON.stringify({ version: MENU_SCHEMA_VERSION }),
    })
    globalThis.window = { localStorage: mockStorage }

    const initial = getMenuItems()
    assert.equal(isSharedMenuItem(initial[0]), true)
    assert.equal(getMenuItemsForMenu(initial, 'restaurant').length, 1)
    assert.equal(getMenuItemsForMenu(initial, 'cafe').length, 1)

    const deleted = deleteMenuItem('shared-drk-02', initial, {
      permissionAdapter: previewAuth,
    })
    assert.equal(deleted.ok, true)
    assert.deepEqual(deleted.items, [])
    assert.equal(mockStorage.getItem(ORDERS_STORAGE_KEYS.MENU_ITEMS), '[]')

    // Reloading after deleting the final item must preserve [] without re-seeding
    const reloaded = getMenuItems()
    assert.deepEqual(reloaded, [])
  })

  it('rejects invalid name, INR price, dietary metadata, prep time, and invalid taxonomy memberships', () => {
    const validBase = {
      name: 'Masala Chai',
      price: 95,
      dietary: 'veg',
      menuMemberships: {
        cafe: { categoryId: 'tea', subcategoryId: 'chai-hot-tea' },
      },
    }

    // Blank name
    assert.equal(validateMenuItemInput({ ...validBase, name: '   ' }).valid, false)

    // Invalid INR prices
    for (const badPrice of ['', '   ', -1, '-25', 'abc', '12.345', NaN, Infinity, null]) {
      assert.equal(
        validateMenuItemInput({ ...validBase, price: badPrice }).valid,
        false,
        `Expected price ${String(badPrice)} to be rejected`,
      )
    }
    assert.equal(validateMenuItemInput({ ...validBase, price: 0 }).valid, true)
    assert.equal(validateMenuItemInput({ ...validBase, price: '249.50' }).valid, true)

    // Invalid dietary / contradictory tags
    assert.equal(validateMenuItemInput({ ...validBase, dietary: 'unknown' }).valid, false)
    assert.equal(validateMenuItemInput({ ...validBase, dietary: 'keto' }).valid, false)
    assert.equal(
      validateMenuItemInput({ ...validBase, dietary: 'veg', dietaryTags: ['veg', 'vegan'] }).valid,
      false,
    )

    // Invalid prep time
    assert.equal(validateMenuItemInput({ ...validBase, prepTimeMins: -5 }).valid, false)
    assert.equal(validateMenuItemInput({ ...validBase, prepTimeMins: 'fast' }).valid, false)

    // Invalid taxonomy memberships
    assert.equal(validateMenuItemTaxonomyMemberships({}).valid, false)
    assert.equal(
      validateMenuItemTaxonomyMemberships({
        rooftop: { categoryId: 'starters', subcategoryId: 'soups' },
      }).valid,
      false,
    )
    assert.equal(
      validateMenuItemTaxonomyMemberships({
        restaurant: { categoryId: 'pizza', subcategoryId: 'veg-pizzas' },
      }).valid,
      false,
    )
    assert.equal(
      validateMenuItemTaxonomyMemberships({
        restaurant: { categoryId: 'mains', subcategoryId: '' },
      }).valid,
      false,
    )
    assert.equal(
      validateMenuItemTaxonomyMemberships({
        restaurant: { categoryId: 'mains', subcategoryId: 'soups' },
      }).valid,
      false,
    )
  })

  it('handles failed storage writes cleanly without corrupting caller catalog or storage rollback', () => {
    const initialItems = [menuItemsSeed[0], menuItemsSeed[1]]
    const initialRaw = JSON.stringify(initialItems)
    const initialMeta = JSON.stringify({ version: MENU_SCHEMA_VERSION })

    // 1. Direct write failure (QuotaExceededError)
    const writeFailStorage = createMockLocalStorage(
      {
        [ORDERS_STORAGE_KEYS.MENU_ITEMS]: initialRaw,
        [ORDERS_STORAGE_KEYS.MENU_CATALOG_META]: initialMeta,
      },
      { throwOnSet: true },
    )
    globalThis.window = { localStorage: writeFailStorage }

    const failedCreate = createMenuItem(
      {
        name: 'New Dish',
        price: 250,
        dietary: 'veg',
        menuMemberships: {
          restaurant: { categoryId: 'starters', subcategoryId: 'soups' },
        },
      },
      initialItems,
      { permissionAdapter: previewAuth },
    )
    assert.equal(failedCreate.ok, false)
    assert.equal(failedCreate.items.length, 2)
    assert.match(failedCreate.error, /QuotaExceededError/i)
    assert.equal(writeFailStorage.getItem(ORDERS_STORAGE_KEYS.MENU_ITEMS), initialRaw)

    // 2. Meta write failure triggers rollback of MENU_ITEMS
    const metaFailStorage = createMockLocalStorage(
      {
        [ORDERS_STORAGE_KEYS.MENU_ITEMS]: initialRaw,
        [ORDERS_STORAGE_KEYS.MENU_CATALOG_META]: initialMeta,
      },
      { throwOnKey: ORDERS_STORAGE_KEYS.MENU_CATALOG_META },
    )
    globalThis.window = { localStorage: metaFailStorage }

    const failedDelete = deleteMenuItem(initialItems[0].id, initialItems, {
      permissionAdapter: previewAuth,
    })
    assert.equal(failedDelete.ok, false)
    assert.equal(failedDelete.items.length, 2)
    assert.equal(metaFailStorage.getItem(ORDERS_STORAGE_KEYS.MENU_ITEMS), initialRaw)
    assert.equal(metaFailStorage.getItem(ORDERS_STORAGE_KEYS.MENU_CATALOG_META), initialMeta)
  })
})

describe('Task 007B-1: Beverage taxonomy migration, shared IDs, dietary semantics, and multi-category OR filtering', () => {
  it('migrates Restaurant water, Pepsi, Coca-Cola, and Thums Up from Accompaniments to Drinks while preserving IDs, Café membership, edits, and deletions', () => {
    const v3Persisted = [
      {
        id: 'shared-drk-01',
        sku: 'DRK-451',
        name: 'Packaged Natural Mineral Water (1 L)',
        categoryId: 'accompaniments',
        category: 'Accompaniments',
        price: 70,
        currency: 'INR',
        dietary: 'vegan',
        dietaryTags: ['vegan'],
        available: false,
        description: 'Custom chilled bottled water note.',
        menuMemberships: {
          restaurant: { categoryId: 'accompaniments', subcategoryId: 'water-aerated' },
          cafe: { categoryId: 'drinks', subcategoryId: 'water-aerated' },
        },
      },
      {
        id: 'shared-drk-02',
        sku: 'DRK-452',
        name: 'Pepsi (330 ml)',
        categoryId: 'accompaniments',
        category: 'Accompaniments',
        price: 95,
        currency: 'INR',
        dietary: 'vegan',
        dietaryTags: ['vegan'],
        available: true,
        menuMemberships: {
          restaurant: { categoryId: 'accompaniments', subcategoryId: 'water-aerated' },
          cafe: { categoryId: 'drinks', subcategoryId: 'water-aerated' },
        },
      },
      {
        id: 'shared-drk-03',
        sku: 'DRK-453',
        name: 'Coca-Cola (330 ml)',
        categoryId: 'accompaniments',
        category: 'Accompaniments',
        price: 90,
        currency: 'INR',
        dietary: 'vegan',
        dietaryTags: ['vegan'],
        available: true,
        menuMemberships: {
          restaurant: { categoryId: 'accompaniments', subcategoryId: 'water-aerated' },
          cafe: { categoryId: 'drinks', subcategoryId: 'water-aerated' },
        },
      },
      {
        id: 'shared-drk-04',
        sku: 'DRK-454',
        name: 'Thums Up (330 ml)',
        categoryId: 'accompaniments',
        category: 'Accompaniments',
        price: 90,
        currency: 'INR',
        dietary: 'vegan',
        dietaryTags: ['vegan'],
        available: false,
        menuMemberships: {
          restaurant: { categoryId: 'accompaniments', subcategoryId: 'water-aerated' },
          cafe: { categoryId: 'drinks', subcategoryId: 'water-aerated' },
        },
      },
      {
        id: 'rest-des-05',
        sku: 'DES-607',
        name: 'Kesar Pista Matka Kulfi',
        categoryId: 'desserts',
        category: 'Desserts',
        price: 215,
        currency: 'INR',
        dietary: 'veg',
        dietaryTags: ['veg'],
        available: true,
        menuMemberships: {
          restaurant: { categoryId: 'desserts', subcategoryId: 'indian-sweets' },
        },
      },
      // Note: rest-des-06 and all other v3 items intentionally deleted
    ]

    const mockStorage = createMockLocalStorage({
      [ORDERS_STORAGE_KEYS.MENU_ITEMS]: JSON.stringify(v3Persisted),
      [ORDERS_STORAGE_KEYS.MENU_CATALOG_META]: JSON.stringify({ version: 3 }),
    })
    globalThis.window = { localStorage: mockStorage }

    const migrated = getMenuItems()
    assert.equal(migrated.length, 5)
    assert.equal(migrated.find((i) => i.id === 'rest-des-06'), undefined)

    for (const [id, expectedPrice, expectedAvailable] of [
      ['shared-drk-01', 70, false],
      ['shared-drk-02', 95, true],
      ['shared-drk-03', 90, true],
      ['shared-drk-04', 90, false],
    ]) {
      const item = migrated.find((entry) => entry.id === id)
      assert.ok(item, `Missing migrated item ${id}`)
      assert.equal(item.price, expectedPrice)
      assert.equal(item.available, expectedAvailable)
      assert.equal(item.categoryId, 'drinks')
      assert.equal(item.category, 'Drinks')
      assert.deepEqual(item.menuMemberships.restaurant, {
        categoryId: 'drinks',
        subcategoryId: 'water-aerated',
      })
      assert.deepEqual(item.menuMemberships.cafe, {
        categoryId: 'drinks',
        subcategoryId: 'water-aerated',
      })
    }

    const water = migrated.find((entry) => entry.id === 'shared-drk-01')
    assert.equal(water.description, 'Custom chilled bottled water note.')

    const meta = JSON.parse(mockStorage.getItem(ORDERS_STORAGE_KEYS.MENU_CATALOG_META))
    assert.equal(meta.version, MENU_SCHEMA_VERSION)

    // Missing meta with unmigrated v3 water/aerated records also migrates safely without resurrecting deleted v3 items
    const missingMetaStorage = createMockLocalStorage({
      [ORDERS_STORAGE_KEYS.MENU_ITEMS]: JSON.stringify(v3Persisted),
    })
    globalThis.window = { localStorage: missingMetaStorage }
    const migratedNoMeta = getMenuItems()
    assert.equal(migratedNoMeta.length, 5)
    assert.equal(
      migratedNoMeta.find((i) => i.id === 'shared-drk-02')?.menuMemberships.restaurant.categoryId,
      'drinks',
    )
    assert.equal(migratedNoMeta.find((i) => i.id === 'rest-des-06'), undefined)
  })

  it('keeps common beverages and shared products accessible from both menus with single central IDs and no duplication', () => {
    const commonBeverageIds = [
      'shared-drk-01',
      'shared-drk-02',
      'shared-drk-03',
      'shared-drk-04',
      'shared-drk-05',
      'menu-bev-02',
    ]

    const restItems = getMenuItemsForMenu(menuItemsSeed, 'restaurant')
    const cafeItems = getMenuItemsForMenu(menuItemsSeed, 'cafe')

    for (const id of commonBeverageIds) {
      const seedMatches = menuItemsSeed.filter((i) => i.id === id)
      assert.equal(seedMatches.length, 1, `Expected single central record for ${id}`)
      assert.equal(isSharedMenuItem(seedMatches[0]), true)

      const restMatches = restItems.filter((i) => i.id === id)
      const cafeMatches = cafeItems.filter((i) => i.id === id)
      assert.equal(restMatches.length, 1, `Expected 1 Restaurant projection for ${id}`)
      assert.equal(cafeMatches.length, 1, `Expected 1 Café projection for ${id}`)
      assert.equal(restMatches[0].categoryId, 'drinks')
      assert.equal(cafeMatches[0].categoryId, 'drinks')
    }

    // No duplicate dish names across Restaurant/Café projections that aren't backed by the same single ID
    const allIds = new Set(menuItemsSeed.map((i) => i.id))
    assert.equal(allIds.size, menuItemsSeed.length)
  })

  it('clarifies dietary semantics: Vegetarian includes Vegan, Vegan is exclusively vegan, Non-Vegetarian is exclusively non-veg', () => {
    const restItems = getMenuItemsForMenu(menuItemsSeed, 'restaurant')
    const vegFiltered = filterMenuItems(menuItemsSeed, {
      menuId: 'restaurant',
      dietary: 'veg',
    })
    const veganFiltered = filterMenuItems(menuItemsSeed, {
      menuId: 'restaurant',
      dietary: 'vegan',
    })
    const nonVegFiltered = filterMenuItems(menuItemsSeed, {
      menuId: 'restaurant',
      dietary: 'non-veg',
    })

    const expectedVegCount = restItems.filter(
      (i) => i.dietary === 'veg' || i.dietary === 'vegan',
    ).length
    const expectedVeganCount = restItems.filter((i) => i.dietary === 'vegan').length
    const expectedNonVegCount = restItems.filter((i) => i.dietary === 'non-veg').length

    assert.equal(vegFiltered.length, expectedVegCount)
    assert.ok(vegFiltered.some((i) => i.dietary === 'vegan'))
    assert.ok(vegFiltered.some((i) => i.dietary === 'veg'))
    assert.ok(!vegFiltered.some((i) => i.dietary === 'non-veg'))

    assert.equal(veganFiltered.length, expectedVeganCount)
    assert.ok(veganFiltered.every((i) => i.dietary === 'vegan'))

    assert.equal(nonVegFiltered.length, expectedNonVegCount)
    assert.ok(nonVegFiltered.every((i) => i.dietary === 'non-veg'))

    const dietaryOptions = extractMenuDietaryOptions(menuItemsSeed, { menuId: 'restaurant' })
    const vegOpt = dietaryOptions.find((o) => o.id === 'veg')
    const veganOpt = dietaryOptions.find((o) => o.id === 'vegan')
    const nonVegOpt = dietaryOptions.find((o) => o.id === 'non-veg')

    assert.equal(vegOpt.label, 'Vegetarian')
    assert.equal(vegOpt.count, expectedVegCount)
    assert.equal(veganOpt.label, 'Vegan')
    assert.equal(veganOpt.count, expectedVeganCount)
    assert.equal(nonVegOpt.label, 'Non-Vegetarian')
    assert.equal(nonVegOpt.count, expectedNonVegCount)
  })

  it('supports multi-select OR category filtering, multi-subcategory filtering, and contextual scopes', () => {
    const startersOnly = filterMenuItems(menuItemsSeed, {
      menuId: 'restaurant',
      categoryIds: ['starters'],
    })
    const drinksOnly = filterMenuItems(menuItemsSeed, {
      menuId: 'restaurant',
      categoryIds: ['drinks'],
    })
    const startersOrDrinks = filterMenuItems(menuItemsSeed, {
      menuId: 'restaurant',
      categoryIds: ['starters', 'drinks'],
    })

    assert.equal(startersOrDrinks.length, startersOnly.length + drinksOnly.length)
    assert.ok(
      startersOrDrinks.every(
        (item) => item.categoryId === 'starters' || item.categoryId === 'drinks',
      ),
    )

    // Empty categoryIds array means All Categories
    const allViaEmptyArray = filterMenuItems(menuItemsSeed, {
      menuId: 'restaurant',
      categoryIds: [],
    })
    assert.equal(allViaEmptyArray.length, getMenuItemsForMenu(menuItemsSeed, 'restaurant').length)

    // Relevant subcategories across multiple selected categories follow menu taxonomy order
    const multiSubs = extractMenuSubcategories(menuItemsSeed, 'restaurant', [
      'drinks',
      'starters',
    ])
    assert.deepEqual(
      multiSubs.map((s) => `${s.categoryId}:${s.id}`),
      [
        'starters:soups',
        'starters:salads',
        'starters:tandoor-small-plates',
        'drinks:mocktails',
        'drinks:coolers',
        'drinks:water-aerated',
      ],
    )

    // Multi-subcategory OR filtering within multi-category selection
    const soupsOrWater = filterMenuItems(menuItemsSeed, {
      menuId: 'restaurant',
      categoryIds: ['starters', 'drinks'],
      subcategoryIds: ['soups', 'water-aerated'],
    })
    assert.ok(soupsOrWater.some((i) => i.subcategoryId === 'soups'))
    assert.ok(soupsOrWater.some((i) => i.id === 'shared-drk-01'))
    assert.ok(
      soupsOrWater.every(
        (i) => i.subcategoryId === 'soups' || i.subcategoryId === 'water-aerated',
      ),
    )

    // Contextual dietary options update cleanly for multi-category selection
    const multiDietary = extractMenuDietaryOptions(menuItemsSeed, {
      menuId: 'restaurant',
      categoryIds: ['breads', 'drinks'],
    })
    assert.deepEqual(
      multiDietary.map((d) => d.id),
      ['all', 'veg', 'vegan'],
    )
  })
})

describe('Task 007B-2: Manage Menu central catalog filters, deduplication, and migration edge cases', () => {
  it('computes central catalog stats deduplicated by ID and retains underlying sort/price service compatibility', () => {
    const stats = getCatalogStats(menuItemsSeed)
    assert.equal(stats.totalCount, menuItemsSeed.length)
    assert.equal(stats.availableCount + stats.unavailableCount, stats.totalCount)

    const dupStats = getCatalogStats([menuItemsSeed[0], menuItemsSeed[0], menuItemsSeed[1]])
    assert.equal(dupStats.totalCount, 2)

    assert.equal(MENU_SORT_OPTIONS.length >= 1, true)
    assert.equal(MENU_SORT_OPTIONS[0].id, 'default')
  })

  it('uses per-menu memberships in central catalog filters, deduplicates shared IDs, and provides contextual options across All/Restaurant/Café/Shared scopes', () => {
    // 1. In "all" scope, filtering by Café-only category "snacks-fries" matches shared items
    // whose primary item.categoryId is "starters" (menu-str-04) or "breads" (shared-brd-01)
    const snacksAll = filterCatalogItems(menuItemsSeed, {
      scope: 'all',
      categoryIds: ['snacks-fries'],
    })
    assert.ok(snacksAll.some((i) => i.id === 'menu-str-04'))
    assert.ok(snacksAll.some((i) => i.id === 'shared-brd-01'))

    // 2. Selecting both Restaurant ("starters") and Café ("snacks-fries") categories in "all" scope
    // deduplicates shared item menu-str-04 and preserves default catalog order
    const startersOrSnacks = filterCatalogItems(menuItemsSeed, {
      scope: 'all',
      categoryIds: ['starters', 'snacks-fries'],
    })
    const aranciniMatches = startersOrSnacks.filter((i) => i.id === 'menu-str-04')
    assert.equal(aranciniMatches.length, 1)

    const expectedIndices = startersOrSnacks.map((item) =>
      menuItemsSeed.findIndex((seed) => seed.id === item.id),
    )
    for (let i = 1; i < expectedIndices.length; i += 1) {
      assert.ok(expectedIndices[i - 1] < expectedIndices[i])
    }

    // 3. Shared scope includes only multi-menu items and deduplicates shared categories/subcategories
    const sharedCategories = extractCatalogCategories(menuItemsSeed, 'shared')
    const drinksCategory = sharedCategories.find((c) => c.id === 'drinks')
    const sharedDrinkItems = menuItemsSeed.filter(
      (i) =>
        getSharedMenuIds(i).length > 1 &&
        (i.menuMemberships.restaurant?.categoryId === 'drinks' ||
          i.menuMemberships.cafe?.categoryId === 'drinks'),
    )
    assert.equal(drinksCategory?.totalCount, sharedDrinkItems.length)

    // Contextual subcategory "water-aerated" under Drinks is deduplicated across Restaurant & Café
    const sharedDrinkSubs = extractCatalogSubcategories(menuItemsSeed, 'shared', ['drinks'])
    const waterAeratedSubs = sharedDrinkSubs.filter((s) => s.id === 'water-aerated')
    assert.equal(waterAeratedSubs.length, 1)
    assert.equal(waterAeratedSubs[0].totalCount, 4)

    // Desserts subcategory labels colliding across menus are disambiguated in combined scopes
    const allDessertSubs = extractCatalogSubcategories(menuItemsSeed, 'all', ['desserts'])
    const names = allDessertSubs.map((s) => s.name)
    assert.equal(new Set(names).size, names.length)

    // 4. Restaurant/Café scopes use only that menu's placements
    const cafeStarters = filterCatalogItems(menuItemsSeed, {
      scope: 'cafe',
      categoryIds: ['starters'],
    })
    assert.equal(cafeStarters.length, 0)

    const cafeSnacks = filterCatalogItems(menuItemsSeed, {
      scope: 'cafe',
      categoryIds: ['snacks-fries'],
      subcategoryIds: ['small-bites'],
    })
    assert.ok(cafeSnacks.some((i) => i.id === 'menu-str-04'))
    assert.ok(cafeSnacks.some((i) => i.id === 'shared-brd-01'))

    // 5. Dietary semantics in central catalog: Vegetarian includes Vegan; Vegan is exclusively vegan
    const sharedDietaryOptions = extractCatalogDietaryOptions(menuItemsSeed, {
      scope: 'shared',
    })
    const vegOpt = sharedDietaryOptions.find((o) => o.id === 'veg')
    const veganOpt = sharedDietaryOptions.find((o) => o.id === 'vegan')
    const sharedItems = menuItemsSeed.filter((i) => getSharedMenuIds(i).length > 1)
    assert.equal(
      vegOpt.count,
      sharedItems.filter((i) => i.dietary === 'veg' || i.dietary === 'vegan').length,
    )
    assert.equal(
      veganOpt.count,
      sharedItems.filter((i) => i.dietary === 'vegan').length,
    )

    const sharedVegFiltered = filterCatalogItems(menuItemsSeed, {
      scope: 'shared',
      dietary: 'veg',
    })
    assert.equal(sharedVegFiltered.length, vegOpt.count)
    assert.ok(sharedVegFiltered.some((i) => i.dietary === 'vegan'))
  })

  it('migrates custom records with explicit old restaurant accompaniments/water-aerated membership while preserving all other fields', () => {
    const customWaterRecord = {
      id: 'custom-shared-sparkling-1',
      sku: 'CUS-499',
      name: 'Himalayan Sparkling Water (750 ml)',
      categoryId: 'accompaniments',
      category: 'Accompaniments',
      price: 145,
      currency: 'INR',
      dietary: 'vegan',
      dietaryTags: ['vegan'],
      available: false,
      prepTimeMins: 2,
      portion: '750 ml',
      kitchenStation: 'Bar',
      spiceLevel: '',
      description: 'Glass bottle chilled sparkling mineral water.',
      image: '/custom/sparkling.jpg',
      imageAlt: 'Sparkling mineral water',
      customNote: 'VIP table preference',
      menuMemberships: {
        restaurant: { categoryId: 'accompaniments', subcategoryId: 'water-aerated' },
        cafe: { categoryId: 'drinks', subcategoryId: 'water-aerated' },
      },
    }
    const customPapadRecord = {
      id: 'custom-rest-papad-1',
      sku: 'CUS-500',
      name: 'Roasted Masala Papad',
      categoryId: 'accompaniments',
      category: 'Accompaniments',
      price: 75,
      currency: 'INR',
      dietary: 'vegan',
      dietaryTags: ['vegan'],
      available: true,
      menuMemberships: {
        restaurant: { categoryId: 'accompaniments', subcategoryId: 'papad-curd-raita' },
      },
    }

    // Missing meta + all v3 seed IDs absent: still migrates custom water-aerated safely without resurrecting deleted v3 items
    const mockStorage = createMockLocalStorage({
      [ORDERS_STORAGE_KEYS.MENU_ITEMS]: JSON.stringify([customWaterRecord, customPapadRecord]),
    })
    globalThis.window = { localStorage: mockStorage }

    const migrated = getMenuItems()
    assert.equal(migrated.length, 2)

    const migratedWater = migrated.find((i) => i.id === 'custom-shared-sparkling-1')
    assert.ok(migratedWater)
    assert.deepEqual(migratedWater.menuMemberships.restaurant, {
      categoryId: 'drinks',
      subcategoryId: 'water-aerated',
    })
    assert.deepEqual(migratedWater.menuMemberships.cafe, {
      categoryId: 'drinks',
      subcategoryId: 'water-aerated',
    })
    assert.equal(migratedWater.categoryId, 'drinks')
    assert.equal(migratedWater.category, 'Drinks')
    assert.equal(migratedWater.sku, 'CUS-499')
    assert.equal(migratedWater.name, 'Himalayan Sparkling Water (750 ml)')
    assert.equal(migratedWater.price, 145)
    assert.equal(migratedWater.available, false)
    assert.equal(migratedWater.prepTimeMins, 2)
    assert.equal(migratedWater.portion, '750 ml')
    assert.equal(migratedWater.kitchenStation, 'Bar')
    assert.equal(migratedWater.description, 'Glass bottle chilled sparkling mineral water.')
    assert.equal(migratedWater.image, '/custom/sparkling.jpg')
    assert.equal(migratedWater.imageAlt, 'Sparkling mineral water')
    assert.equal(migratedWater.customNote, 'VIP table preference')

    // Non-water accompaniments custom record stays in Accompaniments
    const migratedPapad = migrated.find((i) => i.id === 'custom-rest-papad-1')
    assert.deepEqual(migratedPapad.menuMemberships.restaurant, {
      categoryId: 'accompaniments',
      subcategoryId: 'papad-curd-raita',
    })
  })

  it('uses conservative non-destructive fallback when catalog metadata is missing and all v3-introduced IDs were deleted', () => {
    // Store has menuMemberships (v2+ shape), metadata is missing, and all 6 v3-introduced IDs
    // (rest-des-05, rest-des-06, shared-des-01, shared-des-02, cafe-des-03, cafe-des-04) are absent.
    const catalogWithAllV3Deleted = [
      menuItemsSeed.find((i) => i.id === 'menu-str-01'),
      {
        id: 'custom-rest-special-1',
        name: 'House Special Curry',
        price: 340,
        dietary: 'veg',
        dietaryTags: ['veg'],
        available: true,
        menuMemberships: {
          restaurant: { categoryId: 'mains', subcategoryId: 'indian-curries' },
        },
      },
    ]

    const missingMetaStorage = createMockLocalStorage({
      [ORDERS_STORAGE_KEYS.MENU_ITEMS]: JSON.stringify(catalogWithAllV3Deleted),
    })
    globalThis.window = { localStorage: missingMetaStorage }

    const loaded = getMenuItems()
    assert.equal(loaded.length, 2)
    for (const deletedV3Id of [
      'rest-des-05',
      'rest-des-06',
      'shared-des-01',
      'shared-des-02',
      'cafe-des-03',
      'cafe-des-04',
    ]) {
      assert.equal(
        loaded.find((i) => i.id === deletedV3Id),
        undefined,
        `Deleted v3 item ${deletedV3Id} must not be resurrected when meta is missing`,
      )
    }

    const meta = JSON.parse(missingMetaStorage.getItem(ORDERS_STORAGE_KEYS.MENU_CATALOG_META))
    assert.equal(meta.version, MENU_SCHEMA_VERSION)
  })
})

describe('Task 007B-3: Nested subcategory membership filtering, row packing, and Manage default scope', () => {
  it('filters per-parent-category subcategories without hiding co-selected parent categories', () => {
    const subcategories = extractMenuSubcategories(menuItemsSeed, 'restaurant', [
      'starters',
      'drinks',
    ])
    const selectedKeys = [makeSubcategorySelectionKey('starters', 'soups')]
    const subcategoryIdsByCategory = buildSubcategoryIdsByCategory(
      selectedKeys,
      subcategories,
    )

    assert.deepEqual(subcategoryIdsByCategory, { starters: ['soups'] })

    // Starters is narrowed to Soups, while co-selected Drinks (no sub checked) keeps all Drinks
    const filtered = filterMenuItems(menuItemsSeed, {
      menuId: 'restaurant',
      categoryIds: ['starters', 'drinks'],
      subcategoryIdsByCategory,
    })

    const starterItems = filtered.filter((i) => i.categoryId === 'starters')
    const drinkItems = filtered.filter((i) => i.categoryId === 'drinks')
    const allRestaurantDrinks = getMenuItemsForMenu(menuItemsSeed, 'restaurant').filter(
      (i) => i.categoryId === 'drinks',
    )

    assert.ok(starterItems.length > 0)
    assert.ok(starterItems.every((i) => i.subcategoryId === 'soups'))
    assert.equal(drinkItems.length, allRestaurantDrinks.length)

    // Contextual dietary options respect subcategoryIdsByCategory
    const dietaryOpts = extractMenuDietaryOptions(menuItemsSeed, {
      menuId: 'restaurant',
      categoryIds: ['starters', 'drinks'],
      subcategoryIdsByCategory,
    })
    assert.equal(
      dietaryOpts.find((o) => o.id === 'all')?.count,
      filtered.length,
    )
  })

  it('applies per-parent subcategory membership accurately across central catalog scopes', () => {
    const allSubs = extractCatalogSubcategories(menuItemsSeed, 'all', [
      'breads',
      'snacks-fries',
    ])
    // Narrow Breads to chapati-tandoori (excludes shared-brd-01 in Breads),
    // while keeping Snacks & Fries open (includes shared-brd-01 via Café placement)
    const subsByCat = buildSubcategoryIdsByCategory(
      [makeSubcategorySelectionKey('breads', 'chapati-tandoori')],
      allSubs,
    )

    const matched = filterCatalogItems(menuItemsSeed, {
      scope: 'all',
      categoryIds: ['breads', 'snacks-fries'],
      subcategoryIdsByCategory: subsByCat,
    })
    assert.ok(matched.some((i) => i.id === 'shared-brd-01'))
    assert.ok(
      !matched.some(
        (i) =>
          i.menuMemberships.restaurant?.categoryId === 'breads' &&
          i.menuMemberships.restaurant?.subcategoryId === 'garlic-breads' &&
          !i.menuMemberships.cafe,
      ),
    )

    // Narrowing Breads alone to chapati-tandoori excludes shared-brd-01
    const breadsChapatiOnly = filterCatalogItems(menuItemsSeed, {
      scope: 'all',
      categoryIds: ['breads'],
      subcategoryIdsByCategory: subsByCat,
    })
    assert.equal(
      breadsChapatiOnly.some((i) => i.id === 'shared-brd-01'),
      false,
    )

    const catalogDietary = extractCatalogDietaryOptions(menuItemsSeed, {
      scope: 'all',
      categoryIds: ['breads', 'snacks-fries'],
      subcategoryIdsByCategory: subsByCat,
    })
    assert.equal(catalogDietary.find((o) => o.id === 'all')?.count, matched.length)
  })

  it('packs subcategory rows in taxonomy order with uniform standard column width and no horizontal spanning', () => {
    const pizzaSubs = [
      { id: 'veg-pizzas', name: 'Vegetarian Pizzas', items: [{ id: '1' }, { id: '2' }, { id: '3' }] },
      { id: 'non-veg-pizzas', name: 'Signature Non-Veg Pizzas', items: [{ id: '4' }] },
    ]
    const packedPizza = packSubcategoryRows(pizzaSubs, 4)
    assert.deepEqual(
      packedPizza.map((p) => ({
        id: p.sub.id,
        span: p.desktopSpan,
        cols: p.colCount,
        layout: p.cardLayout,
      })),
      [
        { id: 'veg-pizzas', span: 3, cols: 3, layout: 'vertical' },
        { id: 'non-veg-pizzas', span: 1, cols: 1, layout: 'vertical' },
      ],
    )

    // Single-item sole subcategory retains standard 1-column card width with 3 unused empty slots
    const packedSingle = packSubcategoryRows([pizzaSubs[1]], 4)
    assert.deepEqual(
      packedSingle.map((p) => ({
        id: p.sub.id,
        span: p.desktopSpan,
        cols: p.colCount,
        layout: p.cardLayout,
      })),
      [{ id: 'non-veg-pizzas', span: 4, cols: 4, layout: 'vertical' }],
    )

    // 2 + 4 + 2 keeps every card at standard 4-column width without stretching into horizontal pairs
    const riceDalSubs = [
      { id: 'dal-dishes', name: 'Dal Dishes', items: [{ id: 'a' }, { id: 'b' }] },
      { id: 'rice-biryani', name: 'Rice & Biryani', items: [{ id: 'c' }, { id: 'd' }, { id: 'e' }, { id: 'f' }] },
      { id: 'rice-dal-combos', name: 'Rice & Dal Combos', items: [{ id: 'g' }, { id: 'h' }] },
    ]
    const packedRiceDal = packSubcategoryRows(riceDalSubs, 4)
    assert.deepEqual(
      packedRiceDal.map((p) => ({
        id: p.sub.id,
        span: p.desktopSpan,
        cols: p.colCount,
        layout: p.cardLayout,
      })),
      [
        { id: 'dal-dishes', span: 4, cols: 4, layout: 'vertical' },
        { id: 'rice-biryani', span: 4, cols: 4, layout: 'vertical' },
        { id: 'rice-dal-combos', span: 4, cols: 4, layout: 'vertical' },
      ],
    )

    // Restaurant Drinks (mocktails: 3, coolers: 2, water-aerated: 4) keeps every card at standard width
    const restaurantDrinks = groupMenuItemsByCategory(
      getMenuItemsForMenu(menuItemsSeed, 'restaurant').filter((i) => i.categoryId === 'drinks'),
      'restaurant',
    )[0].subcategories
    const packedDrinks = packSubcategoryRows(restaurantDrinks, 4)
    assert.deepEqual(
      packedDrinks.map((p) => ({
        id: p.sub.id,
        span: p.desktopSpan,
        cols: p.colCount,
        layout: p.cardLayout,
      })),
      [
        { id: 'mocktails', span: 4, cols: 4, layout: 'vertical' },
        { id: 'coolers', span: 4, cols: 4, layout: 'vertical' },
        { id: 'water-aerated', span: 4, cols: 4, layout: 'vertical' },
      ],
    )

    // 1 + 1 + 1 and 1 + 1 and 2 + 1 retain standard 1-column card widths and leave unused slots empty
    const threeSingles = [
      { id: 'soups', name: 'Soups', items: [{ id: 's1' }] },
      { id: 'salads', name: 'Salads', items: [{ id: 's2' }] },
      { id: 'tandoor-small-plates', name: 'Tandoor & Small Plates', items: [{ id: 's3' }] },
    ]
    const packedThreeSingles = packSubcategoryRows(threeSingles, 4)
    assert.deepEqual(
      packedThreeSingles.map((p) => ({
        id: p.sub.id,
        span: p.desktopSpan,
        cols: p.colCount,
        layout: p.cardLayout,
      })),
      [
        { id: 'soups', span: 1, cols: 1, layout: 'vertical' },
        { id: 'salads', span: 1, cols: 1, layout: 'vertical' },
        { id: 'tandoor-small-plates', span: 1, cols: 1, layout: 'vertical' },
      ],
    )

    const twoSingles = threeSingles.slice(0, 2)
    assert.deepEqual(
      packSubcategoryRows(twoSingles, 4).map((p) => ({
        id: p.sub.id,
        span: p.desktopSpan,
        cols: p.colCount,
        layout: p.cardLayout,
      })),
      [
        { id: 'soups', span: 1, cols: 1, layout: 'vertical' },
        { id: 'salads', span: 1, cols: 1, layout: 'vertical' },
      ],
    )

    const twoAndOne = [
      { id: 'soups', name: 'Soups', items: [{ id: 's1' }, { id: 's2' }] },
      { id: 'salads', name: 'Salads', items: [{ id: 's3' }] },
    ]
    assert.deepEqual(
      packSubcategoryRows(twoAndOne, 4).map((p) => ({
        id: p.sub.id,
        span: p.desktopSpan,
        cols: p.colCount,
        layout: p.cardLayout,
      })),
      [
        { id: 'soups', span: 2, cols: 2, layout: 'vertical' },
        { id: 'salads', span: 1, cols: 1, layout: 'vertical' },
      ],
    )
  })

  it('resolves Manage default scope to active browse menu rather than combined catalog', () => {
    const defs = getMenuDefinitions()
    assert.equal(resolveManageDefaultScope('restaurant', defs), 'restaurant')
    assert.equal(resolveManageDefaultScope('cafe', defs), 'cafe')
    assert.equal(resolveManageDefaultScope('all', defs), 'restaurant')
    assert.equal(resolveManageDefaultScope(undefined, defs), 'restaurant')
  })

  it('applies combined dietary, availability, and search filters across Browse and Manage scopes and returns per-field CRUD errors', () => {
    // 1. Combined dietary ('veg' includes vegan) + availability + search in Browse
    const browseVegAvailable = filterMenuItems(menuItemsSeed, {
      menuId: 'restaurant',
      dietary: 'veg',
      availability: 'available',
      query: 'water',
    })
    assert.ok(browseVegAvailable.some((i) => i.id === 'shared-drk-01' && i.dietary === 'vegan'))
    assert.ok(browseVegAvailable.every((i) => i.available === true && (i.dietary === 'veg' || i.dietary === 'vegan')))

    // Vegan subset excludes non-vegan veg items when combined with availability + search
    const browseVeganUnavailable = filterMenuItems(menuItemsSeed, {
      menuId: 'restaurant',
      dietary: 'vegan',
      availability: 'unavailable',
      query: 'jamun',
    })
    assert.deepEqual(
      browseVeganUnavailable.map((i) => i.id),
      ['rest-drk-02'],
    )
    assert.deepEqual(
      filterMenuItems(menuItemsSeed, {
        menuId: 'restaurant',
        dietary: 'vegan',
        availability: 'unavailable',
        query: 'arancini',
      }),
      [],
    )

    // 2. Combined dietary + availability + search in Manage central catalog ('shared' scope)
    const manageShared = filterCatalogItems(menuItemsSeed, {
      scope: 'shared',
      dietary: 'veg',
      availability: 'unavailable',
      query: 'arancini',
    })
    assert.deepEqual(
      manageShared.map((i) => i.id),
      ['menu-str-04'],
    )

    // 3. Combined invalid name, invalid price formats, and taxonomy errors return exact field keys
    for (const badPrice of ['', '   ', '-10', '12.345', '1e5', 'abc']) {
      const res = validateMenuItemInput({
        name: '   ',
        price: badPrice,
        dietary: 'veg',
        prepTimeMins: 'fast',
        menuMemberships: {
          restaurant: { categoryId: 'mains', subcategoryId: '' },
        },
      })
      assert.equal(res.valid, false)
      assert.ok(res.errors.name)
      assert.ok(res.errors.price)
      assert.ok(res.errors.prepTimeMins)
      assert.ok(res.errors.restaurantSubcategory)
    }
  })

  it('formats whole INR without decimals and fractional INR with exactly two decimals while preserving arithmetic', () => {
    assert.equal(formatINR(0), '₹0')
    assert.equal(formatINR(-0), '₹0')
    assert.equal(formatINR(85), '₹85')
    assert.equal(formatINR(85.0), '₹85')
    assert.equal(formatINR(1250), '₹1,250')
    assert.equal(formatINR(99.5), '₹99.50')
    assert.equal(formatINR(99.50), '₹99.50')
    assert.equal(formatINR(99.05), '₹99.05')
    assert.equal(formatINR(1250.5), '₹1,250.50')
    assert.equal(formatINR(0.1 + 0.2), '₹0.30')
    assert.equal(formatINR(99.999), '₹100')
    assert.equal(formatINR(Number.NaN), '₹0')
  })
})
