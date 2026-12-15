import { formatStaffOrderNumber } from '../../../services/orderSessionService.js'
import { useEffect, useRef, useState } from 'react'
import { TABLE_STATUS } from '../../../services/tableOccupancy'
import { summarizeWorkspaceTables } from '../tableWorkspace'

export function TableStatus({ status }) {
  return <span className="orders-table-status" data-status={status}>{status || 'Occupancy unconfirmed'}</span>
}

function TableCard({ table, selected, onSelect }) {
  const guestCount = table.occupancy?.guestCount

  return (
    <button type="button" className="orders-table-card" aria-pressed={selected} onClick={onSelect}>
      <span className="orders-table-card__top">
        <strong>{table.code}</strong>
        <span>{table.seatCapacity ? `${table.seatCapacity} seats` : 'Capacity unknown'}</span>
      </span>
      <TableStatus status={table.status} />
      {table.status === TABLE_STATUS.OCCUPIED && (
        <span className="orders-table-card__party">
          {guestCount ? `${guestCount} ${guestCount === 1 ? 'guest' : 'guests'}` : 'Guests unrecorded'}
          {table.occupancy.serverName && <span>{table.occupancy.serverName}</span>}
        </span>
      )}
    </button>
  )
}

function SelectedTable({ table, onClose, canCreate, canManage, canCloseSession, onChangeStatus, onNewOrder,
  onAddRound, onInspectSession, onResolveSession }) {
  const [guestCount, setGuestCount] = useState(table.occupancy?.guestCount ?? table.session?.destination?.guestCount ?? 1)
  const [feedback, setFeedback] = useState(null)
  const headingRef = useRef(null)
  const mobileBackRef = useRef(null)
  const occupied = table.status === TABLE_STATUS.OCCUPIED
  const hasMultipleSessions = table.openSessions.length > 1
  const canContinue = canCreate && !table.earlierParty && !hasMultipleSessions
  const nextStatus = occupied ? TABLE_STATUS.CLEANING : TABLE_STATUS.AVAILABLE

  useEffect(() => {
    if (mobileBackRef.current?.getClientRects().length) {
      headingRef.current?.focus()
    }
  }, [])

  async function report(action, success = '') {
    const result = await action
    setFeedback(result?.ok ? { text: success } : { text: result?.error || 'Could not complete this action.', error: true })
  }

  return (
    <aside className="orders-ops-panel orders-table-details" aria-labelledby="orders-table-details-title"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose(Boolean(mobileBackRef.current?.getClientRects().length))
      }}>
      <div className="orders-table-card__top">
        <h2 id="orders-table-details-title" ref={headingRef} tabIndex={-1}>{table.code}</h2>
        <button type="button" className="orders-btn orders-btn--secondary orders-table-close__desktop"
          onClick={() => onClose(false)} aria-label="Close table details">Close</button>
        <button type="button" ref={mobileBackRef} className="orders-btn orders-btn--secondary orders-table-close__mobile"
          onClick={() => onClose(true)}>Back to Tables</button>
      </div>
      <TableStatus status={table.status} />
      <dl className="orders-table-details__facts">
        <div><dt>Location</dt><dd>{table.zone || 'Unassigned'}</dd></div>
        <div><dt>Seating capacity</dt><dd>{table.seatCapacity ?? 'Unrecorded'}</dd></div>
        <div><dt>Guests</dt><dd>{table.occupancy?.guestCount ?? '—'}</dd></div>
        <div><dt>Server</dt><dd>{table.occupancy?.serverName || '—'}</dd></div>
      </dl>
      {table.session && (
        <section className="orders-table-details__session">
          <h3>{table.earlierParty ? 'Earlier dining session' : 'Open dining session'}</h3>
          {table.earlierParty && <p>Review and close this session before taking orders for a new party.</p>}
          {hasMultipleSessions && <p>Review the open sessions before adding orders for this table.</p>}
          {table.openSessions.map((session) => (
            <div className="orders-table-details__actions" key={session.sessionId}>
              <button type="button" className="orders-btn orders-btn--secondary"
                onClick={(event) => onInspectSession(session.sessionId, event.currentTarget)}>
                View session ({session.orderIds.length} {session.orderIds.length === 1 ? 'order' : 'orders'})
              </button>
              {table.earlierParty && canCloseSession && (
                <button type="button" className="orders-btn orders-btn--secondary"
                  onClick={() => report(onResolveSession(session.sessionId), 'Session closed.')}>Close session</button>
              )}
            </div>
          ))}
          {table.orders.length > 0 && <p className="orders-table-details__references">
            {table.orders.slice(0, 3).map(({ orderNumber }) => formatStaffOrderNumber(orderNumber)).join(', ')}
            {table.orders.length > 3 && ` +${table.orders.length - 3} more`}
          </p>}
        </section>
      )}
      {(canManage || (canContinue && !table.session)) && (
        <label className="orders-table-details__guests">
          Guest count
          <input type="number" min="1" max={table.seatCapacity ?? 99} step="1" value={guestCount}
            onChange={(event) => { setGuestCount(event.target.value); setFeedback(null) }} />
        </label>
      )}
      <div className="orders-table-details__actions">
        {canContinue && (
          <button type="button" className="orders-btn orders-btn--primary"
            onClick={() => report(table.session ? onAddRound(table.session.sessionId) : onNewOrder(table.id, guestCount))}>
            {table.draft ? 'Resume Order' : table.session ? 'Add Round' : 'New Order'}
          </button>
        )}
        {canManage && (
          <button type="button" className="orders-btn orders-btn--secondary"
            onClick={() => report(onChangeStatus(table.id, TABLE_STATUS.OCCUPIED, guestCount),
              occupied ? 'Guest count updated.' : 'Guests seated.')}>
            {occupied ? 'Update Guests' : 'Seat Guests'}
          </button>
        )}
        {canManage && table.status !== TABLE_STATUS.AVAILABLE && (
          <button type="button" className="orders-btn orders-btn--secondary"
            onClick={() => report(onChangeStatus(table.id, nextStatus))}>
            {occupied ? 'Start Cleaning' : 'Mark Available'}
          </button>
        )}
      </div>
      {canManage && occupied && (
        <button type="button" className="orders-btn orders-btn--secondary orders-table-details__correction"
          onClick={() => report(onChangeStatus(table.id, TABLE_STATUS.AVAILABLE))}>Correct to Available</button>
      )}
      {feedback?.text && <p role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    </aside>
  )
}

export function OrdersTables({ tables, tableId, filter, onNavigate, storeError, ...details }) {
  const counts = summarizeWorkspaceTables(tables)
  const selected = tables.find(({ id }) => id === tableId)
  const sections = Map.groupBy(tables.filter(({ status }) => !filter || status === filter),
    ({ zone }) => zone || 'Tables')

  function closeDetails(returnToList) {
    onNavigate(filter, null, returnToList)
    document.getElementById('orders-tables-title')?.focus({ preventScroll: returnToList })
  }

  return (
    <section className="orders-shell-section orders-tables-page" aria-labelledby="orders-tables-title">
      <div className="orders-shell-page-heading">
        <h1 id="orders-tables-title" tabIndex={-1}>Tables</h1>
      </div>
      {storeError && <p role="alert">{storeError}</p>}
      {tables.length === 0 ? <p>No tables available.</p> : (
        <>
          <div className="orders-table-filters" role="group" aria-label="Filter tables by occupancy">
            <button type="button" className="orders-btn orders-btn--secondary" aria-pressed={!filter}
              onClick={() => onNavigate(null, null)}>All tables <b>{tables.length}</b></button>
            {Object.entries(counts).map(([status, count]) => (
              <button type="button" className="orders-btn orders-btn--secondary" key={status}
                aria-pressed={filter === status} onClick={() => onNavigate(status, null)}>
                <TableStatus status={status} /> <b>{count}</b>
              </button>
            ))}
          </div>
          <div className="orders-tables-layout" data-selected={Boolean(selected)}>
            <div className="orders-table-groups">
              {sections.size === 0 && <p>No tables match this filter.</p>}
              {[...sections].map(([zone, items]) => (
                <section key={zone}>
                  <h2>{zone}</h2>
                  <div className="orders-table-grid">
                    {items.map((table) => <TableCard key={table.id} table={table}
                      selected={table.id === tableId} onSelect={() => onNavigate(filter, table.id)} />)}
                  </div>
                </section>
              ))}
            </div>
            {selected && <SelectedTable key={selected.id} table={selected} onClose={closeDetails} {...details} />}
          </div>
        </>
      )}
    </section>
  )
}
