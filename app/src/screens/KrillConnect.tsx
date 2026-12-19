import { useEffect, useState } from 'react'
import { useT } from '../state/store'
import { connectKrill, disconnectKrill, hasServer, krillStatus, type KrillStatus } from '../sync/backend'
import { useHome } from '../sync/home'

/**
 * Settings card: connect the household's Krill account to the server, once.
 * The owner pastes the `cliente-token` cookie value (copied on a computer, see the steps text).
 * The server checks it with Krill and keeps it; this phone never stores it.
 */
export function KrillConnect() {
  const t = useT()
  const { home } = useHome()
  const [status, setStatus] = useState<KrillStatus | null>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const refresh = () => krillStatus().then((s) => { setStatus(s); setFailed(false) }).catch(() => setFailed(true))
  useEffect(() => { if (hasServer && home) refresh() }, [home])

  if (!hasServer) {
    return <div className="row"><span>{t.krillAccount}</span><span className="muted small">{t.krillNoServer}</span></div>
  }

  if (!home) {
    return <div className="row"><span>{t.krillAccount}</span><span className="muted small">{t.krillNeedsHome}</span></div>
  }

  const submit = async () => {
    setBusy(true)
    setMsg('')
    const r = await connectKrill(token).catch(() => 'error' as const)
    setBusy(false)
    if (r === 'ok') { setToken(''); setOpen(false); refresh() }
    else setMsg(r === 'bad-format' ? t.krillBadFormat : r === 'rejected' ? t.krillRejected : t.krillError)
  }

  const good = status?.connected && !status.needsReconnect
  return (
    <>
      <div className="row">
        <span>{t.krillAccount}</span>
        {failed ? <span className="muted small">{t.krillError}</span>
          : !status ? <span className="muted small">…</span>
          : good ? <span className="okc">✓ {t.connected}</span>
          : open ? null
          : <button className="btn primary" onClick={() => setOpen(true)}>{status.connected ? t.krillReconnect : t.krillConnect}</button>}
      </div>
      {good && !open && (
        <p className="small muted">
          {status!.connectedAt && t.krillSince.replace('{d}', status!.connectedAt.slice(0, 10))}{' '}
          <button className="link" onClick={() => setOpen(true)}>{t.krillReconnect}</button>{' · '}
          <button className="link" onClick={() => disconnectKrill().then(refresh)}>{t.krillDisconnect}</button>
        </p>
      )}
      {open && (
        <div>
          <ol className="small">{t.krillSteps.map((s, i) => <li key={i}>{s}</li>)}</ol>
          <textarea className="input" rows={3} value={token} placeholder="eyJ…" autoComplete="off" spellCheck={false}
            onChange={(e) => setToken(e.target.value)} style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }} />
          <div className="row gap">
            <button className="btn ghost" onClick={() => { setOpen(false); setToken(''); setMsg('') }}>{t.cancel}</button>
            <button className="btn primary" disabled={busy || !token.trim()} onClick={submit}>{busy ? '…' : t.krillConnect}</button>
          </div>
          {msg && <p className="small">{msg}</p>}
        </div>
      )}
    </>
  )
}
