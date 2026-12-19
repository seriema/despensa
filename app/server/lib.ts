/**
 * Shared server code for the Vercel functions in app/api/ (Node runtime, region gru1 = São Paulo,
 * see vercel.json). Secrets come from Vercel environment variables, never from the repo.
 *
 *   SUPABASE_URL          – the Despensa Supabase project URL
 *   SUPABASE_SECRET_KEY   – service key (server only; bypasses row-level security).
 *                           SUPABASE_SERVICE_ROLE_KEY also works: that is the name the
 *                           Vercel–Supabase integration sets automatically.
 *   CRON_SECRET           – Vercel sends it as "Authorization: Bearer …" on cron calls (recommended)
 */
process.env.TZ = 'America/Sao_Paulo'

import { createClient } from '@supabase/supabase-js'
import { KrillClient } from './krill.js'

export function db() {
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('missing SUPABASE_URL or SUPABASE_SECRET_KEY / SUPABASE_SERVICE_ROLE_KEY')
  return createClient(url, key, { auth: { persistSession: false } })
}
export type Db = ReturnType<typeof db>

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/**
 * Cron endpoints: only Vercel's scheduler may call them. With CRON_SECRET set (recommended) the
 * Bearer header is required. Without it we fall back to Vercel's cron user-agent – spoofable, but the
 * only cron job (/api/prices) just refreshes public prices once, so the worst case is an extra refresh.
 */
export function isCron(req: Request) {
  const secret = process.env.CRON_SECRET
  if (secret) return req.headers.get('authorization') === `Bearer ${secret}`
  return (req.headers.get('user-agent') ?? '').startsWith('vercel-cron')
}

/**
 * App endpoints: the caller sends its Supabase session token; returns the household it belongs to.
 * Throws a Response (401/403) on failure so handlers can `catch (r) { return r }`.
 */
export async function member(req: Request, admin: Db): Promise<{ userId: string; householdId: string }> {
  const token = req.headers.get('authorization')?.replace(/^Bearer /, '')
  if (!token) throw json({ error: 'not signed in' }, 401)
  const { data: u } = await admin.auth.getUser(token)
  if (!u.user) throw json({ error: 'not signed in' }, 401)
  const { data: m } = await admin.from('members').select('household_id').eq('user_id', u.user.id).maybeSingle()
  if (!m) throw json({ error: 'not a member of a household' }, 403)
  return { userId: u.user.id, householdId: m.household_id }
}

/** Krill client for a household, using its stored session; refreshed tokens are saved back. */
export async function krillFor(admin: Db, householdId: string): Promise<KrillClient | null> {
  const { data } = await admin.from('krill_sessions').select('token').eq('household_id', householdId).maybeSingle()
  if (!data?.token) return null
  return new KrillClient(data.token, async (t) => {
    await admin.from('krill_sessions').update({ token: t, updated_at: new Date().toISOString() }).eq('household_id', householdId)
  })
}
