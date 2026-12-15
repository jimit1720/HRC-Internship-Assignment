import { formatStaffOrderNumber } from '../../../services/orderSessionService.js'
import { useId, useMemo, useRef, useState } from 'react'
import {
  findActiveSessionByDestination,
  formatLocalDateInputValue,
  getSessionSummary,
  splitScheduledDateTime,
} from '../../../services/orderSessionService'
import { isCurrentTableParty } from '../../../services/tableOccupancy'
import { formatINR } from '../../../services/ordersService'
import {
  getServiceTypeDefinitions,
  SERVICE_TYPES,
  TAKEAWAY_PICKUP_PREFERENCES,
} from '../../../services/serviceSelectionService'
import { formatRoomOption } from '../compactOrders.js'
import { moveFocusByArrowKey } from './filterControls'
import { ServiceTypeIcon } from './MenuIcons'

function buildInitialSections(initialDetails, initialServiceType) {
  const dineInDefaults = {
    tableId: '',
    guestCount: '',
    guestName: '',
    instructions: '',
  }
  const takeawayDefaults = {
    customerName: '',
    phone: '',
    pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.ASAP,
    scheduledDate: formatLocalDateInputValue(),
    scheduledTime: '',
    instructions: '',
  }
  const roomServiceDefaults = {
    roomId: '',
    stayRef: '',
    guestName: '',
    instructions: '',
  }

  if (!initialDetails) {
    return {
      [SERVICE_TYPES.DINE_IN]: dineInDefaults,
      [SERVICE_TYPES.TAKEAWAY]: takeawayDefaults,
      [SERVICE_TYPES.ROOM_SERVICE]: roomServiceDefaults,
    }
  }

  if (initialServiceType === SERVICE_TYPES.DINE_IN) {
    dineInDefaults.tableId = initialDetails.tableId || dineInDefaults.tableId
    dineInDefaults.guestCount =
      initialDetails.guestCount !== undefined && initialDetails.guestCount !== null
        ? String(initialDetails.guestCount)
        : '2'
    dineInDefaults.guestName = initialDetails.guestName || ''
    dineInDefaults.instructions = initialDetails.instructions || ''
  } else if (initialServiceType === SERVICE_TYPES.TAKEAWAY) {
    const splitSchedule = splitScheduledDateTime(initialDetails.scheduledTime || '')
    takeawayDefaults.customerName = initialDetails.customerName || ''
    takeawayDefaults.phone = initialDetails.phone || ''
    takeawayDefaults.pickupPreference =
      initialDetails.pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED
        ? TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED
        : TAKEAWAY_PICKUP_PREFERENCES.ASAP
    takeawayDefaults.scheduledDate = splitSchedule.scheduledDate
    takeawayDefaults.scheduledTime = splitSchedule.scheduledTime
    takeawayDefaults.instructions = initialDetails.instructions || ''
  } else if (initialServiceType === SERVICE_TYPES.ROOM_SERVICE) {
    roomServiceDefaults.roomId = initialDetails.roomId || roomServiceDefaults.roomId
    roomServiceDefaults.stayRef = initialDetails.stayRef || ''
    roomServiceDefaults.guestName = initialDetails.guestName || ''
    roomServiceDefaults.instructions = initialDetails.instructions || ''
  }

  return {
    [SERVICE_TYPES.DINE_IN]: dineInDefaults,
    [SERVICE_TYPES.TAKEAWAY]: takeawayDefaults,
    [SERVICE_TYPES.ROOM_SERVICE]: roomServiceDefaults,
  }
}

/**
 * Shared validated Service Details form used for BOTH initial Service-First Order Entry
 * and active draft Service Amendments.
 */
function ServiceDetailsForm({
  mode = 'create',
  orderStore = null,
  initialServiceType = SERVICE_TYPES.DINE_IN,
  initialDetails = null,
  currentOrderId = null,
  workspaceMode = false,
  previewOccupancy = false,
  tableCatalog,
  roomCatalog,
  activeDrafts = [],
  fieldErrors = {},
  submitError = '',
  conflictOrder = null,
  disabled = false,
  submitLabel,
  onSubmit,
  onCancel,
  onContinueExistingDraft,
  onClearExternalErrors,
}) {
  const formId = useId()
  const [serviceType, setServiceType] = useState(initialServiceType || SERVICE_TYPES.DINE_IN)
  const [sections, setSections] = useState(() =>
    buildInitialSections(initialDetails, initialServiceType),
  )
  const [clearedFieldKeys, setClearedFieldKeys] = useState({})
  const serviceRadioRefs = useRef([])
  const submitting = useRef(false)
  const serviceDefinitions = useMemo(() => getServiceTypeDefinitions(), [])

  const tables = useMemo(
    () => (Array.isArray(tableCatalog?.items) ? tableCatalog.items : []),
    [tableCatalog],
  )
  const rooms = useMemo(
    () => (Array.isArray(roomCatalog?.items) ? roomCatalog.items : []),
    [roomCatalog],
  )

  const mergedFieldErrors = useMemo(() => {
    const next = {}
    for (const [k, v] of Object.entries(fieldErrors || {})) {
      if (v && !clearedFieldKeys[k]) {
        next[k] = v
      }
    }
    return next
  }, [fieldErrors, clearedFieldKeys])

  // Map occupied tables/rooms by OTHER active drafts so staff see immediate conflict cues
  const activeDraftByTableId = useMemo(() => {
    const map = new Map()
    for (const draft of activeDrafts) {
      if (
        draft &&
        draft.orderId !== currentOrderId &&
        draft.serviceType === SERVICE_TYPES.DINE_IN &&
        draft.serviceDetails?.tableId
      ) {
        map.set(draft.serviceDetails.tableId, draft)
      }
    }
    return map
  }, [activeDrafts, currentOrderId])

  const activeDraftByRoomId = useMemo(() => {
    const map = new Map()
    for (const draft of activeDrafts) {
      if (
        draft &&
        draft.orderId !== currentOrderId &&
        draft.serviceType === SERVICE_TYPES.ROOM_SERVICE &&
        draft.serviceDetails?.roomId
      ) {
        map.set(draft.serviceDetails.roomId, draft)
      }
    }
    return map
  }, [activeDrafts, currentOrderId])

  const dineInSection = sections[SERVICE_TYPES.DINE_IN]
  const takeawaySection = sections[SERVICE_TYPES.TAKEAWAY]
  const roomServiceSection = sections[SERVICE_TYPES.ROOM_SERVICE]
  const automaticStayRef = rooms.find(({ id }) => id === roomServiceSection.roomId)?.mockStayRef

  const matchedActiveDineInSession = useMemo(() => {
    if (mode !== 'create' || !orderStore || !dineInSection.tableId) {
      return null
    }
    const found = findActiveSessionByDestination(orderStore, {
      serviceType: SERVICE_TYPES.DINE_IN,
      tableId: dineInSection.tableId,
    })
    return found ? getSessionSummary(orderStore, found.sessionId) : null
  }, [mode, orderStore, dineInSection.tableId])

  const earlierParty = workspaceMode && serviceType === SERVICE_TYPES.DINE_IN &&
    matchedActiveDineInSession && previewOccupancy &&
    !isCurrentTableParty(orderStore, matchedActiveDineInSession.session)
  const matchedActiveRoomSession = useMemo(() => {
    if (mode !== 'create' || !orderStore || !roomServiceSection.roomId) {
      return null
    }
    const found = findActiveSessionByDestination(orderStore, {
      serviceType: SERVICE_TYPES.ROOM_SERVICE,
      roomId: roomServiceSection.roomId,
      stayRef: roomServiceSection.stayRef,
    })
    return found ? getSessionSummary(orderStore, found.sessionId) : null
  }, [mode, orderStore, roomServiceSection.roomId, roomServiceSection.stayRef])

  const activeMatchedSession =
    serviceType === SERVICE_TYPES.DINE_IN
      ? matchedActiveDineInSession
      : serviceType === SERVICE_TYPES.ROOM_SERVICE
        ? matchedActiveRoomSession
        : null

  const selectedTableConflict =
    serviceType === SERVICE_TYPES.DINE_IN
      ? activeDraftByTableId.get(dineInSection.tableId) || null
      : null
  const selectedRoomConflict =
    serviceType === SERVICE_TYPES.ROOM_SERVICE
      ? activeDraftByRoomId.get(roomServiceSection.roomId) || null
      : null
  const inlineDestinationConflict = earlierParty ? null : (
    conflictOrder ||
    selectedTableConflict ||
    selectedRoomConflict ||
    activeMatchedSession?.draftOrder ||
    null)

  const activeTokenInEdit =
    mode === 'edit' && initialServiceType === SERVICE_TYPES.TAKEAWAY
      ? initialDetails?.takeawayToken || ''
      : ''

  function updateSectionField(targetType, field, value) {
    setClearedFieldKeys((prev) => (prev[field] ? prev : { ...prev, [field]: true }))
    onClearExternalErrors?.()
    setSections((prev) => ({
      ...prev,
      [targetType]: {
        ...prev[targetType],
        [field]: value,
      },
    }))
  }

  function handleRoomChange(nextRoomId) {
    const matchedRoom = rooms.find((r) => r.id === nextRoomId) || null
    const prevRoom = rooms.find((r) => r.id === roomServiceSection.roomId) || null
    const prevAutoStay = prevRoom?.mockStayRef || ''
    const currentStay = roomServiceSection.stayRef
    const shouldAutoFillStay = !currentStay || currentStay === prevAutoStay

    setClearedFieldKeys((prev) => (prev.roomId ? prev : { ...prev, roomId: true }))
    onClearExternalErrors?.()
    setSections((prev) => ({
      ...prev,
      [SERVICE_TYPES.ROOM_SERVICE]: {
        ...prev[SERVICE_TYPES.ROOM_SERVICE],
        roomId: nextRoomId,
        stayRef: shouldAutoFillStay
          ? matchedRoom?.mockStayRef || ''
          : prev[SERVICE_TYPES.ROOM_SERVICE].stayRef,
      },
    }))
  }

  function handleSelectServiceType(nextType) {
    setServiceType(nextType)
    setClearedFieldKeys({})
    onClearExternalErrors?.()
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (disabled || earlierParty || submitting.current) {
      return
    }
    setClearedFieldKeys({})
    let detailsInput = sections[serviceType]
    if (mode === 'create' && serviceType === SERVICE_TYPES.DINE_IN && matchedActiveDineInSession) {
      const dest = matchedActiveDineInSession.session.destination || {}
      detailsInput = {
        ...detailsInput,
        guestCount: dest.guestCount,
        guestName: dest.guestName || '',
      }
    } else if (
      mode === 'create' &&
      serviceType === SERVICE_TYPES.ROOM_SERVICE &&
      matchedActiveRoomSession
    ) {
      const dest = matchedActiveRoomSession.session.destination || {}
      detailsInput = {
        ...detailsInput,
        stayRef: detailsInput.stayRef || dest.stayRef || '',
        guestName: dest.guestName || '',
      }
    }
    const tableSessionId = workspaceMode && serviceType === SERVICE_TYPES.DINE_IN
      ? matchedActiveDineInSession?.session.sessionId
      : undefined
    submitting.current = true
    try {
      await onSubmit?.({ serviceType, detailsInput, ...(tableSessionId && { tableSessionId }) })
    } finally {
      submitting.current = false
    }
  }

  const errorMessages = Object.values(mergedFieldErrors).filter(Boolean)
  const alertMessage =
    submitError ||
    (errorMessages.length === 1
      ? errorMessages[0]
      : errorMessages.length > 1
        ? `Please fix the ${errorMessages.length} highlighted fields below.`
        : '')

  return (
    <form className="orders-service-form" onSubmit={handleSubmit} noValidate>
      <div className="orders-service-form__mode-block">
        <span id={`${formId}-mode-label`} className="orders-form__label">
          Service Type <span className="orders-form__required">*</span>
        </span>
        <div
          className="orders-service-mode-tabs"
          role="radiogroup"
          aria-labelledby={`${formId}-mode-label`}
        >
          {serviceDefinitions.map((def, index) => {
            const isSelected = serviceType === def.id
            return (
              <button
                key={def.id}
                ref={(node) => {
                  serviceRadioRefs.current[index] = node
                }}
                type="button"
                role="radio"
                aria-checked={isSelected}
                data-service-type={def.id}
                disabled={disabled}
                className={`orders-service-mode-tab${
                  isSelected ? ' orders-service-mode-tab--active' : ''
                }`}
                onClick={() => handleSelectServiceType(def.id)}
                onKeyDown={(event) =>
                  moveFocusByArrowKey(
                    event,
                    index,
                    serviceRadioRefs,
                    serviceDefinitions.length,
                  )
                }
              >
                <ServiceTypeIcon serviceType={def.id} size={16} />
                <span>{def.label}</span>
              </button>
            )
          })}
        </div>
      </div>

      {alertMessage && (
        <div className="orders-form__alert" role="alert">
          <p>{alertMessage}</p>
          {inlineDestinationConflict &&
            typeof onContinueExistingDraft === 'function' &&
            mode === 'create' && (
              <button
                type="button"
                className="orders-btn orders-btn--secondary orders-btn--sm"
                onClick={() => onContinueExistingDraft(inlineDestinationConflict.orderId)}
              >
                Continue {formatStaffOrderNumber(inlineDestinationConflict.orderNumber)}
              </button>
            )}
        </div>
      )}

      {!alertMessage && inlineDestinationConflict && mode === 'create' && (
        <div className="orders-cart-alert orders-cart-alert--warning" role="status">
          <p>
            An order is already open for this destination.
          </p>
          {typeof onContinueExistingDraft === 'function' && (
            <button
              type="button"
              className="orders-btn orders-btn--secondary orders-btn--sm"
              onClick={() => onContinueExistingDraft(inlineDestinationConflict.orderId)}
            >
              Resume {formatStaffOrderNumber(inlineDestinationConflict.orderNumber)}
            </button>
          )}
        </div>
      )}

      {serviceType === SERVICE_TYPES.DINE_IN && (
        <div className="orders-service-form__fields">
          <div
            className={`orders-form__row ${
              mode === 'create' && matchedActiveDineInSession ? '' : 'orders-form__row--2col'
            }`}
          >
            <div className="orders-form__field">
              <label htmlFor={`${formId}-table`} className="orders-form__label">
                Table <span className="orders-form__required">*</span>
              </label>
              <select
                id={`${formId}-table`}
                className={`orders-form__input${
                  mergedFieldErrors.tableId ? ' orders-form__input--error' : ''
                }`}
                value={dineInSection.tableId}
                disabled={disabled || tables.length === 0}
                aria-invalid={Boolean(mergedFieldErrors.tableId)}
                aria-describedby={
                  mergedFieldErrors.tableId ? `${formId}-table-error` : undefined
                }
                onChange={(event) =>
                  updateSectionField(SERVICE_TYPES.DINE_IN, 'tableId', event.target.value)
                }
              >
                {tables.length === 0 ? (
                  <option value="">No tables available</option>
                ) : (
                  <>
                    <option value="">Select a table</option>
                    {Object.entries(Object.groupBy(tables, (table) => table.zone || 'Tables')).map(([zone, group]) => (
                      <optgroup key={zone} label={zone}>
                        {group.map((table) => {
                          const location = (table.label || '').split(/\s+(?:\u00b7|[-\u2013\u2014])\s+/)
                            .filter((part) => part !== table.code && part !== zone && !/^(?:Café )?Table\s+\d+$/i.test(part)).join(', ')
                          const capacity = table.seatCapacity && `${table.seatCapacity} seats`
                          return (
                            <option key={table.id} value={table.id}>
                              {table.code + ([capacity, location].some(Boolean) ? ' (' + [capacity, location].filter(Boolean).join(', ') + ')' : '')}
                            </option>
                          )
                        })}
                      </optgroup>
                    ))}
                  </>
                )}
              </select>
              {mergedFieldErrors.tableId && (
                <span id={`${formId}-table-error`} className="orders-form__error">
                  {mergedFieldErrors.tableId}
                </span>
              )}
            </div>

            {!(mode === 'create' && matchedActiveDineInSession) && (
              <div className="orders-form__field">
                <label htmlFor={`${formId}-guests`} className="orders-form__label">
                  Guest Count <span className="orders-form__required">*</span>
                </label>
                <input
                  id={`${formId}-guests`}
                  type="text"
                  inputMode="numeric"
                  className={`orders-form__input${
                    mergedFieldErrors.guestCount ? ' orders-form__input--error' : ''
                  }`}
                  value={dineInSection.guestCount}
                  disabled={disabled}
                  placeholder="e.g. 2"
                  aria-invalid={Boolean(mergedFieldErrors.guestCount)}
                  aria-describedby={
                    mergedFieldErrors.guestCount ? `${formId}-guests-error` : undefined
                  }
                  onChange={(event) =>
                    updateSectionField(SERVICE_TYPES.DINE_IN, 'guestCount', event.target.value)
                  }
                />
                {mergedFieldErrors.guestCount && (
                  <span id={`${formId}-guests-error`} className="orders-form__error">
                    {mergedFieldErrors.guestCount}
                  </span>
                )}
              </div>
            )}
          </div>

          {earlierParty && (
            <p className="orders-form__alert" role="status">
              Resolve the previous party’s session in Tables before starting a new order.
            </p>
          )}
          {workspaceMode && matchedActiveDineInSession && !earlierParty && (
            <p className="orders-session-found" role="status">
              {matchedActiveDineInSession.session.destination.guestCount}{' '}
              {matchedActiveDineInSession.session.destination.guestCount === 1 ? 'guest' : 'guests'} in the current party
            </p>
          )}
          {!workspaceMode && mode === 'create' && matchedActiveDineInSession && (
            <div className="orders-session-found" role="status">
              <div className="orders-session-found__header">
                <strong>Active Dining Session Found</strong>
                <span className="orders-session-found__meta">
                  {matchedActiveDineInSession.session.destination?.tableCode ||
                    matchedActiveDineInSession.session.destination?.tableId}{' '}
                 , {matchedActiveDineInSession.session.destination?.guestCount}{' '}
                  {matchedActiveDineInSession.session.destination?.guestCount === 1
                    ? 'guest'
                    : 'guests'}
                  {matchedActiveDineInSession.session.destination?.guestName
                    ? `, ${matchedActiveDineInSession.session.destination.guestName}`
                    : ''}
                </span>
              </div>
              {matchedActiveDineInSession.orders.length > 0 && (
                <ul className="orders-session-found__orders">
                  {matchedActiveDineInSession.orders.map((ord) => (
                    <li key={ord.orderId}>
                      <span>
                        <strong>{formatStaffOrderNumber(ord.orderNumber)}</strong>, {ord.status.toUpperCase()}
                        {ord.billId ? `, Bill ${ord.billId}` : ''}
                      </span>
                      <span>
                        {ord.submittedSnapshot
                          ? formatINR(ord.submittedSnapshot.subtotalINR)
                          : `${ord.cart?.items?.length || 0} items`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {matchedActiveDineInSession.draftOrder ? (
                <p className="orders-session-found__hint">
                  An unsubmitted order ({formatStaffOrderNumber(matchedActiveDineInSession.draftOrder.orderNumber)}) is
                  open for this table. Resume it below.
                </p>
              ) : (
                <p className="orders-session-found__hint">
                  Party details are carried from the active session. Submit below to start a new
                  independent order under this session.
                </p>
              )}
            </div>
          )}

          {!(mode === 'create' && matchedActiveDineInSession) && (
            <div className="orders-form__field">
              <label htmlFor={`${formId}-dinein-name`} className="orders-form__label">
                Guest Name (Optional)
              </label>
              <input
                id={`${formId}-dinein-name`}
                type="text"
                className={`orders-form__input${
                  mergedFieldErrors.guestName ? ' orders-form__input--error' : ''
                }`}
                value={dineInSection.guestName}
                disabled={disabled}
                placeholder="Optional guest or party name"
                aria-invalid={Boolean(mergedFieldErrors.guestName)}
                aria-describedby={
                  mergedFieldErrors.guestName ? `${formId}-dinein-name-error` : undefined
                }
                onChange={(event) =>
                  updateSectionField(SERVICE_TYPES.DINE_IN, 'guestName', event.target.value)
                }
              />
              {mergedFieldErrors.guestName && (
                <span id={`${formId}-dinein-name-error`} className="orders-form__error">
                  {mergedFieldErrors.guestName}
                </span>
              )}
            </div>
          )}

          {!(mode === 'create' && matchedActiveDineInSession?.draftOrder) && (
            <div className="orders-form__field">
              <label htmlFor={`${formId}-dinein-notes`} className="orders-form__label">
                Dine-In Instructions (Optional)
              </label>
              <textarea
                id={`${formId}-dinein-notes`}
                rows={2}
                className={`orders-form__input orders-form__textarea${
                  mergedFieldErrors.instructions ? ' orders-form__input--error' : ''
                }`}
                value={dineInSection.instructions}
                disabled={disabled}
                placeholder="Seating preference, serving sequence, or service notes"
                aria-invalid={Boolean(mergedFieldErrors.instructions)}
                aria-describedby={
                  mergedFieldErrors.instructions ? `${formId}-dinein-notes-error` : undefined
                }
                onChange={(event) =>
                  updateSectionField(SERVICE_TYPES.DINE_IN, 'instructions', event.target.value)
                }
              />
              {mergedFieldErrors.instructions && (
                <span id={`${formId}-dinein-notes-error`} className="orders-form__error">
                  {mergedFieldErrors.instructions}
                </span>
              )}
            </div>
          )}

        </div>
      )}

      {serviceType === SERVICE_TYPES.TAKEAWAY && (
        <div className="orders-service-form__fields">

          <div className="orders-form__row orders-form__row--2col">
            <div className="orders-form__field">
              <label htmlFor={`${formId}-takeaway-name`} className="orders-form__label">
                Pickup Name (Optional)
              </label>
              <input
                id={`${formId}-takeaway-name`}
                type="text"
                className={`orders-form__input${
                  mergedFieldErrors.customerName ? ' orders-form__input--error' : ''
                }`}
                value={takeawaySection.customerName}
                disabled={disabled}
                placeholder="Guest or pickup contact name"
                aria-invalid={Boolean(mergedFieldErrors.customerName)}
                aria-describedby={
                  mergedFieldErrors.customerName ? `${formId}-takeaway-name-error` : undefined
                }
                onChange={(event) =>
                  updateSectionField(SERVICE_TYPES.TAKEAWAY, 'customerName', event.target.value)
                }
              />
              {mergedFieldErrors.customerName && (
                <span id={`${formId}-takeaway-name-error`} className="orders-form__error">
                  {mergedFieldErrors.customerName}
                </span>
              )}
            </div>

            <div className="orders-form__field">
              <label htmlFor={`${formId}-takeaway-phone`} className="orders-form__label">
                Phone Number (Optional)
              </label>
              <input
                id={`${formId}-takeaway-phone`}
                type="tel"
                className={`orders-form__input${
                  mergedFieldErrors.phone ? ' orders-form__input--error' : ''
                }`}
                value={takeawaySection.phone}
                disabled={disabled}
                placeholder="Optional 7–15 digit phone"
                aria-invalid={Boolean(mergedFieldErrors.phone)}
                aria-describedby={
                  mergedFieldErrors.phone ? `${formId}-takeaway-phone-error` : undefined
                }
                onChange={(event) =>
                  updateSectionField(SERVICE_TYPES.TAKEAWAY, 'phone', event.target.value)
                }
              />
              {mergedFieldErrors.phone && (
                <span id={`${formId}-takeaway-phone-error`} className="orders-form__error">
                  {mergedFieldErrors.phone}
                </span>
              )}
            </div>
          </div>

          <div className="orders-form__field">
            <span id={`${formId}-pickup-pref-label`} className="orders-form__label">
              Pickup Timing <span className="orders-form__required">*</span>
            </span>
            <div
              className="orders-pill-row"
              role="radiogroup"
              aria-labelledby={`${formId}-pickup-pref-label`}
            >
              <button
                type="button"
                role="radio"
                aria-checked={
                  takeawaySection.pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.ASAP
                }
                disabled={disabled}
                className={`orders-filter-pill${
                  takeawaySection.pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.ASAP
                    ? ' orders-filter-pill--active'
                    : ''
                }`}
                onClick={() =>
                  updateSectionField(
                    SERVICE_TYPES.TAKEAWAY,
                    'pickupPreference',
                    TAKEAWAY_PICKUP_PREFERENCES.ASAP,
                  )
                }
              >
                ASAP
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={
                  takeawaySection.pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED
                }
                disabled={disabled}
                className={`orders-filter-pill${
                  takeawaySection.pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED
                    ? ' orders-filter-pill--active'
                    : ''
                }`}
                onClick={() =>
                  updateSectionField(
                    SERVICE_TYPES.TAKEAWAY,
                    'pickupPreference',
                    TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED,
                  )
                }
              >
                Scheduled
              </button>
            </div>
          </div>

          {takeawaySection.pickupPreference === TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED && (
            <div className="orders-form__row orders-form__row--2col">
              <div className="orders-form__field">
                <label htmlFor={`${formId}-scheduled-date`} className="orders-form__label">
                  Pickup Date <span className="orders-form__required">*</span>
                </label>
                <input
                  id={`${formId}-scheduled-date`}
                  type="date"
                  min={formatLocalDateInputValue()}
                  className={`orders-form__input${
                    mergedFieldErrors.scheduledDate ? ' orders-form__input--error' : ''
                  }`}
                  value={takeawaySection.scheduledDate}
                  disabled={disabled}
                  aria-invalid={Boolean(mergedFieldErrors.scheduledDate)}
                  aria-describedby={
                    mergedFieldErrors.scheduledDate
                      ? `${formId}-scheduled-date-error`
                      : undefined
                  }
                  onChange={(event) =>
                    updateSectionField(
                      SERVICE_TYPES.TAKEAWAY,
                      'scheduledDate',
                      event.target.value,
                    )
                  }
                />
                {mergedFieldErrors.scheduledDate && (
                  <span id={`${formId}-scheduled-date-error`} className="orders-form__error">
                    {mergedFieldErrors.scheduledDate}
                  </span>
                )}
              </div>

              <div className="orders-form__field">
                <label htmlFor={`${formId}-scheduled-time`} className="orders-form__label">
                  Future Pickup Time <span className="orders-form__required">*</span>
                </label>
                <input
                  id={`${formId}-scheduled-time`}
                  type="time"
                  className={`orders-form__input${
                    mergedFieldErrors.scheduledTime ? ' orders-form__input--error' : ''
                  }`}
                  value={takeawaySection.scheduledTime}
                  disabled={disabled}
                  aria-invalid={Boolean(mergedFieldErrors.scheduledTime)}
                  aria-describedby={
                    mergedFieldErrors.scheduledTime
                      ? `${formId}-scheduled-time-error`
                      : undefined
                  }
                  onChange={(event) =>
                    updateSectionField(
                      SERVICE_TYPES.TAKEAWAY,
                      'scheduledTime',
                      event.target.value,
                    )
                  }
                />
                {mergedFieldErrors.scheduledTime && (
                  <span id={`${formId}-scheduled-time-error`} className="orders-form__error">
                    {mergedFieldErrors.scheduledTime}
                  </span>
                )}
              </div>

            </div>
          )}

          <div className="orders-form__field">
            <label htmlFor={`${formId}-takeaway-notes`} className="orders-form__label">
              Takeaway Instructions (Optional)
            </label>
            <textarea
              id={`${formId}-takeaway-notes`}
              rows={2}
              className={`orders-form__input orders-form__textarea${
                mergedFieldErrors.instructions ? ' orders-form__input--error' : ''
              }`}
              value={takeawaySection.instructions}
              disabled={disabled}
              placeholder="Packaging, cutlery, or counter handoff notes"
              aria-invalid={Boolean(mergedFieldErrors.instructions)}
              aria-describedby={
                mergedFieldErrors.instructions ? `${formId}-takeaway-notes-error` : undefined
              }
              onChange={(event) =>
                updateSectionField(SERVICE_TYPES.TAKEAWAY, 'instructions', event.target.value)
              }
            />
            {mergedFieldErrors.instructions && (
              <span id={`${formId}-takeaway-notes-error`} className="orders-form__error">
                {mergedFieldErrors.instructions}
              </span>
            )}
          </div>
        </div>
      )}

      {serviceType === SERVICE_TYPES.ROOM_SERVICE && (
        <div className="orders-service-form__fields">
          {activeTokenInEdit && (
            <div className="orders-service-token-banner orders-service-token-banner--warn" role="note">
              Switching from Takeaway will permanently retire pickup token{' '}
              <strong>{activeTokenInEdit}</strong>.
            </div>
          )}

          <div className="orders-form__row orders-form__row--2col">
            <div className="orders-form__field">
              <label htmlFor={`${formId}-room`} className="orders-form__label">
                Guest Room <span className="orders-form__required">*</span>
              </label>
              <select
                id={`${formId}-room`}
                className={`orders-form__input${
                  mergedFieldErrors.roomId ? ' orders-form__input--error' : ''
                }`}
                value={roomServiceSection.roomId}
                disabled={disabled || rooms.length === 0}
                aria-invalid={Boolean(mergedFieldErrors.roomId)}
                aria-describedby={mergedFieldErrors.roomId ? `${formId}-room-error` : undefined}
                onChange={(event) => handleRoomChange(event.target.value)}
              >
                {rooms.length === 0 ? (
                  <option value="">No rooms available</option>
                ) : (
                  <>
                    <option value="">Select a room</option>
                    {rooms.map((room) => {
                      const existing = activeDraftByRoomId.get(room.id)
                      const draftTag = existing && !workspaceMode ? ` (Order ${formatStaffOrderNumber(existing.orderNumber)})` : ''
                      return (
                        <option key={room.id} value={room.id}>
                          {formatRoomOption(room)}
                          {draftTag}
                        </option>
                      )
                    })}
                  </>
                )}
              </select>
              {mergedFieldErrors.roomId && (
                <span id={`${formId}-room-error`} className="orders-form__error">
                  {mergedFieldErrors.roomId}
                </span>
              )}
            </div>

            <div className="orders-form__field">
              <label htmlFor={`${formId}-stay-ref`} className="orders-form__label">
                Stay / Booking Reference
              </label>
              <input
                id={`${formId}-stay-ref`}
                type="text"
                className={`orders-form__input${
                  mergedFieldErrors.stayRef ? ' orders-form__input--error' : ''
                }`}
                  value={roomServiceSection.stayRef === automaticStayRef ? '' : roomServiceSection.stayRef}
                disabled={disabled}
                placeholder="Booking reference"
                aria-invalid={Boolean(mergedFieldErrors.stayRef)}
                aria-describedby={
                  mergedFieldErrors.stayRef ? `${formId}-stay-ref-error` : undefined
                }
                onChange={(event) =>
                  updateSectionField(SERVICE_TYPES.ROOM_SERVICE, 'stayRef', event.target.value)
                }
              />
              {mergedFieldErrors.stayRef && (
                <span id={`${formId}-stay-ref-error`} className="orders-form__error">
                  {mergedFieldErrors.stayRef}
                </span>
              )}
            </div>
          </div>

          {workspaceMode && matchedActiveRoomSession && (
            <p className="orders-session-found" role="status">Current room service session</p>
          )}
          {!workspaceMode && mode === 'create' && matchedActiveRoomSession && (
            <div className="orders-session-found" role="status">
              <div className="orders-session-found__header">
                <strong>Active Room Service Session Found</strong>
                <span className="orders-session-found__meta">
                  Room {matchedActiveRoomSession.session.destination?.roomNumber || matchedActiveRoomSession.session.destination?.roomId}
                  {matchedActiveRoomSession.session.destination?.stayRef && !matchedActiveRoomSession.session.destination.isMockStayRef
                    ? `, ${matchedActiveRoomSession.session.destination.stayRef}`
                    : ''}
                  {matchedActiveRoomSession.session.destination?.guestName
                    ? `, ${matchedActiveRoomSession.session.destination.guestName}`
                    : ''}
                </span>
              </div>
              {matchedActiveRoomSession.orders.length > 0 && (
                <ul className="orders-session-found__orders">
                  {matchedActiveRoomSession.orders.map((ord) => (
                    <li key={ord.orderId}>
                      <span>
                        <strong>{formatStaffOrderNumber(ord.orderNumber)}</strong>, {ord.status.toUpperCase()}
                        {ord.billId ? `, Bill ${ord.billId}` : ''}
                      </span>
                      <span>
                        {ord.submittedSnapshot
                          ? formatINR(ord.submittedSnapshot.subtotalINR)
                          : `${ord.cart?.items?.length || 0} items`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {matchedActiveRoomSession.draftOrder ? (
                <p className="orders-session-found__hint">
                  An unsubmitted order ({formatStaffOrderNumber(matchedActiveRoomSession.draftOrder.orderNumber)}) is open
                  for this room/stay. Resume it below.
                </p>
              ) : (
                <p className="orders-session-found__hint">
                  Stay details are carried from the active room session. Submit below to start a
                  new independent order under this room/stay.
                </p>
              )}
            </div>
          )}

          {!(mode === 'create' && matchedActiveRoomSession) && (
            <div className="orders-form__field">
              <label htmlFor={`${formId}-room-name`} className="orders-form__label">
                Guest Name (Optional)
              </label>
              <input
                id={`${formId}-room-name`}
                type="text"
                className={`orders-form__input${
                  mergedFieldErrors.guestName ? ' orders-form__input--error' : ''
                }`}
                value={roomServiceSection.guestName}
                disabled={disabled}
                placeholder="Optional guest name"
                aria-invalid={Boolean(mergedFieldErrors.guestName)}
                aria-describedby={
                  mergedFieldErrors.guestName ? `${formId}-room-name-error` : undefined
                }
                onChange={(event) =>
                  updateSectionField(SERVICE_TYPES.ROOM_SERVICE, 'guestName', event.target.value)
                }
              />
              {mergedFieldErrors.guestName && (
                <span id={`${formId}-room-name-error`} className="orders-form__error">
                  {mergedFieldErrors.guestName}
                </span>
              )}
            </div>
          )}

          {!(mode === 'create' && matchedActiveRoomSession?.draftOrder) && (
            <div className="orders-form__field">
              <label htmlFor={`${formId}-room-notes`} className="orders-form__label">
                Room Service Instructions (Optional)
              </label>
              <textarea
                id={`${formId}-room-notes`}
                rows={2}
                className={`orders-form__input orders-form__textarea${
                  mergedFieldErrors.instructions ? ' orders-form__input--error' : ''
                }`}
                value={roomServiceSection.instructions}
                disabled={disabled}
                placeholder="Delivery timing or tray setup notes"
                aria-invalid={Boolean(mergedFieldErrors.instructions)}
                aria-describedby={
                  mergedFieldErrors.instructions ? `${formId}-room-notes-error` : undefined
                }
                onChange={(event) =>
                  updateSectionField(
                    SERVICE_TYPES.ROOM_SERVICE,
                    'instructions',
                    event.target.value,
                  )
                }
              />
              {mergedFieldErrors.instructions && (
                <span id={`${formId}-room-notes-error`} className="orders-form__error">
                  {mergedFieldErrors.instructions}
                </span>
              )}
            </div>
          )}

        </div>
      )}

      {activeTokenInEdit && serviceType === SERVICE_TYPES.DINE_IN && (
        <div className="orders-service-token-banner orders-service-token-banner--warn" role="note">
          Switching from Takeaway will permanently retire pickup token{' '}
          <strong>{activeTokenInEdit}</strong>.
        </div>
      )}

      <div className="orders-service-form__actions">
        {typeof onCancel === 'function' && (
          <button
            type="button"
            className="orders-btn orders-btn--ghost"
            onClick={onCancel}
          >
            Cancel
          </button>
        )}
        {mode === 'create' && !earlierParty && activeMatchedSession?.draftOrder && onContinueExistingDraft ? (
          <button
            type="button"
            className="orders-btn orders-btn--primary"
            disabled={disabled}
            onClick={() => onContinueExistingDraft?.(activeMatchedSession.draftOrder.orderId)}
          >
            Resume Order
          </button>
        ) : (
          <button
            type="submit"
            className="orders-btn orders-btn--primary"
            disabled={disabled || Boolean(earlierParty)}
            aria-disabled={disabled || Boolean(earlierParty)}
          >
            {workspaceMode && serviceType === SERVICE_TYPES.DINE_IN && matchedActiveDineInSession
              ? 'Add Round'
              : mode === 'create' && activeMatchedSession && !workspaceMode
                ? 'Start New Order on Session & Open Menu'
                : submitLabel || (mode === 'edit' ? 'Save Service Changes' : 'Start Order & Open Menu')}
          </button>
        )}
      </div>
    </form>
  )
}

export default ServiceDetailsForm
