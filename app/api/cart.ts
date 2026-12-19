/**
 * POST /api/cart – fill the household's Krill cart with the shopping list.
 * Body: { lines: [{ productId, qty }] }. Keeps whatever is already in the cart (shared with the
 * website): each product ends at max(cart, list). Never places an order: the household opens Krill, checks the cart and pays there.
 */
import { db, json, krillFor, member } from '../server/lib.js'
import { KrillAuthError } from '../server/krill.js'

export async function POST(req: Request) {
  const admin = db()
  try {
    const { householdId } = await member(req, admin)
    const body = (await req.json().catch(() => null)) as { lines?: { productId: number; qty: number }[] } | null
    const lines = (body?.lines ?? []).filter((l) => Number.isInteger(l.productId) && l.qty > 0 && l.qty <= 99)
    if (!lines.length) return json({ error: 'empty list' }, 400)
    if (lines.length > 50) return json({ error: 'Krill allows at most 50 different products per cart' }, 400)
    const krill = await krillFor(admin, householdId)
    if (!krill) return json({ error: 'krill not connected' }, 409)
    return json(await krill.fillCart(lines))
  } catch (e) {
    if (e instanceof Response) return e
    if (e instanceof KrillAuthError) return json({ error: 'krill reconnect needed' }, 409)
    return json({ error: String(e) }, 500)
  }
}
