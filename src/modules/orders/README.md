# Restaurant & Café Orders

The module supports Dine-In, Takeaway and Room Service, with menu management, order entry, kitchen tickets, table sessions, fulfillment and billing handoff.

## Run locally

Use Node.js compatible with the repository's Vite version.

```powershell
npm.cmd ci
npm.cmd run dev
```

Open `/orders-preview.html` at the Vite address. This standalone entry uses demo data and a role selector. The shared `/` entry belongs to the portal.

```powershell
node --test --test-concurrency=1 'src/modules/orders/*.test.js'
npm.cmd run lint
npm.cmd run build
node --input-type=module -e "import { build } from 'vite'; await build({ build: { outDir: 'dist/orders', rolldownOptions: { input: 'orders-preview.html' } } })"
```

Run the Orders tests sequentially because they share Vite's SSR cache. Serve the standalone build from `dist/orders` as its own web root.

## Staff workflow

1. Choose a service and enter the table, pickup or room details. Add Restaurant or Café items to one cart, then review and submit the order.
2. As Chef, accept or decline the ticket. Accepted tickets progress from Cooking to Ready.
3. As Waiter, Cashier or management, mark Ready orders Served, Collected or Delivered. Unpaid orders remain active after fulfillment.
4. As Cashier or management, bill and settle eligible orders or confirm a room charge. Multiple dining rounds keep separate kitchen tickets and share an eligible session bill. Close the session once its orders are fulfilled and settled. Table occupancy is managed separately.
5. Use Orders History for completed and cancelled orders. Admin and Manager can manage the menu, including availability and deletion.

## Host integration

Mount `OrdersWorkspacePage` from the [module index](index.js). The host owns route registration and the portal shell. Pass `permissionAdapter`, `billingAdapter`, `tableAdapter`, `roomAdapter`, and `actorRole`. The permission adapter supplies `actorRef` and `actorLabel`. Integrated mode rejects demo adapters and checks capabilities at routes and mutations. See [permissions](../../services/ordersPermissionAdapter.js) and [adapter validation](../../services/ordersHostContract.js).

| Service | Responsibility |
| --- | --- |
| [Order Session](../../services/orderSessionService.js) | Cart snapshots, dining sessions, takeaway tokens, kitchen tickets, fulfillment and cancellation history |
| [Billing](../../services/orderBillingContract.js) | Billing and settlement intents, idempotent retries, and reconciliation guards |
| [Service Selection](../../services/serviceSelectionService.js) | Table and room destinations, service selection and adapter catalogs |
| [Menu](../../services/ordersService.js) | Catalog validation, management and persistence |
| [Writer Lock](../../services/ordersWriteLock.js) | Same-origin write serialization in the browser |

Browser records are stored in LocalStorage. An IndexedDB transaction serializes writes across tabs of the same origin and browser profile. If calling mutating services directly, use the exported `withOrdersWriteLock` helper and load the current Orders store inside its synchronous callback.

Billing adapters return synchronous outcomes and must honor `idempotencyKey` and `payloadIdentity`. An uncertain retry reuses its original payload. Reconcile uncertain outcomes and bills on declined orders before modifying affected orders. The host supplies live identity, Billing, Rooms/PMS, production occupancy, business-day configuration and shared persistence.

Menu cards render text only. The [media fixture](data/menuImageManifest.json) retains source and license metadata used by regression tests.
