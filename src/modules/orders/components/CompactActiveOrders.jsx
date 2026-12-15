import { formatStaffOrderNumber } from '../../../services/orderSessionService.js'
import { KOT_STATUSES } from '../../../services/orderSessionService'
import { formatINR } from '../../../services/ordersService'
import { SERVICE_TYPES } from '../../../services/serviceSelectionService'

import { orderPaymentLabel, selectCompactActiveOrders, staffServiceSummary } from '../compactOrders.js'
import DiscardOrderAction from './DiscardOrderAction'

export function CompactActiveOrders({
  orderStore, filters, onFilters, actorId, canCreate, onNewOrder, onInspect, onInspectSession,
  savedOrders = [], onResumeOrder, onDiscardOrder, renderActions, actionError, actionStatus,
}) {
  const rows = selectCompactActiveOrders(orderStore, filters, actorId)
  const sessions = Object.values(orderStore.sessionsById).filter((session) =>
    session.status === 'active' && session.serviceType === SERVICE_TYPES.DINE_IN)

  return (
    <section className="orders-compact-view" aria-label="Active Orders">
      <div className="orders-compact-toolbar">
        <div role="group" aria-label="Order ownership" className="orders-pill-row">
          {[['mine', 'My Orders'], ['all', 'All Orders']].map(([scope, label]) => (
            <button key={scope} type="button" className="orders-filter-pill"
              aria-pressed={filters.scope === scope} onClick={() => onFilters({ ...filters, scope })}>{label}</button>
          ))}
        </div>
        <input type="search" aria-label="Search orders" placeholder="Search orders" value={filters.search}
          onChange={(event) => onFilters({ ...filters, search: event.target.value })} />
        <select aria-label="Service" value={filters.service}
          onChange={(event) => onFilters({ ...filters, service: event.target.value })}>
          <option value="all">All services</option>
          <option value={SERVICE_TYPES.DINE_IN}>Dine-In</option>
          <option value={SERVICE_TYPES.TAKEAWAY}>Takeaway</option>
          <option value={SERVICE_TYPES.ROOM_SERVICE}>Room Service</option>
        </select>
        {canCreate && <button type="button" className="orders-btn orders-btn--primary orders-btn--sm" onClick={onNewOrder}>New Order</button>}
      </div>
      {actionError && <p role="alert" className="orders-cart-alert orders-cart-alert--error">{actionError}</p>}
      {actionStatus && !actionError && <p role="status" className="orders-cart-alert orders-cart-alert--success">{actionStatus}</p>}
      <div className="orders-compact-list orders-active-queue">
        <div className="orders-compact-row orders-compact-labels" aria-hidden="true">
          <span>Order</span><span>Service</span><span>Server</span><span>Status</span><span>Payment</span><span>Subtotal</span><span>Actions</span>
        </div>
        {rows.map(({ order, kot, bill, destination, progress }) => (
          <div className="orders-compact-row orders-active-queue__row" key={order.orderId}>
            <div>
              <button type="button" className="orders-dashboard__order" aria-haspopup="dialog"
                aria-label={`View order ${formatStaffOrderNumber(order.orderNumber)}`} onClick={(event) => onInspect(order.orderId, event.currentTarget)}>
                {formatStaffOrderNumber(order.orderNumber)}
              </button>
              {order.confirmedAt && <small>{new Date(order.confirmedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</small>}
            </div>
            <span>{destination}</span><span>{order.serverName || '—'}</span>
            <span><span className="orders-compact-status" data-status={kot?.status}>{progress}</span></span>
            <span>{kot?.status === KOT_STATUSES.DECLINED ? 'Review payment' : orderPaymentLabel(bill, order)}</span>
            <strong>{formatINR(order.submittedSnapshot?.subtotalINR || 0)}</strong>
            <div className="orders-active-queue__actions">{renderActions?.({
              order, kot, bill, session: orderStore.sessionsById[order.sessionId],
            })}</div>
          </div>
        ))}
        {rows.length === 0 && <p className="orders-compact-empty" role="status">No matching active orders.</p>}
      </div>
      {savedOrders.length > 0 && (
        <details className="orders-compact-sessions">
          <summary>Unsubmitted orders ({savedOrders.length})</summary>
          <ul className="orders-detail-items">
            {savedOrders.map((order) => (
              <li className="orders-detail-item" key={order.orderId}>
                <strong>{formatStaffOrderNumber(order.orderNumber)}</strong>
                <span>{staffServiceSummary(order)}</span>
                {onResumeOrder && (
                  <button type="button" className="orders-btn orders-btn--secondary orders-btn--sm"
                    onClick={() => onResumeOrder(order.orderId)}>Resume Order</button>
                )}
                {onDiscardOrder && <DiscardOrderAction order={order} onDiscard={onDiscardOrder} />}
              </li>
            ))}
          </ul>
        </details>
      )}
      {sessions.length > 0 && (
        <details className="orders-compact-sessions">
          <summary>Open dining sessions ({sessions.length})</summary>
          {sessions.map((session) => (
            <button type="button" className="orders-btn orders-btn--secondary orders-btn--sm" key={session.sessionId}
              onClick={(event) => onInspectSession(session.sessionId, event.currentTarget)}>
              {session.destination?.tableCode || 'Dining session'}
            </button>
          ))}
        </details>
      )}
    </section>
  )
}
