import { CategoryIcon } from './MenuIcons'
import MenuItemCard from './MenuItemCard'

/**
 * Predictable regular CSS Grid menu display grouped by data-driven category
 * and subcategory order, with equal-size compact cards and empty states.
 */
function MenuGrid({
  items = [],
  groupedCategories,
  totalCatalogCount,
  hasActiveFilters,
  onResetFilters,
  cartQuantitiesById = {},
  onAddToCart,
  onIncrementCartItem,
  onDecrementCartItem,
  onOpenDetails,
  onSelectItem,
  canModifyOrders = true,
}) {
  function renderItemCard(item) {
    return (
      <MenuItemCard
        key={item.id}
        item={item}
        cartQuantity={cartQuantitiesById[item.id] || 0}
        onAddToCart={onAddToCart}
        onIncrementCartItem={onIncrementCartItem}
        onDecrementCartItem={onDecrementCartItem}
        onOpenDetails={onOpenDetails}
        onSelectItem={onSelectItem}
        canModifyOrders={canModifyOrders}
      />
    )
  }

  if (totalCatalogCount === 0) {
    return (
      <div className="orders-empty-state" role="status">
        <div className="orders-empty-state__icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.75">
            <path d="M4 6h16M4 12h16M4 18h10" strokeLinecap="round" />
          </svg>
        </div>
        <h3 className="orders-empty-state__title">Menu catalog is empty</h3>
        <p className="orders-empty-state__text">
          No menu items are currently available in this menu. Add items to start
          browsing dishes and beverages.
        </p>
      </div>
    )
  }

  const hasGroupedProp = Array.isArray(groupedCategories)
  const isEmptyResults = hasGroupedProp
    ? groupedCategories.length === 0
    : items.length === 0

  if (isEmptyResults) {
    return (
      <div className="orders-empty-state" role="status">
        <div className="orders-empty-state__icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.75">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" strokeLinecap="round" />
          </svg>
        </div>
        <h3 className="orders-empty-state__title">No matching menu items</h3>
        <p className="orders-empty-state__text">
          No dishes or beverages match your current menu, category, subcategory,
          search query, dietary, or availability filters.
        </p>
        {hasActiveFilters && (
          <button
            type="button"
            className="orders-empty-state__reset"
            onClick={onResetFilters}
          >
            Reset all filters
          </button>
        )}
      </div>
    )
  }

  if (!hasGroupedProp) {
    return (
      <div className="orders-pos-grid" data-item-count={items.length}>
        {items.map((item) => renderItemCard(item))}
      </div>
    )
  }

  return (
    <div className="orders-grouped-catalog">
      {groupedCategories.map((group) => {
        const headingId = `orders-group-${group.id}`
        const showSubcategories =
          Array.isArray(group.subcategories) &&
          group.subcategories.some((sub) => sub.id !== '_other')

        return (
          <section
            key={group.id}
            className="orders-category-group"
            aria-labelledby={headingId}
          >
            <header className="orders-category-group__header">
              <div className="orders-category-group__title-wrap">
                <span className="orders-category-group__icon" aria-hidden="true">
                  <CategoryIcon categoryId={group.id} size={18} />
                </span>
                <h2 id={headingId} className="orders-category-group__title">
                  {group.name}
                </h2>
              </div>
            </header>

            {showSubcategories ? (
              <div className="orders-pos-subcategory-stack">
                {group.subcategories.map((sub) => (
                  <div key={sub.id} className="orders-pos-subcategory-section">
                    <div className="orders-subcategory-group__header">
                      <h3 className="orders-subcategory-group__title">{sub.name}</h3>
                      <span className="orders-subcategory-group__count">
                        {sub.items.length}
                      </span>
                    </div>
                    <div className="orders-pos-grid" data-item-count={sub.items.length}>
                      {sub.items.map((item) => renderItemCard(item))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="orders-pos-grid" data-item-count={group.items.length}>
                {group.items.map((item) => renderItemCard(item))}
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}

export default MenuGrid
