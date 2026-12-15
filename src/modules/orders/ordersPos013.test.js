import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { addItemToCart } from '../../services/cartService.js'
import {
  amendConfirmedOrderService,
  confirmDraftOrderToKitchen,
  createDraftOrder,
  createEmptyOrderSessionStore,
  formatDestinationSummary,
  formatLocalDateInputValue,
  formatScheduledPickupDisplay,
  splitScheduledDateTime,
  updateOrderCartItemNote,
  validateServiceFormInput,
} from '../../services/orderSessionService.js'
import {
  createOrdersPermissionAdapter,
  ORDERS_PERMISSIONS,
  ORDERS_RUNTIME_MODES,
} from '../../services/ordersPermissionAdapter.js'
import {
  createDemoPreviewRoomCatalogAdapter,
  createDemoPreviewTableCatalogAdapter,
  listServiceRooms,
  listServiceTables,
  SERVICE_TYPES,
  TAKEAWAY_PICKUP_PREFERENCES,
} from '../../services/serviceSelectionService.js'
import menuItemsSeed from '../../data/menuItems.seed.json' with { type: 'json' }

describe('Task 013 (ORD-013-01) UI/UX, responsive polish & scheduled takeaway date/time', () => {
  let viteServer
  let ServiceEntryView
  let ServiceDetailsForm
  let ReviewOrderView
  let OrderCartContent
  let InlineServiceAmendmentEditor

  before(async () => {
    viteServer = await createServer({
      server: { middlewareMode: true },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true },
    })
    ServiceEntryView = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/ServiceEntryView.jsx')
    ).default
    ServiceDetailsForm = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/ServiceDetailsForm.jsx')
    ).default
    ReviewOrderView = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/ReviewOrderView.jsx')
    ).default
    OrderCartContent = (
      await viteServer.ssrLoadModule('/src/modules/orders/components/OrderCartContent.jsx')
    ).default
    InlineServiceAmendmentEditor = (
      await viteServer.ssrLoadModule(
        '/src/modules/orders/components/InlineServiceAmendmentEditor.jsx',
      )
    ).default
  })

  after(async () => {
    if (viteServer) {
      await viteServer.close()
    }
  })

  it('validates scheduled takeaway local date + time while preserving HH:MM backward compatibility', () => {
    const fixedNow = new Date(2026, 11, 13, 14, 0, 0, 0) // 2026-12-13 14:00 local

    // Local date formatter uses local calendar fields (not UTC shift)
    assert.equal(formatLocalDateInputValue(fixedNow), '2026-12-13')

    // Backward compatibility: HH:MM only (no scheduledDate field) stays HH:MM
    const legacyValid = validateServiceFormInput(
      SERVICE_TYPES.TAKEAWAY,
      {
        pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED,
        scheduledTime: '16:45',
      },
      { nowDate: fixedNow },
    )
    assert.equal(legacyValid.ok, true)
    assert.equal(legacyValid.normalizedDetails.scheduledTime, '16:45')
    assert.equal(
      formatDestinationSummary(SERVICE_TYPES.TAKEAWAY, {
        ...legacyValid.normalizedDetails,
        takeawayToken: 'TK-101',
      }),
      'Takeaway · TK-101 · Scheduled 16:45',
    )

    // Date + time: future calendar date with morning time succeeds
    const nextDayValid = validateServiceFormInput(
      SERVICE_TYPES.TAKEAWAY,
      {
        pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED,
        scheduledDate: '2026-12-14',
        scheduledTime: '09:30',
      },
      { nowDate: fixedNow },
    )
    assert.equal(nextDayValid.ok, true)
    assert.equal(nextDayValid.normalizedDetails.scheduledTime, '2026-12-14T09:30')
    assert.match(
      formatScheduledPickupDisplay(nextDayValid.normalizedDetails.scheduledTime),
      /14 Dec 2026, 09:30/,
    )

    // Past calendar date rejected
    const pastDate = validateServiceFormInput(
      SERVICE_TYPES.TAKEAWAY,
      {
        pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED,
        scheduledDate: '2026-12-12',
        scheduledTime: '18:00',
      },
      { nowDate: fixedNow },
    )
    assert.equal(pastDate.ok, false)
    assert.match(pastDate.fieldErrors.scheduledDate, /past/i)

    // Invalid calendar rollover date rejected
    const invalidCalendarDate = validateServiceFormInput(
      SERVICE_TYPES.TAKEAWAY,
      {
        pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED,
        scheduledDate: '2026-02-30',
        scheduledTime: '18:00',
      },
      { nowDate: fixedNow },
    )
    assert.equal(invalidCalendarDate.ok, false)
    assert.match(invalidCalendarDate.fieldErrors.scheduledDate, /valid/i)

    // Same-day past time rejected
    const sameDayPastTime = validateServiceFormInput(
      SERVICE_TYPES.TAKEAWAY,
      {
        pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED,
        scheduledDate: '2026-12-13',
        scheduledTime: '13:30',
      },
      { nowDate: fixedNow },
    )
    assert.equal(sameDayPastTime.ok, false)
    assert.match(sameDayPastTime.fieldErrors.scheduledTime, /future/i)

    // Missing date rejected when date input is used
    const missingDate = validateServiceFormInput(
      SERVICE_TYPES.TAKEAWAY,
      {
        pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED,
        scheduledDate: '',
        scheduledTime: '18:00',
      },
      { nowDate: fixedNow },
    )
    assert.equal(missingDate.ok, false)
    assert.ok(missingDate.fieldErrors.scheduledDate)

    // splitScheduledDateTime handles both ISO-local and legacy HH:MM
    assert.deepEqual(splitScheduledDateTime('2026-12-14T09:30', fixedNow), {
      scheduledDate: '2026-12-14',
      scheduledTime: '09:30',
    })
    assert.deepEqual(splitScheduledDateTime('16:45', fixedNow), {
      scheduledDate: '2026-12-13',
      scheduledTime: '16:45',
    })
  })

  it('forwards scheduledDate in table-linked takeaway amendment while preserving token/session rules', () => {
    const fixedNow = new Date(2026, 11, 13, 14, 0, 0, 0)
    const originalWindow = globalThis.window
    const memStorage = new Map()
    globalThis.window = {
      localStorage: {
        getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
        setItem: (k, v) => memStorage.set(k, String(v)),
        removeItem: (k) => memStorage.delete(k),
      },
    }
    try {
      const staffAuth = createOrdersPermissionAdapter({
        mode: ORDERS_RUNTIME_MODES.INTEGRATED,
        grants: {
          [ORDERS_PERMISSIONS.VIEW_ORDERS]: true,
          [ORDERS_PERMISSIONS.CREATE_ORDERS]: true,
          [ORDERS_PERMISSIONS.MODIFY_ORDERS]: true,
          [ORDERS_PERMISSIONS.CONFIRM_ORDERS]: true,
          [ORDERS_PERMISSIONS.AMEND_ORDER_SERVICE]: true,
        },
      })
      const tableCatalog = listServiceTables(createDemoPreviewTableCatalogAdapter())
      const roomCatalog = listServiceRooms(createDemoPreviewRoomCatalogAdapter())
      const dish = menuItemsSeed.find((i) => i.available)

      let store = createEmptyOrderSessionStore()
      const draftRes = createDraftOrder(store, {
        serviceType: SERVICE_TYPES.DINE_IN,
        detailsInput: { tableId: tableCatalog.items[0].id, guestCount: 2 },
        tableCatalog,
        roomCatalog,
        permissionAdapter: staffAuth,
      })
      assert.equal(draftRes.ok, true)
      store = draftRes.store

      const cartRes = addItemToCart(dish, 1, draftRes.order.cart.items, { persist: false })
      assert.equal(cartRes.ok, true)
      store = {
        ...store,
        ordersById: {
          ...store.ordersById,
          [draftRes.order.orderId]: {
            ...store.ordersById[draftRes.order.orderId],
            cart: { items: cartRes.items, updatedAt: new Date().toISOString() },
          },
        },
      }

      const confirmRes = confirmDraftOrderToKitchen(store, draftRes.order.orderId, {
        catalogItems: menuItemsSeed,
        idempotencyKey: 'k-013-sched',
        permissionAdapter: staffAuth,
      })
      assert.equal(confirmRes.ok, true)
      store = confirmRes.store

      const amendRes = amendConfirmedOrderService(store, {
        orderId: draftRes.order.orderId,
        amendmentMode: 'table-linked-takeaway',
        detailsInput: {
          pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED,
          scheduledDate: '2026-12-14',
          scheduledTime: '11:15',
        },
        reason: 'Guest requested tomorrow counter handoff via table bill',
        expectedRevision: 0,
        tableCatalog,
        roomCatalog,
        permissionAdapter: staffAuth,
        nowDate: fixedNow,
      })
      assert.equal(amendRes.ok, true)
      assert.equal(amendRes.order.fulfillment.scheduledTime, '2026-12-14T11:15')
      assert.match(amendRes.order.fulfillment.linkedTakeawayToken, /^TK-/)
    } finally {
      if (originalWindow === undefined) {
        delete globalThis.window
      } else {
        globalThis.window = originalWindow
      }
    }
  })

  it('renders date + time inputs for Scheduled takeaway in ServiceDetailsForm and InlineServiceAmendmentEditor', () => {
    const tableCatalog = listServiceTables(createDemoPreviewTableCatalogAdapter())
    const roomCatalog = listServiceRooms(createDemoPreviewRoomCatalogAdapter())

    const formHtml = renderToStaticMarkup(
      React.createElement(ServiceDetailsForm, {
        mode: 'edit',
        initialServiceType: SERVICE_TYPES.TAKEAWAY,
        initialDetails: {
          takeawayToken: 'TK-101',
          pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED,
          scheduledTime: '2026-12-14T10:30',
        },
        tableCatalog,
        roomCatalog,
      }),
    )
    assert.match(formHtml, /type="date"[^>]*value="2026-12-14"/)
    assert.match(formHtml, /type="time"[^>]*value="10:30"/)

    const amendHtml = renderToStaticMarkup(
      React.createElement(InlineServiceAmendmentEditor, {
        order: {
          orderId: 'ord_1',
          orderNumber: 'ORD-0001',
          sessionId: 'sess_1',
          serviceType: SERVICE_TYPES.DINE_IN,
          serviceRevision: 0,
          serviceDetails: {
            tableId: tableCatalog.items[0].id,
            tableCode: tableCatalog.items[0].code,
            guestCount: 2,
          },
          fulfillment: {
            method: 'table-service',
            pickupPreference: TAKEAWAY_PICKUP_PREFERENCES.SCHEDULED,
            scheduledTime: '2026-12-15T18:45',
          },
        },
        orderStore: createEmptyOrderSessionStore(),
        tableCatalog,
        roomCatalog,
      }),
    )
    assert.match(amendHtml, /type="date"[^>]*value="2026-12-15"/)
    assert.match(amendHtml, /type="time"[^>]*value="18:45"/)
  })

  it('renders prominent wide New Order card with capability gating and compact secondary cards', () => {
    const store = createEmptyOrderSessionStore()
    const tableCatalog = listServiceTables(createDemoPreviewTableCatalogAdapter())
    const roomCatalog = listServiceRooms(createDemoPreviewRoomCatalogAdapter())

    const allowedAuth = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {
        [ORDERS_PERMISSIONS.CREATE_ORDERS]: true,
        [ORDERS_PERMISSIONS.VIEW_ORDERS]: true,
        [ORDERS_PERMISSIONS.VIEW_KITCHEN]: true,
      },
    })
    const allowedHtml = renderToStaticMarkup(
      React.createElement(ServiceEntryView, {
        orderStore: store,
        menuItems: menuItemsSeed,
        tableCatalog,
        roomCatalog,
        permissionAdapter: allowedAuth,
      }),
    )
    assert.match(allowedHtml, /orders-overview-tile orders-overview-tile--primary/)
    assert.match(allowedHtml, /Start New Order/)
    assert.equal(/Place Order|Checkout|Pay Now|Submit Order/i.test(allowedHtml), false)

    const viewOnlyAuth = createOrdersPermissionAdapter({
      mode: ORDERS_RUNTIME_MODES.INTEGRATED,
      grants: {
        [ORDERS_PERMISSIONS.VIEW_ORDERS]: true,
      },
    })
    const restrictedHtml = renderToStaticMarkup(
      React.createElement(ServiceEntryView, {
        orderStore: store,
        menuItems: menuItemsSeed,
        tableCatalog,
        roomCatalog,
        permissionAdapter: viewOnlyAuth,
      }),
    )
    assert.match(
      restrictedHtml,
      /<button[^>]*orders-overview-tile--primary[^>]*disabled=""[^>]*aria-disabled="true"/,
    )
    assert.match(restrictedHtml, /Permission Required/)
  })

  it('clarifies one-note-per-dish limitation in ReviewOrderView and OrderCartContent without splitting lines', () => {
    const dish = menuItemsSeed.find((i) => i.available)
    const cartWithMultiQty = [
      {
        itemId: dish.id,
        quantity: 2,
        kitchenNote: '1 mild, 1 extra hot',
        snapshot: {
          name: dish.name,
          price: dish.price,
          currency: 'INR',
          dietary: dish.dietary,
          portion: dish.portion || '',
          kitchenStation: dish.kitchenStation || '',
          menuIds: dish.menuIds || ['restaurant'],
        },
      },
    ]
    const originalWindow = globalThis.window
    const memStorage = new Map()
    globalThis.window = {
      localStorage: {
        getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
        setItem: (k, v) => memStorage.set(k, String(v)),
        removeItem: (k) => memStorage.delete(k),
      },
    }
    let noteUpdate
    try {
      noteUpdate = updateOrderCartItemNote(
        {
          ...createEmptyOrderSessionStore(),
          ordersById: {
            ord_1: {
              orderId: 'ord_1',
              orderNumber: 'ORD-0001',
              sessionId: 'sess_1',
              status: 'draft',
              serviceType: SERVICE_TYPES.TAKEAWAY,
              serviceDetails: { takeawayToken: 'TK-101', pickupPreference: 'asap' },
              cart: { items: cartWithMultiQty, updatedAt: new Date().toISOString() },
            },
          },
        },
        'ord_1',
        dish.id,
        '1 mild, 1 extra hot',
        {
          permissionAdapter: createOrdersPermissionAdapter({
            mode: ORDERS_RUNTIME_MODES.PREVIEW,
          }),
        },
      )
    } finally {
      if (originalWindow === undefined) {
        delete globalThis.window
      } else {
        globalThis.window = originalWindow
      }
    }
    assert.equal(noteUpdate.ok, true)

    const reconciledCart = {
      lines: [
        {
          itemId: dish.id,
          name: dish.name,
          quantity: 2,
          unitPrice: dish.price,
          lineTotal: dish.price * 2,
          dietary: dish.dietary,
          portion: dish.portion || '',
          kitchenStation: dish.kitchenStation || '',
          menuIds: dish.menuIds || ['restaurant'],
          kitchenNote: '1 mild, 1 extra hot',
          isOrderable: true,
          status: 'active',
        },
      ],
      totalQuantity: 2,
      orderableQuantity: 2,
      subtotalINR: dish.price * 2,
      unavailableCount: 0,
      deletedCount: 0,
      editedCount: 0,
      hasBlockingIssues: false,
    }

    const reviewHtml = renderToStaticMarkup(
      React.createElement(ReviewOrderView, {
        activeOrder: noteUpdate.store.ordersById.ord_1,
        reconciledCart,
        canModifyOrders: true,
        canConfirmOrders: true,
      }),
    )
    assert.match(reviewHtml, /Note for 2 items, e.g. 1 mild, 1 regular/)
    assert.match(reviewHtml, /19\/160/)

    const cartHtml = renderToStaticMarkup(
      React.createElement(OrderCartContent, {
        activeOrder: noteUpdate.store.ordersById.ord_1,
        reconciledCart,
        canModifyOrders: true,
        canConfirmOrders: true,
      }),
    )
    assert.match(cartHtml, /Note \(all 2\): 1 mild, 1 extra hot/)
  })

  it('enforces responsive layout rules in orders.css and valid preview favicon asset', () => {
    const css = readFileSync(new URL('./orders.css', import.meta.url), 'utf8')
    assert.match(css, /\.orders-overview-tile--primary\s*\{[\s\S]*?grid-column:\s*1 \/ -1;/)
    assert.match(css, /@media \(min-width:\s*640px\) and \(max-width:\s*1023px\)[\s\S]*?\.orders-overview-grid\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/)
    assert.match(css, /@media \(max-width:\s*639px\)[\s\S]*?\.orders-form__row--2col\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\);/)
    assert.match(css, /\.orders-entry-header__actions\s*\{[\s\S]*?display:\s*flex;[\s\S]*?flex-wrap:\s*wrap;/)
    assert.match(css, /\.orders-pos-card\s*\{[\s\S]*?overflow:\s*hidden;/)
    assert.match(css, /\.orders-history-card__top\s*\{[\s\S]*?flex-wrap:\s*wrap;/)
    assert.match(css, /\.orders-inline-amend-form \.orders-filter-pill\s*\{[\s\S]*?white-space:\s*normal;/)

    const previewHtml = readFileSync(
      new URL('../../../orders-preview.html', import.meta.url),
      'utf8',
    )
    assert.match(previewHtml, /<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg" \/>/)
    assert.equal(existsSync(new URL('../../../public/favicon.svg', import.meta.url)), true)
  })
})
