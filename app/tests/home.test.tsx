// @vitest-environment jsdom
/**
 * HomeProvider (sync between phones) against a fake backend: one "server" shared by two simulated phones.
 */
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Newer Node versions have their own (often disabled) global localStorage that hides jsdom's.
// Use a plain in-memory one so the tests behave the same on every Node version (Vercel's included).
const mem = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)) },
    removeItem: (k: string) => { mem.delete(k) },
    clear: () => mem.clear(),
    key: (i: number) => [...mem.keys()][i] ?? null,
    get length() { return mem.size },
  },
})

// ---- fake server: one home with a state doc; watchers get other phones' saves -------------------
const server = {
  members: new Map<string, string>(), // phone → home
  doc: null as unknown,
  pushes: 0,
  watchers: [] as { phone: string; cb: (d: unknown) => void }[],
  invites: new Map<string, string>(),
  priceRefreshes: 0,
}
let currentPhone = 'A'
vi.mock('../src/sync/backend', () => ({
  hasServer: true,
  myHome: async () => server.members.get(currentPhone) ?? null,
  createHome: async () => { server.members.set(currentPhone, 'H'); return 'H' },
  joinHome: async (code: string) => {
    const h = server.invites.get(code)
    if (!h) throw new Error('invalid')
    server.invites.delete(code)
    server.members.set(currentPhone, h)
    return h
  },
  pullState: async () => (server.doc ? { doc: structuredClone(server.doc), updatedAt: '' } : null),
  pushState: async (_h: string, doc: unknown) => {
    const from = currentPhone
    server.doc = structuredClone(doc)
    server.pushes++
    for (const w of server.watchers) if (w.phone !== from) w.cb(structuredClone(doc))
  },
  watchState: async (_h: string, cb: (d: unknown) => void) => {
    const w = { phone: currentPhone, cb }
    server.watchers.push(w)
    return () => { server.watchers = server.watchers.filter((x) => x !== w) }
  },
}))
vi.mock('../src/sync/history', () => ({ loadHistory: async () => 0 }))
vi.mock('../src/sync/prices', () => ({
  loadLivePrices: async () => undefined,
  refreshPricesNow: async () => { server.priceRefreshes++; return 'not-connected' },
  todayInBrazil: () => '2026-12-19',
}))

const { StoreProvider, useStore } = await import('../src/state/store')
const { HomeProvider, useHome } = await import('../src/sync/home')

type Handle = { s: any; d: any; home: ReturnType<typeof useHome> }
function mount(phone: string, url = '/') {
  currentPhone = phone
  history.replaceState(null, '', url)
  localStorage.clear()
  const h = {} as Handle
  function Probe() {
    const { s, d } = useStore()
    h.s = s; h.d = d; h.home = useHome()
    return null
  }
  const r = render(<StoreProvider><HomeProvider><Probe /></HomeProvider></StoreProvider>)
  return { h, unmount: r.unmount }
}
const flush = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  server.members.clear(); server.doc = null; server.pushes = 0; server.watchers = []; server.invites.clear(); server.priceRefreshes = 0
})
afterEach(() => vi.useRealTimers())

describe('home sync', () => {
  it('a phone without a home stays local: nothing is saved anywhere', async () => {
    const { h } = mount('A')
    await flush(50)
    expect(h.home.home).toBeNull()
    expect(h.home.status).toBe('no-home')
    act(() => h.d({ type: 'settings', patch: { freeDeliveryThreshold: 700 } }))
    await flush(2000)
    expect(server.pushes).toBe(0)
  })

  it('starting a home uploads this phone’s list once', async () => {
    const { h } = mount('A')
    await flush(50)
    await act(async () => { await h.home.startHome() })
    await flush(50)
    expect(h.home.status).toBe('synced')
    expect(server.pushes).toBe(1)
    expect((server.doc as any).items.length).toBe(h.s.items.length)
  })

  it('edits are saved ~1 s after the last change (not on every keystroke)', async () => {
    server.members.set('A', 'H')
    const { h } = mount('A')
    await flush(50)
    const p0 = server.pushes
    act(() => h.d({ type: 'settings', patch: { freeDeliveryThreshold: 6 } }))
    act(() => h.d({ type: 'settings', patch: { freeDeliveryThreshold: 65 } }))
    act(() => h.d({ type: 'settings', patch: { freeDeliveryThreshold: 650 } }))
    await flush(500)
    expect(server.pushes).toBe(p0)
    await flush(700)
    expect(server.pushes).toBe(p0 + 1)
    expect((server.doc as any).settings.freeDeliveryThreshold).toBe(650)
  })

  it('joining by link: gets the home’s list, skips the tutorial, keeps own language, no echo save', async () => {
    server.members.set('A', 'H')
    server.doc = { items: [], settings: { freeDeliveryThreshold: 777 }, inventory: { have: {} } }
    server.invites.set('ABC123', 'H')
    const { h } = mount('B', '/?join=ABC123')
    await flush(100)
    expect(h.home.home).toBe('H')
    expect(h.home.joinedExisting).toBe(true)
    expect(h.s.settings.onboarded).toBe(true)
    expect(h.s.settings.freeDeliveryThreshold).toBe(777)
    expect(location.search).toBe('') // code removed from the address bar
    await flush(2000)
    expect(server.pushes).toBe(0) // applying the home's state must not be sent back
  })

  it('a used or wrong code says so and leaves the phone without a home', async () => {
    const { h } = mount('B', '/?join=NOPE00')
    await flush(100)
    expect(h.home.joinFailed).toBe(true)
    expect(h.home.home).toBeNull()
  })

  it('the other phone’s change arrives live and is not echoed back', async () => {
    server.members.set('A', 'H')
    server.doc = { items: [], settings: { freeDeliveryThreshold: 600 }, inventory: { have: {} } }
    server.members.set('B', 'H')
    const { h } = mount('B')
    await flush(100)
    const p0 = server.pushes
    // phone A saves
    const a = server.watchers.find((w) => w.phone === 'B')!
    act(() => a.cb({ ...(server.doc as any), settings: { freeDeliveryThreshold: 650 } }))
    await flush(2000)
    expect(h.s.settings.freeDeliveryThreshold).toBe(650)
    expect(server.pushes).toBe(p0)
  })

  it('checks prices once on open when there is no check today', async () => {
    server.members.set('A', 'H')
    mount('A')
    await flush(100)
    expect(server.priceRefreshes).toBe(1)
  })
})
