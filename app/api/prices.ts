/**
 * GET /api/prices – daily price check (Vercel cron, see vercel.json). For every household with a
 * connected Krill account: today's price/offer/availability of every product on its list, plus the
 * other products in the same Krill section for "any brand – cheapest" needs. One row per product per
 * day in price_snapshots (prices are the store's, so rows are shared across households).
 * Safe to run more than once a day: rows are upserted. POST runs it for the caller's household only.
 */
import { db, isCron, json, krillFor, member } from '../server/lib.js'
import { KrillAuthError, type KrillProduct } from '../server/krill.js'

interface ListItem { active: boolean; productIds: number[]; match: 'cheapest' | 'exact'; sectionId?: number; deptId?: number }
type Admin = ReturnType<typeof db>

/** Today's prices for one household's list (+ section neighbours); returns how many were saved. */
interface Diag { sections: number; sectionProducts: number; listProducts: number; missing: number[]; sectionReply?: unknown }
async function refresh(admin: Admin, householdId: string, today: string, diag?: Diag): Promise<number | 'reconnect' | 'not connected'> {
  const krill = await krillFor(admin, householdId)
  if (!krill) return 'not connected'
  const { data: st } = await admin.from('state').select('doc').eq('household_id', householdId).maybeSingle()
  const items: ListItem[] = (st?.doc?.items ?? []).filter((i: ListItem) => i.active)
  const seen = new Map<number, KrillProduct>()
  try {
    // Products on the list…
    // 5 at a time: quick, but gentle on Krill.
    const ids = [...new Set(items.flatMap((i) => i.productIds))]
    for (let k = 0; k < ids.length; k += 5) {
      for (const p of await Promise.all(ids.slice(k, k + 5).map((id) => krill.product(id)))) if (p) seen.set(p.id, p)
    }
    // …and their section neighbours: alternatives for cheapest-brand needs, and backups when the usual
    // product is out of stock (one listing per section).
    const sections = new Map<number, number>()
    for (const i of items) if (i.sectionId && i.deptId) sections.set(i.sectionId, i.deptId)
    const listCount = seen.size
    let fromSections = 0
    for (const [sectionId, deptId] of sections) {
      const got = await krill.section(deptId, sectionId)
      fromSections += got.length
      for (const p of got) seen.set(p.id, p)
    }
    if (diag) Object.assign(diag, {
      sections: sections.size, sectionProducts: fromSections, listProducts: listCount,
      missing: ids.filter((id) => !seen.has(id)), sectionReply: krill.lastSectionReply,
    })
  } catch (e) {
    if (e instanceof KrillAuthError) {
      await admin.from('krill_sessions').update({ needs_reconnect: true }).eq('household_id', householdId)
      return 'reconnect'
    }
    throw e
  }
  const rows = [...seen.values()].map((p) => ({
    product_id: p.id, day: today, price: p.price, offer_price: p.offerPrice, available: p.available,
    name: p.name, section_id: p.sectionId ?? null, brand_id: p.brandId ?? null, image: p.image ?? null,
  }))
  if (rows.length) {
    const { error } = await admin.from('price_snapshots').upsert(rows, { onConflict: 'product_id,day' })
    if (error) throw error
  }
  return rows.length
}

const todaySP = () => new Date().toLocaleDateString('sv-SE') // YYYY-MM-DD in America/Sao_Paulo (TZ set in lib)

/** Cron: every household with a connected Krill account. */
export async function GET(req: Request) {
  if (!isCron(req)) return json({ error: 'forbidden' }, 403)
  const admin = db()
  const today = todaySP()
  const { data: sessions } = await admin.from('krill_sessions').select('household_id')
  const log: string[] = []
  for (const { household_id } of sessions ?? []) log.push(`${household_id}: ${await refresh(admin, household_id, today)}`)
  return json({ ok: true, day: today, log })
}

/** "Update prices now" from the app: only the caller's household. */
export async function POST(req: Request) {
  const admin = db()
  try {
    const { householdId } = await member(req, admin)
    const diag = {} as Diag
    const r = await refresh(admin, householdId, todaySP(), diag)
    if (r === 'not connected' || r === 'reconnect') return json({ error: r }, 409)
    return json({ ok: true, day: todaySP(), prices: r, diag })
  } catch (e) {
    if (e instanceof Response) return e
    return json({ error: String(e) }, 500)
  }
}
