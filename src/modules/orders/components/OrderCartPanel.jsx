import OrderCartContent from './OrderCartContent'

/**
 * Persistent right-hand Current Order / Cart panel for wide desktop POS viewports (>= 1200px).
 * Reuses the shared OrderCartContent component without duplicate floating controls.
 */
function OrderCartPanel(props) {
  const totalQuantity = props.reconciledCart?.totalQuantity || 0

  return (
    <aside
      className="orders-pos-cart-panel"
      aria-labelledby="orders-pos-cart-heading"
    >
      <header className="orders-cart-drawer__header orders-pos-cart-panel__header">
        <div className="orders-cart-drawer__title-group">

          <h2 id="orders-pos-cart-heading" className="orders-cart-drawer__title">
            Order Cart
            <span className="orders-cart-drawer__count">
              {totalQuantity} {totalQuantity === 1 ? 'item' : 'items'}
            </span>
          </h2>
        </div>
      </header>

      <OrderCartContent {...props} variant="panel" />
    </aside>
  )
}

export default OrderCartPanel
