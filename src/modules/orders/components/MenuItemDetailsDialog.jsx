import { useEffect, useEffectEvent, useRef } from 'react'
import { MAX_CART_ITEM_QUANTITY } from '../../../services/cartService'
import { formatINR } from '../../../services/ordersService'
import { getFocusableElements, trapFocusOnTab } from './cartFocusTrap'
import { ClockIcon, CloseIcon, PortionIcon, StationIcon } from './MenuIcons'
import NonbreakingText from './NonbreakingText'

const DIETARY_LABELS = {
  veg: 'Vegetarian',
  vegan: 'Vegan',
  'non-veg': 'Non-Vegetarian',
  unknown: 'Dietary Unknown',
}

/**
 * Accessible compact item details dialog displaying ONLY existing catalog
 * descriptions and operational metadata without inventing ingredients/allergens
 * or rendering food photographs.
 */
function MenuItemDetailsDialog({
  item,
  cartQuantity = 0,
  onClose,
  onAddToCart,
  onIncrementCartItem,
  onDecrementCartItem,
  returnFocusElement,
  canModifyOrders = true,
}) {
  const dialogRef = useRef(null)
  const closeBtnRef = useRef(null)
  const increaseRef = useRef(null)
  const requestClose = useEffectEvent(() => onClose?.())
  const itemId = item?.id

  useEffect(() => {
    if (!itemId) {
      return undefined
    }
    const fallbackFocusEl =
      returnFocusElement || (typeof document !== 'undefined' ? document.activeElement : null)

    ;(closeBtnRef.current || dialogRef.current)?.focus?.()

    const prevOverflow =
      typeof document !== 'undefined' ? document.body.style.overflow : ''
    if (typeof document !== 'undefined') {
      document.body.style.overflow = 'hidden'
    }

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault()
        requestClose()
        return
      }
      if (event.key === 'Tab') {
        trapFocusOnTab(event, dialogRef.current)
      }
    }

    function handleFocusIn(event) {
      const container = dialogRef.current
      if (!container) {
        return
      }
      if (event.target && !container.contains(event.target)) {
        const focusable = getFocusableElements(container)
        ;(focusable[0] || closeBtnRef.current || container)?.focus?.()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('focusin', handleFocusIn)

    return () => {
      if (typeof document !== 'undefined') {
        document.body.style.overflow = prevOverflow
      }
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('focusin', handleFocusIn)
      if (fallbackFocusEl && typeof fallbackFocusEl.focus === 'function') {
        fallbackFocusEl.focus()
      }
    }
  }, [itemId, returnFocusElement])

  if (!item) {
    return null
  }

  const isAvailable = item.available === true
  const dietaryLabel = DIETARY_LABELS[item.dietary] || DIETARY_LABELS.unknown
  const categoryDisplay = item.subcategory
    ? `${item.category || 'Uncategorized'} / ${item.subcategory}`
    : item.category || 'Uncategorized'
  const hasPrepTime =
    typeof item.prepTimeMins === 'number' &&
    Number.isFinite(item.prepTimeMins) &&
    item.prepTimeMins >= 0
  const atMaxQty = cartQuantity >= MAX_CART_ITEM_QUANTITY

  return (
    <div className="orders-modal-overlay" role="presentation">
      <div className="orders-modal-backdrop" aria-hidden="true" onClick={onClose} />
      <div
        ref={dialogRef}
        className="orders-modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="orders-item-details-title"
        tabIndex={-1}
      >
        <header className="orders-modal-dialog__header">
          <div>
            <div className="orders-modal-dialog__badges">
              <span className={`orders-dietary orders-dietary--${item.dietary || 'unknown'}`}>
                {dietaryLabel}
              </span>
              <span
                className={`orders-availability${
                  isAvailable ? ' orders-availability--ready' : ' orders-availability--off'
                }`}
              >
                {isAvailable ? 'Available' : 'Unavailable'}
              </span>
            </div>
            <h2 id="orders-item-details-title" className="orders-modal-dialog__title">
              <NonbreakingText text={item.name} />
            </h2>
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            className="orders-cart-drawer__close"
            aria-label={`Close details for ${item.name}`}
            onClick={onClose}
          >
            <CloseIcon size={18} />
          </button>
        </header>

        <div className="orders-modal-dialog__body">
          {item.description ? (
            <p className="orders-item-details-desc">
              <NonbreakingText text={item.description} />
            </p>
          ) : null}

          <dl className="orders-item-card__specs">
            <div className="orders-item-card__spec">
              <dt>Section</dt>
              <dd>{categoryDisplay}</dd>
            </div>
            {item.portion && (
              <div className="orders-item-card__spec">
                <dt>
                  <span className="orders-item-card__spec-label">
                    <PortionIcon size={12} />
                    <span>Portion</span>
                  </span>
                </dt>
                <dd>
                  <NonbreakingText text={item.portion} />
                </dd>
              </div>
            )}
            {item.kitchenStation && (
              <div className="orders-item-card__spec">
                <dt>
                  <span className="orders-item-card__spec-label">
                    <StationIcon size={12} />
                    <span>Station</span>
                  </span>
                </dt>
                <dd>{item.kitchenStation}</dd>
              </div>
            )}
            {hasPrepTime && (
              <div className="orders-item-card__spec">
                <dt>
                  <span className="orders-item-card__spec-label">
                    <ClockIcon size={12} />
                    <span>Prep</span>
                  </span>
                </dt>
                <dd>
                  <NonbreakingText text={`${item.prepTimeMins} min`} />
                </dd>
              </div>
            )}
            {item.spiceLevel && (
              <div className="orders-item-card__spec">
                <dt>Spice</dt>
                <dd>{item.spiceLevel}</dd>
              </div>
            )}
          </dl>
        </div>

        <footer className="orders-modal-dialog__footer">
          <span className="orders-item-details-price">{formatINR(item.price)}</span>
          <div className="orders-item-details-actions">
            {!canModifyOrders ? (
              <span className="orders-item-card__status-note">
                {isAvailable ? 'Available (Read-Only)' : 'Unavailable'}
              </span>
            ) : (
              <div
                className="orders-qty-stepper orders-qty-stepper--compact"
                role="group"
                aria-label={`Quantity in order for ${item.name}`}
              >
                {cartQuantity > 0 && (
                  <>
                    <button
                      type="button"
                      className="orders-qty-stepper__btn"
                      aria-label={cartQuantity === 1
                        ? `Remove ${item.name} from order`
                        : `Decrease quantity of ${item.name}`}
                      onClick={async (event) => {
                        const button = event.currentTarget
                        const hadFocus = document.activeElement === button
                        const result = await onDecrementCartItem?.(item)
                        if (result?.ok && hadFocus &&
                          !result.order?.cart.items.some(({ itemId }) => itemId === item.id) &&
                          (document.activeElement === button ||
                            (!button.isConnected && document.activeElement === document.body))) {
                          increaseRef.current?.focus()
                        }
                      }}
                    >
                      -
                    </button>
                    <span className="orders-qty-stepper__value">{cartQuantity}</span>
                  </>
                )}
                <button
                  ref={increaseRef}
                  type="button"
                  className={cartQuantity > 0 ? 'orders-qty-stepper__btn' : 'orders-btn orders-btn--primary'}
                  disabled={!isAvailable}
                  aria-disabled={!isAvailable || atMaxQty}
                  aria-label={cartQuantity > 0 ? `Increase quantity of ${item.name}` : undefined}
                  onClick={() => {
                    if (!isAvailable || atMaxQty) return
                    if (cartQuantity > 0) onIncrementCartItem?.(item)
                    else onAddToCart?.(item)
                  }}
                >
                  {cartQuantity > 0 ? '+' : isAvailable ? 'Add to Order' : 'Unavailable'}
                </button>
              </div>
            )}
          </div>
        </footer>
      </div>
    </div>
  )
}

export default MenuItemDetailsDialog
