import { getSharedMenuIds } from './ordersService.js'

/**
 * Separate LocalStorage key for the Orders Module shared cart.
 * Deliberately decoupled from `hrc_menu_items` and `hrc_menu_catalog_meta`.
 */
export const CART_STORAGE_KEYS = Object.freeze({
  CART: 'hrc_orders_cart',
})

export const CART_SCHEMA_VERSION = 1
export const MAX_CART_ITEM_QUANTITY = 999
export const MAX_CART_ITEM_NOTE_LENGTH = 160

/**
 * Converts an INR amount to integer paise for exact money math.
 *
 * @param {number} amount
 * @returns {number}
 */
export function toPaise(amount) {
  const numeric = Number(amount)
  if (!Number.isFinite(numeric)) {
    return 0
  }
  const rounded = Math.round(numeric * 100)
  return rounded === 0 ? 0 : rounded
}

/**
 * Converts integer paise back to INR with two-decimal precision.
 *
 * @param {number} paise
 * @returns {number}
 */
export function fromPaise(paise) {
  const numeric = Number(paise)
  if (!Number.isFinite(numeric)) {
    return 0
  }
  const rounded = Math.round(numeric) / 100
  return rounded === 0 ? 0 : rounded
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

function roundINR(amount) {
  return fromPaise(toPaise(amount))
}

function normalizeKitchenNote(rawNote) {
  if (typeof rawNote !== 'string') {
    return ''
  }
  return rawNote.trim().slice(0, MAX_CART_ITEM_NOTE_LENGTH)
}

/**
 * Checks whether a quantity is a valid finite positive integer within cart bounds.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidCartQuantity(value) {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_CART_ITEM_QUANTITY
  )
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isValidCatalogItemForCart(item) {
  return (
    isPlainObject(item) &&
    typeof item.id === 'string' &&
    item.id.trim().length > 0 &&
    typeof item.name === 'string' &&
    item.name.trim().length > 0 &&
    typeof item.price === 'number' &&
    Number.isFinite(item.price) &&
    item.price >= 0
  )
}

function buildItemSnapshot(item) {
  return {
    name: item.name.trim(),
    price: item.price === 0 ? 0 : roundINR(item.price),
    currency:
      typeof item.currency === 'string' && item.currency.trim()
        ? item.currency.trim()
        : 'INR',
    dietary:
      typeof item.dietary === 'string' && item.dietary.trim()
        ? item.dietary.trim()
        : 'unknown',
    portion: typeof item.portion === 'string' ? item.portion.trim() : '',
    kitchenStation:
      typeof item.kitchenStation === 'string' ? item.kitchenStation.trim() : '',
    menuIds: getSharedMenuIds(item),
  }
}

function normalizeSnapshot(rawSnapshot) {
  if (!isPlainObject(rawSnapshot)) {
    return null
  }
  const name = typeof rawSnapshot.name === 'string' ? rawSnapshot.name.trim() : ''
  const price = rawSnapshot.price
  if (!name || typeof price !== 'number' || !Number.isFinite(price) || price < 0) {
    return null
  }
  const rawMenuIds = Array.isArray(rawSnapshot.menuIds)
    ? rawSnapshot.menuIds
        .filter((id) => typeof id === 'string' && id.trim().length > 0)
        .map((id) => id.trim())
    : []

  return {
    name,
    price: price === 0 ? 0 : roundINR(price),
    currency:
      typeof rawSnapshot.currency === 'string' && rawSnapshot.currency.trim()
        ? rawSnapshot.currency.trim()
        : 'INR',
    dietary:
      typeof rawSnapshot.dietary === 'string' && rawSnapshot.dietary.trim()
        ? rawSnapshot.dietary.trim()
        : 'unknown',
    portion: typeof rawSnapshot.portion === 'string' ? rawSnapshot.portion.trim() : '',
    kitchenStation:
      typeof rawSnapshot.kitchenStation === 'string'
        ? rawSnapshot.kitchenStation.trim()
        : '',
    menuIds: Array.from(new Set(rawMenuIds)),
  }
}

function normalizeStoredCartLine(entry) {
  if (!isPlainObject(entry)) {
    return null
  }
  const itemId = typeof entry.itemId === 'string' ? entry.itemId.trim() : ''
  if (!itemId) {
    return null
  }
  if (!isValidCartQuantity(entry.quantity)) {
    return null
  }
  const snapshot = normalizeSnapshot(entry.snapshot)
  if (!snapshot) {
    return null
  }

  const now = new Date().toISOString()
  return {
    itemId,
    quantity: entry.quantity,
    kitchenNote: normalizeKitchenNote(entry.kitchenNote),
    snapshot,
    addedAt:
      typeof entry.addedAt === 'string' && entry.addedAt.trim() ? entry.addedAt : now,
    updatedAt:
      typeof entry.updatedAt === 'string' && entry.updatedAt.trim() ? entry.updatedAt : now,
  }
}

/**
 * Normalizes and deduplicates raw cart entries using the canonical cart line schema,
 * capping merged quantities at `MAX_CART_ITEM_QUANTITY` and skipping malformed entries.
 *
 * @param {Array<unknown>} rawLines
 * @returns {{ items: Array<Object>, skippedInvalidCount: number }}
 */
export function normalizeCartLines(rawLines) {
  if (!Array.isArray(rawLines)) {
    return { items: [], skippedInvalidCount: 0 }
  }

  const deduped = new Map()
  let skippedInvalidCount = 0

  for (const entry of rawLines) {
    const normalized = normalizeStoredCartLine(entry)
    if (!normalized) {
      skippedInvalidCount += 1
      continue
    }
    const existing = deduped.get(normalized.itemId)
    if (existing) {
      const mergedNote =
        existing.kitchenNote && normalized.kitchenNote && existing.kitchenNote !== normalized.kitchenNote
          ? `${existing.kitchenNote}; ${normalized.kitchenNote}`.slice(0, MAX_CART_ITEM_NOTE_LENGTH)
          : normalized.kitchenNote || existing.kitchenNote || ''
      deduped.set(normalized.itemId, {
        ...existing,
        quantity: Math.min(
          MAX_CART_ITEM_QUANTITY,
          existing.quantity + normalized.quantity,
        ),
        kitchenNote: mergedNote,
        snapshot: normalized.snapshot,
        updatedAt: normalized.updatedAt,
      })
    } else {
      deduped.set(normalized.itemId, normalized)
    }
  }

  return {
    items: Array.from(deduped.values()),
    skippedInvalidCount,
  }
}

/**
 * Validates cart line array atomically without writing to LocalStorage.
 * Rejects invalid entries or duplicate `itemId`s.
 *
 * @param {Array<Object>} items
 * @returns {{ ok: boolean, items: Array<Object>, error: string }}
 */
export function validateCartItemsArray(items) {
  if (!Array.isArray(items)) {
    return {
      ok: false,
      items: [],
      error: 'Cart items must be an array.',
    }
  }

  const seenIds = new Set()
  const normalized = []

  for (let index = 0; index < items.length; index += 1) {
    const entry = items[index]
    const clean = normalizeStoredCartLine(entry)
    if (!clean) {
      return {
        ok: false,
        items: [],
        error: `Invalid cart line at index ${index}: valid itemId, integer quantity (1–${MAX_CART_ITEM_QUANTITY}), and item snapshot are required.`,
      }
    }
    if (seenIds.has(clean.itemId)) {
      return {
        ok: false,
        items: [],
        error: `Duplicate cart entry for item "${clean.itemId}" is not allowed.`,
      }
    }
    seenIds.add(clean.itemId)
    normalized.push(clean)
  }

  return {
    ok: true,
    items: normalized,
    error: '',
  }
}

function finalizeCartMutation(nextItems, baseItems, options, fallbackError) {
  if (options?.persist === false) {
    const validation = validateCartItemsArray(nextItems)
    if (!validation.ok) {
      return {
        ok: false,
        items: baseItems,
        error: validation.error || fallbackError,
      }
    }
    return {
      ok: true,
      items: validation.items,
      error: '',
    }
  }
  const saveResult = saveCart(nextItems)
  if (!saveResult.ok) {
    return {
      ok: false,
      items: baseItems,
      error: saveResult.error || fallbackError,
    }
  }
  return {
    ok: true,
    items: saveResult.items,
    error: '',
  }
}
function resolveBaseCart(currentCart) {
  if (Array.isArray(currentCart)) {
    return currentCart
  }
  return loadCart().items
}

/**
 * Loads the persisted shared cart from LocalStorage (`hrc_orders_cart`).
 * Never throws and never overwrites corrupted storage on read.
 *
 * @returns {{ ok: boolean, items: Array<Object>, updatedAt: string | null, error: string, warning: string, corrupted: boolean, skippedInvalidCount: number }}
 */
export function loadCart() {
  const storage = getSafeLocalStorage()
  if (!storage) {
    return {
      ok: false,
      items: [],
      updatedAt: null,
      error: 'LocalStorage is unavailable in this environment.',
      warning: '',
      corrupted: false,
      skippedInvalidCount: 0,
    }
  }

  let raw
  try {
    raw = storage.getItem(CART_STORAGE_KEYS.CART)
  } catch (error) {
    return {
      ok: false,
      items: [],
      updatedAt: null,
      error:
        error instanceof Error
          ? error.message
          : 'Failed to read saved cart from LocalStorage.',
      warning: '',
      corrupted: false,
      skippedInvalidCount: 0,
    }
  }

  if (raw === null || raw === '') {
    return {
      ok: true,
      items: [],
      updatedAt: null,
      error: '',
      warning: '',
      corrupted: false,
      skippedInvalidCount: 0,
    }
  }

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {
      ok: false,
      items: [],
      updatedAt: null,
      error: 'Saved cart data was corrupted and could not be loaded.',
      warning: '',
      corrupted: true,
      skippedInvalidCount: 0,
    }
  }

  let rawLines
  let updatedAt = null
  if (Array.isArray(parsed)) {
    rawLines = parsed
  } else if (isPlainObject(parsed) && Array.isArray(parsed.items)) {
    rawLines = parsed.items
    updatedAt =
      typeof parsed.updatedAt === 'string' && parsed.updatedAt.trim()
        ? parsed.updatedAt
        : null
  } else {
    return {
      ok: false,
      items: [],
      updatedAt: null,
      error: 'Saved cart format was invalid and could not be loaded.',
      warning: '',
      corrupted: true,
      skippedInvalidCount: 0,
    }
  }

  const { items, skippedInvalidCount } = normalizeCartLines(rawLines)
  const warning =
    skippedInvalidCount > 0
      ? `${skippedInvalidCount} invalid cart ${
          skippedInvalidCount === 1 ? 'entry was' : 'entries were'
        } skipped while loading saved cart.`
      : ''

  return {
    ok: true,
    items,
    updatedAt,
    error: '',
    warning,
    corrupted: false,
    skippedInvalidCount,
  }
}

/**
 * Validates and atomically persists the cart array to LocalStorage under `hrc_orders_cart`.
 * Rejects invalid quantities, malformed records, or duplicate `itemId` entries.
 *
 * @param {Array<Object>} items
 * @returns {{ ok: boolean, items: Array<Object>, updatedAt: string | null, error: string }}
 */
export function saveCart(items) {
  const validation = validateCartItemsArray(items)
  if (!validation.ok) {
    return {
      ok: false,
      items: [],
      updatedAt: null,
      error: validation.error,
    }
  }
  const normalized = validation.items

  const storage = getSafeLocalStorage()
  if (!storage) {
    return {
      ok: false,
      items: normalized,
      updatedAt: null,
      error: 'LocalStorage is unavailable in this environment.',
    }
  }

  const updatedAt = new Date().toISOString()
  const payload = {
    version: CART_SCHEMA_VERSION,
    updatedAt,
    items: normalized,
  }

  try {
    storage.setItem(CART_STORAGE_KEYS.CART, JSON.stringify(payload))
    return {
      ok: true,
      items: normalized,
      updatedAt,
      error: '',
    }
  } catch (error) {
    return {
      ok: false,
      items: normalized,
      updatedAt: null,
      error:
        error instanceof Error
          ? error.message
          : 'Failed to save cart to LocalStorage.',
    }
  }
}

/**
 * Adds an available menu item to the shared cart (deduplicating across Restaurant
 * and Café by internal `item.id`) and persists to LocalStorage.
 *
 * @param {Object} item
 * @param {number} [quantity=1]
 * @param {Array<Object>} [currentCart]
 * @returns {{ ok: boolean, items: Array<Object>, line: Object | null, error: string }}
 */
export function addItemToCart(item, quantity = 1, currentCart, options = {}) {
  const baseItems = resolveBaseCart(currentCart)

  if (!isValidCatalogItemForCart(item)) {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: 'Valid menu item details are required to add to cart.',
    }
  }

  const itemId = item.id.trim()
  const itemName = item.name.trim()

  if (item.available !== true) {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: `"${itemName}" is currently unavailable and cannot be added to the cart.`,
    }
  }

  if (!isValidCartQuantity(quantity)) {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: `Quantity must be a whole number between 1 and ${MAX_CART_ITEM_QUANTITY}.`,
    }
  }

  const now = new Date().toISOString()
  const snapshot = buildItemSnapshot(item)
  const existingIndex = baseItems.findIndex(
    (entry) => entry && entry.itemId === itemId,
  )

  let nextItems
  if (existingIndex !== -1) {
    const existing = baseItems[existingIndex]
    const nextQty = existing.quantity + quantity
    if (nextQty > MAX_CART_ITEM_QUANTITY) {
      return {
        ok: false,
        items: baseItems,
        line: null,
        error: `Cannot exceed ${MAX_CART_ITEM_QUANTITY} units of "${itemName}" in the cart.`,
      }
    }
    nextItems = baseItems.map((entry, idx) =>
      idx === existingIndex
        ? {
            ...entry,
            quantity: nextQty,
            snapshot,
            updatedAt: now,
          }
        : entry,
    )
  } else {
    nextItems = [
      ...baseItems,
      {
        itemId,
        quantity,
        kitchenNote: normalizeKitchenNote(options?.kitchenNote),
        snapshot,
        addedAt: now,
        updatedAt: now,
      },
    ]
  }

  const saveResult = finalizeCartMutation(
    nextItems,
    baseItems,
    options,
    'Failed to save cart.',
  )
  if (!saveResult.ok) {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: saveResult.error,
    }
  }

  const savedLine =
    saveResult.items.find((entry) => entry.itemId === itemId) || null
  return {
    ok: true,
    items: saveResult.items,
    line: savedLine,
    error: '',
  }
}

function findCatalogItem(catalogItems, itemId) {
  if (!Array.isArray(catalogItems)) {
    return null
  }
  return catalogItems.find((entry) => entry && entry.id === itemId) || null
}

/**
 * Updates the per-line kitchen preparation note for an existing cart item.
 *
 * @param {string} itemId
 * @param {string} kitchenNote
 * @param {Array<Object>} [currentCart]
 * @param {{ persist?: boolean }} [options]
 * @returns {{ ok: boolean, items: Array<Object>, line: Object | null, error: string }}
 */
export function updateCartItemNote(itemId, kitchenNote, currentCart, options = {}) {
  const baseItems = resolveBaseCart(currentCart)
  const targetId = typeof itemId === 'string' ? itemId.trim() : ''

  if (!targetId) {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: 'Item identifier is required.',
    }
  }

  const existingIndex = baseItems.findIndex(
    (entry) => entry && entry.itemId === targetId,
  )
  if (existingIndex === -1) {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: 'Item was not found in the cart.',
    }
  }

  if (typeof kitchenNote !== 'string') {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: 'Kitchen note must be text.',
    }
  }

  const cleanNote = kitchenNote.trim()
  if (cleanNote.length > MAX_CART_ITEM_NOTE_LENGTH) {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: `Kitchen note must be ${MAX_CART_ITEM_NOTE_LENGTH} characters or fewer.`,
    }
  }

  const now = new Date().toISOString()
  const nextItems = baseItems.map((entry, idx) =>
    idx === existingIndex
      ? {
          ...entry,
          kitchenNote: cleanNote,
          updatedAt: now,
        }
      : entry,
  )

  const saveResult = finalizeCartMutation(
    nextItems,
    baseItems,
    options,
    'Failed to save kitchen note.',
  )
  if (!saveResult.ok) {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: saveResult.error,
    }
  }

  const savedLine =
    saveResult.items.find((entry) => entry.itemId === targetId) || null
  return {
    ok: true,
    items: saveResult.items,
    line: savedLine,
    error: '',
  }
}

/**
 * Sets an explicit positive integer quantity for a cart line and persists immediately.
 * When `options.catalogItems` is provided, increases require the item to remain
 * present and available in the catalog.
 *
 * @param {string} itemId
 * @param {number} quantity
 * @param {Array<Object>} [currentCart]
 * @param {{ catalogItems?: Array<Object> }} [options]
 * @returns {{ ok: boolean, items: Array<Object>, line: Object | null, error: string }}
 */
export function updateCartItemQuantity(itemId, quantity, currentCart, options = {}) {
  const baseItems = resolveBaseCart(currentCart)
  const targetId = typeof itemId === 'string' ? itemId.trim() : ''

  if (!targetId) {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: 'Item identifier is required.',
    }
  }

  const existingIndex = baseItems.findIndex(
    (entry) => entry && entry.itemId === targetId,
  )
  if (existingIndex === -1) {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: 'Item was not found in the cart.',
    }
  }

  if (!isValidCartQuantity(quantity)) {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: `Quantity must be a whole number between 1 and ${MAX_CART_ITEM_QUANTITY}.`,
    }
  }

  const existing = baseItems[existingIndex]
  const catalogItem = options.catalogItems
    ? findCatalogItem(options.catalogItems, targetId)
    : null

  if (quantity > existing.quantity && Array.isArray(options.catalogItems)) {
    if (!catalogItem) {
      return {
        ok: false,
        items: baseItems,
        line: null,
        error: `Cannot increase quantity because "${existing.snapshot.name}" is no longer on the menu.`,
      }
    }
    if (catalogItem.available !== true) {
      return {
        ok: false,
        items: baseItems,
        line: null,
        error: `Cannot increase quantity because "${catalogItem.name}" is currently unavailable.`,
      }
    }
  }

  const now = new Date().toISOString()
  const nextSnapshot =
    catalogItem && isValidCatalogItemForCart(catalogItem)
      ? buildItemSnapshot(catalogItem)
      : existing.snapshot

  const nextItems = baseItems.map((entry, idx) =>
    idx === existingIndex
      ? {
          ...entry,
          quantity,
          snapshot: nextSnapshot,
          updatedAt: now,
        }
      : entry,
  )

  const saveResult = finalizeCartMutation(
    nextItems,
    baseItems,
    options,
    'Failed to update cart quantity.',
  )
  if (!saveResult.ok) {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: saveResult.error,
    }
  }

  const savedLine =
    saveResult.items.find((entry) => entry.itemId === targetId) || null
  return {
    ok: true,
    items: saveResult.items,
    line: savedLine,
    error: '',
  }
}

/**
 * Increments a cart line's quantity by 1.
 *
 * @param {string} itemId
 * @param {Array<Object>} [currentCart]
 * @param {{ catalogItems?: Array<Object> }} [options]
 * @returns {{ ok: boolean, items: Array<Object>, line: Object | null, error: string }}
 */
export function incrementCartItem(itemId, currentCart, options = {}) {
  const baseItems = resolveBaseCart(currentCart)
  const targetId = typeof itemId === 'string' ? itemId.trim() : ''
  const existing = baseItems.find((entry) => entry && entry.itemId === targetId)

  if (!existing) {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: 'Item was not found in the cart.',
    }
  }

  if (existing.quantity >= MAX_CART_ITEM_QUANTITY) {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: `Cannot exceed ${MAX_CART_ITEM_QUANTITY} units of "${existing.snapshot.name}" in the cart.`,
    }
  }

  return updateCartItemQuantity(targetId, existing.quantity + 1, baseItems, options)
}

/**
 * Decrements a cart line's quantity by 1, removing the line when quantity reaches 0.
 *
 * @param {string} itemId
 * @param {Array<Object>} [currentCart]
 * @returns {{ ok: boolean, items: Array<Object>, line: Object | null, removedItem?: Object | null, error: string }}
 */
export function decrementCartItem(itemId, currentCart, options = {}) {
  const baseItems = resolveBaseCart(currentCart)
  const targetId = typeof itemId === 'string' ? itemId.trim() : ''
  const existing = baseItems.find((entry) => entry && entry.itemId === targetId)

  if (!existing) {
    return {
      ok: false,
      items: baseItems,
      line: null,
      error: 'Item was not found in the cart.',
    }
  }

  if (existing.quantity <= 1) {
    const removed = removeCartItem(targetId, baseItems, options)
    return {
      ...removed,
      line: null,
    }
  }

  return updateCartItemQuantity(targetId, existing.quantity - 1, baseItems, options)
}

/**
 * Removes an item line completely from the shared cart and persists immediately.
 *
 * @param {string} itemId
 * @param {Array<Object>} [currentCart]
 * @param {{ persist?: boolean }} [options]
 * @returns {{ ok: boolean, items: Array<Object>, removedItem: Object | null, error: string }}
 */
export function removeCartItem(itemId, currentCart, options = {}) {
  const baseItems = resolveBaseCart(currentCart)
  const targetId = typeof itemId === 'string' ? itemId.trim() : ''
  const target = baseItems.find((entry) => entry && entry.itemId === targetId)

  if (!target) {
    return {
      ok: false,
      items: baseItems,
      removedItem: null,
      error: 'Item was not found in the cart.',
    }
  }

  const nextItems = baseItems.filter((entry) => entry && entry.itemId !== targetId)
  const saveResult = finalizeCartMutation(
    nextItems,
    baseItems,
    options,
    'Failed to remove item from cart.',
  )
  if (!saveResult.ok) {
    return {
      ok: false,
      items: baseItems,
      removedItem: null,
      error: saveResult.error,
    }
  }

  return {
    ok: true,
    items: saveResult.items,
    removedItem: target,
    error: '',
  }
}

/**
 * Clears all lines from the shared cart and persists empty state `[]`.
 *
 * @param {Array<Object>} [currentCart]
 * @param {{ persist?: boolean }} [options]
 * @returns {{ ok: boolean, items: Array<Object>, error: string }}
 */
export function clearCart(currentCart, options = {}) {
  const baseItems = Array.isArray(currentCart) ? currentCart : resolveBaseCart(currentCart)
  const saveResult = finalizeCartMutation(
    [],
    baseItems,
    options,
    'Failed to clear cart.',
  )
  if (!saveResult.ok) {
    return {
      ok: false,
      items: baseItems,
      error: saveResult.error,
    }
  }

  return {
    ok: true,
    items: [],
    error: '',
  }
}

/**
 * Syncs stored cart snapshots with current catalog records (e.g., after staff
 * acknowledges price or name edits) without altering quantities or deleting items.
 *
 * @param {Array<Object>} catalogItems
 * @param {Array<Object>} [currentCart]
 * @param {{ persist?: boolean }} [options]
 * @returns {{ ok: boolean, items: Array<Object>, error: string }}
 */
export function acknowledgeCartChanges(catalogItems, currentCart, options = {}) {
  const baseItems = resolveBaseCart(currentCart)
  const catalogById = new Map(
    Array.isArray(catalogItems)
      ? catalogItems
          .filter((item) => item && typeof item.id === 'string')
          .map((item) => [item.id, item])
      : [],
  )

  const now = new Date().toISOString()
  const nextItems = baseItems.map((line) => {
    const catalogItem = catalogById.get(line.itemId)
    if (!catalogItem || !isValidCatalogItemForCart(catalogItem)) {
      return line
    }
    return {
      ...line,
      snapshot: buildItemSnapshot(catalogItem),
      updatedAt: now,
    }
  })

  const saveResult = finalizeCartMutation(
    nextItems,
    baseItems,
    options,
    'Failed to update cart item snapshots.',
  )
  if (!saveResult.ok) {
    return {
      ok: false,
      items: baseItems,
      error: saveResult.error,
    }
  }

  return {
    ok: true,
    items: saveResult.items,
    error: '',
  }
}

/**
 * Removes only unavailable or deleted items from the cart while preserving all
 * currently available items.
 *
 * @param {Array<Object>} catalogItems
 * @param {Array<Object>} [currentCart]
 * @param {{ persist?: boolean }} [options]
 * @returns {{ ok: boolean, items: Array<Object>, removedCount: number, error: string }}
 */
export function removeUnavailableCartItems(catalogItems, currentCart, options = {}) {
  const baseItems = resolveBaseCart(currentCart)
  const catalogById = new Map(
    Array.isArray(catalogItems)
      ? catalogItems
          .filter((item) => item && typeof item.id === 'string')
          .map((item) => [item.id, item])
      : [],
  )

  const kept = baseItems.filter((line) => {
    const catalogItem = catalogById.get(line.itemId)
    return Boolean(catalogItem && catalogItem.available === true)
  })

  const removedCount = baseItems.length - kept.length
  if (removedCount === 0) {
    return {
      ok: true,
      items: baseItems,
      removedCount: 0,
      error: '',
    }
  }

  const saveResult = finalizeCartMutation(
    kept,
    baseItems,
    options,
    'Failed to remove unavailable cart items.',
  )
  if (!saveResult.ok) {
    return {
      ok: false,
      items: baseItems,
      removedCount: 0,
      error: saveResult.error,
    }
  }

  return {
    ok: true,
    items: saveResult.items,
    removedCount,
    error: '',
  }
}

/**
 * Pure reconciliation of persisted cart lines against the live central catalog.
 * Preserves unavailable/deleted/edited items non-destructively while computing
 * accurate INR line totals, orderable subtotal, and explicit reconciliation flags.
 *
 * @param {Array<Object>} cartItems
 * @param {Array<Object>} catalogItems
 * @returns {{
 *   lines: Array<Object>,
 *   lineCount: number,
 *   totalQuantity: number,
 *   orderableQuantity: number,
 *   subtotalINR: number,
 *   unavailableCount: number,
 *   deletedCount: number,
 *   editedCount: number,
 *   hasBlockingIssues: boolean,
 *   hasChanges: boolean,
 * }}
 */
export function reconcileCartWithCatalog(cartItems, catalogItems) {
  const safeCart = Array.isArray(cartItems) ? cartItems : []
  const catalogById = new Map(
    Array.isArray(catalogItems)
      ? catalogItems
          .filter((item) => item && typeof item.id === 'string')
          .map((item) => [item.id, item])
      : [],
  )

  let totalQuantity = 0
  let orderableQuantity = 0
  let subtotalPaise = 0
  let unavailableCount = 0
  let deletedCount = 0
  let editedCount = 0

  const lines = []

  for (const entry of safeCart) {
    const clean = normalizeStoredCartLine(entry)
    if (!clean) {
      continue
    }

    const catalogItem = catalogById.get(clean.itemId)
    totalQuantity += clean.quantity

    if (!catalogItem) {
      deletedCount += 1
      const unitPricePaise = toPaise(clean.snapshot.price)
      const unitPrice = fromPaise(unitPricePaise)
      const lineTotalPaise = unitPricePaise * clean.quantity
      const lineTotal = fromPaise(lineTotalPaise)
      lines.push({
        itemId: clean.itemId,
        quantity: clean.quantity,
        kitchenNote: clean.kitchenNote || '',
        status: 'deleted',
        isOrderable: false,
        name: clean.snapshot.name,
        unitPrice,
        unitPricePaise,
        lineTotal,
        lineTotalPaise,
        currency: clean.snapshot.currency,
        dietary: clean.snapshot.dietary,
        portion: clean.snapshot.portion,
        kitchenStation: clean.snapshot.kitchenStation,
        menuIds: clean.snapshot.menuIds,
        priceChanged: false,
        previousPrice: null,
        nameChanged: false,
        previousName: null,
        issues: ['deleted'],
        statusMessage: 'Removed from menu catalog. Remove this item from cart.',
      })
      continue
    }

    const livePricePaise =
      typeof catalogItem.price === 'number' &&
      Number.isFinite(catalogItem.price) &&
      catalogItem.price >= 0
        ? toPaise(catalogItem.price)
        : toPaise(clean.snapshot.price)
    const livePrice = fromPaise(livePricePaise)
    const liveName =
      typeof catalogItem.name === 'string' && catalogItem.name.trim()
        ? catalogItem.name.trim()
        : clean.snapshot.name
    const priceChanged = livePricePaise !== toPaise(clean.snapshot.price)
    const nameChanged = liveName !== clean.snapshot.name
    const isAvailable = catalogItem.available === true
    const lineTotalPaise = livePricePaise * clean.quantity
    const lineTotal = fromPaise(lineTotalPaise)
    const menuIds = getSharedMenuIds(catalogItem)

    if (priceChanged || nameChanged) {
      editedCount += 1
    }

    const issues = []
    if (!isAvailable) {
      unavailableCount += 1
      issues.push('unavailable')
    } else {
      orderableQuantity += clean.quantity
      subtotalPaise += lineTotalPaise
    }

    if (priceChanged) {
      issues.push('price-changed')
    }
    if (nameChanged) {
      issues.push('name-changed')
    }

    lines.push({
      itemId: clean.itemId,
      quantity: clean.quantity,
      kitchenNote: clean.kitchenNote || '',
      status: isAvailable ? 'available' : 'unavailable',
      isOrderable: isAvailable,
      name: liveName,
      unitPrice: livePrice,
      unitPricePaise: livePricePaise,
      lineTotal,
      lineTotalPaise,
      currency: catalogItem.currency || clean.snapshot.currency || 'INR',
      dietary: catalogItem.dietary || clean.snapshot.dietary || 'unknown',
      portion:
        typeof catalogItem.portion === 'string'
          ? catalogItem.portion.trim()
          : clean.snapshot.portion,
      kitchenStation:
        typeof catalogItem.kitchenStation === 'string'
          ? catalogItem.kitchenStation.trim()
          : clean.snapshot.kitchenStation,
      menuIds: menuIds.length > 0 ? menuIds : clean.snapshot.menuIds,
      priceChanged,
      previousPrice: priceChanged ? clean.snapshot.price : null,
      nameChanged,
      previousName: nameChanged ? clean.snapshot.name : null,
      issues,
      statusMessage: isAvailable
        ? ''
        : 'Currently unavailable. Cannot add more; remove or wait until restocked.',
    })
  }

  const hasBlockingIssues = unavailableCount > 0 || deletedCount > 0
  const hasChanges = hasBlockingIssues || editedCount > 0
  const subtotalINR = fromPaise(subtotalPaise)

  return {
    lines,
    lineCount: lines.length,
    totalQuantity,
    orderableQuantity,
    subtotalPaise,
    subtotalINR,
    unavailableCount,
    deletedCount,
    editedCount,
    hasBlockingIssues,
    hasChanges,
  }
}
