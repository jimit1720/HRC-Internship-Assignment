import { displayDestinationSummary, staffServiceSummary } from '../compactOrders.js'
import { formatStaffOrderNumber } from '../../../services/orderSessionService.js'
import { compactOrderDestination, orderPaymentLabel, orderProgressLabel } from '../compactOrders.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  BILL_STATUSES,
  FULFILLMENT_METHODS,
  getOrderInspectionDetail,
  getSessionInspectionDetail,
  KOT_STATUSES,
  ORDER_STATUSES,
} from '../../../services/orderSessionService'
import {
  hasOrderPermission,
  ORDERS_PERMISSIONS,
} from '../../../services/ordersPermissionAdapter'
import { formatINR } from '../../../services/ordersService'
import { SERVICE_TYPES } from '../../../services/serviceSelectionService'
import {
  getFocusableElements,
  resolveDrawerReturnFocus,
  trapFocusOnTab,
} from './cartFocusTrap'
import InlineServiceAmendmentEditor from './InlineServiceAmendmentEditor'
import { CloseIcon } from './MenuIcons'
import NonbreakingText from './NonbreakingText'
import DiscardOrderAction from './DiscardOrderAction'

function formatTimestamp(isoString) {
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

function getServiceTypeLabel(serviceType) {
  if (serviceType === SERVICE_TYPES.DINE_IN) {
    return 'Dine-In'
  }
  if (serviceType === SERVICE_TYPES.TAKEAWAY) {
    return 'Takeaway'
  }
  if (serviceType === SERVICE_TYPES.ROOM_SERVICE) {
    return 'Room Service'
  }
  return 'Service'
}

/**
 * Keyboard-accessible read-only Inspection Dialog for individual orders
 * (draft vs immutable submitted snapshot) and service sessions.
 */
function OrderSessionDetailDialog({
  dialogState,
  orderStore,
  menuItems = [],
  tableCatalog,
  roomCatalog,
  permissionAdapter = null,
  canViewOrders = false,
  canModifyOrders = false,
  canAmendOrderService = false,
  readOnly = false,
  compact = false,
  tableContext = false,
  actionError = '',
  actionStatus = '',
  onStartRound,
  onCloseSession,
  renderOrderActions,
  onCancelOrder,
  onAmendOrderService,
  onSelectOrder,
  onSelectSession,
  onResumeDraft,
  onClose,
}) {
  const dialogRef = useRef(null)
  const closeBtnRef = useRef(null)
  const onCloseRef = useRef(onClose)
  const savedReturnFocusRef = useRef(null)
  const [editingOrderKey, setEditingOrderKey] = useState(null)

  const effectiveCanViewOrders = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.VIEW_ORDERS)
    : Boolean(canViewOrders)
  const effectiveCanModifyOrders = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.MODIFY_ORDERS)
    : Boolean(canModifyOrders)
  const effectiveCanAmendOrderService = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE)
    : Boolean(canAmendOrderService)
  const canCancelOrders = Boolean(onCancelOrder) &&
    hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.CANCEL_ORDERS)

  const isOpen = Boolean(dialogState && (dialogState.orderId || dialogState.sessionId))
  const returnFocusEl = dialogState?.returnFocusEl || null
  const activeMode = dialogState?.mode || (dialogState?.orderId ? 'order' : 'session')
  const activeOrderId = dialogState?.orderId || null
  const activeSessionId = dialogState?.sessionId || null
  const isInlineAmendOpen = Boolean(
    isOpen && activeMode === 'order' && activeOrderId && editingOrderKey === activeOrderId,
  )

  useEffect(() => {
    onCloseRef.current = onClose
  })

  useEffect(() => {
    if (isOpen && returnFocusEl) {
      savedReturnFocusRef.current = returnFocusEl
    }
  }, [isOpen, returnFocusEl])

  useEffect(() => {
    if (!isOpen) {
      return undefined
    }
    const doc = typeof document !== 'undefined' ? document : null
    const initialActiveEl = doc ? doc.activeElement : null

    ;(closeBtnRef.current || dialogRef.current)?.focus?.()

    const prevOverflow = doc ? doc.body.style.overflow : ''
    if (doc) {
      doc.body.style.overflow = 'hidden'
    }

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current?.()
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

    doc?.addEventListener('keydown', handleKeyDown)
    doc?.addEventListener('focusin', handleFocusIn)

    return () => {
      if (doc) {
        doc.body.style.overflow = prevOverflow
        doc.removeEventListener('keydown', handleKeyDown)
        doc.removeEventListener('focusin', handleFocusIn)
      }
      const triggerEl = savedReturnFocusRef.current || initialActiveEl
      savedReturnFocusRef.current = null
      const target = resolveDrawerReturnFocus({ triggerElement: triggerEl, doc })
      if (target) {
        target.focus?.()
      } else if (
        triggerEl &&
        triggerEl.isConnected &&
        typeof triggerEl.focus === 'function' &&
        (triggerEl.inert || triggerEl.closest?.('[inert], [aria-hidden="true"]'))
      ) {
        queueMicrotask(() => {
          const deferredTarget = resolveDrawerReturnFocus({ triggerElement: triggerEl, doc })
          deferredTarget?.focus?.()
        })
      }
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen || !dialogRef.current || typeof document === 'undefined') {
      return
    }
    if (!dialogRef.current.contains(document.activeElement)) {
      ;(closeBtnRef.current || dialogRef.current)?.focus?.()
    }
  }, [isOpen, activeMode, activeOrderId, activeSessionId])

  const inspectionResult = useMemo(() => {
    if (!isOpen) {
      return null
    }
    if (!effectiveCanViewOrders) {
      return {
        mode: dialogState.mode || (dialogState.orderId ? 'order' : 'session'),
        ok: false,
        error: 'Permission denied: orders.view capability is required to inspect order or session details.',
        detail: null,
      }
    }
    const permOpts = { menuItems, permissionAdapter }
    if (dialogState.mode === 'session' || (!dialogState.orderId && dialogState.sessionId)) {
      const res = getSessionInspectionDetail(orderStore, dialogState.sessionId, permOpts)
      return { mode: 'session', ...res }
    }
    const res = getOrderInspectionDetail(orderStore, dialogState.orderId, permOpts)
    return { mode: 'order', ...res }
  }, [isOpen, effectiveCanViewOrders, dialogState, orderStore, menuItems, permissionAdapter])

  if (!isOpen || !inspectionResult) {
    return null
  }

  const isOrderMode = inspectionResult.mode === 'order'
  const detail = inspectionResult.ok ? inspectionResult.detail : null
  const canCancelThisOrder = !readOnly && isOrderMode && canCancelOrders &&
    detail?.order?.status === ORDER_STATUSES.OPEN && !detail.order.billId &&
    detail.session?.status === 'active' && detail.kot &&
    [KOT_STATUSES.PENDING, KOT_STATUSES.PREPARING, KOT_STATUSES.READY].includes(detail.kot.status)

  const canAmendThisOrder = Boolean(
    !readOnly &&
      isOrderMode &&
      detail &&
      effectiveCanAmendOrderService &&
      typeof onAmendOrderService === 'function' &&
      detail.order?.status === ORDER_STATUSES.OPEN &&
      !detail.order?.billId &&
      detail.session?.status === 'active' &&
      detail.kot &&
      (detail.kot.status === KOT_STATUSES.PENDING ||
        detail.kot.status === KOT_STATUSES.PREPARING ||
        detail.kot.status === KOT_STATUSES.READY),
  )

  return (
    <div className="orders-modal-overlay" role="presentation">
      <div className="orders-modal-backdrop" aria-hidden="true" onClick={onClose} />
      <div
        ref={dialogRef}
        className={`orders-modal-dialog orders-modal-dialog--wide${tableContext ? ' orders-table-inspection' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="orders-inspection-dialog-title"
        tabIndex={-1}
      >
        <header className="orders-modal-dialog__header">
          <div>
            {compact && isOrderMode && detail ? (
              <h2 id="orders-inspection-dialog-title" className="orders-modal-dialog__title">
                Order {formatStaffOrderNumber(detail.order.orderNumber)}
              </h2>
            ) : isOrderMode && detail ? (
              <>
                <span className="orders-modal-dialog__eyebrow">
                  {detail.isDraft
                    ? 'Unsubmitted Order'
                    : detail.order.status === ORDER_STATUSES.CANCELLED
                      ? detail.isDraftDiscard
                        ? 'Discarded Before Submission'
                        : 'Cancelled Order Record (Read-Only)'
                      : 'Confirmed Order Record (Read-Only)'}
                </span>
                <div className="orders-modal-dialog__badges">
                  <span
                    className={`orders-lifecycle-badge orders-lifecycle-badge--${detail.statuses.lifecycle.id}`}
                  >
                    {detail.statuses.lifecycle.label}
                  </span>
                  <span className="orders-kot-badge">
                    {detail.kot
                      ? `${detail.kot.kotNumber}, ${detail.statuses.kitchen.label}`
                      : `Kitchen: ${detail.statuses.kitchen.label}`}
                  </span>
                  <span className="orders-bill-badge">
                    {detail.bill
                      ? `${detail.bill.billNumber}, ${detail.statuses.billing.label}`
                      : detail.statuses.billing.label}
                  </span>
                </div>
                <h2 id="orders-inspection-dialog-title" className="orders-modal-dialog__title">
                  Order {formatStaffOrderNumber(detail.order.orderNumber)} ({staffServiceSummary(detail.order)})
                </h2>
              </>
            ) : !isOrderMode && detail ? (
              <>
                <span className="orders-modal-dialog__eyebrow">
                  Session status:{' '}
                  {detail.session.status === 'closed' ? 'Closed' : 'Active'}
                </span>
                <h2 id="orders-inspection-dialog-title" className="orders-modal-dialog__title">
                  {staffServiceSummary(detail.session)}
                </h2>
              </>
            ) : (
              <>
                <span className="orders-modal-dialog__eyebrow">Inspection Unavailable</span>
                <h2 id="orders-inspection-dialog-title" className="orders-modal-dialog__title">
                  Record Details
                </h2>
              </>
            )}
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            className="orders-cart-drawer__close"
            aria-label="Close details dialog"
            onClick={onClose}
          >
            <CloseIcon size={18} />
          </button>
        </header>

        <div className="orders-modal-dialog__body">
          {compact && !readOnly && actionError && <p role="alert">{actionError}</p>}
          {compact && !readOnly && actionStatus && !actionError && <p role="status">{actionStatus}</p>}
          {!inspectionResult.ok || !detail ? (
            <div className="orders-cart-alert orders-cart-alert--error" role="alert">
              <p>{inspectionResult.error || 'Requested record could not be found.'}</p>
            </div>
          ) : compact && isOrderMode ? (
            <>
              <p className="orders-inspection-service">{compactOrderDestination(detail.order)}</p>
              <dl className="orders-detail-meta">
                <div><dt>Server</dt><dd>{detail.order.serverName || '—'}</dd></div>
                <div><dt>Placed</dt><dd>{formatTimestamp(detail.order.confirmedAt)}</dd></div>
                <div><dt>Order status</dt><dd><span className="orders-compact-status" data-status={detail.kot?.status}>{orderProgressLabel(detail.order, detail.kot)}</span></dd></div>
                <div><dt>Payment status</dt><dd>{detail.order.status === ORDER_STATUSES.DECLINED ? detail.bill ? 'Needs reconciliation' : 'No charge' : orderPaymentLabel(detail.bill, detail.order)}</dd></div>
              </dl>
              <table className="orders-inspection-items" aria-label="Ordered items">
                <thead><tr><th scope="col">Item</th><th scope="col">Qty</th><th scope="col">Amount</th></tr></thead>
                <tbody>{detail.items.map((item) => (
                  <tr key={item.itemId}>
                    <td><strong>{item.name}</strong>
                      {item.kitchenNote && <p><b>Note:</b> {item.kitchenNote}</p>}
                    </td>
                    <td>{item.quantity}</td><td>{formatINR(item.lineTotal)}</td>
                  </tr>
                ))}</tbody>
              </table>
              {detail.order.generalInstructions && <p className="orders-inspection-note"><strong>Special Instructions:</strong> {detail.order.generalInstructions}</p>}
              <p className="orders-detail-subtotal"><strong>Subtotal</strong> {formatINR(detail.subtotalINR)}</p>
              {canAmendThisOrder && !isInlineAmendOpen && (
                <button type="button" className="orders-btn orders-btn--secondary orders-btn--sm orders-inspection-edit"
                  onClick={() => setEditingOrderKey(detail.order.orderId)}>Edit Service</button>
              )}
              {isInlineAmendOpen && canAmendThisOrder && (
                <InlineServiceAmendmentEditor order={detail.order} orderStore={orderStore} tableCatalog={tableCatalog}
                  roomCatalog={roomCatalog} onCancel={() => setEditingOrderKey(null)} onSave={async (payload) => {
                    const result = await onAmendOrderService(payload)
                    if (result.ok) setEditingOrderKey(null)
                    return result
                  }} />
              )}
              {!readOnly && renderOrderActions?.(detail)}
              {canCancelThisOrder && (
                <details className="orders-inspection-cancel" key={detail.order.orderId}>
                  <summary>Cancel Order</summary>
                  <form className="orders-compact-toolbar" onSubmit={(event) => {
                    event.preventDefault()
                    const reason = new FormData(event.currentTarget).get('reason')
                    onCancelOrder({ orderId: detail.order.orderId, reason,
                      expectedStatus: detail.order.status, expectedKotStatus: detail.kot.status,
                      expectedUpdatedAt: detail.order.updatedAt, expectedServiceRevision: detail.order.serviceRevision })
                  }}>
                    <label>Cancellation reason <input name="reason" required maxLength={240} /></label>
                    <button type="submit" className="orders-btn orders-btn--secondary orders-btn--sm">Confirm cancellation</button>
                  </form>
                </details>
              )}
            </>
          ) : compact ? (
            <>
              <dl className="orders-detail-meta">
                <div><dt>Unbilled subtotal</dt><dd>{formatINR(detail.unbilledSubtotalINR)}</dd></div>
                <div><dt>Billed, awaiting payment</dt><dd>{formatINR(detail.billedUnsettledINR)}</dd></div>
                <div><dt>Settled subtotal</dt><dd>{formatINR(detail.settledINR)}</dd></div>
              </dl>
              {onCloseSession && detail.session.status === 'active' && !detail.canClose && (
                <section aria-label="Session closure requirements">
                  <h3>Before closing this session</h3>
                  <ul>{detail.closeBlockReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
                </section>
              )}
              <ul className="orders-detail-items">
                {detail.orderRows.map(({ order, kot, bill, subtotalINR, isDraft }) => (
                  <li key={order.orderId} className="orders-detail-item">
                    <div className="orders-detail-item__main">
                      <div className="orders-session-order-row__badges">
                        <strong>{formatStaffOrderNumber(order.orderNumber)}</strong>
                        <span>{isDraft ? 'In progress' : orderProgressLabel(order, kot)}</span>
                        {!isDraft && <span>{orderPaymentLabel(bill, order)}</span>}
                      </div>
                      <strong>{formatINR(subtotalINR)}</strong>
                    </div>
                    {isDraft && !readOnly && effectiveCanModifyOrders && onResumeDraft && (
                      <button type="button" className="orders-btn orders-btn--secondary orders-btn--sm"
                        onClick={() => onResumeDraft(order.orderId)}>Resume Order</button>
                    )}
                    {isDraft && !readOnly && canCancelOrders && (
                      <DiscardOrderAction order={order} onDiscard={onCancelOrder} />
                    )}
                    <button type="button" className="orders-btn orders-btn--ghost orders-btn--sm"
                      onClick={() => onSelectOrder(order.orderId)}>View Order</button>
                  </li>
                ))}
              </ul>
            </>
          ) : isOrderMode ? (
            <>
              <div
                className={`orders-detail-banner ${
                  detail.isDraft
                    ? 'orders-detail-banner--draft'
                    : 'orders-detail-banner--readonly'
                }`}
              >
                <strong>Order Status</strong>{' '}
                {detail.snapshotNote}
              </div>

              <section className="orders-detail-section" aria-label="Service and timeline metadata">
                <div className="orders-detail-section__head">
                  <h3 className="orders-detail-section__title">Service &amp; Timestamps</h3>
                  {canAmendThisOrder && !isInlineAmendOpen && (
                    <button
                      type="button"
                      className="orders-btn orders-btn--secondary orders-btn--sm"
                      onClick={() => setEditingOrderKey(detail.order.orderId)}
                    >
                      Amend Service / Routing
                    </button>
                  )}
                </div>

                {isInlineAmendOpen && canAmendThisOrder && (
                  <InlineServiceAmendmentEditor
                    key={`${detail.order.orderId}-${detail.order.serviceRevision || 0}`}
                    order={detail.order}
                    orderStore={orderStore}
                    tableCatalog={tableCatalog}
                    roomCatalog={roomCatalog}
                    onSave={async (payload) => {
                      const res = await onAmendOrderService(payload)
                      if (res?.ok) {
                        setEditingOrderKey(null)
                      }
                      return res
                    }}
                    onCancel={() => setEditingOrderKey(null)}
                  />
                )}

                <dl className="orders-detail-meta-grid">
                  <div>
                    <dt>Service Type</dt>
                    <dd>
                      {getServiceTypeLabel(detail.order.serviceType)}
                      {detail.fulfillment?.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY
                        ? ' (Table-Linked Takeaway Packaging, Combined Table Bill)'
                        : ''}
                    </dd>
                  </div>
                  <div>
                    <dt>{detail.hasServiceAmendments ? 'Current Routing' : 'Destination'}</dt>
                    <dd>{staffServiceSummary(detail.order)}</dd>
                  </div>
                  {detail.hasServiceAmendments && (
                    <div>
                      <dt>Original Routing (At Confirmation)</dt>
                      <dd>{staffServiceSummary({ serviceType: detail.originalServiceType, serviceDetails: detail.originalServiceDetails })}</dd>
                    </div>
                  )}
                  {detail.fulfillment?.linkedTakeawayToken && (
                    <div>
                      <dt>Linked Takeaway Token</dt>
                      <dd>
                        {detail.fulfillment.linkedTakeawayToken}
                        {detail.fulfillment.tokenRetired ? ' (Retired)' : ' (Active)'}
                      </dd>
                    </div>
                  )}
                  {detail.serviceDetails?.guestName && (
                    <div>
                      <dt>Guest Name</dt>
                      <dd>{detail.serviceDetails.guestName}</dd>
                    </div>
                  )}
                  {detail.serviceDetails?.customerName && (
                    <div>
                      <dt>Pickup Name</dt>
                      <dd>{detail.serviceDetails.customerName}</dd>
                    </div>
                  )}
                  {detail.serviceDetails?.phone && (
                    <div>
                      <dt>Phone</dt>
                      <dd>{detail.serviceDetails.phone}</dd>
                    </div>
                  )}
                  {detail.serviceDetails?.stayRef && !detail.serviceDetails.isMockStayRef && (
                    <div>
                      <dt>Stay Reference</dt>
                      <dd>
                        {detail.serviceDetails.stayRef}

                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>Created</dt>
                    <dd>{formatTimestamp(detail.order.createdAt)}</dd>
                  </div>
                  {detail.order.confirmedAt && (
                    <div>
                      <dt>Confirmed to Kitchen</dt>
                      <dd>{formatTimestamp(detail.order.confirmedAt)}</dd>
                    </div>
                  )}
                  {detail.order.billedAt && (
                    <div>
                      <dt>Sent to Billing</dt>
                      <dd>{formatTimestamp(detail.order.billedAt)}</dd>
                    </div>
                  )}
                  {detail.order.settledAt && (
                    <div>
                      <dt>Settled</dt>
                      <dd>{formatTimestamp(detail.order.settledAt)}</dd>
                    </div>
                  )}
                  {detail.order.cancelledAt && (
                    <div>
                      <dt>{detail.isDraftDiscard ? 'Discarded' : 'Cancelled'}</dt>
                      <dd>{formatTimestamp(detail.order.cancelledAt)}</dd>
                    </div>
                  )}
                  {detail.order.status === ORDER_STATUSES.CANCELLED && (
                    <div>
                      <dt>Cancellation Type</dt>
                      <dd>
                        {detail.isDraftDiscard
                          ? 'Discarded Before Submission'
                          : 'Confirmed Order Cancelled'}
                      </dd>
                    </div>
                  )}
                  {detail.order.status === ORDER_STATUSES.CANCELLED &&
                    detail.order.cancelReason && (
                      <div>
                        <dt>Cancellation Reason</dt>
                        <dd>{detail.isDraftDiscard && detail.order.cancelReason === 'Draft discarded (not submitted)' ? 'Discarded before submission' : detail.order.cancelReason}</dd>
                      </div>
                    )}
                  {detail.order.status === ORDER_STATUSES.CANCELLED &&
                    !detail.isDraftDiscard &&
                    detail.cancellationAudit?.priorKitchenStatus && (
                      <div>
                        <dt>Prior Kitchen Status</dt>
                        <dd>{detail.cancellationAudit.priorKitchenStatus}</dd>
                      </div>
                    )}
                  {detail.order.status === ORDER_STATUSES.CANCELLED &&
                    detail.cancellationAudit?.actorRef && (
                      <div>
                        <dt>Cancelled By</dt>
                        <dd>{detail.cancellationAudit.actorRef}</dd>
                      </div>
                    )}
                </dl>
              </section>

              {detail.generalInstructions && (
                <section className="orders-detail-section" aria-label="General instructions">
                  <h3 className="orders-detail-section__title">General Instructions</h3>
                  <p className="orders-detail-instructions">{detail.generalInstructions}</p>
                </section>
              )}

              <section className="orders-detail-section" aria-label="Order items">
                <div className="orders-detail-section__head">
                  <h3 className="orders-detail-section__title">
                    {detail.isDraft
                      ? 'Order Items'
                      : detail.lineSource === 'discarded-draft-snapshot'
                        ? 'Discarded Order Items'
                        : 'Submitted Items'}{' '}
                    ({detail.totalQuantity})
                  </h3>
                </div>

                {detail.items.length === 0 ? (
                  <p className="orders-draft-list__empty">
                    {detail.isDraft
                      ? 'No items in this order yet.'
                      : 'No line items recorded on this order.'}
                  </p>
                ) : (
                  <ul className="orders-detail-items">
                    {detail.items.map((item) => (
                      <li key={item.itemId} className="orders-detail-item">
                        <div className="orders-detail-item__main">
                          <div>
                            <strong className="orders-detail-item__name">
                              {item.quantity} × <NonbreakingText text={item.name} />
                            </strong>
                            <div className="orders-detail-item__sub">
                              <span>{formatINR(item.unitPrice)} each</span>
                              {item.portion && <span>, {item.portion}</span>}
                              {item.kitchenStation && <span>, {item.kitchenStation}</span>}
                            </div>
                          </div>
                          <strong className="orders-detail-item__total">
                            {formatINR(item.lineTotal)}
                          </strong>
                        </div>
                        {item.kitchenNote && (
                          <p className="orders-kot-card__note">
                            Kitchen Note: {item.kitchenNote}
                          </p>
                        )}
                        {detail.isDraft && item.statusMessage && (
                          <p className="orders-detail-item__warn">{item.statusMessage}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}

                <div className="orders-detail-subtotal">
                  <span>
                    {detail.isDraft
                      ? 'Estimated Subtotal'
                      : detail.lineSource === 'discarded-draft-snapshot'
                        ? 'Estimated Subtotal (Not Charged)'
                        : 'Submitted Item Subtotal'}
                  </span>
                  <strong>{formatINR(detail.subtotalINR)}</strong>
                </div>
                <p className="orders-detail-tax-note">
                  Pre-tax item subtotal only — tax, discounts, and payment are handled externally in Billing.
                </p>
              </section>

              {detail.kot && (
                <section className="orders-detail-section" aria-label="Linked kitchen ticket">
                  <h3 className="orders-detail-section__title">
                    Linked Kitchen Ticket ({detail.kot.kotNumber})
                  </h3>
                  <p className="orders-draft-list__meta">
                    Current Kitchen Status: <strong>{detail.statuses.kitchen.label}</strong>
                  </p>
                  {detail.kotHistory.length > 0 && (
                    <ol className="orders-detail-history">
                      {detail.kotHistory.map((entry, idx) => (
                        <li key={`${entry.status}-${entry.at}-${idx}`}>
                          <div>
                            <span className="orders-detail-history__status">{entry.status}</span>
                            {entry.priorStatus && (
                              <span className="orders-draft-list__meta">
                                {' '}
                                (from {entry.priorStatus})
                              </span>
                            )}
                            {entry.reason && (
                              <div className="orders-draft-list__meta">
                                Reason: {entry.reason}
                                {entry.actorRef ? `, Actor: ${entry.actorRef}` : ''}
                              </div>
                            )}
                          </div>
                          <span className="orders-detail-history__time">
                            {formatTimestamp(entry.at)}
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              )}

              {detail.bill && (
                <section className="orders-detail-section" aria-label="Linked billing record">
                  <h3 className="orders-detail-section__title">
                    Billing Reference ({detail.bill.billNumber})
                  </h3>
                  <dl className="orders-detail-meta-grid">
                    <div>
                      <dt>Settlement Status</dt>
                      <dd>
                        {detail.bill.status === BILL_STATUSES.SETTLED ? 'Settled' : 'Unsettled'}
                      </dd>
                    </div>
                    <div>
                      <dt>Billing Source</dt>
                      <dd>{detail.bill.isMock ? 'Simulated Billing' : 'External Billing'}</dd>
                    </div>
                    <div>
                      <dt>Orders Covered</dt>
                      <dd>{(detail.bill.orderNumbers || []).map(formatStaffOrderNumber).join(', ') || formatStaffOrderNumber(detail.order.orderNumber)}</dd>
                    </div>
                    <div>
                      <dt>Billed Item Subtotal</dt>
                      <dd>{formatINR(detail.bill.subtotalINR)}</dd>
                    </div>
                    <div>
                      <dt>Bill Created</dt>
                      <dd>{formatTimestamp(detail.bill.createdAt)}</dd>
                    </div>
                    {detail.bill.settledAt && (
                      <div>
                        <dt>Bill Settled</dt>
                        <dd>{formatTimestamp(detail.bill.settledAt)}</dd>
                      </div>
                    )}
                  </dl>
                </section>
              )}

              {detail.serviceAmendmentHistory?.length > 0 && (
                <section
                  className="orders-detail-section"
                  aria-label="Service and routing amendment audit history"
                >
                  <h3 className="orders-detail-section__title">
                    Service &amp; Routing Audit History ({detail.serviceAmendmentHistory.length})
                  </h3>
                  <ol className="orders-detail-history">
                    {detail.serviceAmendmentHistory.map((entry) => (
                      <li key={entry.amendmentId || `${entry.revision}-${entry.amendedAt}`}>
                        <div>
                          <strong>
                            Rev {entry.revision}
                            {entry.scope === 'whole-session' ? ' (Whole Session)' : ''}
                          </strong>
                          : {displayDestinationSummary(entry.previous?.destinationSummary)} →{' '}
                          <strong>{displayDestinationSummary(entry.current?.destinationSummary)}</strong>
                          <div className="orders-draft-list__meta">
                            Reason: {entry.reason}
                            {entry.actorRef ? `, Actor: ${entry.actorRef}` : ''}
                            {entry.previous?.token || entry.current?.token
                              ? `, Token: ${entry.previous?.token || 'none'} → ${entry.current?.token || 'none'}`
                              : ''}
                          </div>
                        </div>
                        <span className="orders-detail-history__time">
                          {formatTimestamp(entry.amendedAt)}
                        </span>
                      </li>
                    ))}
                  </ol>
                </section>
              )}
            </>
          ) : (
            <>
              <section className="orders-detail-section" aria-label="Session overview">
                <h3 className="orders-detail-section__title">Session Details</h3>
                <dl className="orders-detail-meta-grid">
                  <div>
                    <dt>Service Type</dt>
                    <dd>{getServiceTypeLabel(detail.session.serviceType)}</dd>
                  </div>
                  <div>
                    <dt>Destination</dt>
                    <dd>{staffServiceSummary(detail.session)}</dd>
                  </div>
                  {detail.session.destination?.guestName && (
                    <div>
                      <dt>Guest Name</dt>
                      <dd>{detail.session.destination.guestName}</dd>
                    </div>
                  )}
                  {detail.session.destination?.customerName && (
                    <div>
                      <dt>Pickup Name</dt>
                      <dd>{detail.session.destination.customerName}</dd>
                    </div>
                  )}
                  {detail.session.destination?.stayRef && !detail.session.destination.isMockStayRef && (
                    <div>
                      <dt>Stay Reference</dt>
                      <dd>
                        {detail.session.destination.stayRef}

                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>Session Opened</dt>
                    <dd>{formatTimestamp(detail.session.createdAt)}</dd>
                  </div>
                  <div>
                    <dt>Last Updated</dt>
                    <dd>{formatTimestamp(detail.session.updatedAt)}</dd>
                  </div>
                  {detail.session.closedAt && (
                    <div>
                      <dt>Closed</dt>
                      <dd>{formatTimestamp(detail.session.closedAt)}</dd>
                    </div>
                  )}
                </dl>

                {detail.session.serviceType !== SERVICE_TYPES.TAKEAWAY && (
                  <p className="orders-session-card__close-note">
                    <strong>Closure Readiness:</strong>{' '}
                    {detail.canClose
                      ? 'Ready to close.'
                      : detail.closeBlockReasons.join(' ')}
                  </p>
                )}
              </section>

              <section className="orders-detail-section" aria-label="Session financial breakdown">
                <h3 className="orders-detail-section__title">Session Item Subtotals</h3>
                <div className="orders-detail-totals-grid">
                  <div className="orders-detail-total-box">
                    <span>Unbilled Submitted</span>
                    <strong>{formatINR(detail.unbilledSubtotalINR)}</strong>
                  </div>
                  <div className="orders-detail-total-box">
                    <span>Billed, Unsettled</span>
                    <strong>{formatINR(detail.billedUnsettledINR)}</strong>
                  </div>
                  <div className="orders-detail-total-box">
                    <span>Settled</span>
                    <strong>{formatINR(detail.settledINR)}</strong>
                  </div>
                  {detail.draftOrder && (
                    <div className="orders-detail-total-box orders-detail-total-box--draft">
                      <span>Estimated Unsubmitted Subtotal</span>
                      <strong>{formatINR(detail.draftEstimateINR)}</strong>
                    </div>
                  )}
                </div>
                <p className="orders-detail-tax-note">
                  Pre-tax item subtotals only (cancelled orders excluded) — tax, discounts, and payment are handled externally in Billing.
                </p>
              </section>

              <section className="orders-detail-section" aria-label="Orders in session">
                <h3 className="orders-detail-section__title">
                  Orders in This Session ({detail.orderRows.length})
                </h3>
                {detail.orderRows.length === 0 ? (
                  <p className="orders-draft-list__empty">No orders recorded in this session.</p>
                ) : (
                  <ul className="orders-detail-items">
                    {detail.orderRows.map((row) => (
                      <li key={row.order.orderId} className="orders-detail-item">
                        <div className="orders-detail-item__main">
                          <div>
                            <div className="orders-session-order-row__badges">
                              <strong className="orders-draft-list__number">
                                {formatStaffOrderNumber(row.order.orderNumber)}
                              </strong>
                              <span
                                className={`orders-lifecycle-badge orders-lifecycle-badge--${row.statuses.lifecycle.id}`}
                              >
                                {row.statuses.lifecycle.label}
                              </span>
                              <span className="orders-kot-badge">
                                {row.kot
                                  ? `${row.kot.kotNumber}, ${row.statuses.kitchen.label}`
                                  : row.statuses.kitchen.label}
                              </span>
                              <span className="orders-bill-badge">
                                {row.bill
                                  ? `${row.bill.billNumber}, ${row.statuses.billing.label}`
                                  : row.statuses.billing.label}
                              </span>
                            </div>
                            <p className="orders-draft-list__meta">
                              {row.totalQuantity} {row.totalQuantity === 1 ? 'item' : 'items'}, {' '}
                              {formatINR(row.subtotalINR)}
                              {row.isDraft ? ' (estimate)' : ''}
                              {row.order.status === ORDER_STATUSES.CANCELLED
                                ? ' (excluded from totals)'
                                : ''}
                            </p>
                            {row.order.fulfillment?.method ===
                              FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY && (
                              <p className="orders-session-card__takeaway-note">
                                {staffServiceSummary(row.order)}
                              </p>
                            )}
                          </div>
                          <button
                            type="button"
                            className="orders-btn orders-btn--secondary orders-btn--sm"
                            onClick={() => onSelectOrder?.(row.order.orderId)}
                          >
                            Inspect Order
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>

        <footer className="orders-modal-dialog__footer">
          <div className="orders-item-details-actions">
            {isOrderMode && detail?.session && (
              <button
                type="button"
                className="orders-btn orders-btn--secondary orders-btn--sm"
                onClick={() => onSelectSession?.(detail.session.sessionId)}
              >
                {tableContext ? 'Back to Session' : 'View Session Summary'}
              </button>
            )}
            {compact && !isOrderMode && detail?.session && detail.canAddNewOrder && onStartRound && (
              <button type="button" className="orders-btn orders-btn--secondary orders-btn--sm"
                onClick={() => onStartRound(detail.session.sessionId)}>Add Order</button>
            )}
            {compact && !isOrderMode && detail?.session?.status === 'active' && onCloseSession && (
              <button type="button" className="orders-btn orders-btn--secondary orders-btn--sm"
                disabled={!detail.canClose} onClick={() => onCloseSession(detail.session.sessionId)}>Close Session</button>
            )}
            {!readOnly && isOrderMode && detail?.isDraft && canCancelOrders && (
              <DiscardOrderAction key={detail.order.orderId} order={detail.order} onDiscard={onCancelOrder} />
            )}
            {!readOnly && isOrderMode && detail?.isDraft && effectiveCanModifyOrders && onResumeDraft && (
              <button
                type="button"
                className="orders-btn orders-btn--primary orders-btn--sm"
                onClick={() => onResumeDraft(detail.order.orderId)}
              >
                Resume Order
              </button>
            )}
          </div>
          <button
            type="button"
            className="orders-btn orders-btn--ghost orders-btn--sm"
            onClick={onClose}
          >
            {tableContext ? 'Back to Table' : 'Close'}
          </button>
        </footer>
      </div>
    </div>
  )
}

export default OrderSessionDetailDialog
