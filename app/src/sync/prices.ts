/**
 * Live prices: the server's daily Krill price check (price_snapshots table) merged into the app's price
 * history, so alerts, "cheapest brand" and totals use today's prices instead of the 2026-11-17 snapshot.
 *
 * PRICES / PRODUCTS are module-level reference data (see state/store.tsx). We update them in place and
 * the caller re-renders. Rows are cached on the phone so the latest prices also show offline.
 */
import { DATA_DATE } from '../data/seed'
import { PRICES, PRODUCTS } from '../state/store'
import { api, supabase } from './backend'

interface Row { product_id: number; day: string; price: number; offer_price: number | null; available: boolean }
const CACHE = 'despensa:prices:v1'

function readCache(): Row[] {
  try { return JSON.parse(localStorage.getItem(CACHE) ?? '[]') } catch { return [] }
}

/** Adds daily snapshots to the price history of products the app knows. Returns the newest day merged. */
function merge(rows: Row[]): string | undefined {
  let newest: string | undefined
  const latestDay: Record<number, string> = {}
  for (const r of rows) {
    const product = PRODUCTS[r.product_id]
    if (!product) continue // section neighbours: saved by the server for later, not used by the app yet
    const h = (PRICES[r.product_id] ??= [])
    if (h.some((p) => p.date === r.day && p.source === 'daily')) continue
    const list = Number(r.price)
    const offer = r.offer_price == null ? undefined : Number(r.offer_price)
    h.push({ date: r.day, list, sale: offer && offer < list ? offer : undefined, source: 'daily' })
    h.sort((a, b) => a.date.localeCompare(b.date))
    if (!latestDay[r.product_id] || r.day >= latestDay[r.product_id]) {
      latestDay[r.product_id] = r.day
      product.available = r.available
      product.discontinued = false
    }
    if (!newest || r.day > newest) newest = r.day
  }
  return newest
}

/** Cached rows first (instant), then anything newer from the server. Returns the newest price day. */
export async function loadLivePrices(): Promise<string | undefined> {
  const cached = readCache()
  let newest = merge(cached)
  const since = cached.reduce((m, r) => (r.day > m ? r.day : m), DATA_DATE)
  const ids = Object.keys(PRODUCTS).map(Number)
  const fresh: Row[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase()
      .from('price_snapshots')
      .select('product_id, day, price, offer_price, available')
      .gt('day', since)
      .in('product_id', ids)
      .order('day')
      .range(from, from + 999)
    if (error) throw error
    fresh.push(...(data as Row[]))
    if (!data || data.length < 1000) break
  }
  const n = merge(fresh)
  if (n && (!newest || n > newest)) newest = n
  if (fresh.length) {
    try { localStorage.setItem(CACHE, JSON.stringify([...cached, ...fresh])) } catch { /* storage full: fine */ }
  }
  return newest
}

/** Asks the server to check today's Krill prices for this home now (normally a daily job does it). */
export async function refreshPricesNow(): Promise<'ok' | 'not-connected' | 'error'> {
  const r = await api<{ error?: string }>('prices', { method: 'POST' }).catch(() => ({ status: 0, data: {} as { error?: string } }))
  if (r.status === 200) return 'ok'
  if (r.status === 409) return 'not-connected'
  return 'error'
}

export const todayInBrazil = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' })
