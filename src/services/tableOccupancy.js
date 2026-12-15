import { hasOrderPermission, ORDERS_PERMISSIONS as P } from './ordersPermissionAdapter.js'

export const TABLE_STATUS = Object.freeze({
  AVAILABLE: 'Available',
  OCCUPIED: 'Occupied',
  CLEANING: 'Cleaning',
})

export const availableTable = Object.freeze({ status: TABLE_STATUS.AVAILABLE })

export function canManagePreviewOccupancy(adapter) {
  return adapter?.mode === 'preview' && hasOrderPermission(adapter, P.MANAGE_OCCUPANCY)
}

export function getTableOccupancy(store, tableId) {
  const records = store?.tableOccupancyById ?? {}
  return Object.hasOwn(records, tableId) ? records[tableId] : null
}

export function copyTableOccupancy(records) {
  return Object.fromEntries(Object.entries(records ?? {})
    .filter(([, entry]) => Object.values(TABLE_STATUS).includes(entry?.status))
    .map(([id, entry]) => [id, entry.status === TABLE_STATUS.OCCUPIED ? {
      status: entry.status,
      guestCount: Number.isInteger(entry.guestCount) && entry.guestCount > 0 ? entry.guestCount : null,
      serverName: typeof entry.serverName === 'string' ? entry.serverName : '',
      sessionId: typeof entry.sessionId === 'string' ? entry.sessionId : '',
    } : { status: entry.status }]))
}

export function isCurrentTableParty(store, session) {
  const occupancy = getTableOccupancy(store, session?.destination?.tableId)
  // Earlier preview sessions have no occupancy record. Require explicit session selection.
  return !occupancy || occupancy.sessionId === session.sessionId
}

export function associateTableParty(store, sessionId, details, adapter) {
  if (!canManagePreviewOccupancy(adapter) || !details.tableId) return
  const previous = getTableOccupancy(store, details.tableId)
  store.tableOccupancyById[details.tableId] = {
    status: TABLE_STATUS.OCCUPIED,
    guestCount: previous?.guestCount ?? details.guestCount,
    serverName: previous?.serverName || adapter.actorLabel || '',
    sessionId,
  }
}
