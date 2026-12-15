import { staffServiceSummary } from '../compactOrders.js'
import { formatStaffOrderNumber } from '../../../services/orderSessionService.js'
import { belongsToBusinessDay, compactOrderDestination, historyOrderTimestamp, orderPaymentLabel, orderProgressLabel } from '../compactOrders.js'
import { useMemo, useState } from 'react'
import {
  CANCELLATION_TYPES,
  listOrderHistory,
  ORDER_STATUSES,
  KOT_STATUSES,
} from '../../../services/orderSessionService'
import {
  hasOrderPermission,
  ORDERS_PERMISSIONS,
} from '../../../services/ordersPermissionAdapter'
import { formatINR } from '../../../services/ordersService'
import { SERVICE_TYPES } from '../../../services/serviceSelectionService'
import { SearchIcon } from './MenuIcons'
import OrderSessionDetailDialog from './OrderSessionDetailDialog'

const HISTORY_FILTERS = [
  { id: 'all', label: 'All Services' },
  { id: SERVICE_TYPES.DINE_IN, label: 'Dine-In' },
  { id: SERVICE_TYPES.TAKEAWAY, label: 'Takeaway' },
  { id: SERVICE_TYPES.ROOM_SERVICE, label: 'Room Service' },
]

const HISTORY_STATUS_FILTERS = [
  { id: 'all', label: 'All Records' },
  { id: 'completed', label: 'Completed' },
  { id: 'cancelled', label: 'Cancelled' },
]

function formatHistoryTimestamp(isoString) {
  if (typeof isoString !== 'string' || !isoString.trim()) {
    return '—'
  }
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) {
    return isoString
  }
  try {
    return date.toLocaleString('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
    })
  } catch {
    return date.toISOString()
  }
}

/**
 * Completed & Cancelled Order History View (strictly read-only).
 */
function OrderHistoryView({
  orderStore,
  menuItems = [],
  permissionAdapter = null,
  canViewOrders,
  canManageOrders,
  onInspectOrder,
  onBackToOverview,
  workspaceMode = false,
  businessDayCutoffMinutes = 0,
}) {
  const [currentDayOnly, setCurrentDayOnly] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [serviceFilter, setServiceFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [internalDetailDialogState, setInternalDetailDialogState] = useState(null)

  const effectiveCanViewOrders = useMemo(() => {
    if (permissionAdapter) {
      return hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.VIEW_ORDERS)
    }
    if (typeof canViewOrders === 'boolean') {
      return canViewOrders
    }
    if (typeof canManageOrders === 'boolean') {
      return canManageOrders
    }
    return false
  }, [permissionAdapter, canViewOrders, canManageOrders])

  const isControlledDetail = typeof onInspectOrder === 'function'

  const orders = useMemo(
    () =>
      effectiveCanViewOrders
        ? listOrderHistory(orderStore, {
            searchQuery,
            serviceType: serviceFilter,
            statusFilter,
            permissionAdapter,
          })
        : [],
    [effectiveCanViewOrders, orderStore, searchQuery, serviceFilter, statusFilter, permissionAdapter],
  )

  if (!effectiveCanViewOrders) {
    return (
      <section className="orders-ops-view" aria-labelledby="orders-history-heading">
        <div className="orders-entry-header">
          <div className="orders-entry-header__copy">
            <h2 id="orders-history-heading" className="orders-entry-header__title">
              Order History
            </h2>
            <p className="orders-entry-header__subtitle">
              Completed and cancelled order history requires staff view authorization.
            </p>
          </div>
          <div className="orders-entry-header__actions">
            {onBackToOverview && <button
              type="button"
              className="orders-btn orders-btn--secondary"
              onClick={() => onBackToOverview?.()}
            >
              Back to Overview
            </button>}
          </div>
        </div>
        <div className="orders-cart-alert orders-cart-alert--error" role="alert">
          <p>
            Permission denied: orders.view capability is required to inspect order history.
          </p>
        </div>
      </section>
    )
  }

  if (workspaceMode) {
    const now = new Date()
    const matchingOrders = orders.filter((order) => {
      const kot = orderStore.kotsById[order.kotId]
      return !currentDayOnly || belongsToBusinessDay(historyOrderTimestamp(order, kot), now, businessDayCutoffMinutes)
    })
    return (
      <section className="orders-compact-view" aria-label="Order History">
        <div className="orders-compact-toolbar">
          <select aria-label="History dates" value={currentDayOnly ? 'today' : 'all'} onChange={(event) => setCurrentDayOnly(event.target.value === 'today')}>
            <option value="today">Current Business Day</option><option value="all">All Dates</option>
          </select>
          <select aria-label="History status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            {[...HISTORY_STATUS_FILTERS, { id: 'declined', label: 'Declined' }].map(({ id, label }) =>
              <option key={id} value={id}>{label}</option>)}
          </select>
          <input type="search" aria-label="Search order history" placeholder="Search order history" value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)} />
        </div>
        <div className="orders-compact-list">
          {matchingOrders.map((order) => {
            const kot = orderStore.kotsById[order.kotId]
            const bill = orderStore.billsById[order.billId]
            return <button type="button" className="orders-compact-row orders-compact-order" key={order.orderId}
              aria-haspopup="dialog" onClick={(event) => onInspectOrder(order.orderId, event.currentTarget)}>
              <strong>{formatStaffOrderNumber(order.orderNumber)}</strong><span>{compactOrderDestination(order)}</span><span>{order.serverName || '—'}</span>
              <span>{order.status === ORDER_STATUSES.CANCELLED ? 'Cancelled' : kot?.status === KOT_STATUSES.DECLINED ? orderProgressLabel(order, kot) : 'Completed'}</span>
              <span>{order.status === ORDER_STATUSES.DECLINED ? 'No charge' : order.status === ORDER_STATUSES.CANCELLED ? '—' : orderPaymentLabel(bill, order)}</span>
              <strong>{formatINR(order.submittedSnapshot?.subtotalINR || 0)}</strong><span>{formatHistoryTimestamp(historyOrderTimestamp(order, kot))}</span>
            </button>
          })}
          {!matchingOrders.length && <p className="orders-compact-empty" role="status">No matching orders in history.</p>}
        </div>
      </section>
    )
  }

  return (
    <section className="orders-ops-view" aria-labelledby="orders-history-heading">
      <div className="orders-entry-header">
        <div className="orders-entry-header__copy">
          <h2 id="orders-history-heading" className="orders-entry-header__title">
            Order History
          </h2>
          <p className="orders-entry-header__subtitle">
            Read-only audit log of completed (settled and fulfilled) and cancelled orders.
          </p>
        </div>

        <div className="orders-entry-header__actions">
          {onBackToOverview && <button
            type="button"
            className="orders-btn orders-btn--secondary"
            onClick={() => onBackToOverview?.()}
          >
            Back to Overview
          </button>}
        </div>
      </div>

      <div className="orders-ops-toolbar orders-ops-toolbar--stacked">
        <div className="orders-ops-toolbar__row">
          <div className="orders-search">
            <label htmlFor="orders-history-search" className="orders-sr-only">
              Search order history by order number, KOT, bill ID, table, room, token, or routing
            </label>
            <span className="orders-search__icon" aria-hidden="true">
              <SearchIcon size={17} />
            </span>
            <input
              id="orders-history-search"
              type="search"
              className="orders-search__input"
              value={searchQuery}
            placeholder="Search order, KOT, bill, table, room, or token"
              onChange={(event) => setSearchQuery(event.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="orders-search__clear"
                onClick={() => setSearchQuery('')}
              >
                Clear
              </button>
            )}
          </div>

          <div className="orders-pill-row" role="group" aria-label="Filter history by status">
            {HISTORY_STATUS_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={`orders-filter-pill${
                  statusFilter === f.id ? ' orders-filter-pill--active' : ''
                }`}
                aria-pressed={statusFilter === f.id}
                onClick={() => setStatusFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="orders-pill-row" role="group" aria-label="Filter history by service">
          {HISTORY_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`orders-filter-pill${
                serviceFilter === f.id ? ' orders-filter-pill--active' : ''
              }`}
              aria-pressed={serviceFilter === f.id}
              onClick={() => setServiceFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {orders.length === 0 ? (
        <p className="orders-draft-list__empty">
          No completed or cancelled orders match the current filter.
        </p>
      ) : (
        <ul className="orders-history-list">
          {orders.map((ord) => {
            const kot = ord.kotId ? orderStore?.kotsById?.[ord.kotId] : null
            const bill = ord.billId ? orderStore?.billsById?.[ord.billId] : null
            const isCancelled = ord.status === ORDER_STATUSES.CANCELLED
            const isDeclined = kot?.status === KOT_STATUSES.DECLINED
            const isDraftDiscard =
              isCancelled &&
              (ord.cancellationType === CANCELLATION_TYPES.DRAFT_DISCARD ||
                (!ord.kotId && !ord.submittedSnapshot))
            const items = ord.submittedSnapshot?.items || ord.discardedDraftSnapshot?.items || []
            const subtotalINR =
              ord.submittedSnapshot?.subtotalINR ??
              ord.discardedDraftSnapshot?.subtotalINR ??
              0
            const currentSummary = staffServiceSummary(ord)
            const originalSummary = ord.submittedSnapshot ? staffServiceSummary(ord.submittedSnapshot) : ''
            const hasDifferentOriginalRouting =
              Boolean(originalSummary && originalSummary !== currentSummary) ||
              (Array.isArray(ord.serviceAmendmentHistory) &&
                ord.serviceAmendmentHistory.length > 0)

            return (
              <li key={ord.orderId} className="orders-history-card">
                <div className="orders-history-card__top">
                  <div className="orders-session-order-row__badges">
                    <strong className="orders-draft-list__number">{formatStaffOrderNumber(ord.orderNumber)}</strong>
                    <span
                      className={`orders-lifecycle-badge orders-lifecycle-badge--${
                        isCancelled ? ORDER_STATUSES.CANCELLED : ORDER_STATUSES.BILLED
                      }`}
                    >
                      {isDraftDiscard
                        ? 'Discarded Before Submission'
                        : isCancelled
                          ? 'Cancelled (Confirmed)'
                          : isDeclined ? 'Declined' : 'Completed'}
                    </span>
                    {kot ? (
                      <span className="orders-kot-badge">
                        {kot.kotNumber}, {kot.status}
                      </span>
                    ) : (
                      isDraftDiscard && (
                        <span className="orders-kot-badge">No KOT, No Charges</span>
                      )
                    )}
                    {bill && (
                      <span className="orders-bill-badge">
                        {bill.billNumber}, {bill.status}
                      </span>
                    )}
                  </div>
                  <div className="orders-history-card__right">
                    <strong className="orders-history-card__total">
                      {formatINR(subtotalINR)}
                      {isDraftDiscard
                        ? ' (estimate, not charged)'
                        : isCancelled
                          ? ' (cancelled, excluded)'
                          : ''}
                    </strong>
                    <button
                      type="button"
                      className="orders-btn orders-btn--ghost orders-btn--sm"
                      aria-haspopup="dialog"
                      aria-label={`Inspect read-only details for ${formatStaffOrderNumber(ord.orderNumber)}`}
                      onClick={(event) => {
                        if (isControlledDetail) {
                          onInspectOrder(ord.orderId, event.currentTarget)
                        } else {
                          setInternalDetailDialogState({
                            mode: 'order',
                            orderId: ord.orderId,
                            sessionId: null,
                            returnFocusEl: event.currentTarget,
                          })
                        }
                      }}
                    >
                      Inspect Details
                    </button>
                  </div>
                </div>

                <p className="orders-draft-list__service">
                  {currentSummary}
                  {hasDifferentOriginalRouting && originalSummary
                    ? `, Original routing: ${originalSummary}`
                    : ''}
                </p>

                {isCancelled ? (
                  <p className="orders-draft-list__meta">
                    {isDraftDiscard ? 'Discarded:' : 'Cancelled:'}{' '}
                    {formatHistoryTimestamp(ord.cancelledAt)}
                    {ord.cancelReason && (!isDraftDiscard || ord.cancelReason !== 'Draft discarded (not submitted)') ? `, Reason: ${ord.cancelReason}` : ''}
                    {!isDraftDiscard && (ord.priorKitchenStatus || kot?.priorStatus)
                      ? `, Prior Kitchen Stage: ${ord.priorKitchenStatus || kot?.priorStatus}`
                      : ''}
                    {ord.cancelledByActorRef ? `, Actor: ${ord.cancelledByActorRef}` : ''}
                  </p>
                ) : (
                  <p className="orders-draft-list__meta">
                    Settled: {formatHistoryTimestamp(ord.settledAt || bill?.settledAt)}
                    {kot?.fulfilledAt
                      ? `, Fulfilled: ${formatHistoryTimestamp(kot.fulfilledAt)}`
                      : ''}
                  </p>
                )}

                {items.length > 0 && (
                  <p className="orders-draft-list__meta">
                    {items
                      .map(
                        (i) =>
                          `${i.quantity}× ${i.name}${i.kitchenNote ? ` (${i.kitchenNote})` : ''}`,
                      )
                      .join(', ')}
                  </p>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {!isControlledDetail && (
        <OrderSessionDetailDialog
          dialogState={internalDetailDialogState}
          orderStore={orderStore}
          menuItems={menuItems}
          permissionAdapter={permissionAdapter}
          canViewOrders={effectiveCanViewOrders}
          readOnly
          onSelectOrder={(orderId) =>
            setInternalDetailDialogState((prev) => ({
              mode: 'order',
              orderId,
              sessionId: null,
              returnFocusEl: prev?.returnFocusEl || null,
            }))
          }
          onSelectSession={(sessionId) =>
            setInternalDetailDialogState((prev) => ({
              mode: 'session',
              orderId: null,
              sessionId,
              returnFocusEl: prev?.returnFocusEl || null,
            }))
          }
          onClose={() => setInternalDetailDialogState(null)}
        />
      )}
    </section>
  )
}

export default OrderHistoryView
