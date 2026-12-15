import { staffServiceSummary } from './compactOrders.js'
import { formatStaffOrderNumber } from '../../services/orderSessionService.js'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  executeBillingIntent,
  executeSettlementIntent,
  loadBillingIntentStore,
  reconcileBillingIntentsWithStore,
} from '../../services/orderBillingContract'
import {
  createOrdersHostAdapters,
} from '../../services/ordersHostContract'
import {
  acknowledgeOrderCartChanges,
  addItemToOrderCart,
  advanceKotStatus,
  declineKitchenOrder,
  amendConfirmedOrderService,
  attachLegacyCartToExistingDraft,
  attachLegacyCartToNewOrder,
  cancelOrder,
  BILL_STATUSES,
  clearActiveDraftSelection,
  clearOrderCart,
  closeServiceSession,
  confirmDraftOrderToKitchen,
  createDraftOrder,
  createNewOrderInSession,
  decrementOrderCartItem,
  discardLegacyCart,
  incrementOrderCartItem,
  inspectLegacyCart,
  KOT_STATUSES,
  listDraftOrders,
  loadOrderSessionStore,
  ORDER_STATUSES,
  reconcileOrderCart,
  removeOrderCartItem,
  removeUnavailableOrderCartItems,
  resetOrderSessionStore,
  resumeDraftOrder,
  sameOrderRecord,
  sameOrderStoreSnapshot,
  updateDraftOrderInstructions,
  updateDraftOrderService,
  updateOrderCartItemNote,
  updatePreviewTableOccupancy,
} from '../../services/orderSessionService'
import {
  guardOrderPermission,
  hasOrderPermission,
  ORDERS_PERMISSIONS,
  ORDERS_RUNTIME_MODES,
} from '../../services/ordersPermissionAdapter'
import {
  ORDERS_WRITE_LOCK_ERROR,
  STALE_ORDERS_ERROR,
  withOrdersWriteLock,
} from '../../services/ordersWriteLock'
import {
  createMenuItem,
  DEFAULT_MENU_ID,
  deleteMenuItem,
  extractMenuCategories,
  extractMenuDietaryOptions,
  extractMenuSubcategories,
  filterMenuItems,
  getMenuDefinition,
  getMenuDefinitions,
  getMenuItems,
  getMenuStats,
  groupMenuItemsByCategory,
  toggleMenuItemAvailability,
  updateMenuItem,
} from '../../services/ordersService'
import {
  listServiceRooms,
  listServiceTables,
  ORDERS_WORKSPACE_VIEWS,
  SERVICE_TYPES,
} from '../../services/serviceSelectionService'
import { CompactActiveOrders } from './components/CompactActiveOrders'
import ActiveOrdersView from './components/ActiveOrdersView'
import { resolveDrawerReturnFocus } from './components/cartFocusTrap'
import CartDrawer from './components/CartDrawer'
import CategorySidebar from './components/CategorySidebar'
import {
  AVAILABILITY_OPTIONS,
  buildSubcategoryIdsByCategory,
  groupSubcategoriesByCategory,
  loadSelectedBrowseMenuId,
  makeSubcategorySelectionKey,
  moveFocusByArrowKey,
  saveSelectedBrowseMenuId,
  useIsCompactViewport,
  useIsWideDesktopViewport,
} from './components/filterControls'
import FloatingCart from './components/FloatingCart'
import KitchenOrdersView from './components/KitchenOrdersView'
import MenuGrid from './components/MenuGrid'
import {
  ChevronDownIcon,
  CrestIcon,
  EditIcon,
  FilterIcon,
  SearchIcon,
} from './components/MenuIcons'
import MenuItemDetailsDialog from './components/MenuItemDetailsDialog'
import MenuManagementView from './components/MenuManagementView'
import OrderCartPanel from './components/OrderCartPanel'
import OrderHistoryView from './components/OrderHistoryView'
import OrderSessionDetailDialog from './components/OrderSessionDetailDialog'
import ReviewOrderView from './components/ReviewOrderView'
import ServiceEditDialog from './components/ServiceEditDialog'
import ServiceEntryView from './components/ServiceEntryView'
import { OrdersDashboard } from './components/OrdersDashboard'
import { OrdersTables } from './components/OrdersTables'
import { selectWorkspaceTables } from './tableWorkspace'
import { canManagePreviewOccupancy } from '../../services/tableOccupancy'
import { OrdersSidebar, OrdersWorkspaceHeader, WorkspaceLink } from './components/OrdersWorkspaceShell'
import {
  PREVIEW_STAFF,
  WORKSPACE_VIEWS as W,
  canOpenWorkspaceView,
  createPreviewRolePermissions,
  decodeWorkspaceLocation,
  defaultWorkspaceView,
  encodeWorkspaceLocation,
  workspaceNavView,
  workspacePlacementView,
} from './ordersWorkspace'
import { canPayForTakeawayAtPlacement, payForPlacedTakeaway } from './orderPlacement'
import './orders.css'
import './ordersWorkspace.css'
import './ordersOperations.css'
import './ordersMobile.css'

const roleStorageKey = 'hrc_orders_preview_role'

function getStoredPreviewRole() {
  try {
    const role = window.sessionStorage.getItem(roleStorageKey)
    if (Object.hasOwn(PREVIEW_STAFF, role)) return role
  } catch {
    // The role can still be selected when browser storage is unavailable.
  }
  return 'admin'
}

function getPreviewLocation() {
  return new URLSearchParams(window.location.search).get('orders') ?? ''
}

function subscribeToPreviewLocation(callback) {
  window.addEventListener('popstate', callback)
  return () => window.removeEventListener('popstate', callback)
}

function previewPath(location) {
  if (typeof window === 'undefined') return `?orders=${encodeURIComponent(location)}`
  const url = new URL(window.location.href)
  if (location) url.searchParams.set('orders', location)
  else url.searchParams.delete('orders')
  return url.pathname + url.search + url.hash
}

function writePreviewLocation(location, replace = false) {
  const previousLocation = getPreviewLocation()
  if (previousLocation === location) return
  const method = replace ? 'replaceState' : 'pushState'
  const state = { ...window.history.state, ordersPrevious: replace ? null : previousLocation }
  window.history[method](state, '', previewPath(location))
  window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
}

const noSubscription = () => () => {}
const emptyLocation = () => ''

/**
 * Staff-Only Hospitality POS & Menu Management Module.
 *
 * - Default ordering entry is the separate Service-First page (New / Continue Draft Order)
 *   with independent authorized Menu Management access and no cart prerequisite.
 * - Integrated mode fails closed unless host permissions authorize staff; standalone preview
 *   uses an explicitly labeled demo permission adapter without pretend login.
 * - Associates editable carts cleanly with persistent `orderId`s across multiple drafts.
 */
function OrdersPage({
  onSelectItem,
  permissionAdapter,
  billingAdapter,
  tableAdapter,
  roomAdapter,
  runtimeMode = ORDERS_RUNTIME_MODES.INTEGRATED,
  initialActiveView,
  workspace = false,
  previewRoleSelector = false,
  actorRole,
  businessDayCutoffMinutes = 0,
  initialInspectionDialogState = null,
} = {}) {
  const standalone = workspace && previewRoleSelector && runtimeMode === ORDERS_RUNTIME_MODES.PREVIEW
  const [previewRole, setPreviewRole] = useState(() => standalone ? getStoredPreviewRole() : 'admin')
  const previewPermissions = useMemo(() => createPreviewRolePermissions(previewRole), [previewRole])
  const suppliedPermissions = standalone ? previewPermissions : permissionAdapter
  const previewLocation = useSyncExternalStore(
    standalone ? subscribeToPreviewLocation : noSubscription,
    standalone ? getPreviewLocation : emptyLocation,
    emptyLocation,
  )
  const hostAdapters = useMemo(
    () =>
      createOrdersHostAdapters({
        mode: runtimeMode,
        permissionAdapter: suppliedPermissions,
        billingAdapter,
        tableAdapter,
        roomAdapter,
      }),
    [runtimeMode, suppliedPermissions, billingAdapter, tableAdapter, roomAdapter],
  )

  const effectivePermissionAdapter = hostAdapters.permissionAdapter
  const effectiveBillingAdapter = hostAdapters.billingAdapter
  const effectiveTableAdapter = hostAdapters.tableAdapter
  const effectiveRoomAdapter = hostAdapters.roomAdapter

  const canViewMenu = hasOrderPermission(
    effectivePermissionAdapter,
    ORDERS_PERMISSIONS.VIEW_MENU,
  )
  const canManageMenu = hasOrderPermission(
    effectivePermissionAdapter,
    ORDERS_PERMISSIONS.MANAGE_MENU,
  )
  const canManageOrders = hasOrderPermission(
    effectivePermissionAdapter,
    ORDERS_PERMISSIONS.MANAGE_ORDERS,
  )
  const canViewOrders = hasOrderPermission(
    effectivePermissionAdapter,
    ORDERS_PERMISSIONS.VIEW_ORDERS,
  )
  const canCreateOrders = hasOrderPermission(
    effectivePermissionAdapter,
    ORDERS_PERMISSIONS.CREATE_ORDERS,
  )
  const canModifyOrders = hasOrderPermission(
    effectivePermissionAdapter,
    ORDERS_PERMISSIONS.MODIFY_ORDERS,
  )
  const canConfirmOrders = hasOrderPermission(
    effectivePermissionAdapter,
    ORDERS_PERMISSIONS.CONFIRM_ORDERS,
  )
  const canCancelOrders = hasOrderPermission(
    effectivePermissionAdapter,
    ORDERS_PERMISSIONS.CANCEL_ORDERS,
  )
  const canAmendOrderService = hasOrderPermission(
    effectivePermissionAdapter,
    ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE,
  )
  const canRecoverStorage = hasOrderPermission(
    effectivePermissionAdapter,
    ORDERS_PERMISSIONS.RECOVER_STORAGE,
  )
  const canViewKitchen = hasOrderPermission(
    effectivePermissionAdapter,
    ORDERS_PERMISSIONS.VIEW_KITCHEN,
  )
  const canAdvanceKitchen = hasOrderPermission(
    effectivePermissionAdapter,
    ORDERS_PERMISSIONS.ADVANCE_KITCHEN,
  )
  const canCloseSessions = hasOrderPermission(
    effectivePermissionAdapter,
    ORDERS_PERMISSIONS.CLOSE_SESSIONS,
  )
  const canRequestBilling = hasOrderPermission(
    effectivePermissionAdapter,
    ORDERS_PERMISSIONS.REQUEST_BILLING,
  )
  const canSettleBilling = hasOrderPermission(
    effectivePermissionAdapter,
    ORDERS_PERMISSIONS.SETTLE_BILLING,
  )

  const [menuItems, setMenuItems] = useState(() => getMenuItems())
  const [initialStoreLoad] = useState(() => loadOrderSessionStore())
  const [orderState, setOrderState] = useState(() => ({ store: initialStoreLoad.store, epoch: 0 }))
  const { store: orderStore, epoch: orderEpoch } = orderState
  const orderStateRef = useRef(orderState)
  const permissionRef = useRef(effectivePermissionAdapter)
  const [initialBillingIntentState] = useState(loadBillingIntentStore)
  const [billingIntentsByKey, setBillingIntentsByKey] = useState(
    () => initialBillingIntentState.store?.intentsByKey || {},
  )
  const [billingIntentError, setBillingIntentError] = useState(
    () => (initialBillingIntentState.ok ? '' : initialBillingIntentState.error),
  )
  const inFlightBillingTargetsRef = useRef(new Set())
  const [storeError, setStoreError] = useState(initialStoreLoad.error)
  const [storeWarning, setStoreWarning] = useState(initialStoreLoad.warning)
  const [isStoreCorrupted, setIsStoreCorrupted] = useState(initialStoreLoad.corrupted)

  const [legacyCartState, setLegacyCartState] = useState(() => inspectLegacyCart())

  const [cartError, setCartError] = useState('')
  const [cartWarning, setCartWarning] = useState('')
  const [entryFieldErrors, setEntryFieldErrors] = useState({})
  const [entrySubmitError, setEntrySubmitError] = useState('')
  const [entryConflictOrder, setEntryConflictOrder] = useState(null)

  const [isServiceEditOpen, setIsServiceEditOpen] = useState(false)
  const [editFieldErrors, setEditFieldErrors] = useState({})
  const [editSubmitError, setEditSubmitError] = useState('')
  const [editConflictOrder, setEditConflictOrder] = useState(null)

  const [reviewSubmitError, setReviewSubmitError] = useState('')
  const [placementNotice, setPlacementNotice] = useState(null)
  const [opsError, setOpsError] = useState('')
  const [opsStatus, setOpsStatus] = useState('')
  const [expandNewOrderOnEntry, setExpandNewOrderOnEntry] = useState(false)
  const [activeInspectionDialogState, setActiveInspectionDialogState] = useState(
    () => initialInspectionDialogState || null,
  )

  const [detailsDialogState, setDetailsDialogState] = useState(null)

  const [isCartOpen, setIsCartOpen] = useState(false)
  const menuDefinitions = useMemo(() => getMenuDefinitions(), [])

  const [localView, setLocalView] = useState(() => {
    if (
      initialActiveView &&
      Object.values(ORDERS_WORKSPACE_VIEWS).includes(initialActiveView)
    ) {
      return initialActiveView
    }
    if (workspace) return defaultWorkspaceView(effectivePermissionAdapter)
    const initialActiveId = initialStoreLoad.store?.activeOrderId
    const initialActiveOrder = initialActiveId
      ? initialStoreLoad.store?.ordersById?.[initialActiveId]
      : null
    if ((canModifyOrders || canCreateOrders) && initialActiveOrder && initialActiveOrder.status === 'draft') {
      return ORDERS_WORKSPACE_VIEWS.BROWSE
    }
    return ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION
  })

  const [workspaceOrderFilters, setWorkspaceOrderFilters] = useState({})
  const filterOwner = effectivePermissionAdapter.actorRef || 'staff'
  const orderFilters = workspaceOrderFilters[filterOwner] || {
    scope: (standalone ? previewRole : actorRole?.toLowerCase()) === 'waiter' ? 'mine' : 'all',
    service: 'all', search: '',
  }
  const [localOrderId, setLocalOrderId] = useState(null)
  const [localTableFilter, setLocalTableFilter] = useState(null)
  const previewRoute = decodeWorkspaceLocation(previewLocation)
  const activeView = standalone ? previewRoute.view : localView
  const routeOrderId = standalone ? previewRoute.orderId : localOrderId
  const tableFilter = (standalone ? previewRoute.tableFilter : localTableFilter) ?? null
  const orderStage = activeView === W.BROWSE || activeView === W.REVIEW

  const [selectedMenuId, setSelectedMenuId] = useState(() =>
    loadSelectedBrowseMenuId(getMenuDefinitions(), DEFAULT_MENU_ID),
  )
  const [selectedCategories, setSelectedCategories] = useState([])
  const [selectedSubcategories, setSelectedSubcategories] = useState([])
  const [isMobileFiltersOpen, setIsMobileFiltersOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [dietaryFilter, setDietaryFilter] = useState('all')
  const [availabilityFilter, setAvailabilityFilter] = useState('all')

  const isCompactViewport = useIsCompactViewport()
  const isWideDesktop = useIsWideDesktopViewport()

  const dietaryButtonRefs = useRef([])
  const availabilityButtonRefs = useRef([])
  const searchInputRef = useRef(null)
  const browseTabRef = useRef(null)
  const manageTabRef = useRef(null)
  const viewCartBtnRef = useRef(null)
  const alertOpenCartBtnRef = useRef(null)
  const entryHeadingRef = useRef(null)
  const drawerTriggerKindRef = useRef('floating')
  const customDrawerTriggerRef = useRef(null)

  const activeMenu = useMemo(
    () => getMenuDefinition(selectedMenuId),
    [selectedMenuId],
  )

  const tableCatalog = useMemo(
    () => listServiceTables(effectiveTableAdapter),
    [effectiveTableAdapter],
  )
  const roomCatalog = useMemo(
    () => listServiceRooms(effectiveRoomAdapter),
    [effectiveRoomAdapter],
  )
  const draftOrders = useMemo(() => listDraftOrders(orderStore), [orderStore])

  const activeOrder = useMemo(() => {
    const id = workspace ? (orderStage ? routeOrderId : null) : orderStore?.activeOrderId
    if (!id || !orderStore?.ordersById?.[id]) {
      return null
    }
    const order = orderStore.ordersById[id]
    return !workspace || order.status === 'draft' ? order : null
  }, [orderStore, workspace, orderStage, routeOrderId])

  const reconciledCart = useMemo(
    () => reconcileOrderCart(activeOrder, menuItems),
    [activeOrder, menuItems],
  )

  const cartQuantitiesById = useMemo(() => {
    const map = Object.create(null)
    const items = activeOrder?.cart?.items || []
    for (const line of items) {
      map[line.itemId] = line.quantity
    }
    return map
  }, [activeOrder])

  const menuCountsByMenu = useMemo(() => {
    const map = {}
    for (const def of menuDefinitions) {
      map[def.id] = getMenuStats(menuItems, def.id)
    }
    return map
  }, [menuDefinitions, menuItems])

  const selectedMenuStats = menuCountsByMenu[selectedMenuId] || {
    totalCount: 0,
    availableCount: 0,
    unavailableCount: 0,
  }

  const workspaceDefault = defaultWorkspaceView(effectivePermissionAdapter)
  const returnAfterPlacement = workspace
    ? workspacePlacementView(effectivePermissionAdapter, standalone ? previewRole : actorRole)
    : W.SERVICE_SELECTION
  const staleSubmittedRoute = workspace && orderStage && routeOrderId &&
    Boolean(orderStore.ordersById?.[routeOrderId]?.submittedSnapshot)
  const effectiveActiveView = useMemo(() => {
    if (workspace) {
      if (!canOpenWorkspaceView(effectivePermissionAdapter, activeView)) return workspaceDefault
      if (orderStage && !activeOrder) return staleSubmittedRoute ? returnAfterPlacement : W.SERVICE_SELECTION
      return activeView
    }
    if (activeView === ORDERS_WORKSPACE_VIEWS.MANAGE) {
      return canManageMenu || canViewMenu
        ? ORDERS_WORKSPACE_VIEWS.MANAGE
        : ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION
    }
    if (activeView === ORDERS_WORKSPACE_VIEWS.BROWSE) {
      return (activeOrder && (canModifyOrders || canCreateOrders)) || canViewMenu
        ? ORDERS_WORKSPACE_VIEWS.BROWSE
        : ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION
    }
    if (activeView === ORDERS_WORKSPACE_VIEWS.REVIEW) {
      return activeOrder?.status === ORDER_STATUSES.DRAFT && (canModifyOrders || canConfirmOrders)
        ? ORDERS_WORKSPACE_VIEWS.REVIEW
        : ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION
    }
    if (activeView === ORDERS_WORKSPACE_VIEWS.ACTIVE_ORDERS) {
      return canViewOrders
        ? ORDERS_WORKSPACE_VIEWS.ACTIVE_ORDERS
        : ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION
    }
    if (activeView === ORDERS_WORKSPACE_VIEWS.KITCHEN) {
      return canViewKitchen ? activeView : ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION
    }
    if (activeView === ORDERS_WORKSPACE_VIEWS.HISTORY) {
      return canViewOrders
        ? ORDERS_WORKSPACE_VIEWS.HISTORY
        : ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION
    }
    return ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION
  }, [
    activeView,
    activeOrder,
    workspace,
    workspaceDefault,
    orderStage,
    staleSubmittedRoute,
    returnAfterPlacement,
    effectivePermissionAdapter,
    canManageMenu,
    canViewMenu,
    canViewOrders,
    canCreateOrders,
    canModifyOrders,
    canConfirmOrders,
    canViewKitchen,
  ])

  const isManageView = effectiveActiveView === ORDERS_WORKSPACE_VIEWS.MANAGE
  const isEntryView = effectiveActiveView === ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION
  const isBrowseView = effectiveActiveView === W.BROWSE || effectiveActiveView === W.MENU
  const isReviewView = effectiveActiveView === ORDERS_WORKSPACE_VIEWS.REVIEW
  const isActiveOrdersView = effectiveActiveView === ORDERS_WORKSPACE_VIEWS.ACTIVE_ORDERS
  const isKitchenView = effectiveActiveView === ORDERS_WORKSPACE_VIEWS.KITCHEN
  const isHistoryView = effectiveActiveView === ORDERS_WORKSPACE_VIEWS.HISTORY

  useEffect(() => {
    if (standalone && effectiveActiveView !== activeView) {
      writePreviewLocation(encodeWorkspaceLocation(effectiveActiveView), true)
    }
  }, [standalone, activeView, effectiveActiveView, previewLocation])

  useEffect(() => {
    if (!placementNotice || placementNotice.needsPaymentReview) return
    const timer = window.setTimeout(() => setPlacementNotice(null), 6500)
    return () => window.clearTimeout(timer)
  }, [placementNotice])

  useLayoutEffect(() => {
    permissionRef.current = effectivePermissionAdapter
    return () => { permissionRef.current = null }
  }, [effectivePermissionAdapter])

  useEffect(() => {
    let mounted = true
    void withOrdersWriteLock(() => {
      if (!mounted) return
      const latest = loadOrderSessionStore()
      if (!latest.ok) return
      const intents = reconcileBillingIntentsWithStore(latest.store)
      setBillingIntentsByKey(intents.intentsByKey)
      setBillingIntentError(intents.error)
    }).catch(() => {
      if (mounted) setBillingIntentError(ORDERS_WRITE_LOCK_ERROR)
    })
    return () => { mounted = false }
  }, [])

  const navigationKey = encodeWorkspaceLocation(effectiveActiveView, routeOrderId, tableFilter)
  const [previousNavigation, setPreviousNavigation] = useState(navigationKey)
  if (workspace && previousNavigation !== navigationKey) {
    setPreviousNavigation(navigationKey)
    setIsCartOpen(false)
    setIsMobileFiltersOpen(false)
    setIsServiceEditOpen(false)
    setDetailsDialogState(null)
    setActiveInspectionDialogState(null)
  }

  function setActiveView(view, orderId = [W.BROWSE, W.REVIEW].includes(view) ? activeOrder?.orderId ?? routeOrderId : null, replace = false) {
    if (workspace && !canOpenWorkspaceView(effectivePermissionAdapter, view)) return
    if (standalone) writePreviewLocation(encodeWorkspaceLocation(view, orderId), replace)
    else {
      setLocalView(view)
      setLocalOrderId(orderId ?? null)
      if (view !== W.TABLES) setLocalTableFilter(null)
    }
  }

  function handlePreviewRoleChange(role) {
    if (!Object.hasOwn(PREVIEW_STAFF, role) || role === previewRole) return
    try {
      window.sessionStorage.setItem(roleStorageKey, role)
    } catch {
      // A storage failure only affects restoring the chosen role on reload.
    }
    setPlacementNotice(null)
    setPreviewRole(role)
    setIsCartOpen(false)
    setIsServiceEditOpen(false)
    setDetailsDialogState(null)
    setActiveInspectionDialogState(null)
    setOpsError('')
    setOpsStatus('')
    const nextView = defaultWorkspaceView(createPreviewRolePermissions(role))
    writePreviewLocation(encodeWorkspaceLocation(nextView), true)
  }

  function backToWorkspaceView(view, orderId) {
    const location = encodeWorkspaceLocation(view, orderId)
    if (standalone && window.history.state?.ordersPrevious === location) {
      window.history.back()
      return
    }
    setActiveView(view, orderId, true)
  }

  const activeNav = workspaceNavView(effectiveActiveView, effectivePermissionAdapter)
  const workspaceHref = (view) => standalone ? previewPath(encodeWorkspaceLocation(view)) : '#'

  const categories = useMemo(
    () => extractMenuCategories(menuItems, selectedMenuId),
    [menuItems, selectedMenuId],
  )

  const effectiveCategories = useMemo(
    () =>
      selectedCategories.filter((catId) =>
        categories.some((cat) => cat.id === catId),
      ),
    [categories, selectedCategories],
  )

  const subcategories = useMemo(
    () => extractMenuSubcategories(menuItems, selectedMenuId, effectiveCategories),
    [menuItems, selectedMenuId, effectiveCategories],
  )

  const effectiveSubcategories = useMemo(() => {
    if (effectiveCategories.length === 0) {
      return []
    }
    const validKeys = new Set(
      subcategories.map((sub) => makeSubcategorySelectionKey(sub.categoryId, sub.id)),
    )
    return selectedSubcategories.filter((key) => validKeys.has(key))
  }, [effectiveCategories.length, subcategories, selectedSubcategories])

  const subcategoryIdsByCategory = useMemo(
    () => buildSubcategoryIdsByCategory(effectiveSubcategories, subcategories),
    [effectiveSubcategories, subcategories],
  )

  const groupedSubcategories = useMemo(
    () => groupSubcategoriesByCategory(subcategories),
    [subcategories],
  )

  const dietaryOptions = useMemo(
    () =>
      extractMenuDietaryOptions(menuItems, {
        menuId: selectedMenuId,
        categoryIds: effectiveCategories,
        subcategoryIdsByCategory,
      }),
    [menuItems, selectedMenuId, effectiveCategories, subcategoryIdsByCategory],
  )

  const effectiveDietary = useMemo(() => {
    if (dietaryFilter === 'all') {
      return 'all'
    }
    return dietaryOptions.some((opt) => opt.id === dietaryFilter)
      ? dietaryFilter
      : 'all'
  }, [dietaryOptions, dietaryFilter])

  const filteredItems = useMemo(
    () =>
      filterMenuItems(menuItems, {
        menuId: selectedMenuId,
        categoryIds: effectiveCategories,
        subcategoryIdsByCategory,
        query: searchQuery,
        dietary: effectiveDietary,
        availability: availabilityFilter,
      }),
    [
      menuItems,
      selectedMenuId,
      effectiveCategories,
      subcategoryIdsByCategory,
      searchQuery,
      effectiveDietary,
      availabilityFilter,
    ],
  )

  const groupedCategories = useMemo(
    () => groupMenuItemsByCategory(filteredItems, selectedMenuId),
    [filteredItems, selectedMenuId],
  )

  const hasActiveFilters =
    effectiveCategories.length > 0 ||
    effectiveSubcategories.length > 0 ||
    searchQuery.trim() !== '' ||
    effectiveDietary !== 'all' ||
    availabilityFilter !== 'all'

  const activeFilterCount =
    effectiveCategories.length +
    effectiveSubcategories.length +
    (effectiveDietary !== 'all' ? 1 : 0) +
    (availabilityFilter !== 'all' ? 1 : 0)

  const activeCategorySummary = useMemo(() => {
    if (effectiveCategories.length === 0) {
      return 'All Categories'
    }
    const names = effectiveCategories
      .map((id) => categories.find((cat) => cat.id === id)?.name)
      .filter(Boolean)
    return names.length > 0 ? names.join(', ') : 'All Categories'
  }, [categories, effectiveCategories])

  const activeSubcategorySummary = useMemo(() => {
    if (effectiveSubcategories.length === 0) {
      return ''
    }
    const nameByKey = new Map(
      subcategories.map((sub) => [
        makeSubcategorySelectionKey(sub.categoryId, sub.id),
        sub.name,
      ]),
    )
    return effectiveSubcategories
      .map((key) => nameByKey.get(key))
      .filter(Boolean)
      .join(', ')
  }, [subcategories, effectiveSubcategories])

  const detailsItem = useMemo(() => {
    if (!detailsDialogState?.itemId) {
      return null
    }
    return menuItems.find((m) => m.id === detailsDialogState.itemId) || detailsDialogState.fallbackItem || null
  }, [detailsDialogState, menuItems])

  function syncIncompatibleFilters(
    nextMenuId,
    nextCategoryIds,
    nextSubcategoryIdsByCategory,
  ) {
    const nextDietary = extractMenuDietaryOptions(menuItems, {
      menuId: nextMenuId,
      categoryIds: nextCategoryIds,
      subcategoryIdsByCategory: nextSubcategoryIdsByCategory,
    })
    if (dietaryFilter !== 'all' && !nextDietary.some((opt) => opt.id === dietaryFilter)) {
      setDietaryFilter('all')
    }
  }

  function handleSelectMenu(nextMenuId) {
    if (nextMenuId === selectedMenuId) {
      return
    }
    setSelectedMenuId(nextMenuId)
    saveSelectedBrowseMenuId(nextMenuId)
    setSelectedCategories([])
    setSelectedSubcategories([])
    syncIncompatibleFilters(nextMenuId, [], {})
  }

  function handleToggleCategory(categoryId) {
    const isAlreadySelected = effectiveCategories.includes(categoryId)
    const nextCategories = isAlreadySelected
      ? effectiveCategories.filter((id) => id !== categoryId)
      : [...effectiveCategories, categoryId]

    const nextSubs = extractMenuSubcategories(menuItems, selectedMenuId, nextCategories)
    const nextValidKeys = new Set(
      nextSubs.map((sub) => makeSubcategorySelectionKey(sub.categoryId, sub.id)),
    )
    const nextSubKeys = effectiveSubcategories.filter((key) => nextValidKeys.has(key))
    const nextSubsByCategory = buildSubcategoryIdsByCategory(nextSubKeys, nextSubs)

    setSelectedCategories(nextCategories)
    setSelectedSubcategories(nextSubKeys)
    syncIncompatibleFilters(selectedMenuId, nextCategories, nextSubsByCategory)
  }

  function handleSelectAllCategories() {
    setSelectedCategories([])
    setSelectedSubcategories([])
    syncIncompatibleFilters(selectedMenuId, [], {})
  }

  function handleQuickCategoryChange(event) {
    const categoryId = event.target.value
    const nextCategories = categoryId ? [categoryId] : []
    setSelectedCategories(nextCategories)
    setSelectedSubcategories([])
    syncIncompatibleFilters(selectedMenuId, nextCategories, {})
  }

  function handleToggleSubcategory(subcategoryId, categoryId) {
    const resolvedCategoryId =
      categoryId ||
      subcategories.find((sub) => sub.id === subcategoryId)?.categoryId ||
      ''
    const targetKey = makeSubcategorySelectionKey(resolvedCategoryId, subcategoryId)
    const isAlreadySelected = effectiveSubcategories.includes(targetKey)
    const nextSubKeys = isAlreadySelected
      ? effectiveSubcategories.filter((key) => key !== targetKey)
      : [...effectiveSubcategories, targetKey]
    const nextSubsByCategory = buildSubcategoryIdsByCategory(nextSubKeys, subcategories)

    setSelectedSubcategories(nextSubKeys)
    syncIncompatibleFilters(selectedMenuId, effectiveCategories, nextSubsByCategory)
  }

  function handleResetSubcategories() {
    setSelectedSubcategories([])
    syncIncompatibleFilters(selectedMenuId, effectiveCategories, {})
  }

  function handleResetFilters() {
    setSelectedCategories([])
    setSelectedSubcategories([])
    setSearchQuery('')
    setDietaryFilter('all')
    setAvailabilityFilter('all')
  }

  function handleSearchKeyDown(event) {
    if (event.key === 'Escape' && searchQuery) {
      event.preventDefault()
      setSearchQuery('')
    }
  }

  // Permission-guarded Menu Catalog CRUD handlers
  function handleCreateMenuItem(payload) {
    const perm = guardOrderPermission(
      effectivePermissionAdapter,
      ORDERS_PERMISSIONS.MANAGE_MENU,
      'create menu items',
    )
    if (!perm.ok) {
      return { ok: false, error: perm.error }
    }
    const result = createMenuItem(payload, menuItems, {
      permissionAdapter: effectivePermissionAdapter,
    })
    if (result.ok) {
      setMenuItems(result.items)
    }
    return result
  }

  function handleUpdateMenuItem(itemId, payload) {
    const perm = guardOrderPermission(
      effectivePermissionAdapter,
      ORDERS_PERMISSIONS.MANAGE_MENU,
      'update menu items',
    )
    if (!perm.ok) {
      return { ok: false, error: perm.error }
    }
    const result = updateMenuItem(itemId, payload, menuItems, {
      permissionAdapter: effectivePermissionAdapter,
    })
    if (result.ok) {
      setMenuItems(result.items)
    }
    return result
  }

  function handleToggleMenuItemAvailability(itemId) {
    const perm = guardOrderPermission(
      effectivePermissionAdapter,
      ORDERS_PERMISSIONS.MANAGE_MENU,
      'toggle menu item availability',
    )
    if (!perm.ok) {
      return { ok: false, error: perm.error }
    }
    const result = toggleMenuItemAvailability(itemId, undefined, menuItems, {
      permissionAdapter: effectivePermissionAdapter,
    })
    if (result.ok) {
      setMenuItems(result.items)
    }
    return result
  }

  function handleDeleteMenuItem(itemId) {
    const perm = guardOrderPermission(
      effectivePermissionAdapter,
      ORDERS_PERMISSIONS.MANAGE_MENU,
      'delete menu items',
    )
    if (!perm.ok) {
      return { ok: false, error: perm.error }
    }
    const result = deleteMenuItem(itemId, menuItems, {
      permissionAdapter: effectivePermissionAdapter,
    })
    if (result.ok) {
      setMenuItems(result.items)
    }
    return result
  }

  // Order & Session Entry Handlers
  function setOrderStore(store, epoch = orderStateRef.current.epoch) {
    const next = { store, epoch }
    orderStateRef.current = next
    setOrderState(next)
  }

  function runOrderAction(action, { rebase = false, recover = false, orderId, onError = setOpsError } = {}) {
    const fail = (error) => {
      onError(error)
      return { ok: false, error }
    }
    return withOrdersWriteLock(() => {
      if (permissionRef.current !== effectivePermissionAdapter) {
        return fail('Staff access changed. Review the order and try again.')
      }
      const latest = loadOrderSessionStore()
      const current = orderStateRef.current
      if (!latest.ok) {
        if (recover) return action(latest.store)
        setIsStoreCorrupted(latest.corrupted)
        setStoreError(latest.error)
        return fail(latest.error)
      }
      const changed = !sameOrderStoreSnapshot(latest.store, current.store)
      if (changed) {
        setOrderStore(latest.store, current.epoch + 1)
        setStoreWarning(latest.warning)
        const intents = loadBillingIntentStore()
        setBillingIntentsByKey(intents.store?.intentsByKey || {})
        setBillingIntentError(intents.error)
      }
      if (!rebase && (orderEpoch !== current.epoch ||
        (changed && (!orderId || !sameOrderRecord(latest.store, current.store, orderId))))) {
        return fail(STALE_ORDERS_ERROR)
      }
      return action(latest.store)
    }).catch(() => fail(ORDERS_WRITE_LOCK_ERROR))
  }

  function handleCreateOrder({ serviceType, detailsInput, tableSessionId }) {
    return runOrderAction(orderStore => {
      const result = createDraftOrder(orderStore, {
        requireExplicitTableSession: workspace,
        tableSessionId,
        serviceType,
        detailsInput,
        tableCatalog,
        roomCatalog,
        permissionAdapter: effectivePermissionAdapter,
      })
      if (result.ok) {
        setOrderStore(result.store)
        setEntryFieldErrors({})
        setEntrySubmitError('')
        setEntryConflictOrder(null)
        setCartError('')
        setCartWarning('')
        setIsStoreCorrupted(false)
        setActiveView(ORDERS_WORKSPACE_VIEWS.BROWSE, result.order.orderId)
      } else {
        setEntryFieldErrors(result.fieldErrors || {})
        setEntrySubmitError(result.error || '')
        setEntryConflictOrder(result.conflictOrder || null)
      }
      return result
    }, { rebase: true, onError: setEntrySubmitError })
  }

  function navigateTables(filter, id, returnToList = false) {
    if (standalone) {
      const location = encodeWorkspaceLocation(W.TABLES, id, filter)
      if (returnToList && window.history.state?.ordersPrevious === location) {
        window.history.back()
        return
      }
      writePreviewLocation(location, returnToList)
    } else {
      setLocalTableFilter(filter)
      setActiveView(W.TABLES, id)
    }
  }

  function handleTableStatus(tableId, status, guestCount) {
    return runOrderAction(orderStore => {
      const result = updatePreviewTableOccupancy(orderStore, tableCatalog, { tableId, status, guestCount },
        effectivePermissionAdapter)
      if (result.ok) setOrderStore(result.store)
      return result
    })
  }

  function handleAttachLegacyToNewOrder({ serviceType, detailsInput, tableSessionId }) {
    return runOrderAction(orderStore => {
      const legacy = inspectLegacyCart()
      if (legacy.status !== 'pending-recovery' || JSON.stringify(legacy.items) !== JSON.stringify(legacyCartState.items)) {
        setLegacyCartState(legacy)
        setEntrySubmitError(STALE_ORDERS_ERROR)
        return { ok: false, error: STALE_ORDERS_ERROR }
      }
      const result = attachLegacyCartToNewOrder(orderStore, {
        requireExplicitTableSession: workspace,
        tableSessionId,
        serviceType,
        detailsInput,
        legacyItems: legacy.items,
        tableCatalog,
        roomCatalog,
        permissionAdapter: effectivePermissionAdapter,
      })
      if (result.ok) {
        setOrderStore(result.store)
        setLegacyCartState(inspectLegacyCart())
        setEntryFieldErrors({})
        setEntrySubmitError('')
        setEntryConflictOrder(null)
        setCartError('')
        setCartWarning('')
        setActiveView(ORDERS_WORKSPACE_VIEWS.BROWSE, result.order.orderId)
      } else {
        setEntryFieldErrors(result.fieldErrors || {})
        setEntrySubmitError(result.error || '')
        setEntryConflictOrder(result.conflictOrder || null)
      }
      return result
    }, { onError: setEntrySubmitError })
  }

  function handleAttachLegacyToExistingDraft(targetOrderId) {
    return runOrderAction(orderStore => {
      const legacy = inspectLegacyCart()
      if (legacy.status !== 'pending-recovery' || JSON.stringify(legacy.items) !== JSON.stringify(legacyCartState.items)) {
        setLegacyCartState(legacy)
        return { ok: false, error: STALE_ORDERS_ERROR }
      }
      const result = attachLegacyCartToExistingDraft(
        orderStore,
        targetOrderId,
        legacy.items,
        { permissionAdapter: effectivePermissionAdapter },
      )
      if (result.ok) {
        const resumed = resumeDraftOrder(result.store, targetOrderId, {
          permissionAdapter: effectivePermissionAdapter,
        })
        setOrderStore(resumed.ok ? resumed.store : result.store)
        setLegacyCartState(inspectLegacyCart())
        setCartError('')
        setActiveView(ORDERS_WORKSPACE_VIEWS.BROWSE, targetOrderId)
      }
      return result
    })
  }

  function handleDiscardLegacyCart() {
    return runOrderAction(() => {
      const legacy = inspectLegacyCart()
      if (legacy.status !== legacyCartState.status ||
        JSON.stringify(legacy.items) !== JSON.stringify(legacyCartState.items)) {
        setLegacyCartState(legacy)
        return { ok: false, error: STALE_ORDERS_ERROR }
      }
      const result = discardLegacyCart({ permissionAdapter: effectivePermissionAdapter })
      if (result.ok) {
        setLegacyCartState(inspectLegacyCart())
      }
      return result
    })
  }

  function resumeStoredOrder(orderStore, orderId) {
    const result = resumeDraftOrder(orderStore, orderId, {
      permissionAdapter: effectivePermissionAdapter,
    })
    if (result.ok) {
      setOrderStore(result.store)
      setEntryFieldErrors({})
      setEntrySubmitError('')
      setEntryConflictOrder(null)
      setCartError('')
      setCartWarning('')
      setActiveInspectionDialogState(null)
      setActiveView(ORDERS_WORKSPACE_VIEWS.BROWSE, orderId)
    } else {
      setStoreError(result.error)
      setOpsError(result.error)
    }
    return result
  }

  function handleResumeDraft(orderId) {
    return runOrderAction((store) => resumeStoredOrder(store, orderId), { rebase: true })
  }

  function handleSwitchToEntry(expandNew = false) {
    if (!workspace) {
      void runOrderAction((latestStore) => {
        const cleared = clearActiveDraftSelection(latestStore)
        if (cleared.ok) setOrderStore(cleared.store)
        return cleared
      })
    }
    setReviewSubmitError('')
    setOpsError('')
    setOpsStatus('')
    setExpandNewOrderOnEntry(Boolean(expandNew))
    setActiveInspectionDialogState(null)
    setIsCartOpen(false)
    setActiveView(ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION)
  }

  function handleOpenNewOrderFromActiveOrders() {
    const perm = guardOrderPermission(
      effectivePermissionAdapter,
      ORDERS_PERMISSIONS.CREATE_ORDERS,
      'start a new order',
    )
    if (!perm.ok) {
      setOpsError(perm.error)
      return { ok: false, error: perm.error }
    }
    handleSwitchToEntry(true)
    return { ok: true, error: '' }
  }

  function handleOpenReviewOrder() {
    if (!activeOrder || (!canModifyOrders && !canConfirmOrders)) {
      return
    }
    setReviewSubmitError('')
    setIsCartOpen(false)
    setActiveView(ORDERS_WORKSPACE_VIEWS.REVIEW)
  }

  function handleUpdateOrderItemNote(itemId, kitchenNote) {
    return runOrderAction(orderStore => {
      if (!activeOrder) {
        return { ok: false, error: 'No order is open.' }
      }
      const result = updateOrderCartItemNote(
        orderStore,
        activeOrder.orderId,
        itemId,
        kitchenNote,
        { permissionAdapter: effectivePermissionAdapter },
      )
      if (result.ok) {
        setOrderStore(result.store)
        setReviewSubmitError('')
      } else {
        setReviewSubmitError(result.error)
      }
      return result
    }, { orderId: activeOrder?.orderId, onError: setReviewSubmitError })
  }

  function handleUpdateDraftInstructions(instructions) {
    return runOrderAction(orderStore => {
      if (!activeOrder) {
        return { ok: false, error: 'No order is open.' }
      }
      const result = updateDraftOrderInstructions(
        orderStore,
        activeOrder.orderId,
        instructions,
        { permissionAdapter: effectivePermissionAdapter },
      )
      if (result.ok) {
        setOrderStore(result.store)
        setReviewSubmitError('')
      } else {
        setReviewSubmitError(result.error)
      }
      return result
    }, { orderId: activeOrder?.orderId, onError: setReviewSubmitError })
  }

  function handleConfirmOrderToKitchen({ generalInstructions, idempotencyKey, payNow }) {
    return runOrderAction(orderStore => {
      if (!activeOrder) return { ok: false }

      const result = confirmDraftOrderToKitchen(orderStore, activeOrder.orderId, {
        catalogItems: menuItems,
        idempotencyKey,
        generalInstructions,
        permissionAdapter: effectivePermissionAdapter,
      })
      if (!result.ok) {
        setReviewSubmitError(result.error)
        if (result.duplicatePrevented) setOrderStore(orderStore)
        return result
      }

      let nextStore = result.store
      const takeawayToken = result.order.serviceDetails?.takeawayToken
      const orderNotice = takeawayToken ? `Order placed. Pickup ${takeawayToken}.` : 'Order placed.'
      let paymentNotice = ''
      let needsPaymentReview = false
      if (payNow && !result.idempotentReplay) {
        const payment = payForPlacedTakeaway(nextStore, result.order, effectiveBillingAdapter, effectivePermissionAdapter)
        nextStore = payment.store
        needsPaymentReview = !payment.ok
        paymentNotice = payment.ok
          ? (effectiveBillingAdapter.isMock ? ' Preview payment recorded.' : ' Payment confirmed.')
          : ' Payment could not be confirmed. Check the order in Orders.'
        const intents = reconcileBillingIntentsWithStore(nextStore)
        if (intents.ok) setBillingIntentsByKey(intents.intentsByKey)
        setBillingIntentError(intents.ok ? '' : intents.error)
      }
      setOrderStore(nextStore)
      setReviewSubmitError('')
      setCartError('')
      setCartWarning('')
      setPlacementNotice({ text: orderNotice + paymentNotice, needsPaymentReview })
      setActiveView(returnAfterPlacement, null, true)
      return result
    }, { onError: setReviewSubmitError })
  }

  function handleStartOrderInSession(sessionId) {
    return runOrderAction(orderStore => {
      const result = createNewOrderInSession(orderStore, sessionId, {
        permissionAdapter: effectivePermissionAdapter,
      })
      if (result.ok) {
        setOrderStore(result.store)
        setReviewSubmitError('')
        setOpsError('')
        setOpsStatus('')
        setCartError('')
        setCartWarning('')
        setActiveInspectionDialogState(null)
        setActiveView(ORDERS_WORKSPACE_VIEWS.BROWSE, result.order.orderId)
      } else if (result.conflictOrder) {
        resumeStoredOrder(orderStore, result.conflictOrder.orderId)
      } else {
        setOpsError(result.error)
      }
      return result
    })
  }

  function cancelStoredOrder(orderStore, orderIdOrPayload, maybeOptions = {}) {
    const isPayloadObj =
      orderIdOrPayload !== null && typeof orderIdOrPayload === 'object'
    const orderId = isPayloadObj ? orderIdOrPayload.orderId : orderIdOrPayload
    const opts = isPayloadObj ? orderIdOrPayload : maybeOptions
    const result = cancelOrder(orderStore, orderId, {
      reason: opts?.reason,
      actorRef: effectivePermissionAdapter?.actorRef || '',
      expectedStatus: opts?.expectedStatus,
      expectedKotStatus: opts?.expectedKotStatus,
      expectedUpdatedAt: opts?.expectedUpdatedAt,
      expectedServiceRevision: opts?.expectedServiceRevision,
      permissionAdapter: effectivePermissionAdapter,
    })
    if (result.ok) {
      setOrderStore(result.store)
      setOpsError('')
      const isDraftDiscard = result.order?.cancellationType === 'draft-discard'
      setOpsStatus(
        isDraftDiscard
          ? `Order ${formatStaffOrderNumber(result.order.orderNumber)} discarded.`
          : `${formatStaffOrderNumber(result.order.orderNumber)} cancelled.${result.warning ? ` ${result.warning}` : ''}`,
      )
    } else {
      setOpsError(result.error)
    }
    return result
  }

  function handleCancelOrder(orderIdOrPayload, options) {
    return runOrderAction((store) => cancelStoredOrder(store, orderIdOrPayload, options))
  }

  function handleDiscardCartOrder(payload) {
    return runOrderAction(orderStore => {
      const result = cancelStoredOrder(orderStore, payload)
      if (result.ok) {
        setIsCartOpen(false)
        setActiveView(ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION, undefined, true)
      }
      return result
    })
  }

  function handleAdvanceKotStatus(kotId, nextStatus) {
    return runOrderAction(orderStore => {
      const result = advanceKotStatus(orderStore, kotId, nextStatus, {
        permissionAdapter: effectivePermissionAdapter,
        scopedOnly: workspace,
      })
      if (result.ok) {
        setOrderStore(result.store)
        setOpsError('')
      } else {
        setOpsError(result.error)
      }
      return result
    })
  }

  function handleDeclineOrder(kotId) {
    return runOrderAction(orderStore => {
      const result = declineKitchenOrder(orderStore, kotId, { permissionAdapter: effectivePermissionAdapter })
      if (result.ok) setOrderStore(result.store)
      setOpsError(result.error)
      return result
    })
  }

  function handleAmendOrderService(amendParams) {
    return runOrderAction(orderStore => {
      const result = amendConfirmedOrderService(orderStore, {
        ...amendParams,
        tableCatalog,
        roomCatalog,
        permissionAdapter: effectivePermissionAdapter,
      })
      if (result.ok) {
        setOrderStore(result.store)
        setOpsError('')
        setOpsStatus(`Updated service for ${formatStaffOrderNumber(result.order?.orderNumber) || 'order'}.`)
      } else {
        setOpsError(result.error)
      }
      return result
    })
  }

  function handleRequestBilling({ sessionId, orderIds, intentKey }) {
    return runOrderAction(orderStore => {
      const lockKey = `bill:${sessionId || ''}`
      if (inFlightBillingTargetsRef.current.has(lockKey)) {
        return {
          ok: false,
          inFlightBlocked: true,
          store: orderStore,
          bill: null,
          error: 'Billing request is already in progress for this session.',
        }
      }
      inFlightBillingTargetsRef.current.add(lockKey)
      let result
      try {
        result = executeBillingIntent(orderStore, {
          sessionId,
          orderIds,
          intentKey,
          billingAdapter: effectiveBillingAdapter,
          permissionAdapter: effectivePermissionAdapter,
        })
      } finally {
        inFlightBillingTargetsRef.current.delete(lockKey)
      }

      const nextStore = result.ok ? result.store : orderStore
      const reconciledIntents = reconcileBillingIntentsWithStore(nextStore)
      if (reconciledIntents.ok) {
        setBillingIntentsByKey(reconciledIntents.intentsByKey)
        setBillingIntentError('')
      } else {
        setBillingIntentError(reconciledIntents.error)
      }

      if (result.ok) {
        setOrderStore(result.store)
        setOpsError('')
        setOpsStatus('Bill generated successfully.')
      } else {
        setOpsStatus('')
        setOpsError(result.error)
      }
      return result
    })
  }

  function handleSettleBill(billId, intentKey, settlementMethod) {
    return runOrderAction(orderStore => {
      const lockKey = `settle:${billId || ''}`
      if (inFlightBillingTargetsRef.current.has(lockKey)) {
        return {
          ok: false,
          inFlightBlocked: true,
          store: orderStore,
          bill: orderStore?.billsById?.[billId] || null,
          error: 'Settlement request is already in progress for this bill.',
        }
      }
      inFlightBillingTargetsRef.current.add(lockKey)
      let result
      try {
        result = executeSettlementIntent(orderStore, {
          billId,
          intentKey,
          settlementMethod,
          billingAdapter: effectiveBillingAdapter,
          permissionAdapter: effectivePermissionAdapter,
        })
      } finally {
        inFlightBillingTargetsRef.current.delete(lockKey)
      }

      const nextStore = result.ok ? result.store : orderStore
      const reconciledIntents = reconcileBillingIntentsWithStore(nextStore)
      if (reconciledIntents.ok) {
        setBillingIntentsByKey(reconciledIntents.intentsByKey)
        setBillingIntentError('')
      } else {
        setBillingIntentError(reconciledIntents.error)
      }

      if (result.ok) {
        setOrderStore(result.store)
        setOpsError('')
        setOpsStatus(settlementMethod === 'room-charge' ? 'Charge posted to room.' : 'Payment confirmed.')
      } else {
        setOpsStatus('')
        setOpsError(result.error)
      }
      return result
    })
  }

  function handleCloseSession(sessionId) {
    return runOrderAction(orderStore => {
      const result = closeServiceSession(orderStore, sessionId, {
        permissionAdapter: effectivePermissionAdapter,
      })
      if (result.ok) {
        setOrderStore(result.store)
        setOpsError('')
        setOpsStatus('Service session closed.')
      } else {
        setOpsError(result.error)
      }
      return result
    })
  }

  function handleResetCorruptedStore({ confirmed = false } = {}) {
    return runOrderAction(() => {
      const reset = resetOrderSessionStore({
        permissionAdapter: effectivePermissionAdapter,
        confirmed: Boolean(confirmed),
      })
      if (reset.ok) {
        setOrderStore(reset.store)
        const reconciledIntents = reconcileBillingIntentsWithStore(reset.store)
        if (reconciledIntents.ok) {
          setBillingIntentsByKey(reconciledIntents.intentsByKey)
          setBillingIntentError('')
        } else {
          setBillingIntentsByKey(reconciledIntents.intentsByKey || {})
          setBillingIntentError(reconciledIntents.error)
        }
        setStoreError('')
        setStoreWarning('')
        setIsStoreCorrupted(false)
        setActiveView(ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION)
      } else {
        setStoreError(reset.error)
      }
      return reset
    }, { recover: true, onError: setStoreError })
  }

  function handleOpenServiceEdit() {
    if (!activeOrder || !canModifyOrders) {
      return
    }
    setEditFieldErrors({})
    setEditSubmitError('')
    setEditConflictOrder(null)
    setIsServiceEditOpen(true)
  }

  function handleSaveServiceEdit({ serviceType, detailsInput }) {
    return runOrderAction(orderStore => {
      if (!activeOrder) {
        return { ok: false, error: 'No order is open.' }
      }
      const result = updateDraftOrderService(orderStore, activeOrder.orderId, {
        requireExplicitTableSession: workspace,
        serviceType,
        detailsInput,
        tableCatalog,
        roomCatalog,
        permissionAdapter: effectivePermissionAdapter,
      })
      if (result.ok) {
        setOrderStore(result.store)
        setEditFieldErrors({})
        setEditSubmitError('')
        setEditConflictOrder(null)
        setIsServiceEditOpen(false)
      } else {
        setEditFieldErrors(result.fieldErrors || {})
        setEditSubmitError(result.error || '')
        setEditConflictOrder(result.conflictOrder || null)
      }
      return result
    }, { onError: setEditSubmitError })
  }

  // Order-scoped Cart Handlers
  function handleAddToCart(item) {
    return runOrderAction(orderStore => {
      if (!activeOrder) {
        setCartError('Select or start an order before adding items.')
        return { ok: false, error: 'No order is open.' }
      }
      const result = addItemToOrderCart(orderStore, activeOrder.orderId, item, 1, {
        permissionAdapter: effectivePermissionAdapter,
      })
      if (result.ok) {
        setOrderStore(result.store)
        setCartError('')
        setCartWarning('')
        onSelectItem?.(item)
      } else {
        setCartError(result.error)
      }
      return result
    }, { orderId: activeOrder?.orderId, onError: setCartError })
  }

  function handleIncrementCartItem(itemOrId) {
    return runOrderAction(orderStore => {
      if (!activeOrder) {
        return { ok: false, error: 'No order is open.' }
      }
      const targetId = typeof itemOrId === 'string' ? itemOrId : itemOrId?.id
      const result = incrementOrderCartItem(orderStore, activeOrder.orderId, targetId, {
        catalogItems: menuItems,
        permissionAdapter: effectivePermissionAdapter,
      })
      if (result.ok) {
        setOrderStore(result.store)
        setCartError('')
      } else {
        setCartError(result.error)
      }
      return result
    }, { orderId: activeOrder?.orderId, onError: setCartError })
  }

  function handleDecrementCartItem(itemOrId) {
    return runOrderAction(orderStore => {
      if (!activeOrder) {
        return { ok: false, error: 'No order is open.' }
      }
      const targetId = typeof itemOrId === 'string' ? itemOrId : itemOrId?.id
      const result = decrementOrderCartItem(orderStore, activeOrder.orderId, targetId, {
        permissionAdapter: effectivePermissionAdapter,
      })
      if (result.ok) {
        setOrderStore(result.store)
        setCartError('')
      } else {
        setCartError(result.error)
      }
      return result
    }, { orderId: activeOrder?.orderId, onError: setCartError })
  }

  function handleRemoveCartItem(itemId) {
    return runOrderAction(orderStore => {
      if (!activeOrder) {
        return { ok: false, error: 'No order is open.' }
      }
      const result = removeOrderCartItem(orderStore, activeOrder.orderId, itemId, {
        permissionAdapter: effectivePermissionAdapter,
      })
      if (result.ok) {
        setOrderStore(result.store)
        setCartError('')
      } else {
        setCartError(result.error)
      }
      return result
    }, { orderId: activeOrder?.orderId, onError: setCartError })
  }

  function handleClearCart() {
    return runOrderAction(orderStore => {
      if (!activeOrder) {
        return { ok: false, error: 'No order is open.' }
      }
      const result = clearOrderCart(orderStore, activeOrder.orderId, {
        permissionAdapter: effectivePermissionAdapter,
      })
      if (result.ok) {
        setOrderStore(result.store)
        setCartError('')
        setCartWarning('')
      } else {
        setCartError(result.error)
      }
      return result
    }, { orderId: activeOrder?.orderId, onError: setCartError })
  }

  function handleRemoveUnavailableCartItems() {
    return runOrderAction(orderStore => {
      if (!activeOrder) {
        return { ok: false, error: 'No order is open.' }
      }
      const result = removeUnavailableOrderCartItems(
        orderStore,
        activeOrder.orderId,
        menuItems,
        { permissionAdapter: effectivePermissionAdapter },
      )
      if (result.ok) {
        setOrderStore(result.store)
        setCartError('')
      } else {
        setCartError(result.error)
      }
      return result
    }, { orderId: activeOrder?.orderId, onError: setCartError })
  }

  function handleAcknowledgeCartChanges() {
    return runOrderAction(orderStore => {
      if (!activeOrder) {
        return { ok: false, error: 'No order is open.' }
      }
      const result = acknowledgeOrderCartChanges(
        orderStore,
        activeOrder.orderId,
        menuItems,
        { permissionAdapter: effectivePermissionAdapter },
      )
      if (result.ok) {
        setOrderStore(result.store)
        setCartError('')
      } else {
        setCartError(result.error)
      }
      return result
    }, { orderId: activeOrder?.orderId, onError: setCartError })
  }

  function handleOpenCartFromFloating(triggerEl) {
    drawerTriggerKindRef.current = 'floating'
    customDrawerTriggerRef.current = triggerEl || null
    setIsCartOpen(true)
  }

  function handleOpenCartFromAlert(triggerEl) {
    drawerTriggerKindRef.current = 'alert'
    customDrawerTriggerRef.current = triggerEl || null
    setIsCartOpen(true)
  }

  const handleCloseCart = useCallback(() => {
    setIsCartOpen(false)
  }, [])

  const getCartReturnFocusTarget = useCallback(() => {
    const fallback = viewCartBtnRef.current || browseTabRef.current || manageTabRef.current
    const trigger =
      drawerTriggerKindRef.current === 'alert'
        ? alertOpenCartBtnRef.current
        : drawerTriggerKindRef.current === 'floating'
          ? viewCartBtnRef.current
          : customDrawerTriggerRef.current
    return resolveDrawerReturnFocus({
      triggerElement: trigger,
      fallbackElement: fallback,
    })
  }, [])

  const [inspectionTrigger, setInspectionTrigger] = useState(null)
  const inspectionRoute = isActiveOrdersView || isHistoryView
  const isTableInspection = effectiveActiveView === W.TABLES && canViewOrders &&
    activeInspectionDialogState?.tableId === routeOrderId
  const previewOccupancy = runtimeMode === ORDERS_RUNTIME_MODES.PREVIEW && !isStoreCorrupted
  const workspaceTables = [W.DASHBOARD, W.TABLES].includes(effectiveActiveView) &&
    hasOrderPermission(effectivePermissionAdapter, ORDERS_PERMISSIONS.VIEW_TABLES)
    ? selectWorkspaceTables(tableCatalog, orderStore, { showSessions: canViewOrders, previewOccupancy })
    : []
  const selectedTable = isTableInspection ? workspaceTables.find(({ id }) => id === routeOrderId) : null

  const routedSessionId = routeOrderId?.startsWith('session:') ? routeOrderId.slice(8) : null
  const routedInspection = routedSessionId
    ? { mode: 'session', sessionId: routedSessionId, returnFocusEl: inspectionTrigger }
    : { mode: 'order', orderId: routeOrderId, returnFocusEl: inspectionTrigger }
  const effectiveInspectionDialogState = inspectionRoute
    ? (activeInspectionDialogState?.tableId ? null : activeInspectionDialogState) ||
      (workspace && routeOrderId ? routedInspection : null)
    : isTableInspection ? activeInspectionDialogState : null
  const isActiveInspectionOpen = Boolean(
    effectiveInspectionDialogState &&
      (effectiveInspectionDialogState.orderId || effectiveInspectionDialogState.sessionId),
  )

  function handleCloseActiveInspectionDialog() {
    setActiveInspectionDialogState(null)
    if (workspace && routeOrderId && inspectionRoute) backToWorkspaceView(effectiveActiveView)
  }

  function inspectWorkspaceOrder(orderId, triggerEl = inspectionTrigger) {
    setInspectionTrigger(triggerEl)
    setOpsError('')
    setOpsStatus('')
    setActiveInspectionDialogState(null)
    setActiveView(effectiveActiveView, orderId)
  }

  function renderOrderActions({ order, kot, bill, session }) {
    if (!order || isStoreCorrupted) return null
    const declined = kot?.status === KOT_STATUSES.DECLINED
    const canFulfill = kot?.status === KOT_STATUSES.READY &&
      [ORDER_STATUSES.OPEN, ORDER_STATUSES.BILLED].includes(order.status) &&
      hasOrderPermission(effectivePermissionAdapter, ORDERS_PERMISSIONS.FULFILL_ORDERS)
    const roomCharge = canSettleBilling && bill?.serviceType === SERVICE_TYPES.ROOM_SERVICE &&
      effectiveBillingAdapter.supportsRoomCharge
    const settleIntent = Object.values(billingIntentsByKey).find((intent) =>
      intent.billId === bill?.billId && intent.kind === 'settle' &&
      (intent.status === 'pending' || intent.status === 'uncertain'))
    const settleButton = (method, label) => (
      <button type="button" className="orders-btn orders-btn--secondary orders-btn--sm"
        disabled={Boolean(billingIntentError) || !effectiveBillingAdapter.isConnected}
        onClick={() => handleSettleBill(bill.billId, settleIntent?.intentKey, method)}>{label}</button>
    )
    const billIntent = Object.values(billingIntentsByKey).find((intent) =>
      intent.kind === 'bill' && intent.orderIds.includes(order.orderId) &&
      (intent.status === 'pending' || intent.status === 'uncertain'))
    return (
      <div className="orders-row-actions">
        {declined && bill && <p role="status">Payment requires reconciliation.</p>}
        {canFulfill && (
          <button type="button" className="orders-btn orders-btn--primary orders-btn--sm"
            onClick={() => handleAdvanceKotStatus(kot.kotId, KOT_STATUSES.FULFILLED)}>
            {order.serviceType === SERVICE_TYPES.ROOM_SERVICE ? 'Mark Delivered' :
              order.serviceType === SERVICE_TYPES.TAKEAWAY || order.fulfillment?.routing === 'takeaway' ? 'Mark Collected' : 'Mark Served'}
          </button>
        )}
        {!declined && order.status === ORDER_STATUSES.OPEN && !bill && canRequestBilling && (
          <button type="button" className="orders-btn orders-btn--secondary orders-btn--sm"
            disabled={Boolean(billingIntentError) || !effectiveBillingAdapter.isConnected}
            onClick={() => handleRequestBilling({
              sessionId: session?.sessionId,
              orderIds: billIntent?.orderIds || (order.serviceType === SERVICE_TYPES.DINE_IN ? undefined : [order.orderId]),
              intentKey: billIntent?.intentKey,
            })}>{billIntent ? 'Retry Bill' : 'Generate Bill'}</button>
        )}
        {!declined && bill && bill.status !== BILL_STATUSES.SETTLED && canSettleBilling &&
          (settleIntent
            ? settleButton(settleIntent.settlementPayload?.settlementMethod || 'payment', 'Retry Settlement')
            : <>{settleButton('payment', 'Confirm Payment')}
              {roomCharge && settleButton('room-charge', 'Charge to Room')}</>)}
      </div>
    )
  }

  function inspectTableSession(sessionId, returnFocusEl) {
    setOpsError('')
    setOpsStatus('')
    setActiveInspectionDialogState({ mode: 'session', sessionId, tableId: routeOrderId, returnFocusEl })
  }

  const hasAnyModalOpen =
    Boolean(isCartOpen && isBrowseView && !isWideDesktop) ||
    isServiceEditOpen ||
    Boolean(detailsItem) ||
    isActiveInspectionOpen

  const activeServiceSummary = activeOrder ? staffServiceSummary(activeOrder) : ''

  const serviceEntry = (
          <ServiceEntryView
            key={workspace ? 'workspace-entry' : expandNewOrderOnEntry ? 'entry-expanded' : 'entry-overview'}
            workspaceMode={workspace}
            orderStore={orderStore}
            draftOrders={draftOrders}
            menuItems={menuItems}
            tableCatalog={tableCatalog}
            roomCatalog={roomCatalog}
            legacyCartState={legacyCartState}
            permissionAdapter={effectivePermissionAdapter}
            canManageOrders={canManageOrders}
            canManageMenu={canManageMenu}
            canViewMenu={canViewMenu}
            canViewOrders={canViewOrders}
            canCreateOrders={canCreateOrders}
            canModifyOrders={canModifyOrders}
            canCancelOrders={canCancelOrders}
            canRecoverStorage={canRecoverStorage}
            canViewKitchen={canViewKitchen}
            permissionNotice={effectivePermissionAdapter.notice}
            isFailClosed={effectivePermissionAdapter.isFailClosed}
            isStoreCorrupted={isStoreCorrupted}
            storeError={storeError}
            storeWarning={storeWarning}
            formFieldErrors={entryFieldErrors}
            formSubmitError={entrySubmitError}
            formConflictOrder={entryConflictOrder}
            initialExpandedNewOrder={expandNewOrderOnEntry}
            onCreateOrder={handleCreateOrder}
            onResumeDraft={handleResumeDraft}
            onAttachLegacyToNewOrder={handleAttachLegacyToNewOrder}
            onAttachLegacyToExistingDraft={handleAttachLegacyToExistingDraft}
            onDiscardLegacyCart={handleDiscardLegacyCart}
            onResetCorruptedStore={handleResetCorruptedStore}
            onOpenManageMenu={() => {
              if (!canManageMenu && !canViewMenu) {
                setStoreError(
                  'Permission denied: orders.menu.view or orders.menu.manage capability is required.',
                )
                return
              }
              setExpandNewOrderOnEntry(false)
              setActiveView(ORDERS_WORKSPACE_VIEWS.MANAGE)
            }}
            onOpenActiveOrders={() => {
              const perm = guardOrderPermission(
                effectivePermissionAdapter,
                ORDERS_PERMISSIONS.VIEW_ORDERS,
                'view active orders',
              )
              if (!perm.ok) {
                setStoreError(perm.error)
                return
              }
              setOpsError('')
              setOpsStatus('')
              setActiveInspectionDialogState(null)
              setExpandNewOrderOnEntry(false)
              setActiveView(ORDERS_WORKSPACE_VIEWS.ACTIVE_ORDERS)
            }}
            onOpenKitchenOrders={() => {
              const perm = guardOrderPermission(
                effectivePermissionAdapter,
                ORDERS_PERMISSIONS.VIEW_KITCHEN,
                'view kitchen orders',
              )
              if (!perm.ok) {
                setStoreError(perm.error)
                return
              }
              setOpsError('')
              setOpsStatus('')
              setExpandNewOrderOnEntry(false)
              setActiveView(ORDERS_WORKSPACE_VIEWS.KITCHEN)
            }}
            onOpenOrderHistory={() => {
              const perm = guardOrderPermission(
                effectivePermissionAdapter,
                ORDERS_PERMISSIONS.VIEW_ORDERS,
                'view order history',
              )
              if (!perm.ok) {
                setStoreError(perm.error)
                return
              }
              setOpsError('')
              setOpsStatus('')
              setActiveInspectionDialogState(null)
              setExpandNewOrderOnEntry(false)
              setActiveView(ORDERS_WORKSPACE_VIEWS.HISTORY)
            }}
            onClearFormErrors={() => {
              setEntryFieldErrors((errors) => Object.keys(errors).length ? {} : errors)
              setEntrySubmitError('')
              setEntryConflictOrder(null)
            }}
            onDismissStoreError={() => setStoreError('')}
            onDismissStoreWarning={() => setStoreWarning('')}
            headingRef={entryHeadingRef}
          />
  )

  return (
    <main
      className={`orders-page${workspace ? ' orders-shell' : ''}${isBrowseView && activeOrder && !isWideDesktop ? ' orders-page--mobile-bar' : ''}`}
      aria-labelledby={workspace ? undefined : 'orders-pos-heading'}
      aria-label={workspace ? 'Restaurant and Café POS' : undefined}
    >
      <div
        className="orders-page__backdrop-scope"
        aria-hidden={hasAnyModalOpen || undefined}
        inert={hasAnyModalOpen}
      >
        {workspace && (
          <OrdersSidebar adapter={effectivePermissionAdapter} activeNav={activeNav}
            navigate={setActiveView} hrefFor={workspaceHref}
            actorRole={standalone ? `Demo ${PREVIEW_STAFF[previewRole].role}` : actorRole} />
        )}
        <div className={workspace ? 'orders-shell-main' : undefined}>
        {workspace ? (
          <>
            <OrdersWorkspaceHeader activeNav={activeNav} activeView={effectiveActiveView} role={previewRole}
              onRoleChange={standalone ? handlePreviewRoleChange : undefined} />
            {(effectiveActiveView === W.MENU || isManageView || isBrowseView) && (
              <div className="orders-shell-page-heading">
                <h1>{activeOrder ? 'Add Items' : 'Menu'}</h1>
                {activeOrder ? (
                  <div className="orders-shell-order-context">
                    <button type="button" className="orders-btn orders-btn--secondary" onClick={() => backToWorkspaceView(W.SERVICE_SELECTION)}>
                      Back to New Order
                    </button>
                    <button type="button" className="orders-btn orders-btn--secondary" onClick={handleOpenServiceEdit} disabled={!canModifyOrders}>
                      {activeServiceSummary}
                    </button>
                  </div>
                ) : canManageMenu && (
                  <button ref={manageTabRef} type="button" className="orders-btn orders-btn--secondary"
                    onClick={() => isManageView ? backToWorkspaceView(W.MENU) : setActiveView(W.MANAGE)}>
                    {isManageView ? 'Cancel' : 'Manage Menu'}
                  </button>
                )}
              </div>
            )}
            {activeNav === W.ACTIVE_ORDERS && (
              <nav className="orders-shell-subnav" aria-label="Orders sections">
                {[
                  [W.ACTIVE_ORDERS, 'Active Orders'],
                  [W.HISTORY, 'Order History'],
                  [W.KITCHEN, 'Kitchen Orders'],
                ].filter(([view]) => canOpenWorkspaceView(effectivePermissionAdapter, view))
                  .map(([view, label]) => (
                    <WorkspaceLink key={view} view={view} navigate={setActiveView} hrefFor={workspaceHref}
                      aria-current={effectiveActiveView === view ? 'page' : undefined}>{label}</WorkspaceLink>
                  ))}
              </nav>
            )}
          </>
        ) : (
        <header className="orders-pos-header">
          <div className="orders-pos-header__left">
            <span className="orders-pos-header__brand">
              <CrestIcon size={15} />
              <h1 id="orders-pos-heading" className="orders-pos-header__title">
                HRC POS
              </h1>
            </span>

            {activeOrder && (isBrowseView || isReviewView) && (
              <div className="orders-pos-header__order-context">
                <button
                  type="button"
                  className="orders-pos-header__service-btn"
                  aria-label={`Edit service details: ${activeServiceSummary}`}
                  disabled={!canModifyOrders}
                  onClick={handleOpenServiceEdit}
                >
                  <span>{activeServiceSummary}</span>
                  <EditIcon size={12} />
                </button>

                <button
                  type="button"
                  className="orders-pos-header__switch-btn"
                  onClick={() => handleSwitchToEntry(false)}
                >
                  Overview
                </button>
              </div>
            )}
          </div>

          <div className="orders-pos-header__right">
            <span
              className={`orders-pos-header__perm-badge${
                effectivePermissionAdapter.isFailClosed
                  ? ' orders-pos-header__perm-badge--locked'
                  : effectivePermissionAdapter.isDemo
                    ? ' orders-pos-header__perm-badge--demo'
                    : ''
              }`}
              title={effectivePermissionAdapter.notice}
            >
              {effectivePermissionAdapter.actorLabel}
            </span>
          </div>
        </header>
        )}

        {isBrowseView && (
          <section className="orders-menu-switch-section" aria-label="Switch dining menu">
            <div
              className="orders-menu-switch"
              role="group"
              aria-label="Select Restaurant or Café menu"
            >
              {menuDefinitions.map((menu) => {
                const isActive = menu.id === selectedMenuId
                return (
                  <button
                    key={menu.id}
                    type="button"
                    className={`orders-menu-switch__btn${
                      isActive ? ' orders-menu-switch__btn--active' : ''
                    }`}
                    aria-label={menu.label || menu.name}
                    aria-pressed={isActive}
                    onClick={() => handleSelectMenu(menu.id)}
                  >
                    <span className="orders-menu-switch__title">
                      <span className="orders-menu-switch__title-full">
                        {menu.label || menu.name}
                      </span>
                      <span className="orders-menu-switch__title-compact" aria-hidden="true">
                        {menu.name || menu.label}
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          </section>
        )}

        {!workspace && (canManageMenu || canViewMenu) && (isBrowseView || isManageView) && (
          <nav className="orders-view-bar" aria-label="Orders workspace mode">
            <div className="orders-view-bar__tabs" role="tablist" aria-label="Workspace views">
              {activeOrder && (canModifyOrders || canCreateOrders) ? (
                <button
                  ref={browseTabRef}
                  type="button"
                  role="tab"
                  id="orders-tab-browse"
                  aria-selected={isBrowseView}
                  className={`orders-view-bar__tab${
                    isBrowseView ? ' orders-view-bar__tab--active' : ''
                  }`}
                  onClick={() => setActiveView(ORDERS_WORKSPACE_VIEWS.BROWSE)}
                >
                  Browse Menu
                </button>
              ) : canViewMenu ? (
                <button
                  ref={browseTabRef}
                  type="button"
                  role="tab"
                  id="orders-tab-browse"
                  aria-selected={isBrowseView}
                  className={`orders-view-bar__tab${
                    isBrowseView ? ' orders-view-bar__tab--active' : ''
                  }`}
                  onClick={() => setActiveView(ORDERS_WORKSPACE_VIEWS.BROWSE)}
                >
                  Browse Menu
                </button>
              ) : (
                <button
                  ref={browseTabRef}
                  type="button"
                  role="tab"
                  id="orders-tab-entry"
                  aria-selected={false}
                  className="orders-view-bar__tab"
                  onClick={() => setActiveView(ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION)}
                >
                  Order Entry
                </button>
              )}
              <button
                ref={manageTabRef}
                type="button"
                role="tab"
                id="orders-tab-manage"
                aria-selected={isManageView}
                className={`orders-view-bar__tab${
                  isManageView ? ' orders-view-bar__tab--active' : ''
                }`}
                onClick={() => setActiveView(ORDERS_WORKSPACE_VIEWS.MANAGE)}
              >
                {canManageMenu
                  ? `Manage Menu (${menuItems.length})`
                  : `View Menu (${menuItems.length})`}
              </button>
            </div>
          </nav>
        )}

        {placementNotice && (
          <div className={`orders-cart-alert orders-placement-notice ${placementNotice.needsPaymentReview
            ? 'orders-cart-alert--warning' : 'orders-cart-alert--success'}`} role="status">
            <p>{placementNotice.text}</p>
            <button type="button" className="orders-manage-alert__dismiss"
              onClick={() => setPlacementNotice(null)} aria-label="Dismiss order notification">
              Dismiss
            </button>
          </div>
        )}

        {cartError && isBrowseView && !isCartOpen && !isWideDesktop && (
          <div className="orders-cart-inline-alert" role="alert">
            <span>{cartError}</span>
            <div className="orders-cart-inline-alert__actions">
              <button
                ref={alertOpenCartBtnRef}
                type="button"
                className="orders-manage-alert__dismiss"
                onClick={(event) => handleOpenCartFromAlert(event.currentTarget)}
              >
                Open Cart
              </button>
              <button
                type="button"
                className="orders-manage-alert__dismiss"
                aria-label="Dismiss cart error"
                onClick={() => setCartError('')}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {workspace && canOpenWorkspaceView(effectivePermissionAdapter, W.SERVICE_SELECTION) && (
          <div hidden={!isEntryView}>{serviceEntry}</div>
        )}
        {effectiveActiveView === W.DASHBOARD ? (
          <OrdersDashboard store={orderStore} tables={workspaceTables} storeError={storeError}
            navigate={setActiveView} hrefFor={workspaceHref} cutoffMinutes={businessDayCutoffMinutes}
            showTables={canOpenWorkspaceView(effectivePermissionAdapter, W.TABLES)} showKitchen={canViewKitchen} />
        ) : effectiveActiveView === W.TABLES ? (
          <OrdersTables tables={workspaceTables} tableId={routeOrderId} filter={tableFilter}
            onNavigate={navigateTables} storeError={storeError}
            canCreate={canCreateOrders && !isStoreCorrupted}
            canManage={previewOccupancy && canManagePreviewOccupancy(effectivePermissionAdapter)}
            canCloseSession={canCloseSessions && !isStoreCorrupted}
            onChangeStatus={handleTableStatus}
            onNewOrder={(tableId, guestCount) => handleCreateOrder({
              serviceType: SERVICE_TYPES.DINE_IN, detailsInput: { tableId, guestCount },
            })}
            onAddRound={handleStartOrderInSession}
            onInspectSession={inspectTableSession}
            onResolveSession={handleCloseSession} />
        ) : effectiveActiveView === W.RESTRICTED ? (
          <section className="orders-shell-section"><h1>Staff access required</h1></section>
        ) : isManageView ? (
          <MenuManagementView
            menuItems={menuItems}
            menuDefinitions={menuDefinitions}
            activeBrowseMenuId={selectedMenuId}
            permissionAdapter={effectivePermissionAdapter}
            canManageMenu={canManageMenu}
            canViewMenu={canViewMenu}
            onCreateItem={handleCreateMenuItem}
            onUpdateItem={handleUpdateMenuItem}
            onToggleAvailability={handleToggleMenuItemAvailability}
            onDeleteItem={handleDeleteMenuItem}
            onBackToBrowse={workspace ? undefined : () =>
              setActiveView(
                activeOrder || canViewMenu
                  ? ORDERS_WORKSPACE_VIEWS.BROWSE
                  : ORDERS_WORKSPACE_VIEWS.SERVICE_SELECTION,
              )
            }
          />
        ) : isReviewView ? (
          <ReviewOrderView
            key={activeOrder?.orderId}
            activeOrder={activeOrder}
            reconciledCart={reconciledCart}
            permissionAdapter={effectivePermissionAdapter}
            canManageOrders={canManageOrders}
            canModifyOrders={canModifyOrders}
            canConfirmOrders={canConfirmOrders}
            canPayAtPlacement={canPayForTakeawayAtPlacement(orderStore, activeOrder, effectiveBillingAdapter, effectivePermissionAdapter)}
            isPreviewPayment={effectiveBillingAdapter.isMock}
            submitError={reviewSubmitError}
            onBackToMenu={() => workspace
              ? backToWorkspaceView(W.BROWSE, activeOrder?.orderId)
              : setActiveView(ORDERS_WORKSPACE_VIEWS.BROWSE)}
            onEditService={handleOpenServiceEdit}
            onUpdateItemNote={handleUpdateOrderItemNote}
            onUpdateInstructions={handleUpdateDraftInstructions}
            onRemoveUnavailableItems={handleRemoveUnavailableCartItems}
            onAcknowledgeChanges={handleAcknowledgeCartChanges}
            onConfirmToKitchen={handleConfirmOrderToKitchen}
            onBackToOverview={() => handleSwitchToEntry(false)}
            backToOverviewLabel={workspace ? 'New Order' : undefined}
          />
        ) : isActiveOrdersView && workspace ? (
          <CompactActiveOrders
            orderStore={orderStore}
            filters={orderFilters}
            actorId={effectivePermissionAdapter.actorRef}
            onFilters={(filters) => setWorkspaceOrderFilters((previous) => ({ ...previous, [filterOwner]: filters }))}
            savedOrders={canModifyOrders || canCancelOrders ? draftOrders : []}
            onResumeOrder={canModifyOrders ? handleResumeDraft : undefined}
            onDiscardOrder={canCancelOrders ? handleCancelOrder : undefined}
            canCreate={canCreateOrders}
            onNewOrder={handleOpenNewOrderFromActiveOrders}
            onInspect={inspectWorkspaceOrder}
            renderActions={renderOrderActions}
            actionError={opsError || billingIntentError}
            actionStatus={opsStatus}
            onInspectSession={(sessionId, returnFocusEl) => inspectWorkspaceOrder(`session:${sessionId}`, returnFocusEl)}
          />
        ) : isActiveOrdersView ? (
          <ActiveOrdersView
            orderStore={orderStore}
            menuItems={menuItems}
            tableCatalog={tableCatalog}
            roomCatalog={roomCatalog}
            permissionAdapter={effectivePermissionAdapter}
            canManageOrders={canManageOrders}
            canViewOrders={canViewOrders}
            canCreateOrders={canCreateOrders}
            canModifyOrders={canModifyOrders}
            canCancelOrders={canCancelOrders}
            canAmendOrderService={canAmendOrderService}
            canCloseSessions={canCloseSessions}
            canRequestBilling={canRequestBilling}
            canSettleBilling={canSettleBilling}
            billingAdapter={effectiveBillingAdapter}
            unresolvedBillingIntents={Object.values(billingIntentsByKey)}
            billingIntentError={billingIntentError}
            actionError={opsError}
            actionStatus={opsStatus}
            onDismissActionFeedback={() => {
              setOpsError('')
              setOpsStatus('')
            }}
            onBackToOverview={workspace ? undefined : () => handleSwitchToEntry(false)}
            onOpenNewOrder={handleOpenNewOrderFromActiveOrders}
            onResumeDraft={handleResumeDraft}
            onStartOrderInSession={handleStartOrderInSession}
            onCancelOrder={handleCancelOrder}
            onFulfillOrder={workspace ? (kotId) => handleAdvanceKotStatus(kotId, KOT_STATUSES.FULFILLED) : undefined}
            onAmendOrderService={handleAmendOrderService}
            onRequestBilling={handleRequestBilling}
            onSettleBill={handleSettleBill}
            onCloseSession={handleCloseSession}
            detailDialogState={effectiveInspectionDialogState}
            onDetailDialogStateChange={setActiveInspectionDialogState}
          />
        ) : isKitchenView ? (
          <KitchenOrdersView
            workspaceMode={workspace}
            orderStore={orderStore}
            tableCatalog={tableCatalog}
            roomCatalog={roomCatalog}
            permissionAdapter={effectivePermissionAdapter}
            canManageOrders={canManageOrders}
            canViewKitchen={canViewKitchen}
            canAdvanceKitchen={canAdvanceKitchen}
            canAmendOrderService={canAmendOrderService}
            actionError={opsError}
            onDismissError={() => setOpsError('')}
            onAdvanceKotStatus={handleAdvanceKotStatus}
            onDeclineOrder={handleDeclineOrder}
            onAmendOrderService={standalone ? undefined : handleAmendOrderService}
            onBackToOverview={workspace ? undefined : () => handleSwitchToEntry(false)}
          />
        ) : isHistoryView ? (
          <OrderHistoryView
            workspaceMode={workspace}
            businessDayCutoffMinutes={businessDayCutoffMinutes}
            orderStore={orderStore}
            menuItems={menuItems}
            permissionAdapter={effectivePermissionAdapter}
            canViewOrders={canViewOrders}
            onInspectOrder={workspace ? inspectWorkspaceOrder : (orderId, triggerEl) =>
              setActiveInspectionDialogState({
                mode: 'order',
                orderId,
                sessionId: null,
                returnFocusEl: triggerEl || null,
              })
            }
            onBackToOverview={workspace ? undefined : () => handleSwitchToEntry(false)}
          />
        ) : isEntryView ? (
          workspace ? null : serviceEntry
        ) : (
          <div
            className={`orders-pos-workspace${
              isMobileFiltersOpen ? ' orders-browse-layout--mobile-open' : ''
            }`}
          >
            {!isWideDesktop && (
              <div className="orders-mobile-filter-bar">
                {workspace && (
                  <select
                    className="orders-mobile-category"
                    aria-label="Menu category"
                    value={effectiveCategories.length > 1 ? 'multiple' : effectiveCategories[0] || ''}
                    onChange={handleQuickCategoryChange}
                  >
                    <option value="">All Categories</option>
                    {effectiveCategories.length > 1 && <option value="multiple" disabled>Multiple categories</option>}
                    {categories.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                  </select>
                )}
                <button
                  type="button"
                  className={`orders-mobile-filter-toggle${
                    isMobileFiltersOpen ? ' orders-mobile-filter-toggle--open' : ''
                  }`}
                  aria-expanded={isMobileFiltersOpen}
                  aria-controls="orders-browse-sidebar orders-toolbar-filters"
                  onClick={() => setIsMobileFiltersOpen((prev) => !prev)}
                >
                  <span className="orders-mobile-filter-toggle__left">
                    <FilterIcon size={16} />
                    <span className="orders-mobile-filter-toggle__full">
                      {isMobileFiltersOpen
                        ? 'Hide Categories & Filters'
                        : 'Categories & Filters'}
                    </span>
                    <span className="orders-mobile-filter-toggle__short">Filters</span>
                    {activeFilterCount > 0 && (
                      <span className="orders-mobile-filter-toggle__badge">
                        {activeFilterCount}
                      </span>
                    )}
                  </span>
                  <span
                    className={`orders-mobile-filter-toggle__chevron${
                      isMobileFiltersOpen ? ' orders-mobile-filter-toggle__chevron--open' : ''
                    }`}
                    aria-hidden="true"
                  >
                    <ChevronDownIcon size={16} />
                  </span>
                </button>

                {hasActiveFilters && (
                  <button
                    type="button"
                    className="orders-results-bar__reset"
                    onClick={handleResetFilters}
                  >
                    Reset
                  </button>
                )}
              </div>
            )}

            <CategorySidebar
              sidebarId="orders-browse-sidebar"
              headingId="orders-categories-heading"
              subcategoryLabelId="orders-subcategory-label"
              title={`${activeMenu?.name || 'Menu'} Categories`}
              totalCount={selectedMenuStats.totalCount}
              categories={categories}
              selectedCategoryIds={effectiveCategories}
              groupedSubcategories={groupedSubcategories}
              selectedSubcategoryIds={effectiveSubcategories}
              onSelectAllCategories={handleSelectAllCategories}
              onToggleCategory={handleToggleCategory}
              onToggleSubcategory={handleToggleSubcategory}
              onResetSubcategories={handleResetSubcategories}
            />

            <div className="orders-catalog-main">
              <section className="orders-toolbar" aria-label="Search and filter menu items">
                <div className="orders-toolbar__top">
                  <div className="orders-search">
                    <label htmlFor="orders-menu-search" className="orders-sr-only">
                      Search menu items by dish name, category, subcategory, kitchen station, or description
                    </label>
                    <span className="orders-search__icon" aria-hidden="true">
                      <SearchIcon size={18} />
                    </span>
                    <input
                      ref={searchInputRef}
                      id="orders-menu-search"
                      type="search"
                      className="orders-search__input"
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.target.value)}
                      onKeyDown={handleSearchKeyDown}
                      placeholder={
                        isCompactViewport
                          ? 'Search menu items...'
                          : `Search ${activeMenu?.name || 'menu'} dishes, sections, or station...`
                      }
                      autoComplete="off"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        className="orders-search__clear"
                        aria-label="Clear search query"
                        onClick={() => {
                          setSearchQuery('')
                          searchInputRef.current?.focus()
                        }}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                <div
                  id="orders-toolbar-filters"
                  className="orders-filters orders-mobile-collapsible"
                >
                  <div className="orders-filter-group">
                    <span className="orders-filter-group__label" id="orders-dietary-label">
                      Dietary
                    </span>
                    <div
                      className="orders-pill-row"
                      role="group"
                      aria-labelledby="orders-dietary-label"
                    >
                      {dietaryOptions.map((option, index) => (
                        <button
                          key={option.id}
                          ref={(node) => {
                            dietaryButtonRefs.current[index] = node
                          }}
                          type="button"
                          className={`orders-filter-pill${
                            effectiveDietary === option.id ? ' orders-filter-pill--active' : ''
                          }`}
                          aria-pressed={effectiveDietary === option.id}
                          title={option.description}
                          onClick={() => setDietaryFilter(option.id)}
                          onKeyDown={(event) =>
                            moveFocusByArrowKey(
                              event,
                              index,
                              dietaryButtonRefs,
                              dietaryOptions.length,
                            )
                          }
                        >
                          <span>{option.label}</span>
                          <span className="orders-filter-pill__count">{option.count}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="orders-filter-group">
                    <span className="orders-filter-group__label" id="orders-availability-label">
                      Availability
                    </span>
                    <div
                      className="orders-pill-row"
                      role="group"
                      aria-labelledby="orders-availability-label"
                    >
                      {AVAILABILITY_OPTIONS.map((option, index) => (
                        <button
                          key={option.id}
                          ref={(node) => {
                            availabilityButtonRefs.current[index] = node
                          }}
                          type="button"
                          className={`orders-filter-pill${
                            availabilityFilter === option.id ? ' orders-filter-pill--active' : ''
                          }`}
                          aria-pressed={availabilityFilter === option.id}
                          onClick={() => setAvailabilityFilter(option.id)}
                          onKeyDown={(event) =>
                            moveFocusByArrowKey(
                              event,
                              index,
                              availabilityButtonRefs,
                              AVAILABILITY_OPTIONS.length,
                            )
                          }
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </section>

              <div className="orders-results-bar">
                <p className="orders-results-bar__summary" aria-live="polite">
                  Showing <strong>{filteredItems.length}</strong> of{' '}
                  <strong>{selectedMenuStats.totalCount}</strong> items in{' '}
                  <span className="orders-results-bar__category">
                    {activeMenu?.name || 'Menu'} / {activeCategorySummary}
                    {activeSubcategorySummary ? ` / ${activeSubcategorySummary}` : ''}
                  </span>
                </p>

                {hasActiveFilters && (
                  <button
                    type="button"
                    className="orders-results-bar__reset"
                    onClick={handleResetFilters}
                  >
                    Reset filters
                  </button>
                )}
              </div>

              <section aria-label="Menu items">
                <MenuGrid
                  items={filteredItems}
                  groupedCategories={groupedCategories}
                  totalCatalogCount={selectedMenuStats.totalCount}
                  hasActiveFilters={hasActiveFilters}
                  onResetFilters={handleResetFilters}
                  cartQuantitiesById={cartQuantitiesById}
                  canModifyOrders={Boolean(activeOrder && canModifyOrders)}
                  onAddToCart={handleAddToCart}
                  onIncrementCartItem={handleIncrementCartItem}
                  onDecrementCartItem={handleDecrementCartItem}
                  onOpenDetails={(item, triggerEl) =>
                    setDetailsDialogState({
                      itemId: item.id,
                      fallbackItem: item,
                      returnFocusEl: triggerEl || null,
                    })
                  }
                  onSelectItem={onSelectItem}
                />
              </section>
            </div>

            {isWideDesktop && activeOrder && (
              <OrderCartPanel
                activeOrder={activeOrder}
                reconciledCart={reconciledCart}
                menuDefinitions={menuDefinitions}
                cartError={cartError}
                cartWarning={cartWarning}
                isCorruptedStorage={isStoreCorrupted}
                permissionAdapter={effectivePermissionAdapter}
                canManageOrders={canManageOrders}
                canModifyOrders={canModifyOrders}
                canConfirmOrders={canConfirmOrders}
                onEditService={handleOpenServiceEdit}
                onDiscardOrder={canCancelOrders ? handleDiscardCartOrder : undefined}
                onReviewOrder={handleOpenReviewOrder}
                onDismissError={() => setCartError('')}
                onDismissWarning={() => setCartWarning('')}
                onIncrementItem={handleIncrementCartItem}
                onDecrementItem={handleDecrementCartItem}
                onRemoveItem={handleRemoveCartItem}
                onClearCart={handleClearCart}
                onRemoveUnavailableItems={handleRemoveUnavailableCartItems}
                onAcknowledgeChanges={handleAcknowledgeCartChanges}
              />
            )}
          </div>
        )}

        {isBrowseView && !isWideDesktop && activeOrder && (
          <FloatingCart
            isDrawerOpen={isCartOpen}
            activeOrderNumber={formatStaffOrderNumber(activeOrder?.orderNumber)}
            reconciledCart={reconciledCart}
            cartError={cartError}
            cartWarning={cartWarning}
            onOpenDrawer={handleOpenCartFromFloating}
            viewCartButtonRef={viewCartBtnRef}
          />
        )}
        </div>
      </div>

      {!isWideDesktop && activeOrder && (
        <CartDrawer
          isOpen={isCartOpen && isBrowseView}
          activeOrder={activeOrder}
          reconciledCart={reconciledCart}
          menuDefinitions={menuDefinitions}
          cartError={cartError}
          cartWarning={cartWarning}
          isCorruptedStorage={isStoreCorrupted}
          permissionAdapter={effectivePermissionAdapter}
          canManageOrders={canManageOrders}
          canModifyOrders={canModifyOrders}
          canConfirmOrders={canConfirmOrders}
          onClose={handleCloseCart}
          onContinueBrowsing={handleCloseCart}
          onReviewOrder={handleOpenReviewOrder}
          onDiscardOrder={canCancelOrders ? handleDiscardCartOrder : undefined}
          onEditService={() => {
            setIsCartOpen(false)
            handleOpenServiceEdit()
          }}
          onDismissError={() => setCartError('')}
          onDismissWarning={() => setCartWarning('')}
          onIncrementItem={handleIncrementCartItem}
          onDecrementItem={handleDecrementCartItem}
          onRemoveItem={handleRemoveCartItem}
          onClearCart={handleClearCart}
          onRemoveUnavailableItems={handleRemoveUnavailableCartItems}
          onAcknowledgeChanges={handleAcknowledgeCartChanges}
          getReturnFocusTarget={getCartReturnFocusTarget}
        />
      )}

      <ServiceEditDialog
        isOpen={isServiceEditOpen}
        activeOrder={activeOrder}
        tableCatalog={tableCatalog}
        roomCatalog={roomCatalog}
        activeDrafts={draftOrders}
        fieldErrors={editFieldErrors}
        submitError={editSubmitError}
        conflictOrder={editConflictOrder}
        onSave={handleSaveServiceEdit}
        onCancel={() => {
          setIsServiceEditOpen(false)
          setEditFieldErrors({})
          setEditSubmitError('')
          setEditConflictOrder(null)
        }}
        onClearErrors={() => {
          setEditFieldErrors((errors) => Object.keys(errors).length ? {} : errors)
          setEditSubmitError('')
          setEditConflictOrder(null)
        }}
      />

      <MenuItemDetailsDialog
        item={detailsItem}
        cartQuantity={detailsItem ? cartQuantitiesById[detailsItem.id] || 0 : 0}
        canModifyOrders={Boolean(activeOrder && canModifyOrders)}
        returnFocusElement={detailsDialogState?.returnFocusEl || null}
        onClose={() => setDetailsDialogState(null)}
        onAddToCart={handleAddToCart}
        onIncrementCartItem={handleIncrementCartItem}
        onDecrementCartItem={handleDecrementCartItem}
      />

      <OrderSessionDetailDialog
        dialogState={effectiveInspectionDialogState}
        orderStore={orderStore}
        menuItems={menuItems}
        tableCatalog={tableCatalog}
        roomCatalog={roomCatalog}
        permissionAdapter={effectivePermissionAdapter}
        canViewOrders={canViewOrders}
        canModifyOrders={canModifyOrders}
        canAmendOrderService={canAmendOrderService}
        readOnly={isHistoryView}
        compact={workspace}
        tableContext={isTableInspection}
        actionError={opsError}
        actionStatus={opsStatus}
        onStartRound={canCreateOrders && (isActiveOrdersView ||
          (selectedTable && !selectedTable.earlierParty && selectedTable.openSessions.length === 1))
          ? handleStartOrderInSession : undefined}
        onCloseSession={(isActiveOrdersView || isTableInspection) && canCloseSessions && !isStoreCorrupted ? handleCloseSession : undefined}
        onCancelOrder={canCancelOrders ? handleCancelOrder : undefined}
        renderOrderActions={renderOrderActions}
        onAmendOrderService={handleAmendOrderService}
        onSelectOrder={isTableInspection
          ? (orderId) => setActiveInspectionDialogState((prev) => ({ ...prev, mode: 'order', orderId }))
          : workspace ? inspectWorkspaceOrder : (orderId) =>
          setActiveInspectionDialogState((prev) => ({
            mode: 'order',
            orderId,
            sessionId: null,
            returnFocusEl: prev?.returnFocusEl || null,
          }))
        }
        onSelectSession={isTableInspection
          ? (sessionId) => setActiveInspectionDialogState((prev) => ({ ...prev, mode: 'session', sessionId, orderId: null }))
          : workspace ? (sessionId) => inspectWorkspaceOrder(`session:${sessionId}`) : (sessionId) =>
          setActiveInspectionDialogState((prev) => ({
            mode: 'session',
            orderId: null,
            sessionId,
            returnFocusEl: prev?.returnFocusEl || null,
          }))
        }
        onResumeDraft={handleResumeDraft}
        onClose={handleCloseActiveInspectionDialog}
      />
    </main>
  )
}

export default OrdersPage
