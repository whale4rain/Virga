import { useCallback, useEffect, useState } from 'react'
import type { DeskForecast as Forecast, DeskPolicy } from '@virga/client/desk'
import { api, ApiError } from '../lib/api'
import type { DeskData } from './DeskApp'
import { age, topicLabel } from './model'

type AcceptMode = DeskPolicy['body']['acceptMode']

const MODES: ReadonlyArray<{ mode: AcceptMode; label: string; hint: string }> = [
  { mode: 'off', label: 'Off', hint: 'Only what people you allow ask for. Nothing by rule.' },
  { mode: 'observe', label: 'Watch', hint: 'Rules only record what Virga would have taken on. You review it here.' },
  { mode: 'act', label: 'Act', hint: 'Rules you let act start work by themselves. Merging stays yours.' },
]

/** Save a new accept mode on top of the current Policy. */
export async function saveAcceptMode(policy: DeskPolicy, mode: AcceptMode): Promise<DeskPolicy> {
  return (await api.deskSavePolicy({ ...policy.body, acceptMode: mode }, policy.version)).policy
}

/**
 * Forecast: what Virga would have taken on
 * by itself, and how often it was right, per rule. A rule only watches until
 * you let the Desk act.
 */
export function DeskForecast({ data }: { data: DeskData }) {
  const [forecast, setForecast] = useState<Forecast | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState<string | undefined>()
  const policy = data.snapshot.policy

  const load = useCallback(async () => {
    try {
      setForecast(await api.deskForecast())
      setError(undefined)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [])
  useEffect(() => { void load() }, [load, data.now])

  const run = async (key: string, task: () => Promise<unknown>) => {
    setBusy(key)
    setError(undefined)
    try {
      await task()
      await Promise.all([load(), data.reload()])
    } catch (caught) {
      setError(caught instanceof ApiError && caught.status === 409
        ? 'The rules changed somewhere else meanwhile. Here they are as they are now; try again.'
        : caught instanceof Error ? caught.message : String(caught))
      await data.reload()
    } finally {
      setBusy(undefined)
    }
  }

  const waiting = forecast?.forecasts.filter(entry => !entry.decision.review) ?? []
  const reviewed = forecast?.forecasts.filter(entry => entry.decision.review) ?? []
  const summaries = new Map((forecast?.summary.rules ?? []).map(row => [row.ruleId, row]))

  const owner = data.snapshot.role !== 'member'
  const mode = MODES.find(entry => entry.mode === policy.body.acceptMode)

  return (
    <div className="d-page">
      <p className="d-lede">What Virga would have taken on by itself, and how often it was right. A rule only watches and records until you let the Desk act.</p>
      {error && <div className="d-notice err" role="alert"><div className="grow"><span>{error}</span></div></div>}

      <section className="d-card" aria-labelledby="desk-mode-label">
        <div className="d-card-head"><span className="d-card-title" id="desk-mode-label">Work by rule</span></div>
        <div className="d-seg" role="radiogroup" aria-labelledby="desk-mode-label">
          {MODES.map(entry => (
            <button key={entry.mode} type="button" role="radio" aria-checked={policy.body.acceptMode === entry.mode}
              disabled={busy !== undefined || !owner} onClick={() => { if (policy.body.acceptMode !== entry.mode) void run('mode', () => saveAcceptMode(policy, entry.mode)) }}>
              {entry.label}
            </button>
          ))}
        </div>
        <p className="d-card-note">{mode?.hint}{owner ? '' : ' Only the Desk\'s owner can change this.'}</p>
      </section>

      <section className="d-part" aria-label="Waiting for your call">
        <div className="d-part-head"><h2>Waiting for your call</h2></div>
        {!forecast && !error && <><div className="d-skeleton" aria-hidden /><span className="visually-hidden" role="status">Loading forecasts</span></>}
        {forecast && waiting.length === 0 && <p className="d-part-note">Nothing to review. New forecasts show here as rules match.</p>}
        <div className="d-stack">
          {waiting.map(entry => {
            const rules = (entry.decision.judgements ?? []).filter(judgement => judgement.applies).map(judgement => judgement.ruleId)
            const title = entry.decision.would?.title ?? entry.decision.reason
            return (
              <article key={entry.decision.id} className="d-card" aria-label={title}>
                <div className="d-card-head">
                  <span className="d-card-title">Would take on: {title}</span>
                  <span className="d-card-state">{age(entry.decision.at, data.now)}</span>
                </div>
                {entry.decision.would?.scope && <p className="d-card-text">{entry.decision.would.scope}</p>}
                {entry.signal && <div className="d-quote"><span className="d-quote-text">{entry.signal.text}</span></div>}
                <p className="d-card-note">
                  {rules.length ? `Rule ${rules.map(id => `“${id}”`).join(', ')} matched` : 'No rule named'}
                  {entry.signal && <>, from {entry.signal.actor.name ?? entry.signal.actor.id}</>}
                  {entry.topic && <> on {entry.topic.url ? <a href={entry.topic.url} target="_blank" rel="noreferrer">{topicLabel(entry.topic)}</a> : topicLabel(entry.topic)}</>}
                </p>
                <div className="d-actions">
                  <button type="button" className="d-btn" disabled={busy !== undefined} aria-label={`Right call: ${entry.decision.would?.title ?? 'this forecast'}`}
                    onClick={() => void run(entry.decision.id, () => api.deskReviewForecast(entry.decision.id, true))}>Right</button>
                  <button type="button" className="d-btn" disabled={busy !== undefined} aria-label={`Wrong call: ${entry.decision.would?.title ?? 'this forecast'}`}
                    onClick={() => void run(entry.decision.id, () => api.deskReviewForecast(entry.decision.id, false))}>Wrong</button>
                </div>
              </article>
            )
          })}
        </div>
      </section>

      <section className="d-part" aria-labelledby="d-forecast-rules">
        <div className="d-part-head"><h2 id="d-forecast-rules">How each rule is doing</h2><a className="d-btn quiet small" href="#desk/rules">Edit rules</a></div>
        {policy.body.rules.length === 0 && <p className="d-part-note">No written rules yet. Add one in <a href="#desk/rules">Rules</a>; until then only people you allow can give Virga work.</p>}
        <div className="d-stack">
          {policy.body.rules.map(rule => {
            const row = summaries.get(rule.id)
            const right = row?.right ?? 0
            const wrong = row?.wrong ?? 0
            const total = row?.forecasts ?? 0
            const cells = Array.from({ length: Math.min(10, total) }, (_, index) => index < right ? 'r' : index < right + wrong ? 'w' : '')
            const state = !rule.enabled ? 'Off' : policy.body.acceptMode === 'act' && rule.act ? 'Acts on its own' : policy.body.acceptMode === 'off' ? 'Paused' : 'Watching'
            return (
              <div key={rule.id} className="d-card">
                <div className="d-card-head"><span className="d-card-title">{rule.id}</span><span className="d-card-state">{state}</span></div>
                <p className="d-card-text">{rule.text}</p>
                <p className="d-card-note">
                  {total > 0 && <span className="d-record" aria-hidden>{cells.map((cell, index) => <span key={index} className={cell} />)}</span>}
                  {total === 0 ? 'Nothing forecast this week' : `${total} this week, ${right} right, ${wrong} wrong${total - right - wrong ? `, ${total - right - wrong} not reviewed` : ''}`}
                </p>
              </div>
            )
          })}
        </div>
      </section>

      {reviewed.length > 0 && (
        <details className="d-howto d-part" aria-label="Reviewed">
          <summary>Reviewed ({reviewed.length})</summary>
          <div className="d-stack">
            {reviewed.map(entry => (
              <div key={entry.decision.id} className="d-card">
                <div className="d-card-head">
                  <span className="d-card-text">{entry.decision.would?.title ?? entry.decision.reason}</span>
                  <span className="d-card-state">{age(entry.decision.at, data.now)}</span>
                </div>
                <span className="d-card-note">{entry.decision.review?.right ? 'You said right' : 'You said wrong'}{entry.decision.review?.note ? `: ${entry.decision.review.note}` : ''}</span>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  )
}
