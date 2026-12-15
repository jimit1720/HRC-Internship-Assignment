import { ORDER_STATUSES, SESSION_STATUSES } from '../../services/orderSessionService.js'
import { SERVICE_TYPES } from '../../services/serviceSelectionService.js'
import { availableTable, getTableOccupancy, isCurrentTableParty, TABLE_STATUS } from '../../services/tableOccupancy.js'

export function selectWorkspaceTables(catalog, store, { showSessions, previewOccupancy }) {
  const sessions = Object.values(showSessions ? store?.sessionsById ?? {} : {})
  const activeByTable = new Map()
  for (const session of sessions) {
    if (session.status === SESSION_STATUSES.ACTIVE && session.serviceType === SERVICE_TYPES.DINE_IN) {
      const id = session.destination?.tableId
      if (!activeByTable.has(id)) activeByTable.set(id, [])
      activeByTable.get(id).push(session)
    }
  }
  return catalog.items.map((table) => {
    const openSessions = activeByTable.get(table.id) ?? []
    const session = openSessions[0]
    const occupancy = previewOccupancy ? getTableOccupancy(store, table.id) : null
    const status = occupancy?.status ?? (previewOccupancy && !session ? availableTable.status : '')
    const orders = (session?.orderIds ?? []).map((id) => store?.ordersById?.[id]).filter(Boolean)
    return {
      ...table, status, occupancy, session, orders, openSessions,
      draft: orders.find(({ status }) => status === ORDER_STATUSES.DRAFT),
      earlierParty: Boolean(session && previewOccupancy && !isCurrentTableParty(store, session)),
    }
  })
}

export function summarizeWorkspaceTables(tables) {
  const counts = Object.fromEntries(Object.values(TABLE_STATUS).map((status) => [status, 0]))
  for (const { status } of tables) {
    if (Object.hasOwn(counts, status)) counts[status] += 1
  }
  return counts
}
