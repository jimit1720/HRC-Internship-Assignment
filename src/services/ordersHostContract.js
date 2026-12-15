import {
  createBillingHandoffAdapter,
  createDemoPreviewBillingAdapter,
} from './orderBillingContract.js'
import {
  createDemoPreviewPermissionAdapter,
  createOrdersPermissionAdapter,
  ORDERS_RUNTIME_MODES,
} from './ordersPermissionAdapter.js'
import {
  createDemoPreviewRoomCatalogAdapter,
  createDemoPreviewTableCatalogAdapter,
  createHostRoomCatalogAdapter,
  createHostTableCatalogAdapter,
} from './serviceSelectionService.js'

export const ORDERS_HOST_CONTRACT_VERSION = 1

function isPreviewOrMockAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') {
    return false
  }
  return Boolean(
    adapter.mode === ORDERS_RUNTIME_MODES.PREVIEW ||
      adapter.isDemo === true ||
      adapter.isMock === true,
  )
}

/**
 * Resolves the minimal host-module adapter bundle for the Orders & Menu POS module
 * across Admin/Auth permissions, Billing/Settlement handoff, and Rooms/Tables/PMS catalogs.
 *
 * Security & boundary guarantees:
 * - Default `integrated` mode fails closed on every unconnected host dependency AND
 *   rejects/replaces any explicit preview/demo/mock adapters with disconnected fail-closed adapters:
 *   - Admin/Auth (`permissionAdapter`): fails closed (`isFailClosed: true`, all capabilities denied).
 *   - Billing (`billingAdapter`): fails closed (`isConnected: false`, bill generation & settlement blocked).
 *   - Tables (`tableAdapter`) & Rooms/PMS (`roomAdapter`): fail closed (`isConnected: false`, empty catalog,
 *     never silently falling back to static mock tables/rooms/stayRefs).
 * - Mock/demo adapters are strictly confined to explicit `preview` mode (`orders-preview.html`)
 *   and are transparently labeled (`isDemo: true` / `isMock: true`).
 * - Claims no live room/table occupancy, no server-side authentication, no payment gateway,
 *   and no multi-device synchronization (`localStorage` remains single-device only).
 *
 * @param {Object} [options]
 * @param {'integrated' | 'preview'} [options.mode='integrated']
 * @param {ReturnType<typeof createOrdersPermissionAdapter>} [options.permissionAdapter]
 * @param {ReturnType<typeof createBillingHandoffAdapter>} [options.billingAdapter]
 * @param {ReturnType<typeof createHostTableCatalogAdapter>} [options.tableAdapter]
 * @param {ReturnType<typeof createHostRoomCatalogAdapter>} [options.roomAdapter]
 */
export function createOrdersHostAdapters(options = {}) {
  const mode =
    options?.mode === ORDERS_RUNTIME_MODES.PREVIEW
      ? ORDERS_RUNTIME_MODES.PREVIEW
      : ORDERS_RUNTIME_MODES.INTEGRATED

  const isIntegrated = mode === ORDERS_RUNTIME_MODES.INTEGRATED

  const rawPermission = options?.permissionAdapter
  const rejectedPermission =
    isIntegrated && rawPermission != null && isPreviewOrMockAdapter(rawPermission)
  const validIntegratedPermission =
    isIntegrated &&
    rawPermission &&
    typeof rawPermission.hasPermission === 'function' &&
    !isPreviewOrMockAdapter(rawPermission)
  const permissionAdapter = isIntegrated
    ? validIntegratedPermission
      ? rawPermission
      : createOrdersPermissionAdapter({
          mode: ORDERS_RUNTIME_MODES.INTEGRATED,
          ...(rejectedPermission
            ? {
                notice:
                  'Integrated mode rejected preview/demo permission adapter and failed closed.',
              }
            : {}),
        })
    : rawPermission || createDemoPreviewPermissionAdapter()

  const rawBilling = options?.billingAdapter
  const rejectedBilling =
    isIntegrated && rawBilling != null && isPreviewOrMockAdapter(rawBilling)
  const validIntegratedBilling =
    isIntegrated &&
    rawBilling &&
    typeof rawBilling.generateBill === 'function' &&
    !isPreviewOrMockAdapter(rawBilling)
  const billingAdapter = isIntegrated
    ? validIntegratedBilling
      ? rawBilling
      : createBillingHandoffAdapter({
          mode: ORDERS_RUNTIME_MODES.INTEGRATED,
          ...(rejectedBilling
            ? {
                notice:
                  'Integrated mode rejected preview/demo/mock billing adapter and failed closed.',
              }
            : {}),
        })
    : rawBilling || createDemoPreviewBillingAdapter()

  const rawTable = options?.tableAdapter
  const rejectedTable = isIntegrated && rawTable != null && isPreviewOrMockAdapter(rawTable)
  const validIntegratedTable =
    isIntegrated &&
    rawTable &&
    typeof rawTable.list === 'function' &&
    !isPreviewOrMockAdapter(rawTable)
  const tableAdapter = isIntegrated
    ? validIntegratedTable
      ? rawTable
      : createHostTableCatalogAdapter(
          rejectedTable
            ? {
                notice:
                  'Integrated mode rejected preview/demo/mock table catalog adapter and failed closed.',
              }
            : undefined,
        )
    : rawTable || createDemoPreviewTableCatalogAdapter()

  const rawRoom = options?.roomAdapter
  const rejectedRoom = isIntegrated && rawRoom != null && isPreviewOrMockAdapter(rawRoom)
  const validIntegratedRoom =
    isIntegrated &&
    rawRoom &&
    typeof rawRoom.list === 'function' &&
    !isPreviewOrMockAdapter(rawRoom)
  const roomAdapter = isIntegrated
    ? validIntegratedRoom
      ? rawRoom
      : createHostRoomCatalogAdapter(
          rejectedRoom
            ? {
                notice:
                  'Integrated mode rejected preview/demo/mock room catalog adapter and failed closed.',
              }
            : undefined,
        )
    : rawRoom || createDemoPreviewRoomCatalogAdapter()

  const hostDependencies = Object.freeze({
    adminPermissionsConnected: Boolean(!permissionAdapter.isFailClosed && !permissionAdapter.isDemo),
    billingConnected: Boolean(billingAdapter.isConnected && !billingAdapter.isMock),
    tablesConnected: Boolean(tableAdapter.isConnected && !tableAdapter.isMock),
    roomsPmsConnected: Boolean(roomAdapter.isConnected && !roomAdapter.isMock),
  })

  return Object.freeze({
    contractVersion: ORDERS_HOST_CONTRACT_VERSION,
    mode,
    permissionAdapter,
    billingAdapter,
    tableAdapter,
    roomAdapter,
    hostDependencies,
    rejectedPreviewAdapters: Object.freeze({
      permission: rejectedPermission,
      billing: rejectedBilling,
      table: rejectedTable,
      room: rejectedRoom,
    }),
    boundaries: Object.freeze({
      persistence: 'single-device-localStorage',
      liveOccupancyConnected: false,
      authenticationProvidedByModule: false,
      paymentProcessingProvidedByModule: false,
    }),
  })
}
