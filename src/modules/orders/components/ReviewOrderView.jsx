import { staffServiceSummary } from '../compactOrders.js'
import { useRef, useState } from 'react'
import { MAX_CART_ITEM_NOTE_LENGTH } from '../../../services/cartService'
import {
  hasOrderPermission,
  ORDERS_PERMISSIONS,
} from '../../../services/ordersPermissionAdapter'
import { formatINR } from '../../../services/ordersService'
import { EditIcon } from './MenuIcons'
import NonbreakingText from './NonbreakingText'

function generateSubmissionKey(orderId) {
  return `submit_${orderId}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

/**
 * Reviews service, reconciled items and kitchen notes before placement.
 */
function ReviewOrderView({
  activeOrder,
  reconciledCart,
  permissionAdapter = null,
  canManageOrders = false,
  canModifyOrders,
  canConfirmOrders,
  canPayAtPlacement = false,
  isPreviewPayment = false,
  submitError = '',
  onBackToMenu,
  onEditService,
  onUpdateItemNote,
  onUpdateInstructions,
  onRemoveUnavailableItems,
  onAcknowledgeChanges,
  onConfirmToKitchen,
  onBackToOverview,
  backToOverviewLabel = 'Back to Overview',
}) {
  const [generalInstructions, setGeneralInstructions] = useState(
    () =>
      activeOrder?.generalInstructions ??
      activeOrder?.serviceDetails?.instructions ??
      '',
  )
  const [editingItemNote, setEditingItemNote] = useState(null)
  const [idempotencyKey] = useState(() =>
    generateSubmissionKey(activeOrder?.orderId || 'draft'),
  )
  const [isSubmitting, setIsSubmitting] = useState(false)
  const submittingRef = useRef(false)

  const effectiveCanModifyOrders = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.MODIFY_ORDERS)
    : typeof canModifyOrders === 'boolean'
      ? canModifyOrders
      : Boolean(canManageOrders)

  const effectiveCanConfirmOrders = permissionAdapter
    ? hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.CONFIRM_ORDERS)
    : typeof canConfirmOrders === 'boolean'
      ? canConfirmOrders
      : Boolean(canManageOrders)

  if (!activeOrder) {
    return (
      <section className="orders-review-view" aria-labelledby="orders-review-heading">
        <div className="orders-entry-header">
          <h2 id="orders-review-heading" className="orders-entry-header__title">
            Order Review
          </h2>
          <button
            type="button"
            className="orders-btn orders-btn--secondary"
            onClick={() => onBackToOverview?.()}
          >
            {backToOverviewLabel}
          </button>
        </div>
        <p className="orders-draft-list__empty">
          No order selected.
        </p>
      </section>
    )
  }

  const {
    lines = [],
    orderableQuantity = 0,
    subtotalINR = 0,
    unavailableCount = 0,
    deletedCount = 0,
    editedCount = 0,
    hasBlockingIssues = false,
  } = reconciledCart || {}

  const blockingCount = unavailableCount + deletedCount
  const serviceSummary = staffServiceSummary(activeOrder)
  const canSubmit =
    effectiveCanConfirmOrders &&
    activeOrder.status === 'draft' &&
    lines.length > 0 &&
    orderableQuantity > 0 &&
    !hasBlockingIssues &&
    editedCount === 0 &&
    !isSubmitting

  async function handleConfirmClick(payNow = false) {
    if (!canSubmit || submittingRef.current) return
    submittingRef.current = true
    setIsSubmitting(true)
    let submitted = false
    try {
      const result = await onConfirmToKitchen?.({ generalInstructions, idempotencyKey, payNow })
      submitted = Boolean(result?.ok)
    } finally {
      if (!submitted) {
        submittingRef.current = false
        setIsSubmitting(false)
      }
    }
  }

  return (
    <section className="orders-review-view" aria-labelledby="orders-review-heading">
      <div className="orders-entry-header">
        <div className="orders-entry-header__copy">
          <h2 id="orders-review-heading" className="orders-entry-header__title">
            Order Review
          </h2>
          <p className="orders-entry-header__subtitle">{serviceSummary}</p>
        </div>

        <div className="orders-entry-header__actions">
          <button
            type="button"
            className="orders-btn orders-btn--secondary"
            onClick={() => effectiveCanModifyOrders && onEditService?.()}
            disabled={!effectiveCanModifyOrders}
            aria-disabled={!effectiveCanModifyOrders}
          >
            <EditIcon size={14} />
            <span>Edit Service</span>
          </button>
          <button
            type="button"
            className="orders-btn orders-btn--ghost"
            onClick={() => onBackToMenu?.()}
          >
            Back to Menu
          </button>
        </div>
      </div>

      {submitError && (
        <div className="orders-cart-alert orders-cart-alert--error" role="alert">
          <p>{submitError}</p>
        </div>
      )}

      {hasBlockingIssues && (
        <div className="orders-cart-reconcile orders-cart-reconcile--blocking" role="status">
          <p className="orders-cart-reconcile__text">
            <strong>Unavailable or removed items in cart:</strong> Resolve {blockingCount}{' '}
            blocked {blockingCount === 1 ? 'item' : 'items'} before sending to kitchen.
          </p>
          {effectiveCanModifyOrders && (
            <button
              type="button"
              className="orders-btn orders-btn--danger-outline orders-btn--sm"
              onClick={() => onRemoveUnavailableItems?.()}
            >
              Remove unavailable ({blockingCount})
            </button>
          )}
        </div>
      )}

      {editedCount > 0 && (
        <div className="orders-cart-reconcile orders-cart-reconcile--info" role="status">
          <p className="orders-cart-reconcile__text">
            <strong>Menu pricing or details changed:</strong> Accept updates before confirming.
          </p>
          {effectiveCanModifyOrders && (
            <button
              type="button"
              className="orders-btn orders-btn--secondary orders-btn--sm"
              onClick={() => onAcknowledgeChanges?.()}
            >
              Accept updates
            </button>
          )}
        </div>
      )}

      <div className="orders-review-card">
        <div className="orders-review-card__header">
          <h3 className="orders-entry-card__title">
            Order Items ({orderableQuantity})
          </h3>
        </div>

        {lines.length === 0 ? (
          <p className="orders-draft-list__empty">
            Cart is empty.
          </p>
        ) : (
          <ul className="orders-review-list" aria-label="Review order items">
            {lines.map((line) => {
              const note = editingItemNote?.itemId === line.itemId
                ? editingItemNote.value
                : line.kitchenNote || ''
              const noteLength = note.length
              const showNoteMeta = noteLength > 0
              return (
                <li
                  key={line.itemId}
                  className={`orders-review-line${
                    !line.isOrderable ? ' orders-review-line--blocked' : ''
                  }`}
                >
                  <div className="orders-review-line__main">
                    <div className="orders-review-line__title-row">
                      <span className="orders-review-line__qty">{line.quantity} ×</span>
                      <strong className="orders-review-line__name">
                        <NonbreakingText text={line.name} />
                      </strong>
                      {!line.isOrderable && (
                        <span className="orders-cart-line__status-badge orders-cart-line__status-badge--unavailable">
                          {line.status === 'deleted' ? 'Removed' : 'Unavailable'}
                        </span>
                      )}
                    </div>
                    <span className="orders-review-line__price">
                      {formatINR(line.unitPrice)} × {line.quantity} ={' '}
                      <strong>{formatINR(line.lineTotal)}</strong>
                    </span>
                  </div>

                  <div className="orders-review-line__note-field">
                    <label
                      htmlFor={`orders-review-note-${line.itemId}`}
                      className="orders-sr-only"
                    >
                      Item note for {line.name}
                    </label>
                    <input
                      id={`orders-review-note-${line.itemId}`}
                      type="text"
                      maxLength={MAX_CART_ITEM_NOTE_LENGTH}
                      className="orders-form__input orders-review-line__note-input"
                      value={note}
                      disabled={!effectiveCanModifyOrders}
                      aria-describedby={
                        showNoteMeta ? `orders-review-note-hint-${line.itemId}` : undefined
                      }
                      placeholder={
                        line.quantity > 1
                          ? `Note for ${line.quantity} items, e.g. 1 mild, 1 regular`
                          : 'Item note, e.g. no onion'
                      }
                      onChange={(event) => {
                        const { value } = event.target
                        setEditingItemNote({ itemId: line.itemId, value })
                        onUpdateItemNote?.(line.itemId, value)
                      }}
                      onBlur={() => setEditingItemNote(null)}
                    />
                    {showNoteMeta && (
                      <div
                        id={`orders-review-note-hint-${line.itemId}`}
                        className="orders-review-line__note-meta"
                      >
                        <span>
                          {noteLength}/{MAX_CART_ITEM_NOTE_LENGTH}
                        </span>
                      </div>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        <div className="orders-form__field orders-review-card__instructions">
          <label htmlFor="orders-review-general-instructions" className="orders-form__label">
            Kitchen instructions (optional)
          </label>
          <textarea
            id="orders-review-general-instructions"
            rows={2}
            maxLength={240}
            className="orders-form__input orders-form__textarea"
            value={generalInstructions}
            disabled={!effectiveCanModifyOrders}
            placeholder="Allergies or serving instructions"
            onChange={(event) => {
              setGeneralInstructions(event.target.value)
              onUpdateInstructions?.(event.target.value)
            }}
          />
        </div>

        <footer className="orders-review-card__footer">
          <div className="orders-review-card__subtotal">
            <span>INR Subtotal</span>
            <strong>{formatINR(subtotalINR)}</strong>
          </div>

          <div className="orders-review-card__actions">
            <button
              type="button"
              className="orders-btn orders-btn--secondary"
              onClick={() => onBackToMenu?.()}
            >
              Back to Menu
            </button>
            <button
              type="button"
              className="orders-btn orders-btn--primary"
              disabled={!canSubmit}
              aria-disabled={!canSubmit}
              onClick={() => handleConfirmClick()}
            >
              {isSubmitting ? 'Placing order…' : 'Place Order'}
            </button>
            {canPayAtPlacement && (
              <button
                type="button"
                className="orders-btn orders-btn--primary"
                disabled={!canSubmit}
                onClick={() => handleConfirmClick(true)}
              >
                {isPreviewPayment ? 'Place & Simulate Payment' : 'Place & Take Payment'}
              </button>
            )}
          </div>
        </footer>
      </div>
    </section>
  )
}

export default ReviewOrderView
