import { formatStaffOrderNumber } from '../../../services/orderSessionService.js'
import { compactOrderDestination } from '../compactOrders'
import { selectOrdersDashboard } from '../ordersDashboard'
import { WORKSPACE_VIEWS as W } from '../ordersWorkspace'
import { WorkspaceLink } from './OrdersWorkspaceShell'

const formatCurrency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })

function Breakdown({ entries }) {
  return (
    <dl className="orders-ops-breakdown">
      {entries.map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}
    </dl>
  )
}

export function OrdersDashboard({ store, tables, storeError, navigate, hrefFor, cutoffMinutes,
  showTables, showKitchen }) {
  const data = selectOrdersDashboard(store, tables, { cutoffMinutes, showKitchen })
  const tickStep = Math.max(1, Math.ceil(Math.max(...data.bars.map(({ count }) => count)) / 4))
  const highest = tickStep * 4
  const unknownOccupancy = data.tableCount - Object.values(data.occupancy).reduce((sum, count) => sum + count, 0)
  const occupancy = Object.entries(data.occupancy).map(([label, count], index) => ({
    label, count, color: ['#377963', '#b66b3d', '#5870a0'][index],
  }))
  if (unknownOccupancy > 0) occupancy.push({ label: 'Unconfirmed', count: unknownOccupancy, color: '#a0a8aa' })

  return (
    <section className="orders-shell-section orders-dashboard" aria-labelledby="orders-dashboard-title">
      <div className="orders-shell-page-heading">
        <h1 id="orders-dashboard-title">Dashboard</h1>
      </div>
      {storeError ? <p role="alert">{storeError}</p> : (
        <>
          <dl className="orders-shell-metrics orders-dashboard__metrics">
            <div><dt>Orders submitted today</dt><dd>{data.submitted}</dd></div>
            <div><dt>Open dining sessions</dt><dd>{data.openDining}</dd></div>
            <div><dt>Subtotal at submission</dt><dd>{formatCurrency.format(data.subtotalPaise / 100)}</dd></div>
            <div><dt>Bills settled today</dt><dd>{data.paid + data.charged}</dd></div>
          </dl>
          <div className="orders-dashboard__grid" data-tables={showTables}>
            <section className="orders-ops-panel">
              <h2>Orders sent by time</h2>
              <p className="orders-dashboard__caption">{data.submitted ? 'Orders per four-hour period' : 'No orders sent this business day'}</p>
              <div className="orders-dashboard__plot">
                <div className="orders-dashboard__axis" aria-hidden="true">
                  {[4, 3, 2, 1, 0].map((step) => <span key={step}>{step * tickStep}</span>)}
                </div>
                <ol className="orders-dashboard__chart" aria-label="Order counts in four-hour periods this business day">
                  {data.bars.map(({ time, count }) => (
                    <li key={time}>
                      <div aria-hidden="true">{count > 0 && <i style={{ height: `${count / highest * 100}%` }}><b>{count}</b></i>}</div>
                      <span>{time}<span className="orders-dashboard__sr">, {count} {count === 1 ? 'order' : 'orders'}</span></span>
                    </li>
                  ))}
                </ol>
              </div>
            </section>
            {showTables && (
              <section className="orders-ops-panel">
                <div className="orders-table-card__top">
                  <h2>Table occupancy</h2>
                  <WorkspaceLink className="orders-dashboard__order" view={W.TABLES} navigate={navigate} hrefFor={hrefFor}>View Tables</WorkspaceLink>
                </div>
                {data.tableCount ? (
                  <>
                    <p className="orders-dashboard__caption"><strong>{data.occupancy.Occupied} / {data.tableCount}</strong> occupied</p>
                    <div className="orders-dashboard__occupancy" aria-hidden="true">
                      {occupancy.filter(({ count }) => count > 0).map(({ label, count, color }) => (
                        <span key={label} style={{ flex: count, background: color }} />
                      ))}
                    </div>
                    <dl className="orders-ops-breakdown">
                      {occupancy.map(({ label, count, color }) => (
                        <div key={label}><dt><span className="orders-dashboard__swatch" style={{ background: color }} />{label}</dt><dd>{count}</dd></div>
                      ))}
                    </dl>
                  </>
                ) : <p>No tables available.</p>}
              </section>
            )}
          </div>
          <div className="orders-dashboard__summary">
            <section className="orders-ops-panel">
              <h2>Recent orders</h2>
              {!data.recent.length ? <p>No orders have been sent to the kitchen.</p> : (
                <ul className="orders-dashboard__recent">
                  {data.recent.map(({ order, progress }) => (
                    <li key={order.orderId}>
                      <button type="button" className="orders-dashboard__order"
                        onClick={() => navigate(W.ACTIVE_ORDERS, order.orderId)}>{formatStaffOrderNumber(order.orderNumber)}</button>
                      <span>{compactOrderDestination(order)}</span>
                      {progress && <small>{progress}</small>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
              {showKitchen && (
                <section className="orders-ops-panel">
                  <h2>Kitchen &amp; fulfillment</h2>
                  <Breakdown entries={Object.entries(data.kitchen)} />
                </section>
              )}
              <section className="orders-ops-panel">
                <h2>Settlement breakdown</h2>
                <Breakdown entries={[[ 'Confirmed payment', data.paid ], [ 'Charged to room', data.charged ]]} />
              </section>
          </div>
        </>
      )}
    </section>
  )
}
