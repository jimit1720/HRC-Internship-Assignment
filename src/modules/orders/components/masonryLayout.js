const HEIGHT_TIE_TOLERANCE_PX = 2

/**
 * Computes independent shortest-column masonry coordinates for an ordered list
 * of card heights while preserving logical DOM reading order and uniform card width.
 *
 * @param {Object} params
 * @param {Array<number>} params.heights
 * @param {number} params.containerWidth
 * @param {number} params.colCount
 * @param {number} [params.columnGap=14]
 * @param {number} [params.rowGap=14]
 * @param {number} [params.tieTolerance=2]
 * @returns {{
 *   positions: Array<{ left: number, top: number, column: number }>,
 *   cardWidth: number,
 *   totalHeight: number,
 *   colCount: number,
 * }}
 */
export function computeMasonryLayout({
  heights,
  containerWidth,
  colCount,
  columnGap = 14,
  rowGap = 14,
  tieTolerance = HEIGHT_TIE_TOLERANCE_PX,
}) {
  const safeCols =
    Number.isFinite(colCount) && colCount >= 1 ? Math.floor(colCount) : 1
  const safeColGap =
    Number.isFinite(columnGap) && columnGap >= 0 ? columnGap : 0
  const safeRowGap = Number.isFinite(rowGap) && rowGap >= 0 ? rowGap : 0

  if (
    !Array.isArray(heights) ||
    heights.length === 0 ||
    !Number.isFinite(containerWidth) ||
    containerWidth <= 0
  ) {
    return {
      positions: [],
      cardWidth: 0,
      totalHeight: 0,
      colCount: safeCols,
    }
  }

  const cardWidth = Math.max(
    0,
    (containerWidth - safeColGap * (safeCols - 1)) / safeCols,
  )
  const colHeights = new Array(safeCols).fill(0)
  const positions = new Array(heights.length)

  for (let index = 0; index < heights.length; index += 1) {
    let targetCol = 0
    for (let col = 1; col < safeCols; col += 1) {
      if (colHeights[col] < colHeights[targetCol] - tieTolerance) {
        targetCol = col
      }
    }

    const prevHeight = colHeights[targetCol]
    const top = prevHeight === 0 ? 0 : prevHeight + safeRowGap
    const left = targetCol * (cardWidth + safeColGap)
    const rawHeight = heights[index]
    const itemHeight =
      Number.isFinite(rawHeight) && rawHeight > 0 ? rawHeight : 0

    positions[index] = {
      left,
      top,
      column: targetCol,
    }
    colHeights[targetCol] = top + itemHeight
  }

  return {
    positions,
    cardWidth,
    totalHeight: Math.max(0, ...colHeights),
    colCount: safeCols,
  }
}

/**
 * Resolves the active responsive column count for a grid container from CSS
 * (`--orders-grid-cols` or computed `grid-template-columns`), falling back to
 * the supplied default column count.
 *
 * @param {HTMLElement | null} container
 * @param {number} [fallbackColCount=4]
 * @returns {number}
 */
export function resolveGridColumnCount(container, fallbackColCount = 4) {
  const safeFallback =
    Number.isFinite(fallbackColCount) && fallbackColCount >= 1
      ? Math.floor(fallbackColCount)
      : 1

  if (!container || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return safeFallback
  }

  const computed = window.getComputedStyle(container)
  const customCols = parseInt(computed.getPropertyValue('--orders-grid-cols'), 10)
  if (Number.isFinite(customCols) && customCols >= 1) {
    return customCols
  }

  if (
    computed.display === 'grid' &&
    computed.gridTemplateColumns &&
    computed.gridTemplateColumns !== 'none'
  ) {
    const trackCount = computed.gridTemplateColumns.trim().split(/\s+/).length
    if (trackCount >= 1) {
      return trackCount
    }
  }

  return safeFallback
}

/**
 * Checks whether a focused control inside a masonry card has moved out of the
 * unobstructed viewport area (accounting for bottom floating cart clearance)
 * and scrolls it smoothly into view if needed without moving DOM nodes.
 *
 * @param {HTMLElement | null} container
 * @param {HTMLElement | null} activeElement
 * @param {{ bottomClearancePx?: number, topMarginPx?: number }} [options]
 * @returns {boolean} True when scrolling was requested.
 */
export function ensureFocusedMasonryControlVisible(
  container,
  activeElement,
  options = {},
) {
  if (
    !container ||
    !activeElement ||
    typeof container.contains !== 'function' ||
    !container.contains(activeElement) ||
    typeof activeElement.getBoundingClientRect !== 'function' ||
    typeof activeElement.scrollIntoView !== 'function' ||
    typeof window === 'undefined'
  ) {
    return false
  }

  const viewportHeight = Number(window.innerHeight)
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return false
  }

  const topMarginPx =
    Number.isFinite(options.topMarginPx) && options.topMarginPx >= 0
      ? options.topMarginPx
      : 12
  const bottomClearancePx =
    Number.isFinite(options.bottomClearancePx) && options.bottomClearancePx >= 0
      ? options.bottomClearancePx
      : 112

  const rect = activeElement.getBoundingClientRect()
  const safeBottom = Math.max(topMarginPx + 1, viewportHeight - bottomClearancePx)

  if (rect.top < topMarginPx || rect.bottom > safeBottom) {
    activeElement.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    return true
  }

  return false
}
