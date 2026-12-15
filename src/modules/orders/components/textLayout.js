const MEASUREMENT_UNIT_PATTERN =
  '(?:ml|mL|l|L|g|gm|gms|kg|mg|pc|pcs|piece|pieces|slice|slices|inch|inches|oz|lb|lbs|cm|mm|min|mins|hr|hrs|cup|cups|serving|servings|pax|halves|half|quarters|quarter|pot|pots|bottle|bottles|can|cans)'

const NONBREAKING_MEASUREMENT_REGEX = new RegExp(
  `\\(\\s*\\d{1,5}(?:[.,]\\d{1,2})?\\s*(?:${MEASUREMENT_UNIT_PATTERN}|["”′'])\\s*\\)…?|\\b\\d{1,5}(?:[.,]\\d{1,2})?\\s+${MEASUREMENT_UNIT_PATTERN}\\b…?`,
  'g',
)

const TRAILING_CONNECTOR_TOKEN_RE = /^(?:[&+\-–—/,:;]+)$/
const TRAILING_PUNCTUATION_RE = /[,:;]+$/

let sharedMeasureProbe = null

/**
 * Splits a string into alternating normal and nonbreaking measurement segments
 * (such as `330 ml`, `1 L`, `2 pcs`, `(330 ml)`, `(1 L)`, `(2 pcs)`, `(10")`)
 * while leaving parenthesized words like `(Whole Wheat)` wrappable at spaces.
 *
 * @param {string} text
 * @returns {Array<{ text: string, nowrap: boolean }>}
 */
export function segmentNonbreakingText(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return []
  }

  const segments = []
  NONBREAKING_MEASUREMENT_REGEX.lastIndex = 0
  let lastIndex = 0
  let match = NONBREAKING_MEASUREMENT_REGEX.exec(text)

  while (match !== null) {
    if (match.index > lastIndex) {
      segments.push({
        text: text.slice(lastIndex, match.index),
        nowrap: false,
      })
    }
    segments.push({
      text: match[0],
      nowrap: true,
    })
    lastIndex = match.index + match[0].length
    match = NONBREAKING_MEASUREMENT_REGEX.exec(text)
  }

  if (lastIndex < text.length) {
    segments.push({
      text: text.slice(lastIndex),
      nowrap: false,
    })
  }

  return segments
}

/**
 * Tokenizes a title into atomic word and nonbreaking measurement units while
 * tracking original inter-token spaces so reconstruction is lossless.
 *
 * @param {string} text
 * @returns {Array<{ text: string, nowrap: boolean, hasLeadingSpace: boolean }>}
 */
export function tokenizeTitleForWrapping(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return []
  }

  const segments = segmentNonbreakingText(text)
  const tokens = []
  let pendingSpace = false

  for (const segment of segments) {
    if (segment.nowrap) {
      tokens.push({
        text: segment.text,
        nowrap: true,
        hasLeadingSpace: tokens.length > 0 && pendingSpace,
      })
      pendingSpace = false
      continue
    }

    const parts = segment.text.split(/(\s+)/)
    for (const part of parts) {
      if (!part) {
        continue
      }
      if (/^\s+$/.test(part)) {
        pendingSpace = true
        continue
      }
      tokens.push({
        text: part,
        nowrap: false,
        hasLeadingSpace: tokens.length > 0 && pendingSpace,
      })
      pendingSpace = false
    }
  }

  return tokens
}

/**
 * Builds a complete-word ellipsis candidate from the first `keepCount` tokens,
 * stripping dangling symbol connectors (such as `&`, `-`, `,`) before `…`.
 *
 * @param {Array<{ text: string, nowrap: boolean, hasLeadingSpace: boolean }>} tokens
 * @param {number} keepCount
 * @returns {Array<{ text: string, nowrap: boolean, hasLeadingSpace: boolean }>}
 */
export function buildEllipsisCandidateTokens(tokens, keepCount) {
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return []
  }

  const safeCount = Math.max(1, Math.min(keepCount, tokens.length))
  const sliced = tokens.slice(0, safeCount).map((token) => ({ ...token }))

  if (safeCount >= tokens.length) {
    return sliced
  }

  while (
    sliced.length > 1 &&
    TRAILING_CONNECTOR_TOKEN_RE.test(sliced[sliced.length - 1].text)
  ) {
    sliced.pop()
  }

  const last = sliced[sliced.length - 1]
  const cleanedLastText = last.nowrap
    ? last.text
    : last.text.replace(TRAILING_PUNCTUATION_RE, '') || last.text
  last.text = `${cleanedLastText}…`

  return sliced
}

/**
 * Reconstructs plain display text from tokenized title segments.
 *
 * @param {Array<{ text: string, nowrap: boolean, hasLeadingSpace: boolean }>} tokens
 * @returns {string}
 */
export function tokensToText(tokens) {
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return ''
  }

  let output = ''
  for (let i = 0; i < tokens.length; i += 1) {
    if (i > 0 && tokens[i].hasLeadingSpace) {
      output += ' '
    }
    output += tokens[i].text
  }
  return output
}

/**
 * Computes the best collapsed title text that fits inside the reserved lines
 * at the available width without mid-word truncation for normal multi-word names.
 * Falls back to wrapping and character-prefix truncation only when a single
 * exceptionally long unbreakable token exceeds the available line box.
 *
 * @param {string} text
 * @param {Object} params
 * @param {number} params.availableWidth
 * @param {number} params.reservedLines
 * @param {(candidateTokens: Array<{ text: string, nowrap: boolean, hasLeadingSpace: boolean }>, options: { allowWordBreak: boolean }) => boolean} params.measure
 * @returns {{ text: string, isTruncated: boolean }}
 */
export function fitTitleToBox(text, { availableWidth, reservedLines, measure }) {
  if (typeof text !== 'string' || text.length === 0) {
    return { text: '', isTruncated: false }
  }

  if (
    !Number.isFinite(availableWidth) ||
    availableWidth <= 0 ||
    !Number.isFinite(reservedLines) ||
    reservedLines < 1 ||
    typeof measure !== 'function'
  ) {
    return { text, isTruncated: false }
  }

  const tokens = tokenizeTitleForWrapping(text)
  if (tokens.length === 0) {
    return { text, isTruncated: false }
  }

  if (measure(tokens, { allowWordBreak: false })) {
    return { text, isTruncated: false }
  }

  if (tokens.length > 1) {
    let low = 1
    let high = tokens.length - 1
    let bestTokens = null

    while (low <= high) {
      const mid = (low + high) >> 1
      const candidate = buildEllipsisCandidateTokens(tokens, mid)
      if (measure(candidate, { allowWordBreak: false })) {
        bestTokens = candidate
        low = mid + 1
      } else {
        high = mid - 1
      }
    }

    if (bestTokens) {
      return {
        text: tokensToText(bestTokens),
        isTruncated: true,
      }
    }
  }

  // Fallback for exceptionally long unbreakable tokens wider than one line:
  // permit wrapping inside the unbreakable token without horizontal overflow.
  if (measure(tokens, { allowWordBreak: true })) {
    return { text, isTruncated: false }
  }

  if (tokens.length > 1) {
    let low = 1
    let high = tokens.length - 1
    let bestWrappedTokens = null

    while (low <= high) {
      const mid = (low + high) >> 1
      const candidate = buildEllipsisCandidateTokens(tokens, mid)
      if (measure(candidate, { allowWordBreak: true })) {
        bestWrappedTokens = candidate
        low = mid + 1
      } else {
        high = mid - 1
      }
    }

    if (bestWrappedTokens) {
      return {
        text: tokensToText(bestWrappedTokens),
        isTruncated: true,
      }
    }
  }

  const firstChars = Array.from(tokens[0].text)
  if (firstChars.length <= 1) {
    return {
      text: `${tokens[0].text}…`,
      isTruncated: true,
    }
  }

  let low = 1
  let high = firstChars.length - 1
  let bestPrefix = ''

  while (low <= high) {
    const mid = (low + high) >> 1
    const prefixText = `${firstChars.slice(0, mid).join('')}…`
    const candidate = [{ text: prefixText, nowrap: false, hasLeadingSpace: false }]
    if (measure(candidate, { allowWordBreak: true })) {
      bestPrefix = prefixText
      low = mid + 1
    } else {
      high = mid - 1
    }
  }

  return {
    text: bestPrefix || `${firstChars[0]}…`,
    isTruncated: true,
  }
}

function getOrCreateMeasureProbe() {
  if (typeof document === 'undefined' || !document.body) {
    return null
  }
  if (sharedMeasureProbe && sharedMeasureProbe.isConnected) {
    return sharedMeasureProbe
  }

  const probe = document.createElement('div')
  probe.setAttribute('aria-hidden', 'true')
  probe.style.position = 'fixed'
  probe.style.left = '-99999px'
  probe.style.top = '0'
  probe.style.visibility = 'hidden'
  probe.style.pointerEvents = 'none'
  probe.style.margin = '0'
  probe.style.padding = '0'
  probe.style.border = '0'
  probe.style.boxSizing = 'content-box'
  probe.style.whiteSpace = 'normal'
  probe.style.wordBreak = 'normal'
  probe.style.hyphens = 'none'
  probe.style.contain = 'layout style'
  document.body.appendChild(probe)
  sharedMeasureProbe = probe
  return probe
}

function renderTokensIntoProbe(probe, tokens) {
  probe.textContent = ''
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (i > 0 && token.hasLeadingSpace) {
      probe.appendChild(document.createTextNode(' '))
    }
    if (token.nowrap) {
      const span = document.createElement('span')
      span.className = 'orders-nowrap'
      span.style.whiteSpace = 'nowrap'
      span.textContent = token.text
      probe.appendChild(span)
    } else {
      probe.appendChild(document.createTextNode(token.text))
    }
  }
}

/**
 * Measures a live title heading element against its actual available content
 * width, computed font metrics, and `--orders-title-lines` reservation.
 *
 * @param {HTMLElement | null} titleEl
 * @param {string} text
 * @returns {{ text: string, isTruncated: boolean } | null}
 */
export function fitTitleElement(titleEl, text) {
  if (
    !titleEl ||
    typeof window === 'undefined' ||
    typeof window.getComputedStyle !== 'function'
  ) {
    return null
  }

  const computed = window.getComputedStyle(titleEl)
  const rectWidth = titleEl.getBoundingClientRect().width
  const padLeft = parseFloat(computed.paddingLeft) || 0
  const padRight = parseFloat(computed.paddingRight) || 0
  const rawWidth = rectWidth > 0 ? rectWidth : titleEl.clientWidth
  const availableWidth = Math.max(0, rawWidth - padLeft - padRight)

  if (availableWidth <= 0) {
    return null
  }

  const probe = getOrCreateMeasureProbe()
  if (!probe) {
    return null
  }

  const reservedLines = Math.max(
    1,
    parseInt(computed.getPropertyValue('--orders-title-lines'), 10) || 2,
  )
  const fontSizePx = parseFloat(computed.fontSize) || 16
  const lineHeightFactor =
    parseFloat(computed.getPropertyValue('--orders-title-line-height')) || 1.26
  const parsedLineHeight = parseFloat(computed.lineHeight)
  const lineHeightPx =
    Number.isFinite(parsedLineHeight) && parsedLineHeight > 0
      ? parsedLineHeight
      : fontSizePx * lineHeightFactor

  probe.style.width = `${availableWidth}px`
  probe.style.fontFamily = computed.fontFamily
  probe.style.fontSize = computed.fontSize
  probe.style.fontWeight = computed.fontWeight
  probe.style.fontStyle = computed.fontStyle
  probe.style.letterSpacing = computed.letterSpacing
  probe.style.wordSpacing = computed.wordSpacing
  probe.style.lineHeight = `${lineHeightPx}px`
  probe.style.fontKerning = computed.fontKerning || 'auto'
  probe.style.fontVariantNumeric = computed.fontVariantNumeric || 'normal'
  probe.style.textTransform = computed.textTransform || 'none'

  const maxAllowedHeight = (reservedLines + 0.35) * lineHeightPx
  const maxAllowedWidth = availableWidth + 0.5

  return fitTitleToBox(text, {
    availableWidth,
    reservedLines,
    measure(candidateTokens, { allowWordBreak }) {
      probe.style.overflowWrap = allowWordBreak ? 'break-word' : 'normal'
      renderTokensIntoProbe(probe, candidateTokens)
      return (
        probe.scrollHeight <= maxAllowedHeight &&
        probe.scrollWidth <= maxAllowedWidth
      )
    },
  })
}
