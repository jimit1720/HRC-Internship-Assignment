import { makeSubcategorySelectionKey } from './filterControls'
import { CategoryIcon } from './MenuIcons'

/**
 * Shared sticky category and nested subcategory multi-select sidebar
 * used by both Browse Menu and Manage Menu workspaces.
 *
 * Subcategory checkboxes are nested directly beneath their selected parent
 * categories only, preserving multi-select and per-category membership filtering.
 *
 * @param {Object} props
 */
function CategorySidebar({
  sidebarId,
  headingId,
  title,
  totalCount,
  categories,
  selectedCategoryIds,
  groupedSubcategories,
  selectedSubcategoryIds,
  onSelectAllCategories,
  onToggleCategory,
  onToggleSubcategory,
  onResetSubcategories,
}) {
  const subcategoriesByCategory = new Map()
  if (Array.isArray(groupedSubcategories)) {
    for (const group of groupedSubcategories) {
      if (group && group.categoryId && Array.isArray(group.items) && group.items.length > 0) {
        subcategoriesByCategory.set(group.categoryId, group.items)
      }
    }
  }

  return (
    <aside id={sidebarId} className="orders-sidebar" aria-labelledby={headingId}>
      <div className="orders-sidebar__panel">
        <div className="orders-sidebar__header">
          <h2 id={headingId} className="orders-sidebar__title">
            {title}
          </h2>
          {(selectedCategoryIds.length > 0 || selectedSubcategoryIds.length > 0) && (
            <div className="orders-sidebar__header-actions">
              {selectedSubcategoryIds.length > 0 && typeof onResetSubcategories === 'function' && (
                <button
                  type="button"
                  className="orders-sidebar__reset"
                  onClick={onResetSubcategories}
                >
                  All Sections
                </button>
              )}
              {selectedCategoryIds.length > 0 && (
                <button
                  type="button"
                  className="orders-sidebar__reset"
                  onClick={onSelectAllCategories}
                >
                  Reset
                </button>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          className={`orders-sidebar__all-btn${
            selectedCategoryIds.length === 0 ? ' orders-sidebar__all-btn--active' : ''
          }`}
          aria-pressed={selectedCategoryIds.length === 0}
          onClick={onSelectAllCategories}
        >
          <span className="orders-sidebar__all-left">
            <span className="orders-category-option__icon" aria-hidden="true">
              <CategoryIcon categoryId="all" size={16} />
            </span>
            <span>All Categories</span>
          </span>
          <span
            className="orders-category-option__count"
            aria-label={`${totalCount} total items`}
          >
            {totalCount}
          </span>
        </button>

        <ul
          className="orders-category-list"
          aria-label="Filter menu by one or more categories"
        >
          {categories.map((category) => {
            const isSelected = selectedCategoryIds.includes(category.id)
            const nestedSubcategories = isSelected
              ? subcategoriesByCategory.get(category.id) || []
              : []

            return (
              <li key={category.id} className="orders-category-tree-item">
                <label
                  className={`orders-category-option${
                    isSelected ? ' orders-category-option--active' : ''
                  }`}
                >
                  <input
                    type="checkbox"
                    className="orders-category-option__checkbox"
                    checked={isSelected}
                    onChange={() => onToggleCategory(category.id)}
                  />
                  <span className="orders-category-option__icon" aria-hidden="true">
                    <CategoryIcon categoryId={category.id} size={16} />
                  </span>
                  <span className="orders-category-option__name">{category.name}</span>
                  <span
                    className="orders-category-option__count"
                    aria-label={`${category.totalCount} items`}
                  >
                    {category.totalCount}
                  </span>
                </label>

                {isSelected && nestedSubcategories.length > 0 && (
                  <ul
                    className="orders-subcategory-check-list orders-subcategory-check-list--nested"
                    aria-label={`${category.name} subcategories`}
                  >
                    {nestedSubcategories.map((sub) => {
                      const selectionKey = makeSubcategorySelectionKey(category.id, sub.id)
                      const isSubSelected =
                        selectedSubcategoryIds.includes(selectionKey) ||
                        selectedSubcategoryIds.includes(sub.id)

                      return (
                        <li key={selectionKey}>
                          <label
                            className={`orders-subcategory-option${
                              isSubSelected ? ' orders-subcategory-option--active' : ''
                            }`}
                          >
                            <input
                              type="checkbox"
                              className="orders-category-option__checkbox"
                              checked={isSubSelected}
                              onChange={() => onToggleSubcategory(sub.id, category.id)}
                            />
                            <span className="orders-subcategory-option__name">
                              {sub.name}
                            </span>
                            <span
                              className="orders-category-option__count"
                              aria-label={`${sub.totalCount} items`}
                            >
                              {sub.totalCount}
                            </span>
                          </label>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      </div>
    </aside>
  )
}

export default CategorySidebar
