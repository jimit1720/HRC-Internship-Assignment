import { CategoryIcon } from './MenuIcons'

/**
 * Reusable hospitality category selector card.
 *
 * @param {Object} props
 * @param {{ id: string, name: string, totalCount: number }} props.category
 * @param {boolean} props.isSelected
 * @param {(categoryId: string) => void} props.onSelect
 * @param {(event: import('react').KeyboardEvent<HTMLButtonElement>) => void} [props.onKeyDown]
 * @param {(node: HTMLButtonElement | null) => void} [props.buttonRef]
 */
function CategoryCard({ category, isSelected, onSelect, onKeyDown, buttonRef }) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className={`orders-category-card${isSelected ? ' orders-category-card--active' : ''}`}
      aria-pressed={isSelected}
      onClick={() => onSelect(category.id)}
      onKeyDown={onKeyDown}
    >
      <span className="orders-category-card__top">
        <span className="orders-category-card__icon" aria-hidden="true">
          <CategoryIcon categoryId={category.id} size={17} />
        </span>
        <span className="orders-category-card__count" aria-label={`${category.totalCount} items`}>
          {category.totalCount}
        </span>
      </span>

      <span className="orders-category-card__name">{category.name}</span>
    </button>
  )
}

export default CategoryCard
