import { formatRoomOption, staffServiceSummary } from '../compactOrders.js'
import { formatStaffOrderNumber } from '../../../services/orderSessionService.js'
import { useId, useMemo, useState } from 'react'
import {
  findActiveDraftConflict,
  findActiveSessionByDestination,
  formatLocalDateInputValue,
  FULFILLMENT_METHODS,
  getSessionSummary,
  KOT_STATUSES,
  ORDER_STATUSES,
  splitScheduledDateTime,
  validateServiceFormInput,
} from '../../../services/orderSessionService'
import {
  createHostRoomCatalogAdapter,
  createHostTableCatalogAdapter,
  listServiceRooms,
  listServiceTables,
  SERVICE_TYPES,
  TAKEAWAY_PICKUP_PREFERENCES,
} from '../../../services/serviceSelectionService'

function buildInitialMode(order) {
  if (!order) {
    return 'transfer-order'
  }
  if (order.serviceType === SERVICE_TYPES.DINE_IN) {
    if (order.fulfillment?.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY) {
      return 'return-to-dine-in'
    }
    return 'table-linked-takeaway'
  }
  return 'transfer-order'
}

function buildInitialTargetService(order) {
  if (!order) {
    return SERVICE_TYPES.DINE_IN
  }
  if (order.serviceType === SERVICE_TYPES.TAKEAWAY) {
    return SERVICE_TYPES.DINE_IN
  }
  if (order.serviceType === SERVICE_TYPES.ROOM_SERVICE) {
    return SERVICE_TYPES.DINE_IN
  }
  return SERVICE_TYPES.ROOM_SERVICE
}

/**
 * Shared inline editor for amending operational service, packaging, or destination routing
 * on confirmed open unbilled orders inside existing inspection and KOT cards.
 */
function InlineServiceAmendmentEditor({
  order,
  orderStore,
  tableCatalog,
  roomCatalog,
  disabled = false,
  onSave,
  onCancel,
}) {
  const formId = useId()
  const resolvedTableCatalog = useMemo(
    () => tableCatalog || listServiceTables(createHostTableCatalogAdapter()),
    [tableCatalog],
  )
  const resolvedRoomCatalog = useMemo(
    () => roomCatalog || listServiceRooms(createHostRoomCatalogAdapter()),
    [roomCatalog],
  )
  const tables = Array.isArray(resolvedTableCatalog?.items) ? resolvedTableCatalog.items : []
  const rooms = Array.isArray(resolvedRoomCatalog?.items) ? resolvedRoomCatalog.items : []

  const currentOrderId = order?.orderId || ''
  const currentSessionId = order?.sessionId || ''
  const isDineIn = order?.serviceType === SERVICE_TYPES.DINE_IN
  const isTableLinkedTakeaway =
    isDineIn && order?.fulfillment?.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY

  const [amendmentMode, setAmendmentMode] = useState(() => buildInitialMode(order))
  const [targetServiceType, setTargetServiceType] = useState(() =>
    buildInitialTargetService(order),
  )

  const [tableId, setTableId] = useState(() => order?.serviceDetails?.tableId || '')
  const [guestCount, setGuestCount] = useState(() =>
    order?.serviceDetails?.guestCount ? String(order.serviceDetails.guestCount) : '2',
  )
  const [guestName, setGuestName] = useState(
    () => order?.serviceDetails?.guestName || order?.serviceDetails?.customerName || '',
  )

  const [roomId, setRoomId] = useState(() => order?.serviceDetails?.roomId || '')
  const [stayRef, setStayRef] = useState(() => order?.serviceDetails?.stayRef || '')
  const visibleStayRef = stayRef === rooms.find(({ id }) => id === roomId)?.mockStayRef ? '' : stayRef

  const [customerName, setCustomerName] = useState(
    () => order?.serviceDetails?.customerName || order?.serviceDetails?.guestName || '',
  )
  const [phone, setPhone] = useState(() => order?.serviceDetails?.phone || '')
  const [pickupPreference, setPickupPreference] = useState(
    () =>
      order?.fulfillment?.pickupPreference ||
      order?.serviceDetails?.pickupPreference ||
      TAKEAWAY_PICKUP_PREFERENCES.ASAP,
  )
  const initialSplitSchedule = useMemo(
    () =>
      splitScheduledDateTime(
        order?.fulfillment?.scheduledTime || order?.serviceDetails?.scheduledTime || '',
      ),
    [order],
  )
  const [scheduledDate, setScheduledDate] = useState(() => initialSplitSchedule.scheduledDate)
  const [scheduledTime, setScheduledTime] = useState(() => initialSplitSchedule.scheduledTime)
  const instructions =
    order?.fulfillment?.instructions || order?.serviceDetails?.instructions || ''

  const [reason, setReason] = useState('')
  const [confirmSameCustomer, setConfirmSameCustomer] = useState(false)
  const [confirmWholeSessionTransfer, setConfirmWholeSessionTransfer] = useState(false)
  const [fieldErrors, setFieldErrors] = useState({})
  const [submitError, setSubmitError] = useState('')
  const [requestId] = useState(
    () => `amend_req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
  )

  const currentSession = orderStore?.sessionsById?.[order?.sessionId] || null
  const currentSummary = order ? staffServiceSummary(order) : ''

  const wholeSessionCheck = useMemo(() => {
    if (!currentSession || currentSession.serviceType !== SERVICE_TYPES.DINE_IN) {
      return { eligible: false, blockers: ['Not a Dine-In session.'] }
    }
    const blockers = []
    for (const ordId of currentSession.orderIds || []) {
      const o = orderStore?.ordersById?.[ordId]
      if (!o) {
        blockers.push(`Missing order ${ordId}.`)
        continue
      }
      if (o.status !== ORDER_STATUSES.OPEN || o.billId) {
        blockers.push(`${formatStaffOrderNumber(o.orderNumber)} is ${o.billId ? 'billed' : o.status}.`)
        continue
      }
      const k = o.kotId ? orderStore?.kotsById?.[o.kotId] : null
      if (
        !k ||
        (k.status !== KOT_STATUSES.PENDING &&
          k.status !== KOT_STATUSES.PREPARING &&
          k.status !== KOT_STATUSES.READY)
      ) {
        blockers.push(`${formatStaffOrderNumber(o.orderNumber)} KOT is ${k ? k.status : 'missing'}.`)
      }
    }
    return { eligible: blockers.length === 0, blockers }
  }, [currentSession, orderStore])

  const effectiveTargetService =
    amendmentMode === 'transfer-order' ? targetServiceType : SERVICE_TYPES.DINE_IN

  const activeTargetDineInSession = useMemo(() => {
    if (
      !orderStore ||
      (amendmentMode !== 'transfer-order' && amendmentMode !== 'whole-session-table-move')
    ) {
      return null
    }
    if (effectiveTargetService !== SERVICE_TYPES.DINE_IN || !tableId) {
      return null
    }
    const found = findActiveSessionByDestination(orderStore, {
      serviceType: SERVICE_TYPES.DINE_IN,
      tableId,
    })
    if (!found || found.sessionId === currentSessionId) {
      return null
    }
    return getSessionSummary(orderStore, found.sessionId)
  }, [orderStore, amendmentMode, effectiveTargetService, tableId, currentSessionId])

  const activeTargetRoomSession = useMemo(() => {
    if (!orderStore || amendmentMode !== 'transfer-order') {
      return null
    }
    if (effectiveTargetService !== SERVICE_TYPES.ROOM_SERVICE || !roomId) {
      return null
    }
    const found = findActiveSessionByDestination(orderStore, {
      serviceType: SERVICE_TYPES.ROOM_SERVICE,
      roomId,
      stayRef,
    })
    if (!found || found.sessionId === currentSessionId) {
      return null
    }
    return getSessionSummary(orderStore, found.sessionId)
  }, [orderStore, amendmentMode, effectiveTargetService, roomId, stayRef, currentSessionId])

  const targetDraftConflict = useMemo(() => {
    if (!orderStore) {
      return null
    }
    if (
      amendmentMode === 'whole-session-table-move' ||
      (amendmentMode === 'transfer-order' && targetServiceType === SERVICE_TYPES.DINE_IN)
    ) {
      return tableId
        ? findActiveDraftConflict(orderStore, SERVICE_TYPES.DINE_IN, { tableId }, currentOrderId)
        : null
    }
    if (amendmentMode === 'transfer-order' && targetServiceType === SERVICE_TYPES.ROOM_SERVICE) {
      return roomId || stayRef
        ? findActiveDraftConflict(
            orderStore,
            SERVICE_TYPES.ROOM_SERVICE,
            { roomId, stayRef },
            currentOrderId,
          )
        : null
    }
    return null
  }, [orderStore, amendmentMode, targetServiceType, tableId, roomId, stayRef, currentOrderId])

  function handleRoomChange(nextRoomId) {
    const matchedRoom = rooms.find((r) => r.id === nextRoomId) || null
    const prevRoom = rooms.find((r) => r.id === roomId) || null
    const prevAutoStay = prevRoom?.mockStayRef || ''
    const shouldAutoFill = !stayRef || stayRef === prevAutoStay
    setRoomId(nextRoomId)
    if (shouldAutoFill) {
      setStayRef(matchedRoom?.mockStayRef || '')
    }
    setConfirmSameCustomer(false)
    setFieldErrors({})
    setSubmitError('')
  }

  function buildPayload() {
    if (amendmentMode === 'table-linked-takeaway') {
      return {
        orderId: order.orderId,
        amendmentMode: 'table-linked-takeaway',
        detailsInput: {
          pickupPreference,
          scheduledDate,
          scheduledTime,
          instructions,
        },
        reason,
        expectedRevision: order.serviceRevision || 0,
        requestId,
      }
    }
    if (amendmentMode === 'return-to-dine-in') {
      return {
        orderId: order.orderId,
        amendmentMode: 'return-to-dine-in',
        detailsInput: {},
        reason,
        expectedRevision: order.serviceRevision || 0,
        requestId,
      }
    }
    if (amendmentMode === 'whole-session-table-move') {
      return {
        orderId: order.orderId,
        amendmentMode: 'whole-session-table-move',
        detailsInput: {
          tableId,
          guestCount,
          guestName,
        },
        confirmWholeSessionTransfer,
        reason,
        expectedRevision: order.serviceRevision || 0,
        requestId,
      }
    }
    // transfer-order
    const detailsInput =
      targetServiceType === SERVICE_TYPES.DINE_IN
        ? { tableId, guestCount, guestName, instructions }
        : targetServiceType === SERVICE_TYPES.ROOM_SERVICE
          ? { roomId, stayRef, guestName, instructions }
          : { customerName, phone, pickupPreference, scheduledDate, scheduledTime, instructions }
    return {
      orderId: order.orderId,
      amendmentMode: 'transfer-order',
      serviceType: targetServiceType,
      detailsInput,
      confirmSameCustomer,
      reason,
      expectedRevision: order.serviceRevision || 0,
      requestId,
    }
  }

  function getPreviewSummary() {
    if (amendmentMode === 'table-linked-takeaway') {
      const tableCode =
        order?.serviceDetails?.tableCode || order?.serviceDetails?.tableLabel || 'Table'
      return {
        nextRouting: `Takeaway delivered to ${tableCode}`,
        billingRelation:
          'This order stays on the table bill.',
      }
    }
    if (amendmentMode === 'return-to-dine-in') {
      const tableCode =
        order?.serviceDetails?.tableCode || order?.serviceDetails?.tableLabel || 'Table'
      return {
        nextRouting: `Dine-In at ${tableCode}`,
        billingRelation: `Keeps same Dine-In session & combined table bill; retires token ${order?.fulfillment?.linkedTakeawayToken || ''}.`,
      }
    }
    if (amendmentMode === 'whole-session-table-move') {
      const tbl = tables.find((t) => t.id === tableId)
      const tableLabel = tbl?.code || 'Select target table'
      return {
        nextRouting: isTableLinkedTakeaway
          ? `Whole session -> ${tableLabel} (preserves ${order?.fulfillment?.linkedTakeawayToken} delivered to ${tbl?.code || 'new table'})`
          : `Move the entire party to ${tableLabel}`,
        billingRelation:
          'All eligible orders move together and remain on the same bill.',
      }
    }
    if (targetServiceType === SERVICE_TYPES.DINE_IN) {
      const tbl = tables.find((t) => t.id === tableId)
      const tableLabel = tbl ? tbl.code : 'Select table'
      return {
        nextRouting: isTableLinkedTakeaway
          ? `Takeaway ${order?.fulfillment?.linkedTakeawayToken} to ${tableLabel}`
          : `Dine-In, ${tableLabel}`,
        billingRelation: activeTargetDineInSession
          ? `Attaches ONLY this order to active ${tableLabel} session (${activeTargetDineInSession.session.destination?.guestName || 'same party'}).`
          : `Transfers ONLY this order into a new Dine-In session at ${tableLabel}.`,
      }
    }
    if (targetServiceType === SERVICE_TYPES.ROOM_SERVICE) {
      const rm = rooms.find((r) => r.id === roomId)
      const roomLabel = rm ? `Room ${rm.number}` : 'Select room'
      return {
        nextRouting: `Room Service at ${roomLabel}${visibleStayRef ? ` (${visibleStayRef})` : ''}`,
        billingRelation: activeTargetRoomSession
          ? `Attaches this order to the active session for ${roomLabel}.`
          : `Transfers ONLY this order into a new Room Service session for ${roomLabel}.`,
      }
    }
    if (order?.serviceType === SERVICE_TYPES.TAKEAWAY) {
      return {
        nextRouting: `Takeaway ${order?.serviceDetails?.takeawayToken || ''} (details updated)`,
        billingRelation: 'The bill stays the same.',
      }
    }
    return {
      nextRouting: 'Takeaway',
      billingRelation:
        'This order will have its own bill.',
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (disabled) {
      return
    }
    setFieldErrors({})
    setSubmitError('')

    if (!reason.trim()) {
      setFieldErrors({ reason: 'Enter a brief reason for this service/routing amendment.' })
      setSubmitError('Amendment reason is required.')
      return
    }

    if (amendmentMode === 'whole-session-table-move') {
      const check = validateServiceFormInput(
        SERVICE_TYPES.DINE_IN,
        { tableId, guestCount, guestName },
        { tableCatalog: resolvedTableCatalog },
      )
      if (!check.ok) {
        setFieldErrors(check.fieldErrors)
        setSubmitError(check.errorSummary)
        return
      }
      if (!confirmWholeSessionTransfer) {
        setFieldErrors({
          confirmWholeSessionTransfer: 'Confirm moving the whole Dine-In party together.',
        })
        setSubmitError('Explicit confirmation is required to move the entire table session.')
        return
      }
    } else if (amendmentMode === 'transfer-order') {
      const input =
        targetServiceType === SERVICE_TYPES.DINE_IN
          ? { tableId, guestCount, guestName, instructions }
          : targetServiceType === SERVICE_TYPES.ROOM_SERVICE
            ? { roomId, stayRef, guestName, instructions }
            : { customerName, phone, pickupPreference, scheduledDate, scheduledTime, instructions }
      const check = validateServiceFormInput(targetServiceType, input, {
        tableCatalog: resolvedTableCatalog,
        roomCatalog: resolvedRoomCatalog,
      })
      if (!check.ok) {
        setFieldErrors(check.fieldErrors)
        setSubmitError(check.errorSummary)
        return
      }
    }

    const res = await onSave?.(buildPayload())
    if (res && res.ok === false) {
      setFieldErrors(res.fieldErrors || {})
      setSubmitError(res.error || 'Could not save service amendment.')
    }
  }

  const preview = getPreviewSummary()

  return (
    <form
      className="orders-inline-amend-form"
      onSubmit={handleSubmit}
      noValidate
      aria-label={`Amend service and routing for ${formatStaffOrderNumber(order?.orderNumber) || 'order'}`}
    >
      <div className="orders-inline-amend-form__head">
        <strong>Edit Service</strong>
      </div>

      {submitError && (
        <div className="orders-form__alert" role="alert">
          <p>{submitError}</p>
        </div>
      )}

      {isDineIn ? (
        <div className="orders-form__field">
          <span id={`${formId}-mode-label`} className="orders-form__label">
          Change <span className="orders-form__required">*</span>
          </span>
          <div
            className="orders-pill-row"
            role="radiogroup"
            aria-labelledby={`${formId}-mode-label`}
          >
            {!isTableLinkedTakeaway ? (
              <button
                type="button"
                role="radio"
                aria-checked={amendmentMode === 'table-linked-takeaway'}
                disabled={disabled}
                className={`orders-filter-pill${
                  amendmentMode === 'table-linked-takeaway' ? ' orders-filter-pill--active' : ''
                }`}
                onClick={() => {
                  setAmendmentMode('table-linked-takeaway')
                  setFieldErrors({})
                  setSubmitError('')
                }}
              >
                Pack as Takeaway (Deliver to Table)
              </button>
            ) : (
              <button
                type="button"
                role="radio"
                aria-checked={amendmentMode === 'return-to-dine-in'}
                disabled={disabled}
                className={`orders-filter-pill${
                  amendmentMode === 'return-to-dine-in' ? ' orders-filter-pill--active' : ''
                }`}
                onClick={() => {
                  setAmendmentMode('return-to-dine-in')
                  setFieldErrors({})
                  setSubmitError('')
                }}
              >
                Return to Normal Dine-In
              </button>
            )}

            <button
              type="button"
              role="radio"
              aria-checked={amendmentMode === 'whole-session-table-move'}
              disabled={disabled}
              className={`orders-filter-pill${
                amendmentMode === 'whole-session-table-move' ? ' orders-filter-pill--active' : ''
              }`}
              onClick={() => {
                setAmendmentMode('whole-session-table-move')
                setConfirmWholeSessionTransfer(false)
                setFieldErrors({})
                setSubmitError('')
              }}
            >
              Move Whole Table Party
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={amendmentMode === 'transfer-order'}
              disabled={disabled}
              className={`orders-filter-pill${
                amendmentMode === 'transfer-order' ? ' orders-filter-pill--active' : ''
              }`}
              onClick={() => {
                setAmendmentMode('transfer-order')
                setConfirmSameCustomer(false)
                setFieldErrors({})
                setSubmitError('')
              }}
            >
              Transfer This Order Only
            </button>
          </div>
        </div>
      ) : (
        <div className="orders-form__field">
          <span id={`${formId}-svc-label`} className="orders-form__label">
            Target Service <span className="orders-form__required">*</span>
          </span>
          <div
            className="orders-pill-row"
            role="radiogroup"
            aria-labelledby={`${formId}-svc-label`}
          >
            {[
              { id: SERVICE_TYPES.DINE_IN, label: 'Dine-In' },
              { id: SERVICE_TYPES.TAKEAWAY, label: 'Takeaway' },
              { id: SERVICE_TYPES.ROOM_SERVICE, label: 'Room Service' },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={targetServiceType === opt.id}
                disabled={disabled}
                className={`orders-filter-pill${
                  targetServiceType === opt.id ? ' orders-filter-pill--active' : ''
                }`}
                onClick={() => {
                  setTargetServiceType(opt.id)
                  setConfirmSameCustomer(false)
                  setFieldErrors({})
                  setSubmitError('')
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {amendmentMode === 'transfer-order' && isDineIn && (
        <div className="orders-form__field">
          <span id={`${formId}-dinein-target-svc`} className="orders-form__label">
            Target Service for This Order <span className="orders-form__required">*</span>
          </span>
          <div
            className="orders-pill-row"
            role="radiogroup"
            aria-labelledby={`${formId}-dinein-target-svc`}
          >
            {[
              { id: SERVICE_TYPES.DINE_IN, label: 'Another Table (Dine-In)' },
              { id: SERVICE_TYPES.TAKEAWAY, label: 'Standalone Takeaway' },
              { id: SERVICE_TYPES.ROOM_SERVICE, label: 'Room Service' },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={targetServiceType === opt.id}
                disabled={disabled}
                className={`orders-filter-pill${
                  targetServiceType === opt.id ? ' orders-filter-pill--active' : ''
                }`}
                onClick={() => {
                  setTargetServiceType(opt.id)
                  setConfirmSameCustomer(false)
                  setFieldErrors({})
                  setSubmitError('')
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {amendmentMode === 'table-linked-takeaway' && (
        <div className="orders-form__row orders-form__row--2col">
          <div className="orders-form__field">
            <span id={`${formId}-pack-pref`} className="orders-form__label">
              Packaging Timing
            </span>
            <div className="orders-pill-row" role="radiogroup" aria-labelledby={`${formId}-pack-pref`}>
              <button
                type="button"
                role="radio"
                aria-checked={pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.ASAP}
                disabled={disabled}
                className={`orders-filter-pill${
                  pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.ASAP
                    ? ' orders-filter-pill--active'
                    : ''
                }`}
                onClick={() => setPickupPreference(TAKEAWAY_PICKUP_PREFERENCES.ASAP)}
              >
                ASAP
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED}
                disabled={disabled}
                className={`orders-filter-pill${
                  pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED
                    ? ' orders-filter-pill--active'
                    : ''
                }`}
                onClick={() => setPickupPreference(TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED)}
              >
                Scheduled
              </button>
            </div>
          </div>

          {pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED && (
            <div className="orders-form__row orders-form__row--2col orders-form__field--full">
              <div className="orders-form__field">
                <label htmlFor={`${formId}-pack-date`} className="orders-form__label">
                  Pickup Date <span className="orders-form__required">*</span>
                </label>
                <input
                  id={`${formId}-pack-date`}
                  type="date"
                  min={formatLocalDateInputValue()}
                  className={`orders-form__input${
                    fieldErrors.scheduledDate ? ' orders-form__input--error' : ''
                  }`}
                  value={scheduledDate}
                  disabled={disabled}
                  onChange={(e) => setScheduledDate(e.target.value)}
                />
                {fieldErrors.scheduledDate && (
                  <span className="orders-form__error">{fieldErrors.scheduledDate}</span>
                )}
              </div>

              <div className="orders-form__field">
                <label htmlFor={`${formId}-pack-time`} className="orders-form__label">
                  Future Pickup Time <span className="orders-form__required">*</span>
                </label>
                <input
                  id={`${formId}-pack-time`}
                  type="time"
                  className={`orders-form__input${
                    fieldErrors.scheduledTime ? ' orders-form__input--error' : ''
                  }`}
                  value={scheduledTime}
                  disabled={disabled}
                  onChange={(e) => setScheduledTime(e.target.value)}
                />
                {fieldErrors.scheduledTime && (
                  <span className="orders-form__error">{fieldErrors.scheduledTime}</span>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {(amendmentMode === 'whole-session-table-move' ||
        (amendmentMode === 'transfer-order' && targetServiceType === SERVICE_TYPES.DINE_IN)) && (
        <div className="orders-form__row orders-form__row--2col">
          <div className="orders-form__field">
            <label htmlFor={`${formId}-table`} className="orders-form__label">
              Target Table <span className="orders-form__required">*</span>
            </label>
            <select
              id={`${formId}-table`}
              className={`orders-form__input${
                fieldErrors.tableId ? ' orders-form__input--error' : ''
              }`}
              value={tableId}
              disabled={disabled}
              onChange={(e) => {
                setTableId(e.target.value)
                setConfirmSameCustomer(false)
                setFieldErrors({})
                setSubmitError('')
              }}
            >
              <option value="">Select a table</option>
              {tables.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.code}{t.seatCapacity ? ` (${t.seatCapacity} seats)` : ''}
                </option>
              ))}
            </select>
            {fieldErrors.tableId && (
              <span className="orders-form__error">{fieldErrors.tableId}</span>
            )}
          </div>

          <div className="orders-form__field">
            <label htmlFor={`${formId}-guests`} className="orders-form__label">
              Guest Count <span className="orders-form__required">*</span>
            </label>
            <input
              id={`${formId}-guests`}
              type="text"
              inputMode="numeric"
              className={`orders-form__input${
                fieldErrors.guestCount ? ' orders-form__input--error' : ''
              }`}
              value={guestCount}
              disabled={disabled}
              onChange={(e) => setGuestCount(e.target.value)}
            />
            {fieldErrors.guestCount && (
              <span className="orders-form__error">{fieldErrors.guestCount}</span>
            )}
          </div>

          <div className="orders-form__field">
            <label htmlFor={`${formId}-guest-name`} className="orders-form__label">
              Guest / Party Name
            </label>
            <input
              id={`${formId}-guest-name`}
              type="text"
              className="orders-form__input"
              value={guestName}
              disabled={disabled}
              placeholder="Optional guest name"
              onChange={(e) => setGuestName(e.target.value)}
            />
          </div>
        </div>
      )}

      {amendmentMode === 'transfer-order' && targetServiceType === SERVICE_TYPES.ROOM_SERVICE && (
        <div className="orders-form__row orders-form__row--2col">
          <div className="orders-form__field">
            <label htmlFor={`${formId}-room`} className="orders-form__label">
              Target Room <span className="orders-form__required">*</span>
            </label>
            <select
              id={`${formId}-room`}
              className={`orders-form__input${
                fieldErrors.roomId ? ' orders-form__input--error' : ''
              }`}
              value={roomId}
              disabled={disabled}
              onChange={(e) => handleRoomChange(e.target.value)}
            >
              <option value="">Select a room</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {formatRoomOption(r)}
                </option>
              ))}
            </select>
            {fieldErrors.roomId && (
              <span className="orders-form__error">{fieldErrors.roomId}</span>
            )}
          </div>

          <div className="orders-form__field">
            <label htmlFor={`${formId}-stay`} className="orders-form__label">
              Stay / Booking Ref
            </label>
            <input
              id={`${formId}-stay`}
              type="text"
              className={`orders-form__input${
                fieldErrors.stayRef ? ' orders-form__input--error' : ''
              }`}
              value={visibleStayRef}
              placeholder={stayRef && !visibleStayRef ? 'Current booking' : 'Booking reference'}
              disabled={disabled}
              onChange={(e) => {
                setStayRef(e.target.value)
                setConfirmSameCustomer(false)
              }}
            />
            {fieldErrors.stayRef && (
              <span className="orders-form__error">{fieldErrors.stayRef}</span>
            )}
          </div>

          <div className="orders-form__field">
            <label htmlFor={`${formId}-room-guest`} className="orders-form__label">
              Guest Name (Optional)
            </label>
            <input
              id={`${formId}-room-guest`}
              type="text"
              className={`orders-form__input${
                fieldErrors.guestName ? ' orders-form__input--error' : ''
              }`}
              value={guestName}
              disabled={disabled}
              onChange={(e) => setGuestName(e.target.value)}
            />
            {fieldErrors.guestName && (
              <span className="orders-form__error">{fieldErrors.guestName}</span>
            )}
          </div>
        </div>
      )}

      {amendmentMode === 'transfer-order' && targetServiceType === SERVICE_TYPES.TAKEAWAY && (
        <div className="orders-form__row orders-form__row--2col">
          <div className="orders-form__field">
            <label htmlFor={`${formId}-pickup-name`} className="orders-form__label">
              Pickup Name (Optional)
            </label>
            <input
              id={`${formId}-pickup-name`}
              type="text"
              className="orders-form__input"
              value={customerName}
              disabled={disabled}
              onChange={(e) => setCustomerName(e.target.value)}
            />
          </div>

          <div className="orders-form__field">
            <label htmlFor={`${formId}-pickup-phone`} className="orders-form__label">
              Phone (Optional)
            </label>
            <input
              id={`${formId}-pickup-phone`}
              type="tel"
              className={`orders-form__input${
                fieldErrors.phone ? ' orders-form__input--error' : ''
              }`}
              value={phone}
              disabled={disabled}
              onChange={(e) => setPhone(e.target.value)}
            />
            {fieldErrors.phone && (
              <span className="orders-form__error">{fieldErrors.phone}</span>
            )}
          </div>

          <div className="orders-form__field">
            <span id={`${formId}-ta-pref`} className="orders-form__label">
              Pickup Timing
            </span>
            <div className="orders-pill-row" role="radiogroup" aria-labelledby={`${formId}-ta-pref`}>
              <button
                type="button"
                role="radio"
                aria-checked={pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.ASAP}
                disabled={disabled}
                className={`orders-filter-pill${
                  pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.ASAP
                    ? ' orders-filter-pill--active'
                    : ''
                }`}
                onClick={() => setPickupPreference(TAKEAWAY_PICKUP_PREFERENCES.ASAP)}
              >
                ASAP
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED}
                disabled={disabled}
                className={`orders-filter-pill${
                  pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED
                    ? ' orders-filter-pill--active'
                    : ''
                }`}
                onClick={() => setPickupPreference(TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED)}
              >
                Scheduled
              </button>
            </div>
          </div>

          {pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED && (
            <div className="orders-form__row orders-form__row--2col orders-form__field--full">
              <div className="orders-form__field">
                <label htmlFor={`${formId}-ta-date`} className="orders-form__label">
                  Pickup Date <span className="orders-form__required">*</span>
                </label>
                <input
                  id={`${formId}-ta-date`}
                  type="date"
                  min={formatLocalDateInputValue()}
                  className={`orders-form__input${
                    fieldErrors.scheduledDate ? ' orders-form__input--error' : ''
                  }`}
                  value={scheduledDate}
                  disabled={disabled}
                  onChange={(e) => setScheduledDate(e.target.value)}
                />
                {fieldErrors.scheduledDate && (
                  <span className="orders-form__error">{fieldErrors.scheduledDate}</span>
                )}
              </div>

              <div className="orders-form__field">
                <label htmlFor={`${formId}-ta-time`} className="orders-form__label">
                  Future Pickup Time <span className="orders-form__required">*</span>
                </label>
                <input
                  id={`${formId}-ta-time`}
                  type="time"
                  className={`orders-form__input${
                    fieldErrors.scheduledTime ? ' orders-form__input--error' : ''
                  }`}
                  value={scheduledTime}
                  disabled={disabled}
                  onChange={(e) => setScheduledTime(e.target.value)}
                />
                {fieldErrors.scheduledTime && (
                  <span className="orders-form__error">{fieldErrors.scheduledTime}</span>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {amendmentMode === 'whole-session-table-move' && (
        <div className="orders-inline-amend-confirm-box">
          {!wholeSessionCheck.eligible ? (
            <p className="orders-form__error" role="alert">
              Whole-session transfer blocked: {wholeSessionCheck.blockers.join(' ')}
            </p>
          ) : (
            <label className="orders-checkbox-row">
              <input
                type="checkbox"
                checked={confirmWholeSessionTransfer}
                disabled={disabled}
                onChange={(e) => setConfirmWholeSessionTransfer(e.target.checked)}
              />
              <span>
                Confirm moving all {currentSession?.orderIds?.length || 1} order(s) in this Dine-In
                session together to the selected unoccupied table.
              </span>
            </label>
          )}
          {activeTargetDineInSession && (
            <p className="orders-form__error" role="alert">
              Selected table is already occupied by an active session. Choose an unoccupied table.
            </p>
          )}
        </div>
      )}

      {amendmentMode === 'transfer-order' &&
        (activeTargetDineInSession || activeTargetRoomSession) && (
          <div className="orders-inline-amend-confirm-box">
            <p className="orders-draft-list__meta">
              Active target session found:{' '}
              <strong>
                {activeTargetDineInSession
                  ? `${activeTargetDineInSession.session.destination?.tableCode} (${activeTargetDineInSession.session.destination?.guestName || 'No guest name'})`
                  : staffServiceSummary(activeTargetRoomSession.session)}
              </strong>
            </p>
            <label className="orders-checkbox-row">
              <input
                type="checkbox"
                checked={confirmSameCustomer}
                disabled={disabled}
                onChange={(e) => setConfirmSameCustomer(e.target.checked)}
              />
              <span>
                Confirm same customer / stay identity before associating {formatStaffOrderNumber(order?.orderNumber)} with
                this active session.
              </span>
            </label>
            {fieldErrors.confirmSameCustomer && (
              <span className="orders-form__error">{fieldErrors.confirmSameCustomer}</span>
            )}
          </div>
        )}

      {targetDraftConflict && (
        <p className="orders-form__error" role="alert">
          An unsubmitted order ({formatStaffOrderNumber(targetDraftConflict.orderNumber)}) is already open at this destination.
        </p>
      )}

      <div className="orders-form__field">
        <label htmlFor={`${formId}-reason`} className="orders-form__label">
          Reason for change <span className="orders-form__required">*</span>
        </label>
        <input
          id={`${formId}-reason`}
          type="text"
          className={`orders-form__input${
            fieldErrors.reason ? ' orders-form__input--error' : ''
          }`}
          value={reason}
          disabled={disabled}
          placeholder="e.g. Guest asked to pack remaining food for takeaway at table"
          aria-invalid={Boolean(fieldErrors.reason)}
          onChange={(e) => {
            setReason(e.target.value)
            if (fieldErrors.reason) {
              setFieldErrors((prev) => ({ ...prev, reason: '' }))
            }
          }}
        />
        {fieldErrors.reason && (
          <span className="orders-form__error">{fieldErrors.reason}</span>
        )}
      </div>

      <div className="orders-inline-amend-summary" role="status">
        <div>
          <strong>Current:</strong> {currentSummary}
        </div>
        <div>
          <strong>After Save:</strong> {preview.nextRouting}
        </div>
        <div>
          <strong>Billing:</strong> {preview.billingRelation}
        </div>
      </div>

      <div className="orders-inline-amend-form__actions">
        <button
          type="submit"
          className="orders-btn orders-btn--primary orders-btn--sm"
          disabled={disabled}
        >
          Save changes
        </button>
        <button
          type="button"
          className="orders-btn orders-btn--ghost orders-btn--sm"
          disabled={disabled}
          onClick={() => onCancel?.()}
        >
          Cancel
        </button>
      </div>
    </form>
  )
}

export default InlineServiceAmendmentEditor
