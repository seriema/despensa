/**
 * GET /api/prices – daily price check (Vercel cron, see vercel.json). For every household with a
 * connected Krill account: today's price/offer/availability of every product on its list, plus the
 * other products in the same Krill section for "any brand – cheapest" needs. One row per product per
 * day in price_snapshots (prices are the store's, so rows are shared across households).
 * Safe to run more than once a day: rows are upserted.
 */
import { db, isCron, json, krillFor } from '../server/lib.js'
import { KrillAuthError, type KrillProduct } from '../server/krill.js'

interface ListItem { active: boolean; productIds: number[]; match: 'cheapest' | 'exact'; sectionId?: number }
interface Catalog { [productId: string]: { deptId?: number; sectionId?: number } }

export async function GET(req: Request) {
  if (!isCron(req)) return json({ error: 'forbidden' }, 403)
  const admin = db()
  const today = new Date().toLocaleDateString('sv-SE') // YYYY-MM-DD in America/Sao_Paulo
  const { data: sessions } = await admin.from('krill_sessions').select('household_id')
  const log: string[] = []

  for (const { household_id } of sessions ?? []) {
    const krill = await krillFor(admin, household_id)
    if (!krill) continue
    const { data: st } = await admin.from('state').select('doc').eq('household_id', household_id).maybeSingle()
    const items: ListItem[] = (st?.doc?.items ?? []).filter((i: ListItem) => i.active)
    const catalog: Catalog = st?.doc?.catalog ?? {}
    const seen = new Map<number, KrillProduct>()
    try {
      // Products on the list…
      for (const id of new Set(items.flatMap((i) => i.productIds))) {
        const p = await krill.product(id)
        if (p) seen.set(p.id, p)
      }
      // …and their section neighbours for cheapest-brand needs (one listing per section).
      const sections = new Map<number, number>()
      for (const i of items.filter((x) => x.match === 'cheapest' && x.sectionId)) {
        const dept = catalog[String(i.productIds[0])]?.deptId
        if (dept) sections.set(i.sectionId!, dept)
      }
      for (const [sectionId, deptId] of sections) for (const p of await krill.section(deptId, sectionId)) seen.set(p.id, p)
    } catch (e) {
      if (e instanceof KrillAuthError) {
        await admin.from('krill_sessions').update({ needs_reconnect: true }).eq('household_id', household_id)
        log.push(`${household_id}: needs reconnect`)
        continue
      }
      throw e
    }
    const rows = [...seen.values()].map((p) => ({
      product_id: p.id, day: today, price: p.price, offer_price: p.offerPrice, available: p.available,
      name: p.name, section_id: p.sectionId ?? null, brand_id: p.brandId ?? null, image: p.image ?? null,
    }))
    if (rows.length) await admin.from('price_snapshots').upsert(rows, { onConflict: 'product_id,day' })
    log.push(`${household_id}: ${rows.length} prices`)
  }
  return json({ ok: true, day: today, log })
}
