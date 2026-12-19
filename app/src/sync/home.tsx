/**
 * Keeps this phone's state in sync with its home on the server (Supabase), when the build has a server.
 *
 * - On start: find this phone's home. If the home already has a saved state, show it (keeping this
 *   phone's own settings); if not, this phone's state becomes the home's first version.
 * - Local changes are saved to the home ~1 s after the last edit.
 * - Changes saved by the other phone arrive live and replace the shared part here.
 * - Opening a link with ?join=CODE joins that home straight away (how Alice's phone gets set up).
 * Last write wins: fine for two people who rarely edit the same thing at the same second.
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useStore } from '../state/store'
import { createHome, hasServer, joinHome, myHome, pullState, pushState, watchState } from './backend'
import { sharedPart, withLocalDevice } from './sync'
import { loadLivePrices, refreshPricesNow, todayInBrazil } from './prices'
import { loadHistory } from './history'

type SyncStatus = 'off' | 'loading' | 'no-home' | 'synced' | 'saving' | 'error'

interface HomeCtx {
  home: string | null
  status: SyncStatus
  /** Set by a ?join= link that didn't work (expired or used code). */
  joinFailed: boolean
  /** True when this phone joined an existing home (its list is already set up). */
  joinedExisting: boolean
  /** Newest day of live Krill prices in the app (undefined = only the 2026-11-17 snapshot). */
  pricesDay?: string
  /** Changes whenever live prices were merged – screens re-render on it. */
  priceVersion: number
  updatePrices: () => Promise<'ok' | 'not-connected' | 'error'>
  startHome: () => Promise<void>
  join: (code: string) => Promise<void>
}

const Ctx = createContext<HomeCtx | null>(null)

export function HomeProvider({ children }: { children: ReactNode }) {
  const { s, d } = useStore()
  const [home, setHome] = useState<string | null>(null)
  const [status, setStatus] = useState<SyncStatus>(hasServer ? 'loading' : 'off')
  const [joinFailed, setJoinFailed] = useState(false)
  const [joinedExisting, setJoinedExisting] = useState(false)
  const [pricesDay, setPricesDay] = useState<string>()
  const [priceVersion, setPriceVersion] = useState(0)
  const reloadPrices = async () => {
    const day = await loadLivePrices()
    setPricesDay(day)
    setPriceVersion((v) => v + 1)
    return day
  }
  const latest = useRef(s)
  latest.current = s
  const ready = useRef(false) // true once the first pull is done – don't save before that
  const skipSave = useRef(false) // the next state change came from the server, don't echo it back

  const applyRemote = (doc: unknown) => {
    skipSave.current = true
    d({ type: 'restore', state: withLocalDevice(latest.current, doc) })
  }

  // 1. Which home is this phone in? (A ?join= link joins first.)
  useEffect(() => {
    if (!hasServer) return
    ;(async () => {
      const params = new URLSearchParams(location.search)
      const code = params.get('join')
      if (code) {
        history.replaceState(null, '', location.pathname) // don't re-join on reload
        try {
          const h = await joinHome(code)
          d({ type: 'settings', patch: { onboarded: true } }) // the home already has its list
          setJoinedExisting(true)
          setHome(h)
          return
        } catch {
          setJoinFailed(true)
        }
      }
      const h = await myHome()
      setHome(h)
      if (!h) setStatus('no-home')
    })().catch(() => setStatus('error'))
  }, [])

  // 2. First pull, then live updates from the other phone.
  useEffect(() => {
    if (!home) return
    let stop: (() => void) | undefined
    let cancelled = false
    ready.current = false
    ;(async () => {
      const row = await pullState(home)
      if (cancelled) return
      if (row) applyRemote(row.doc)
      else await pushState(home, sharedPart(latest.current))
      ready.current = true
      setStatus('synced')
      stop = await watchState(home, applyRemote)
      // Live prices; if nobody has checked today yet (daily job runs ~07:00), check now.
      // CHECK_V bumps when the server starts collecting more (v2: shelf neighbours for backups).
      const CHECK_V = '2'
      const day = await reloadPrices().catch(() => undefined)
      const stale = day !== todayInBrazil() || localStorage.getItem('despensa:priceCheckV') !== CHECK_V
      if (stale && (await refreshPricesNow()) === 'ok') {
        localStorage.setItem('despensa:priceCheckV', CHECK_V)
        await reloadPrices().catch(() => {})
      }
      // New Krill orders since the built-in history (spending, "last bought").
      if ((await loadHistory(todayInBrazil()).catch(() => 0)) > 0) setPriceVersion((v) => v + 1)
    })().catch(() => setStatus('error'))
    return () => { cancelled = true; stop?.() }
  }, [home])

  // 3. Save local changes to the home.
  useEffect(() => {
    if (!home || !ready.current) return
    if (skipSave.current) { skipSave.current = false; return }
    setStatus('saving')
    const timer = setTimeout(() => {
      pushState(home, sharedPart(latest.current)).then(() => setStatus('synced')).catch(() => setStatus('error'))
    }, 1000)
    return () => clearTimeout(timer)
  }, [s, home])

  const value: HomeCtx = {
    home, status, joinFailed, joinedExisting, pricesDay, priceVersion,
    updatePrices: async () => {
      const r = await refreshPricesNow()
      if (r === 'ok') await reloadPrices().catch(() => {})
      return r
    },
    startHome: async () => { setJoinedExisting(false); setHome(await createHome()) },
    join: async (code) => {
      const h = await joinHome(code)
      setJoinFailed(false)
      setJoinedExisting(true)
      setHome(h)
    },
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useHome() {
  const c = useContext(Ctx)
  if (!c) throw new Error('useHome outside HomeProvider')
  return c
}
