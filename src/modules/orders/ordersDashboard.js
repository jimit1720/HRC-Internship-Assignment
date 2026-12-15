import { BILL_STATUSES, KOT_STATUSES, ORDER_STATUSES, SESSION_STATUSES } from '../../services/orderSessionService.js'
import { SERVICE_TYPES } from '../../services/serviceSelectionService.js'
import { belongsToBusinessDay, orderProgressLabel } from './compactOrders.js'
import { summarizeWorkspaceTables } from './tableWorkspace.js'

export function selectOrdersDashboard(store, tables, {
  now = new Date(), cutoffMinutes = 0, showKitchen = false,
} = {}) {
  const cutoff = Number.isInteger(cutoffMinutes) && cutoffMinutes >= 0 && cutoffMinutes < 1440 ? cutoffMinutes : 0
  const isToday = (timestamp) => belongsToBusinessDay(timestamp, now, cutoff)
  const orders = Object.values(store?.ordersById ?? {})
    .filter(({ confirmedAt }) => Number.isFinite(Date.parse(confirmedAt)))
    .sort((a, b) => Date.parse(b.confirmedAt) - Date.parse(a.confirmedAt))
  const today = orders.filter(({ confirmedAt }) => isToday(confirmedAt))
  const bars = Array.from({ length: 6 }, (_, index) => {
    const minute = (cutoff + index * 240) % 1440
    const time = [Math.floor(minute / 60), minute % 60].map((n) => String(n).padStart(2, '0')).join(':')
    return { time, count: 0 }
  })
  for (const { confirmedAt } of today) {
    const time = new Date(confirmedAt)
    const localMinute = time.getHours() * 60 + time.getMinutes()
    bars[Math.floor(((localMinute - cutoff + 1440) % 1440) / 240)].count += 1
  }

  const tickets = store?.kotsById ?? {}
  const kitchen = {
    'Pending confirmation': 0, Cooking: 0, 'Ready for fulfillment': 0,
  }
  const labels = {
    [KOT_STATUSES.PENDING]: 'Pending confirmation',
    [KOT_STATUSES.PREPARING]: 'Cooking',
    [KOT_STATUSES.READY]: 'Ready for fulfillment',
  }
  if (showKitchen) {
    for (const { status } of Object.values(tickets)) {
      if (Object.hasOwn(labels, status)) kitchen[labels[status]] += 1
    }
  }
  const settledToday = Object.values(store?.billsById ?? {})
    .filter((bill) => bill.status === BILL_STATUSES.SETTLED && isToday(bill.settledAt))
  const charged = settledToday.filter(({ settlementMethod }) => settlementMethod === 'room-charge').length
  return {
    submitted: today.length,
    subtotalPaise: today.reduce((sum, { submittedSnapshot }) => sum + (submittedSnapshot?.subtotalPaise ?? 0), 0),
    paid: settledToday.length - charged,
    charged,
    openDining: Object.values(store?.sessionsById ?? {}).filter(
      ({ status, serviceType }) => status === SESSION_STATUSES.ACTIVE && serviceType === SERVICE_TYPES.DINE_IN,
    ).length,
    occupancy: summarizeWorkspaceTables(tables),
    tableCount: tables.length,
    bars,
    kitchen,
    recent: orders.slice(0, 5).map((order) => {
      const kot = showKitchen ? tickets[order.kotId] : null
      const status = kot?.status === KOT_STATUSES.DECLINED ? 'Declined'
        : order.status === ORDER_STATUSES.CANCELLED ? 'Cancelled' : ''
      return { order, progress: status || (kot ? orderProgressLabel(order, kot) : '') }
    }),
  }
}
