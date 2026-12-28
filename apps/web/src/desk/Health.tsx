import { useEffect, useState } from 'react'
import type { DeskCheck } from '@virga/client/desk'
import { api } from '../lib/api'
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
 * "No sources yet" is left to the first-run steps, which say the same.
 */
export function failingChecks(checks: readonly DeskCheck[], firstRun: boolean): DeskCheck[] {
  return checks.filter(check => !check.ok && !(firstRun && check.id === 'sources'))
}

/**
 * Setup (desk.md, "The conversation"): what stops Virga from working, as one
 * moment with a way to fix each thing. Owner only; read again whenever the
 * Desk changes.
 */
export function useHealth(data: DeskData): DeskCheck[] {
  const [checks, setChecks] = useState<DeskCheck[]>([])
  const owner = data.snapshot.role !== 'member'
  const version = `${data.snapshot.policy.version}:${data.snapshot.sources.map(source => `${source.id}${source.enabled ? '' : '-'}`).join(',')}`
  useEffect(() => {
    if (!owner) return
    const stop = new AbortController()
    // A server without the health route, or a failed read, shows nothing: this moment only helps.
    api.deskHealth(stop.signal).then(result => setChecks(result.checks), () => undefined)
    return () => stop.abort()
  }, [owner, version, data.now])
  return owner ? checks : []
}

export function Health({ data, checks, firstRun }: { data: DeskData; checks: readonly DeskCheck[]; firstRun: boolean }) {
  const owner = data.snapshot.role !== 'member'
  const failing = failingChecks(checks, firstRun)
  if (!owner || failing.length === 0) return null
  // One button per page that fixes something, after the list; the same fix is said once.
  const fixes = [...new Map(failing.map(fixRoute).filter(fix => fix !== undefined).map(fix => [fix.label, fix])).values()]
  const shown = failing.slice(0, 3)
  return (
    <section className="d-moment" aria-label="Virga needs a hand">
      <p className="d-moment-head"><span className="d-signal d-signal-you"><Bead /></span><span>Virga needs a hand</span></p>
      <ul className="d-check-list">
        {shown.map(check => <li key={check.id}><span className="d-moment-text">{check.title}.</span>{' '}<span className="d-meta">{check.fix ?? check.detail}</span></li>)}
      </ul>
      {failing.length > shown.length && <p className="d-meta">And {failing.length - shown.length} more.</p>}
      {fixes.length > 0 && (
        <div className="d-actions">
          {fixes.map(fix => <button key={fix.label} type="button" className="d-btn" onClick={() => data.go(fix.route)}>{fix.label}</button>)}
        </div>
      )}
    </section>
  )
}
