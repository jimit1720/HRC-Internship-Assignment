import { formatStaffOrderNumber, FULFILLMENT_METHODS, getOrderIndependentStatuses, KOT_STATUSES, ORDER_STATUSES } from '../../services/orderSessionService.js'
import { SERVICE_TYPES } from '../../services/serviceSelectionService.js'

export function orderProgressLabel(order, kot) {
  switch (kot?.status) {
    case KOT_STATUSES.PENDING: return 'Pending Confirmation'
    case KOT_STATUSES.PREPARING: return 'Cooking'
    case KOT_STATUSES.READY: return 'Ready'
    case KOT_STATUSES.DECLINED: return 'Declined'
    case KOT_STATUSES.CANCELLED: return 'Cancelled'
    case KOT_STATUSES.FULFILLED:
      if (order.fulfillment?.routing === 'takeaway' || order.serviceType === SERVICE_TYPES.TAKEAWAY) return 'Collected'
      return order.serviceType === SERVICE_TYPES.ROOM_SERVICE ? 'Delivered' : 'Served'
    default: return order.status === ORDER_STATUSES.CANCELLED ? 'Cancelled' : 'Pending Confirmation'
  }
}

export function orderPaymentLabel(bill, order) {
  if (bill?.status !== 'settled' && order?.settlementStatus !== 'settled') return 'Unpaid'
  return bill?.settlementMethod === 'room-charge' ? 'Charged to Room' : 'Paid'
}

export function orderServiceFields(order) {
  const details = order.serviceDetails ?? order.destination ?? {}
  const { tableCode, tableLabel, tableNumber, roomNumber, roomId, takeawayToken, guestCount } = details
  const table = tableCode || tableNumber || tableLabel?.split(' · ')[0] || 'Table'
  const fulfillment = order.fulfillment
  if (fulfillment?.method === FULFILLMENT_METHODS.TABLE_LINKED_TAKEAWAY) {
    return { service: 'Takeaway', destination: `${fulfillment.linkedTakeawayToken} to ${fulfillment.deliveryTableCode || table}` }
  }
  if (order.serviceType === SERVICE_TYPES.DINE_IN) return { service: 'Dine-In', destination: table, guestCount }
  if (order.serviceType === SERVICE_TYPES.ROOM_SERVICE) {
    return { service: 'Room Service', destination: roomNumber ? `Room ${roomNumber}` : roomId || 'Room' }
  }
  return { service: 'Takeaway', destination: takeawayToken || '' }
}

export function compactOrderDestination(order) {
  const { service, destination } = orderServiceFields(order)
  return destination ? `${service} (${destination})` : service
}

export function staffServiceSummary(order) {
  const { service, destination, guestCount } = orderServiceFields(order)
  const details = order.serviceDetails ?? order.destination ?? {}
  if (service === 'Dine-In' && guestCount) return `Dine-In at ${destination} (${guestCount} ${guestCount === 1 ? 'guest' : 'guests'})`
  if (service === 'Room Service' && details.stayRef && !details.isMockStayRef) return `Room Service at ${destination} (${details.stayRef})`
  if (service === 'Takeaway' && details.scheduledTime) {
    const scheduled = new Date(details.scheduledTime)
    if (Number.isFinite(scheduled.getTime())) {
      return `${compactOrderDestination(order)} for pickup ${scheduled.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`
    }
  }
  return compactOrderDestination(order)
}


export function belongsToBusinessDay(timestamp, now, cutoffMinutes = 0) {
  const cutoff = Number.isInteger(cutoffMinutes) && cutoffMinutes >= 0 && cutoffMinutes < 1440 ? cutoffMinutes : 0
  const dayKey = (value) => {
    const date = new Date(value)
    date.setMinutes(date.getMinutes() - cutoff)
    return date.toDateString()
  }
  return Boolean(timestamp) && dayKey(timestamp) === dayKey(now)
}

export function orderBelongsToStaff(order, actorId) {
  return Boolean(actorId && order.serverId === actorId)
}

export function selectCompactActiveOrders(orderStore, filters, actorId) {
  return Object.values(orderStore.ordersById).flatMap((order) => {
    if (order.status === ORDER_STATUSES.DRAFT) return []
    const kot = orderStore.kotsById[order.kotId]
    const bill = orderStore.billsById[order.billId]
    if (!getOrderIndependentStatuses(order, kot, bill).isActiveRecord) return []
    if (filters.scope === 'mine' && !orderBelongsToStaff(order, actorId)) return []
    if (filters.service !== 'all' && order.serviceType !== filters.service) return []
    const destination = compactOrderDestination(order)
    const progress = orderProgressLabel(order, kot)
    if (filters.search && ![order.orderNumber, formatStaffOrderNumber(order.orderNumber), order.serverName, destination, progress, order.serviceDetails?.tableLabel]
      .join(' ').toLowerCase().includes(filters.search.trim().toLowerCase())) return []
    return [{ order, kot, bill, destination, progress }]
  }).sort((a, b) => String(b.order.confirmedAt).localeCompare(String(a.order.confirmedAt)))
}

export function historyOrderTimestamp(order, kot) {
  if (kot?.status === KOT_STATUSES.DECLINED) return kot.updatedAt
  return order.cancelledAt || [order.settledAt, kot?.fulfilledAt, order.updatedAt].filter(Boolean).sort().at(-1)
}
export function formatRoomOption({ number, label }) {
  const room = `Room ${number}`
  const parts = (label || '').split(/\s+(?:·|[-–—])\s+/)
  const description = parts.filter((part) => part !== room && part !== String(number)).join(', ')
  return description ? `${room} (${description})` : room
}

export function displayDestinationSummary(summary) {
  return typeof summary === 'string' ? summary.replaceAll(' · ', ', ') : ''
}
