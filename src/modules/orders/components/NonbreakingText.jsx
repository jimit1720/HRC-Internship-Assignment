import { segmentNonbreakingText } from './textLayout'

/**
 * Renders text while keeping measurement and quantity groups (e.g. `330 ml`,
 * `1 L`, `2 pcs`, `(330 ml)`, `(10")`) nonbreaking and preserving normal
 * word-boundary wrapping everywhere else.
 *
 * @param {{ text: string }} props
 */
function NonbreakingText({ text }) {
  if (typeof text !== 'string' || text.length === 0) {
    return null
  }

  const segments = segmentNonbreakingText(text)
  if (segments.length === 0) {
    return text
  }

  if (segments.length === 1 && !segments[0].nowrap) {
    return text
  }

  return segments.map((segment, index) =>
    segment.nowrap ? (
      <span key={index} className="orders-nowrap">
        {segment.text}
      </span>
    ) : (
      segment.text
    ),
  )
}

export default NonbreakingText
