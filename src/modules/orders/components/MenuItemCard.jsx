import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MAX_CART_ITEM_QUANTITY } from '../../../services/cartService'
import { formatINR } from '../../../services/ordersService'
import { InfoIcon } from './MenuIcons'
import NonbreakingText from './NonbreakingText'
import { fitTitleElement } from './textLayout'

const DIETARY_META = {
  veg: {
    label: 'Veg',
    compactLabel: 'Veg',
    fullMeaning: 'Vegetarian',
    className: 'orders-dietary--veg',
    symbol: 'dot',
  },
  vegan: {
    label: 'Vegan',
    compactLabel: 'Vegan',
    fullMeaning: 'Vegan',
    className: 'orders-dietary--vegan',
    symbol: 'dot',
  },
  'non-veg': {
    label: 'Non-Veg',
    compactLabel: 'Non-Veg',
    fullMeaning: 'Non-Vegetarian',
    className: 'orders-dietary--non-veg',
    symbol: 'triangle',
  },
  unknown: {
    label: 'Dietary Unknown',
    compactLabel: 'Unk.',
    fullMeaning: 'Dietary Unknown',
    className: 'orders-dietary--unknown',
    symbol: 'unknown',
  },
}

/**
 * Compact equal-size POS menu item card targeting ~90–120px height without food
 * photos or placeholders. Keeps fixed stable positions across rows, long-name
 * legibility with complete-word ellipsis, accessible +/quantity controls, and
 * a compact details dialog trigger.
 */
function MenuItemCard({
  item,
  cartQuantity = 0,
  onAddToCart,
  onIncrementCartItem,
  onDecrementCartItem,
  onOpenDetails,
  onSelectItem,
  canModifyOrders = true,
}) {
  const [titleFit, setTitleFit] = useState(() => ({
    name: item.name,
    text: item.name,
    isTruncated: false,
    measured: false,
  }))
  const titleRef = useRef(null)
  const addToCartBtnRef = useRef(null)
  const decrementBtnRef = useRef(null)
  const incrementBtnRef = useRef(null)
  const pendingFocusTargetRef = useRef(null)

  useLayoutEffect(() => {
    const titleEl = titleRef.current
    if (!titleEl || typeof window === 'undefined') {
      return undefined
    }

    let rafId = 0
    let cancelled = false

    function measureAndApply() {
      rafId = 0
      if (cancelled) {
        return
      }
      const result = fitTitleElement(titleEl, item.name)
      if (!result) {
        return
      }
      setTitleFit((prev) => {
        if (
          prev.name === item.name &&
          prev.text === result.text &&
          prev.isTruncated === result.isTruncated &&
          prev.measured === true
        ) {
          return prev
        }
        return {
          name: item.name,
          text: result.text,
          isTruncated: result.isTruncated,
          measured: true,
        }
      })
    }

    function scheduleMeasure() {
      if (rafId) {
        return
      }
      if (typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(measureAndApply)
      } else {
        measureAndApply()
      }
    }

    measureAndApply()

    let resizeObserver = null
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => {
        scheduleMeasure()
      })
      resizeObserver.observe(titleEl)
    }
    window.addEventListener('resize', scheduleMeasure)

    const fontSet = typeof document !== 'undefined' ? document.fonts : null
    if (fontSet) {
      if (fontSet.ready && typeof fontSet.ready.then === 'function') {
        fontSet.ready.then(() => {
          if (!cancelled) {
            scheduleMeasure()
          }
        })
      }
      if (typeof fontSet.addEventListener === 'function') {
        fontSet.addEventListener('loadingdone', scheduleMeasure)
      }
    }

    return () => {
      cancelled = true
      if (rafId && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId)
      }
      if (resizeObserver) {
        resizeObserver.disconnect()
      }
      window.removeEventListener('resize', scheduleMeasure)
      if (fontSet && typeof fontSet.removeEventListener === 'function') {
        fontSet.removeEventListener('loadingdone', scheduleMeasure)
      }
    }
  }, [item.name])

  useEffect(() => {
    const target = pendingFocusTargetRef.current
    if (!target) {
      return
    }
    if (cartQuantity > 0 && target === 'stepper') {
      pendingFocusTargetRef.current = null
      const nextBtn =
        incrementBtnRef.current && !incrementBtnRef.current.disabled
          ? incrementBtnRef.current
          : decrementBtnRef.current
      nextBtn?.focus()
    } else if (cartQuantity === 0 && target === 'add') {
      pendingFocusTargetRef.current = null
      addToCartBtnRef.current?.focus()
    }
  }, [cartQuantity])

  const isAvailable = item.available === true
  const dietaryInfo = DIETARY_META[item.dietary] || DIETARY_META.unknown
  const isGlutenFree =
    Array.isArray(item.dietaryTags) && item.dietaryTags.includes('gluten-free')
  const hasCartHandlers = typeof onAddToCart === 'function'
  const hasOrderAction = typeof onSelectItem === 'function'
  const atMaxQty = cartQuantity >= MAX_CART_ITEM_QUANTITY

  const activeTitleFit =
    titleFit.name === item.name
      ? titleFit
      : { text: item.name, isTruncated: false, measured: false }
  const isTruncated = activeTitleFit.isTruncated
  const isTitleFitted = activeTitleFit.measured

  function handleOpenDetails(triggerEl) {
    onOpenDetails?.(item, triggerEl)
  }

  function handleCardClick(event) {
    const target = event.target
    if (
      target &&
      typeof target.closest === 'function' &&
      target.closest('button, a, input, select, textarea, [data-card-interactive="true"]')
    ) {
      return
    }
    if (
      typeof window !== 'undefined' &&
      typeof window.getSelection === 'function' &&
      window.getSelection()?.toString()
    ) {
      return
    }
    handleOpenDetails(event.currentTarget)
  }

  return (
    <article
      className={`orders-pos-card${isAvailable ? '' : ' orders-pos-card--unavailable'}${
        cartQuantity > 0 ? ' orders-pos-card--in-cart' : ''
      }`}
      aria-label={`${item.name}, ${formatINR(item.price)}, ${isAvailable ? 'Available' : 'Unavailable'}`}
      onClick={handleCardClick}
    >
      <div className="orders-pos-card__top">
        <div className="orders-pos-card__badges">
          <span
            className={`orders-dietary orders-dietary--compact ${dietaryInfo.className}`}
            title={dietaryInfo.fullMeaning}
          >
            <span className="orders-dietary__mark" aria-hidden="true">
              {dietaryInfo.symbol === 'triangle' ? (
                <svg viewBox="0 0 12 12" width="9" height="9" focusable="false">
                  <polygon points="6,2 10.5,10 1.5,10" fill="currentColor" />
                </svg>
              ) : dietaryInfo.symbol === 'unknown' ? (
                <svg viewBox="0 0 12 12" width="9" height="9" focusable="false">
                  <line
                    x1="2.5"
                    y1="6"
                    x2="9.5"
                    y2="6"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                  />
                </svg>
              ) : (
                <svg viewBox="0 0 12 12" width="9" height="9" focusable="false">
                  <circle cx="6" cy="6" r="4" fill="currentColor" />
                </svg>
              )}
            </span>
            <span className="orders-badge-label-full">{dietaryInfo.label}</span>
            <span className="orders-badge-label-compact" aria-hidden="true">
              {dietaryInfo.compactLabel}
            </span>
            {dietaryInfo.fullMeaning !== dietaryInfo.label && (
              <span className="orders-sr-only"> ({dietaryInfo.fullMeaning})</span>
            )}
          </span>

          {isGlutenFree && (
            <span className="orders-tag orders-tag--gf" title="Gluten-Free">
              <span aria-hidden="true">GF</span>
              <span className="orders-sr-only">Gluten-Free</span>
            </span>
          )}
        </div>

        <div className="orders-pos-card__top-right">
          {!isAvailable && (
            <span
              className="orders-availability orders-availability--off orders-availability--compact"
              title="Unavailable"
            >
              Unavailable
            </span>
          )}
          <button
            type="button"
            className="orders-pos-card__info-btn"
            aria-haspopup="dialog"
            aria-label={`Show details for ${item.name}`}
            title={`Details for ${item.name}`}
            onClick={(event) => {
              event.stopPropagation()
              handleOpenDetails(event.currentTarget)
            }}
          >
            <InfoIcon size={14} />
          </button>
        </div>
      </div>

      <h3
        ref={titleRef}
        className="orders-pos-card__title"
        title={item.name}
        aria-label={isTruncated ? item.name : undefined}
        data-title-fitted={isTitleFitted ? 'true' : undefined}
      >
        {isTruncated ? (
          <span aria-hidden="true">
            <NonbreakingText text={activeTitleFit.text} />
          </span>
        ) : (
          <NonbreakingText text={item.name} />
        )}
      </h3>

      <div className="orders-pos-card__bottom">
        <span className="orders-pos-card__price">{formatINR(item.price)}</span>

        <div
          className="orders-pos-card__actions"
          data-card-interactive="true"
          onClick={(event) => event.stopPropagation()}
        >
          {hasCartHandlers && canModifyOrders ? (
            cartQuantity > 0 ? (
              <div
                className="orders-qty-stepper orders-qty-stepper--compact"
                role="group"
                aria-label={`Quantity in order for ${item.name}`}
              >
                <button
                  ref={decrementBtnRef}
                  type="button"
                  className="orders-qty-stepper__btn"
                  aria-label={
                    cartQuantity === 1
                      ? `Remove ${item.name} from order`
                      : `Decrease quantity of ${item.name}`
                  }
                  onClick={(event) => {
                    event.stopPropagation()
                    if (
                      cartQuantity === 1 &&
                      typeof document !== 'undefined' &&
                      document.activeElement === event.currentTarget
                    ) {
                      pendingFocusTargetRef.current = 'add'
                    }
                    onDecrementCartItem?.(item)
                  }}
                >
                  −
                </button>
                <span
                  className="orders-qty-stepper__value"
                  aria-label={`In order: ${cartQuantity}`}
                >
                  {cartQuantity}
                </span>
                <button
                  ref={incrementBtnRef}
                  type="button"
                  className="orders-qty-stepper__btn"
                  disabled={!isAvailable || atMaxQty}
                  aria-disabled={!isAvailable || atMaxQty}
                  aria-label={`Increase quantity of ${item.name}`}
                  onClick={(event) => {
                    event.stopPropagation()
                    if (isAvailable) {
                      onIncrementCartItem?.(item)
                    }
                  }}
                >
                  +
                </button>
              </div>
            ) : (
              <button
                ref={addToCartBtnRef}
                type="button"
                className="orders-pos-card__add-btn"
                disabled={!isAvailable}
                aria-disabled={!isAvailable}
                aria-label={
                  isAvailable
                    ? `Add ${item.name} to order`
                    : `${item.name} is currently unavailable`
                }
                onClick={(event) => {
                  event.stopPropagation()
                  if (isAvailable) {
                    if (
                      typeof document !== 'undefined' &&
                      document.activeElement === event.currentTarget
                    ) {
                      pendingFocusTargetRef.current = 'stepper'
                    }
                    onAddToCart(item)
                  }
                }}
              >
                {isAvailable ? '+ Add' : 'Out'}
              </button>
            )
          ) : hasOrderAction && canModifyOrders ? (
            <button
              type="button"
              className="orders-pos-card__add-btn"
              disabled={!isAvailable}
              aria-disabled={!isAvailable}
              onClick={(event) => {
                event.stopPropagation()
                if (isAvailable) {
                  onSelectItem(item)
                }
              }}
            >
              {isAvailable ? '+ Add' : 'Out'}
            </button>
          ) : (
            <span className="orders-item-card__status-note">
              {isAvailable ? 'Available' : 'Unavailable'}
            </span>
          )}
        </div>
      </div>
    </article>
  )
}

export default MenuItemCard
