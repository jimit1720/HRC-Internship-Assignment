import { formatINR } from '../../../services/ordersService'
import { CartIcon } from './MenuIcons'

/**
 * Sticky compact mobile/tablet cart summary bar (< 1200px).
 * Not rendered on wide desktop (where the persistent right OrderCartPanel is visible)
 * and hidden while the full CartDrawer modal is open.
 */
function FloatingCart({
  isDrawerOpen,
  activeOrderNumber = '',
  reconciledCart,
  cartError = '',
  cartWarning = '',
  onOpenDrawer,
  viewCartButtonRef,
}) {
  if (isDrawerOpen) {
    return null
  }

  const totalQuantity = reconciledCart?.totalQuantity || 0
  const subtotalINR = reconciledCart?.subtotalINR || 0
  const hasAttention = Boolean(
    reconciledCart?.hasChanges || cartError || cartWarning,
  )

  const quantityLabel = `${totalQuantity} ${totalQuantity === 1 ? 'item' : 'items'}`
  const subtotalLabel = formatINR(subtotalINR)
  const attentionSuffix = hasAttention ? ', requires attention' : ''

  return (
    <div
      id="orders-floating-cart-summary"
      className={`orders-mobile-cart-bar${
        hasAttention ? ' orders-mobile-cart-bar--attention' : ''
      }`}
      role="region"
      aria-label="Order cart summary"
    >
      <div className="orders-mobile-cart-bar__info">
        <span className="orders-floating-cart__icon-wrap">
          <CartIcon size={18} />
          {hasAttention && (
            <span className="orders-floating-cart__dot" aria-hidden="true" />
          )}
        </span>
        <div className="orders-mobile-cart-bar__meta">
          <span className="orders-mobile-cart-bar__count">
            {activeOrderNumber && <span className="orders-floating-order-number">{activeOrderNumber}</span>}
            {quantityLabel}
          </span>
          <span className="orders-mobile-cart-bar__subtotal">{subtotalLabel}</span>
        </div>
      </div>

      <button
        ref={viewCartButtonRef}
        type="button"
        className="orders-floating-cart__view-btn"
        aria-haspopup="dialog"
        aria-expanded="false"
        aria-controls="orders-cart-panel"
        aria-label={`View Order Cart, ${quantityLabel}, subtotal ${subtotalLabel}${attentionSuffix}`}
        onClick={(event) => onOpenDrawer(event.currentTarget)}
      >
        View Cart
      </button>
    </div>
  )
}

export default FloatingCart
