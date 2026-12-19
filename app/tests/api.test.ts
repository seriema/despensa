import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeKrill } from './fakeKrill'

/** Minimal in-memory stand-in for the Supabase admin client (only what the API code uses). */
const tables: Record<string, any[]> = {}
const memberOf: Record<string, string> = {} // bearer token → household
function fakeDb() {
  const q = (table: string) => {
    const filters: [string, unknown][] = []
    const rows = () => (tables[table] ??= []).filter((r) => filters.every(([k, v]) => r[k] === v))
    const api: any = {
      select: () => api,
      eq: (k: string, v: unknown) => { filters.push([k, v]); return api },
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (res: any) => res({ data: rows(), error: null }),
      upsert: async (r: any | any[], o?: { onConflict?: string }) => {
        const keys = (o?.onConflict ?? 'household_id').split(',')
        for (const row of [r].flat()) {
          const t = (tables[table] ??= [])
          const i = t.findIndex((x) => keys.every((k) => x[k] === row[k]))
          if (i >= 0) t[i] = { ...t[i], ...row }; else t.push(row)
        }
        return { error: null }
      },
      update: (patch: any) => ({ eq: async (k: string, v: unknown) => { for (const r of (tables[table] ??= []).filter((x) => x[k] === v)) Object.assign(r, patch); return { error: null } } }),
      delete: () => ({ eq: async (k: string, v: unknown) => { tables[table] = (tables[table] ?? []).filter((x) => x[k] !== v); return { error: null } } }),
    }
    return api
  }
  return { from: q }
}

vi.mock('../server/lib', async () => {
  const real = await vi.importActual<any>('../server/lib')
  return {
    ...real,
    db: () => fakeDb(),
    member: async (req: Request) => {
      const t = req.headers.get('authorization')?.replace('Bearer ', '')
      if (!t) throw real.json({ error: 'not signed in' }, 401)
      if (!memberOf[t]) throw real.json({ error: 'not a member of a household' }, 403)
      return { userId: 'u-' + t, householdId: memberOf[t] }
    },
  }
})

const { POST: cartPOST } = await import('../api/cart')
const krillApi = await import('../api/krill')
const pricesApi = await import('../api/prices')

const req = (method: string, body?: unknown, token = 'phone1') =>
  new Request('https://x/api', { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })

let k: FakeKrill
beforeEach(() => {
  for (const t of Object.keys(tables)) delete tables[t]
  Object.assign(memberOf, { phone1: 'H1', phone2: 'H1' })
  k = new FakeKrill().add(
    { id: 1, name: 'Arroz 5kg', price: 25, sectionId: 50, deptId: 5 },
    { id: 2, name: 'Arroz Prato Fino 5kg', price: 23, sectionId: 50, deptId: 5 },
    { id: 3, name: 'Requeijão Vigor 200g', price: 9, available: false, sectionId: 192, deptId: 11 },
    { id: 4, name: 'Requeijão Itambé 200g', price: 9.5, sectionId: 192, deptId: 11 },
  )
  k.orders = [{ id: 1 }]
})
const realFetch = globalThis.fetch
const withKrill = () => k.install()

describe('/api/krill (connect)', () => {
  it('rejects text that is not a token', async () => {
    withKrill()
    expect((await krillApi.POST(req('POST', { token: 'hello' }))).status).toBe(400)
  })
  it('reports when Krill refuses the token, and stores nothing', async () => {
    withKrill()
    k.validTokens = new Set(['a.b.c'])
    const r = await krillApi.POST(req('POST', { token: 'x.y.z' }))
    expect(r.status).toBe(401)
    expect(await r.json()).toEqual({ error: 'krill rejected' })
    expect(tables.krill_sessions ?? []).toEqual([])
  })
  it('accepts pasted variants (cookie=…, quotes, spaces) and stores the token server-side', async () => {
    withKrill()
    k.validTokens = new Set(['aa.bb.cc'])
    const r = await krillApi.POST(req('POST', { token: '  cliente-token="aa.bb.cc" ' }))
    expect(r.status).toBe(200)
    expect(tables.krill_sessions[0]).toMatchObject({ household_id: 'H1', token: 'aa.bb.cc', needs_reconnect: false })
  })
  it('GET never returns the token; the other phone sees the same connection', async () => {
    tables.krill_sessions = [{ household_id: 'H1', token: 'SECRET', needs_reconnect: false, connected_at: '2026-12-19' }]
    const body = await (await krillApi.GET(req('GET', undefined, 'phone2'))).json()
    expect(body).toEqual({ connected: true, needsReconnect: false, connectedAt: '2026-12-19' })
    expect(JSON.stringify(body)).not.toContain('SECRET')
  })
  it('refuses phones that are not signed in or not in a home', async () => {
    expect((await krillApi.GET(new Request('https://x/api'))).status).toBe(401)
    expect((await krillApi.GET(req('GET', undefined, 'stranger'))).status).toBe(403)
  })
  it('DELETE disconnects', async () => {
    tables.krill_sessions = [{ household_id: 'H1', token: 'GOOD' }]
    await krillApi.DELETE(req('DELETE'))
    expect(tables.krill_sessions).toEqual([])
  })
})

describe('/api/cart (fill)', () => {
  beforeEach(() => { tables.krill_sessions = [{ household_id: 'H1', token: 'GOOD' }]; withKrill() })
  it('fills and returns the report', async () => {
    const r = await cartPOST(req('POST', { lines: [{ productId: 1, qty: 2 }, { productId: 3, qty: 1 }] }))
    expect(r.status).toBe(200)
    const body = await r.json()
    expect(body.added).toEqual([{ productId: 1, qty: 2 }])
    expect(body.unavailable.map((x: any) => x.productId)).toEqual([3])
    expect(body.cart.total).toBe(50)
  })
  it('rejects an empty list, bad quantities and more than 50 lines', async () => {
    expect((await cartPOST(req('POST', { lines: [] }))).status).toBe(400)
    expect((await cartPOST(req('POST', { lines: [{ productId: 1, qty: 0 }, { productId: 'x', qty: 1 }] }))).status).toBe(400)
    const many = Array.from({ length: 51 }, (_, i) => ({ productId: 1000 + i, qty: 1 }))
    expect((await cartPOST(req('POST', { lines: many }))).status).toBe(400)
  })
  it('409 when Krill is not connected', async () => {
    tables.krill_sessions = []
    expect((await cartPOST(req('POST', { lines: [{ productId: 1, qty: 1 }] }))).status).toBe(409)
  })
  it('409 + no crash when the Krill session expired', async () => {
    k.validTokens = new Set()
    const r = await cartPOST(req('POST', { lines: [{ productId: 1, qty: 1 }] }))
    expect(r.status).toBe(409)
  })
  it('works from the second phone of the same home', async () => {
    expect((await cartPOST(req('POST', { lines: [{ productId: 1, qty: 1 }] }, 'phone2'))).status).toBe(200)
  })
})

describe('/api/prices', () => {
  beforeEach(() => {
    tables.krill_sessions = [{ household_id: 'H1', token: 'GOOD' }]
    tables.state = [{ household_id: 'H1', doc: { items: [
      { active: true, productIds: [1], match: 'cheapest', sectionId: 50, deptId: 5 },
      { active: true, productIds: [3], match: 'exact', sectionId: 192, deptId: 11 },
      { active: false, productIds: [999], match: 'exact' },
    ] } }]
    withKrill()
  })
  it('saves today’s prices for list products AND their shelf neighbours (backups)', async () => {
    const r = await pricesApi.POST(req('POST'))
    expect(r.status).toBe(200)
    const ids = tables.price_snapshots.map((x) => x.product_id).sort()
    expect(ids).toEqual([1, 2, 3, 4])
    expect(tables.price_snapshots.find((x) => x.product_id === 3).available).toBe(false)
    expect(tables.price_snapshots.find((x) => x.product_id === 4)).toMatchObject({ name: 'Requeijão Itambé 200g', section_id: 192 })
    expect(k.calls.some((c) => c.path.includes('999'))).toBe(false) // inactive items skipped
  })
  it('running twice the same day does not duplicate rows', async () => {
    await pricesApi.POST(req('POST'))
    await pricesApi.POST(req('POST'))
    expect(tables.price_snapshots.length).toBe(4)
  })
  it('marks the home for reconnect when the Krill session expired', async () => {
    k.validTokens = new Set()
    expect((await pricesApi.POST(req('POST'))).status).toBe(409)
    expect(tables.krill_sessions[0].needs_reconnect).toBe(true)
  })
  it('cron endpoint refuses normal callers', async () => {
    expect((await pricesApi.GET(new Request('https://x/api/prices'))).status).toBe(403)
    expect((await pricesApi.GET(new Request('https://x/api/prices', { headers: { 'user-agent': 'vercel-cron/1.0' } }))).status).toBe(200)
  })
})

void realFetch
