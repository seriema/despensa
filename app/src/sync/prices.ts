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

interface Row {
  product_id: number; day: string; price: number; offer_price: number | null; available: boolean
  name?: string; section_id?: number | null; brand_id?: number | null; image?: string | null
}
const CACHE = 'despensa:prices:v2' // v2: rows include name/section for shelf neighbours

function readCache(): Row[] {
  try { return JSON.parse(localStorage.getItem(CACHE) ?? '[]') } catch { return [] }
}

/** Adds daily snapshots to the price history of products the app knows. Returns the newest day merged. */
export function mergeRows(rows: Row[]): string | undefined {
  let newest: string | undefined
  const latestDay: Record<number, string> = {}
  for (const r of rows) {
    // Shelf neighbours the app hasn't seen before become products too: they are the backups when a
    // usual product is out of stock (see chooseProduct), and always need the user's OK as a swap.
    if (!PRODUCTS[r.product_id] && r.name && r.section_id) {
      PRODUCTS[r.product_id] = {
        id: r.product_id, name: r.name, dept: '', sectionId: r.section_id, brandId: r.brand_id ?? undefined,
        image: r.image ?? undefined, available: r.available, discontinued: false, unit: 'UN',
      }
    }
    const product = PRODUCTS[r.product_id]
    if (!product) continue
    const h = (PRICES[r.product_id] ??= [])
    const list = Number(r.price)
    const offer = r.offer_price == null ? undefined : Number(r.offer_price)
    const point = { date: r.day, list, sale: offer && offer < list ? offer : undefined, source: 'daily' as const }
    const same = h.findIndex((p) => p.date === r.day && p.source === 'daily')
    if (same >= 0) h[same] = point // re-check the same day: latest values win
    else { h.push(point); h.sort((a, b) => a.date.localeCompare(b.date)) }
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
  let newest = mergeRows(cached)
  const since = cached.reduce((m, r) => (r.day > m ? r.day : m), DATA_DATE)
  // Shelves of the products the app knows (neighbours are fetched by shelf, not by id).
  const sections = [...new Set(Object.values(PRODUCTS).map((p) => p.sectionId).filter((x): x is number => !!x))]
  const fresh: Row[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase()
      .from('price_snapshots')
      .select('product_id, day, price, offer_price, available, name, section_id, brand_id, image')
      .gte('day', since) // same day too: a later check that day may have added products
      .in('section_id', sections)
      .order('day')
      .range(from, from + 999)
    if (error) throw error
    fresh.push(...(data as Row[]))
    if (!data || data.length < 1000) break
  }
  const n = mergeRows(fresh)
  if (n && (!newest || n > newest)) newest = n
  if (fresh.length) {
    // One row per product and day (newest wins), so re-downloading a day never grows the cache.
    const byKey = new Map([...cached, ...fresh].map((r) => [`${r.product_id}|${r.day}`, r]))
    try { localStorage.setItem(CACHE, JSON.stringify([...byKey.values()])) } catch { /* storage full: fine */ }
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
