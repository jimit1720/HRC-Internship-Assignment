import { staffServiceSummary } from '../compactOrders.js'
import { formatStaffOrderNumber } from '../../../services/orderSessionService.js'
import { useMemo, useState } from 'react'
import { reconcileCartWithCatalog } from '../../../services/cartService'
import {
  listActiveSessionsAndOrders,
  listKitchenTickets,
  listOrderHistory,
} from '../../../services/orderSessionService'
import {
  hasOrderPermission,
  ORDERS_PERMISSIONS,
} from '../../../services/ordersPermissionAdapter'
import { formatINR } from '../../../services/ordersService'
import { SERVICE_TYPES } from '../../../services/serviceSelectionService'
import ServiceDetailsForm from './ServiceDetailsForm'

/**
 * Default Staff POS Landing Overview & Embedded Service-First Order Entry.
 *
 * - Default state renders the clean permission-based Restaurant & Café Operations overview:
 *   New Order, Active Orders, Kitchen Orders, Order History, and Manage Menu (when authorized).
 * - Clicking New Order expands inline immediately, hiding the other tiles and displaying
 *   3 horizontal service buttons (Dine-In / Takeaway / Room Service) + one dynamic form below.
 * - Collapse/Back restores the overview cleanly.
 */
function ServiceEntryView({
  orderStore,
  draftOrders = [],
  menuItems = [],
  tableCatalog,
  roomCatalog,
  legacyCartState = { status: 'none', items: [] },
  permissionAdapter = null,
  canManageOrders = false,
  canManageMenu = false,
  canViewMenu,
  canViewOrders,
  canCreateOrders,
  canModifyOrders,
  canCancelOrders,
  canRecoverStorage = false,
  canViewKitchen,
  permissionNotice = '',
  isFailClosed = false,
  isStoreCorrupted = false,
  storeError = '',
  storeWarning = '',
  formFieldErrors = {},
  formSubmitError = '',
  formConflictOrder = null,
  initialExpandedNewOrder = false,
  workspaceMode = false,
  onCreateOrder,
  onResumeDraft,
  onAttachLegacyToNewOrder,
  onAttachLegacyToExistingDraft,
  onDiscardLegacyCart,
  onResetCorruptedStore,
  onOpenManageMenu,
  onOpenActiveOrders,
  onOpenKitchenOrders,
  onOpenOrderHistory,
  onClearFormErrors,
  onDismissStoreError,
  onDismissStoreWarning,
  headingRef,
}) {
  const [isExpanded, setIsNewOrderExpanded] = useState(
    Boolean(initialExpandedNewOrder),
  )
  const isNewOrderExpanded = workspaceMode || isExpanded

  const [attachLegacyToNew, setAttachLegacyToNew] = useState(
    legacyCartState?.status === 'pending-recovery',
  )
  const [targetDraftForLegacy, setTargetDraftForLegacy] = useState(
    () => draftOrders[0]?.orderId || '',
  )
  const [confirmDiscardLegacy, setConfirmDiscardLegacy] = useState(false)
  const [confirmResetCorruptedStore, setConfirmResetCorruptedStore] = useState(false)
  const [legacyActionError, setLegacyActionError] = useState('')

  const legacyReconciled = useMemo(() => {
    if (legacyCartState?.status !== 'pending-recovery') {
      return null
    }
    return reconcileCartWithCatalog(legacyCartState.items, menuItems)
  }, [legacyCartState, menuItems])

  const effectiveCanViewOrders = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.VIEW_ORDERS)
    : typeof canViewOrders === 'boolean'
      ? canViewOrders
      : Boolean(canManageOrders)
  const effectiveCanCreateOrders = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.CREATE_ORDERS)
    : typeof canCreateOrders === 'boolean'
      ? canCreateOrders
      : Boolean(canManageOrders)
  const effectiveCanModifyOrders = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.MODIFY_ORDERS)
    : typeof canModifyOrders === 'boolean'
      ? canModifyOrders
      : Boolean(canManageOrders)
  const effectiveCanCancelOrders = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.CANCEL_ORDERS)
    : typeof canCancelOrders === 'boolean'
      ? canCancelOrders
      : Boolean(canManageOrders)
  const effectiveCanRecoverStorage = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.RECOVER_STORAGE)
    : Boolean(canRecoverStorage)
  const effectiveCanViewKitchen = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.VIEW_KITCHEN)
    : typeof canViewKitchen === 'boolean'
      ? canViewKitchen
      : Boolean(canManageOrders)
  const effectiveCanManageMenu = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.MANAGE_MENU)
    : Boolean(canManageMenu)
  const effectiveCanViewMenu = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.VIEW_MENU)
    : typeof canViewMenu === 'boolean'
      ? canViewMenu
      : false

  const hasAnyReadAccess =
    effectiveCanViewOrders ||
    effectiveCanViewKitchen ||
    effectiveCanViewMenu ||
    effectiveCanManageMenu
  const hasAnyOrderOrMenuWrite =
    effectiveCanCreateOrders ||
    effectiveCanModifyOrders ||
    effectiveCanManageMenu

  const activeSessions = useMemo(
    () =>
      effectiveCanViewOrders
        ? listActiveSessionsAndOrders(orderStore, { permissionAdapter })
        : [],
    [effectiveCanViewOrders, orderStore, permissionAdapter],
  )
  const activeKitchenTickets = useMemo(
    () =>
      effectiveCanViewKitchen
        ? listKitchenTickets(orderStore, {
            includeCompleted: false,
            permissionAdapter,
          })
        : [],
    [effectiveCanViewKitchen, orderStore, permissionAdapter],
  )
  const historyOrders = useMemo(
    () =>
      effectiveCanViewOrders
        ? listOrderHistory(orderStore, { permissionAdapter })
        : [],
    [effectiveCanViewOrders, orderStore, permissionAdapter],
  )

  const activeOrderCount = useMemo(
    () =>
      activeSessions.reduce((sum, s) => sum + (s.orders?.length || 0), 0),
    [activeSessions],
  )

  const hasPendingLegacy =
    legacyCartState?.status === 'pending-recovery' &&
    Array.isArray(legacyCartState.items) &&
    legacyCartState.items.length > 0

  function handleExpandNewOrder() {
    if (!effectiveCanCreateOrders) {
      return
    }
    onClearFormErrors?.()
    setIsNewOrderExpanded(true)
  }

  function handleCollapseNewOrder() {
    onClearFormErrors?.()
    setIsNewOrderExpanded(false)
  }

  function handleFormSubmit({ serviceType, detailsInput, tableSessionId }) {
    if (!effectiveCanCreateOrders) {
      return
    }
    if (hasPendingLegacy && attachLegacyToNew && typeof onAttachLegacyToNewOrder === 'function') {
      return onAttachLegacyToNewOrder({ serviceType, detailsInput, tableSessionId })
    }
    return onCreateOrder?.({ serviceType, detailsInput, tableSessionId })
  }

  async function handleAttachToExisting() {
    if (!effectiveCanModifyOrders) {
      return
    }
    setLegacyActionError('')
    const targetId = targetDraftForLegacy || draftOrders[0]?.orderId || ''
    if (!targetId) {
      setLegacyActionError('Select an existing order first.')
      return
    }
    const res = await onAttachLegacyToExistingDraft?.(targetId)
    if (res && !res.ok) {
      setLegacyActionError(res.error || 'Failed to attach legacy cart.')
    }
  }

  async function handleConfirmDiscardLegacy() {
    if (!effectiveCanCancelOrders) {
      return
    }
    setLegacyActionError('')
    const res = await onDiscardLegacyCart?.()
    if (res && !res.ok) {
      setLegacyActionError(res.error || 'Failed to discard legacy cart.')
      return
    }
    setConfirmDiscardLegacy(false)
  }

  return (
    <section
      className="orders-entry-view"
      aria-labelledby="orders-entry-heading"
    >
      <div className="orders-entry-header">
        <div className="orders-entry-header__copy">
          <h2
            ref={headingRef}
            id="orders-entry-heading"
            className="orders-entry-header__title"
            tabIndex={-1}
          >
            {isNewOrderExpanded ? 'New Order' : 'Restaurant & Café Operations'}
          </h2>
          {!workspaceMode && <p className="orders-entry-header__subtitle">
            {isNewOrderExpanded
              ? 'Choose Dine-In, Takeaway, or Room Service and enter destination details to open the menu.'
              : 'Start a new order, manage active tables and pickups, update kitchen prep, or manage menu items.'}
          </p>}
        </div>

        {isNewOrderExpanded && !workspaceMode && (
          <div className="orders-entry-header__actions">
            <button
              type="button"
              className="orders-btn orders-btn--secondary"
              onClick={handleCollapseNewOrder}
            >
              Back to Overview
            </button>
          </div>
        )}
      </div>

      {!hasAnyReadAccess && !effectiveCanCreateOrders && !effectiveCanModifyOrders && (
        <div className="orders-cart-alert orders-cart-alert--error" role="alert">
          <div className="orders-cart-alert__content">
            <p>
              <strong>{isFailClosed ? 'Authorization Required:' : 'Access Restricted:'}</strong>{' '}
              {permissionNotice ||
                'Staff order permissions are not granted in this environment.'}
            </p>
          </div>
        </div>
      )}

      {hasAnyReadAccess && !hasAnyOrderOrMenuWrite && (
        <div className="orders-cart-alert orders-cart-alert--warning" role="status">
          <div className="orders-cart-alert__content">
            <p>
              <strong>
                {effectiveCanViewOrders
                  ? 'Read-Only Active Orders Access:'
                  : 'Read-Only Operations Access:'}
              </strong>{' '}
              You can inspect authorized views; creating orders, editing orders, advancing
              kitchen tickets, or managing menu items requires additional permissions.
            </p>
          </div>
        </div>
      )}

      {(storeError || isStoreCorrupted) && (
        <div className="orders-cart-alert orders-cart-alert--error" role="alert">
          <div className="orders-cart-alert__content">
            <p>
              {storeError ||
                'Saved orders could not be recovered. Reset saved orders to continue.'}
            </p>
            {isStoreCorrupted &&
              effectiveCanRecoverStorage &&
              typeof onResetCorruptedStore === 'function' &&
              (confirmResetCorruptedStore ? (
                <div className="orders-legacy-recovery__discard-confirm">
                  <span>
                    Reset saved orders? Resolve any pending or unverified payments first.
                  </span>
                  <button
                    type="button"
                    className="orders-btn orders-btn--ghost orders-btn--sm"
                    onClick={() => setConfirmResetCorruptedStore(false)}
                  >
                    Keep Current Storage
                  </button>
                  <button
                    type="button"
                    className="orders-btn orders-btn--danger orders-btn--sm"
                    onClick={async () => {
                      const res = await onResetCorruptedStore({ confirmed: true })
                      if (res?.ok) {
                        setConfirmResetCorruptedStore(false)
                      }
                    }}
                  >
                    Confirm Storage Recovery Reset
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="orders-btn orders-btn--danger-outline orders-cart-alert__btn"
                  onClick={() => setConfirmResetCorruptedStore(true)}
                >
                  Recover Corrupted Storage
                </button>
              ))}
          </div>
          {storeError && !isStoreCorrupted && typeof onDismissStoreError === 'function' && (
            <button
              type="button"
              className="orders-manage-alert__dismiss"
              aria-label="Dismiss order storage error"
              onClick={onDismissStoreError}
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {storeWarning && (
        <div className="orders-cart-alert orders-cart-alert--warning" role="status">
          <p>{storeWarning}</p>
          {typeof onDismissStoreWarning === 'function' && (
            <button
              type="button"
              className="orders-manage-alert__dismiss"
              aria-label="Dismiss order storage warning"
              onClick={onDismissStoreWarning}
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {legacyCartState?.status === 'corrupted' && (
        <div className="orders-cart-alert orders-cart-alert--error" role="alert">
          <div className="orders-cart-alert__content">
            <p>
              <strong>Legacy Cart Corrupted:</strong>{' '}
              {legacyCartState.error || 'Saved unassociated cart data could not be read.'}
            </p>
            {effectiveCanCancelOrders && (
              <button
                type="button"
                className="orders-btn orders-btn--danger-outline orders-cart-alert__btn"
                onClick={handleConfirmDiscardLegacy}
              >
                Clear Corrupted Legacy Cart
              </button>
            )}
          </div>
        </div>
      )}

      {hasPendingLegacy && (
        <section
          className="orders-legacy-recovery"
          aria-labelledby="orders-legacy-recovery-title"
        >
          <div className="orders-legacy-recovery__head">
            <div>
              <span className="orders-legacy-recovery__eyebrow">Unassociated Saved Cart</span>
              <h3 id="orders-legacy-recovery-title" className="orders-legacy-recovery__title">
                Recover Previous Cart ({legacyReconciled?.totalQuantity || 0}{' '}
                {legacyReconciled?.totalQuantity === 1 ? 'item' : 'items'}, {' '}
                {formatINR(legacyReconciled?.subtotalINR || 0)})
              </h3>
            </div>
          </div>

          <p className="orders-legacy-recovery__text">
            Add items from your previous cart to a new or existing order, or discard them.
          </p>

          {legacyActionError && (
            <p className="orders-form__error" role="alert">
              {legacyActionError}
            </p>
          )}

          <div className="orders-legacy-recovery__controls">
            <label className="orders-legacy-recovery__checkbox">
              <input
                type="checkbox"
                checked={attachLegacyToNew}
                disabled={!effectiveCanCreateOrders}
                onChange={(event) => setAttachLegacyToNew(event.target.checked)}
              />
              <span>Add these items to my new order</span>
            </label>

            {draftOrders.length > 0 && (
              <div className="orders-legacy-recovery__existing">
                <label htmlFor="orders-legacy-draft-select" className="orders-sr-only">
                  Choose an order for these items
                </label>
                <select
                  id="orders-legacy-draft-select"
                  className="orders-form__input"
                  value={targetDraftForLegacy || draftOrders[0]?.orderId || ''}
                  disabled={!effectiveCanModifyOrders}
                  onChange={(event) => setTargetDraftForLegacy(event.target.value)}
                >
                  {draftOrders.map((draft) => (
                    <option key={draft.orderId} value={draft.orderId}>
                      {formatStaffOrderNumber(draft.orderNumber)} — {staffServiceSummary(draft)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="orders-btn orders-btn--secondary orders-btn--sm"
                  disabled={!effectiveCanModifyOrders}
                  onClick={handleAttachToExisting}
                >
                  Continue Existing Order
                </button>
              </div>
            )}

            {confirmDiscardLegacy ? (
              <div className="orders-legacy-recovery__discard-confirm">
                <span>Discard the saved cart items permanently?</span>
                <button
                  type="button"
                  className="orders-btn orders-btn--ghost orders-btn--sm"
                  onClick={() => setConfirmDiscardLegacy(false)}
                >
                  Keep
                </button>
                <button
                  type="button"
                  className="orders-btn orders-btn--danger orders-btn--sm"
                  disabled={!effectiveCanCancelOrders}
                  onClick={handleConfirmDiscardLegacy}
                >
                  Confirm Discard
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="orders-btn orders-btn--danger-outline orders-btn--sm"
                disabled={!effectiveCanCancelOrders}
                onClick={() => setConfirmDiscardLegacy(true)}
              >
                Discard Legacy Cart
              </button>
            )}
          </div>
        </section>
      )}

      {isNewOrderExpanded ? (
        <div className={workspaceMode ? undefined : "orders-new-order-expanded"}>
          <section className="orders-entry-card" aria-label="Service and destination">
            {!workspaceMode && <div className="orders-entry-card__header">
              <h3 id="orders-new-draft-heading" className="orders-entry-card__title">
                Service &amp; Destination
              </h3>
              <button
                type="button"
                className="orders-btn orders-btn--ghost orders-btn--sm"
                onClick={handleCollapseNewOrder}
              >
                Collapse
              </button>
            </div>}

            <ServiceDetailsForm
              mode="create"
              workspaceMode={workspaceMode}
              previewOccupancy={permissionAdapter?.mode === "preview"}
              orderStore={orderStore}
              initialServiceType={SERVICE_TYPES.DINE_IN}
              tableCatalog={tableCatalog}
              roomCatalog={roomCatalog}
              activeDrafts={draftOrders}
              fieldErrors={formFieldErrors}
              submitError={formSubmitError}
              conflictOrder={formConflictOrder}
              disabled={!effectiveCanCreateOrders}
              submitLabel={
                hasPendingLegacy && attachLegacyToNew
                  ? 'Start Order with Recovered Cart'
                  : 'Start Order & Open Menu'
              }
              onSubmit={handleFormSubmit}
              onContinueExistingDraft={effectiveCanModifyOrders ? onResumeDraft : undefined}
              onClearExternalErrors={onClearFormErrors}
            />
          </section>

        </div>
      ) : (
        <nav className="orders-overview-grid" aria-label="Restaurant and Café operations">
          <button
            type="button"
            className="orders-overview-tile orders-overview-tile--primary"
            disabled={!effectiveCanCreateOrders}
            aria-disabled={!effectiveCanCreateOrders}
            onClick={handleExpandNewOrder}
          >
            <span className="orders-overview-tile__main">
              <span className="orders-overview-tile__eyebrow">
                {effectiveCanCreateOrders ? 'POS Entry' : 'Restricted'}
              </span>
              <span className="orders-overview-tile__title">New Order</span>
              <span className="orders-overview-tile__desc">
                Dine-In, Takeaway, or Room Service — auto-detects active table or room sessions.
              </span>
            </span>
            <span className="orders-overview-tile__cta" aria-hidden="true">
              {effectiveCanCreateOrders ? 'Start New Order →' : 'Permission Required'}
            </span>
          </button>

          <button
            type="button"
            className="orders-overview-tile"
            disabled={!effectiveCanViewOrders}
            aria-disabled={!effectiveCanViewOrders}
            onClick={() => effectiveCanViewOrders && onOpenActiveOrders?.()}
          >
            <span className="orders-overview-tile__eyebrow">
              {effectiveCanViewOrders
                ? `${activeSessions.length} ${activeSessions.length === 1 ? 'Session' : 'Sessions'}, ${activeOrderCount} ${activeOrderCount === 1 ? 'Order' : 'Orders'}`
                : 'View Restricted'}
            </span>
            <span className="orders-overview-tile__title">Active Orders</span>
            <span className="orders-overview-tile__desc">
              {effectiveCanViewOrders && !effectiveCanCreateOrders && !effectiveCanModifyOrders
                ? 'Find active orders and check billing status.'
                : 'Resume orders, add rounds, handle billing, and close sessions.'}
            </span>
          </button>

          <button
            type="button"
            className="orders-overview-tile"
            disabled={!effectiveCanViewKitchen}
            aria-disabled={!effectiveCanViewKitchen}
            onClick={() => effectiveCanViewKitchen && onOpenKitchenOrders?.()}
          >
            <span className="orders-overview-tile__eyebrow">
              {effectiveCanViewKitchen
                ? `${activeKitchenTickets.length} Active ${
                    activeKitchenTickets.length === 1 ? 'KOT' : 'KOTs'
                  }`
                : 'View Restricted'}
            </span>
            <span className="orders-overview-tile__title">Kitchen Orders</span>
            <span className="orders-overview-tile__desc">
              Track kitchen tickets across pending, preparing, ready, and fulfilled stages.
            </span>
          </button>

          <button
            type="button"
            className="orders-overview-tile"
            disabled={!effectiveCanViewOrders}
            aria-disabled={!effectiveCanViewOrders}
            onClick={() => effectiveCanViewOrders && onOpenOrderHistory?.()}
          >
            <span className="orders-overview-tile__eyebrow">
              {effectiveCanViewOrders
                ? `${historyOrders.length} ${
                    historyOrders.length === 1 ? 'Record' : 'Records'
                  }`
                : 'View Restricted'}
            </span>
            <span className="orders-overview-tile__title">Order History</span>
            <span className="orders-overview-tile__desc">
              Inspect completed, settled, and cancelled order snapshots and KOT logs.
            </span>
          </button>

          {(effectiveCanManageMenu || effectiveCanViewMenu) &&
            typeof onOpenManageMenu === 'function' && (
              <button
                type="button"
                className="orders-overview-tile"
                onClick={onOpenManageMenu}
              >
                <span className="orders-overview-tile__eyebrow">
                  {effectiveCanManageMenu ? 'Catalog Admin' : 'Catalog Read-Only'}
                </span>
                <span className="orders-overview-tile__title">
                  {effectiveCanManageMenu
                    ? `Manage Menu (${menuItems.length})`
                    : `View Menu (${menuItems.length})`}
                </span>
                <span className="orders-overview-tile__desc">
                  {effectiveCanManageMenu
                    ? 'Add, edit, toggle availability, or remove Restaurant & Café catalog dishes.'
                    : 'Browse and inspect Restaurant & Café catalog dishes and availability (read-only).'}
                </span>
              </button>
            )}
        </nav>
      )}
    </section>
  )
}

export default ServiceEntryView
