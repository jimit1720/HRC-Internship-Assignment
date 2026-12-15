import {
  createOrdersPermissionAdapter,
  hasOrderPermission,
  ORDERS_PERMISSIONS as P,
  ORDERS_RUNTIME_MODES,
} from '../../services/ordersPermissionAdapter.js'
import { ORDERS_WORKSPACE_VIEWS as V } from '../../services/serviceSelectionService.js'

export const WORKSPACE_VIEWS = {
  ...V,
  DASHBOARD: 'dashboard',
  TABLES: 'tables',
  MENU: 'menu',
  RESTRICTED: 'restricted',
}

const W = WORKSPACE_VIEWS
const floor = [
  P.VIEW_ORDERS, P.CREATE_ORDERS, P.MODIFY_ORDERS, P.CONFIRM_ORDERS, P.CANCEL_ORDERS,
  P.AMEND_ORDER_SERVICE, P.VIEW_KITCHEN, P.FULFILL_ORDERS, P.CLOSE_SESSIONS, P.VIEW_TABLES, P.MANAGE_OCCUPANCY,
]
const cashier = [...floor, P.VIEW_DASHBOARD, P.REQUEST_BILLING, P.SETTLE_BILLING]
const management = [...cashier, P.MANAGE_MENU, P.RECOVER_STORAGE]

export const PREVIEW_STAFF = Object.freeze({
  admin: { name: 'Asha Shah', role: 'Admin', grants: management },
  manager: { name: 'Mira Patel', role: 'Manager', grants: management },
  waiter: { name: 'Dev Mehta', role: 'Waiter', grants: floor },
  cashier: { name: 'Riya Desai', role: 'Cashier', grants: cashier },
  chef: { name: 'Kabir Rao', role: 'Chef', grants: [P.VIEW_KITCHEN, P.PREPARE_KITCHEN] },
})

export function createPreviewRolePermissions(role) {
  const staff = PREVIEW_STAFF[role]
  return createOrdersPermissionAdapter({
    mode: ORDERS_RUNTIME_MODES.PREVIEW,
    isDemo: true,
    actorLabel: staff.name,
    actorRef: `demo-${role}`,
    grants: Object.fromEntries([P.VIEW_MENU, ...staff.grants].map((key) => [key, true])),
  })
}

export const WORKSPACE_NAV = [
  { view: W.DASHBOARD, label: 'Dashboard', icon: 'dashboard' },
  { view: W.SERVICE_SELECTION, label: 'New Order', icon: 'new' },
  { view: W.ACTIVE_ORDERS, label: 'Orders', icon: 'orders' },
  { view: W.TABLES, label: 'Tables', icon: 'tables' },
  { view: W.KITCHEN, label: 'Kitchen Orders', icon: 'kitchen' },
  { view: W.MENU, label: 'Menu', icon: 'menu' },
]

const routePermissions = {
  [W.DASHBOARD]: [P.VIEW_DASHBOARD, P.VIEW_ORDERS],
  [W.SERVICE_SELECTION]: [P.CREATE_ORDERS, P.MODIFY_ORDERS, P.RECOVER_STORAGE],
  [W.ACTIVE_ORDERS]: [P.VIEW_ORDERS],
  [W.HISTORY]: [P.VIEW_ORDERS],
  [W.TABLES]: [P.VIEW_TABLES],
  [W.MENU]: [P.VIEW_MENU, P.MANAGE_MENU],
  [W.MANAGE]: [P.MANAGE_MENU],
  [W.KITCHEN]: [P.VIEW_KITCHEN],
  [W.BROWSE]: [P.MODIFY_ORDERS, P.CREATE_ORDERS],
  [W.REVIEW]: [P.MODIFY_ORDERS, P.CONFIRM_ORDERS],
}

export function canOpenWorkspaceView(adapter, view) {
  const permissions = Object.hasOwn(routePermissions, view) ? routePermissions[view] : []
  const granted = (key) => hasOrderPermission(adapter, key)
  return view === W.DASHBOARD
    ? permissions.every(granted)
    : permissions.some(granted)
}

export function defaultWorkspaceView(adapter) {
  return WORKSPACE_NAV.find(({ view }) => canOpenWorkspaceView(adapter, view))?.view ?? W.RESTRICTED
}

export function workspacePlacementView(adapter, role) {
  if (role?.toLowerCase() !== 'waiter' && canOpenWorkspaceView(adapter, W.DASHBOARD)) return W.DASHBOARD
  if (canOpenWorkspaceView(adapter, W.SERVICE_SELECTION)) return W.SERVICE_SELECTION
  return defaultWorkspaceView(adapter)
}

export function workspaceNavView(view, adapter) {
  if (view === W.BROWSE || view === W.REVIEW) return W.SERVICE_SELECTION
  if (view === W.MANAGE) return W.MENU
  if (view === W.HISTORY || (view === W.KITCHEN && canOpenWorkspaceView(adapter, W.ACTIVE_ORDERS))) {
    return W.ACTIVE_ORDERS
  }
  return view
}

const pathByView = {
  [W.DASHBOARD]: 'dashboard',
  [W.SERVICE_SELECTION]: 'new',
  [W.BROWSE]: 'new/items',
  [W.REVIEW]: 'new/review',
  [W.ACTIVE_ORDERS]: 'orders',
  [W.HISTORY]: 'orders/history',
  [W.KITCHEN]: 'orders/kitchen',
  [W.TABLES]: 'tables',
  [W.MENU]: 'menu',
  [W.MANAGE]: 'menu/manage',
}

export function encodeWorkspaceLocation(view, orderId, tableFilter) {
  const path = Object.hasOwn(pathByView, view) ? pathByView[view] : ''
  if (view === W.TABLES && (tableFilter || orderId)) {
    const filter = tableFilter ? tableFilter.toLowerCase() : 'all'
    return `${path}/${filter}${orderId ? `/${encodeURIComponent(orderId)}` : ''}`
  }
  if (!orderId) return path
  if ([W.ACTIVE_ORDERS, W.HISTORY].includes(view)) return `${path}/detail/${orderId}`
  return view === W.BROWSE || view === W.REVIEW ? `${path}/${orderId}` : path
}

export function decodeWorkspaceLocation(location) {
  const table = /^tables\/(all|available|occupied|cleaning)(?:\/([^/]+))?$/.exec(location)
  if (table) {
    const [, filter, id] = table
    try {
      return {
        view: W.TABLES,
        orderId: id ? decodeURIComponent(id) : null,
        tableFilter: filter === 'all' ? null : filter[0].toUpperCase() + filter.slice(1),
      }
    } catch {
      return { view: W.TABLES, orderId: null }
    }
  }
  const match = /^(new\/(?:items|review)|orders(?:\/history)?\/detail)\/([^/]+)$/.exec(location)
  const path = match ? match[1].replace(/\/detail$/, '') : location
  const view = Object.keys(pathByView).find((key) => pathByView[key] === path)
  return { view, orderId: match?.[2] ?? null }
}
