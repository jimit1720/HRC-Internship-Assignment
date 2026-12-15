import { useState } from 'react'
import { formatStaffOrderNumber } from '../../../services/orderSessionService.js'

export default function DiscardOrderAction({ order, onDiscard }) {
  const [error, setError] = useState('')
  const orderNumber = formatStaffOrderNumber(order.orderNumber)

  return (
    <details className="orders-inspection-cancel">
      <summary>Discard Order</summary>
      <div className="orders-compact-toolbar">
        <p>Discard order {orderNumber} and its cart items?</p>
        <button type="button" className="orders-btn orders-btn--secondary orders-btn--sm"
          onClick={async () => {
            const result = await onDiscard({
              orderId: order.orderId,
              expectedStatus: order.status,
              expectedUpdatedAt: order.updatedAt,
              expectedServiceRevision: order.serviceRevision,
            })
            if (!result.ok) setError(result.error)
          }}>
          Confirm discard
        </button>
        {error && <p role="alert">{error}</p>}
      </div>
    </details>
  )
}
