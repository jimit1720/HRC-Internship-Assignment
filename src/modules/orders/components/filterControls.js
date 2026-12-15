import { useEffect, useState } from 'react'

export const AVAILABILITY_OPTIONS = [
  { id: 'all', label: 'All Status' },
  { id: 'available', label: 'Available' },
  { id: 'unavailable', label: 'Unavailable' },
]

export const BROWSE_MENU_STORAGE_KEY = 'hrc_orders_selected_menu'

/**
 * Safely loads the persisted Browse Menu ID from LocalStorage, falling back to
 * the first valid menu ID (`restaurant`) when missing, invalid, or unavailable.
 *
 * @param {Array<Object>} [menuDefinitions=[]]
 * @param {string} [fallbackMenuId='restaurant']
 * @returns {string}
 */
export function loadSelectedBrowseMenuId(menuDefinitions = [], fallbackMenuId = 'restaurant') {
  const validMenuIds = Array.isArray(menuDefinitions)
    ? menuDefinitions.map((m) => m?.id).filter((id) => typeof id === 'string' && id.trim())
    : []
  const resolvedFallback =
    fallbackMenuId && (validMenuIds.length === 0 || validMenuIds.includes(fallbackMenuId))
      ? fallbackMenuId
      : validMenuIds[0] || 'restaurant'

  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return resolvedFallback
    }
    const stored = window.localStorage.getItem(BROWSE_MENU_STORAGE_KEY)
    const clean = typeof stored === 'string' ? stored.trim() : ''
    if (!clean) {
      return resolvedFallback
    }
    if (validMenuIds.length > 0 && !validMenuIds.includes(clean)) {
      return resolvedFallback
    }
    return clean
  } catch {
    return resolvedFallback
  }
}

/**
 * Safely persists the selected Browse Menu ID to a dedicated LocalStorage preference key.
 *
 * @param {string} menuId
 * @returns {boolean}
 */
export function saveSelectedBrowseMenuId(menuId) {
  if (typeof menuId !== 'string' || !menuId.trim()) {
    return false
  }
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return false
    }
    window.localStorage.setItem(BROWSE_MENU_STORAGE_KEY, menuId.trim())
    return true
  } catch {
    return false
  }
}

/**
 * Produces a single non-redundant summary message for form validation errors so
 * screen readers receive one clear alert instead of duplicated per-field alerts.
 *
 * @param {Record<string, string>} errors
 * @param {string} [fallbackMessage='']
 * @returns {string}
 */
export function formatFormValidationSummary(errors, fallbackMessage = '') {
  const entries = Object.values(errors || {}).filter(Boolean)
  if (entries.length === 0) {
    return fallbackMessage
  }
  if (entries.length === 1) {
    return entries[0]
  }
  return `Please fix the ${entries.length} highlighted fields below.`
}

/**
 * Keyboard roving focus helper for horizontal filter pill groups.
 *
 * @param {import('react').KeyboardEvent} event
 * @param {number} index
 * @param {import('react').MutableRefObject<Array<HTMLElement | null>>} refsArray
 * @param {number} total
 */
export function moveFocusByArrowKey(event, index, refsArray, total) {
  if (total <= 0) {
    return
  }

  let nextIndex = null
  if (event.key === 'ArrowRight') {
    nextIndex = (index + 1) % total
  } else if (event.key === 'ArrowLeft') {
    nextIndex = (index - 1 + total) % total
  } else if (event.key === 'Home') {
    nextIndex = 0
  } else if (event.key === 'End') {
    nextIndex = total - 1
  }

  if (nextIndex !== null) {
    event.preventDefault()
    refsArray.current[nextIndex]?.focus()
  }
}

/**
 * Tracks whether the viewport matches the mobile breakpoint (`<= 639px`)
 * so search placeholders stay concise on small screens.
 *
 * @returns {boolean}
 */
export function useIsCompactViewport() {
  const [isCompact, setIsCompact] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false
    }
    return window.matchMedia('(max-width: 639px)').matches
  })

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined
    }
    const mediaQuery = window.matchMedia('(max-width: 639px)')
    const handleChange = (event) => {
      setIsCompact(event.matches)
    }

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange)
      return () => mediaQuery.removeEventListener('change', handleChange)
    }
    mediaQuery.addListener(handleChange)
    return () => mediaQuery.removeListener(handleChange)
  }, [])

  return isCompact
}

/**
 * Tracks whether the viewport matches the wide desktop 3-region POS layout (`>= 1200px`).
 * Defaults to `true` during SSR so server markup reflects the 3-region desktop workspace
 * without duplicate floating controls; client viewports `< 1200px` switch cleanly via matchMedia.
 *
 * @returns {boolean}
 */
export function useIsWideDesktopViewport() {
  const [isWideDesktop, setIsWideDesktop] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return true
    }
    return window.matchMedia('(min-width: 1200px)').matches
  })

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined
    }
    const mediaQuery = window.matchMedia('(min-width: 1200px)')
    const handleChange = (event) => {
      setIsWideDesktop(event.matches)
    }

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange)
      return () => mediaQuery.removeEventListener('change', handleChange)
    }
    mediaQuery.addListener(handleChange)
    return () => mediaQuery.removeListener(handleChange)
  }, [])

  return isWideDesktop
}

/**
 * Groups ordered subcategories by their parent category for multi-category sidebar rendering.
 *
 * @param {Array<Object>} subcategories
 * @returns {Array<{ categoryId: string, categoryName: string, items: Array<Object> }>}
 */
export function groupSubcategoriesByCategory(subcategories) {
  if (!Array.isArray(subcategories) || subcategories.length === 0) {
    return []
  }

  const groups = []
  const byCategory = new Map()
  for (const sub of subcategories) {
    const catId = sub.categoryId || 'other'
    let group = byCategory.get(catId)
    if (!group) {
      group = {
        categoryId: catId,
        categoryName: sub.categoryName || catId,
        items: [],
      }
      byCategory.set(catId, group)
      groups.push(group)
    }
    group.items.push(sub)
  }
  return groups
}

const SUBCATEGORY_KEY_SEPARATOR = '::'

/**
 * Builds a category-scoped selection key for a nested subcategory checkbox
 * so colliding subcategory IDs across distinct categories never interfere.
 *
 * @param {string} categoryId
 * @param {string} subcategoryId
 * @returns {string}
 */
export function makeSubcategorySelectionKey(categoryId, subcategoryId) {
  return `${categoryId || ''}${SUBCATEGORY_KEY_SEPARATOR}${subcategoryId || ''}`
}

/**
 * Maps selected composite subcategory keys (`categoryId::subcategoryId`)
 * into a `{ [categoryId]: string[] }` map for per-parent membership filtering.
 *
 * @param {Array<string>} selectedKeys
 * @param {Array<Object>} validSubcategories
 * @returns {Record<string, Array<string>>}
 */
export function buildSubcategoryIdsByCategory(selectedKeys, validSubcategories = []) {
  const byCategory = {}
  if (!Array.isArray(selectedKeys) || selectedKeys.length === 0) {
    return byCategory
  }

  const validByKey = new Map()
  for (const sub of validSubcategories) {
    if (sub && sub.categoryId && sub.id) {
      validByKey.set(makeSubcategorySelectionKey(sub.categoryId, sub.id), sub)
    }
  }

  for (const key of selectedKeys) {
    const matched = validByKey.get(key)
    if (!matched) {
      continue
    }
    if (!byCategory[matched.categoryId]) {
      byCategory[matched.categoryId] = []
    }
    if (!byCategory[matched.categoryId].includes(matched.id)) {
      byCategory[matched.categoryId].push(matched.id)
    }
  }

  return byCategory
}

/**
 * Resolves the default Manage Menu scope to match the active Browse menu
 * (`restaurant` or `cafe`), falling back to the first defined menu.
 *
 * @param {string} activeBrowseMenuId
 * @param {Array<Object>} [menuDefinitions=[]]
 * @returns {string}
 */
export function resolveManageDefaultScope(activeBrowseMenuId, menuDefinitions = []) {
  const validMenuIds = Array.isArray(menuDefinitions)
    ? menuDefinitions.map((m) => m.id).filter(Boolean)
    : []
  if (activeBrowseMenuId && validMenuIds.includes(activeBrowseMenuId)) {
    return activeBrowseMenuId
  }
  return validMenuIds[0] || 'restaurant'
}

/**
 * Packs ordered subcategories within a category group into balanced desktop
 * rows (up to `maxCols` columns) while strictly preserving taxonomy order.
 * Every card retains uniform standard column width (`1 / maxCols` of the row)
 * with no horizontal spanning—even for singleton or odd-count subcategories—
 * leaving unused trailing slots empty.
 *
 * @param {Array<Object>} subcategories
 * @param {number} [maxCols=4]
 * @returns {Array<{ sub: Object, desktopSpan: number, colCount: number, cardLayout: 'vertical' }>}
 */
export function packSubcategoryRows(subcategories, maxCols = 4) {
  if (!Array.isArray(subcategories) || subcategories.length === 0) {
    return []
  }

  const safeMaxCols = Number.isFinite(maxCols) && maxCols >= 1 ? Math.floor(maxCols) : 4
  const rows = []
  let currentRow = []
  let currentSum = 0

  for (const sub of subcategories) {
    const count = Array.isArray(sub.items) ? sub.items.length : 0
    const weight = Math.max(1, Math.min(count, safeMaxCols))

    if (currentRow.length > 0 && currentSum + weight <= safeMaxCols) {
      currentRow.push({ sub, count, weight })
      currentSum += weight
    } else {
      if (currentRow.length > 0) {
        rows.push({ entries: currentRow, sum: currentSum })
      }
      currentRow = [{ sub, count, weight }]
      currentSum = weight
    }
  }

  if (currentRow.length > 0) {
    rows.push({ entries: currentRow, sum: currentSum })
  }

  const packed = []
  for (const row of rows) {
    if (row.entries.length === 1) {
      const { sub } = row.entries[0]
      packed.push({
        sub,
        desktopSpan: safeMaxCols,
        colCount: safeMaxCols,
        cardLayout: 'vertical',
      })
      continue
    }

    for (const entry of row.entries) {
      packed.push({
        sub: entry.sub,
        desktopSpan: entry.weight,
        colCount: entry.weight,
        cardLayout: 'vertical',
      })
    }
  }

  return packed
}
