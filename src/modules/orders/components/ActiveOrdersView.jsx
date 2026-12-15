import { staffServiceSummary } from '../compactOrders.js'
import { formatStaffOrderNumber } from '../../../services/orderSessionService.js'
import { useCallback, useMemo, useState } from 'react'
import { reconcileCartWithCatalog } from '../../../services/cartService'
import {
  BILL_STATUSES,
  BILLING_FILTER_STATES,
  CANCELLATION_TYPES,
  FULFILLMENT_METHODS,
  getOrderIndependentStatuses,
  KITCHEN_FILTER_STATUSES,
  KOT_STATUSES,
  MAX_CANCEL_REASON_LENGTH,
  ORDER_STATUSES,
  queryActiveSessionsAndOrders,
} from '../../../services/orderSessionService'
import {
  hasOrderPermission,
  ORDERS_PERMISSIONS,
} from '../../../services/ordersPermissionAdapter'
import { formatINR } from '../../../services/ordersService'
import { SERVICE_TYPES } from '../../../services/serviceSelectionService'
import { SearchIcon } from './MenuIcons'
import OrderSessionDetailDialog from './OrderSessionDetailDialog'

const SERVICE_FILTERS = [
  { id: 'all', label: 'All Services' },
  { id: SERVICE_TYPES.DINE_IN, label: 'Dine-In' },
  { id: SERVICE_TYPES.TAKEAWAY, label: 'Takeaway' },
  { id: SERVICE_TYPES.ROOM_SERVICE, label: 'Room Service' },
]

const LIFECYCLE_FILTERS = [
  { id: 'all', label: 'All Order States' },
  { id: ORDER_STATUSES.DRAFT, label: 'Unsubmitted' },
  { id: ORDER_STATUSES.OPEN, label: 'Open (Confirmed)' },
  { id: ORDER_STATUSES.BILLED, label: 'Billed' },
  { id: ORDER_STATUSES.CANCELLED, label: 'Cancelled' },
]

const KITCHEN_FILTERS = [
  { id: KITCHEN_FILTER_STATUSES.ALL, label: 'All Kitchen States' },
  { id: KITCHEN_FILTER_STATUSES.NONE, label: 'Not Sent' },
  { id: KITCHEN_FILTER_STATUSES.PENDING, label: 'Pending' },
  { id: KITCHEN_FILTER_STATUSES.PREPARING, label: 'Preparing' },
  { id: KITCHEN_FILTER_STATUSES.READY, label: 'Ready' },
  { id: KITCHEN_FILTER_STATUSES.FULFILLED, label: 'Fulfilled' },
  { id: KITCHEN_FILTER_STATUSES.CANCELLED, label: 'Cancelled' },
]

const BILLING_FILTERS = [
  { id: BILLING_FILTER_STATES.ALL, label: 'All Billing States' },
  { id: BILLING_FILTER_STATES.UNBILLED, label: 'Unbilled' },
  { id: BILLING_FILTER_STATES.UNSETTLED, label: 'Billed, Unsettled' },
  { id: BILLING_FILTER_STATES.SETTLED, label: 'Settled' },
  { id: BILLING_FILTER_STATES.NOT_APPLICABLE, label: 'Unsubmitted / Cancelled' },
]

/**
 * Active Sessions & Orders Workspace.
 *
 * Displays persisted active sessions, drafts, open kitchen orders, and bills with
 * multi-criteria search/filtering, session-context preservation, read-only order/session
 * inspection, round addition, billing handoff, and explicit guarded session closure.
 */
function ActiveOrdersView({
  orderStore,
  menuItems = [],
  tableCatalog,
  roomCatalog,
  permissionAdapter = null,
  canManageOrders = false,
  canViewOrders,
  canCreateOrders,
  canModifyOrders,
  canCancelOrders,
  canAmendOrderService,
  canCloseSessions,
  canRequestBilling,
  canSettleBilling,
  billingAdapter = null,
  unresolvedBillingIntents = [],
  billingIntentError = '',
  actionError = '',
  actionStatus = '',
  onDismissActionFeedback,
  onBackToOverview,
  onOpenNewOrder,
  onResumeDraft,
  onStartOrderInSession,
  onCancelOrder,
  onFulfillOrder,
  onAmendOrderService,
  onRequestBilling,
  onSettleBill,
  onCloseSession,
  onModalOpenChange,
  detailDialogState: controlledDetailDialogState,
  onDetailDialogStateChange,
}) {
  const [searchQuery, setSearchQuery] = useState('')
  const [serviceFilter, setServiceFilter] = useState('all')
  const [orderStatusFilter, setOrderStatusFilter] = useState('all')
  const [kitchenStatusFilter, setKitchenStatusFilter] = useState(KITCHEN_FILTER_STATUSES.ALL)
  const [billingStateFilter, setBillingStateFilter] = useState(BILLING_FILTER_STATES.ALL)
  const [selectedRoomOrderIdsBySession, setSelectedRoomOrderIdsBySession] = useState({})
  const [internalDetailDialogState, setInternalDetailDialogState] = useState(null)
  const [pendingCancel, setPendingCancel] = useState(null)

  const isDetailDialogControlled = typeof onDetailDialogStateChange === 'function'
  const activeDetailDialogState = isDetailDialogControlled
    ? controlledDetailDialogState ?? null
    : internalDetailDialogState

  const setDetailDialogState = useCallback(
    (nextOrUpdater) => {
      if (isDetailDialogControlled) {
        onDetailDialogStateChange(nextOrUpdater)
      } else {
        setInternalDetailDialogState(nextOrUpdater)
      }
    },
    [isDetailDialogControlled, onDetailDialogStateChange],
  )

  const resolveCapability = useCallback(
    (explicitProp, permissionKey) => {
      if (permissionAdapter) {
        return hasOrderPermission(permissionAdapter, permissionKey)
      }
      if (typeof explicitProp === 'boolean') {
        return explicitProp
      }
      return Boolean(canManageOrders)
    },
    [permissionAdapter, canManageOrders],
  )

  const effectiveCanViewOrders = resolveCapability(
    canViewOrders,
    ORDERS_PERMISSIONS.VIEW_ORDERS,
  )
  const effectiveCanCreateOrders = resolveCapability(
    canCreateOrders,
    ORDERS_PERMISSIONS.CREATE_ORDERS,
  )
  const effectiveCanModifyOrders = resolveCapability(
    canModifyOrders,
    ORDERS_PERMISSIONS.MODIFY_ORDERS,
  )
  const effectiveCanCancelOrders = resolveCapability(
    canCancelOrders,
    ORDERS_PERMISSIONS.CANCEL_ORDERS,
  )
  const effectiveCanAmendOrderService = resolveCapability(
    canAmendOrderService,
    ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE,
  )
  const effectiveCanCloseSessions = resolveCapability(
    canCloseSessions,
    ORDERS_PERMISSIONS.CLOSE_SESSIONS,
  )
  const effectiveCanRequestBilling = resolveCapability(
    canRequestBilling,
    ORDERS_PERMISSIONS.REQUEST_BILLING,
  )
  const effectiveCanSettleBilling = resolveCapability(
    canSettleBilling,
    ORDERS_PERMISSIONS.SETTLE_BILLING,
  )

  const hasActiveFilters =
    searchQuery.trim() !== '' ||
    serviceFilter !== 'all' ||
    orderStatusFilter !== 'all' ||
    kitchenStatusFilter !== KITCHEN_FILTER_STATUSES.ALL ||
    billingStateFilter !== BILLING_FILTER_STATES.ALL

  const queryResult = useMemo(() => {
    if (!effectiveCanViewOrders) {
      return {
        ok: false,
        error:
          'Permission denied: orders.view capability is required to view active orders and sessions.',
        sessions: [],
        retiredTokenMatch: null,
        historyMatchCount: 0,
        totalActiveSessions: 0,
      }
    }
    return queryActiveSessionsAndOrders(orderStore, {
      searchQuery,
      serviceType: serviceFilter,
      orderStatus: orderStatusFilter,
      kitchenStatus: kitchenStatusFilter,
      billingState: billingStateFilter,
      menuItems,
      permissionAdapter,
    })
  }, [
    effectiveCanViewOrders,
    orderStore,
    searchQuery,
    serviceFilter,
    orderStatusFilter,
    kitchenStatusFilter,
    billingStateFilter,
    menuItems,
    permissionAdapter,
  ])

  const activeSessions = queryResult.ok ? queryResult.sessions : []

  function resetAllFilters() {
    setSearchQuery('')
    setServiceFilter('all')
    setOrderStatusFilter('all')
    setKitchenStatusFilter(KITCHEN_FILTER_STATUSES.ALL)
    setBillingStateFilter(BILLING_FILTER_STATES.ALL)
  }

  function openOrderDialog(orderId, triggerEl) {
    const next = {
      mode: 'order',
      orderId,
      sessionId: null,
      returnFocusEl: triggerEl || null,
    }
    setDetailDialogState(next)
    onModalOpenChange?.(true)
  }

  function openSessionDialog(sessionId, triggerEl) {
    const next = {
      mode: 'session',
      orderId: null,
      sessionId,
      returnFocusEl: triggerEl || null,
    }
    setDetailDialogState(next)
    onModalOpenChange?.(true)
  }

  const handleCloseDetailDialog = useCallback(() => {
    setDetailDialogState(null)
    onModalOpenChange?.(false)
  }, [setDetailDialogState, onModalOpenChange])

  function getSelectedRoomOrders(sessionId, openUnbilledOrders) {
    const stored = selectedRoomOrderIdsBySession[sessionId]
    if (Array.isArray(stored)) {
      const eligibleSet = new Set(openUnbilledOrders.map((o) => o.orderId))
      return stored.filter((id) => eligibleSet.has(id))
    }
    return openUnbilledOrders.map((o) => o.orderId)
  }

  function toggleRoomOrderSelection(sessionId, orderId, openUnbilledOrders) {
    const current = getSelectedRoomOrders(sessionId, openUnbilledOrders)
    const next = current.includes(orderId)
      ? current.filter((id) => id !== orderId)
      : [...current, orderId]
    setSelectedRoomOrderIdsBySession((prev) => ({
      ...prev,
      [sessionId]: next,
    }))
  }

  if (!effectiveCanViewOrders || !queryResult.ok) {
    return (
      <section className="orders-ops-view" aria-labelledby="orders-active-heading">
        <div className="orders-entry-header">
          <div className="orders-entry-header__copy">
            <h2 id="orders-active-heading" className="orders-entry-header__title">
              Active Orders &amp; Sessions
            </h2>
            <p className="orders-entry-header__subtitle">
              Active order records require staff view authorization.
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
            {queryResult.error ||
              'Permission denied: orders.view capability is required to view active orders and sessions.'}
          </p>
        </div>
      </section>
    )
  }

  const unresolvedOrderIdsSet = new Set(
    (unresolvedBillingIntents || [])
      .filter(
        (intent) =>
          intent &&
          intent.kind === 'bill' &&
          (intent.status === 'uncertain' || intent.status === 'pending'),
      )
      .flatMap((intent) => (Array.isArray(intent.orderIds) ? intent.orderIds : [])),
  )

  function renderOrderRow(ord, session, matchedSet, highlightMatches) {
    const kot = ord.kotId ? orderStore?.kotsById?.[ord.kotId] : null
    const bill = ord.billId ? orderStore?.billsById?.[ord.billId] : null
    const statuses = getOrderIndependentStatuses(ord, kot, bill)
    const isDraft = ord.status === ORDER_STATUSES.DRAFT
    const isCancelled = ord.status === ORDER_STATUSES.CANCELLED
    const isDraftDiscard =
      isCancelled &&
      (ord.cancellationType === CANCELLATION_TYPES.DRAFT_DISCARD ||
        (!ord.kotId && !ord.submittedSnapshot))
    const draftSummary = isDraft
      ? reconcileCartWithCatalog(ord.cart?.items || [], menuItems)
      : null

    const itemCount = isDraft
      ? draftSummary?.totalQuantity || 0
      : ord.submittedSnapshot?.totalQuantity ||
        ord.discardedDraftSnapshot?.totalQuantity ||
        0
    const amountINR = isDraft
      ? draftSummary?.subtotalINR || 0
      : ord.submittedSnapshot?.subtotalINR ||
        ord.discardedDraftSnapshot?.subtotalINR ||
        0

    const isMatched = highlightMatches && matchedSet.has(ord.orderId)
    const isLockedByUnresolvedIntent =
      !isDraft && (Boolean(billingIntentError) || unresolvedOrderIdsSet.has(ord.orderId))
    const canCancel =
      effectiveCanCancelOrders &&
      !isLockedByUnresolvedIntent &&
      (isDraft ||
        (ord.status === ORDER_STATUSES.OPEN &&
          !ord.billId &&
          kot &&
          (kot.status === KOT_STATUSES.PENDING ||
            kot.status === KOT_STATUSES.PREPARING ||
            kot.status === KOT_STATUSES.READY)))
    const isCancelConfirmOpen = Boolean(canCancel && pendingCancel?.orderId === ord.orderId)
    const isPrepStartedOrReady = Boolean(
      !isDraft &&
        kot &&
        (kot.status === KOT_STATUSES.PREPARING || kot.status === KOT_STATUSES.READY),
    )

    function handleOpenCancelConfirm() {
      setPendingCancel({
        orderId: ord.orderId,
        isDraft,
        expectedStatus: ord.status,
        expectedKotStatus: kot?.status || null,
        expectedUpdatedAt: ord.updatedAt || null,
        expectedServiceRevision: ord.serviceRevision || 0,
        reason: '',
        acknowledgePrepWarning: false,
        error: '',
      })
    }

    async function handleConfirmCancelSubmit(event) {
      event.preventDefault()
      if (!pendingCancel || pendingCancel.orderId !== ord.orderId) {
        return
      }
      const trimmedReason = pendingCancel.reason.trim()
      if (!isDraft && !trimmedReason) {
        setPendingCancel((prev) =>
          prev
            ? { ...prev, error: 'Cancellation reason is required for confirmed orders.' }
            : prev,
        )
        return
      }
      if (trimmedReason.length > MAX_CANCEL_REASON_LENGTH) {
        setPendingCancel((prev) =>
          prev
            ? {
                ...prev,
                error: `Reason must be ${MAX_CANCEL_REASON_LENGTH} characters or fewer.`,
              }
            : prev,
        )
        return
      }
      if (isPrepStartedOrReady && !pendingCancel.acknowledgePrepWarning) {
        setPendingCancel((prev) =>
          prev
            ? {
                ...prev,
                error:
                  'Confirm awareness of kitchen preparation status (food waste / manager review per host permissions) before cancelling.',
              }
            : prev,
        )
        return
      }

      const result = await onCancelOrder?.({
        orderId: ord.orderId,
        reason: trimmedReason,
        expectedStatus: pendingCancel.expectedStatus,
        expectedKotStatus: pendingCancel.expectedKotStatus,
        expectedUpdatedAt: pendingCancel.expectedUpdatedAt,
        expectedServiceRevision: pendingCancel.expectedServiceRevision,
      })

      if (result && result.ok === false) {
        setPendingCancel((prev) =>
          prev
            ? {
                ...prev,
                error: result.fieldErrors?.reason || result.error || 'Could not cancel order.',
              }
            : prev,
        )
        return
      }

      setPendingCancel(null)
    }

    return (
      <li
        key={ord.orderId}
        className={`orders-session-order-row${
          isMatched ? ' orders-session-order-row--matched' : ''
        }${statuses.isPriorRecord ? ' orders-session-order-row--prior' : ''}`}
      >
        <div className="orders-session-order-row__info">
          <div className="orders-session-order-row__badges">
            <strong className="orders-draft-list__number">{formatStaffOrderNumber(ord.orderNumber)}</strong>
            {isMatched && <span className="orders-match-badge">Matched</span>}
            <span
              className={`orders-lifecycle-badge orders-lifecycle-badge--${statuses.lifecycle.id}`}
            >
              {isDraftDiscard ? 'Discarded Order' : statuses.lifecycle.label}
            </span>
            <span className="orders-kot-badge">
              {kot ? `${kot.kotNumber}, ${statuses.kitchen.label}` : statuses.kitchen.label}
            </span>
            <span className="orders-bill-badge">
              {bill ? `${bill.billNumber}, ${statuses.billing.label}` : statuses.billing.label}
            </span>
          </div>

          <p className="orders-draft-list__meta">
            {itemCount} {itemCount === 1 ? 'item' : 'items'}, {formatINR(amountINR)}
            {isDraft || isDraftDiscard ? ' (estimate)' : ''}
            {isCancelled ? ' (excluded from totals)' : ''}
            {ord.generalInstructions ? `, "${ord.generalInstructions}"` : ''}
          </p>

          {isCancelled && (
            <p className="orders-draft-list__meta">
              {isDraftDiscard ? 'Not submitted to kitchen' : 'Confirmed order cancelled'}
              {ord.cancelReason && (!isDraftDiscard || ord.cancelReason !== 'Draft discarded (not submitted)') ? `, Reason: ${ord.cancelReason}` : ''}
              {ord.priorKitchenStatus ? `, Prior KOT: ${ord.priorKitchenStatus}` : ''}
            </p>
          )}

          {ord.fulfillment?.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY && (
            <p className="orders-session-card__takeaway-note">
              {staffServiceSummary(ord)}
              {ord.fulfillment?.tokenRetired ? ' (token retired)' : ''}
            </p>
          )}

          {ord.fulfillment?.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY &&
            ord.settlementStatus === BILL_STATUSES.SETTLED &&
            kot &&
            kot.status !== KOT_STATUSES.FULFILLED && (
              <p className="orders-session-card__takeaway-note">
                Paid. Awaiting delivery to the table.
              </p>
            )}

          {session.serviceType === SERVICE_TYPES.TAKEAWAY &&
            ord.settlementStatus === BILL_STATUSES.SETTLED &&
            kot &&
            kot.status !== KOT_STATUSES.FULFILLED && (
              <p className="orders-session-card__takeaway-note">
                Paid. Awaiting pickup.
              </p>
            )}

          {ord.status === ORDER_STATUSES.BILLED &&
            statuses.billing.id === BILLING_FILTER_STATES.SETTLED &&
            kot &&
            kot.status !== KOT_STATUSES.FULFILLED &&
            session.serviceType !== SERVICE_TYPES.TAKEAWAY &&
            ord.fulfillment?.method !== FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY && (
              <p className="orders-session-card__takeaway-note">
                Paid. Awaiting fulfillment ({statuses.kitchen.label}).
              </p>
            )}
        </div>

        <div className="orders-session-order-row__actions">
          {kot?.status === KOT_STATUSES.READY && onFulfillOrder &&
            hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.FULFILL_ORDERS) && (
              <button type="button" className="orders-btn orders-btn--secondary orders-btn--sm"
                onClick={() => onFulfillOrder(kot.kotId)}>
                {ord.serviceType === SERVICE_TYPES.TAKEAWAY ? 'Mark Collected' : 'Mark Served'}
              </button>
            )}
          <button
            type="button"
            className="orders-btn orders-btn--ghost orders-btn--sm"
            aria-haspopup="dialog"
            aria-label={`Inspect details for ${formatStaffOrderNumber(ord.orderNumber)}`}
            onClick={(event) => openOrderDialog(ord.orderId, event.currentTarget)}
          >
            Details
          </button>

          {isDraft && effectiveCanModifyOrders && (
            <button
              type="button"
              className="orders-btn orders-btn--primary orders-btn--sm"
              onClick={() => onResumeDraft?.(ord.orderId)}
            >
              Resume Order
            </button>
          )}
          {canCancel && !isCancelConfirmOpen && (
            <button
              type="button"
              className="orders-btn orders-btn--danger-outline orders-btn--sm"
              onClick={handleOpenCancelConfirm}
            >
              {isDraft ? 'Discard Order' : 'Cancel Order'}
            </button>
          )}
        </div>

        {isCancelConfirmOpen && (
          <form
            className="orders-inline-cancel-form"
            aria-label={
              isDraft
                ? `Confirm discarding order ${formatStaffOrderNumber(ord.orderNumber)}`
                : `Confirm cancelling order ${formatStaffOrderNumber(ord.orderNumber)}`
            }
            onSubmit={handleConfirmCancelSubmit}
          >
            <div className="orders-inline-cancel-form__head">
              <strong>
                {isDraft
                  ? `Discard unsubmitted order ${formatStaffOrderNumber(ord.orderNumber)}?`
                  : `Cancel confirmed order ${formatStaffOrderNumber(ord.orderNumber)} (${kot.kotNumber}, ${statuses.kitchen.label})`}
              </strong>
              <span className="orders-draft-list__meta">
                {isDraft
                  ? 'Not sent to kitchen — no KOT, bill, or charges exist.'
                  : 'Confirmed kitchen ticket will be cancelled while preserving frozen snapshots and routing history.'}
                {ord.serviceType === SERVICE_TYPES.TAKEAWAY && ord.serviceDetails?.takeawayToken
                  ? ` Takeaway token ${ord.serviceDetails.takeawayToken} will retire permanently.`
                  : ''}
                {ord.fulfillment?.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY &&
                ord.fulfillment?.linkedTakeawayToken
                  ? ` Linked takeaway token ${ord.fulfillment.linkedTakeawayToken} will retire; table session remains open.`
                  : ''}
              </span>
            </div>

            {isPrepStartedOrReady && (
              <div className="orders-cart-alert orders-cart-alert--warning" role="alert">
                <p>
                  {kot.status === KOT_STATUSES.READY
                    ? `Kitchen ticket ${kot.kotNumber} is already READY.`
                    : `Kitchen preparation has already started (${kot.kotNumber}).`}{' '}
                  Cancelling after prep starts may cause food waste and requires manager review per
                  host permissions.
                </p>
              </div>
            )}

            <div className="orders-form__field">
              <label
                htmlFor={`orders-cancel-reason-${ord.orderId}`}
                className="orders-form__label"
              >
                {isDraft ? 'Discard Note (optional)' : 'Cancellation Reason (required)'}
              </label>
              <input
                id={`orders-cancel-reason-${ord.orderId}`}
                type="text"
                className="orders-form__input"
                maxLength={MAX_CANCEL_REASON_LENGTH}
                required={!isDraft}
                value={pendingCancel.reason}
                placeholder={
                  isDraft
                  ? 'Optional note'
                    : 'Enter nonblank reason (e.g. Guest changed mind, kitchen delay)...'
                }
                onChange={(event) => {
                  const val = event.target.value
                  setPendingCancel((prev) => (prev ? { ...prev, reason: val, error: '' } : prev))
                }}
              />
            </div>

            {isPrepStartedOrReady && (
              <label className="orders-checkbox-row">
                <input
                  type="checkbox"
                  checked={pendingCancel.acknowledgePrepWarning}
                  onChange={(event) => {
                    const checked = event.target.checked
                    setPendingCancel((prev) =>
                      prev ? { ...prev, acknowledgePrepWarning: checked, error: '' } : prev,
                    )
                  }}
                />
                <span>
                  I confirm cancelling after kitchen prep started/ready (food waste &amp; manager
                  review per host policy).
                </span>
              </label>
            )}

            {pendingCancel.error && (
              <p className="orders-form__error" role="alert">
                {pendingCancel.error}
              </p>
            )}

            <div className="orders-inline-cancel-form__actions">
              <button type="submit" className="orders-btn orders-btn--danger-outline orders-btn--sm">
                {isDraft ? 'Confirm discard' : 'Confirm Cancellation'}
              </button>
              <button
                type="button"
                className="orders-btn orders-btn--ghost orders-btn--sm"
                onClick={() => setPendingCancel(null)}
              >
                {isDraft ? 'Keep Order' : 'Keep Order'}
              </button>
            </div>
          </form>
        )}
      </li>
    )
  }

  return (
    <section className="orders-ops-view" aria-labelledby="orders-active-heading">
      <div className="orders-entry-header">
        <div className="orders-entry-header__copy">
          <h2 id="orders-active-heading" className="orders-entry-header__title">
            Active Orders &amp; Sessions
          </h2>
          <p className="orders-entry-header__subtitle">
            Search and filter by order number, table, room, stay reference, token, kitchen stage, or billing state.
          </p>
        </div>

        <div className="orders-entry-header__actions">
          {effectiveCanCreateOrders && (
            <button
              type="button"
              className="orders-btn orders-btn--primary"
              onClick={() => onOpenNewOrder?.()}
            >
              + New Order
            </button>
          )}
          {onBackToOverview && <button
            type="button"
            className="orders-btn orders-btn--secondary"
            onClick={() => onBackToOverview?.()}
          >
            Back to Overview
          </button>}
        </div>
      </div>

      {billingIntentError && (
        <div className="orders-cart-alert orders-cart-alert--error" role="alert">
          <p>
            <strong>Billing intent storage blocked:</strong> {billingIntentError} New billing and
            settlement actions are disabled until billing intent storage is readable and reconciled.
          </p>
        </div>
      )}

      {actionError && (
        <div className="orders-cart-alert orders-cart-alert--error" role="alert">
          <p>{actionError}</p>
          {onDismissActionFeedback && (
            <button
              type="button"
              className="orders-manage-alert__dismiss"
              onClick={onDismissActionFeedback}
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {actionStatus && (
        <div className="orders-cart-alert orders-cart-alert--warning" role="status">
          <p>{actionStatus}</p>
          {onDismissActionFeedback && (
            <button
              type="button"
              className="orders-manage-alert__dismiss"
              onClick={onDismissActionFeedback}
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      <div className="orders-ops-toolbar orders-ops-toolbar--stacked">
        <div className="orders-ops-toolbar__row">
          <div className="orders-search">
            <label htmlFor="orders-active-search" className="orders-sr-only">
              Search active orders by order number, table, room, stay ref, token, KOT, or bill number
            </label>
            <span className="orders-search__icon" aria-hidden="true">
              <SearchIcon size={17} />
            </span>
            <input
              id="orders-active-search"
              type="search"
              className="orders-search__input"
              value={searchQuery}
                placeholder="Search order, table, room, token, KOT, or bill"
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

          <div className="orders-pill-row" role="group" aria-label="Filter by service type">
            {SERVICE_FILTERS.map((f) => (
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

        <div className="orders-ops-filter-selects">
          <div className="orders-ops-select-field">
            <label htmlFor="orders-filter-lifecycle" className="orders-form__label">
              Order Lifecycle
            </label>
            <select
              id="orders-filter-lifecycle"
              className="orders-form__input"
              value={orderStatusFilter}
              onChange={(event) => setOrderStatusFilter(event.target.value)}
            >
              {LIFECYCLE_FILTERS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="orders-ops-select-field">
            <label htmlFor="orders-filter-kitchen" className="orders-form__label">
              Kitchen Status
            </label>
            <select
              id="orders-filter-kitchen"
              className="orders-form__input"
              value={kitchenStatusFilter}
              onChange={(event) => setKitchenStatusFilter(event.target.value)}
            >
              {KITCHEN_FILTERS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="orders-ops-select-field">
            <label htmlFor="orders-filter-billing" className="orders-form__label">
              Billing / Settlement
            </label>
            <select
              id="orders-filter-billing"
              className="orders-form__input"
              value={billingStateFilter}
              onChange={(event) => setBillingStateFilter(event.target.value)}
            >
              {BILLING_FILTERS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {hasActiveFilters && (
            <div className="orders-ops-filter-reset">
              <button
                type="button"
                className="orders-btn orders-btn--ghost orders-btn--sm"
                onClick={resetAllFilters}
              >
                Reset Filters
              </button>
            </div>
          )}
        </div>
      </div>

      {activeSessions.length === 0 ? (
        <div className="orders-empty-state" role="status">
          {queryResult.retiredTokenMatch ? (
            <>
              <p className="orders-empty-state__title">
                Takeaway token {queryResult.retiredTokenMatch.token} is retired.
              </p>
              <p className="orders-empty-state__desc">
                Look up this order in History.
              </p>
            </>
          ) : queryResult.historyMatchCount > 0 ? (
            <>
              <p className="orders-empty-state__title">
                No active sessions match &ldquo;{searchQuery.trim()}&rdquo;.
              </p>
              <p className="orders-empty-state__desc">
                {queryResult.historyMatchCount} matching{' '}
                {queryResult.historyMatchCount === 1 ? 'record exists' : 'records exist'} in Order
                History (completed/closed or cancelled).
              </p>
            </>
          ) : hasActiveFilters ? (
            <>
              <p className="orders-empty-state__title">
                No active sessions or orders match the current search and filters.
              </p>
              <p className="orders-empty-state__desc">
                Try adjusting order lifecycle, kitchen status, billing state, or clearing the search
                query.
              </p>
            </>
          ) : (
            <>
              <p className="orders-empty-state__title">No active sessions or orders yet.</p>
              <p className="orders-empty-state__desc">
                {effectiveCanCreateOrders
                  ? 'Use + New Order to start a Dine-In, Takeaway, or Room Service order.'
                  : 'Active sessions created by staff will appear here for inspection.'}
              </p>
            </>
          )}
          {hasActiveFilters && (
            <button
              type="button"
              className="orders-btn orders-btn--secondary orders-btn--sm"
              onClick={resetAllFilters}
            >
              Reset Search &amp; Filters
            </button>
          )}
        </div>
      ) : (
        <div className="orders-session-stack">
          {activeSessions.map((summary) => {
            const {
              session,
              orders,
              activeOrders,
              priorOrders,
              openUnbilledOrders,
              unsettledBills,
              canAddNewOrder,
              canClose,
              closeBlockReasons,
              unbilledSubtotalPaise,
              unbilledSubtotalINR,
              billedUnsettledPaise,
              billedUnsettledINR,
              settledPaise,
              settledINR,
              matchedOrderIds = [],
              hasActiveFilterCriteria = false,
            } = summary

            const matchedSet = new Set(matchedOrderIds)
            const highlightMatches =
              hasActiveFilterCriteria && matchedOrderIds.length < orders.length

            const destSummary = staffServiceSummary(session)
            const selectedRoomIds =
              session.serviceType === SERVICE_TYPES.ROOM_SERVICE
                ? getSelectedRoomOrders(session.sessionId, openUnbilledOrders)
                : []

            return (
              <article
                key={session.sessionId}
                className="orders-session-card"
                aria-label={`Session ${destSummary}`}
              >
                <header className="orders-session-card__header">
                  <div>
                    <div className="orders-session-order-row__badges">
                      <span className="orders-session-card__eyebrow">
                        {session.serviceType === SERVICE_TYPES.DINE_IN
                          ? 'Dine-In Session'
                          : session.serviceType === SERVICE_TYPES.ROOM_SERVICE
                            ? 'Room Service Session'
                            : 'Takeaway Session'}
                      </span>
                      <span className="orders-session-status-pill">Active Session</span>
                    </div>
                    <h3 className="orders-session-card__title">{destSummary}</h3>
                    {(session.destination?.guestName ||
                      session.destination?.customerName ||
                      (session.destination?.stayRef && !session.destination.isMockStayRef)) && (
                      <p className="orders-session-card__guest">
                        {session.destination?.guestName
                          ? `Guest: ${session.destination.guestName}`
                          : session.destination?.customerName
                            ? `Pickup: ${session.destination.customerName}`
                            : ''}
                        {session.destination?.stayRef && !session.destination.isMockStayRef
                          ? `${
                              session.destination?.guestName ? ', ' : ''
                            }Stay: ${session.destination.stayRef}`
                          : ''}
                      </p>
                    )}

                    <div className="orders-session-card__totals">
                      {unbilledSubtotalPaise > 0 && (
                        <span className="orders-session-total-chip">
                          Unbilled submitted: <strong>{formatINR(unbilledSubtotalINR)}</strong>
                        </span>
                      )}
                      {billedUnsettledPaise > 0 && (
                        <span className="orders-session-total-chip">
                          Billed unsettled: <strong>{formatINR(billedUnsettledINR)}</strong>
                        </span>
                      )}
                      {settledPaise > 0 && (
                        <span className="orders-session-total-chip orders-session-total-chip--settled">
                          Settled: <strong>{formatINR(settledINR)}</strong>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="orders-session-card__actions">
                    <button
                      type="button"
                      className="orders-btn orders-btn--ghost orders-btn--sm"
                      aria-haspopup="dialog"
                      onClick={(event) =>
                        openSessionDialog(session.sessionId, event.currentTarget)
                      }
                    >
                      Session Details
                    </button>

                    {(session.serviceType === SERVICE_TYPES.DINE_IN ||
                      session.serviceType === SERVICE_TYPES.ROOM_SERVICE) &&
                      canAddNewOrder &&
                      effectiveCanCreateOrders && (
                        <button
                          type="button"
                          className="orders-btn orders-btn--secondary orders-btn--sm"
                          onClick={() => onStartOrderInSession?.(session.sessionId)}
                        >
                          + Add Round / Order
                        </button>
                      )}

                    {session.serviceType !== SERVICE_TYPES.TAKEAWAY &&
                      effectiveCanCloseSessions && (
                        <button
                          type="button"
                          className="orders-btn orders-btn--ghost orders-btn--sm"
                          disabled={!canClose}
                          title={
                            canClose
                              ? 'Close this service session'
                              : closeBlockReasons.join(' ')
                          }
                          onClick={() => onCloseSession?.(session.sessionId)}
                        >
                          Close Session
                        </button>
                      )}
                  </div>
                </header>

                {session.serviceType !== SERVICE_TYPES.TAKEAWAY && !canClose && (
                  <p className="orders-session-card__close-note">
                    <strong>Session open:</strong> {closeBlockReasons.join(' ')}
                    {session.serviceType === SERVICE_TYPES.ROOM_SERVICE
                      ? ' (Hotel stay checkout is managed externally in PMS.)'
                      : ''}
                  </p>
                )}

                {activeOrders.length > 0 && (
                  <div className="orders-session-order-group">
                    {priorOrders.length > 0 && (
                      <h4 className="orders-session-order-group__label">
                        Active Orders ({activeOrders.length})
                      </h4>
                    )}
                    <ul className="orders-session-order-list">
                      {activeOrders.map((ord) =>
                        renderOrderRow(ord, session, matchedSet, highlightMatches),
                      )}
                    </ul>
                  </div>
                )}

                {priorOrders.length > 0 && (
                  <div className="orders-session-order-group orders-session-order-group--prior">
                    <h4 className="orders-session-order-group__label">
                      Prior Settled &amp; Cancelled Records ({priorOrders.length})
                    </h4>
                    <ul className="orders-session-order-list">
                      {priorOrders.map((ord) =>
                        renderOrderRow(ord, session, matchedSet, highlightMatches),
                      )}
                    </ul>
                  </div>
                )}

                {(openUnbilledOrders.length > 0 || unsettledBills.length > 0) && (
                  <footer className="orders-session-card__billing">
                    {openUnbilledOrders.length > 0 && (() => {
                      const unresolvedSessionBillIntent = (unresolvedBillingIntents || []).find(
                        (intent) =>
                          intent &&
                          intent.kind === 'bill' &&
                          intent.sessionId === session.sessionId &&
                          (intent.status === 'uncertain' || intent.status === 'pending'),
                      )
                      const intentOrderIds = Array.isArray(unresolvedSessionBillIntent?.orderIds)
                        ? unresolvedSessionBillIntent.orderIds
                        : []
                      const intentOrderIdSet = new Set(intentOrderIds)
                      const retryOrders =
                        unresolvedSessionBillIntent && intentOrderIdSet.size > 0
                          ? openUnbilledOrders.filter((o) => intentOrderIdSet.has(o.orderId))
                          : openUnbilledOrders
                      const excludedNewOrders =
                        unresolvedSessionBillIntent && intentOrderIdSet.size > 0
                          ? openUnbilledOrders.filter((o) => !intentOrderIdSet.has(o.orderId))
                          : []
                      const retryOrderNumbers =
                        retryOrders.length > 0
                          ? retryOrders.map((o) => formatStaffOrderNumber(o.orderNumber))
                          : Array.isArray(unresolvedSessionBillIntent?.orderNumbers)
                            ? unresolvedSessionBillIntent.orderNumbers
                            : []
                      const retrySubtotalINR = unresolvedSessionBillIntent
                        ? typeof unresolvedSessionBillIntent.subtotalINR === 'number'
                          ? unresolvedSessionBillIntent.subtotalINR
                          : typeof unresolvedSessionBillIntent.subtotalPaise === 'number'
                            ? unresolvedSessionBillIntent.subtotalPaise / 100
                            : unbilledSubtotalINR
                        : unbilledSubtotalINR
                      return (
                      <div className="orders-session-card__bill-handoff">
                        {unresolvedSessionBillIntent && (
                          <p className="orders-session-card__close-note" role="status">
                            <strong>Pending billing retry:</strong> Retry the pending request
                            {retryOrderNumbers.length > 0
                              ? ` (${retryOrderNumbers.join(', ')}, ${formatINR(retrySubtotalINR)})`
                              : ''}{' '}
                            before billing other orders.
                            {excludedNewOrders.length > 0
                              ? ` New round(s) ${excludedNewOrders.map((o) => formatStaffOrderNumber(o.orderNumber)).join(', ')} remain excluded until this pending retry resolves.`
                              : ''}
                          </p>
                        )}

                        {session.serviceType === SERVICE_TYPES.ROOM_SERVICE &&
                          effectiveCanRequestBilling && (
                            <div className="orders-room-bill-select">
                              <span className="orders-form__label">
                                Select Room Orders for Billing Handoff:
                              </span>
                              <div className="orders-room-bill-select__checks">
                                {openUnbilledOrders.map((ord) => {
                                  const isChecked = unresolvedSessionBillIntent && intentOrderIdSet.size > 0
                                    ? intentOrderIdSet.has(ord.orderId)
                                    : selectedRoomIds.includes(ord.orderId)
                                  return (
                                  <label
                                    key={ord.orderId}
                                    className="orders-legacy-recovery__checkbox"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isChecked}
                                      disabled={Boolean(unresolvedSessionBillIntent) || Boolean(billingIntentError)}
                                      onChange={() =>
                                        toggleRoomOrderSelection(
                                          session.sessionId,
                                          ord.orderId,
                                          openUnbilledOrders,
                                        )
                                      }
                                    />
                                    <span>
                                      {formatStaffOrderNumber(ord.orderNumber)} (
                                      {formatINR(ord.submittedSnapshot?.subtotalINR || 0)})
                                    </span>
                                  </label>
                                  )
                                })}
                              </div>
                            </div>
                          )}

                        <div className="orders-session-card__bill-action">
                          <span>
                            {unresolvedSessionBillIntent ? (
                              <>
                                Pending retry subtotal:{' '}
                                <strong>{formatINR(retrySubtotalINR)}</strong>{' '}
                              </>
                            ) : (
                              <>
                                Unbilled submitted subtotal:{' '}
                                <strong>{formatINR(unbilledSubtotalINR)}</strong>{' '}
                              </>
                            )}
                            <span className="orders-draft-list__meta">
                              (item subtotal only; tax &amp; payment handled externally)
                            </span>
                          </span>
                          {effectiveCanRequestBilling && (
                            <button
                              type="button"
                              className="orders-btn orders-btn--secondary orders-btn--sm"
                              disabled={
                                Boolean(billingIntentError) ||
                                !billingAdapter?.isConnected ||
                                (!unresolvedSessionBillIntent &&
                                  session.serviceType === SERVICE_TYPES.ROOM_SERVICE &&
                                  selectedRoomIds.length === 0)
                              }
                              title={
                                billingIntentError
                                  ? billingIntentError
                                  : billingAdapter?.isConnected
                                    ? billingAdapter.notice
                                    : 'Billing handoff adapter not connected'
                              }
                              onClick={() =>
                                onRequestBilling?.(
                                  unresolvedSessionBillIntent
                                    ? {
                                        sessionId: session.sessionId,
                                        intentKey: unresolvedSessionBillIntent.intentKey,
                                        orderIds:
                                          intentOrderIds.length > 0
                                            ? intentOrderIds
                                            : openUnbilledOrders.map((o) => o.orderId),
                                      }
                                    : {
                                        sessionId: session.sessionId,
                                        orderIds:
                                          session.serviceType === SERVICE_TYPES.ROOM_SERVICE
                                            ? selectedRoomIds
                                            : session.serviceType === SERVICE_TYPES.TAKEAWAY
                                              ? [openUnbilledOrders[0].orderId]
                                              : openUnbilledOrders.map((o) => o.orderId),
                                      },
                                )
                              }
                            >
                              {unresolvedSessionBillIntent
                                ? billingAdapter?.isMock
                                  ? 'Retry Simulated Billing'
                                  : 'Retry Billing'
                                : billingAdapter?.isMock
                                  ? 'Simulate Billing'
                                  : 'Send to Billing'}
                            </button>
                          )}
                        </div>
                      </div>
                      )
                    })()}

                    {unsettledBills.map((bill) => {
                      const unresolvedSettleIntent = (unresolvedBillingIntents || []).find(
                        (intent) =>
                          intent &&
                          intent.kind === 'settle' &&
                          intent.billId === bill.billId &&
                          (intent.status === 'uncertain' || intent.status === 'pending'),
                      )
                      return (
                      <div key={bill.billId} className="orders-session-card__bill-action">
                        <span>
                          Bill <strong>{bill.billNumber}</strong> ({bill.orderNumbers.map(formatStaffOrderNumber).join(', ')}), {' '}
                          {formatINR(bill.subtotalINR)}, Unsettled
                          {unresolvedSettleIntent ? ', Payment retry pending' : ''}
                        </span>
                        {effectiveCanSettleBilling && (
                          <button
                            type="button"
                            className="orders-btn orders-btn--primary orders-btn--sm"
                            disabled={Boolean(billingIntentError) || !billingAdapter?.isConnected}
                            onClick={() =>
                              onSettleBill?.(bill.billId, unresolvedSettleIntent?.intentKey)
                            }
                          >
                            {unresolvedSettleIntent
                              ? billingAdapter?.isMock
                                ? 'Retry Simulated Payment'
                                : 'Retry Settle'
                              : billingAdapter?.isMock
                                ? 'Simulate Payment'
                                : 'Mark Settled'}
                          </button>
                        )}
                      </div>
                      )
                    })}
                  </footer>
                )}
              </article>
            )
          })}
        </div>
      )}

      {!isDetailDialogControlled && (
        <OrderSessionDetailDialog
          dialogState={activeDetailDialogState}
          orderStore={orderStore}
          menuItems={menuItems}
          tableCatalog={tableCatalog}
          roomCatalog={roomCatalog}
          permissionAdapter={permissionAdapter}
          canViewOrders={effectiveCanViewOrders}
          canModifyOrders={effectiveCanModifyOrders}
          canAmendOrderService={effectiveCanAmendOrderService}
          onAmendOrderService={onAmendOrderService}
          onSelectOrder={(orderId) =>
            setDetailDialogState((prev) => ({
              mode: 'order',
              orderId,
              sessionId: null,
              returnFocusEl: prev?.returnFocusEl || null,
            }))
          }
          onSelectSession={(sessionId) =>
            setDetailDialogState((prev) => ({
              mode: 'session',
              orderId: null,
              sessionId,
              returnFocusEl: prev?.returnFocusEl || null,
            }))
          }
          onResumeDraft={onResumeDraft}
          onClose={handleCloseDetailDialog}
        />
      )}
    </section>
  )
}

export default ActiveOrdersView
