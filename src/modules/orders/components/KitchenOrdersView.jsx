import { formatStaffOrderNumber } from '../../../services/orderSessionService.js'
import { useMemo, useState } from 'react'
import {
  KOT_AMENDMENT_NOTICE,
  KOT_STATUSES,
  listKitchenTickets,
  ORDER_STATUSES,
} from '../../../services/orderSessionService'
import {
  hasOrderPermission,
  ORDERS_PERMISSIONS,
} from '../../../services/ordersPermissionAdapter'
import InlineServiceAmendmentEditor from './InlineServiceAmendmentEditor'
import { compactOrderDestination, orderProgressLabel, staffServiceSummary } from '../compactOrders.js'
import NonbreakingText from './NonbreakingText'

const NEXT_STEP_META = {
  [KOT_STATUSES.PENDING]: {
    nextStatus: KOT_STATUSES.PREPARING,
    buttonLabel: 'Start Preparing',
    statusLabel: 'Pending',
  },
  [KOT_STATUSES.PREPARING]: {
    nextStatus: KOT_STATUSES.READY,
    buttonLabel: 'Mark Ready',
    statusLabel: 'Preparing',
  },
  [KOT_STATUSES.READY]: {
    nextStatus: KOT_STATUSES.FULFILLED,
    buttonLabel: 'Mark Fulfilled',
    statusLabel: 'Ready',
  },
  [KOT_STATUSES.FULFILLED]: {
    nextStatus: null,
    buttonLabel: '',
    statusLabel: 'Fulfilled',
  },
  [KOT_STATUSES.CANCELLED]: {
    nextStatus: null,
    buttonLabel: '',
    statusLabel: 'Cancelled',
  },
}

/**
 * Kitchen Orders (KOT) Queue View.
 *
 * Displays persisted immutable Kitchen Order Tickets with guarded transitions:
 * pending -> preparing -> ready -> fulfilled.
 */
function KitchenOrdersView({
  orderStore,
  tableCatalog,
  roomCatalog,
  permissionAdapter = null,
  canManageOrders = false,
  canViewKitchen,
  canAdvanceKitchen,
  canAmendOrderService = false,
  initialShowCompleted = false,
  actionError = '',
  onDismissError,
  onAdvanceKotStatus,
  onDeclineOrder,
  onAmendOrderService,
  onBackToOverview,
  workspaceMode = false,
}) {
  const [decliningId, setDecliningId] = useState(null)
  const [showCompleted, setShowCompleted] = useState(Boolean(initialShowCompleted))
  const [editingKotId, setEditingKotId] = useState(null)

  const effectiveCanViewKitchen = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.VIEW_KITCHEN)
    : typeof canViewKitchen === 'boolean'
      ? canViewKitchen
      : Boolean(canManageOrders)

  const effectiveCanAdvanceKitchen = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.ADVANCE_KITCHEN)
    : typeof canAdvanceKitchen === 'boolean'
      ? canAdvanceKitchen
      : Boolean(canManageOrders)
  const canPrepare = effectiveCanAdvanceKitchen ||
    hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.PREPARE_KITCHEN)

  const effectiveCanAmendOrderService = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE)
    : Boolean(canAmendOrderService)

  const tickets = useMemo(
    () =>
      effectiveCanViewKitchen
        ? listKitchenTickets(orderStore, {
            includeCompleted: showCompleted,
            permissionAdapter,
          })
        : [],
    [effectiveCanViewKitchen, orderStore, showCompleted, permissionAdapter],
  )

  if (!effectiveCanViewKitchen) {
    return (
      <section className="orders-ops-view" aria-labelledby="orders-kitchen-heading">
        <div className="orders-entry-header">
          <div className="orders-entry-header__copy">
            <h2 id="orders-kitchen-heading" className="orders-entry-header__title">
              Kitchen Orders (KOT)
            </h2>
            <p className="orders-entry-header__subtitle">
              Kitchen ticket visibility requires staff kitchen view authorization.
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
            Permission denied: orders.kitchen.view capability is required to view kitchen orders.
          </p>
        </div>
      </section>
    )
  }

  if (workspaceMode) {
    const canDecide = hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.PREPARE_KITCHEN)
    return (
      <section className="orders-compact-view" aria-labelledby="orders-kitchen-heading">
        <div className="orders-compact-toolbar">
          <h2 id="orders-kitchen-heading">Kitchen Orders</h2>
          <button type="button" className="orders-filter-pill" aria-pressed={!showCompleted}
            onClick={() => setShowCompleted(false)}>Active Queue</button>
          <button type="button" className="orders-filter-pill" aria-pressed={showCompleted}
            onClick={() => setShowCompleted(true)}>Past Tickets</button>
        </div>
        {actionError && <p role="alert">{actionError} <button type="button" onClick={onDismissError}>Dismiss</button></p>}
        <div className="orders-compact-list orders-kitchen-queue">
          <div className="orders-compact-kitchen orders-kitchen-queue__head" aria-hidden="true">
            <span>Order</span><span>Destination</span><span>Items &amp; instructions</span><span>Status</span><span>Actions</span>
          </div>
          {tickets.length === 0 && <p className="orders-compact-empty">No kitchen orders.</p>}
          {tickets.map((kot) => {
            const order = orderStore.ordersById[kot.orderId] || kot
            const accepting = kot.status === KOT_STATUSES.PENDING
            const cooking = kot.status === KOT_STATUSES.PREPARING
            return (
              <article key={kot.kotId} className="orders-compact-kitchen">
                <div>
                  <strong>{formatStaffOrderNumber(kot.orderNumber)}</strong>
                  <time dateTime={kot.createdAt}>{new Date(kot.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
                </div>
                <div>{compactOrderDestination(order)}</div>
                <div className="orders-kitchen-queue__contents">
                  <ul>
                    {kot.items.map((item) => (
                      <li key={item.itemId}>
                        <span className="orders-kitchen-queue__quantity">{item.quantity} &times;</span>
                        <div><strong>{item.name}</strong>
                          {item.kitchenNote && <p><b>Note:</b> {item.kitchenNote}</p>}
                        </div>
                      </li>
                    ))}
                  </ul>
                  {kot.generalInstructions && <p className="orders-kitchen-queue__instructions"><strong>Special Instructions:</strong> {kot.generalInstructions}</p>}
                </div>
                <div className="orders-kitchen-queue__status">
                  <span className="orders-compact-status" data-status={kot.status}>{orderProgressLabel(order, kot)}</span>
                </div>
                <div className="orders-compact-kitchen-actions">
                  {canDecide && accepting && decliningId !== kot.kotId && (
                    <button type="button" className="orders-btn orders-btn--primary orders-btn--sm"
                      onClick={() => onAdvanceKotStatus(kot.kotId, KOT_STATUSES.PREPARING)}>Accept</button>
                  )}
                  {canDecide && accepting && (
                    decliningId === kot.kotId ? <>
                      <span>Decline this order?</span>
                      <button type="button" className="orders-btn orders-btn--secondary orders-btn--sm"
                        onClick={async () => { if ((await onDeclineOrder(kot.kotId)).ok) setDecliningId(null) }}>Confirm decline</button>
                      <button type="button" className="orders-btn orders-btn--ghost orders-btn--sm"
                        onClick={() => setDecliningId(null)}>Keep order</button>
                    </> : (
                      <button type="button" className="orders-btn orders-btn--secondary orders-btn--sm"
                        onClick={() => setDecliningId(kot.kotId)}>Decline</button>
                    )
                  )}
                  {canDecide && cooking && (
                    <button type="button" className="orders-btn orders-btn--primary orders-btn--sm"
                      onClick={() => onAdvanceKotStatus(kot.kotId, KOT_STATUSES.READY)}>Mark Ready</button>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      </section>
    )
  }

  return (
    <section className="orders-ops-view" aria-labelledby="orders-kitchen-heading">
      <div className="orders-entry-header">
        <div className="orders-entry-header__copy">
          <h2 id="orders-kitchen-heading" className="orders-entry-header__title">
            Kitchen Orders (KOT)
          </h2>
          <p className="orders-entry-header__subtitle">
            {showCompleted
              ? 'Completed and cancelled kitchen tickets saved locally.'
              : 'Active preparation queue across Pending, Preparing, and Ready stages.'}
          </p>
        </div>

        <div className="orders-entry-header__actions">
          <div className="orders-pill-row" role="group" aria-label="Kitchen ticket scope">
            <button
              type="button"
              className={`orders-filter-pill${
                !showCompleted ? ' orders-filter-pill--active' : ''
              }`}
              aria-pressed={!showCompleted}
              onClick={() => setShowCompleted(false)}
            >
              Active Queue
            </button>
            <button
              type="button"
              className={`orders-filter-pill${
                showCompleted ? ' orders-filter-pill--active' : ''
              }`}
              aria-pressed={showCompleted}
              onClick={() => setShowCompleted(true)}
            >
              Fulfilled / Cancelled
            </button>
          </div>

          {onBackToOverview && <button
            type="button"
            className="orders-btn orders-btn--secondary"
            onClick={() => onBackToOverview?.()}
          >
            Back to Overview
          </button>}
        </div>
      </div>

      {!canPrepare && (
        <div className="orders-cart-alert orders-cart-alert--warning" role="status">
          <p>
            {workspaceMode ? 'Kitchen queue is read-only.' : <>
            <strong>Read-Only Kitchen View:</strong> You can inspect kitchen tickets; advancing KOT
            preparation status requires kitchen access.</>}
          </p>
        </div>
      )}

      {actionError && (
        <div className="orders-cart-alert orders-cart-alert--error" role="alert">
          <p>{actionError}</p>
          {onDismissError && (
            <button
              type="button"
              className="orders-manage-alert__dismiss"
              onClick={onDismissError}
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {tickets.length === 0 ? (
        <p className="orders-draft-list__empty">
          {showCompleted
            ? 'No fulfilled or cancelled kitchen tickets recorded yet.'
            : 'No active kitchen tickets in the queue.'}
        </p>
      ) : (
        <div className="orders-kot-grid">
          {tickets.map((kot) => {
            const meta = NEXT_STEP_META[kot.status] || {
              nextStatus: null,
              buttonLabel: '',
              statusLabel: kot.status,
            }
            const canAdvanceTicket = meta.nextStatus === KOT_STATUSES.FULFILLED
              ? effectiveCanAdvanceKitchen
              : canPrepare

            const linkedOrder = orderStore?.ordersById?.[kot.orderId] || null
            const linkedSession = orderStore?.sessionsById?.[kot.sessionId] || null
            const canAmendTicket = Boolean(
              effectiveCanAmendOrderService &&
                typeof onAmendOrderService === 'function' &&
                meta.nextStatus &&
                linkedOrder &&
                linkedOrder.status === ORDER_STATUSES.OPEN &&
                !linkedOrder.billId &&
                linkedSession?.status === 'active',
            )
            const isEditingThisTicket = Boolean(canAmendTicket && editingKotId === kot.kotId)

            return (
              <article
                key={kot.kotId}
                className={`orders-kot-card orders-kot-card--${kot.status}`}
              >
                <header className="orders-kot-card__header">
                  <div>
                    <div className="orders-session-order-row__badges">
                      <strong className="orders-draft-list__number">{kot.kotNumber}</strong>
                      <span className="orders-kot-card__order-ref">{formatStaffOrderNumber(kot.orderNumber)}</span>
                    </div>
                  <p className="orders-kot-card__dest">{staffServiceSummary(linkedOrder || kot)}</p>
                  </div>
                  <span className={`orders-kot-status orders-kot-status--${kot.status}`}>
                    {meta.statusLabel}
                  </span>
                </header>

                {(kot.serviceAmendedAt || kot.amendmentNotice) && (
                  <p className="orders-kot-card__amend-notice" role="status">
                    <strong>Routing Amended:</strong>{' '}
                    {kot.amendmentNotice || KOT_AMENDMENT_NOTICE}
                  </p>
                )}

                {kot.status === KOT_STATUSES.CANCELLED && (
                  <div className="orders-kot-card__cancel-notice" role="status">
                    <p>
                      <strong>Cancelled:</strong>{' '}
                      {kot.cancelReason || linkedOrder?.cancelReason || '—'}
                    </p>
                    <p className="orders-draft-list__meta">
                      Prior stage:{' '}
                      {kot.priorStatus || linkedOrder?.priorKitchenStatus || '—'}
                      {kot.cancelledAt
                        ? `, At: ${new Date(kot.cancelledAt).toLocaleString('en-IN', {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })}`
                        : ''}
                      {(kot.cancelledByActorRef || linkedOrder?.cancelledByActorRef)
                        ? `, Actor: ${kot.cancelledByActorRef || linkedOrder?.cancelledByActorRef}`
                        : ''}
                    </p>
                  </div>
                )}

                {isEditingThisTicket && (
                  <InlineServiceAmendmentEditor
                    key={`${linkedOrder.orderId}-${linkedOrder.serviceRevision || 0}`}
                    order={linkedOrder}
                    orderStore={orderStore}
                    tableCatalog={tableCatalog}
                    roomCatalog={roomCatalog}
                    onSave={async (payload) => {
                      const res = await onAmendOrderService(payload)
                      if (res?.ok) {
                        setEditingKotId(null)
                      }
                      return res
                    }}
                    onCancel={() => setEditingKotId(null)}
                  />
                )}

                <ul className="orders-kot-card__items">
                  {kot.items.map((item) => (
                    <li key={item.itemId} className="orders-kot-card__item">
                      <div className="orders-kot-card__item-top">
                        <strong>
                          {item.quantity} × <NonbreakingText text={item.name} />
                        </strong>
                        {item.kitchenStation && (
                          <span className="orders-review-line__station">
                            {item.kitchenStation}
                          </span>
                        )}
                      </div>
                      {item.kitchenNote && (
                        <p className="orders-kot-card__note">Note: {item.kitchenNote}</p>
                      )}
                    </li>
                  ))}
                </ul>

                {kot.generalInstructions && (
                  <p className="orders-kot-card__general-note">
                    <strong>Instructions:</strong> {kot.generalInstructions}
                  </p>
                )}

                {((meta.nextStatus && canAdvanceTicket) ||
                  (canAmendTicket && !isEditingThisTicket)) && (
                  <footer className="orders-kot-card__footer">
                    {meta.nextStatus && canAdvanceTicket && (
                      <button
                        type="button"
                        className="orders-btn orders-btn--primary orders-btn--sm"
                        onClick={() => onAdvanceKotStatus?.(kot.kotId, meta.nextStatus)}
                      >
                        {meta.buttonLabel}
                      </button>
                    )}
                    {canAmendTicket && !isEditingThisTicket && (
                      <button
                        type="button"
                        className="orders-btn orders-btn--secondary orders-btn--sm"
                        onClick={() => setEditingKotId(kot.kotId)}
                      >
                        Amend Routing
                      </button>
                    )}
                  </footer>
                )}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}

export default KitchenOrdersView
