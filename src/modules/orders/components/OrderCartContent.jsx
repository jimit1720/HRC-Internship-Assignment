import { staffServiceSummary } from '../compactOrders.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { MAX_CART_ITEM_QUANTITY } from '../../../services/cartService'
import {
  hasOrderPermission,
  ORDERS_PERMISSIONS,
} from '../../../services/ordersPermissionAdapter'
import { formatINR } from '../../../services/ordersService'
import { CartIcon, EditIcon, TrashIcon } from './MenuIcons'
import NonbreakingText from './NonbreakingText'
import DiscardOrderAction from './DiscardOrderAction'

const DIETARY_META = {
  veg: { label: 'Veg', className: 'orders-dietary--veg' },
  vegan: { label: 'Vegan', className: 'orders-dietary--vegan' },
  'non-veg': { label: 'Non-Veg', className: 'orders-dietary--non-veg' },
  unknown: { label: 'Dietary Unknown', className: 'orders-dietary--unknown' },
}

function formatMenuScopeLabel(menuIds, menuNameMap) {
  if (!Array.isArray(menuIds) || menuIds.length === 0) {
    return ''
  }
  return menuIds.map((id) => menuNameMap.get(id) || id).join(' & ')
}

/**
 * Shared cart body & footer reused by both the persistent wide-desktop right
 * Order Cart Panel and the mobile/tablet CartDrawer.
 */
function OrderCartContent({
  activeOrder = null,
  reconciledCart,
  menuDefinitions = [],
  cartError = '',
  cartWarning = '',
  isCorruptedStorage = false,
  permissionAdapter = null,
  canManageOrders = true,
  canModifyOrders,
  canConfirmOrders,
  variant = 'panel',
  onEditService,
  onDiscardOrder,
  onContinueBrowsing,
  onReviewOrder,
  onDismissError,
  onDismissWarning,
  onIncrementItem,
  onDecrementItem,
  onRemoveItem,
  onClearCart,
  onRemoveUnavailableItems,
  onAcknowledgeChanges,
  emptyActionRef,
}) {
  const [confirmClearOpen, setConfirmClearOpen] = useState(false)
  const clearCancelRef = useRef(null)
  const clearTriggerRef = useRef(null)
  const shouldFocusClearTriggerRef = useRef(false)

  const menuNameMap = useMemo(() => {
    const map = new Map()
    for (const def of menuDefinitions) {
      map.set(def.id, def.name)
    }
    return map
  }, [menuDefinitions])

  useEffect(() => {
    if (confirmClearOpen) {
      clearCancelRef.current?.focus()
    } else if (shouldFocusClearTriggerRef.current) {
      shouldFocusClearTriggerRef.current = false
      clearTriggerRef.current?.focus()
    }
  }, [confirmClearOpen])

  const {
    lines = [],
    totalQuantity = 0,
    orderableQuantity = 0,
    subtotalINR = 0,
    unavailableCount = 0,
    deletedCount = 0,
    editedCount = 0,
    hasBlockingIssues = false,
  } = reconciledCart || {}

  const blockingTotalCount = unavailableCount + deletedCount
  const serviceSummary = activeOrder ? staffServiceSummary(activeOrder) : ''

  const effectiveCanModifyOrders = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.MODIFY_ORDERS)
    : typeof canModifyOrders === 'boolean'
      ? canModifyOrders
      : Boolean(canManageOrders)

  const effectiveCanConfirmOrders = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.CONFIRM_ORDERS)
    : typeof canConfirmOrders === 'boolean'
      ? canConfirmOrders
      : effectiveCanModifyOrders

  const canAccessReview = effectiveCanModifyOrders || effectiveCanConfirmOrders

  let nextStepHint = ''
  if (!canAccessReview) {
    nextStepHint = 'Order modification or confirmation authorization is required to edit or review orders.'
  } else if (!effectiveCanModifyOrders) {
    nextStepHint = 'You can review and confirm this order.'
  } else if (isCorruptedStorage) {
    nextStepHint = 'Saved cart data is corrupted. Reset saved cart to recover.'
  } else if (hasBlockingIssues && editedCount > 0) {
    nextStepHint =
      'Remove unavailable or removed items and accept catalog updates before order review.'
  } else if (hasBlockingIssues) {
    nextStepHint =
      'Remove unavailable or removed menu items before proceeding to order review.'
  } else if (editedCount > 0) {
    nextStepHint = 'Accept pending catalog price or name updates before order review.'
  } else if (orderableQuantity <= 0) {
    nextStepHint = 'At least one available item is required.'
  }

  const canReviewOrder =
    canAccessReview &&
    !isCorruptedStorage &&
    lines.length > 0 &&
    !hasBlockingIssues &&
    editedCount === 0 &&
    orderableQuantity > 0 &&
    (!activeOrder || activeOrder.status === 'draft')

  async function handleConfirmClear() {
    const result = await onClearCart?.()
    if (!result || result.ok !== false) {
      setConfirmClearOpen(false)
    }
  }

  return (
    <>
      {activeOrder && (
        <div className="orders-cart-order-meta">
          <div className="orders-cart-order-meta__service-row">
            <span className="orders-cart-order-meta__service">{serviceSummary}</span>
            {typeof onEditService === 'function' && effectiveCanModifyOrders && (
              <button
                type="button"
                className="orders-cart-order-meta__edit-btn"
                onClick={(event) => onEditService(event.currentTarget)}
              >
                <EditIcon size={12} />
                <span>Edit</span>
              </button>
            )}
          </div>
        </div>
      )}

      <div className="orders-cart-drawer__body">
        {(cartError || (isCorruptedStorage && lines.length === 0)) && (
          <div className="orders-cart-alert orders-cart-alert--error" role="alert">
            <div className="orders-cart-alert__content">
              <p>
                {cartError ||
                  'The saved cart could not be recovered. Reset it to continue.'}
              </p>
              {isCorruptedStorage && lines.length === 0 && effectiveCanModifyOrders && (
                <button
                  type="button"
                  className="orders-btn orders-btn--danger-outline orders-cart-alert__btn"
                  onClick={handleConfirmClear}
                >
                  Reset Saved Cart
                </button>
              )}
            </div>
            {cartError && typeof onDismissError === 'function' && (
              <button
                type="button"
                className="orders-manage-alert__dismiss"
                aria-label="Dismiss cart error"
                onClick={onDismissError}
              >
                Dismiss
              </button>
            )}
          </div>
        )}

        {cartWarning && (
          <div className="orders-cart-alert orders-cart-alert--warning" role="status">
            <p>{cartWarning}</p>
            {typeof onDismissWarning === 'function' && (
              <button
                type="button"
                className="orders-manage-alert__dismiss"
                aria-label="Dismiss cart warning"
                onClick={onDismissWarning}
              >
                Dismiss
              </button>
            )}
          </div>
        )}

        {hasBlockingIssues && (
          <div className="orders-cart-reconcile orders-cart-reconcile--blocking" role="status">
            <p className="orders-cart-reconcile__text">
              <strong>Menu status changed:</strong>{' '}
              {unavailableCount > 0 &&
                `${unavailableCount} ${unavailableCount === 1 ? 'item is' : 'items are'} currently unavailable`}
              {unavailableCount > 0 && deletedCount > 0 ? ' and ' : ''}
              {deletedCount > 0 &&
                `${deletedCount} ${deletedCount === 1 ? 'item was' : 'items were'} removed from the menu`}
              . Kept below for review and excluded from the active INR subtotal.
            </p>
            {effectiveCanModifyOrders && (
              <button
                type="button"
                className="orders-btn orders-btn--danger-outline orders-cart-reconcile__action"
                onClick={onRemoveUnavailableItems}
              >
                Remove unavailable ({blockingTotalCount})
              </button>
            )}
          </div>
        )}

        {editedCount > 0 && (
          <div className="orders-cart-reconcile orders-cart-reconcile--info" role="status">
            <p className="orders-cart-reconcile__text">
              <strong>Catalog updated:</strong>{' '}
              {editedCount} {editedCount === 1 ? 'item has' : 'items have'} updated menu details
              or INR pricing. Line totals reflect current prices.
            </p>
            {effectiveCanModifyOrders && (
              <button
                type="button"
                className="orders-btn orders-btn--secondary orders-cart-reconcile__action"
                onClick={onAcknowledgeChanges}
              >
                Accept updates
              </button>
            )}
          </div>
        )}

        {lines.length === 0 ? (
          <div className="orders-cart-empty" role="status">
            <div className="orders-cart-empty__icon" aria-hidden="true">
              <CartIcon size={24} />
            </div>
            <h3 className="orders-cart-empty__title">Cart is empty</h3>
            <p className="orders-cart-empty__text">Add items from the menu.</p>
            {variant === 'drawer' && typeof onContinueBrowsing === 'function' && (
              <button
                ref={emptyActionRef}
                type="button"
                className="orders-btn orders-btn--primary"
                onClick={onContinueBrowsing}
              >
                Browse Menu
              </button>
            )}
          </div>
        ) : (
          <ul className="orders-cart-list" aria-label="Cart items">
            {lines.map((line) => {
              const dietaryMeta = DIETARY_META[line.dietary] || DIETARY_META.unknown
              const menuLabel = formatMenuScopeLabel(line.menuIds, menuNameMap)
              const isBlocked = !line.isOrderable
              const atMaxQty = line.quantity >= MAX_CART_ITEM_QUANTITY

              return (
                <li
                  key={line.itemId}
                  className={`orders-cart-line${isBlocked ? ' orders-cart-line--blocked' : ''}`}
                >
                  <div className="orders-cart-line__info">
                    <h3 className="orders-cart-line__name">
                      <NonbreakingText text={line.name} />
                    </h3>
                    <div className="orders-cart-line__badges">
                      <span className={`orders-dietary ${dietaryMeta.className}`}>
                        {dietaryMeta.label}
                      </span>
                      {menuLabel && (
                        <span className="orders-cart-line__menu-badge">{menuLabel}</span>
                      )}
                      {line.status === 'unavailable' && (
                        <span className="orders-cart-line__status-badge orders-cart-line__status-badge--unavailable">
                          Unavailable
                        </span>
                      )}
                      {line.status === 'deleted' && (
                        <span className="orders-cart-line__status-badge orders-cart-line__status-badge--deleted">
                          Removed from menu
                        </span>
                      )}
                      {line.priceChanged && (
                        <span className="orders-cart-line__status-badge orders-cart-line__status-badge--updated">
                          Price updated
                        </span>
                      )}
                    </div>

                    {line.portion && (
                      <span className="orders-cart-line__meta"><NonbreakingText text={line.portion} /></span>
                    )}

                    {line.nameChanged && line.previousName && (
                      <p className="orders-cart-line__change-note">
                        Previously: <NonbreakingText text={line.previousName} />
                      </p>
                    )}

                    {line.statusMessage && (
                      <p className="orders-cart-line__issue-note">{line.statusMessage}</p>
                    )}
                    {line.kitchenNote && (
                      <p className="orders-cart-line__note">
                        {line.quantity > 1
                          ? `Note (all ${line.quantity}): ${line.kitchenNote}`
                          : `Note: ${line.kitchenNote}`}
                      </p>
                    )}
                  </div>

                  <div className="orders-cart-line__bottom">
                    <div className="orders-cart-line__unit-price">
                      <span>{formatINR(line.unitPrice)} each</span>
                      {line.priceChanged && line.previousPrice !== null && (
                        <span className="orders-cart-line__old-price">
                          was {formatINR(line.previousPrice)}
                        </span>
                      )}
                    </div>

                    <div className="orders-cart-line__controls">
                      <div
                        className="orders-qty-stepper orders-qty-stepper--compact"
                        role="group"
                        aria-label={`Quantity controls for ${line.name}`}
                      >
                        <button
                          type="button"
                          className="orders-qty-stepper__btn"
                          disabled={!effectiveCanModifyOrders}
                          aria-disabled={!effectiveCanModifyOrders}
                          aria-label={
                            line.quantity === 1
                              ? `Remove ${line.name} from order`
                              : `Decrease quantity of ${line.name}`
                          }
                          onClick={() => effectiveCanModifyOrders && onDecrementItem?.(line.itemId)}
                        >
                          −
                        </button>
                        <span
                          className="orders-qty-stepper__value"
                          aria-label={`Quantity: ${line.quantity}`}
                        >
                          {line.quantity}
                        </span>
                        <button
                          type="button"
                          className="orders-qty-stepper__btn"
                          disabled={!effectiveCanModifyOrders || isBlocked || atMaxQty}
                          aria-disabled={!effectiveCanModifyOrders || isBlocked || atMaxQty}
                          aria-label={`Increase quantity of ${line.name}`}
                          onClick={() => effectiveCanModifyOrders && onIncrementItem?.(line.itemId)}
                        >
                          +
                        </button>
                      </div>

                      <div className="orders-cart-line__total-wrap">
                        <span
                          className={`orders-cart-line__total${
                            isBlocked ? ' orders-cart-line__total--excluded' : ''
                          }`}
                        >
                          {formatINR(line.lineTotal)}
                        </span>
                        {isBlocked && (
                          <span className="orders-cart-line__excluded-label">Excluded</span>
                        )}
                      </div>
                    </div>
                  </div>
                    {effectiveCanModifyOrders && (
                      <button
                        type="button"
                        className="orders-cart-line__remove"
                        aria-label={`Remove ${line.name} from order`}
                        onClick={() => onRemoveItem?.(line.itemId)}
                      >
                        <TrashIcon size={14} />
                      </button>
                    )}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {activeOrder && onDiscardOrder && (
        <DiscardOrderAction key={activeOrder.orderId} order={activeOrder} onDiscard={onDiscardOrder} />
      )}
      {lines.length > 0 && (
        <footer className="orders-cart-drawer__footer">
          <dl className="orders-cart-summary">
            <div className="orders-cart-summary__row">
              <dt>
                Active Items ({orderableQuantity}
                {hasBlockingIssues ? ` of ${totalQuantity}` : ''})
              </dt>
              <dd>{formatINR(subtotalINR)}</dd>
            </div>
            <div className="orders-cart-summary__row orders-cart-summary__row--total">
              <dt>INR Subtotal</dt>
              <dd>{formatINR(subtotalINR)}</dd>
            </div>
          </dl>

          {nextStepHint && (
            <p className="orders-cart-gate-note" role="status">{nextStepHint}</p>
          )}

          {confirmClearOpen ? (
            <div
              className="orders-cart-clear-confirm"
              role="alertdialog"
              aria-labelledby="orders-cart-clear-title"
            >
              <p id="orders-cart-clear-title" className="orders-cart-clear-confirm__text">
                Clear all {totalQuantity} {totalQuantity === 1 ? 'item' : 'items'} from the cart?
              </p>
              <div className="orders-cart-clear-confirm__actions">
                <button
                  ref={clearCancelRef}
                  type="button"
                  className="orders-btn orders-btn--ghost"
                  onClick={() => {
                    shouldFocusClearTriggerRef.current = true
                    setConfirmClearOpen(false)
                  }}
                >
                  Keep Items
                </button>
                <button
                  type="button"
                  className="orders-btn orders-btn--danger"
                  onClick={handleConfirmClear}
                >
                  Confirm Clear
                </button>
              </div>
            </div>
          ) : (
            <div className="orders-cart-drawer__actions-stack">
              <button
                type="button"
                className="orders-btn orders-btn--primary orders-cart-drawer__proceed"
                disabled={!canReviewOrder}
                aria-disabled={!canReviewOrder}
                title={
                  canReviewOrder
                    ? 'Review order items, add kitchen notes, and send to kitchen'
                    : nextStepHint || 'Order review unavailable'
                }
                onClick={() => {
                  if (canReviewOrder) {
                    onReviewOrder?.()
                  }
                }}
              >
                Review Order
              </button>
              <div className="orders-cart-drawer__actions">
                {effectiveCanModifyOrders && (
                  <button
                    ref={clearTriggerRef}
                    type="button"
                    className="orders-btn orders-btn--danger-outline"
                    onClick={() => setConfirmClearOpen(true)}
                  >
                    Clear Cart
                  </button>
                )}
                {variant === 'drawer' && typeof onContinueBrowsing === 'function' ? (
                  <button
                    type="button"
                    className="orders-btn orders-btn--secondary"
                    onClick={onContinueBrowsing}
                  >
                    Continue Browsing
                  </button>
                ) : typeof onEditService === 'function' && effectiveCanModifyOrders ? (
                  <button
                    type="button"
                    className="orders-btn orders-btn--secondary"
                    onClick={(event) => onEditService(event.currentTarget)}
                  >
                    Edit Service
                  </button>
                ) : null}
              </div>
            </div>
          )}
        </footer>
      )}
    </>
  )
}

export default OrderCartContent
