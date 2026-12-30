import { useEffect, useState } from 'react'
import type { DeskCheck } from '@virga/client/desk'
import { api } from '../lib/api'
import { notifyState, turnNotifications } from '../lib/notify'
import { Bead } from '../ui/Signal'
import type { DeskData } from './DeskApp'
import type { DeskRoute } from './model'

/** Where a failed check is fixed, and what the button says. */
export function fixRoute(check: DeskCheck): { route: DeskRoute; label: string } | undefined {
  if (check.id === 'sources' || check.id.startsWith('key:') || check.id.startsWith('reach:')) return { route: { page: 'sources' }, label: 'Open Sources' }
  if (check.id === 'replies') return { route: { page: 'work' }, label: 'Open work' }
  return undefined
}

/**
 * The checks the owner should see in the conversation: those that fail.
 * "No sources yet" is left to the first-run steps, which say the same. "Away" (nothing reaches
 * you off the screen) is a suggestion, not something that stops Virga: it has its own quiet line.
 */
export function failingChecks(checks: readonly DeskCheck[], firstRun: boolean): DeskCheck[] {
  return checks.filter(check => !check.ok && check.id !== 'away' && !(firstRun && check.id === 'sources'))
}

const AWAY_LATER = 'virga.away-later'

/**
 * Away from the screen (desk.md): while nothing would reach you off the screen, one grey line says
 * how, with the two ways to fix it. "Not now" keeps it away from this browser for a week.
 */
export function AwayHint({ checks, data, firstRun }: { checks: readonly DeskCheck[]; data: DeskData; firstRun: boolean }) {
  const [later, setLater] = useState(() => Number(localStorage.getItem(AWAY_LATER) ?? 0) > Date.now())
  const [notify, setNotify] = useState(() => notifyState())
  const away = checks.find(check => check.id === 'away' && !check.ok)
  if (!away || later || firstRun || data.snapshot.role === 'member') return null
  return (
    <section className="d-away" aria-label="Hear from Virga while away">
      <p className="d-meta">{away.fix ?? away.title}</p>
      <div className="d-actions">
        {notify === 'off' && <button type="button" className="d-btn quiet small" onClick={() => { void turnNotifications(true, api).then(setNotify) }}>Turn on notifications</button>}
        <button type="button" className="d-btn quiet small" onClick={() => data.go({ page: 'rules' })}>Set a daily email</button>
        <button type="button" className="d-btn quiet small" onClick={() => { localStorage.setItem(AWAY_LATER, String(Date.now() + 7 * 86_400_000)); setLater(true) }}>Not now</button>
      </div>
    </section>
  )
}

/**
 * Setup (desk.md, "The conversation"): what stops Virga from working, as one
 * moment with a way to fix each thing. Owner only; read again whenever the
 * Desk changes.
 */
export function useHealth(data: DeskData): { checks: DeskCheck[]; reload: () => void } {
  const [checks, setChecks] = useState<DeskCheck[]>([])
  const [round, setRound] = useState(0)
  const owner = data.snapshot.role !== 'member'
  const version = `${data.snapshot.policy.version}:${data.snapshot.sources.map(source => `${source.id}${source.enabled ? '' : '-'}`).join(',')}`
  // Read again when a turn ends: a turn that failed (say the model account ran out of credit) shows here at once.
  const thinking = data.conversation.state?.thinking ?? false
  useEffect(() => {
    if (!owner || thinking) return
    const stop = new AbortController()
    // A server without the health route, or a failed read, shows nothing: this moment only helps.
    api.deskHealth(stop.signal).then(result => setChecks(result.checks), () => undefined)
    return () => stop.abort()
  }, [owner, version, data.now, round, thinking])
  return { checks: owner ? checks : [], reload: () => setRound(value => value + 1) }
}

export function Health({ data, checks, reload, firstRun }: { data: DeskData; checks: readonly DeskCheck[]; reload: () => void; firstRun: boolean }) {
  const owner = data.snapshot.role !== 'member'
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const run = async (action: NonNullable<DeskCheck['action']>) => {
    setBusy(true)
    setError(undefined)
    try {
      await api.deskSetSource(action.sourceId, { config: action.config })
      await data.reload()
      reload()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }
  const failing = failingChecks(checks, firstRun)
  if (!owner || failing.length === 0) return null
  // One button per page that fixes something, after the list; the same fix is said once.
  const fixes = [...new Map(failing.map(fixRoute).filter(fix => fix !== undefined).map(fix => [fix.label, fix])).values()]
  const shown = failing.slice(0, 3)
  return (
    <section className="d-moment" aria-label="Virga needs a hand">
      <p className="d-moment-head"><span className="d-signal d-signal-you"><Bead /></span><span>Virga needs a hand</span></p>
      <ul className="d-check-list">
        {shown.map(check => (
          <li key={check.id}>
            <span className="d-moment-text">{check.title}.</span>{' '}<span className="d-meta">{check.fix ?? check.detail}</span>
            {check.action && (
              <div className="d-actions d-check-action">
                <button type="button" className="d-btn primary" disabled={busy} onClick={() => { if (check.action) void run(check.action) }}>{check.action.label}</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {failing.length > shown.length && <p className="d-meta">And {failing.length - shown.length} more.</p>}
      {error && <p className="d-error" role="alert">{error}</p>}
      {fixes.length > 0 && (
        <div className="d-actions">
          {fixes.map(fix => <button key={fix.label} type="button" className="d-btn" onClick={() => data.go(fix.route)}>{fix.label}</button>)}
        </div>
      )}
    </section>
  )
}
