/**
 * GET /api/check – does Krill answer requests from our server (Vercel, São Paulo region)?
 * Needs no login: without a token Krill should reply 401 "Token not provided" as JSON. That reply
 * proves the server can reach the API. A timeout, HTML block page or 403 from a firewall would not.
 */
import { json } from '../server/lib.js'

export async function GET() {
  const started = Date.now()
  try {
    const res = await fetch('https://services.vipcommerce.com.br/api-admin/v1/org/216/filial/1/centro_distribuicao/20/loja/produtos/9/detalhes', {
      headers: { Accept: 'application/json', DomainKey: 'lojasredekrill.com.br', OrganizationId: '216' },
      signal: AbortSignal.timeout(10_000),
    })
    const text = await res.text()
    const isJson = text.trim().startsWith('{')
    return json({
      reachable: isJson && (res.status === 401 || res.ok),
      status: res.status,
      reply: text.slice(0, 120),
      ms: Date.now() - started,
      region: process.env.VERCEL_REGION ?? 'unknown',
    })
  } catch (e) {
    return json({ reachable: false, error: String(e), ms: Date.now() - started, region: process.env.VERCEL_REGION ?? 'unknown' }, 502)
  }
}
