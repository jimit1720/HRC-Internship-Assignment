import { useEffect, useMemo, useRef, useState } from 'react'
import {
  extractCatalogCategories,
  extractCatalogDietaryOptions,
  extractCatalogSubcategories,
  filterCatalogItems,
  formatINR,
  getCatalogItemsForScope,
  getItemPlacementsForScope,
  getSharedMenuIds,
  isSharedMenuItem,
} from '../../../services/ordersService'
import {
  hasOrderPermission,
  ORDERS_PERMISSIONS,
} from '../../../services/ordersPermissionAdapter'
import CategorySidebar from './CategorySidebar'
import {
  AVAILABILITY_OPTIONS,
  buildSubcategoryIdsByCategory,
  groupSubcategoriesByCategory,
  makeSubcategorySelectionKey,
  moveFocusByArrowKey,
  resolveManageDefaultScope,
  useIsCompactViewport,
} from './filterControls'
import { ChevronDownIcon, FilterIcon, SearchIcon } from './MenuIcons'
import MenuItemForm from './MenuItemForm'
import NonbreakingText from './NonbreakingText'

const SECONDARY_SCOPE_FILTERS = [
  { id: 'all', label: 'All Catalog' },
  { id: 'shared', label: 'Shared (Both)' },
]

const SCOPE_LABELS = {
  all: 'All Catalog',
  restaurant: 'Restaurant',
  cafe: 'Café',
  shared: 'Shared (Both)',
}

const DIETARY_LABELS = {
  veg: { label: 'Veg', className: 'orders-dietary--veg' },
  vegan: { label: 'Vegan', className: 'orders-dietary--vegan' },
  'non-veg': { label: 'Non-Veg', className: 'orders-dietary--non-veg' },
  unknown: { label: 'Dietary Unknown', className: 'orders-dietary--unknown' },
}

const SCOPE_HEADINGS = {
  all: 'Catalog Categories',
  restaurant: 'Restaurant Categories',
  cafe: 'Café Categories',
  shared: 'Shared Categories',
}

/**
 * Staff / Manager Menu Catalog Management view (CRUD).
 *
 * Supports listing and searching all central catalog items, creating new items,
 * editing single-menu or shared items once, toggling service availability,
 * and confirming deletions with explicit shared-menu warnings.
 *
 * @param {Object} props
 * @param {Array<Object>} props.menuItems
 * @param {Array<Object>} props.menuDefinitions
 * @param {string} props.activeBrowseMenuId
 * @param {(payload: Object) => { ok: boolean, item?: Object | null, error?: string, fieldErrors?: Record<string, string> }} props.onCreateItem
 * @param {(itemId: string, payload: Object) => { ok: boolean, item?: Object | null, error?: string, fieldErrors?: Record<string, string> }} props.onUpdateItem
 * @param {(itemId: string) => { ok: boolean, item?: Object | null, error?: string }} props.onToggleAvailability
 * @param {(itemId: string) => { ok: boolean, deletedItem?: Object | null, error?: string }} props.onDeleteItem
 * @param {() => void} props.onBackToBrowse
 */
function MenuManagementView({
  menuItems,
  menuDefinitions,
  activeBrowseMenuId,
  permissionAdapter = null,
  canManageMenu,
  canViewMenu,
  onCreateItem,
  onUpdateItem,
  onToggleAvailability,
  onDeleteItem,
  onBackToBrowse,
}) {
  const effectiveCanManageMenu = useMemo(() => {
    if (permissionAdapter) {
      return hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.MANAGE_MENU)
    }
    if (typeof canManageMenu === 'boolean') {
      return canManageMenu
    }
    if (typeof canViewMenu === 'boolean') {
      return false
    }
    return true
  }, [permissionAdapter, canManageMenu, canViewMenu])

  const effectiveCanViewMenu = useMemo(() => {
    if (permissionAdapter) {
      return (
        effectiveCanManageMenu ||
        hasOrderPermission(permissionAdapter, ORDERS_PERMISSIONS.VIEW_MENU)
      )
    }
    if (typeof canViewMenu === 'boolean') {
      return effectiveCanManageMenu || canViewMenu
    }
    return effectiveCanManageMenu || true
  }, [permissionAdapter, effectiveCanManageMenu, canViewMenu])
  const defaultMenuScope = useMemo(
    () => resolveManageDefaultScope(activeBrowseMenuId, menuDefinitions),
    [activeBrowseMenuId, menuDefinitions],
  )
  const [searchQuery, setSearchQuery] = useState('')
  const [scopeFilter, setScopeFilter] = useState(() =>
    resolveManageDefaultScope(activeBrowseMenuId, menuDefinitions),
  )
  const [selectedCategories, setSelectedCategories] = useState([])
  const [selectedSubcategories, setSelectedSubcategories] = useState([])
  const [dietaryFilter, setDietaryFilter] = useState('all')
  const [availabilityFilter, setAvailabilityFilter] = useState('all')
  const [isMobileFiltersOpen, setIsMobileFiltersOpen] = useState(false)
  const [editorState, setEditorState] = useState(null)
  const [pendingDeleteId, setPendingDeleteId] = useState(null)
  const [feedback, setFeedback] = useState(null)

  const isCompactViewport = useIsCompactViewport()
  const searchInputRef = useRef(null)
  const deleteCancelRef = useRef(null)
  const scopeButtonRefs = useRef([])
  const dietaryButtonRefs = useRef([])
  const availabilityButtonRefs = useRef([])

  const editingItem = useMemo(() => {
    if (editorState?.mode !== 'edit') {
      return null
    }
    return menuItems.find((item) => item.id === editorState.itemId) || null
  }, [editorState, menuItems])

  const pendingDeleteItem = useMemo(() => {
    if (!pendingDeleteId) {
      return null
    }
    return menuItems.find((item) => item.id === pendingDeleteId) || null
  }, [pendingDeleteId, menuItems])

  useEffect(() => {
    if (pendingDeleteItem) {
      deleteCancelRef.current?.focus()
    }
  }, [pendingDeleteItem])

  const sharedCount = useMemo(
    () => menuItems.filter((item) => getSharedMenuIds(item).length > 1).length,
    [menuItems],
  )

  const scopedItems = useMemo(
    () => getCatalogItemsForScope(menuItems, scopeFilter),
    [menuItems, scopeFilter],
  )

  const categories = useMemo(
    () => extractCatalogCategories(menuItems, scopeFilter),
    [menuItems, scopeFilter],
  )

  const effectiveCategories = useMemo(
    () =>
      selectedCategories.filter((catId) =>
        categories.some((cat) => cat.id === catId),
      ),
    [categories, selectedCategories],
  )

  const subcategories = useMemo(
    () => extractCatalogSubcategories(menuItems, scopeFilter, effectiveCategories),
    [menuItems, scopeFilter, effectiveCategories],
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
      extractCatalogDietaryOptions(menuItems, {
        scope: scopeFilter,
        categoryIds: effectiveCategories,
        subcategoryIdsByCategory,
      }),
    [menuItems, scopeFilter, effectiveCategories, subcategoryIdsByCategory],
  )

  const effectiveDietary = useMemo(() => {
    if (dietaryFilter === 'all') {
      return 'all'
    }
    return dietaryOptions.some((opt) => opt.id === dietaryFilter)
      ? dietaryFilter
      : 'all'
  }, [dietaryOptions, dietaryFilter])

  const filteredEntries = useMemo(() => {
    const matchedItems = filterCatalogItems(menuItems, {
      scope: scopeFilter,
      categoryIds: effectiveCategories,
      subcategoryIdsByCategory,
      query: searchQuery,
      dietary: effectiveDietary,
      availability: availabilityFilter,
    })

    return matchedItems.map((item) => ({
      item,
      placements: getItemPlacementsForScope(item, 'all'),
      sharedMenuIds: getSharedMenuIds(item),
    }))
  }, [
    menuItems,
    scopeFilter,
    effectiveCategories,
    subcategoryIdsByCategory,
    searchQuery,
    effectiveDietary,
    availabilityFilter,
  ])

  const isCombinedScope = scopeFilter === 'all' || scopeFilter === 'shared'

  const hasManageFilters =
    isCombinedScope ||
    effectiveCategories.length > 0 ||
    effectiveSubcategories.length > 0 ||
    searchQuery.trim() !== '' ||
    effectiveDietary !== 'all' ||
    availabilityFilter !== 'all'

  const activeManageFilterCount =
    (isCombinedScope ? 1 : 0) +
    effectiveCategories.length +
    effectiveSubcategories.length +
    (effectiveDietary !== 'all' ? 1 : 0) +
    (availabilityFilter !== 'all' ? 1 : 0)

  const activeScopeLabel = SCOPE_LABELS[scopeFilter] || 'Menu'

  const activeCategorySummary = useMemo(() => {
    if (effectiveCategories.length === 0) {
      return ''
    }
    const names = effectiveCategories
      .map((id) => categories.find((cat) => cat.id === id)?.name)
      .filter(Boolean)
    return names.join(', ')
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
    const names = effectiveSubcategories
      .map((key) => nameByKey.get(key))
      .filter(Boolean)
    return names.join(', ')
  }, [subcategories, effectiveSubcategories])

  function syncIncompatibleDietary(
    nextScope,
    nextCategoryIds,
    nextSubcategoryIdsByCategory,
  ) {
    const nextDietary = extractCatalogDietaryOptions(menuItems, {
      scope: nextScope,
      categoryIds: nextCategoryIds,
      subcategoryIdsByCategory: nextSubcategoryIdsByCategory,
    })
    if (dietaryFilter !== 'all' && !nextDietary.some((opt) => opt.id === dietaryFilter)) {
      setDietaryFilter('all')
    }
  }

  function handleScopeChange(nextScope) {
    if (nextScope === scopeFilter) {
      return
    }
    setScopeFilter(nextScope)
    setSelectedCategories([])
    setSelectedSubcategories([])
    syncIncompatibleDietary(nextScope, [], {})
  }

  function handleToggleCategory(categoryId) {
    const isAlreadySelected = effectiveCategories.includes(categoryId)
    const nextCategories = isAlreadySelected
      ? effectiveCategories.filter((id) => id !== categoryId)
      : [...effectiveCategories, categoryId]

    const nextSubs = extractCatalogSubcategories(menuItems, scopeFilter, nextCategories)
    const nextValidKeys = new Set(
      nextSubs.map((sub) => makeSubcategorySelectionKey(sub.categoryId, sub.id)),
    )
    const nextSubKeys = effectiveSubcategories.filter((key) => nextValidKeys.has(key))
    const nextSubsByCategory = buildSubcategoryIdsByCategory(nextSubKeys, nextSubs)

    setSelectedCategories(nextCategories)
    setSelectedSubcategories(nextSubKeys)
    syncIncompatibleDietary(scopeFilter, nextCategories, nextSubsByCategory)
  }

  function handleSelectAllCategories() {
    setSelectedCategories([])
    setSelectedSubcategories([])
    syncIncompatibleDietary(scopeFilter, [], {})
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
    syncIncompatibleDietary(scopeFilter, effectiveCategories, nextSubsByCategory)
  }

  function handleResetSubcategories() {
    setSelectedSubcategories([])
    syncIncompatibleDietary(scopeFilter, effectiveCategories, {})
  }

  function openCreateEditor() {
    if (!effectiveCanManageMenu) {
      return
    }
    setPendingDeleteId(null)
    setFeedback(null)
    setEditorState({ mode: 'create', nonce: Date.now() })
  }

  function openEditEditor(item) {
    if (!effectiveCanManageMenu) {
      return
    }
    setPendingDeleteId(null)
    setFeedback(null)
    setEditorState({ mode: 'edit', itemId: item.id, nonce: Date.now() })
  }

  function handleFormSubmit(payload) {
    if (editorState?.mode === 'edit' && editingItem) {
      const result = onUpdateItem(editingItem.id, payload)
      if (result.ok) {
        const saved = result.item || payload
        const sharedText = isSharedMenuItem(saved)
          ? ' across Restaurant and Café menus'
          : ''
        setEditorState(null)
        setFeedback({
          type: 'success',
          text: `Saved changes for "${saved.name}"${sharedText}.`,
        })
      }
      return result
    }

    const result = onCreateItem(payload)
    if (result.ok) {
      const saved = result.item || payload
      const sharedText = isSharedMenuItem(saved)
        ? ' (shared on Restaurant and Café menus)'
        : ''
      setEditorState(null)
      setFeedback({
        type: 'success',
        text: `Added "${saved.name}"${sharedText} to the catalog.`,
      })
    }
    return result
  }

  function handleToggleItemAvailability(item) {
    const result = onToggleAvailability(item.id)
    if (result.ok) {
      const updated = result.item
      const statusLabel = updated?.available ? 'Available' : 'Unavailable'
      const sharedText = isSharedMenuItem(item)
        ? ' (applies to Restaurant & Café menus)'
        : ''
      setFeedback({
        type: 'success',
        text: `Marked "${item.name}" as ${statusLabel}${sharedText}.`,
      })
    } else {
      setFeedback({
        type: 'error',
        text: result.error || `Could not update availability for "${item.name}".`,
      })
    }
  }

  function handleConfirmDelete() {
    if (!pendingDeleteItem) {
      return
    }
    const target = pendingDeleteItem
    const wasShared = isSharedMenuItem(target)
    const result = onDeleteItem(target.id)

    if (result.ok) {
      if (editorState?.mode === 'edit' && editorState.itemId === target.id) {
        setEditorState(null)
      }
      setPendingDeleteId(null)
      setFeedback({
        type: 'success',
        text: wasShared
          ? `Deleted shared item "${target.name}" from both Restaurant and Café menus.`
          : `Deleted "${target.name}" from the menu catalog.`,
      })
    } else {
      setFeedback({
        type: 'error',
        text: result.error || `Failed to delete "${target.name}".`,
      })
    }
  }

  function handleResetManageFilters() {
    setSearchQuery('')
    if (isCombinedScope) {
      setScopeFilter(defaultMenuScope)
    }
    setSelectedCategories([])
    setSelectedSubcategories([])
    setDietaryFilter('all')
    setAvailabilityFilter('all')
  }

  if (!effectiveCanViewMenu && !effectiveCanManageMenu) {
    return (
      <section className="orders-manage" aria-labelledby="orders-manage-heading">
        <div className="orders-manage__header">
          <div className="orders-manage__intro">
            <h2 id="orders-manage-heading" className="orders-manage__title">
              Menu Catalog Access
            </h2>
          </div>
          <div className="orders-manage__header-actions">
            <button
              type="button"
              className="orders-btn orders-btn--ghost orders-manage__back-btn"
              onClick={onBackToBrowse}
            >
              Back to Overview
            </button>
          </div>
        </div>
        <div className="orders-cart-alert orders-cart-alert--error" role="alert">
          <p>
            Permission denied: orders.menu.view or orders.menu.manage capability is required to
            access menu management.
          </p>
        </div>
      </section>
    )
  }

  const pendingDeletePlacements = pendingDeleteItem
    ? getItemPlacementsForScope(pendingDeleteItem, 'all')
    : []
  const isPendingDeleteShared = pendingDeleteItem
    ? isSharedMenuItem(pendingDeleteItem)
    : false
  const defaultCreateMenuId =
    scopeFilter === 'restaurant' || scopeFilter === 'cafe'
      ? scopeFilter
      : activeBrowseMenuId

  return (
    <section className="orders-manage" aria-labelledby="orders-manage-heading">
      <div className="orders-manage__header">
        <div className="orders-manage__intro">
          <h2 id="orders-manage-heading" className="orders-manage__title">
            {effectiveCanManageMenu ? 'Staff Menu Management' : 'Menu Catalog (Read-Only)'}
          </h2>
        </div>

        <div className="orders-manage__header-actions">
          {onBackToBrowse && <button
            type="button"
            className="orders-btn orders-btn--ghost orders-manage__back-btn"
            onClick={onBackToBrowse}
          >
            Back to Menu
          </button>}
          {effectiveCanManageMenu && (
            <button
              type="button"
              className="orders-btn orders-btn--primary"
              onClick={openCreateEditor}
            >
              + Add Menu Item
            </button>
          )}
        </div>
      </div>

      {!effectiveCanManageMenu && (
        <div className="orders-cart-alert orders-cart-alert--warning" role="status">
          <p>
            <strong>Read-Only Menu Access:</strong> You can inspect menu items and availability;
            adding, editing, toggling, or deleting menu items requires{' '}
            menu management access.
          </p>
        </div>
      )}

      {feedback && (
        <div
          className={`orders-manage-alert ${
            feedback.type === 'error'
              ? 'orders-manage-alert--error'
              : 'orders-manage-alert--success'
          }`}
          role={feedback.type === 'error' ? 'alert' : 'status'}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            className="orders-manage-alert__dismiss"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss notification"
          >
            Dismiss
          </button>
        </div>
      )}

      {effectiveCanManageMenu && pendingDeleteItem && (
        <div
          className="orders-delete-confirm"
          role="alertdialog"
          aria-modal="false"
          aria-labelledby="orders-delete-heading"
          aria-describedby="orders-delete-desc"
        >
          <div className="orders-delete-confirm__body">
            <h3 id="orders-delete-heading" className="orders-delete-confirm__title">
              Confirm Delete: &ldquo;<NonbreakingText text={pendingDeleteItem.name} />&rdquo;
            </h3>
            <p id="orders-delete-desc" className="orders-delete-confirm__text">
              Price {formatINR(pendingDeleteItem.price)}
            </p>

            {pendingDeletePlacements.length > 0 && (
              <p className="orders-delete-confirm__menus">
                Current placement:{' '}
                {pendingDeletePlacements
                  .map(
                    (p) =>
                      `${p.menuName} (${p.category}${p.subcategory ? ` / ${p.subcategory}` : ''})`,
                  )
                  .join(' | ')}
              </p>
            )}

            {isPendingDeleteShared ? (
              <div className="orders-manage-warning" role="alert">
                <strong>Warning — Shared Menu Item:</strong> This item belongs to both the
                Restaurant Menu and the Café Menu. Deleting it will permanently remove it
                from <strong>both menus</strong>.
              </div>
            ) : (
              <p className="orders-delete-confirm__note">
                This action permanently removes the item from the saved catalog.
              </p>
            )}
          </div>

          <div className="orders-delete-confirm__actions">
            <button
              ref={deleteCancelRef}
              type="button"
              className="orders-btn orders-btn--ghost"
              onClick={() => setPendingDeleteId(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="orders-btn orders-btn--danger"
              onClick={handleConfirmDelete}
            >
              {isPendingDeleteShared ? 'Delete from Both Menus' : 'Confirm Delete'}
            </button>
          </div>
        </div>
      )}

      {effectiveCanManageMenu && editorState && (editorState.mode === 'create' || editingItem) && (
        <MenuItemForm
          key={
            editorState.mode === 'edit'
              ? `edit-${editingItem.id}-${editorState.nonce}`
              : `create-${editorState.nonce}`
          }
          mode={editorState.mode}
          initialItem={editingItem}
          defaultMenuId={defaultCreateMenuId}
          menuDefinitions={menuDefinitions}
          onSubmit={handleFormSubmit}
          onCancel={() => setEditorState(null)}
        />
      )}

      {menuItems.length === 0 ? (
        <div className="orders-empty-state" role="status">
          <h3 className="orders-empty-state__title">Menu catalog is empty</h3>
          <p className="orders-empty-state__text">
            All catalog items have been removed. Your empty catalog is preserved across
            reloads without re-seeding until you add a new dish or beverage.
          </p>
          {effectiveCanManageMenu && (
            <button
              type="button"
              className="orders-empty-state__reset"
              onClick={openCreateEditor}
            >
              + Add First Menu Item
            </button>
          )}
        </div>
      ) : (
        <>
          <section
            className="orders-menu-switch-section orders-manage-scope-section"
            aria-label="Select menu to manage"
          >
            <div
              className="orders-menu-switch"
              role="group"
              aria-label="Select Restaurant or Café menu"
            >
              {menuDefinitions.map((menu) => {
                const isActive = scopeFilter === menu.id

                return (
                  <button
                    key={menu.id}
                    type="button"
                    className={`orders-menu-switch__btn${
                      isActive ? ' orders-menu-switch__btn--active' : ''
                    }`}
                    aria-label={menu.label || menu.name}
                    aria-pressed={isActive}
                    onClick={() => handleScopeChange(menu.id)}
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

            <div
              className="orders-manage-secondary-scopes"
              role="group"
              aria-label="Combined central catalog views"
            >
              <span className="orders-manage-secondary-scopes__label">
                Central Catalog Views
              </span>
              <div className="orders-pill-row">
                {SECONDARY_SCOPE_FILTERS.map((option, index) => (
                  <button
                    key={option.id}
                    ref={(node) => {
                      scopeButtonRefs.current[index] = node
                    }}
                    type="button"
                    className={`orders-filter-pill${
                      scopeFilter === option.id ? ' orders-filter-pill--active' : ''
                    }`}
                    aria-pressed={scopeFilter === option.id}
                    onClick={() => handleScopeChange(option.id)}
                    onKeyDown={(event) =>
                      moveFocusByArrowKey(
                        event,
                        index,
                        scopeButtonRefs,
                        SECONDARY_SCOPE_FILTERS.length,
                      )
                    }
                  >
                    <span>{option.label}</span>
                    <span className="orders-filter-pill__count">
                      {option.id === 'all' ? menuItems.length : sharedCount}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </section>

          <div
            className={`orders-browse-layout${
              isMobileFiltersOpen ? ' orders-browse-layout--mobile-open' : ''
            }`}
          >
          <div className="orders-mobile-filter-bar">
            <button
              type="button"
              className={`orders-mobile-filter-toggle${
                isMobileFiltersOpen ? ' orders-mobile-filter-toggle--open' : ''
              }`}
              aria-expanded={isMobileFiltersOpen}
              aria-controls="orders-manage-sidebar orders-manage-toolbar-filters"
              onClick={() => setIsMobileFiltersOpen((prev) => !prev)}
            >
              <span className="orders-mobile-filter-toggle__left">
                <FilterIcon size={16} />
                <span>
                  {isMobileFiltersOpen ? 'Hide Categories & Filters' : 'Categories & Filters'}
                </span>
                {activeManageFilterCount > 0 && (
                  <span className="orders-mobile-filter-toggle__badge">
                    {activeManageFilterCount}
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

            {hasManageFilters && (
              <button
                type="button"
                className="orders-results-bar__reset"
                onClick={handleResetManageFilters}
              >
                Reset
              </button>
            )}
          </div>

          <CategorySidebar
            sidebarId="orders-manage-sidebar"
            headingId="orders-manage-categories-heading"
            subcategoryLabelId="orders-manage-subcategory-label"
            title={SCOPE_HEADINGS[scopeFilter] || 'Catalog Categories'}
            totalCount={scopedItems.length}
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
            <div className="orders-toolbar orders-manage__toolbar">
              <div className="orders-toolbar__top">
                <div className="orders-search">
                  <label htmlFor="orders-manage-search" className="orders-sr-only">
                    Search catalog items by name, category, subcategory, or station
                  </label>
                  <span className="orders-search__icon" aria-hidden="true">
                    <SearchIcon size={18} />
                  </span>
                  <input
                    ref={searchInputRef}
                    id="orders-manage-search"
                    type="search"
                    className="orders-search__input"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape' && searchQuery) {
                        event.preventDefault()
                        setSearchQuery('')
                      }
                    }}
                    placeholder={
                      isCompactViewport
                        ? 'Search menu items...'
                        : `Search ${activeScopeLabel} items by dish name, category, or station...`
                    }
                    autoComplete="off"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="orders-search__clear"
                      aria-label="Clear management search"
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
                id="orders-manage-toolbar-filters"
                className="orders-filters orders-mobile-collapsible"
              >
                <div className="orders-filter-group">
                  <span className="orders-filter-group__label" id="orders-manage-dietary-label">
                    Dietary
                  </span>
                  <div
                    className="orders-pill-row"
                    role="group"
                    aria-labelledby="orders-manage-dietary-label"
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
                  <span className="orders-filter-group__label" id="orders-manage-avail-label">
                    Availability
                  </span>
                  <div
                    className="orders-pill-row"
                    role="group"
                    aria-labelledby="orders-manage-avail-label"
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
            </div>

            <div className="orders-results-bar">
              <p className="orders-results-bar__summary" aria-live="polite">
                Showing <strong>{filteredEntries.length}</strong> of{' '}
                <strong>{scopedItems.length}</strong>{' '}
                {scopeFilter === 'all' ? 'catalog records' : `${activeScopeLabel} records`}
                {(activeCategorySummary || activeSubcategorySummary) && (
                  <>
                    {' '}
                    in{' '}
                    <span className="orders-results-bar__category">
                      {activeCategorySummary}
                      {activeSubcategorySummary ? ` / ${activeSubcategorySummary}` : ''}
                    </span>
                  </>
                )}
              </p>
              {hasManageFilters && (
                <button
                  type="button"
                  className="orders-results-bar__reset"
                  onClick={handleResetManageFilters}
                >
                  Reset management filters
                </button>
              )}
            </div>

            {filteredEntries.length === 0 ? (
              <div className="orders-empty-state" role="status">
                <h3 className="orders-empty-state__title">No matching catalog items</h3>
                <p className="orders-empty-state__text">
                  Try adjusting your search query, menu scope, category, subcategory,
                  dietary, or availability filter.
                </p>
                {hasManageFilters && (
                  <button
                    type="button"
                    className="orders-empty-state__reset"
                    onClick={handleResetManageFilters}
                  >
                    Reset management filters
                  </button>
                )}
              </div>
            ) : (
              <ul className="orders-manage-list" aria-label="Menu catalog records">
                {filteredEntries.map(({ item, placements, sharedMenuIds }) => {
                  const isAvailable = item.available === true
                  const isShared = sharedMenuIds.length > 1
                  const dietaryMeta = DIETARY_LABELS[item.dietary] || DIETARY_LABELS.unknown
                  const isEditing =
                    editorState?.mode === 'edit' && editorState.itemId === item.id

                  return (
                    <li
                      key={item.id}
                      className={`orders-manage-row${
                        isAvailable ? '' : ' orders-manage-row--unavailable'
                      }${isEditing ? ' orders-manage-row--editing' : ''}`}
                    >
                      <div className="orders-manage-row__main">
                        <div className="orders-manage-row__top">
                          <h3 className="orders-manage-row__name">
                            <NonbreakingText text={item.name} />
                          </h3>
                          <span className={`orders-dietary ${dietaryMeta.className}`}>
                            {dietaryMeta.label}
                          </span>
                          {isShared && (
                            <span className="orders-manage-badge orders-manage-badge--shared">
                              Shared, {sharedMenuIds.length} Menus
                            </span>
                          )}
                        </div>

                        <p className="orders-manage-row__meta">
                          {item.portion && (
                            <span>
                              Portion: <NonbreakingText text={item.portion} />
                            </span>
                          )}
                          {item.kitchenStation && <span>Station: {item.kitchenStation}</span>}
                          {typeof item.prepTimeMins === 'number' && (
                            <span>
                              Prep: <NonbreakingText text={`${item.prepTimeMins} min`} />
                            </span>
                          )}
                        </p>

                        <div className="orders-manage-row__placements">
                          {placements.map((placement) => (
                            <span key={placement.menuId} className="orders-manage-placement">
                              <strong>{placement.menuName}:</strong> {placement.category}
                              {placement.subcategory ? ` / ${placement.subcategory}` : ''}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="orders-manage-row__controls">
                        <span className="orders-manage-row__price">
                          {formatINR(item.price)}
                        </span>

                        <div className="orders-manage-row__actions">
                          {effectiveCanManageMenu ? (
                            <>
                              <button
                                type="button"
                                className={`orders-manage-toggle${
                                  isAvailable
                                    ? ' orders-manage-toggle--ready'
                                    : ' orders-manage-toggle--off'
                                }`}
                                aria-pressed={isAvailable}
                                aria-label={`Toggle availability for ${item.name}, currently ${
                                  isAvailable ? 'Available' : 'Unavailable'
                                }`}
                                onClick={() => handleToggleItemAvailability(item)}
                              >
                                {isAvailable ? 'Available' : 'Unavailable'}
                              </button>

                              <button
                                type="button"
                                className="orders-btn orders-btn--secondary"
                                aria-label={`Edit ${item.name}`}
                                onClick={() => openEditEditor(item)}
                              >
                                Edit
                              </button>

                              <button
                                type="button"
                                className="orders-btn orders-btn--danger-outline"
                                aria-label={`Delete ${item.name}`}
                                onClick={() => {
                                  setFeedback(null)
                                  setPendingDeleteId(item.id)
                                }}
                              >
                                Delete
                              </button>
                            </>
                          ) : (
                            <span
                              className={`orders-availability${
                                isAvailable
                                  ? ' orders-availability--ready'
                                  : ' orders-availability--off'
                              }`}
                            >
                              {isAvailable ? 'Available' : 'Unavailable'}
                            </span>
                          )}
                        </div>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
        </>
      )}
    </section>
  )
}

export default MenuManagementView
