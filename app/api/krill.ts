/**
 * /api/krill – the household's Krill connection (member login required).
 *   GET    → { connected, needsReconnect, connectedAt }   (never returns the token)
 *   POST   { token } → checks the token against Krill's order history, then stores it server-side
 *   DELETE → forgets the token
 * The token is the `cliente-token` cookie from lojasredekrill.com.br, pasted once by the owner.
 * It is stored only in krill_sessions, which has no row-level policies: no phone can read it back.
 */
import { db, json, member } from '../server/lib.js'
import { KrillAuthError, KrillClient } from '../server/krill.js'

export async function GET(req: Request) {
  const admin = db()
  try {
    const { householdId } = await member(req, admin)
    const { data } = await admin.from('krill_sessions').select('needs_reconnect, connected_at').eq('household_id', householdId).maybeSingle()
    return json({ connected: !!data, needsReconnect: data?.needs_reconnect ?? false, connectedAt: data?.connected_at ?? null })
  } catch (e) {
    if (e instanceof Response) return e
    return json({ error: String(e) }, 500)
  }
}

export async function POST(req: Request) {
  const admin = db()
  try {
    const { householdId } = await member(req, admin)
    const body = (await req.json().catch(() => ({}))) as { token?: unknown }
    // People may paste "cliente-token=…" or the value with quotes/spaces; keep just the JWT.
    const token = String(body.token ?? '').trim().replace(/^cliente-token=/, '').replace(/^"|"$/g, '').trim()
    if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return json({ error: 'not a token' }, 400)

    let latest = token
    const krill = new KrillClient(token, async (t) => { latest = t })
    let orders: unknown[]
    try {
      orders = await krill.orders(1)
    } catch (e) {
      if (e instanceof KrillAuthError) return json({ error: 'krill rejected' }, 401)
      throw e
    }
    const now = new Date().toISOString()
    const { error } = await admin.from('krill_sessions').upsert({
      household_id: householdId, token: latest, needs_reconnect: false, connected_at: now, updated_at: now,
    })
    if (error) throw error
    return json({ connected: true, ordersSeen: orders.length })
  } catch (e) {
    if (e instanceof Response) return e
    return json({ error: String(e) }, 500)
  }
}

export async function DELETE(req: Request) {
  const admin = db()
  try {
    const { householdId } = await member(req, admin)
    await admin.from('krill_sessions').delete().eq('household_id', householdId)
    return json({ connected: false })
  } catch (e) {
    if (e instanceof Response) return e
    return json({ error: String(e) }, 500)
  }
}
