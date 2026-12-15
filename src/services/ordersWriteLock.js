const databaseName = 'hrc-orders-write-lock'
const storeName = 'writer'
let writing = false
let queue = Promise.resolve()

export const isOrdersBrowser = () => typeof document !== 'undefined'
export const browserOrdersWriteIsUnlocked = () => isOrdersBrowser() && !writing

export const ORDERS_WRITE_LOCK_ERROR = 'Orders could not safely save in this browser. Try again with browser storage enabled.'
export const STALE_ORDERS_ERROR = 'Orders changed in another tab. Review the latest details and try again.'

// An overlapping read/write transaction grants exclusive access across tabs,
// including at HTTP preview origins. Only the lock lives in IndexedDB.
// Keep each action synchronous so LocalStorage and billing run under the lock.
export function withOrdersWriteLock(action) {
  const result = queue.then(() => acquireOrdersWriteLock(action))
  queue = result.catch(() => {})
  return result
}

function acquireOrdersWriteLock(action) {
  return new Promise((resolve, reject) => {
    const open = globalThis.indexedDB.open(databaseName, 1)
    open.onupgradeneeded = () => open.result.createObjectStore(storeName)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      try {
        const transaction = db.transaction(storeName, 'readwrite')
        transaction.oncomplete = () => db.close()
        transaction.onabort = () => {
          db.close()
          reject(transaction.error)
        }
        const lock = transaction.objectStore(storeName).get('orders')
        lock.onsuccess = () => {
          writing = true
          try {
            // Report the LocalStorage operation's result, which is already
            // durable even if this lock-only transaction subsequently aborts.
            resolve(action())
          } catch (error) {
            reject(error)
          } finally {
            writing = false
          }
        }
      } catch (error) {
        db.close()
        reject(error)
      }
    }
  })
}
