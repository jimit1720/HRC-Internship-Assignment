import manifest from './menuImageManifest.json' with { type: 'json' }

let bundledMenuImages = {}
try {
  bundledMenuImages = import.meta.glob('../assets/menu/*.{jpg,jpeg,png,webp,avif}', {
    eager: true,
    import: 'default',
  })
} catch {
  bundledMenuImages = {}
}

let bundledBackgroundImages = {}
try {
  bundledBackgroundImages = import.meta.glob('../assets/backgrounds/*.webp', {
    eager: true,
    import: 'default',
  })
} catch {
  bundledBackgroundImages = {}
}

const MENU_BACKGROUND_FILENAMES = Object.freeze({
  restaurant: 'restaurant-background.webp',
  cafe: 'cafe-background.webp',
})

const SAFE_ROOT_RELATIVE_PATH_RE = /^\/(?!\/)[^\s\\:]+$/
const SAFE_DOT_RELATIVE_PATH_RE = /^\.\/[^\s\\:]+$/
const SAFE_RASTER_DATA_URI_RE =
  /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i
const PATH_TRAVERSAL_RE = /(?:^|\/)\.\.(?:\/|$)/

function hasControlCharacter(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 31 || code === 127) {
      return true
    }
  }
  return false
}

const REPO_ONLY_ATTRIBUTION_LICENSES = new Set(['cc0', 'public domain'])

/**
 * Validates that an override image path is strictly local and safe.
 * Rejects protocol-relative URLs (`//...`), backslashes (`\`, `/\`),
 * external schemes (`http:`, `https:`, `javascript:`, etc.), path traversal (`..`),
 * and non-raster data URIs (such as SVG).
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isSafeLocalImagePath(value) {
  if (typeof value !== 'string') {
    return false
  }
  const trimmed = value.trim()
  if (!trimmed || hasControlCharacter(trimmed) || trimmed.includes('\\')) {
    return false
  }
  if (trimmed.startsWith('//') || PATH_TRAVERSAL_RE.test(trimmed)) {
    return false
  }
  if (SAFE_RASTER_DATA_URI_RE.test(trimmed)) {
    return true
  }
  return SAFE_ROOT_RELATIVE_PATH_RE.test(trimmed) || SAFE_DOT_RELATIVE_PATH_RE.test(trimmed)
}

function getBundledImageUrl(fileName) {
  if (typeof fileName !== 'string' || !fileName.trim()) {
    return null
  }
  const cleanName = fileName.trim()
  return bundledMenuImages[`../assets/menu/${cleanName}`] || null
}

/**
 * Resolves the optional local WebP header background for the selected menu.
 * Returns `src: null` when the approved asset is not present so callers render
 * a solid forest-green fallback without failing builds.
 *
 * @param {string} menuId
 * @returns {{ src: string | null, fileName: string | null }}
 */
export function resolveMenuHeaderBackground(menuId) {
  const fileName = MENU_BACKGROUND_FILENAMES[menuId] || null
  if (!fileName) {
    return { src: null, fileName: null }
  }
  const src = bundledBackgroundImages[`../assets/backgrounds/${fileName}`] || null
  return { src, fileName }
}

/**
 * Returns whether an asset's license allows repository-only attribution
 * (no visible in-app UI credit required).
 *
 * @param {string | undefined | null} license
 * @returns {boolean}
 */
export function allowsRepositoryOnlyAttribution(license) {
  if (typeof license !== 'string') {
    return false
  }
  return REPO_ONLY_ATTRIBUTION_LICENSES.has(license.trim().toLowerCase())
}

/**
 * Resolves a menu item's local photo and accessible alt text without modifying
 * persisted LocalStorage records.
 * - Explicit `item.image` strings are strictly validated; unsafe paths are rejected
 *   to `{ src: null, credit: null }`.
 * - Valid custom local overrides never inherit the default manifest photo's credit or alt text.
 * - Manifest lookup is used when no explicit `item.image` override is present.
 *
 * @param {Object} item
 * @returns {{ src: string | null, alt: string, credit: Object | null, isOverride: boolean }}
 */
export function resolveMenuItemMedia(item) {
  const entry = item?.id && manifest?.items ? manifest.items[item.id] : null
  const customAlt = typeof item?.imageAlt === 'string' ? item.imageAlt.trim() : ''
  const fallbackAlt = item?.name
    ? `${item.name}${item.category ? ` — ${item.category}` : ''}`
    : 'Menu dish'

  const hasExplicitOverride = typeof item?.image === 'string' && item.image.trim().length > 0
  if (hasExplicitOverride) {
    if (!isSafeLocalImagePath(item.image)) {
      return {
        src: null,
        alt: customAlt || fallbackAlt,
        credit: null,
        isOverride: false,
      }
    }

    const overrideSrc = item.image.trim()
    const bundledSrc =
      entry?.status === 'matched' && entry.fileName
        ? getBundledImageUrl(entry.fileName)
        : null
    const matchesBundledManifest = Boolean(bundledSrc && overrideSrc === bundledSrc)

    return {
      src: overrideSrc,
      alt: matchesBundledManifest ? customAlt || entry?.alt || fallbackAlt : customAlt || fallbackAlt,
      credit: matchesBundledManifest ? entry : null,
      isOverride: !matchesBundledManifest,
    }
  }

  if (entry?.status === 'matched' && entry.fileName) {
    const bundledSrc = getBundledImageUrl(entry.fileName)
    if (bundledSrc) {
      return {
        src: bundledSrc,
        alt: customAlt || entry?.alt || fallbackAlt,
        credit: entry,
        isOverride: false,
      }
    }
  }

  return {
    src: null,
    alt: customAlt || fallbackAlt,
    credit: null,
    isOverride: false,
  }
}

/**
 * Returns verified Wikimedia Commons manifest entries for locally bundled images.
 * When `items` is provided, excludes deleted items and items with custom image overrides.
 *
 * @param {Array<Object>} [items]
 * @returns {Array<Object>}
 */
export function getVerifiedPhotoCredits(items) {
  const manifestItems = manifest?.items ? Object.values(manifest.items) : []
  const activeById = Array.isArray(items)
    ? new Map(items.map((item) => [item.id, item]))
    : null

  return manifestItems.filter((entry) => {
    if (!entry || entry.status !== 'matched' || !entry.fileName) {
      return false
    }
    if (!getBundledImageUrl(entry.fileName)) {
      return false
    }
    if (!activeById) {
      return true
    }
    const activeItem = activeById.get(entry.id)
    if (!activeItem) {
      return false
    }
    if (typeof activeItem.image === 'string' && activeItem.image.trim().length > 0) {
      return false
    }
    return true
  })
}

/**
 * Returns credits that must remain visible in the UI because their licenses
 * (CC BY / CC BY-SA) require attribution with the distributed web app, omitting
 * CC0 and Public Domain assets whose credits live in repository documentation.
 *
 * @param {Array<Object>} [items]
 * @returns {Array<Object>}
 */
export function getVisibleUiPhotoCredits(items) {
  return getVerifiedPhotoCredits(items).filter(
    (entry) => !allowsRepositoryOnlyAttribution(entry.license),
  )
}
