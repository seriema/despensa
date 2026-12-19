/**
 * GET /api/check – health check, needs no login.
 *  - krill: does Krill answer requests from our server (Vercel, São Paulo region)? Without a token Krill
 *    should reply 401 "Token not provided" as JSON. That reply proves the server can reach the API.
 *    A timeout, HTML block page or 403 from a firewall would not.
 *  - database: can the server read Supabase with its service key? Reports only yes/no and the
 *    project ref (part of the public URL), never keys or data.
 */
import { db, json } from '../server/lib.js'

async function checkKrill() {
  const started = Date.now()
  try {
    const res = await fetch('https://services.vipcommerce.com.br/api-admin/v1/org/216/filial/1/centro_distribuicao/20/loja/produtos/9/detalhes', {
      headers: { Accept: 'application/json', DomainKey: 'lojasredekrill.com.br', OrganizationId: '216' },
      signal: AbortSignal.timeout(10_000),
    })
    const text = await res.text()
    const isJson = text.trim().startsWith('{')
    return { reachable: isJson && (res.status === 401 || res.ok), status: res.status, reply: text.slice(0, 120), ms: Date.now() - started }
  } catch (e) {
    return { reachable: false, error: String(e), ms: Date.now() - started }
  }
}

async function checkDatabase() {
  const started = Date.now()
  try {
    const project = new URL(process.env.SUPABASE_URL ?? 'http://missing').hostname.split('.')[0]
    // krill_sessions has no policies, so only the service key can read it – a good test of that key.
    const { error } = await db().from('krill_sessions').select('household_id', { head: true, count: 'exact' })
    return { ok: !error, project, error: error?.message, ms: Date.now() - started }
  } catch (e) {
    return { ok: false, error: String(e), ms: Date.now() - started }
  }
}

export async function GET() {
  const [krill, database] = await Promise.all([checkKrill(), checkDatabase()])
  return json({ region: process.env.VERCEL_REGION ?? 'unknown', krill, database }, krill.reachable && database.ok ? 200 : 502)
}
