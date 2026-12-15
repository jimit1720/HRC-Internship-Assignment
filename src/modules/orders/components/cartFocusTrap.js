const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

function isElementHidden(element) {
  if (!element) {
    return true
  }
  if (typeof element.closest === 'function') {
    if (element.closest('[hidden], [aria-hidden="true"], [inert]')) {
      return true
    }
    const closedDisclosure = element.closest('details:not([open])')
    if (closedDisclosure && !closedDisclosure.querySelector(':scope > summary')?.contains(element)) {
      return true
    }
  }
  if (typeof element.getAttribute === 'function') {
    if (
      element.getAttribute('aria-hidden') === 'true' ||
      element.hasAttribute?.('hidden') ||
      element.hasAttribute?.('inert')
    ) {
      return true
    }
  }
  if (element.inert === true) {
    return true
  }
  return false
}

/**
 * Returns keyboard-focusable, non-disabled, visible elements inside a modal container.
 *
 * @param {HTMLElement | null} container
 * @returns {Array<HTMLElement>}
 */
export function getFocusableElements(container) {
  if (!container || typeof container.querySelectorAll !== 'function') {
    return []
  }

  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((element) => {
    if (!element || element.disabled) {
      return false
    }
    if (
      typeof element.getAttribute === 'function' &&
      element.getAttribute('tabindex') === '-1'
    ) {
      return false
    }
    return !isElementHidden(element)
  })
}

/**
 * Traps Tab and Shift+Tab keyboard navigation inside `container`.
 * Returns `true` if focus was intercepted and moved programmatically.
 *
 * @param {KeyboardEvent} event
 * @param {HTMLElement | null} container
 * @param {Document | null} [doc]
 * @returns {boolean}
 */
export function trapFocusOnTab(
  event,
  container,
  doc = typeof document !== 'undefined' ? document : null,
) {
  if (!event || event.key !== 'Tab' || !container) {
    return false
  }

  const focusable = getFocusableElements(container)
  if (focusable.length === 0) {
    event.preventDefault()
    container.focus?.()
    return true
  }

  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  const active = doc?.activeElement || null
  const activeInside =
    active &&
    (active === container ||
      (typeof container.contains === 'function' && container.contains(active)))

  if (!activeInside || active === container) {
    event.preventDefault()
    const target = event.shiftKey ? last : first
    target?.focus?.()
    return true
  }

  if (event.shiftKey && active === first) {
    event.preventDefault()
    last?.focus?.()
    return true
  }

  if (!event.shiftKey && active === last) {
    event.preventDefault()
    first?.focus?.()
    return true
  }

  return false
}

function isUsableFocusTarget(element, doc) {
  if (!element || typeof element.focus !== 'function' || element.disabled) {
    return false
  }
  if (isElementHidden(element)) {
    return false
  }
  if (typeof element.isConnected === 'boolean') {
    return element.isConnected
  }
  if (doc && typeof doc.contains === 'function') {
    return doc.contains(element)
  }
  return true
}

/**
 * Resolves the element that should regain focus when the modal drawer closes:
 * the actual trigger element if still mounted and focusable, or the safe fallback.
 *
 * @param {{ triggerElement?: HTMLElement | null, fallbackElement?: HTMLElement | null, doc?: Document | null }} params
 * @returns {HTMLElement | null}
 */
export function resolveDrawerReturnFocus({
  triggerElement = null,
  fallbackElement = null,
  doc = typeof document !== 'undefined' ? document : null,
} = {}) {
  if (isUsableFocusTarget(triggerElement, doc)) {
    return triggerElement
  }
  if (isUsableFocusTarget(fallbackElement, doc)) {
    return fallbackElement
  }
  return null
}
