/**
 * Live order history: new Krill orders (after the 2026-11-17 snapshot built into the app) are fetched
 * through the server (/api/history) and added to ORDERS (spending chart, averages) and to the price
 * history as 'order' points (so "last bought" and "usual price" follow what was really bought).
 * Cached on the phone; refreshed at most once a day.
 */
import { ORDERS } from '../data/orders'
import { PRICES, PRODUCTS } from '../state/store'
import { api } from './backend'

export interface HistoryOrder {
  created: string; delivered?: string; listTotal: number; paidTotal: number; fee: number
  lines: { productId: number; name: string; qty: number; listPrice: number; paidPrice: number; dept?: string; image?: string }[]
}
const CACHE = 'despensa:orders:v1'
const CHECKED = 'despensa:ordersChecked'

/** 'YYYY-MM-DD HH:mm:ss' whatever Krill sends ('…T…', '….000Z'). */
const stamp = (x: string) => String(x ?? '').replace('T', ' ').slice(0, 19)

/** Adds orders that the app doesn't have yet. Returns how many were new. */
export function mergeOrders(orders: HistoryOrder[]): number {
  const known = new Set(ORDERS.map((o) => o.createdAt))
  let added = 0
  for (const o of orders) {
    const createdAt = stamp(o.created)
    if (!createdAt || known.has(createdAt)) continue
    known.add(createdAt)
    ORDERS.push({ createdAt, deliveryAt: stamp(o.delivered ?? ''), listTotal: Number(o.listTotal), paidTotal: Number(o.paidTotal), deliveryFee: Number(o.fee) || 0 })
    const date = createdAt.slice(0, 10)
    for (const l of o.lines ?? []) {
      if (!PRODUCTS[l.productId]) {
        PRODUCTS[l.productId] = { id: l.productId, name: l.name, dept: l.dept ?? '', image: l.image, available: true, discontinued: false, unit: 'UN' }
      }
      const h = (PRICES[l.productId] ??= [])
      const list = Number(l.listPrice), paid = Number(l.paidPrice)
      if (!h.some((p) => p.source === 'order' && p.date === date)) {
        h.push({ date, list, sale: paid && paid < list ? paid : undefined, source: 'order' })
        h.sort((a, b) => a.date.localeCompare(b.date))
      }
    }
    added++
  }
  ORDERS.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  return added
}

/** Cached orders first, then (once a day) the server. Returns how many orders were added. */
export async function loadHistory(today: string): Promise<number> {
  let cached: HistoryOrder[] = []
  try { cached = JSON.parse(localStorage.getItem(CACHE) ?? '[]') } catch { /* ignore */ }
  let added = mergeOrders(cached)
  if (localStorage.getItem(CHECKED) === today) return added
  const r = await api<HistoryOrder[] | { error: string }>('history')
  if (r.status !== 200 || !Array.isArray(r.data)) return added
  added += mergeOrders(r.data)
  // Keep only orders newer than the built-in snapshot in the cache (the rest is in the app already).
  const keep = r.data.filter((o) => stamp(o.created) > '2026-11-17')
  try {
    localStorage.setItem(CACHE, JSON.stringify(keep))
    localStorage.setItem(CHECKED, today)
  } catch { /* storage full: fine */ }
  return added
}
