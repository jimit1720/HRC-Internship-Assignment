import { useCallback, useEffect, useRef } from 'react'
import {
  getFocusableElements,
  resolveDrawerReturnFocus,
  trapFocusOnTab,
} from './cartFocusTrap'
import { CloseIcon } from './MenuIcons'
import OrderCartContent from './OrderCartContent'

/**
 * Mobile & tablet accessible order cart drawer (< 1200px) sharing OrderCartContent
 * with the wide-desktop persistent right cart panel.
 */
function CartDrawer({
  isOpen,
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
  onClose,
  onContinueBrowsing,
  onReviewOrder,
  onEditService,
  onDiscardOrder,
  onDismissError,
  onDismissWarning,
  onIncrementItem,
  onDecrementItem,
  onRemoveItem,
  onClearCart,
  onRemoveUnavailableItems,
  onAcknowledgeChanges,
  returnFocusRef,
  getReturnFocusTarget,
}) {
  const drawerRef = useRef(null)
  const closeButtonRef = useRef(null)
  const emptyBrowseButtonRef = useRef(null)
  const wasOpenRef = useRef(false)

  const requestClose = useCallback(() => {
    onClose?.()
  }, [onClose])

  useEffect(() => {
    if (isOpen) {
      wasOpenRef.current = true
      ;(closeButtonRef.current || drawerRef.current)?.focus()
      const previousOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
      return () => {
        document.body.style.overflow = previousOverflow
      }
    }

    if (wasOpenRef.current) {
      wasOpenRef.current = false
      const target =
        typeof getReturnFocusTarget === 'function'
          ? getReturnFocusTarget()
          : resolveDrawerReturnFocus({
              triggerElement: returnFocusRef?.current || null,
            })
      target?.focus?.()
    }
    return undefined
  }, [isOpen, getReturnFocusTarget, returnFocusRef])

  useEffect(() => {
    if (!isOpen) {
      return undefined
    }
    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault()
        requestClose()
        return
      }
      if (event.key === 'Tab') {
        trapFocusOnTab(event, drawerRef.current)
      }
    }
    function handleFocusIn(event) {
      const container = drawerRef.current
      if (!container) {
        return
      }
      if (event.target && !container.contains(event.target)) {
        const focusable = getFocusableElements(container)
        ;(focusable[0] || closeButtonRef.current || container)?.focus?.()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('focusin', handleFocusIn)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('focusin', handleFocusIn)
    }
  }, [isOpen, requestClose])

  const lineCount = reconciledCart?.lines?.length || 0
  const editedCountValue = reconciledCart?.editedCount || 0
  const hasBlockingValue = Boolean(reconciledCart?.hasBlockingIssues)

  useEffect(() => {
    if (!isOpen) {
      return
    }
    const container = drawerRef.current
    if (
      container &&
      typeof document !== 'undefined' &&
      document.activeElement &&
      !container.contains(document.activeElement)
    ) {
      if (lineCount === 0 && emptyBrowseButtonRef.current) {
        emptyBrowseButtonRef.current.focus()
      } else {
        ;(closeButtonRef.current || container)?.focus?.()
      }
    }
  }, [
    isOpen,
    lineCount,
    editedCountValue,
    hasBlockingValue,
    cartError,
    cartWarning,
    isCorruptedStorage,
  ])

  if (!isOpen) {
    return null
  }

  const totalQuantity = reconciledCart?.totalQuantity || 0

  function handleContinueBrowsingClick() {
    if (typeof onContinueBrowsing === 'function') {
      onContinueBrowsing()
    } else {
      onClose?.()
    }
  }

  return (
    <div className="orders-cart-overlay" role="presentation">
      <div
        className="orders-cart-backdrop"
        aria-hidden="true"
        onClick={requestClose}
      />

      <aside
        ref={drawerRef}
        id="orders-cart-panel"
        className="orders-cart-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="orders-cart-heading"
        tabIndex={-1}
      >
        <header className="orders-cart-drawer__header">
          <div className="orders-cart-drawer__title-group">
            <h2 id="orders-cart-heading" className="orders-cart-drawer__title">
              Order Cart
              <span className="orders-cart-drawer__count">
                {totalQuantity} {totalQuantity === 1 ? 'item' : 'items'}
              </span>
            </h2>
          </div>

          <button
            ref={closeButtonRef}
            type="button"
            className="orders-cart-drawer__close"
            aria-label="Close order cart"
            onClick={requestClose}
          >
            <CloseIcon size={18} />
          </button>
        </header>

        <OrderCartContent
          activeOrder={activeOrder}
          reconciledCart={reconciledCart}
          menuDefinitions={menuDefinitions}
          cartError={cartError}
          cartWarning={cartWarning}
          isCorruptedStorage={isCorruptedStorage}
          permissionAdapter={permissionAdapter}
          canManageOrders={canManageOrders}
          canModifyOrders={canModifyOrders}
          canConfirmOrders={canConfirmOrders}
          variant="drawer"
          onEditService={onEditService}
          onDiscardOrder={onDiscardOrder}
          onContinueBrowsing={handleContinueBrowsingClick}
          onReviewOrder={onReviewOrder}
          onDismissError={onDismissError}
          onDismissWarning={onDismissWarning}
          onIncrementItem={onIncrementItem}
          onDecrementItem={onDecrementItem}
          onRemoveItem={onRemoveItem}
          onClearCart={onClearCart}
          onRemoveUnavailableItems={onRemoveUnavailableItems}
          onAcknowledgeChanges={onAcknowledgeChanges}
          emptyActionRef={emptyBrowseButtonRef}
        />
      </aside>
    </div>
  )
}

export default CartDrawer
