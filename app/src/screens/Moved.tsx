/**
 * The old test version (GitHub Pages / johansson.jp, a build without the server) only shows this:
 * where the real app is, and a way to take this phone's old counts along (backup export).
 */
import { useState } from 'react'
import { useStore, useT } from '../state/store'
import { exportBackup } from './Settings'

export const REAL_APP = 'https://despensa-tawny-seven.vercel.app/'

export function Moved() {
  const { s } = useStore()
  const t = useT()
  const [msg, setMsg] = useState('')
  const hasOldData = s.settings.onboarded
  return (
    <div className="onboarding">
      <div className="ob-body">
        <div className="ob-logo">🛒</div>
        <h1>{t.movedTitle}</h1>
        <p>{t.movedText}</p>
        <a className="btn primary big full" href={REAL_APP}>{t.movedOpen}</a>
        {hasOldData && (
          <>
            <p className="small">{t.movedBackup}</p>
            <button className="btn ghost full" onClick={() => exportBackup(s, setMsg, t)}>{t.exportBtn}</button>
            {msg && <p className="small">{msg}</p>}
          </>
        )}
      </div>
    </div>
  )
}
