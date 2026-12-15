/**
 * Role-Independent Capability Permission Adapter for the Staff-Only Orders & Menu POS Module.
 *
 * Security / integration contract:
 * - Role-agnostic: no hardcoded role names, staff login, or role management. The host
 *   administration system maps any host-defined roles to capability keys and supplies
 *   either `hasPermission(key)` or `grants`.
 * - In `integrated` mode (default when mounted by a host application), permissions
 *   **fail closed** unless an explicit host permission evaluator or grant map returns `true`.
 * - Granular capability keys (Tasks 011A–012B):
 *   `orders.menu.view`, `orders.menu.manage`, `orders.view`, `orders.create`, `orders.modify`,
 *   `orders.confirm`, `orders.cancel`, `orders.service.amend`, `orders.kitchen.view`,
 *   `orders.kitchen.advance`, `sessions.close`, `billing.request`, `billing.settlement`.
 *   - Explicit `false` or missing granular keys ALWAYS fail closed (`false`).
 *   - Legacy broad `orders.order.manage` compatibility: ONLY when a host passes a pure-legacy
 *     `grants` map (zero granular keys present) does `orders.order.manage: true` safely map
 *     to read-only `orders.view`, while failing closed on ALL granular mutations and kitchen/menu
 *     capabilities so legacy broad permissions never escalate privilege.
 * - In `preview` mode (`orders-preview.html` standalone demo), explicit demo permissions
 *   are granted and transparently marked `isDemo: true` with no pretend login.
 */

export const ORDERS_PERMISSIONS = Object.freeze({
  VIEW_MENU: 'orders.menu.view',
  MANAGE_MENU: 'orders.menu.manage',
  MANAGE_ORDERS: 'orders.order.manage',
  VIEW_ORDERS: 'orders.view',
  CREATE_ORDERS: 'orders.create',
  MODIFY_ORDERS: 'orders.modify',
  CONFIRM_ORDERS: 'orders.confirm',
  CANCEL_ORDERS: 'orders.cancel',
  AMEND_ORDER_SERVICE: 'orders.service.amend',
  RECOVER_STORAGE: 'orders.storage.recover',
  VIEW_KITCHEN: 'orders.kitchen.view',
  ADVANCE_KITCHEN: 'orders.kitchen.advance',
  PREPARE_KITCHEN: 'orders.kitchen.prepare',
  FULFILL_ORDERS: 'orders.fulfill',
  VIEW_DASHBOARD: 'orders.dashboard.view',
  VIEW_TABLES: 'orders.tables.view',
  MANAGE_OCCUPANCY: 'orders.tables.occupancy.manage',
  CLOSE_SESSIONS: 'sessions.close',
  REQUEST_BILLING: 'billing.request',
  SETTLE_BILLING: 'billing.settlement',
})

export const GRANULAR_ORDER_PERMISSIONS = Object.freeze([
  ORDERS_PERMISSIONS.VIEW_MENU,
  ORDERS_PERMISSIONS.VIEW_ORDERS,
  ORDERS_PERMISSIONS.CREATE_ORDERS,
  ORDERS_PERMISSIONS.MODIFY_ORDERS,
  ORDERS_PERMISSIONS.CONFIRM_ORDERS,
  ORDERS_PERMISSIONS.CANCEL_ORDERS,
  ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE,
  ORDERS_PERMISSIONS.RECOVER_STORAGE,
  ORDERS_PERMISSIONS.VIEW_KITCHEN,
  ORDERS_PERMISSIONS.ADVANCE_KITCHEN,
  ORDERS_PERMISSIONS.PREPARE_KITCHEN,
  ORDERS_PERMISSIONS.FULFILL_ORDERS,
  ORDERS_PERMISSIONS.VIEW_DASHBOARD,
  ORDERS_PERMISSIONS.VIEW_TABLES,
  ORDERS_PERMISSIONS.CLOSE_SESSIONS,
  ORDERS_PERMISSIONS.REQUEST_BILLING,
  ORDERS_PERMISSIONS.SETTLE_BILLING,
])

const GRANULAR_ORDER_PERMISSION_SET = new Set(GRANULAR_ORDER_PERMISSIONS)

export const ORDERS_RUNTIME_MODES = Object.freeze({
  INTEGRATED: 'integrated',
  PREVIEW: 'preview',
})

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Evaluates a permission check against a host-supplied or preview permission adapter.
 * Always fails closed (`false`) on missing, non-boolean, or throwing evaluators.
 *
 * @param {ReturnType<typeof createOrdersPermissionAdapter> | null | undefined} adapter
 * @param {string} permission
 * @returns {boolean}
 */
export function hasOrderPermission(adapter, permission) {
  if (!adapter || typeof adapter.hasPermission !== 'function') {
    return false
  }
  try {
    return adapter.hasPermission(permission) === true
  } catch {
    return false
  }
}

/**
 * Creates a permission adapter for the Orders POS module.
 *
 * Integrated mode fails closed by default unless `hasPermission` or explicit boolean
 * `grants` are provided by the host application.
 *
 * @param {Object} [options]
 * @param {'integrated' | 'preview'} [options.mode='integrated']
 * @param {(permission: string) => boolean} [options.hasPermission]
 * @param {Record<string, boolean>} [options.grants]
 * @param {boolean} [options.isDemo=false]
 * @param {string} [options.actorLabel]
 * @param {string} [options.actorRef]
 * @param {string} [options.notice]
 */
export function createOrdersPermissionAdapter(options = {}) {
  const mode =
    options?.mode === ORDERS_RUNTIME_MODES.PREVIEW
      ? ORDERS_RUNTIME_MODES.PREVIEW
      : ORDERS_RUNTIME_MODES.INTEGRATED

  const explicitFn = typeof options?.hasPermission === 'function' ? options.hasPermission : null
  const explicitGrants = isPlainObject(options?.grants) ? options.grants : null
  const hasHostEvaluator = Boolean(explicitFn || explicitGrants)

  const isDemo =
    typeof options?.isDemo === 'boolean'
      ? options.isDemo
      : mode === ORDERS_RUNTIME_MODES.PREVIEW && !hasHostEvaluator

  const isFailClosed = mode === ORDERS_RUNTIME_MODES.INTEGRATED && !hasHostEvaluator

  const hasGranularKeysInGrants = Boolean(
    explicitGrants &&
      GRANULAR_ORDER_PERMISSIONS.some((key) =>
        Object.prototype.hasOwnProperty.call(explicitGrants, key),
      ),
  )

  function evaluate(permission) {
    if (typeof permission !== 'string' || !permission) {
      return false
    }
    // Explicit deny/non-true in grants always takes precedence even if a callback is also provided.
    if (
      explicitGrants &&
      Object.prototype.hasOwnProperty.call(explicitGrants, permission) &&
      explicitGrants[permission] !== true
    ) {
      return false
    }
    if (explicitFn) {
      try {
        return explicitFn(permission) === true
      } catch {
        return false
      }
    }
    if (explicitGrants) {
      if (Object.prototype.hasOwnProperty.call(explicitGrants, permission)) {
        return explicitGrants[permission] === true
      }
      // Deliberate safe legacy compatibility:
      // Pure-legacy grants (no granular keys supplied) allow read-only `orders.view` when
      // `orders.order.manage: true`, while failing closed on granular mutations/recovery to prevent escalation.
      if (
        !hasGranularKeysInGrants &&
        permission === ORDERS_PERMISSIONS.VIEW_ORDERS &&
        explicitGrants[ORDERS_PERMISSIONS.MANAGE_ORDERS] === true
      ) {
        return true
      }
      if (GRANULAR_ORDER_PERMISSION_SET.has(permission)) {
        return false
      }
      return false
    }
    if (mode === ORDERS_RUNTIME_MODES.PREVIEW) {
      return (
        permission === ORDERS_PERMISSIONS.MANAGE_MENU ||
        permission === ORDERS_PERMISSIONS.MANAGE_ORDERS ||
        GRANULAR_ORDER_PERMISSION_SET.has(permission)
      )
    }
    return false
  }

  const canViewMenu = evaluate(ORDERS_PERMISSIONS.VIEW_MENU)
  const canManageMenu = evaluate(ORDERS_PERMISSIONS.MANAGE_MENU)
  const canManageOrders = evaluate(ORDERS_PERMISSIONS.MANAGE_ORDERS)
  const canViewOrders = evaluate(ORDERS_PERMISSIONS.VIEW_ORDERS)
  const canCreateOrders = evaluate(ORDERS_PERMISSIONS.CREATE_ORDERS)
  const canModifyOrders = evaluate(ORDERS_PERMISSIONS.MODIFY_ORDERS)
  const canConfirmOrders = evaluate(ORDERS_PERMISSIONS.CONFIRM_ORDERS)
  const canCancelOrders = evaluate(ORDERS_PERMISSIONS.CANCEL_ORDERS)
  const canAmendOrderService = evaluate(ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE)
  const canRecoverStorage = evaluate(ORDERS_PERMISSIONS.RECOVER_STORAGE)
  const canViewKitchen = evaluate(ORDERS_PERMISSIONS.VIEW_KITCHEN)
  const canAdvanceKitchen = evaluate(ORDERS_PERMISSIONS.ADVANCE_KITCHEN)
  const canCloseSessions = evaluate(ORDERS_PERMISSIONS.CLOSE_SESSIONS)
  const canRequestBilling = evaluate(ORDERS_PERMISSIONS.REQUEST_BILLING)
  const canSettleBilling = evaluate(ORDERS_PERMISSIONS.SETTLE_BILLING)

  let notice = typeof options?.notice === 'string' ? options.notice.trim() : ''
  if (!notice) {
    if (isFailClosed) {
      notice =
        'Integrated mode fail-closed: host staff permissions are not connected, so menu management and order actions are disabled.'
    } else if (isDemo) {
      notice = 'Preview demo permissions active (unauthenticated standalone preview).'
    } else {
      notice = 'Host staff permissions active.'
    }
  }

  return Object.freeze({
    mode,
    isDemo,
    isFailClosed,
    actorLabel:
      typeof options?.actorLabel === 'string' && options.actorLabel.trim()
        ? options.actorLabel.trim()
        : isDemo
          ? 'Preview Staff (Demo)'
          : isFailClosed
            ? 'Unauthorized (Fail-Closed)'
            : 'Authorized Staff',
    actorRef:
      typeof options?.actorRef === 'string' && options.actorRef.trim()
        ? options.actorRef.trim()
        : null,
    notice,
    canViewMenu,
    canManageMenu,
    canManageOrders,
    canViewOrders,
    canCreateOrders,
    canModifyOrders,
    canConfirmOrders,
    canCancelOrders,
    canAmendOrderService,
    canRecoverStorage,
    canViewKitchen,
    canAdvanceKitchen,
    canCloseSessions,
    canRequestBilling,
    canSettleBilling,
    hasPermission: evaluate,
  })
}

/**
 * Convenience factory for standalone `orders-preview.html` demo permissions.
 *
 * @param {Partial<Record<
 *   'viewMenu' | 'manageMenu' | 'manageOrders' | 'viewOrders' | 'createOrders' | 'modifyOrders' | 'confirmOrders' | 'cancelOrders' | 'amendOrderService' | 'viewKitchen' | 'advanceKitchen' | 'closeSessions' | 'requestBilling' | 'settleBilling',
 *   boolean
 * >>} [overrides]
 */
export function createDemoPreviewPermissionAdapter(overrides = {}) {
  const manageMenu =
    typeof overrides?.manageMenu === 'boolean' ? overrides.manageMenu : true
  const viewMenu =
    typeof overrides?.viewMenu === 'boolean' ? overrides.viewMenu : true
  const manageOrders =
    typeof overrides?.manageOrders === 'boolean' ? overrides.manageOrders : true

  const viewOrders =
    typeof overrides?.viewOrders === 'boolean' ? overrides.viewOrders : manageOrders
  const createOrders =
    typeof overrides?.createOrders === 'boolean' ? overrides.createOrders : manageOrders
  const modifyOrders =
    typeof overrides?.modifyOrders === 'boolean' ? overrides.modifyOrders : manageOrders
  const confirmOrders =
    typeof overrides?.confirmOrders === 'boolean' ? overrides.confirmOrders : manageOrders
  const cancelOrders =
    typeof overrides?.cancelOrders === 'boolean' ? overrides.cancelOrders : manageOrders
  const amendOrderService =
    typeof overrides?.amendOrderService === 'boolean'
      ? overrides.amendOrderService
      : manageOrders
  const recoverStorage =
    typeof overrides?.recoverStorage === 'boolean'
      ? overrides.recoverStorage
      : manageOrders
  const viewKitchen =
    typeof overrides?.viewKitchen === 'boolean' ? overrides.viewKitchen : manageOrders
  const advanceKitchen =
    typeof overrides?.advanceKitchen === 'boolean' ? overrides.advanceKitchen : manageOrders
  const closeSessions =
    typeof overrides?.closeSessions === 'boolean' ? overrides.closeSessions : manageOrders
  const requestBilling =
    typeof overrides?.requestBilling === 'boolean' ? overrides.requestBilling : manageOrders
  const settleBilling =
    typeof overrides?.settleBilling === 'boolean' ? overrides.settleBilling : manageOrders

  return createOrdersPermissionAdapter({
    mode: ORDERS_RUNTIME_MODES.PREVIEW,
    isDemo: true,
    grants: {
      [ORDERS_PERMISSIONS.VIEW_MENU]: viewMenu,
      [ORDERS_PERMISSIONS.MANAGE_MENU]: manageMenu,
      [ORDERS_PERMISSIONS.MANAGE_ORDERS]: manageOrders,
      [ORDERS_PERMISSIONS.VIEW_ORDERS]: viewOrders,
      [ORDERS_PERMISSIONS.CREATE_ORDERS]: createOrders,
      [ORDERS_PERMISSIONS.MODIFY_ORDERS]: modifyOrders,
      [ORDERS_PERMISSIONS.CONFIRM_ORDERS]: confirmOrders,
      [ORDERS_PERMISSIONS.CANCEL_ORDERS]: cancelOrders,
      [ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE]: amendOrderService,
      [ORDERS_PERMISSIONS.RECOVER_STORAGE]: recoverStorage,
      [ORDERS_PERMISSIONS.VIEW_KITCHEN]: viewKitchen,
      [ORDERS_PERMISSIONS.ADVANCE_KITCHEN]: advanceKitchen,
      [ORDERS_PERMISSIONS.CLOSE_SESSIONS]: closeSessions,
      [ORDERS_PERMISSIONS.REQUEST_BILLING]: requestBilling,
      [ORDERS_PERMISSIONS.SETTLE_BILLING]: settleBilling,
    },
    actorLabel: 'Preview Staff (Demo)',
    notice:
      'Demo permissions active for standalone preview only. Integrated app mode fails closed unless host permissions authorize staff.',
  })
}

/**
 * Guards a mutation or view handler against the active permission adapter.
 *
 * @param {ReturnType<typeof createOrdersPermissionAdapter> | null | undefined} adapter
 * @param {string} permission
 * @param {string} [actionDescription='perform this action']
 * @returns {{ ok: boolean, error: string }}
 */
export function guardOrderPermission(
  adapter,
  permission,
  actionDescription = 'perform this action',
) {
  if (hasOrderPermission(adapter, permission)) {
    return { ok: true, error: '' }
  }
  const failClosedSuffix = adapter?.isFailClosed
    ? ' (integrated mode failed closed without host authorization)'
    : ''
  return {
    ok: false,
    error: `Permission denied: staff authorization is required to ${actionDescription}${failClosedSuffix}.`,
  }
}
