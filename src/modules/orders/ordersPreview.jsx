import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ORDERS_RUNTIME_MODES } from '../../services/ordersPermissionAdapter'
import OrdersPage from './OrdersPage'

const rootElement = document.getElementById('orders-preview-root')

if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <OrdersPage workspace previewRoleSelector runtimeMode={ORDERS_RUNTIME_MODES.PREVIEW} />
    </StrictMode>,
  )
}
