import serviceDestinationsMock from '../data/serviceDestinations.mock.json' with { type: 'json' }

/**
 * Stable service type identifiers for the Orders Module service-selection flow.
 */
export const SERVICE_TYPES = Object.freeze({
  DINE_IN: 'dine-in',
  TAKEAWAY: 'takeaway',
  ROOM_SERVICE: 'room-service',
})

export const SERVICE_TYPE_IDS = Object.freeze([
  SERVICE_TYPES.DINE_IN,
  SERVICE_TYPES.TAKEAWAY,
  SERVICE_TYPES.ROOM_SERVICE,
])

export const TAKEAWAY_PICKUP_PREFERENCES = Object.freeze({
  ASAP: 'asap',
  SCHEDULED: 'scheduled',
})

const VALID_PICKUP_PREFERENCE_SET = new Set([
  TAKEAWAY_PICKUP_PREFERENCES.ASAP,
  TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED,
])

/**
 * Separate LocalStorage key for the Orders Module service selection draft.
 * Deliberately decoupled from `hrc_menu_items`, `hrc_menu_catalog_meta`, and `hrc_orders_cart`.
 */
export const SERVICE_DRAFT_STORAGE_KEYS = Object.freeze({
  DRAFT: 'hrc_orders_service_draft',
})

export const SERVICE_DRAFT_SCHEMA_VERSION = 1
export const MAX_DINE_IN_GUEST_COUNT = 99

export const ORDERS_WORKSPACE_VIEWS = Object.freeze({
  BROWSE: 'browse',
  MANAGE: 'manage',
  SERVICE_SELECTION: 'service-selection',
  REVIEW: 'review',
  ACTIVE_ORDERS: 'active-orders',
  KITCHEN: 'kitchen',
  HISTORY: 'history',
})

export const SERVICE_TYPE_DEFINITIONS = Object.freeze([
  Object.freeze({
    id: SERVICE_TYPES.DINE_IN,
    label: 'Dine-In',
    shortLabel: 'Dine-In',
    summary: 'Seated table service across Restaurant & Café.',
    draftPreviewFields: Object.freeze([
      'Table selection (mock reference)',
      'Guest count',
      'Optional guest name',
      'Optional dine-in instructions',
    ]),
    placeholderNote: 'Select table, guest count, and optional guest details.',
    usesDestinationAdapter: 'tables',
  }),
  Object.freeze({
    id: SERVICE_TYPES.TAKEAWAY,
    label: 'Takeaway',
    shortLabel: 'Takeaway',
    summary: 'Packed for counter pickup with unique pickup token.',
    draftPreviewFields: Object.freeze([
      'Guest or pickup name (optional)',
      'Phone number (optional)',
      'Pickup preference (ASAP / Scheduled) & time',
      'Optional takeaway instructions',
    ]),
    placeholderNote: 'Capture optional pickup contact and ASAP or scheduled time.',
    usesDestinationAdapter: null,
  }),
  Object.freeze({
    id: SERVICE_TYPES.ROOM_SERVICE,
    label: 'Room Service',
    shortLabel: 'Room Service',
    summary: 'In-room dining delivered to a guest room.',
    draftPreviewFields: Object.freeze([
      'Guest room selection (mock reference)',
      'Mock stay / booking reference',
      'Optional guest name',
      'Optional room-service instructions',
    ]),
    placeholderNote: 'Select room, stay reference, and optional delivery notes.',
    usesDestinationAdapter: 'rooms',
  }),
])

const SERVICE_DEFINITION_MAP = new Map(
  SERVICE_TYPE_DEFINITIONS.map((def) => [def.id, def]),
)

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function getSafeLocalStorage() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null
    }
    return window.localStorage
  } catch {
    return null
  }
}

/**
 * Checks whether a value is one of the stable service type identifiers.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidServiceType(value) {
  return typeof value === 'string' && SERVICE_DEFINITION_MAP.has(value)
}

/**
 * Returns the ordered metadata definitions for all supported service types.
 *
 * @returns {ReadonlyArray<Object>}
 */
export function getServiceTypeDefinitions() {
  return SERVICE_TYPE_DEFINITIONS
}

/**
 * Looks up metadata for a single service type identifier.
 *
 * @param {string | null | undefined} serviceType
 * @returns {Object | null}
 */
export function getServiceTypeDefinition(serviceType) {
  if (typeof serviceType !== 'string') {
    return null
  }
  return SERVICE_DEFINITION_MAP.get(serviceType) || null
}

function normalizeTableDestination(raw, sourceId, defaultIsMock = true) {
  if (!isPlainObject(raw)) {
    return null
  }
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const code = typeof raw.code === 'string' ? raw.code.trim() : ''
  const label = typeof raw.label === 'string' ? raw.label.trim() : ''
  if (!id || (!code && !label)) {
    return null
  }
  const seatCapacity =
    typeof raw.seatCapacity === 'number' &&
    Number.isInteger(raw.seatCapacity) &&
    raw.seatCapacity >= 1
      ? raw.seatCapacity
      : null

  return {
    id,
    code: code || label,
    label: label || code,
    zone: typeof raw.zone === 'string' ? raw.zone.trim() : '',
    seatCapacity,
    isMock: Boolean(raw.isMock ?? defaultIsMock),
    source: sourceId,
  }
}

function normalizeRoomDestination(raw, sourceId, defaultIsMock = true) {
  if (!isPlainObject(raw)) {
    return null
  }
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const number = typeof raw.number === 'string' ? raw.number.trim() : ''
  const label = typeof raw.label === 'string' ? raw.label.trim() : ''
  if (!id || (!number && !label)) {
    return null
  }

  return {
    id,
    number: number || label,
    label: label || `Room ${number}`,
    floor: typeof raw.floor === 'string' ? raw.floor.trim() : '',
    wing: typeof raw.wing === 'string' ? raw.wing.trim() : '',
    mockStayRef: typeof raw.mockStayRef === 'string' ? raw.mockStayRef.trim() : '',
    isMock: Boolean(raw.isMock ?? defaultIsMock),
    source: sourceId,
  }
}

function createDestinationAdapter({
  customSource,
  defaultItems,
  defaultSourceId,
  defaultIsMock,
  defaultNotice,
  failClosedNotice,
  normalizeRecord,
  kindLabel,
}) {
  const sourceConfig = isPlainObject(customSource) ? customSource : {}
  const mode =
    sourceConfig.mode === 'integrated' ? 'integrated' : 'preview'
  const listFn =
    typeof customSource === 'function'
      ? customSource
      : typeof sourceConfig.list === 'function'
        ? sourceConfig.list
        : null
  const isIntegratedUnconnected = mode === 'integrated' && !listFn

  const sourceId =
    typeof sourceConfig.sourceId === 'string' && sourceConfig.sourceId.trim()
      ? sourceConfig.sourceId.trim()
      : isIntegratedUnconnected
        ? `integrated-disconnected-${kindLabel}`
        : defaultSourceId
  const isMock =
    typeof sourceConfig.isMock === 'boolean'
      ? sourceConfig.isMock
      : mode === 'integrated'
        ? false
        : defaultIsMock
  const isConnected = !isIntegratedUnconnected
  const notice =
    typeof sourceConfig.notice === 'string' && sourceConfig.notice.trim()
      ? sourceConfig.notice.trim()
      : isIntegratedUnconnected
        ? failClosedNotice
        : defaultNotice

  const effectiveListFn = listFn || (isIntegratedUnconnected ? null : () => defaultItems)

  function list() {
    if (isIntegratedUnconnected || !effectiveListFn) {
      return {
        ok: false,
        items: [],
        isMock: false,
        isConnected: false,
        source: sourceId,
        notice,
        error: failClosedNotice,
      }
    }
    try {
      const raw = effectiveListFn()
      const rawArray = Array.isArray(raw)
        ? raw
        : isPlainObject(raw) && Array.isArray(raw.items)
          ? raw.items
          : null

      if (!rawArray) {
        return {
          ok: false,
          items: [],
          isMock,
          isConnected,
          source: sourceId,
          notice,
          error: `Adapter returned invalid ${kindLabel} list.`,
        }
      }

      const items = []
      const seenIds = new Set()
      for (const entry of rawArray) {
        const normalized = normalizeRecord(entry, sourceId, isMock)
        if (!normalized || seenIds.has(normalized.id)) {
          continue
        }
        seenIds.add(normalized.id)
        items.push(normalized)
      }

      return {
        ok: true,
        items,
        isMock,
        isConnected,
        source: sourceId,
        notice,
        error: '',
      }
    } catch (error) {
      return {
        ok: false,
        items: [],
        isMock,
        isConnected,
        source: sourceId,
        notice,
        error:
          error instanceof Error
            ? error.message
            : `Failed to load ${kindLabel} from adapter.`,
      }
    }
  }

  function findById(targetId) {
    const cleanId = typeof targetId === 'string' ? targetId.trim() : ''
    if (!cleanId) {
      return null
    }
    const result = list()
    if (!result.ok) {
      return null
    }
    return result.items.find((entry) => entry.id === cleanId) || null
  }

  return Object.freeze({
    mode,
    sourceId,
    isMock,
    isConnected,
    notice,
    list,
    findById,
  })
}

/**
 * Builds a replaceable table catalog adapter.
 * Integrated mode fails closed (`isConnected: false`, empty items) unless a host `list` callback is supplied.
 * Standalone preview defaults to static mock placeholder table records with no live occupancy claims.
 *
 * @param {Function | { mode?: 'integrated' | 'preview', list?: Function, sourceId?: string, isMock?: boolean, notice?: string }} [customSource]
 * @returns {{ mode: string, sourceId: string, isMock: boolean, isConnected: boolean, notice: string, list: () => Object, findById: (id: string) => Object | null }}
 */
export function createTableCatalogAdapter(customSource) {
  return createDestinationAdapter({
    customSource,
    defaultItems: Array.isArray(serviceDestinationsMock.tables)
      ? serviceDestinationsMock.tables
      : [],
    defaultSourceId: 'mock-placeholder-tables',
    defaultIsMock: Boolean(serviceDestinationsMock.isMockPlaceholder ?? true),
    defaultNotice:
      serviceDestinationsMock.placeholderNotice ||
      'Static mock table placeholder data; live occupancy is not connected.',
    failClosedNotice:
      'Integrated mode fail-closed: host Rooms/Tables table catalog adapter is not connected.',
    normalizeRecord: normalizeTableDestination,
    kindLabel: 'table',
  })
}

/**
 * Builds a replaceable guest room catalog adapter.
 * Integrated mode fails closed (`isConnected: false`, empty items) unless a host `list` callback is supplied.
 * Standalone preview defaults to static mock placeholder room records with no live occupancy claims.
 *
 * @param {Function | { mode?: 'integrated' | 'preview', list?: Function, sourceId?: string, isMock?: boolean, notice?: string }} [customSource]
 * @returns {{ mode: string, sourceId: string, isMock: boolean, isConnected: boolean, notice: string, list: () => Object, findById: (id: string) => Object | null }}
 */
export function createRoomCatalogAdapter(customSource) {
  return createDestinationAdapter({
    customSource,
    defaultItems: Array.isArray(serviceDestinationsMock.rooms)
      ? serviceDestinationsMock.rooms
      : [],
    defaultSourceId: 'mock-placeholder-rooms',
    defaultIsMock: Boolean(serviceDestinationsMock.isMockPlaceholder ?? true),
    defaultNotice:
      serviceDestinationsMock.placeholderNotice ||
      'Static mock room placeholder data; live occupancy is not connected.',
    failClosedNotice:
      'Integrated mode fail-closed: host Rooms/PMS room catalog adapter is not connected.',
    normalizeRecord: normalizeRoomDestination,
    kindLabel: 'room',
  })
}

/**
 * Explicit integrated-mode factory for host Rooms/Tables adapters (fails closed without host `list`).
 */
export function createHostTableCatalogAdapter(options = {}) {
  if (typeof options === 'function') {
    return createTableCatalogAdapter({ mode: 'integrated', list: options, isMock: false })
  }
  return createTableCatalogAdapter({
    ...(isPlainObject(options) ? options : {}),
    mode: 'integrated',
  })
}

/**
 * Explicit integrated-mode factory for host Rooms/PMS adapters (fails closed without host `list`).
 */
export function createHostRoomCatalogAdapter(options = {}) {
  if (typeof options === 'function') {
    return createRoomCatalogAdapter({ mode: 'integrated', list: options, isMock: false })
  }
  return createRoomCatalogAdapter({
    ...(isPlainObject(options) ? options : {}),
    mode: 'integrated',
  })
}

/**
 * Explicit preview-only mock table catalog factory (`isMock: true`).
 */
export function createDemoPreviewTableCatalogAdapter() {
  return createTableCatalogAdapter({ mode: 'preview', isMock: true })
}

/**
 * Explicit preview-only mock room catalog factory (`isMock: true`).
 */
export function createDemoPreviewRoomCatalogAdapter() {
  return createRoomCatalogAdapter({ mode: 'preview', isMock: true })
}

export const defaultTableCatalogAdapter = createTableCatalogAdapter()
export const defaultRoomCatalogAdapter = createRoomCatalogAdapter()

/**
 * Lists normalized table destinations via the supplied or default replaceable adapter.
 *
 * @param {ReturnType<typeof createTableCatalogAdapter>} [adapter]
 */
export function listServiceTables(adapter = defaultTableCatalogAdapter) {
  if (!adapter || typeof adapter.list !== 'function') {
    return defaultTableCatalogAdapter.list()
  }
  return adapter.list()
}

/**
 * Lists normalized room destinations via the supplied or default replaceable adapter.
 *
 * @param {ReturnType<typeof createRoomCatalogAdapter>} [adapter]
 */
export function listServiceRooms(adapter = defaultRoomCatalogAdapter) {
  if (!adapter || typeof adapter.list !== 'function') {
    return defaultRoomCatalogAdapter.list()
  }
  return adapter.list()
}

function createEmptyDineInDraft() {
  return {
    tableId: '',
    tableLabel: '',
    guestCount: null,
    guestName: '',
    instructions: '',
  }
}

function createEmptyTakeawayDraft() {
  return {
    customerName: '',
    phone: '',
    pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.ASAP,
    scheduledTime: '',
    instructions: '',
  }
}

function createEmptyRoomServiceDraft() {
  return {
    roomId: '',
    roomNumber: '',
    guestName: '',
    instructions: '',
  }
}

/**
 * Creates a fresh, empty service draft with strictly isolated per-service sections
 * and no order-creation or payment fields.
 *
 * @returns {{
 *   version: number,
 *   selectedServiceType: null | 'dine-in' | 'takeaway' | 'room-service',
 *   updatedAt: string | null,
 *   dineIn: { tableId: string, tableLabel: string, guestCount: number | null, guestName: string, instructions: string },
 *   takeaway: { customerName: string, phone: string, pickupPreference: 'asap' | 'scheduled', scheduledTime: string, instructions: string },
 *   roomService: { roomId: string, roomNumber: string, guestName: string, instructions: string },
 * }}
 */
export function createEmptyServiceDraft() {
  return {
    version: SERVICE_DRAFT_SCHEMA_VERSION,
    selectedServiceType: null,
    updatedAt: null,
    dineIn: createEmptyDineInDraft(),
    takeaway: createEmptyTakeawayDraft(),
    roomService: createEmptyRoomServiceDraft(),
  }
}

function cloneServiceDraft(draft) {
  return {
    version: draft.version,
    selectedServiceType: draft.selectedServiceType,
    updatedAt: draft.updatedAt,
    dineIn: { ...draft.dineIn },
    takeaway: { ...draft.takeaway },
    roomService: { ...draft.roomService },
  }
}

function sanitizeOptionalString(value, fallback, tracker) {
  if (value === undefined) {
    return fallback
  }
  if (typeof value !== 'string') {
    tracker.recoveredFieldsCount += 1
    return fallback
  }
  return value.trim()
}

function sanitizeDineInSection(rawSection, tracker) {
  const defaults = createEmptyDineInDraft()
  if (rawSection === undefined) {
    return defaults
  }
  if (!isPlainObject(rawSection)) {
    tracker.recoveredFieldsCount += 1
    return defaults
  }

  let guestCount = defaults.guestCount
  if (rawSection.guestCount !== undefined && rawSection.guestCount !== null) {
    if (
      typeof rawSection.guestCount === 'number' &&
      Number.isInteger(rawSection.guestCount) &&
      rawSection.guestCount >= 1 &&
      rawSection.guestCount <= MAX_DINE_IN_GUEST_COUNT
    ) {
      guestCount = rawSection.guestCount
    } else {
      tracker.recoveredFieldsCount += 1
    }
  }

  return {
    tableId: sanitizeOptionalString(rawSection.tableId, defaults.tableId, tracker),
    tableLabel: sanitizeOptionalString(rawSection.tableLabel, defaults.tableLabel, tracker),
    guestCount,
    guestName: sanitizeOptionalString(rawSection.guestName, defaults.guestName, tracker),
    instructions: sanitizeOptionalString(rawSection.instructions, defaults.instructions, tracker),
  }
}

function sanitizeTakeawaySection(rawSection, tracker) {
  const defaults = createEmptyTakeawayDraft()
  if (rawSection === undefined) {
    return defaults
  }
  if (!isPlainObject(rawSection)) {
    tracker.recoveredFieldsCount += 1
    return defaults
  }

  let pickupPreference = defaults.pickupPreference
  if (rawSection.pickupPreference !== undefined) {
    if (
      typeof rawSection.pickupPreference === 'string' &&
      VALID_PICKUP_PREFERENCE_SET.has(rawSection.pickupPreference.trim())
    ) {
      pickupPreference = rawSection.pickupPreference.trim()
    } else {
      tracker.recoveredFieldsCount += 1
    }
  }

  return {
    customerName: sanitizeOptionalString(
      rawSection.customerName,
      defaults.customerName,
      tracker,
    ),
    phone: sanitizeOptionalString(rawSection.phone, defaults.phone, tracker),
    pickupPreference,
    scheduledTime: sanitizeOptionalString(
      rawSection.scheduledTime,
      defaults.scheduledTime,
      tracker,
    ),
    instructions: sanitizeOptionalString(rawSection.instructions, defaults.instructions, tracker),
  }
}

function sanitizeRoomServiceSection(rawSection, tracker) {
  const defaults = createEmptyRoomServiceDraft()
  if (rawSection === undefined) {
    return defaults
  }
  if (!isPlainObject(rawSection)) {
    tracker.recoveredFieldsCount += 1
    return defaults
  }

  return {
    roomId: sanitizeOptionalString(rawSection.roomId, defaults.roomId, tracker),
    roomNumber: sanitizeOptionalString(rawSection.roomNumber, defaults.roomNumber, tracker),
    guestName: sanitizeOptionalString(rawSection.guestName, defaults.guestName, tracker),
    instructions: sanitizeOptionalString(rawSection.instructions, defaults.instructions, tracker),
  }
}

/**
 * Normalizes a persisted or in-memory service draft object into the canonical
 * schema, sanitizing malformed fields without leaking values across services.
 *
 * @param {unknown} raw
 * @returns {{ draft: ReturnType<typeof createEmptyServiceDraft>, recoveredFieldsCount: number, warning: string }}
 */
export function normalizeServiceDraft(raw) {
  if (!isPlainObject(raw)) {
    return {
      draft: createEmptyServiceDraft(),
      recoveredFieldsCount: 1,
      warning: 'Saved service details format was invalid and fell back to defaults.',
    }
  }

  const tracker = { recoveredFieldsCount: 0 }

  let selectedServiceType = null
  if (raw.selectedServiceType !== undefined && raw.selectedServiceType !== null) {
    if (isValidServiceType(raw.selectedServiceType)) {
      selectedServiceType = raw.selectedServiceType
    } else {
      tracker.recoveredFieldsCount += 1
    }
  }

  let updatedAt = null
  if (raw.updatedAt !== undefined && raw.updatedAt !== null) {
    if (typeof raw.updatedAt === 'string' && raw.updatedAt.trim()) {
      updatedAt = raw.updatedAt.trim()
    } else {
      tracker.recoveredFieldsCount += 1
    }
  }

  const draft = {
    version: SERVICE_DRAFT_SCHEMA_VERSION,
    selectedServiceType,
    updatedAt,
    dineIn: sanitizeDineInSection(raw.dineIn, tracker),
    takeaway: sanitizeTakeawaySection(raw.takeaway, tracker),
    roomService: sanitizeRoomServiceSection(raw.roomService, tracker),
  }

  const warning =
    tracker.recoveredFieldsCount > 0
      ? `${tracker.recoveredFieldsCount} invalid service ${
          tracker.recoveredFieldsCount === 1 ? 'field was' : 'fields were'
        } reset to safe defaults.`
      : ''

  return {
    draft,
    recoveredFieldsCount: tracker.recoveredFieldsCount,
    warning,
  }
}

/**
 * Loads the persisted service draft  (`hrc_orders_service_draft`).
 * Never throws and never overwrites corrupted storage on read.
 *
 * @returns {{
 *   ok: boolean,
 *   draft: ReturnType<typeof createEmptyServiceDraft>,
 *   error: string,
 *   warning: string,
 *   corrupted: boolean,
 *   recoveredFieldsCount: number,
 * }}
 */
export function loadServiceDraft() {
  const storage = getSafeLocalStorage()
  if (!storage) {
    return {
      ok: false,
      draft: createEmptyServiceDraft(),
      error: 'LocalStorage is unavailable in this environment.',
      warning: '',
      corrupted: false,
      recoveredFieldsCount: 0,
    }
  }

  let raw
  try {
    raw = storage.getItem(SERVICE_DRAFT_STORAGE_KEYS.DRAFT)
  } catch (error) {
    return {
      ok: false,
      draft: createEmptyServiceDraft(),
      error:
        error instanceof Error
          ? error.message
          : 'Failed to read saved service details.',
      warning: '',
      corrupted: false,
      recoveredFieldsCount: 0,
    }
  }

  if (raw === null || raw === '') {
    return {
      ok: true,
      draft: createEmptyServiceDraft(),
      error: '',
      warning: '',
      corrupted: false,
      recoveredFieldsCount: 0,
    }
  }

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {
      ok: false,
      draft: createEmptyServiceDraft(),
      error: 'Saved service details data was corrupted and could not be loaded.',
      warning: '',
      corrupted: true,
      recoveredFieldsCount: 0,
    }
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      draft: createEmptyServiceDraft(),
      error: 'Saved service details format was invalid and could not be loaded.',
      warning: '',
      corrupted: true,
      recoveredFieldsCount: 0,
    }
  }

  const { draft, recoveredFieldsCount, warning } = normalizeServiceDraft(parsed)
  return {
    ok: true,
    draft,
    error: '',
    warning,
    corrupted: false,
    recoveredFieldsCount,
  }
}

/**
 * Validates, normalizes, and persists the service draft  under
 * `hrc_orders_service_draft`.
 *
 * @param {Object} draftInput
 * @returns {{ ok: boolean, draft: ReturnType<typeof createEmptyServiceDraft>, updatedAt: string | null, error: string }}
 */
export function saveServiceDraft(draftInput) {
  if (!isPlainObject(draftInput)) {
    return {
      ok: false,
      draft: createEmptyServiceDraft(),
      updatedAt: null,
      error: 'Service details could not be saved. Review the order and try again.',
    }
  }

  const { draft } = normalizeServiceDraft(draftInput)
  const storage = getSafeLocalStorage()
  if (!storage) {
    return {
      ok: false,
      draft,
      updatedAt: null,
      error: 'LocalStorage is unavailable in this environment.',
    }
  }

  const updatedAt = new Date().toISOString()
  const payload = {
    ...cloneServiceDraft(draft),
    version: SERVICE_DRAFT_SCHEMA_VERSION,
    updatedAt,
  }

  try {
    storage.setItem(SERVICE_DRAFT_STORAGE_KEYS.DRAFT, JSON.stringify(payload))
    return {
      ok: true,
      draft: payload,
      updatedAt,
      error: '',
    }
  } catch (error) {
    return {
      ok: false,
      draft,
      updatedAt: null,
      error:
        error instanceof Error
          ? error.message
          : 'Failed to save service draft .',
    }
  }
}

/**
 * Resets the service draft to a clean empty v1 state and writes it
 * to recover cleanly from corrupted storage payloads.
 *
 * @returns {{ ok: boolean, draft: ReturnType<typeof createEmptyServiceDraft>, error: string }}
 */
export function resetServiceDraft() {
  const empty = createEmptyServiceDraft()
  const storage = getSafeLocalStorage()
  if (!storage) {
    return {
      ok: false,
      draft: empty,
      error: 'LocalStorage is unavailable in this environment.',
    }
  }

  try {
    storage.setItem(SERVICE_DRAFT_STORAGE_KEYS.DRAFT, JSON.stringify(empty))
    return {
      ok: true,
      draft: empty,
      error: '',
    }
  } catch (error) {
    return {
      ok: false,
      draft: empty,
      error:
        error instanceof Error
          ? error.message
          : 'Failed to reset saved service details.',
    }
  }
}

function resolveBaseDraft(currentDraft) {
  if (isPlainObject(currentDraft)) {
    return normalizeServiceDraft(currentDraft).draft
  }
  return loadServiceDraft().draft
}

/**
 * Sets `selectedServiceType` (`dine-in`, `takeaway`, `room-service`, or `null`)
 * while strictly isolating and preserving every service-specific sub-draft.
 *
 * @param {string | null} serviceType
 * @param {Object} [currentDraft]
 * @param {{ persist?: boolean }} [options]
 * @returns {{ ok: boolean, draft: ReturnType<typeof createEmptyServiceDraft>, error: string }}
 */
export function selectDraftServiceType(serviceType, currentDraft, options = {}) {
  const baseDraft = resolveBaseDraft(currentDraft)
  if (serviceType !== null && !isValidServiceType(serviceType)) {
    return {
      ok: false,
      draft: baseDraft,
      error: 'Unsupported service type identifier.',
    }
  }

  const nextDraft = {
    ...cloneServiceDraft(baseDraft),
    selectedServiceType: serviceType,
  }

  if (options.persist === false) {
    return {
      ok: true,
      draft: nextDraft,
      error: '',
    }
  }

  const saved = saveServiceDraft(nextDraft)
  if (!saved.ok) {
    return {
      ok: false,
      draft: baseDraft,
      error: saved.error || 'Failed to persist service selection.',
    }
  }

  return {
    ok: true,
    draft: saved.draft,
    error: '',
  }
}

const SERVICE_SECTION_KEY_MAP = Object.freeze({
  [SERVICE_TYPES.DINE_IN]: 'dineIn',
  [SERVICE_TYPES.TAKEAWAY]: 'takeaway',
  [SERVICE_TYPES.ROOM_SERVICE]: 'roomService',
})

/**
 * Updates only the targeted service section inside the draft (`dineIn`, `takeaway`,
 * or `roomService`), leaving all other service sections untouched and isolated.
 *
 * @param {'dine-in' | 'takeaway' | 'room-service'} serviceType
 * @param {Record<string, unknown>} patch
 * @param {Object} [currentDraft]
 * @param {{ persist?: boolean }} [options]
 * @returns {{ ok: boolean, draft: ReturnType<typeof createEmptyServiceDraft>, error: string }}
 */
export function updateServiceDraftSection(serviceType, patch, currentDraft, options = {}) {
  const baseDraft = resolveBaseDraft(currentDraft)
  const sectionKey = SERVICE_SECTION_KEY_MAP[serviceType]
  if (!sectionKey) {
    return {
      ok: false,
      draft: baseDraft,
      error: 'Valid service type identifier is required.',
    }
  }
  if (!isPlainObject(patch)) {
    return {
      ok: false,
      draft: baseDraft,
      error: 'Review the updated service details and try again.',
    }
  }

  const mergedSection = {
    ...baseDraft[sectionKey],
    ...patch,
  }
  const tracker = { recoveredFieldsCount: 0 }
  let sanitizedSection
  if (serviceType === SERVICE_TYPES.DINE_IN) {
    sanitizedSection = sanitizeDineInSection(mergedSection, tracker)
  } else if (serviceType === SERVICE_TYPES.TAKEAWAY) {
    sanitizedSection = sanitizeTakeawaySection(mergedSection, tracker)
  } else {
    sanitizedSection = sanitizeRoomServiceSection(mergedSection, tracker)
  }

  if (tracker.recoveredFieldsCount > 0) {
    return {
      ok: false,
      draft: baseDraft,
      error: `Invalid field value provided for ${serviceType}.`,
    }
  }

  const nextDraft = cloneServiceDraft(baseDraft)
  nextDraft[sectionKey] = sanitizedSection

  if (options.persist === false) {
    return {
      ok: true,
      draft: nextDraft,
      error: '',
    }
  }

  const saved = saveServiceDraft(nextDraft)
  if (!saved.ok) {
    return {
      ok: false,
      draft: baseDraft,
      error: saved.error || 'Failed to persist service changes.',
    }
  }

  return {
    ok: true,
    draft: saved.draft,
    error: '',
  }
}

/**
 * Returns an isolated copy of the service-specific draft section for `serviceType`.
 *
 * @param {Object | null | undefined} draft
 * @param {'dine-in' | 'takeaway' | 'room-service'} serviceType
 * @returns {Object | null}
 */
export function getServiceDraftSection(draft, serviceType) {
  const sectionKey = SERVICE_SECTION_KEY_MAP[serviceType]
  if (!sectionKey) {
    return null
  }
  const normalized = normalizeServiceDraft(draft || createEmptyServiceDraft()).draft
  return { ...normalized[sectionKey] }
}

/**
 * Gates progression from the cart into service selection (and beyond) based on
 * reconciled cart validity:
 * - rejects corrupted cart storage
 * - rejects empty carts or carts with 0 orderable items
 * - rejects unresolved unavailable or deleted items
 * - rejects pending catalog updates (`editedCount > 0`)
 *
 * @param {Object | null | undefined} reconciledCart
 * @param {{ isCorruptedCart?: boolean }} [options]
 * @returns {{
 *   canProceed: boolean,
 *   reasons: Array<string>,
 *   blockingSummary: string,
 *   details: { orderableQuantity: number, unavailableCount: number, deletedCount: number, editedCount: number },
 * }}
 */
export function evaluateCartServiceProgressionGate(reconciledCart, options = {}) {
  const isCorruptedCart = Boolean(options?.isCorruptedCart)
  const lineCount = reconciledCart?.lineCount || 0
  const orderableQuantity = reconciledCart?.orderableQuantity || 0
  const unavailableCount = reconciledCart?.unavailableCount || 0
  const deletedCount = reconciledCart?.deletedCount || 0
  const editedCount = reconciledCart?.editedCount || 0
  const hasBlockingIssues = Boolean(
    reconciledCart?.hasBlockingIssues || unavailableCount > 0 || deletedCount > 0,
  )

  const reasons = []
  if (isCorruptedCart) {
    reasons.push('corrupted-cart')
  }
  if (lineCount === 0) {
    reasons.push('empty-cart')
  } else if (orderableQuantity <= 0) {
    reasons.push('no-orderable-items')
  }
  if (hasBlockingIssues) {
    reasons.push('unresolved-unavailable-items')
  }
  if (editedCount > 0) {
    reasons.push('pending-catalog-updates')
  }

  let blockingSummary = ''
  if (isCorruptedCart) {
    blockingSummary = 'Saved cart data is corrupted. Reset the saved cart before selecting a service.'
  } else if (lineCount === 0) {
    blockingSummary = 'Add at least one available menu item to your cart before selecting a service.'
  } else if (hasBlockingIssues && editedCount > 0) {
    blockingSummary =
      'Remove unavailable or removed items and accept catalog updates in your cart before continuing.'
  } else if (hasBlockingIssues) {
    blockingSummary =
      'Remove unavailable or removed menu items from your cart before selecting a service.'
  } else if (editedCount > 0) {
    blockingSummary =
      'Accept the pending catalog price or name updates in your cart before selecting a service.'
  } else if (orderableQuantity <= 0) {
    blockingSummary = 'At least one available item is required before selecting a service.'
  }

  return {
    canProceed: reasons.length === 0,
    reasons,
    blockingSummary,
    details: {
      orderableQuantity,
      unavailableCount,
      deletedCount,
      editedCount,
    },
  }
}

/**
 * Pure workspace navigation state transition helper for cart <-> service-selection
 * <-> menu browsing without discarding cart lines or service draft state.
 *
 * @param {{ activeView: string, isCartOpen: boolean, navigationError?: string }} state
 * @param {{ type: string, reconciledCart?: Object, isCorruptedCart?: boolean }} action
 * @returns {{ activeView: string, isCartOpen: boolean, navigationError: string }}
 */
export function transitionOrdersWorkspaceState(state, action) {
  const currentView = state?.activeView || ORDERS_WORKSPACE_VIEWS.BROWSE
  const currentCartOpen = Boolean(state?.isCartOpen)
  const actionType = action?.type || ''

  switch (actionType) {
    case 'OPEN_SERVICE_SELECTION': {
      const gate = evaluateCartServiceProgressionGate(action.reconciledCart, {
        isCorruptedCart: action.isCorruptedCart,
      })
      if (!gate.canProceed) {
        return {
          activeView: currentView,
          isCartOpen: currentCartOpen,
          navigationError: gate.blockingSummary,
        }
      }
      return {
        activeView: ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION,
        isCartOpen: false,
        navigationError: '',
      }
    }
    case 'BACK_TO_CART':
      return {
        activeView: currentView,
        isCartOpen: true,
        navigationError: '',
      }
    case 'BACK_TO_MENU':
      return {
        activeView: ORDERS_WORKSPACE_VIEWS.BROWSE,
        isCartOpen: false,
        navigationError: '',
      }
    case 'OPEN_MANAGE':
      return {
        activeView: ORDERS_WORKSPACE_VIEWS.MANAGE,
        isCartOpen: false,
        navigationError: '',
      }
    default:
      return {
        activeView: currentView,
        isCartOpen: currentCartOpen,
        navigationError: '',
      }
  }
}
