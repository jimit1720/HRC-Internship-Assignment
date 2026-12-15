import menuItemsSeed from '../data/menuItems.seed.json' with { type: 'json' }
import menuTaxonomy from '../data/menuTaxonomy.json' with { type: 'json' }
import {
  guardOrderPermission,
  ORDERS_PERMISSIONS,
} from './ordersPermissionAdapter.js'

/**
 * Order-module LocalStorage keys.
 * NOTE: `hrc_menu_items` retains its array format for backward compatibility,
 * while `hrc_menu_catalog_meta` tracks schema version for safe migrations.
 */
export const ORDERS_STORAGE_KEYS = Object.freeze({
  MENU_ITEMS: 'hrc_menu_items',
  MENU_CATALOG_META: 'hrc_menu_catalog_meta',
})

export const MENU_SCHEMA_VERSION = menuTaxonomy.schemaVersion || 4
export const DEFAULT_MENU_ID = menuTaxonomy.defaultMenuId || 'restaurant'

/**
 * Water & aerated beverage IDs moved in Restaurant from Accompaniments -> Drinks (v4).
 */
const MOVED_RESTAURANT_WATER_AERATED_IDS = new Set([
  'shared-drk-01',
  'shared-drk-02',
  'shared-drk-03',
  'shared-drk-04',
])

/**
 * Stable Task004 seed IDs so v1 -> v3 migration can distinguish between
 * items intentionally deleted by staff in v1 vs newly introduced v2/v3 dishes.
 */
const LEGACY_V1_SEED_ORIGINAL_CATEGORIES = Object.freeze({
  'menu-str-01': 'starters',
  'menu-str-02': 'starters',
  'menu-str-03': 'starters',
  'menu-str-04': 'starters',
  'menu-main-01': 'mains',
  'menu-main-02': 'mains',
  'menu-main-03': 'mains',
  'menu-main-04': 'mains',
  'menu-brd-01': 'breads-rice',
  'menu-brd-02': 'breads-rice',
  'menu-brd-03': 'breads-rice',
  'menu-bev-01': 'beverages',
  'menu-bev-02': 'beverages',
  'menu-bev-03': 'beverages',
  'menu-caf-01': 'cafe-bakery',
  'menu-caf-02': 'cafe-bakery',
  'menu-caf-03': 'cafe-bakery',
  'menu-des-01': 'desserts',
  'menu-des-02': 'desserts',
  'menu-des-03': 'desserts',
})

const LEGACY_V1_SEED_IDS = new Set(Object.keys(LEGACY_V1_SEED_ORIGINAL_CATEGORIES))

/**
 * Newly introduced Task005B (v3) dessert seed IDs.
 * When migrating from v2 -> v3, only v3-new items are merged so any
 * v1 or v2 items intentionally deleted by staff stay deleted.
 */
const V3_INTRODUCED_SEED_IDS = new Set([
  'rest-des-05',
  'rest-des-06',
  'shared-des-01',
  'shared-des-02',
  'cafe-des-03',
  'cafe-des-04',
])

export const MENU_SORT_OPTIONS = Object.freeze([
  { id: 'default', label: 'Default (Catalog Order)' },
  { id: 'name-asc', label: 'Name (A–Z)' },
  { id: 'name-desc', label: 'Name (Z–A)' },
  { id: 'price-asc', label: 'Price (Low to High)' },
  { id: 'price-desc', label: 'Price (High to Low)' },
])

export const DIETARY_OPTIONS = Object.freeze([
  { id: 'veg', label: 'Veg' },
  { id: 'vegan', label: 'Vegan' },
  { id: 'non-veg', label: 'Non-Veg' },
])

export const SPICE_LEVEL_OPTIONS = Object.freeze(['', 'Mild', 'Medium', 'Hot'])

const VALID_DIETARY_SET = new Set(['veg', 'vegan', 'non-veg'])
const DIETARY_CLASSIFICATION_TAGS = new Set(['veg', 'vegan', 'non-veg'])

const inrWholeFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
})

const inrFractionalFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

const MENU_DEFINITIONS = Array.isArray(menuTaxonomy.menus) ? menuTaxonomy.menus : []
const MENU_MAP = new Map()
const CATEGORY_LOOKUP = new Map()

MENU_DEFINITIONS.forEach((menu, menuIndex) => {
  const categories = Array.isArray(menu.categories) ? menu.categories : []
  const categoryMap = new Map()

  const normalizedCategories = categories.map((cat, catIndex) => {
    const subcategories = Array.isArray(cat.subcategories) ? cat.subcategories : []
    const subcategoryMap = new Map()

    const normalizedSubcategories = subcategories.map((sub, subIndex) => {
      const subEntry = {
        id: sub.id,
        name: sub.name,
        order: subIndex,
      }
      subcategoryMap.set(sub.id, subEntry)
      return subEntry
    })

    const catEntry = {
      id: cat.id,
      name: cat.name,
      order: catIndex,
      subcategories: normalizedSubcategories,
      subcategoryMap,
    }
    categoryMap.set(cat.id, catEntry)
    return catEntry
  })

  MENU_MAP.set(menu.id, {
    id: menu.id,
    name: menu.name,
    label: menu.label || menu.name,
    tagline: menu.tagline || '',
    order: menuIndex,
    categories: normalizedCategories,
  })
  CATEGORY_LOOKUP.set(menu.id, categoryMap)
})

const SEED_BY_ID = new Map(
  menuItemsSeed.map((item) => [item.id, item]),
)

function cloneMemberships(memberships) {
  if (!memberships || typeof memberships !== 'object' || Array.isArray(memberships)) {
    return {}
  }
  const cloned = {}
  for (const [menuId, placement] of Object.entries(memberships)) {
    if (!placement || typeof placement !== 'object' || Array.isArray(placement)) {
      continue
    }
    const cleanMenuId = menuId.trim()
    const cleanCatId = typeof placement.categoryId === 'string' ? placement.categoryId.trim() : ''
    if (!cleanMenuId || !cleanCatId) {
      continue
    }
    const cleanSubId =
      typeof placement.subcategoryId === 'string' && placement.subcategoryId.trim()
        ? placement.subcategoryId.trim()
        : null
    cloned[cleanMenuId] = cleanSubId
      ? { categoryId: cleanCatId, subcategoryId: cleanSubId }
      : { categoryId: cleanCatId }
  }
  return cloned
}

function getSafeLocalStorage() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null
    }
    return window.localStorage
  } catch {
    return null
  }
}

function cloneSeedMenuItems() {
  return menuItemsSeed.map((item) => ({
    ...item,
    dietaryTags: Array.isArray(item.dietaryTags) ? [...item.dietaryTags] : [],
    menuMemberships: cloneMemberships(item.menuMemberships),
  }))
}

function isValidFiniteNonNegativePrice(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function normalizeTagList(rawTags) {
  if (!Array.isArray(rawTags)) {
    return []
  }

  const normalized = []
  const seen = new Set()
  for (const tag of rawTags) {
    if (typeof tag !== 'string') {
      continue
    }
    const clean = tag.trim().toLowerCase()
    if (!clean || seen.has(clean)) {
      continue
    }
    seen.add(clean)
    normalized.push(clean)
  }
  return normalized
}

function parseRawDietary(rawDietary) {
  if (typeof rawDietary !== 'string') {
    return 'unknown'
  }
  const clean = rawDietary.trim().toLowerCase()
  return VALID_DIETARY_SET.has(clean) ? clean : 'unknown'
}

function hasDietaryContradiction(dietary, normalizedTags) {
  const tagSet = new Set(normalizedTags)
  const hasVegTag = tagSet.has('veg')
  const hasVeganTag = tagSet.has('vegan')
  const hasNonVegTag = tagSet.has('non-veg')

  if (hasVegTag && hasVeganTag) {
    return true
  }
  if ((hasVegTag || hasVeganTag) && hasNonVegTag) {
    return true
  }
  if (dietary === 'non-veg' && (hasVegTag || hasVeganTag)) {
    return true
  }
  if (dietary === 'veg' && (hasNonVegTag || hasVeganTag)) {
    return true
  }
  if (dietary === 'vegan' && (hasNonVegTag || hasVegTag)) {
    return true
  }
  return false
}

function isValidMenuItem(item) {
  return (
    item !== null &&
    typeof item === 'object' &&
    !Array.isArray(item) &&
    typeof item.id === 'string' &&
    item.id.trim().length > 0 &&
    typeof item.name === 'string' &&
    item.name.trim().length > 0 &&
    isValidFiniteNonNegativePrice(item.price)
  )
}

function normalizeDietaryClassification(rawDietary, rawTags) {
  let dietary = parseRawDietary(rawDietary)
  let tags = normalizeTagList(rawTags)

  if (hasDietaryContradiction(dietary, tags)) {
    dietary = 'unknown'
    tags = tags.filter((tag) => !DIETARY_CLASSIFICATION_TAGS.has(tag))
    return { dietary, dietaryTags: tags }
  }

  if (dietary === 'unknown') {
    tags = tags.filter((tag) => !DIETARY_CLASSIFICATION_TAGS.has(tag))
    return { dietary, dietaryTags: tags }
  }

  const tagSet = new Set(tags)
  if (dietary === 'veg' && !tagSet.has('veg')) {
    tags = ['veg', ...tags]
  } else if (dietary === 'vegan' && !tagSet.has('vegan')) {
    tags = ['vegan', ...tags]
  } else if (dietary === 'non-veg' && !tagSet.has('non-veg')) {
    tags = ['non-veg', ...tags]
  }

  return { dietary, dietaryTags: tags }
}

function mapLegacyCategoryToMemberships(item, rawCategoryId) {
  const catId = typeof rawCategoryId === 'string' ? rawCategoryId.trim().toLowerCase() : ''
  const name = typeof item.name === 'string' ? item.name : ''

  switch (catId) {
    case 'starters':
      return { restaurant: { categoryId: 'starters', subcategoryId: 'tandoor-small-plates' } }
    case 'mains':
      return { restaurant: { categoryId: 'mains', subcategoryId: 'indian-curries' } }
    case 'breads-rice':
      if (/biryani|pulao|rice|dal|khichdi/i.test(name)) {
        return { restaurant: { categoryId: 'rice-dal', subcategoryId: 'rice-biryani' } }
      }
      return { restaurant: { categoryId: 'breads', subcategoryId: 'naan-paratha' } }
    case 'rice-dal':
      return { restaurant: { categoryId: 'rice-dal', subcategoryId: 'dal-dishes' } }
    case 'breads':
      return { restaurant: { categoryId: 'breads', subcategoryId: 'naan-paratha' } }
    case 'accompaniments':
      return { restaurant: { categoryId: 'accompaniments', subcategoryId: 'papad-curd-raita' } }
    case 'beverages':
    case 'drinks':
      return {
        restaurant: { categoryId: 'drinks', subcategoryId: 'coolers' },
        cafe: { categoryId: 'drinks', subcategoryId: 'mocktails-coolers' },
      }
    case 'cafe-bakery':
    case 'bakery':
      return { cafe: { categoryId: 'bakery', subcategoryId: 'viennoiserie' } }
    case 'pizza':
      return { cafe: { categoryId: 'pizza', subcategoryId: 'veg-pizzas' } }
    case 'pasta':
      return { cafe: { categoryId: 'pasta', subcategoryId: 'tomato-herb-pasta' } }
    case 'burgers':
      return { cafe: { categoryId: 'burgers', subcategoryId: 'veg-burgers' } }
    case 'sandwiches':
      return { cafe: { categoryId: 'sandwiches', subcategoryId: 'focaccia-sourdough' } }
    case 'snacks-fries':
      return { cafe: { categoryId: 'snacks-fries', subcategoryId: 'fries-sides' } }
    case 'coffee':
      return { cafe: { categoryId: 'coffee', subcategoryId: 'hot-espresso' } }
    case 'tea':
      return { cafe: { categoryId: 'tea', subcategoryId: 'chai-hot-tea' } }
    case 'desserts':
      return {
        restaurant: { categoryId: 'desserts', subcategoryId: 'patisserie' },
        cafe: { categoryId: 'desserts', subcategoryId: 'cafe-patisserie' },
      }
    default: {
      const fallbackCat = catId || 'uncategorized'
      return {
        restaurant: { categoryId: fallbackCat },
      }
    }
  }
}

function resolveNormalizedMemberships(item, categoryId, options = {}) {
  const { upgradeKnownSeedMembership = false } = options
  const hasExplicitMemberships =
    item.menuMemberships !== null &&
    item.menuMemberships !== undefined &&
    typeof item.menuMemberships === 'object' &&
    !Array.isArray(item.menuMemberships)

  if (hasExplicitMemberships) {
    return cloneMemberships(item.menuMemberships)
  }

  const trimmedId = item.id.trim()
  if (upgradeKnownSeedMembership && SEED_BY_ID.has(trimmedId)) {
    const seedEntry = SEED_BY_ID.get(trimmedId)
    const originalV1Category = LEGACY_V1_SEED_ORIGINAL_CATEGORIES[trimmedId]
    const rawCat = typeof item.categoryId === 'string' ? item.categoryId.trim() : ''
    if (!rawCat || rawCat === originalV1Category || rawCat === seedEntry.categoryId) {
      return cloneMemberships(seedEntry.menuMemberships)
    }
  }

  return mapLegacyCategoryToMemberships(item, categoryId)
}

function derivePrimaryCategoryFields(memberships, fallbackCategoryId, fallbackCategoryName) {
  const entries = Object.entries(memberships)
  if (entries.length === 0) {
    return {
      categoryId: fallbackCategoryId,
      category: fallbackCategoryName,
    }
  }

  const [firstMenuId, firstPlacement] = entries[0]
  const catDef = CATEGORY_LOOKUP.get(firstMenuId)?.get(firstPlacement.categoryId)
  return {
    categoryId: firstPlacement.categoryId,
    category: catDef ? catDef.name : fallbackCategoryName,
  }
}

function normalizeMenuItem(item, options = {}) {
  const categoryName =
    typeof item.category === 'string' && item.category.trim()
      ? item.category.trim()
      : 'Uncategorized'
  const rawCategoryId =
    typeof item.categoryId === 'string' && item.categoryId.trim()
      ? item.categoryId.trim()
      : categoryName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'uncategorized'

  const menuMemberships = resolveNormalizedMemberships(item, rawCategoryId, options)
  const primaryCategory = derivePrimaryCategoryFields(
    menuMemberships,
    rawCategoryId,
    categoryName,
  )

  const { dietary, dietaryTags } = normalizeDietaryClassification(
    item.dietary,
    item.dietaryTags,
  )

  const price = item.price === 0 ? 0 : item.price
  const prepTimeMins =
    typeof item.prepTimeMins === 'number' &&
    Number.isFinite(item.prepTimeMins) &&
    item.prepTimeMins >= 0
      ? item.prepTimeMins === 0
        ? 0
        : item.prepTimeMins
      : null

  return {
    ...item,
    id: item.id.trim(),
    sku: typeof item.sku === 'string' ? item.sku.trim() : '',
    name: item.name.trim(),
    categoryId: primaryCategory.categoryId,
    category: primaryCategory.category,
    price,
    currency: typeof item.currency === 'string' && item.currency.trim() ? item.currency.trim() : 'INR',
    dietary,
    dietaryTags,
    available: typeof item.available === 'boolean' ? item.available : false,
    prepTimeMins,
    portion: typeof item.portion === 'string' ? item.portion.trim() : '',
    kitchenStation: typeof item.kitchenStation === 'string' ? item.kitchenStation.trim() : '',
    spiceLevel: typeof item.spiceLevel === 'string' ? item.spiceLevel.trim() : '',
    description: typeof item.description === 'string' ? item.description.trim() : '',
    menuMemberships,
  }
}

function applyLegacySafetyFixes(item) {
  let updated = item

  // Correct Task004 honey-chilli lotus stem record if stored with inaccurate vegan classification
  if (
    updated.id === 'menu-str-02' &&
    /honey/i.test(updated.name) &&
    updated.dietary === 'vegan'
  ) {
    const cleanedTags = Array.isArray(updated.dietaryTags)
      ? updated.dietaryTags.filter((tag) => tag !== 'vegan')
      : []
    if (!cleanedTags.includes('veg')) {
      cleanedTags.unshift('veg')
    }
    const updatedDescription =
      typeof updated.description === 'string' && /maple-ginger/i.test(updated.description)
        ? 'Crisp sliced lotus stem tossed with toasted sesame, spring onion, crushed red chilli, and wildflower honey-chilli glaze.'
        : updated.description

    updated = {
      ...updated,
      dietary: 'veg',
      dietaryTags: cleanedTags,
      description: updatedDescription,
    }
  }

  const normalizedDietary = parseRawDietary(updated.dietary)
  const rawTags = normalizeTagList(updated.dietaryTags)

  // Clean up Task005A redundant ['vegan', 'veg'] tag pairing on valid vegan items
  if (normalizedDietary === 'vegan' && rawTags.includes('veg') && !rawTags.includes('non-veg')) {
    updated = {
      ...updated,
      dietaryTags: rawTags.filter((tag) => tag !== 'veg'),
    }
  }

  // Strip unsupported allergen claims carried on known seed items from v1/v2
  if (SEED_BY_ID.has(updated.id) && Array.isArray(updated.dietaryTags)) {
    const withoutUnsupported = updated.dietaryTags.filter(
      (tag) => typeof tag === 'string' && tag.trim().toLowerCase() !== 'gluten-free',
    )
    if (withoutUnsupported.length !== updated.dietaryTags.length) {
      updated = {
        ...updated,
        dietaryTags: withoutUnsupported,
      }
    }
  }

  // Clarify unedited v2 seed descriptions for eggless tiramisu & plant-based curries/ganache
  if (
    updated.id === 'cafe-des-01' &&
    updated.description ===
      'Espresso-soaked savoiardi biscuits layered with whipped mascarpone mousse and dusted with Dutch-process cocoa.'
  ) {
    updated = {
      ...updated,
      description: SEED_BY_ID.get('cafe-des-01').description,
    }
  } else if (
    updated.id === 'menu-main-03' &&
    updated.description ===
      'Seasonal vegetables, bamboo shoots, and Thai basil simmered in coconut green curry with steamed jasmine rice.'
  ) {
    updated = {
      ...updated,
      description: SEED_BY_ID.get('menu-main-03').description,
    }
  } else if (
    updated.id === 'menu-des-02' &&
    updated.description ===
      'Rich 70% single-estate dark chocolate ganache in roasted hazelnut crust finished with sea salt.'
  ) {
    updated = {
      ...updated,
      description: SEED_BY_ID.get('menu-des-02').description,
    }
  }

  // Migrate Restaurant packaged water & aerated colas (and any custom records with
  // explicit Restaurant Accompaniments -> Water & Aerated Drinks membership) to
  // Drinks -> Water & Aerated Drinks (v4), preserving ID, shared Café membership,
  // price, availability, and all other fields/custom edits.
  if (
    updated.menuMemberships &&
    typeof updated.menuMemberships === 'object' &&
    !Array.isArray(updated.menuMemberships)
  ) {
    const restPlacement = updated.menuMemberships.restaurant
    if (
      restPlacement &&
      typeof restPlacement === 'object' &&
      !Array.isArray(restPlacement)
    ) {
      const restCat =
        typeof restPlacement.categoryId === 'string'
          ? restPlacement.categoryId.trim()
          : ''
      const restSub =
        typeof restPlacement.subcategoryId === 'string'
          ? restPlacement.subcategoryId.trim()
          : ''
      const isMovedSeedWaterAerated =
        MOVED_RESTAURANT_WATER_AERATED_IDS.has(updated.id) &&
        restCat === 'accompaniments' &&
        (!restSub || restSub === 'water-aerated')
      const isExplicitOldWaterAerated =
        restCat === 'accompaniments' && restSub === 'water-aerated'

      if (isMovedSeedWaterAerated || isExplicitOldWaterAerated) {
        updated = {
          ...updated,
          menuMemberships: {
            ...updated.menuMemberships,
            restaurant: {
              categoryId: 'drinks',
              subcategoryId: 'water-aerated',
            },
          },
        }
      }
    }
  }

  return updated
}

function hasUnmigratedWaterAeratedInAccompaniments(parsedItems) {
  return parsedItems.some((entry) => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      typeof entry.id !== 'string' ||
      !entry.menuMemberships ||
      typeof entry.menuMemberships !== 'object' ||
      Array.isArray(entry.menuMemberships)
    ) {
      return false
    }
    const restPlacement = entry.menuMemberships.restaurant
    if (!restPlacement || typeof restPlacement !== 'object' || Array.isArray(restPlacement)) {
      return false
    }
    const restCat =
      typeof restPlacement.categoryId === 'string'
        ? restPlacement.categoryId.trim()
        : ''
    const restSub =
      typeof restPlacement.subcategoryId === 'string'
        ? restPlacement.subcategoryId.trim()
        : ''
    if (restCat !== 'accompaniments') {
      return false
    }
    if (restSub === 'water-aerated') {
      return true
    }
    return MOVED_RESTAURANT_WATER_AERATED_IDS.has(entry.id.trim()) && !restSub
  })
}

/**
 * Infers a fallback schema version only when `hrc_menu_catalog_meta` is missing
 * or unreadable.
 *
 * NOTE on v2 vs v3+ ambiguity: if items already use v2+ `menuMemberships`
 * shape but no `V3_INTRODUCED_SEED_IDS` are present (for example, a v3/v4 store
 * where staff intentionally deleted all 6 v3-introduced dessert items), this
 * cannot be distinguished from an un-upgraded v2 store without metadata. We
 * conservatively infer version `3` (non-destructive) so v3->v4 safety and
 * membership migrations run without resurrecting deleted v3 items.
 */
function inferFallbackCatalogVersion(parsedItems) {
  if (!Array.isArray(parsedItems) || parsedItems.length === 0) {
    return 1
  }
  if (hasUnmigratedWaterAeratedInAccompaniments(parsedItems)) {
    return 3
  }
  const hasV3Seed = parsedItems.some(
    (entry) =>
      entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      typeof entry.id === 'string' &&
      V3_INTRODUCED_SEED_IDS.has(entry.id.trim()),
  )
  if (hasV3Seed) {
    return MENU_SCHEMA_VERSION
  }
  const hasV2Shape = parsedItems.some(
    (entry) =>
      entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      entry.menuMemberships &&
      typeof entry.menuMemberships === 'object',
  )
  return hasV2Shape ? 3 : 1
}

function readStoredCatalogVersion(storage, parsedItems) {
  try {
    const rawMeta = storage.getItem(ORDERS_STORAGE_KEYS.MENU_CATALOG_META)
    if (!rawMeta) {
      return inferFallbackCatalogVersion(parsedItems)
    }
    const parsed = JSON.parse(rawMeta)
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.version === 'number' &&
      Number.isFinite(parsed.version)
    ) {
      return parsed.version
    }
    return inferFallbackCatalogVersion(parsedItems)
  } catch {
    return inferFallbackCatalogVersion(parsedItems)
  }
}

function writeCatalogMeta(storage, version = MENU_SCHEMA_VERSION) {
  try {
    storage.setItem(
      ORDERS_STORAGE_KEYS.MENU_CATALOG_META,
      JSON.stringify({ version }),
    )
    return true
  } catch {
    return false
  }
}

/**
 * Pure, deterministic schema migration from Task004 (v1) / v2 / v3 to v4.
 * - Preserves intentional empty arrays (`[]`) without re-seeding.
 * - Preserves all user customizations on persisted records.
 * - Respects intentional deletions of previously seeded items (never resurrects deleted v1/v2/v3 items).
 * - Migrates Restaurant packaged water & aerated colas from Accompaniments -> Drinks while keeping IDs,
 *   shared Café membership, prices, availability, and custom edits intact.
 * - Merges newly introduced v2/v3 seed items from v1 -> v4, or v3-only items from v2 -> v4.
 * - Skips partially corrupted entries while preserving all valid records.
 * - Is idempotent once at `MENU_SCHEMA_VERSION` or higher.
 *
 * @param {Array<Object>} rawItems
 * @param {number} [fromVersion=1]
 * @returns {{ items: Array<Object>, version: number, migrated: boolean, validInputCount: number }}
 */
export function migrateMenuCatalog(rawItems, fromVersion = 1) {
  if (!Array.isArray(rawItems)) {
    return {
      items: cloneSeedMenuItems(),
      version: MENU_SCHEMA_VERSION,
      migrated: false,
      validInputCount: 0,
    }
  }

  const effectiveVersion =
    typeof fromVersion === 'number' && Number.isFinite(fromVersion) ? fromVersion : 1
  const isLegacyVersion = effectiveVersion < MENU_SCHEMA_VERSION

  if (rawItems.length === 0) {
    return {
      items: [],
      version: MENU_SCHEMA_VERSION,
      migrated: isLegacyVersion,
      validInputCount: 0,
    }
  }

  const seenIds = new Set()
  const validItems = []

  for (const entry of rawItems) {
    if (!isValidMenuItem(entry)) {
      continue
    }
    const cleanEntry = isLegacyVersion ? applyLegacySafetyFixes(entry) : entry
    const normalized = normalizeMenuItem(cleanEntry, {
      upgradeKnownSeedMembership: effectiveVersion < 2,
    })
    if (seenIds.has(normalized.id)) {
      continue
    }
    seenIds.add(normalized.id)
    validItems.push(normalized)
  }

  if (validItems.length === 0) {
    return {
      items: cloneSeedMenuItems(),
      version: MENU_SCHEMA_VERSION,
      migrated: false,
      validInputCount: 0,
    }
  }

  if (!isLegacyVersion) {
    return {
      items: validItems,
      version: effectiveVersion,
      migrated: false,
      validInputCount: validItems.length,
    }
  }

  // Merge newly added seed items for source schema versions < 3 without resurrecting deletions
  const merged = [...validItems]
  if (effectiveVersion < 3) {
    for (const seedItem of menuItemsSeed) {
      if (seenIds.has(seedItem.id)) {
        continue
      }
      if (effectiveVersion < 2) {
        if (LEGACY_V1_SEED_IDS.has(seedItem.id)) {
          continue
        }
      } else if (!V3_INTRODUCED_SEED_IDS.has(seedItem.id)) {
        continue
      }
      seenIds.add(seedItem.id)
      merged.push({
        ...seedItem,
        dietaryTags: Array.isArray(seedItem.dietaryTags) ? [...seedItem.dietaryTags] : [],
        menuMemberships: cloneMemberships(seedItem.menuMemberships),
      })
    }
  }

  return {
    items: merged,
    version: MENU_SCHEMA_VERSION,
    migrated: true,
    validInputCount: validItems.length,
  }
}

/**
 * Loads menu items from LocalStorage (`hrc_menu_items`), running safe versioned
 * migration from v1/v2 to v3 when needed.
 *
 * @returns {Array<Object>}
 */
export function getMenuItems() {
  const storage = getSafeLocalStorage()
  if (!storage) {
    return cloneSeedMenuItems()
  }

  try {
    const raw = storage.getItem(ORDERS_STORAGE_KEYS.MENU_ITEMS)

    if (raw === null) {
      const seeded = cloneSeedMenuItems()
      try {
        storage.setItem(ORDERS_STORAGE_KEYS.MENU_ITEMS, JSON.stringify(seeded))
        const metaWritten = writeCatalogMeta(storage, MENU_SCHEMA_VERSION)
        if (!metaWritten) {
          try {
            storage.removeItem(ORDERS_STORAGE_KEYS.MENU_ITEMS)
          } catch {
            // Ignore rollback failure
          }
        }
      } catch {
        // Ignore storage write errors
      }
      return seeded
    }

    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return cloneSeedMenuItems()
    }

    const storedVersion = readStoredCatalogVersion(storage, parsed)
    const migration = migrateMenuCatalog(parsed, storedVersion)

    if (parsed.length > 0 && migration.validInputCount === 0) {
      return cloneSeedMenuItems()
    }

    if (migration.migrated) {
      try {
        storage.setItem(ORDERS_STORAGE_KEYS.MENU_ITEMS, JSON.stringify(migration.items))
        const metaWritten = writeCatalogMeta(storage, migration.version)
        if (!metaWritten) {
          try {
            storage.setItem(ORDERS_STORAGE_KEYS.MENU_ITEMS, raw)
          } catch {
            // Ignore rollback failure
          }
        }
      } catch {
        // Ignore storage write errors
      }
    }

    return migration.items
  } catch {
    return cloneSeedMenuItems()
  }
}

/**
 * Validates and atomically persists a menu items array to LocalStorage under `hrc_menu_items`.
 * Rejects the entire save if any record is invalid, has contradictory dietary metadata,
 * or contains duplicate IDs.
 *
 * @param {Array<Object>} items
 * @returns {{ ok: boolean, items: Array<Object>, error?: string }}
 */
export function saveMenuItems(items) {
  if (!Array.isArray(items)) {
    return {
      ok: false,
      items: [],
      error: 'Menu items must be an array.',
    }
  }

  const seenIds = new Set()
  const normalized = []

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (!isValidMenuItem(item)) {
      return {
        ok: false,
        items: [],
        error: `Invalid menu item at index ${index}: id, name, and finite nonnegative price are required.`,
      }
    }

    const id = item.id.trim()
    if (seenIds.has(id)) {
      return {
        ok: false,
        items: [],
        error: `Duplicate menu item ID "${id}" is not allowed.`,
      }
    }
    seenIds.add(id)

    const rawDietary = parseRawDietary(item.dietary)
    const rawTags = normalizeTagList(item.dietaryTags)
    if (hasDietaryContradiction(rawDietary, rawTags)) {
      return {
        ok: false,
        items: [],
        error: `Contradictory dietary classification for menu item "${id}".`,
      }
    }

    normalized.push(normalizeMenuItem(item))
  }

  const storage = getSafeLocalStorage()
  if (!storage) {
    return {
      ok: false,
      items: normalized,
      error: 'LocalStorage is unavailable in this environment.',
    }
  }

  let previousItemsRaw = null
  let readPreviousFailed = false
  try {
    previousItemsRaw = storage.getItem(ORDERS_STORAGE_KEYS.MENU_ITEMS)
  } catch {
    readPreviousFailed = true
  }

  try {
    storage.setItem(ORDERS_STORAGE_KEYS.MENU_ITEMS, JSON.stringify(normalized))
    const metaWritten = writeCatalogMeta(storage, MENU_SCHEMA_VERSION)
    if (!metaWritten) {
      if (!readPreviousFailed) {
        try {
          if (previousItemsRaw === null) {
            storage.removeItem(ORDERS_STORAGE_KEYS.MENU_ITEMS)
          } else {
            storage.setItem(ORDERS_STORAGE_KEYS.MENU_ITEMS, previousItemsRaw)
          }
        } catch {
          // Ignore rollback failure
        }
      }
      return {
        ok: false,
        items: normalized,
        error: 'Failed to update menu catalog version metadata.',
      }
    }
    return { ok: true, items: normalized }
  } catch (error) {
    return {
      ok: false,
      items: normalized,
      error: error instanceof Error ? error.message : 'Failed to save menu items.',
    }
  }
}

/**
 * Formats a numeric price in Indian Rupees (INR).
 *
 * @param {number} amount
 * @returns {string}
 */
export function formatINR(amount) {
  const numeric = Number(amount)
  if (!Number.isFinite(numeric)) {
    return inrWholeFormatter.format(0)
  }
  const sign = numeric < 0 ? -1 : 1
  const absPaise = Math.round((Math.abs(numeric) + Number.EPSILON) * 100)
  const rounded = absPaise === 0 ? 0 : sign * (absPaise / 100)
  return absPaise % 100 === 0
    ? inrWholeFormatter.format(rounded)
    : inrFractionalFormatter.format(rounded)
}

/**
 * Returns ordered data-driven menu definitions (menus, ordered categories, ordered subcategories).
 *
 * @returns {Array<Object>}
 */
export function getMenuDefinitions() {
  return MENU_DEFINITIONS.map((menu) => ({
    ...menu,
    categories: menu.categories.map((cat) => ({
      ...cat,
      subcategories: Array.isArray(cat.subcategories)
        ? cat.subcategories.map((sub) => ({ ...sub }))
        : [],
    })),
  }))
}

/**
 * Returns the definition for a specific menu ID (`restaurant` or `cafe`).
 *
 * @param {string} [menuId=DEFAULT_MENU_ID]
 * @returns {Object | null}
 */
export function getMenuDefinition(menuId = DEFAULT_MENU_ID) {
  return MENU_MAP.get(menuId) || MENU_MAP.get(DEFAULT_MENU_ID) || null
}

/**
 * Resolves an item's category and subcategory placement within the specified menu.
 * Returns `null` if the item is not a member of `menuId`.
 *
 * @param {Object} item
 * @param {string} [menuId=DEFAULT_MENU_ID]
 * @returns {{ menuId: string, categoryId: string, category: string, subcategoryId: string | null, subcategory: string } | null}
 */
export function getItemMenuMembership(item, menuId = DEFAULT_MENU_ID) {
  if (!item || typeof item !== 'object') {
    return null
  }

  const memberships = item.menuMemberships
  if (!memberships || typeof memberships !== 'object' || Array.isArray(memberships)) {
    return null
  }

  const placement = memberships[menuId]
  if (!placement || typeof placement !== 'object' || !placement.categoryId) {
    return null
  }

  const categoryDef = CATEGORY_LOOKUP.get(menuId)?.get(placement.categoryId)
  const subcategoryDef =
    placement.subcategoryId && categoryDef?.subcategoryMap
      ? categoryDef.subcategoryMap.get(placement.subcategoryId)
      : null

  return {
    menuId,
    categoryId: placement.categoryId,
    category: categoryDef ? categoryDef.name : item.category || placement.categoryId,
    subcategoryId: placement.subcategoryId || null,
    subcategory: subcategoryDef ? subcategoryDef.name : '',
  }
}

/**
 * Projects central catalog items onto a specific menu, retaining only items
 * that belong to `menuId` and resolving their per-menu category and subcategory.
 *
 * @param {Array<Object>} items
 * @param {string} [menuId=DEFAULT_MENU_ID]
 * @returns {Array<Object>}
 */
export function getMenuItemsForMenu(items, menuId = DEFAULT_MENU_ID) {
  if (!Array.isArray(items) || items.length === 0) {
    return []
  }

  const projected = []
  for (const item of items) {
    const membership = getItemMenuMembership(item, menuId)
    if (!membership) {
      continue
    }
    projected.push({
      ...item,
      activeMenuId: menuId,
      categoryId: membership.categoryId,
      category: membership.category,
      subcategoryId: membership.subcategoryId,
      subcategory: membership.subcategory,
    })
  }
  return projected
}

/**
 * Computes summary counts for the selected menu: total, available, unavailable only.
 *
 * @param {Array<Object>} items
 * @param {string} [menuId=DEFAULT_MENU_ID]
 * @returns {{ totalCount: number, availableCount: number, unavailableCount: number }}
 */
export function getMenuStats(items, menuId = DEFAULT_MENU_ID) {
  const menuItems = getMenuItemsForMenu(items, menuId)
  let availableCount = 0
  for (const item of menuItems) {
    if (item.available) {
      availableCount += 1
    }
  }
  return {
    totalCount: menuItems.length,
    availableCount,
    unavailableCount: menuItems.length - availableCount,
  }
}

/**
 * Computes summary counts across the central catalog (deduplicated by `item.id`):
 * total, available, unavailable only.
 *
 * @param {Array<Object>} items
 * @returns {{ totalCount: number, availableCount: number, unavailableCount: number }}
 */
export function getCatalogStats(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return {
      totalCount: 0,
      availableCount: 0,
      unavailableCount: 0,
    }
  }

  const seenIds = new Set()
  let totalCount = 0
  let availableCount = 0

  for (const item of items) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string') {
      continue
    }
    const id = item.id.trim()
    if (!id || seenIds.has(id)) {
      continue
    }
    seenIds.add(id)
    totalCount += 1
    if (item.available) {
      availableCount += 1
    }
  }

  return {
    totalCount,
    availableCount,
    unavailableCount: totalCount - availableCount,
  }
}

/**
 * Extracts ordered category summaries with total and available item counts.
 * When `menuId` is provided, categories follow the menu's data-driven order.
 *
 * @param {Array<Object>} items
 * @param {string} [menuId]
 * @returns {Array<{ id: string, name: string, order?: number, totalCount: number, availableCount: number }>}
 */
export function extractMenuCategories(items, menuId) {
  if (!Array.isArray(items) || items.length === 0) {
    return []
  }

  if (!menuId) {
    const categoryMap = new Map()
    for (const item of items) {
      const id = item.categoryId || 'uncategorized'
      const name = item.category || 'Uncategorized'
      const existing = categoryMap.get(id)
      if (existing) {
        existing.totalCount += 1
        if (item.available) {
          existing.availableCount += 1
        }
      } else {
        categoryMap.set(id, {
          id,
          name,
          totalCount: 1,
          availableCount: item.available ? 1 : 0,
        })
      }
    }
    return Array.from(categoryMap.values())
  }

  const scopedItems = getMenuItemsForMenu(items, menuId)
  if (scopedItems.length === 0) {
    return []
  }

  const menuDef = MENU_MAP.get(menuId)
  const countsByCategory = new Map()

  for (const item of scopedItems) {
    const id = item.categoryId || 'uncategorized'
    const name = item.category || 'Uncategorized'
    const existing = countsByCategory.get(id)
    if (existing) {
      existing.totalCount += 1
      if (item.available) {
        existing.availableCount += 1
      }
    } else {
      countsByCategory.set(id, {
        id,
        name,
        totalCount: 1,
        availableCount: item.available ? 1 : 0,
      })
    }
  }

  const ordered = []
  const seen = new Set()

  if (menuDef) {
    for (const catDef of menuDef.categories) {
      const summary = countsByCategory.get(catDef.id)
      if (summary) {
        ordered.push({
          ...summary,
          name: catDef.name,
          order: catDef.order,
        })
        seen.add(catDef.id)
      }
    }
  }

  for (const [id, summary] of countsByCategory.entries()) {
    if (!seen.has(id)) {
      ordered.push({
        ...summary,
        order: ordered.length,
      })
    }
  }

  return ordered
}

function normalizeSelectionIds(singleOrList, explicitList) {
  const rawList = Array.isArray(explicitList)
    ? explicitList
    : Array.isArray(singleOrList)
      ? singleOrList
      : typeof singleOrList === 'string' &&
          singleOrList.trim() &&
          singleOrList.trim() !== 'all'
        ? [singleOrList]
        : []

  const seen = new Set()
  const clean = []
  for (const entry of rawList) {
    if (typeof entry !== 'string') {
      continue
    }
    const trimmed = entry.trim()
    if (!trimmed || trimmed === 'all' || seen.has(trimmed)) {
      continue
    }
    seen.add(trimmed)
    clean.push(trimmed)
  }
  return clean
}

/**
 * Extracts ordered subcategory summaries for a specific menu and one or more categories
 * based on actual items present in the catalog.
 *
 * @param {Array<Object>} items
 * @param {string} menuId
 * @param {string | Array<string>} categoryIdOrIds
 * @returns {Array<{ id: string, name: string, categoryId: string, categoryName: string, order: number, totalCount: number, availableCount: number }>}
 */
export function extractMenuSubcategories(items, menuId, categoryIdOrIds) {
  const selectedCategoryIds = normalizeSelectionIds(categoryIdOrIds)
  if (!Array.isArray(items) || items.length === 0 || !menuId || selectedCategoryIds.length === 0) {
    return []
  }

  const selectedCategorySet = new Set(selectedCategoryIds)
  const scopedItems = getMenuItemsForMenu(items, menuId).filter((item) =>
    selectedCategorySet.has(item.categoryId),
  )
  if (scopedItems.length === 0) {
    return []
  }

  const menuDef = MENU_MAP.get(menuId)
  const categoryLookup = CATEGORY_LOOKUP.get(menuId)
  const countsByCategory = new Map()

  for (const item of scopedItems) {
    if (!item.subcategoryId) {
      continue
    }
    const catId = item.categoryId || 'uncategorized'
    if (!countsByCategory.has(catId)) {
      countsByCategory.set(catId, new Map())
    }
    const subMap = countsByCategory.get(catId)
    const existing = subMap.get(item.subcategoryId)
    if (existing) {
      existing.totalCount += 1
      if (item.available) {
        existing.availableCount += 1
      }
    } else {
      const catDef = categoryLookup?.get(catId)
      subMap.set(item.subcategoryId, {
        id: item.subcategoryId,
        name: item.subcategory || item.subcategoryId,
        categoryId: catId,
        categoryName: catDef ? catDef.name : item.category || catId,
        totalCount: 1,
        availableCount: item.available ? 1 : 0,
      })
    }
  }

  const ordered = []
  const seenCategories = new Set()

  function appendCategorySubcategories(catId, catDef) {
    const subMap = countsByCategory.get(catId)
    if (!subMap || subMap.size === 0) {
      return
    }
    const seenSubs = new Set()
    if (catDef && Array.isArray(catDef.subcategories)) {
      for (const subDef of catDef.subcategories) {
        const summary = subMap.get(subDef.id)
        if (summary) {
          ordered.push({
            ...summary,
            name: subDef.name,
            categoryName: catDef.name,
            order: ordered.length,
          })
          seenSubs.add(subDef.id)
        }
      }
    }
    for (const [subId, summary] of subMap.entries()) {
      if (!seenSubs.has(subId)) {
        ordered.push({
          ...summary,
          order: ordered.length,
        })
      }
    }
  }

  if (menuDef) {
    for (const catDef of menuDef.categories) {
      if (selectedCategorySet.has(catDef.id)) {
        appendCategorySubcategories(catDef.id, catDef)
        seenCategories.add(catDef.id)
      }
    }
  }

  for (const catId of selectedCategoryIds) {
    if (!seenCategories.has(catId)) {
      appendCategorySubcategories(catId, categoryLookup?.get(catId) || null)
    }
  }

  return ordered
}

function buildDietaryOptionsFromItems(scoped) {
  let vegCount = 0
  let nonVegCount = 0
  let veganCount = 0
  let gfCount = 0

  for (const item of scoped) {
    const tags = Array.isArray(item.dietaryTags) ? item.dietaryTags : []
    if (
      item.dietary === 'veg' ||
      item.dietary === 'vegan' ||
      (item.dietary !== 'non-veg' && tags.includes('veg'))
    ) {
      vegCount += 1
    }
    if (
      item.dietary === 'vegan' ||
      (item.dietary !== 'veg' && item.dietary !== 'non-veg' && tags.includes('vegan'))
    ) {
      veganCount += 1
    }
    if (
      item.dietary === 'non-veg' ||
      (item.dietary !== 'veg' && item.dietary !== 'vegan' && tags.includes('non-veg'))
    ) {
      nonVegCount += 1
    }
    if (tags.includes('gluten-free')) {
      gfCount += 1
    }
  }

  const options = [{ id: 'all', label: 'All Dietary', count: scoped.length }]
  if (vegCount > 0) {
    options.push({
      id: 'veg',
      label: 'Vegetarian',
      description: 'Includes Vegetarian and Vegan items',
      count: vegCount,
    })
  }
  if (veganCount > 0) {
    options.push({
      id: 'vegan',
      label: 'Vegan',
      description: 'Exclusively vegan items',
      count: veganCount,
    })
  }
  if (nonVegCount > 0) {
    options.push({
      id: 'non-veg',
      label: 'Non-Vegetarian',
      description: 'Exclusively non-vegetarian items',
      count: nonVegCount,
    })
  }
  if (gfCount > 0) {
    options.push({ id: 'gluten-free', label: 'Gluten-Free', count: gfCount })
  }

  return options
}

function matchesDietaryFilter(item, dietary) {
  if (!dietary || dietary === 'all') {
    return true
  }
  const tags = Array.isArray(item.dietaryTags) ? item.dietaryTags : []
  if (dietary === 'veg') {
    return !(
      item.dietary !== 'veg' &&
      item.dietary !== 'vegan' &&
      (item.dietary === 'non-veg' || !tags.includes('veg'))
    )
  }
  if (dietary === 'non-veg') {
    return !(
      item.dietary !== 'non-veg' &&
      (item.dietary === 'veg' || item.dietary === 'vegan' || !tags.includes('non-veg'))
    )
  }
  if (dietary === 'vegan') {
    return !(
      item.dietary !== 'vegan' &&
      (item.dietary === 'veg' || item.dietary === 'non-veg' || !tags.includes('vegan'))
    )
  }
  if (dietary === 'gluten-free') {
    return tags.includes('gluten-free')
  }
  return true
}

/**
 * Extracts contextual dietary filter options from actual items in the selected
 * menu, category/categories, and subcategory/subcategories scope.
 * Vegetarian includes Vegan; Vegan is exclusively vegan; Non-Vegetarian is exclusively non-veg.
 *
 * @param {Array<Object>} items
 * @param {{ menuId?: string, categoryId?: string, categoryIds?: Array<string>, subcategoryId?: string, subcategoryIds?: Array<string> }} [scope]
 * @returns {Array<{ id: string, label: string, description?: string, count: number }>}
 */
export function extractMenuDietaryOptions(items, scope = {}) {
  if (!Array.isArray(items)) {
    return [{ id: 'all', label: 'All Dietary', count: 0 }]
  }

  const {
    menuId,
    categoryId = 'all',
    categoryIds,
    subcategoryId = 'all',
    subcategoryIds,
    subcategoryIdsByCategory,
  } = scope
  const scoped = filterMenuItems(items, {
    menuId,
    categoryId,
    categoryIds,
    subcategoryId,
    subcategoryIds,
    subcategoryIdsByCategory,
  })

  return buildDietaryOptionsFromItems(scoped)
}

function parsePriceBound(rawValue) {
  if (rawValue === null || rawValue === undefined) {
    return { empty: true, valid: true, value: null }
  }
  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue) || rawValue < 0) {
      return { empty: false, valid: false, value: null }
    }
    return { empty: false, valid: true, value: rawValue }
  }
  if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim()
    if (!trimmed) {
      return { empty: true, valid: true, value: null }
    }
    if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      return { empty: false, valid: false, value: null }
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed) || parsed < 0) {
      return { empty: false, valid: false, value: null }
    }
    return { empty: false, valid: true, value: parsed }
  }
  return { empty: false, valid: false, value: null }
}

/**
 * Validates optional min/max price filter inputs.
 *
 * @param {string | number | null | undefined} minInput
 * @param {string | number | null | undefined} maxInput
 * @returns {{ valid: boolean, min: number | null, max: number | null, minInvalid: boolean, maxInvalid: boolean, error: string }}
 */
export function validatePriceRange(minInput, maxInput) {
  const minParsed = parsePriceBound(minInput)
  const maxParsed = parsePriceBound(maxInput)

  if (!minParsed.valid && !maxParsed.valid) {
    return {
      valid: false,
      min: null,
      max: null,
      minInvalid: true,
      maxInvalid: true,
      error: 'Enter valid non-negative prices for minimum and maximum.',
    }
  }
  if (!minParsed.valid) {
    return {
      valid: false,
      min: null,
      max: maxParsed.value,
      minInvalid: true,
      maxInvalid: false,
      error: 'Minimum price must be ₹0 or greater.',
    }
  }
  if (!maxParsed.valid) {
    return {
      valid: false,
      min: minParsed.value,
      max: null,
      minInvalid: false,
      maxInvalid: true,
      error: 'Maximum price must be ₹0 or greater.',
    }
  }

  if (minParsed.value !== null && maxParsed.value !== null && minParsed.value > maxParsed.value) {
    return {
      valid: false,
      min: minParsed.value,
      max: maxParsed.value,
      minInvalid: true,
      maxInvalid: true,
      error: 'Minimum price cannot exceed maximum price.',
    }
  }

  return {
    valid: true,
    min: minParsed.value,
    max: maxParsed.value,
    minInvalid: false,
    maxInvalid: false,
    error: '',
  }
}

/**
 * Filters menu items by optional menu membership, single or multi-select categories (OR),
 * single or multi-select subcategories (OR), search query, dietary preference, availability,
 * and validated price bounds.
 *
 * @param {Array<Object>} items
 * @param {{ menuId?: string, categoryId?: string, categoryIds?: Array<string>, subcategoryId?: string, subcategoryIds?: Array<string>, query?: string, dietary?: string, availability?: string, minPrice?: number | string | null, maxPrice?: number | string | null }} [filters]
 * @returns {Array<Object>}
 */
export function filterMenuItems(items, filters = {}) {
  if (!Array.isArray(items)) {
    return []
  }

  const {
    menuId,
    categoryId = 'all',
    categoryIds,
    subcategoryId = 'all',
    subcategoryIds,
    subcategoryIdsByCategory,
    query = '',
    dietary = 'all',
    availability = 'all',
    minPrice = null,
    maxPrice = null,
  } = filters

  const selectedCategoryIds = normalizeSelectionIds(categoryId, categoryIds)
  const selectedCategorySet =
    selectedCategoryIds.length > 0 ? new Set(selectedCategoryIds) : null
  const selectedSubcategoryIds = normalizeSelectionIds(subcategoryId, subcategoryIds)
  const selectedSubcategorySet =
    selectedSubcategoryIds.length > 0 ? new Set(selectedSubcategoryIds) : null
  const hasScopedSubcategories =
    Boolean(subcategoryIdsByCategory) &&
    typeof subcategoryIdsByCategory === 'object' &&
    !Array.isArray(subcategoryIdsByCategory)

  const minParsed = parsePriceBound(minPrice)
  const maxParsed = parsePriceBound(maxPrice)
  const minBound = minParsed.valid ? minParsed.value : null
  const maxBound = maxParsed.valid ? maxParsed.value : null

  const baseItems = menuId ? getMenuItemsForMenu(items, menuId) : items
  const normalizedQuery = query.trim().toLowerCase()

  return baseItems.filter((item) => {
    if (selectedCategorySet && !selectedCategorySet.has(item.categoryId)) {
      return false
    }

    if (hasScopedSubcategories) {
      const catSubs = subcategoryIdsByCategory[item.categoryId]
      if (Array.isArray(catSubs) && catSubs.length > 0 && !catSubs.includes(item.subcategoryId)) {
        return false
      }
    } else if (selectedSubcategorySet && !selectedSubcategorySet.has(item.subcategoryId)) {
      return false
    }

    if (availability === 'available' && !item.available) {
      return false
    }
    if (availability === 'unavailable' && item.available) {
      return false
    }

    if (minBound !== null && item.price < minBound) {
      return false
    }
    if (maxBound !== null && item.price > maxBound) {
      return false
    }

    if (!matchesDietaryFilter(item, dietary)) {
      return false
    }

    if (normalizedQuery) {
      const haystack = [
        item.name,
        item.sku,
        item.category,
        item.subcategory,
        item.description,
        item.kitchenStation,
        item.portion,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()

      if (!haystack.includes(normalizedQuery)) {
        return false
      }
    }

    return true
  })
}

/**
 * Resolves all per-menu taxonomy placements relevant to a central catalog scope
 * (`all`, `shared`, `restaurant`, or `cafe`).
 *
 * @param {Object} item
 * @param {'all' | 'shared' | 'restaurant' | 'cafe'} [scope='all']
 * @returns {Array<{ menuId: string, menuName: string, categoryId: string, category: string, subcategoryId: string | null, subcategory: string }>}
 */
export function getItemPlacementsForScope(item, scope = 'all') {
  if (!item || typeof item !== 'object') {
    return []
  }

  if (scope !== 'all' && scope !== 'shared') {
    const single = getItemMenuMembership(item, scope)
    if (!single) {
      return []
    }
    const menuDef = MENU_MAP.get(scope)
    return [
      {
        ...single,
        menuName: menuDef ? menuDef.name : scope,
      },
    ]
  }

  const placements = []
  const seenMenus = new Set()

  for (const menuDef of MENU_DEFINITIONS) {
    const membership = getItemMenuMembership(item, menuDef.id)
    if (membership) {
      placements.push({
        ...membership,
        menuName: menuDef.name,
      })
      seenMenus.add(menuDef.id)
    }
  }

  if (item.menuMemberships && typeof item.menuMemberships === 'object' && !Array.isArray(item.menuMemberships)) {
    for (const menuId of Object.keys(item.menuMemberships)) {
      if (seenMenus.has(menuId)) {
        continue
      }
      const membership = getItemMenuMembership(item, menuId)
      if (membership) {
        placements.push({
          ...membership,
          menuName: menuId,
        })
      }
    }
  }

  if (placements.length === 0 && (item.categoryId || item.category)) {
    placements.push({
      menuId: 'custom',
      menuName: 'Custom',
      categoryId: item.categoryId || 'uncategorized',
      category: item.category || 'Uncategorized',
      subcategoryId: item.subcategoryId || null,
      subcategory: item.subcategory || '',
    })
  }

  return placements
}

/**
 * Returns unique central catalog items matching a management scope
 * (`all`, `restaurant`, `cafe`, or `shared`), preserving default catalog order
 * and deduplicating by `item.id`.
 *
 * @param {Array<Object>} items
 * @param {'all' | 'shared' | 'restaurant' | 'cafe'} [scope='all']
 * @returns {Array<Object>}
 */
export function getCatalogItemsForScope(items, scope = 'all') {
  if (!Array.isArray(items) || items.length === 0) {
    return []
  }

  const seenIds = new Set()
  const scoped = []

  for (const item of items) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string') {
      continue
    }
    const id = item.id.trim()
    if (!id || seenIds.has(id)) {
      continue
    }

    if (scope === 'shared') {
      if (getSharedMenuIds(item).length <= 1) {
        continue
      }
    } else if (scope !== 'all') {
      if (!getItemMenuMembership(item, scope)) {
        continue
      }
    }

    seenIds.add(id)
    scoped.push(item)
  }

  return scoped
}

function getOrderedCatalogCategoryIds(countsByCategory, scope) {
  if (scope !== 'all' && scope !== 'shared') {
    const menuDef = MENU_MAP.get(scope)
    const ordered = []
    const seen = new Set()
    if (menuDef) {
      for (const catDef of menuDef.categories) {
        if (countsByCategory.has(catDef.id)) {
          ordered.push({ id: catDef.id, name: catDef.name })
          seen.add(catDef.id)
        }
      }
    }
    for (const [id, entry] of countsByCategory.entries()) {
      if (!seen.has(id)) {
        ordered.push({ id, name: entry.name })
      }
    }
    return ordered
  }

  const primary = []
  const trailing = []
  const seen = new Set()

  for (const menuDef of MENU_DEFINITIONS) {
    for (const catDef of menuDef.categories) {
      if (seen.has(catDef.id) || !countsByCategory.has(catDef.id)) {
        continue
      }
      seen.add(catDef.id)
      if (catDef.id === 'desserts' || catDef.id === 'drinks') {
        trailing.push({ id: catDef.id, name: catDef.name })
      } else {
        primary.push({ id: catDef.id, name: catDef.name })
      }
    }
  }

  // Keep Desserts before Drinks at the end of combined catalog lists
  trailing.sort((a, b) => {
    if (a.id === b.id) {
      return 0
    }
    return a.id === 'desserts' ? -1 : 1
  })

  const custom = []
  for (const [id, entry] of countsByCategory.entries()) {
    if (!seen.has(id)) {
      custom.push({ id, name: entry.name })
    }
  }

  return [...primary, ...trailing, ...custom]
}

/**
 * Extracts ordered category summaries for Manage Menu across `all`, `restaurant`,
 * `cafe`, or `shared` scopes, using per-menu memberships and deduplicating
 * shared item IDs so each dish is counted once per category.
 *
 * @param {Array<Object>} items
 * @param {'all' | 'shared' | 'restaurant' | 'cafe'} [scope='all']
 * @returns {Array<{ id: string, name: string, order: number, totalCount: number, availableCount: number }>}
 */
export function extractCatalogCategories(items, scope = 'all') {
  if (scope !== 'all' && scope !== 'shared') {
    return extractMenuCategories(items, scope)
  }

  const scopedItems = getCatalogItemsForScope(items, scope)
  if (scopedItems.length === 0) {
    return []
  }

  const countsByCategory = new Map()
  for (const item of scopedItems) {
    const placements = getItemPlacementsForScope(item, scope)
    for (const placement of placements) {
      const catId = placement.categoryId || 'uncategorized'
      const catName = placement.category || 'Uncategorized'
      let bucket = countsByCategory.get(catId)
      if (!bucket) {
        bucket = {
          id: catId,
          name: catName,
          totalIds: new Set(),
          availableIds: new Set(),
        }
        countsByCategory.set(catId, bucket)
      }
      bucket.totalIds.add(item.id)
      if (item.available) {
        bucket.availableIds.add(item.id)
      }
    }
  }

  const orderedDefs = getOrderedCatalogCategoryIds(countsByCategory, scope)
  return orderedDefs.map((def, index) => {
    const bucket = countsByCategory.get(def.id)
    return {
      id: def.id,
      name: def.name,
      order: index,
      totalCount: bucket.totalIds.size,
      availableCount: bucket.availableIds.size,
    }
  })
}

/**
 * Extracts contextual subcategory summaries for selected categories in Manage Menu,
 * respecting per-menu memberships and deduplicating shared item IDs.
 *
 * @param {Array<Object>} items
 * @param {'all' | 'shared' | 'restaurant' | 'cafe'} [scope='all']
 * @param {string | Array<string>} categoryIdOrIds
 * @returns {Array<{ id: string, name: string, categoryId: string, categoryName: string, order: number, totalCount: number, availableCount: number }>}
 */
export function extractCatalogSubcategories(items, scope = 'all', categoryIdOrIds = []) {
  if (scope !== 'all' && scope !== 'shared') {
    return extractMenuSubcategories(items, scope, categoryIdOrIds)
  }

  const selectedCategoryIds = normalizeSelectionIds(categoryIdOrIds)
  if (!Array.isArray(items) || items.length === 0 || selectedCategoryIds.length === 0) {
    return []
  }

  const selectedCategorySet = new Set(selectedCategoryIds)
  const scopedItems = getCatalogItemsForScope(items, scope)
  if (scopedItems.length === 0) {
    return []
  }

  const countsByCategory = new Map()
  for (const item of scopedItems) {
    const placements = getItemPlacementsForScope(item, scope)
    for (const placement of placements) {
      if (!placement.subcategoryId || !selectedCategorySet.has(placement.categoryId)) {
        continue
      }
      const catId = placement.categoryId
      if (!countsByCategory.has(catId)) {
        countsByCategory.set(catId, new Map())
      }
      const subMap = countsByCategory.get(catId)
      let bucket = subMap.get(placement.subcategoryId)
      if (!bucket) {
        bucket = {
          id: placement.subcategoryId,
          name: placement.subcategory || placement.subcategoryId,
          categoryId: catId,
          categoryName: placement.category || catId,
          menuNames: new Set(),
          totalIds: new Set(),
          availableIds: new Set(),
        }
        subMap.set(placement.subcategoryId, bucket)
      }
      if (placement.menuName) {
        bucket.menuNames.add(placement.menuName)
      }
      bucket.totalIds.add(item.id)
      if (item.available) {
        bucket.availableIds.add(item.id)
      }
    }
  }

  const orderedCategories = extractCatalogCategories(scopedItems, scope).filter((cat) =>
    countsByCategory.has(cat.id),
  )

  const ordered = []
  const seenCategoryIds = new Set()

  function appendCategory(catId, catName) {
    const subMap = countsByCategory.get(catId)
    if (!subMap || subMap.size === 0) {
      return
    }

    const catEntries = []
    const seenSubs = new Set()

    for (const menuDef of MENU_DEFINITIONS) {
      const catDef = CATEGORY_LOOKUP.get(menuDef.id)?.get(catId)
      if (!catDef || !Array.isArray(catDef.subcategories)) {
        continue
      }
      for (const subDef of catDef.subcategories) {
        if (seenSubs.has(subDef.id)) {
          continue
        }
        const bucket = subMap.get(subDef.id)
        if (bucket) {
          catEntries.push({
            id: subDef.id,
            name: subDef.name,
            categoryId: catId,
            categoryName: catName || catDef.name,
            menuNames: bucket.menuNames,
            totalCount: bucket.totalIds.size,
            availableCount: bucket.availableIds.size,
          })
          seenSubs.add(subDef.id)
        }
      }
    }

    for (const [subId, bucket] of subMap.entries()) {
      if (!seenSubs.has(subId)) {
        catEntries.push({
          id: subId,
          name: bucket.name,
          categoryId: catId,
          categoryName: catName || bucket.categoryName,
          menuNames: bucket.menuNames,
          totalCount: bucket.totalIds.size,
          availableCount: bucket.availableIds.size,
        })
      }
    }

    // Disambiguate colliding subcategory labels across menus within the same category (e.g. Desserts)
    const nameFrequency = new Map()
    for (const entry of catEntries) {
      nameFrequency.set(entry.name, (nameFrequency.get(entry.name) || 0) + 1)
    }

    for (const entry of catEntries) {
      let displayName = entry.name
      if (nameFrequency.get(entry.name) > 1 && entry.menuNames.size === 1) {
        const [onlyMenuName] = Array.from(entry.menuNames)
        displayName = `${entry.name} (${onlyMenuName})`
      }
      ordered.push({
        id: entry.id,
        name: displayName,
        categoryId: entry.categoryId,
        categoryName: entry.categoryName,
        order: ordered.length,
        totalCount: entry.totalCount,
        availableCount: entry.availableCount,
      })
    }
  }

  for (const cat of orderedCategories) {
    appendCategory(cat.id, cat.name)
    seenCategoryIds.add(cat.id)
  }

  for (const catId of selectedCategoryIds) {
    if (!seenCategoryIds.has(catId)) {
      appendCategory(catId, null)
    }
  }

  return ordered
}

/**
 * Filters central catalog items for Manage Menu across `all`, `restaurant`,
 * `cafe`, or `shared` scope with per-menu category/subcategory multi-select (OR),
 * dietary (`veg` includes `vegan`), availability, and search query, returning
 * deduplicated central catalog records in default catalog order.
 *
 * @param {Array<Object>} items
 * @param {{ scope?: 'all' | 'shared' | 'restaurant' | 'cafe', categoryId?: string, categoryIds?: Array<string>, subcategoryId?: string, subcategoryIds?: Array<string>, query?: string, dietary?: string, availability?: string }} [filters]
 * @returns {Array<Object>}
 */
export function filterCatalogItems(items, filters = {}) {
  const {
    scope = 'all',
    categoryId = 'all',
    categoryIds,
    subcategoryId = 'all',
    subcategoryIds,
    subcategoryIdsByCategory,
    query = '',
    dietary = 'all',
    availability = 'all',
  } = filters

  const scopedItems = getCatalogItemsForScope(items, scope)
  if (scopedItems.length === 0) {
    return []
  }

  const selectedCategoryIds = normalizeSelectionIds(categoryId, categoryIds)
  const selectedCategorySet =
    selectedCategoryIds.length > 0 ? new Set(selectedCategoryIds) : null
  const selectedSubcategoryIds = normalizeSelectionIds(subcategoryId, subcategoryIds)
  const selectedSubcategorySet =
    selectedSubcategoryIds.length > 0 ? new Set(selectedSubcategoryIds) : null
  const hasScopedSubcategories =
    Boolean(subcategoryIdsByCategory) &&
    typeof subcategoryIdsByCategory === 'object' &&
    !Array.isArray(subcategoryIdsByCategory)
  const normalizedQuery = query.trim().toLowerCase()

  return scopedItems.filter((item) => {
    const placements = getItemPlacementsForScope(item, scope)

    if (selectedCategorySet || selectedSubcategorySet || hasScopedSubcategories) {
      const matchesPlacement = placements.some((placement) => {
        if (selectedCategorySet && !selectedCategorySet.has(placement.categoryId)) {
          return false
        }
        if (hasScopedSubcategories) {
          const catSubs = subcategoryIdsByCategory[placement.categoryId]
          if (
            Array.isArray(catSubs) &&
            catSubs.length > 0 &&
            !catSubs.includes(placement.subcategoryId)
          ) {
            return false
          }
          return true
        }
        if (
          selectedSubcategorySet &&
          !selectedSubcategorySet.has(placement.subcategoryId)
        ) {
          return false
        }
        return true
      })
      if (!matchesPlacement) {
        return false
      }
    }

    if (availability === 'available' && !item.available) {
      return false
    }
    if (availability === 'unavailable' && item.available) {
      return false
    }

    if (!matchesDietaryFilter(item, dietary)) {
      return false
    }

    if (normalizedQuery) {
      const parts = [
        item.id,
        item.sku,
        item.name,
        item.category,
        item.kitchenStation,
        item.portion,
        item.description,
        item.dietary,
      ]
      for (const placement of placements) {
        parts.push(placement.menuName, placement.category, placement.subcategory)
      }
      if (!parts.filter(Boolean).join(' ').toLowerCase().includes(normalizedQuery)) {
        return false
      }
    }

    return true
  })
}

/**
 * Extracts contextual dietary filter options for Manage Menu within the active
 * scope, categories, and subcategories (deduplicated by `item.id`).
 *
 * @param {Array<Object>} items
 * @param {{ scope?: 'all' | 'shared' | 'restaurant' | 'cafe', categoryId?: string, categoryIds?: Array<string>, subcategoryId?: string, subcategoryIds?: Array<string> }} [scopeOptions]
 * @returns {Array<{ id: string, label: string, description?: string, count: number }>}
 */
export function extractCatalogDietaryOptions(items, scopeOptions = {}) {
  if (!Array.isArray(items)) {
    return [{ id: 'all', label: 'All Dietary', count: 0 }]
  }

  const {
    scope = 'all',
    categoryId = 'all',
    categoryIds,
    subcategoryId = 'all',
    subcategoryIds,
    subcategoryIdsByCategory,
  } = scopeOptions

  const scoped = filterCatalogItems(items, {
    scope,
    categoryId,
    categoryIds,
    subcategoryId,
    subcategoryIds,
    subcategoryIdsByCategory,
  })

  return buildDietaryOptionsFromItems(scoped)
}

/**
 * Deterministically sorts an array of menu items by catalog default, name, or price.
 *
 * @param {Array<Object>} items
 * @param {'default' | 'name-asc' | 'name-desc' | 'price-asc' | 'price-desc'} [sortBy='default']
 * @returns {Array<Object>}
 */
export function sortMenuItems(items, sortBy = 'default') {
  if (!Array.isArray(items) || items.length <= 1 || !sortBy || sortBy === 'default') {
    return Array.isArray(items) ? [...items] : []
  }

  const indexed = items.map((item, index) => ({ item, index }))
  indexed.sort((a, b) => {
    let cmp = 0
    if (sortBy === 'name-asc') {
      cmp = (a.item.name || '').localeCompare(b.item.name || '', 'en', { sensitivity: 'base' })
    } else if (sortBy === 'name-desc') {
      cmp = (b.item.name || '').localeCompare(a.item.name || '', 'en', { sensitivity: 'base' })
    } else if (sortBy === 'price-asc') {
      cmp = a.item.price - b.item.price
      if (cmp === 0) {
        cmp = (a.item.name || '').localeCompare(b.item.name || '', 'en', { sensitivity: 'base' })
      }
    } else if (sortBy === 'price-desc') {
      cmp = b.item.price - a.item.price
      if (cmp === 0) {
        cmp = (a.item.name || '').localeCompare(b.item.name || '', 'en', { sensitivity: 'base' })
      }
    }
    return cmp !== 0 ? cmp : a.index - b.index
  })

  return indexed.map((entry) => entry.item)
}

/**
 * Groups menu items by data-driven category order and subcategory order for a menu,
 * sorting items within each subcategory/category group according to `sortBy`.
 *
 * @param {Array<Object>} items
 * @param {string} [menuId=DEFAULT_MENU_ID]
 * @param {{ sortBy?: string }} [options]
 * @returns {Array<{ id: string, name: string, order: number, totalCount: number, availableCount: number, items: Array<Object>, subcategories: Array<{ id: string, name: string, order: number, items: Array<Object> }> }>}
 */
export function groupMenuItemsByCategory(items, menuId = DEFAULT_MENU_ID, options = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    return []
  }

  const { sortBy = 'default' } = options
  const scopedItems = getMenuItemsForMenu(items, menuId)
  if (scopedItems.length === 0) {
    return []
  }

  const menuDef = MENU_MAP.get(menuId)
  const categoryBuckets = new Map()

  for (const item of scopedItems) {
    const catId = item.categoryId || 'uncategorized'
    if (!categoryBuckets.has(catId)) {
      categoryBuckets.set(catId, [])
    }
    categoryBuckets.get(catId).push(item)
  }

  function buildCategoryGroup(catId, catName, order, bucketItems, categoryDef) {
    const subBuckets = new Map()
    for (const item of bucketItems) {
      const subId = item.subcategoryId || '_other'
      if (!subBuckets.has(subId)) {
        subBuckets.set(subId, [])
      }
      subBuckets.get(subId).push(item)
    }

    const orderedSubcategories = []
    const seenSubs = new Set()

    if (categoryDef && Array.isArray(categoryDef.subcategories)) {
      for (const subDef of categoryDef.subcategories) {
        const subItems = subBuckets.get(subDef.id)
        if (subItems && subItems.length > 0) {
          orderedSubcategories.push({
            id: subDef.id,
            name: subDef.name,
            order: subDef.order,
            items: sortMenuItems(subItems, sortBy),
          })
          seenSubs.add(subDef.id)
        }
      }
    }

    for (const [subId, subItems] of subBuckets.entries()) {
      if (!seenSubs.has(subId)) {
        orderedSubcategories.push({
          id: subId,
          name: subId === '_other' ? 'Other' : subItems[0]?.subcategory || subId,
          order: orderedSubcategories.length,
          items: sortMenuItems(subItems, sortBy),
        })
      }
    }

    const flattenedItems = orderedSubcategories.flatMap((sub) => sub.items)
    const availableCount = flattenedItems.filter((item) => item.available).length

    return {
      id: catId,
      name: catName,
      order,
      totalCount: flattenedItems.length,
      availableCount,
      items: flattenedItems,
      subcategories: orderedSubcategories,
    }
  }

  const groups = []
  const seenCategories = new Set()

  if (menuDef) {
    for (const catDef of menuDef.categories) {
      const bucket = categoryBuckets.get(catDef.id)
      if (bucket && bucket.length > 0) {
        groups.push(
          buildCategoryGroup(catDef.id, catDef.name, catDef.order, bucket, catDef),
        )
        seenCategories.add(catDef.id)
      }
    }
  }

  for (const [catId, bucket] of categoryBuckets.entries()) {
    if (!seenCategories.has(catId)) {
      groups.push(
        buildCategoryGroup(
          catId,
          bucket[0]?.category || 'Uncategorized',
          groups.length,
          bucket,
          null,
        ),
      )
    }
  }

  return groups
}

/**
 * Returns the ordered taxonomy menu IDs that an item currently belongs to.
 *
 * @param {Object} item
 * @returns {Array<string>}
 */
export function getSharedMenuIds(item) {
  if (!item || typeof item !== 'object') {
    return []
  }
  const memberships = item.menuMemberships
  if (!memberships || typeof memberships !== 'object' || Array.isArray(memberships)) {
    return []
  }

  const orderedIds = []
  const seen = new Set()
  for (const menuDef of MENU_DEFINITIONS) {
    const placement = memberships[menuDef.id]
    if (placement && typeof placement === 'object' && typeof placement.categoryId === 'string' && placement.categoryId.trim()) {
      orderedIds.push(menuDef.id)
      seen.add(menuDef.id)
    }
  }
  for (const [menuId, placement] of Object.entries(memberships)) {
    if (!seen.has(menuId) && placement && typeof placement === 'object' && typeof placement.categoryId === 'string' && placement.categoryId.trim()) {
      orderedIds.push(menuId)
    }
  }
  return orderedIds
}

/**
 * Returns `true` when an item belongs to more than one menu (shared record).
 *
 * @param {Object} item
 * @returns {boolean}
 */
export function isSharedMenuItem(item) {
  return getSharedMenuIds(item).length > 1
}

/**
 * Validates `menuMemberships` for new or edited items strictly against `menuTaxonomy.json`.
 * Requires at least one valid menu placement, a valid category for each selected menu,
 * and a valid subcategory for categories that define subcategories.
 *
 * @param {unknown} memberships
 * @returns {{ valid: boolean, normalizedMemberships: Object, errors: Record<string, string>, error: string }}
 */
export function validateMenuItemTaxonomyMemberships(memberships) {
  const errors = {}

  if (!memberships || typeof memberships !== 'object' || Array.isArray(memberships)) {
    const msg = 'Assign the item to at least one menu (Restaurant or Café).'
    errors.menuMemberships = msg
    return { valid: false, normalizedMemberships: {}, errors, error: msg }
  }

  const entries = Object.entries(memberships)
  if (entries.length === 0) {
    const msg = 'Assign the item to at least one menu (Restaurant or Café).'
    errors.menuMemberships = msg
    return { valid: false, normalizedMemberships: {}, errors, error: msg }
  }

  const validatedByMenu = new Map()

  for (const [rawMenuId, placement] of entries) {
    const menuId = typeof rawMenuId === 'string' ? rawMenuId.trim() : ''
    const menuDef = MENU_MAP.get(menuId)
    if (!menuDef) {
      const msg = `Menu "${rawMenuId}" does not exist in the catalog taxonomy.`
      errors.menuMemberships = msg
      return { valid: false, normalizedMemberships: {}, errors, error: msg }
    }

    if (!placement || typeof placement !== 'object' || Array.isArray(placement)) {
      const msg = `Select a valid category and subcategory for ${menuDef.name}.`
      errors[`${menuId}Category`] = msg
      continue
    }

    const categoryId =
      typeof placement.categoryId === 'string' ? placement.categoryId.trim() : ''
    const categoryDef = categoryId ? CATEGORY_LOOKUP.get(menuId)?.get(categoryId) : null
    if (!categoryDef) {
      errors[`${menuId}Category`] = `Select a valid category for ${menuDef.name}.`
      continue
    }

    const rawSubId =
      typeof placement.subcategoryId === 'string' ? placement.subcategoryId.trim() : ''

    if (categoryDef.subcategories.length > 0) {
      if (!rawSubId || !categoryDef.subcategoryMap.has(rawSubId)) {
        errors[`${menuId}Subcategory`] =
          `Select a valid subcategory for ${menuDef.name} (${categoryDef.name}).`
        continue
      }
      validatedByMenu.set(menuId, {
        categoryId: categoryDef.id,
        subcategoryId: rawSubId,
      })
    } else {
      if (rawSubId) {
        errors[`${menuId}Subcategory`] =
          `Category "${categoryDef.name}" in ${menuDef.name} does not support subcategory "${rawSubId}".`
        continue
      }
      validatedByMenu.set(menuId, {
        categoryId: categoryDef.id,
      })
    }
  }

  if (Object.keys(errors).length > 0) {
    const firstError = Object.values(errors)[0]
    return { valid: false, normalizedMemberships: {}, errors, error: firstError }
  }

  if (validatedByMenu.size === 0) {
    const msg = 'Assign the item to at least one menu (Restaurant or Café).'
    errors.menuMemberships = msg
    return { valid: false, normalizedMemberships: {}, errors, error: msg }
  }

  const normalizedMemberships = {}
  for (const menuDef of MENU_DEFINITIONS) {
    if (validatedByMenu.has(menuDef.id)) {
      normalizedMemberships[menuDef.id] = validatedByMenu.get(menuDef.id)
    }
  }

  return {
    valid: true,
    normalizedMemberships,
    errors: {},
    error: '',
  }
}

function parseCrudInrPrice(rawPrice) {
  if (rawPrice === null || rawPrice === undefined) {
    return { valid: false, value: null, error: 'Price in INR is required.' }
  }

  if (typeof rawPrice === 'number') {
    if (!Number.isFinite(rawPrice)) {
      return { valid: false, value: null, error: 'Enter a valid finite price in INR.' }
    }
    if (rawPrice < 0) {
      return { valid: false, value: null, error: 'Price in INR must be ₹0 or greater.' }
    }
    if (Number(rawPrice.toFixed(2)) !== rawPrice) {
      return { valid: false, value: null, error: 'Price in INR can have at most 2 decimal places.' }
    }
    return { valid: true, value: rawPrice === 0 ? 0 : rawPrice, error: '' }
  }

  if (typeof rawPrice === 'string') {
    const trimmed = rawPrice.trim()
    if (!trimmed) {
      return { valid: false, value: null, error: 'Price in INR is required.' }
    }
    if (/^-/.test(trimmed)) {
      return { valid: false, value: null, error: 'Price in INR must be ₹0 or greater.' }
    }
    if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
      return { valid: false, value: null, error: 'Enter a valid numeric price in INR.' }
    }
    if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
      return { valid: false, value: null, error: 'Price in INR can have at most 2 decimal places.' }
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed) || parsed < 0) {
      return { valid: false, value: null, error: 'Enter a valid finite price in INR.' }
    }
    return { valid: true, value: parsed === 0 ? 0 : parsed, error: '' }
  }

  return { valid: false, value: null, error: 'Enter a valid numeric price in INR.' }
}

function parseCrudPrepTime(rawPrep) {
  if (rawPrep === null || rawPrep === undefined) {
    return { valid: true, value: null, error: '' }
  }
  if (typeof rawPrep === 'string') {
    const trimmed = rawPrep.trim()
    if (!trimmed) {
      return { valid: true, value: null, error: '' }
    }
    if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
      return { valid: false, value: null, error: 'Prep time must be 0 or more minutes.' }
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed) || parsed < 0) {
      return { valid: false, value: null, error: 'Prep time must be 0 or more minutes.' }
    }
    return { valid: true, value: parsed === 0 ? 0 : parsed, error: '' }
  }
  if (typeof rawPrep === 'number') {
    if (!Number.isFinite(rawPrep) || rawPrep < 0) {
      return { valid: false, value: null, error: 'Prep time must be 0 or more minutes.' }
    }
    return { valid: true, value: rawPrep === 0 ? 0 : rawPrep, error: '' }
  }
  return { valid: false, value: null, error: 'Prep time must be 0 or more minutes.' }
}

/**
 * Validates all fields for creating or editing a menu item.
 *
 * @param {Object} input
 * @returns {{ valid: boolean, errors: Record<string, string>, error: string, normalizedDraft: Object | null }}
 */
export function validateMenuItemInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      valid: false,
      errors: { form: 'Menu item details are required.' },
      error: 'Menu item details are required.',
      normalizedDraft: null,
    }
  }

  const errors = {}

  const cleanName = typeof input.name === 'string' ? input.name.trim() : ''
  if (!cleanName) {
    errors.name = 'Dish or beverage name is required.'
  }

  const priceCheck = parseCrudInrPrice(input.price)
  if (!priceCheck.valid) {
    errors.price = priceCheck.error
  }

  const rawDietary =
    typeof input.dietary === 'string' ? input.dietary.trim().toLowerCase() : ''
  if (!VALID_DIETARY_SET.has(rawDietary)) {
    errors.dietary = 'Select a dietary classification (Veg, Vegan, or Non-Veg).'
  }

  const rawTags = normalizeTagList(input.dietaryTags)
  if (
    VALID_DIETARY_SET.has(rawDietary) &&
    input.dietaryTags !== undefined &&
    hasDietaryContradiction(rawDietary, rawTags)
  ) {
    errors.dietary = 'Dietary tags cannot contradict the selected dietary classification.'
  }

  const prepCheck = parseCrudPrepTime(input.prepTimeMins)
  if (!prepCheck.valid) {
    errors.prepTimeMins = prepCheck.error
  }

  const membershipCheck = validateMenuItemTaxonomyMemberships(input.menuMemberships)
  if (!membershipCheck.valid) {
    Object.assign(errors, membershipCheck.errors)
  }

  if (Object.keys(errors).length > 0) {
    return {
      valid: false,
      errors,
      error: Object.values(errors)[0],
      normalizedDraft: null,
    }
  }

  const nonDietaryTags = rawTags.filter((tag) => !DIETARY_CLASSIFICATION_TAGS.has(tag))
  const dietaryTags = [rawDietary, ...nonDietaryTags]

  const primaryCategory = derivePrimaryCategoryFields(
    membershipCheck.normalizedMemberships,
    'uncategorized',
    'Uncategorized',
  )

  return {
    valid: true,
    errors: {},
    error: '',
    normalizedDraft: {
      sku: typeof input.sku === 'string' ? input.sku.trim() : '',
      name: cleanName,
      categoryId: primaryCategory.categoryId,
      category: primaryCategory.category,
      price: priceCheck.value,
      currency: 'INR',
      dietary: rawDietary,
      dietaryTags,
      available: typeof input.available === 'boolean' ? input.available : true,
      prepTimeMins: prepCheck.value,
      portion: typeof input.portion === 'string' ? input.portion.trim() : '',
      kitchenStation: typeof input.kitchenStation === 'string' ? input.kitchenStation.trim() : '',
      spiceLevel: typeof input.spiceLevel === 'string' ? input.spiceLevel.trim() : '',
      description: typeof input.description === 'string' ? input.description.trim() : '',
      menuMemberships: membershipCheck.normalizedMemberships,
    },
  }
}

/**
 * Generates a stable, unique custom menu item ID that never collides with
 * existing catalog records or seed/manifest IDs.
 *
 * @param {string} name
 * @param {Array<Object>} [existingItems=[]]
 * @param {Object} [menuMemberships={}]
 * @returns {string}
 */
export function generateUniqueMenuItemId(name, existingItems = [], menuMemberships = {}) {
  const takenIds = new Set(SEED_BY_ID.keys())
  if (Array.isArray(existingItems)) {
    for (const item of existingItems) {
      if (item && typeof item.id === 'string' && item.id.trim()) {
        takenIds.add(item.id.trim())
      }
    }
  }

  const menuKeys =
    menuMemberships && typeof menuMemberships === 'object'
      ? Object.keys(menuMemberships).filter((k) => MENU_MAP.has(k))
      : []
  let scopePrefix = 'item'
  if (menuKeys.length > 1) {
    scopePrefix = 'shared'
  } else if (menuKeys[0] === 'restaurant') {
    scopePrefix = 'rest'
  } else if (menuKeys[0] === 'cafe') {
    scopePrefix = 'cafe'
  }

  const slug = (typeof name === 'string' ? name : '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'dish'

  const base = `custom-${scopePrefix}-${slug}`
  let counter = 1
  let candidate = `${base}-${counter}`
  while (takenIds.has(candidate)) {
    counter += 1
    candidate = `${base}-${counter}`
  }
  return candidate
}

/**
 * Creates a new validated menu item, preserves existing custom records,
 * and persists atomically via `saveMenuItems`.
 *
 * @param {Object} input
 * @param {Array<Object>} [currentItems]
 * @param {{ permissionAdapter?: Object }} [options]
 * @returns {{ ok: boolean, items: Array<Object>, item: Object | null, error?: string, fieldErrors?: Record<string, string> }}
 */
export function createMenuItem(input, currentItems = getMenuItems(), options = {}) {
  const baseItems = Array.isArray(currentItems) ? currentItems : []
  const perm = guardOrderPermission(
    options?.permissionAdapter,
    ORDERS_PERMISSIONS.MANAGE_MENU,
    'create menu items',
  )
  if (!perm.ok) {
    return {
      ok: false,
      items: baseItems,
      item: null,
      error: perm.error,
      fieldErrors: {},
    }
  }
  const validation = validateMenuItemInput(input)
  if (!validation.valid) {
    return {
      ok: false,
      items: baseItems,
      item: null,
      error: validation.error,
      fieldErrors: validation.errors,
    }
  }

  let nextId = ''
  if (typeof input?.id === 'string' && input.id.trim()) {
    nextId = input.id.trim()
    if (baseItems.some((entry) => entry && entry.id === nextId)) {
      return {
        ok: false,
        items: baseItems,
        item: null,
        error: `Menu item ID "${nextId}" already exists.`,
        fieldErrors: { id: `Menu item ID "${nextId}" already exists.` },
      }
    }
  } else {
    nextId = generateUniqueMenuItemId(
      validation.normalizedDraft.name,
      baseItems,
      validation.normalizedDraft.menuMemberships,
    )
  }

  const newItem = {
    id: nextId,
    ...validation.normalizedDraft,
  }

  const nextItems = [...baseItems, newItem]
  const saveResult = saveMenuItems(nextItems)
  if (!saveResult.ok) {
    return {
      ok: false,
      items: baseItems,
      item: null,
      error: saveResult.error || 'Failed to save new menu item.',
    }
  }

  const savedItem = saveResult.items.find((entry) => entry.id === nextId) || newItem
  return {
    ok: true,
    items: saveResult.items,
    item: savedItem,
  }
}

/**
 * Updates an existing menu item in-place (preserving its stable `id` and non-form
 * metadata such as `image`/`imageAlt`), validates taxonomy & dietary rules,
 * and persists atomically via `saveMenuItems`.
 *
 * @param {string} itemId
 * @param {Object} updates
 * @param {Array<Object>} [currentItems]
 * @param {{ permissionAdapter?: Object }} [options]
 * @returns {{ ok: boolean, items: Array<Object>, item: Object | null, error?: string, fieldErrors?: Record<string, string> }}
 */
export function updateMenuItem(itemId, updates, currentItems = getMenuItems(), options = {}) {
  const baseItems = Array.isArray(currentItems) ? currentItems : []
  const perm = guardOrderPermission(
    options?.permissionAdapter,
    ORDERS_PERMISSIONS.MANAGE_MENU,
    'update menu items',
  )
  if (!perm.ok) {
    return {
      ok: false,
      items: baseItems,
      item: null,
      error: perm.error,
      fieldErrors: {},
    }
  }
  const targetId = typeof itemId === 'string' ? itemId.trim() : ''
  const targetIndex = baseItems.findIndex((entry) => entry && entry.id === targetId)

  if (targetIndex === -1) {
    return {
      ok: false,
      items: baseItems,
      item: null,
      error: 'Menu item could not be found in the catalog.',
    }
  }

  const existingItem = baseItems[targetIndex]
  const patch = updates && typeof updates === 'object' && !Array.isArray(updates) ? updates : {}

  // When changing `dietary` without explicitly supplying `dietaryTags`, strip
  // previous classification tags so old tags never contradict the new selection.
  let resolvedDietaryTags = patch.dietaryTags
  if (resolvedDietaryTags === undefined && patch.dietary !== undefined) {
    const existingNonClassification = normalizeTagList(existingItem.dietaryTags).filter(
      (tag) => !DIETARY_CLASSIFICATION_TAGS.has(tag),
    )
    resolvedDietaryTags = existingNonClassification
  }

  const candidate = {
    ...existingItem,
    ...patch,
    id: existingItem.id,
    dietaryTags:
      resolvedDietaryTags !== undefined ? resolvedDietaryTags : existingItem.dietaryTags,
  }

  const validation = validateMenuItemInput(candidate)
  if (!validation.valid) {
    return {
      ok: false,
      items: baseItems,
      item: null,
      error: validation.error,
      fieldErrors: validation.errors,
    }
  }

  const updatedItem = {
    ...existingItem,
    ...validation.normalizedDraft,
    id: existingItem.id,
  }

  const nextItems = baseItems.map((entry, idx) => (idx === targetIndex ? updatedItem : entry))
  const saveResult = saveMenuItems(nextItems)
  if (!saveResult.ok) {
    return {
      ok: false,
      items: baseItems,
      item: null,
      error: saveResult.error || 'Failed to save menu item changes.',
    }
  }

  const savedItem = saveResult.items.find((entry) => entry.id === existingItem.id) || updatedItem
  return {
    ok: true,
    items: saveResult.items,
    item: savedItem,
  }
}

/**
 * Toggles or sets an item's service availability (`available`) and persists
 * immediately via `saveMenuItems`, preserving existing custom records.
 *
 * @param {string} itemId
 * @param {boolean} [nextAvailable]
 * @param {Array<Object>} [currentItems]
 * @param {{ permissionAdapter?: Object }} [options]
 * @returns {{ ok: boolean, items: Array<Object>, item: Object | null, error?: string }}
 */
export function toggleMenuItemAvailability(
  itemId,
  nextAvailable,
  currentItems = getMenuItems(),
  options = {},
) {
  const baseItems = Array.isArray(currentItems) ? currentItems : []
  const perm = guardOrderPermission(
    options?.permissionAdapter,
    ORDERS_PERMISSIONS.MANAGE_MENU,
    'toggle menu item availability',
  )
  if (!perm.ok) {
    return {
      ok: false,
      items: baseItems,
      item: null,
      error: perm.error,
    }
  }
  const targetId = typeof itemId === 'string' ? itemId.trim() : ''
  const targetIndex = baseItems.findIndex((entry) => entry && entry.id === targetId)

  if (targetIndex === -1) {
    return {
      ok: false,
      items: baseItems,
      item: null,
      error: 'Menu item could not be found in the catalog.',
    }
  }

  const existingItem = baseItems[targetIndex]
  const resolvedAvailable =
    typeof nextAvailable === 'boolean' ? nextAvailable : !existingItem.available

  const nextItems = baseItems.map((entry, idx) =>
    idx === targetIndex ? { ...entry, available: resolvedAvailable } : entry,
  )
  const saveResult = saveMenuItems(nextItems)
  if (!saveResult.ok) {
    return {
      ok: false,
      items: baseItems,
      item: null,
      error: saveResult.error || 'Failed to update item availability.',
    }
  }

  const savedItem = saveResult.items.find((entry) => entry.id === targetId) || null
  return {
    ok: true,
    items: saveResult.items,
    item: savedItem,
  }
}

/**
 * Deletes an item from the central catalog (affecting all menus it belongs to)
 * and persists atomically via `saveMenuItems`. Deleting the final item persists `[]`
 * without re-seeding.
 *
 * @param {string} itemId
 * @param {Array<Object>} [currentItems]
 * @param {{ permissionAdapter?: Object }} [options]
 * @returns {{ ok: boolean, items: Array<Object>, deletedItem: Object | null, error?: string }}
 */
export function deleteMenuItem(itemId, currentItems = getMenuItems(), options = {}) {
  const baseItems = Array.isArray(currentItems) ? currentItems : []
  const perm = guardOrderPermission(
    options?.permissionAdapter,
    ORDERS_PERMISSIONS.MANAGE_MENU,
    'delete menu items',
  )
  if (!perm.ok) {
    return {
      ok: false,
      items: baseItems,
      deletedItem: null,
      error: perm.error,
    }
  }
  const targetId = typeof itemId === 'string' ? itemId.trim() : ''
  const targetItem = baseItems.find((entry) => entry && entry.id === targetId)

  if (!targetItem) {
    return {
      ok: false,
      items: baseItems,
      deletedItem: null,
      error: 'Menu item could not be found in the catalog.',
    }
  }

  const nextItems = baseItems.filter((entry) => entry && entry.id !== targetId)
  const saveResult = saveMenuItems(nextItems)
  if (!saveResult.ok) {
    return {
      ok: false,
      items: baseItems,
      deletedItem: null,
      error: saveResult.error || 'Failed to delete menu item.',
    }
  }

  return {
    ok: true,
    items: saveResult.items,
    deletedItem: targetItem,
  }
}
