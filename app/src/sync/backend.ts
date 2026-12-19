/**
 * Connection to the Despensa server: Supabase (sign-in, household) and our own /api functions on Vercel.
 *
 * The Supabase URL and publishable key come from the build environment. On Vercel the Supabase
 * integration sets NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (vite.config.ts lets
 * that prefix through). The publishable key is meant to ship in apps; row-level security decides what
 * each device may see. Builds without these (GitHub Pages, local dev) simply have no server features.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const URL_ = import.meta.env.NEXT_PUBLIC_SUPABASE_URL as string | undefined
const KEY = import.meta.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY as string | undefined

/** True when this build can talk to the server (the Vercel deployment). */
export const hasServer = !!(URL_ && KEY)

let client: SupabaseClient | undefined
function sb(): SupabaseClient {
  if (!hasServer) throw new Error('no server in this build')
  if (!client) client = createClient(URL_!, KEY!, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'despensa.auth' } })
  return client
}

/** The Supabase client (for reads that row-level security allows, e.g. price snapshots). */
export const supabase = () => sb()

/** Anonymous login for this phone (kept in localStorage), created on first use. */
async function ensureSession(): Promise<string> {
  const { data } = await sb().auth.getSession()
  if (data.session) return data.session.access_token
  const { data: d, error } = await sb().auth.signInAnonymously()
  if (error || !d.session) throw error ?? new Error('sign-in failed')
  return d.session.access_token
}

async function myUserId(): Promise<string> {
  await ensureSession()
  const { data } = await sb().auth.getSession()
  return data.session!.user.id
}

/** The household ("home") this phone belongs to, or null if it hasn't joined or created one yet. */
export async function myHome(): Promise<string | null> {
  const uid = await myUserId()
  const { data, error } = await sb().from('members').select('household_id').eq('user_id', uid).maybeSingle()
  if (error) throw error
  return data?.household_id ?? null
}

/** Creates a new home with this phone as its first member (returns the existing one if already in one). */
export async function createHome(): Promise<string> {
  await ensureSession()
  const { data, error } = await sb().rpc('create_household')
  if (error) throw error
  return data as string
}

/** A 6-character code (valid 14 days, single use) that lets another phone join this home. */
export async function createInvite(): Promise<string> {
  const { data, error } = await sb().rpc('create_invite')
  if (error) throw error
  return data as string
}

export async function joinHome(code: string): Promise<string> {
  await ensureSession()
  const { data, error } = await sb().rpc('join_household', { p_code: code })
  if (error) throw new Error(error.message.includes('invalid') ? 'invalid' : error.message)
  return data as string
}

// ---- shared state document ----------------------------------------------------

/** The home's shared state (one jsonb document), or null if nobody has saved one yet. */
export async function pullState(home: string): Promise<{ doc: unknown; updatedAt: string } | null> {
  const { data, error } = await sb().from('state').select('doc, updated_at').eq('household_id', home).maybeSingle()
  if (error) throw error
  return data ? { doc: data.doc, updatedAt: data.updated_at } : null
}

export async function pushState(home: string, doc: unknown) {
  const uid = await myUserId()
  const { error } = await sb().from('state').upsert({ household_id: home, doc, updated_at: new Date().toISOString(), updated_by: uid })
  if (error) throw error
}

/** Calls onChange when the OTHER phone saves the home's state. Returns an unsubscribe function. */
export async function watchState(home: string, onChange: (doc: unknown) => void): Promise<() => void> {
  const uid = await myUserId()
  const ch = sb()
    .channel('state:' + home)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'state', filter: `household_id=eq.${home}` }, (p) => {
      const row = p.new as { doc?: unknown; updated_by?: string }
      if (row?.doc && row.updated_by !== uid) onChange(row.doc)
    })
    .subscribe()
  return () => { sb().removeChannel(ch) }
}

/** Calls one of our /api functions with this phone's login. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; data: T }> {
  const token = await ensureSession()
  const res = await fetch('/api/' + path, {
    method: init.method ?? 'GET',
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  })
  const data = (await res.json().catch(() => ({}))) as T
  return { status: res.status, data }
}

export interface KrillStatus { connected: boolean; needsReconnect: boolean; connectedAt: string | null }

export async function krillStatus(): Promise<KrillStatus> {
  const r = await api<KrillStatus>('krill')
  if (r.status !== 200) throw new Error('status ' + r.status)
  return r.data
}

/** Sends the pasted token to the server, which checks it with Krill before saving. */
export async function connectKrill(token: string): Promise<'ok' | 'bad-format' | 'rejected' | 'error'> {
  const r = await api<{ error?: string }>('krill', { method: 'POST', body: { token } })
  if (r.status === 200) return 'ok'
  if (r.status === 400) return 'bad-format'
  if (r.status === 401 && r.data.error === 'krill rejected') return 'rejected'
  return 'error'
}

export async function disconnectKrill() {
  await api('krill', { method: 'DELETE' })
}

export interface FillReport {
  added: { productId: number; qty: number }[]
  unavailable: { productId: number; reason: string }[]
  clamped: { productId: number; requested: number; set: number }[]
  failed: { productId: number; reason: string }[]
  cart: { total: number; units: number; minOrder: number | null; lines: { productId: number; qty: number; name: string }[] }
}

/** Puts the list into the home's Krill cart (server side). Never orders anything. */
export async function fillKrillCart(lines: { productId: number; qty: number }[]): Promise<FillReport | 'not-connected' | 'too-many' | 'error'> {
  const r = await api<FillReport & { error?: string }>('cart', { method: 'POST', body: { lines } }).catch(() => ({ status: 0, data: {} as FillReport & { error?: string } }))
  if (r.status === 200) return r.data
  if (r.status === 409) return 'not-connected'
  if (r.status === 400 && /50/.test(r.data.error ?? '')) return 'too-many'
  return 'error'
}

/** Krill's site. The cart is a side panel (cart icon, top right) – there is no separate cart page. */
export const KRILL_CART_URL = 'https://www.lojasredekrill.com.br/'
