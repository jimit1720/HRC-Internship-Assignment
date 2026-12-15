import { executeBillingIntent, executeSettlementIntent } from '../../services/orderBillingContract.js'
import { hasOrderPermission, ORDERS_PERMISSIONS as P } from '../../services/ordersPermissionAdapter.js'
import { SERVICE_TYPES } from '../../services/serviceSelectionService.js'

export function canPayForTakeawayAtPlacement(store, order, billingAdapter, permissions) {
  return Boolean(order?.serviceType === SERVICE_TYPES.TAKEAWAY &&
    store.sessionsById?.[order.sessionId]?.serviceType === SERVICE_TYPES.TAKEAWAY &&
    billingAdapter?.isConnected && billingAdapter.supportsSettlement &&
    hasOrderPermission(permissions, P.REQUEST_BILLING) &&
    hasOrderPermission(permissions, P.SETTLE_BILLING))
}

export function payForPlacedTakeaway(store, order, billingAdapter, permissionAdapter) {
  if (!canPayForTakeawayAtPlacement(store, order, billingAdapter, permissionAdapter)) {
    return { ok: false, store }
  }

  const billed = executeBillingIntent(store, {
    orderIds: [order.orderId],
    sessionId: order.sessionId,
    billingAdapter,
    permissionAdapter,
  })
  if (!billed.ok) return { ok: false, store }

  const settled = executeSettlementIntent(billed.store, {
    billId: billed.bill.billId,
    billingAdapter,
    permissionAdapter,
  })
  return { ok: settled.ok, store: settled.ok ? settled.store : billed.store }
}
