/**
 * Purposeful hospitality SVG icons and honest placeholder emblems for the Orders module.
 * All icons are decorative (`aria-hidden="true"`, `focusable="false"`).
 */

export function CrestIcon({ size = 16 }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4 13.5h12" />
      <path d="M5 13.5a5 5 0 0 1 10 0" />
      <path d="M10 6.5V5" />
      <circle cx="10" cy="4.25" r="0.75" fill="currentColor" stroke="none" />
      <path d="M3 16h14" />
    </svg>
  )
}

export function SearchIcon({ size = 18 }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="9" cy="9" r="5.75" />
      <path d="M13.25 13.25 17 17" />
    </svg>
  )
}

export function ClockIcon({ size = 14 }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.75V8l2.25 1.5" />
    </svg>
  )
}

export function PortionIcon({ size = 14 }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2.5 9.5h11a5.5 5.5 0 0 1-11 0Z" />
      <path d="M4.5 13h7" />
      <path d="M8 4.5V6.5" />
    </svg>
  )
}

export function StationIcon({ size = 14 }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M8.5 2.25c1.5 1.75 3.25 3.4 3.25 6A3.75 3.75 0 1 1 4.25 8.25c0-1.35.65-2.65 1.65-3.65.15 1.25.95 1.95 1.75 2.2-.2-1.5.15-3.1.85-4.55Z" />
    </svg>
  )
}

export function CategoryIcon({ categoryId, size = 18 }) {
  const shared = {
    viewBox: '0 0 20 20',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.6',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    focusable: 'false',
  }

  switch (categoryId) {
    case 'all':
      return (
        <svg {...shared}>
          <rect x="3.25" y="3.25" width="5.5" height="5.5" rx="1.25" />
          <rect x="11.25" y="3.25" width="5.5" height="5.5" rx="1.25" />
          <rect x="3.25" y="11.25" width="5.5" height="5.5" rx="1.25" />
          <rect x="11.25" y="11.25" width="5.5" height="5.5" rx="1.25" />
        </svg>
      )
    case 'starters':
      return (
        <svg {...shared}>
          <path d="M5 14.5 15 4.5" />
          <circle cx="8" cy="11.5" r="1.4" />
          <circle cx="11.5" cy="8" r="1.4" />
          <path d="M4 16h12" />
        </svg>
      )
    case 'mains':
      return (
        <svg {...shared}>
          <path d="M3.5 13h13" />
          <path d="M4.75 13a5.25 5.25 0 0 1 10.5 0" />
          <path d="M10 6V4.5" />
          <path d="M5.5 15.5h9" />
        </svg>
      )
    case 'rice-dal':
    case 'breads-rice':
      return (
        <svg {...shared}>
          <path d="M3.5 10.5h13a6.5 6.5 0 0 1-13 0Z" />
          <path d="M6.5 7.5c.35-1.15 1.15-1.75 1.5-2.75" />
          <path d="M10 7.5c.35-1.15 1.15-1.75 1.5-2.75" />
          <path d="M13.5 7.5c.35-1.15 1.15-1.75 1.5-2.75" />
        </svg>
      )
    case 'breads':
      return (
        <svg {...shared}>
          <ellipse cx="10" cy="11" rx="6.5" ry="4" />
          <path d="M6.5 9.5 8 12.5" />
          <path d="M10 8.5 11.25 12" />
          <path d="M13 9.5 14 11.5" />
        </svg>
      )
    case 'accompaniments':
      return (
        <svg {...shared}>
          <path d="M3.5 11.5h6a3 3 0 0 1-6 0Z" />
          <path d="M11.5 6.5h4.5l-.6 8a1 1 0 0 1-1 .9h-1.3a1 1 0 0 1-1-.9l-.6-8Z" />
          <path d="M13.75 6.5V4.5" />
        </svg>
      )
    case 'drinks':
    case 'beverages':
      return (
        <svg {...shared}>
          <path d="M5.5 5.5h8l-.9 10a1.2 1.2 0 0 1-1.2 1H7.6a1.2 1.2 0 0 1-1.2-1l-.9-10Z" />
          <path d="M11 5.5 12.75 2.75H15" />
          <path d="M6.25 9.5h6.5" />
        </svg>
      )
    case 'pizza':
      return (
        <svg {...shared}>
          <path d="M10 3.25 16.5 15.5a11 11 0 0 1-13 0L10 3.25Z" />
          <circle cx="9.25" cy="10.25" r="1" />
          <circle cx="11.75" cy="12.25" r="0.9" />
        </svg>
      )
    case 'pasta':
      return (
        <svg {...shared}>
          <path d="M3.5 12h13a5.5 5.5 0 0 1-11 0" />
          <path d="M5.5 10c1.5-2.5 3.5-2.5 4.5 0s3 2.5 4.5 0" />
          <path d="M6.5 6.5h7" />
        </svg>
      )
    case 'burgers':
      return (
        <svg {...shared}>
          <path d="M4.5 9a5.5 5.5 0 0 1 11 0H4.5Z" />
          <path d="M4 11.75h12" />
          <path d="M4.75 14.25h10.5a1.5 1.5 0 0 1-1.5 1.5h-7.5a1.5 1.5 0 0 1-1.5-1.5Z" />
        </svg>
      )
    case 'sandwiches':
      return (
        <svg {...shared}>
          <path d="M4 14.5 15.5 6.5v8H4Z" />
          <path d="M6.5 14.5 15.5 9" />
        </svg>
      )
    case 'snacks-fries':
      return (
        <svg {...shared}>
          <path d="M5.5 9.5h9l-1 6.5h-7l-1-6.5Z" />
          <path d="M7.25 9.5V5" />
          <path d="M10 9.5V4" />
          <path d="M12.75 9.5V5.5" />
        </svg>
      )
    case 'bakery':
    case 'cafe-bakery':
      return (
        <svg {...shared}>
          <path d="M4.5 12.5c0-3 2.5-5.5 5.5-5.5s5.5 2.5 5.5 5.5a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2Z" />
          <path d="M7.5 8.5 8.5 12" />
          <path d="M12.5 8.5 11.5 12" />
        </svg>
      )
    case 'coffee':
      return (
        <svg {...shared}>
          <path d="M4 9h9v4.25A3.25 3.25 0 0 1 9.75 16.5H7.25A3.25 3.25 0 0 1 4 13.25V9Z" />
          <path d="M13 10h1.5a2 2 0 0 1 0 4H13" />
          <path d="M6.5 6.25c0-.9.6-1.35.6-2.25" />
          <path d="M10 6.25c0-.9.6-1.35.6-2.25" />
        </svg>
      )
    case 'tea':
      return (
        <svg {...shared}>
          <path d="M4.5 10h8.5v2.75A3.75 3.75 0 0 1 9.25 16.5h-1A3.75 3.75 0 0 1 4.5 12.75V10Z" />
          <path d="M13 10.75h1.5a1.75 1.75 0 0 1 0 3.5H13" />
          <path d="M9 7.5c0-1.5 1.5-2.75 3-3-.25 1.5-1.25 2.75-3 3Z" />
        </svg>
      )
    case 'desserts':
      return (
        <svg {...shared}>
          <path d="M4.5 10.5 10 4.5l5.5 6v5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-5Z" />
          <path d="M4.5 12.5h11" />
          <circle cx="10" cy="4.25" r="1.1" />
        </svg>
      )
    default:
      return (
        <svg {...shared}>
          <path d="M6 3.5v6.5m0 0v6.5m0-6.5h2.5" />
          <path d="M14 3.5v13" />
          <path d="M11.5 3.5v3.75a2.5 2.5 0 0 0 5 0V3.5" />
        </svg>
      )
  }
}

export function DishFallbackArt({ categoryId }) {
  return (
    <div className="orders-item-card__fallback" aria-hidden="true">
      <div className="orders-item-card__fallback-ring">
        <CategoryIcon categoryId={categoryId} size={28} />
      </div>
      <span className="orders-item-card__fallback-label">Photo Coming Soon</span>
    </div>
  )
}

export function CartIcon({ size = 18 }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2.5 3.5h2.2l1.6 8.2a1.2 1.2 0 0 0 1.18.97h7.32a1.2 1.2 0 0 0 1.16-.9l1.24-4.77H5.4" />
      <circle cx="8.2" cy="16.2" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="14.6" cy="16.2" r="1.15" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function CloseIcon({ size = 18 }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M5 5l10 10M15 5 5 15" />
    </svg>
  )
}

export function TrashIcon({ size = 15 }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3 4.25h10" />
      <path d="M6.25 4.25V3a1 1 0 0 1 1-1h1.5a1 1 0 0 1 1 1v1.25" />
      <path d="M4.5 4.25 5.1 13a1 1 0 0 0 1 .93h3.8a1 1 0 0 0 1-.93l.6-8.75" />
    </svg>
  )
}

export function FilterIcon({ size = 16 }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3 5h14M5.5 10h9M8 15h4" />
    </svg>
  )
}

export function ChevronDownIcon({ size = 16 }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="m5.5 7.5 4.5 5 4.5-5" />
    </svg>
  )
}

export function ArrowLeftIcon({ size = 16 }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M15.5 10h-11" />
      <path d="m9.5 5-5 5 5 5" />
    </svg>
  )
}

export function ServiceTypeIcon({ serviceType, size = 20 }) {
  const shared = {
    viewBox: '0 0 20 20',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.6',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    focusable: 'false',
  }

  switch (serviceType) {
    case 'dine-in':
      return (
        <svg {...shared}>
          <path d="M3.5 10h13" />
          <path d="M10 10v6.5" />
          <path d="M7 16.5h6" />
          <path d="M5.5 10V6.5a1.5 1.5 0 0 1 3 0V10" />
          <path d="M11.5 10V6.5a1.5 1.5 0 0 1 3 0V10" />
        </svg>
      )
    case 'takeaway':
      return (
        <svg {...shared}>
          <path d="M5 7h10l1 9.5H4L5 7Z" />
          <path d="M7.5 7V5.25a2.5 2.5 0 0 1 5 0V7" />
        </svg>
      )
    case 'room-service':
      return (
        <svg {...shared}>
          <path d="M3 13.5h14" />
          <path d="M4.5 13.5a5.5 5.5 0 0 1 11 0" />
          <path d="M10 6.5V5" />
          <circle cx="10" cy="4.25" r="0.85" fill="currentColor" stroke="none" />
          <path d="M2.5 16h15" />
        </svg>
      )
    default:
      return <CrestIcon size={size} />
  }
}

export function InfoIcon({ size = 15 }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="8" cy="8" r="6" />
      <path d="M8 7.25v3.5" />
      <circle cx="8" cy="5" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function EditIcon({ size = 14 }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M11.5 2.5a1.4 1.4 0 0 1 2 2L5.25 12.75l-2.75.75.75-2.75L11.5 2.5Z" />
    </svg>
  )
}
