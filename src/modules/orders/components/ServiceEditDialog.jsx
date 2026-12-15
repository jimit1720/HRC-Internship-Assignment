import { useEffect, useEffectEvent, useRef } from 'react'
import { getFocusableElements, trapFocusOnTab } from './cartFocusTrap'
import { CloseIcon } from './MenuIcons'
import ServiceDetailsForm from './ServiceDetailsForm'

/**
 * Accessible modal dialog allowing staff to amend service details for the active draft order
 * using the same validated ServiceDetailsForm.
 * Cancelling keeps the previous service, order ID, token, and cart untouched.
 */
function ServiceEditDialog({
  isOpen,
  activeOrder,
  tableCatalog,
  roomCatalog,
  activeDrafts = [],
  fieldErrors = {},
  submitError = '',
  conflictOrder = null,
  onSave,
  onCancel,
  onClearErrors,
}) {
  const dialogRef = useRef(null)
  const closeBtnRef = useRef(null)
  const requestClose = useEffectEvent(() => onCancel?.())
  const isVisible = Boolean(isOpen && activeOrder)

  useEffect(() => {
    if (!isVisible) return undefined

    const previousFocus = document.activeElement
    ;(closeBtnRef.current || dialogRef.current)?.focus?.()

    const prevOverflow =
      typeof document !== 'undefined' ? document.body.style.overflow : ''
    if (typeof document !== 'undefined') {
      document.body.style.overflow = 'hidden'
    }

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault()
        requestClose()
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

    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('focusin', handleFocusIn)

    return () => {
      if (typeof document !== 'undefined') {
        document.body.style.overflow = prevOverflow
      }
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('focusin', handleFocusIn)
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [isVisible])

  if (!isOpen || !activeOrder) {
    return null
  }

  return (
    <div className="orders-modal-overlay" role="presentation">
      <div className="orders-modal-backdrop" aria-hidden="true" onClick={onCancel} />
      <div
        ref={dialogRef}
        className="orders-modal-dialog orders-modal-dialog--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="orders-service-edit-title"
        tabIndex={-1}
      >
        <header className="orders-modal-dialog__header">
          <div>
            <h2 id="orders-service-edit-title" className="orders-modal-dialog__title">
              Edit Service
            </h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="orders-cart-drawer__close"
            aria-label="Cancel editing service details"
            onClick={onCancel}
          >
            <CloseIcon size={18} />
          </button>
        </header>

        <div className="orders-modal-dialog__body">
          <ServiceDetailsForm
            mode="edit"
            workspaceMode
            initialServiceType={activeOrder.serviceType}
            initialDetails={activeOrder.serviceDetails}
            currentOrderId={activeOrder.orderId}
            tableCatalog={tableCatalog}
            roomCatalog={roomCatalog}
            activeDrafts={activeDrafts}
            fieldErrors={fieldErrors}
            submitError={submitError}
            conflictOrder={conflictOrder}
            submitLabel="Save Service Changes"
            onSubmit={onSave}
            onCancel={onCancel}
            onClearExternalErrors={onClearErrors}
          />
        </div>
      </div>
    </div>
  )
}

export default ServiceEditDialog
