import { CrestIcon } from './MenuIcons'
import { PREVIEW_STAFF, WORKSPACE_NAV, WORKSPACE_VIEWS as W, canOpenWorkspaceView } from '../ordersWorkspace'

const iconPaths = {
  dashboard: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  new: 'M12 5v14 M5 12h14',
  orders: 'M6 3h12v18l-3-2-3 2-3-2-3 2z M9 8h6 M9 12h6',
  tables: 'M3 12h18 M5 12V7h14v5 M6 12v6 M18 12v6',
  menu: 'M4 5h6c1 0 2 1 2 2v13c0-1-1-2-2-2H4z M20 5h-6c-1 0-2 1-2 2v13c0-1 1-2 2-2h6z',
  kitchen: 'M3 17h18 M5 15a7 7 0 0 1 14 0 M12 6V4 M2 20h20',
}

function WorkspaceIcon({ name }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={iconPaths[name]} />
    </svg>
  )
}

export function WorkspaceLink({ view, navigate, hrefFor, children, ...props }) {
  return (
    <a {...props} href={hrefFor(view)} onClick={(event) => {
      if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
        event.preventDefault()
        navigate(view)
      }
    }}>
      {children}
    </a>
  )
}

export function OrdersSidebar({ adapter, activeNav, navigate, hrefFor, actorRole }) {
  const name = adapter.actorLabel || (adapter.isFailClosed ? 'Staff access required' : 'Staff')
  const initials = name.split(/\s+/).slice(0, 2).map((word) => word[0]).join('').toUpperCase()
  const showKitchenInOrders = canOpenWorkspaceView(adapter, W.ACTIVE_ORDERS)
  const destinations = WORKSPACE_NAV.filter(({ view }) =>
    (view !== W.KITCHEN || !showKitchenInOrders) && canOpenWorkspaceView(adapter, view),
  )

  return (
    <aside className="orders-shell-sidebar">
      <div className="orders-shell-brand">
        <span className="orders-shell-brand__mark"><CrestIcon size={20} /></span>
        <div><strong>HRC POS</strong><small>Restaurant &amp; Café</small></div>
      </div>
      {destinations.length > 0 && (
        <nav className="orders-shell-nav" aria-label="Restaurant and Café">
          {destinations.map(({ view, label, icon }) => (
            <WorkspaceLink key={view} view={view} navigate={navigate} hrefFor={hrefFor}
              aria-current={activeNav === view ? 'page' : undefined}>
              <WorkspaceIcon name={icon} />
              <span>{label}</span>
            </WorkspaceLink>
          ))}
        </nav>
      )}
      <div className="orders-shell-profile">
        <span className="orders-shell-avatar" aria-hidden="true">{initials}</span>
        <div><strong>{name}</strong><small>{actorRole || 'Staff'}</small></div>
      </div>
    </aside>
  )
}

export function OrdersWorkspaceHeader({ activeNav, activeView, role, onRoleChange }) {
  const parent = activeNav !== activeView
    ? WORKSPACE_NAV.find(({ view }) => view === activeNav)?.label
    : null
  return (
    <header className="orders-shell-header" aria-label="Workspace controls">
      {parent && <span className="orders-shell-header__label">{parent}</span>}
      {onRoleChange && (
        <label className="orders-shell-role">
          Preview role
          <select value={role} onChange={(event) => onRoleChange(event.target.value)}>
            {Object.entries(PREVIEW_STAFF).map(([id, staff]) => (
              <option key={id} value={id}>{staff.role}</option>
            ))}
          </select>
        </label>
      )}
    </header>
  )
}
