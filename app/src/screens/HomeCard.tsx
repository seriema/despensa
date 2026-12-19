import { useState } from 'react'
import { fmt } from '../i18n'
import { useT } from '../state/store'
import { createInvite, hasServer } from '../sync/backend'
import { useHome } from '../sync/home'

/**
 * Settings card "Home & phones": start a home, invite the other phone (a link that opens the app
 * already joined – easiest for Alice), or join with a code typed in.
 */
/** `inTutorial`: the tutorial page already has the title, so leave it out here. */
export function HomeCard({ inTutorial = false }: { inTutorial?: boolean }) {
  const t = useT()
  const { home, status, join, startHome, joinFailed } = useHome()
  const [code, setCode] = useState('')
  const [invite, setInvite] = useState<string | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  if (!hasServer) return null

  const link = invite ? `${location.origin}/?join=${invite}` : ''
  const makeInvite = async () => {
    setBusy(true)
    try { setInvite(await createInvite()) } catch { setMsg(t.homeError) }
    setBusy(false)
  }
  const share = async () => {
    const text = fmt(t.homeShareText, { link })
    try {
      if (navigator.share) await navigator.share({ text })
      else { await navigator.clipboard.writeText(link); setMsg(t.homeCopied) }
    } catch { /* closed the share sheet */ }
  }
  const doJoin = async () => {
    setBusy(true)
    setMsg('')
    try { await join(code); setCode('') } catch (e) { setMsg((e as Error).message === 'invalid' ? t.homeBadCode : t.homeError) }
    setBusy(false)
  }

  const statusText = { off: '', loading: '…', 'no-home': '', synced: '✓ ' + t.homeSynced, saving: t.homeSaving, error: t.homeError }[status]
  return (
    <>
      <div className="row">{!inTutorial && <h4>🏠 {t.homeTitle}</h4>}<span className="small muted">{statusText}</span></div>
      {home ? (
        <>
          <p className="small muted">{t.homeInviteHint}</p>
          {!invite && <button className="btn ghost" disabled={busy} onClick={makeInvite}>{t.homeInvite}</button>}
          {invite && (
            <div>
              <p className="center" style={{ fontSize: 28, letterSpacing: 4, fontWeight: 700, margin: '6px 0' }}>{invite}</p>
              <p className="small muted">{t.homeInviteValid}</p>
              <button className="btn primary full" onClick={share}>{t.homeShare}</button>
            </div>
          )}
        </>
      ) : status !== 'loading' && (
        <>
          <p className="small muted">{t.homeNoneHint}</p>
          <div className="row gap">
            <input className="input" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder={t.homeCodePlaceholder}
              maxLength={6} autoCapitalize="characters" autoComplete="off" style={{ margin: 0, letterSpacing: 3 }} />
            <button className="btn primary" disabled={busy || code.trim().length < 6} onClick={doJoin}>{t.homeJoin}</button>
          </div>
          <button className="link" disabled={busy} onClick={() => startHome().catch(() => setMsg(t.homeError))}>{t.homeStart}</button>
        </>
      )}
      {joinFailed && !home && <p className="small">{t.homeBadCode}</p>}
      {msg && <p className="small">{msg}</p>}
    </>
  )
}
