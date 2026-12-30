import { DailyEmail } from './DailyEmail'
import { useState } from 'react'
import { DESK_ACT_EVIDENCE, DESK_DEFAULT_LIMITS, type DeskAdmissionRule, type DeskLimits, type DeskPolicy, type DeskPolicyReplay } from '@virga/client/desk'
import { api, ApiError } from '../lib/api'
import type { DeskData } from './DeskApp'
import { loginList } from './model'

type Body = DeskPolicy['body']
type SourcePart = Body['sources'][string]

/** The form's copy of a Source's part: lists as typed text, so editing keeps the person's commas. */
interface PartDraft {
  allowed: string
  bots: string
  admission: DeskAdmissionRule[]
}

export interface RulesDraft {
  acceptMode: Body['acceptMode']
  rules: Body['rules']
  sources: Record<string, PartDraft>
  /** With the defaults filled in; only what differs from them is saved. */
  limits: DeskLimits
}

/** A Policy's limits with the defaults filled in. */
export function limitsOf(body: Pick<Body, 'limits'>): DeskLimits {
  const limits = body.limits ?? {}
  return { ...DESK_DEFAULT_LIMITS, ...limits, budget: { ...DESK_DEFAULT_LIMITS.budget, ...limits.budget } }
}

/** The limits a Policy saves: only those that differ from the defaults. */
function savedLimits(limits: DeskLimits): Partial<DeskLimits> | undefined {
  const out: Partial<DeskLimits> = {}
  if (limits.slots !== DESK_DEFAULT_LIMITS.slots) out.slots = limits.slots
  if (limits.dailyWorks !== DESK_DEFAULT_LIMITS.dailyWorks) out.dailyWorks = limits.dailyWorks
  if (limits.budget.tokens !== DESK_DEFAULT_LIMITS.budget.tokens || limits.budget.minutes !== DESK_DEFAULT_LIMITS.budget.minutes) out.budget = { ...limits.budget }
  // The month's cap and the price have no default: kept when set, so saving Rules never drops them.
  if (limits.monthlyTokens !== undefined) out.monthlyTokens = limits.monthlyTokens
  if (limits.tokenPrice !== undefined) out.tokenPrice = { ...limits.tokenPrice }
  return Object.keys(out).length ? out : undefined
}

export function draftOf(body: Body): RulesDraft {
  const sources: Record<string, PartDraft> = {}
  for (const [id, part] of Object.entries(body.sources)) {
    sources[id] = { allowed: part.allowed.join(', '), bots: part.bots.join(', '), admission: [...(part.admission ?? [])] }
  }
  return { acceptMode: body.acceptMode, rules: body.rules.map(rule => ({ ...rule })), sources, limits: limitsOf(body) }
}

/** The Policy body a draft saves as; Sources the draft never touched keep an empty part. */
export function bodyOf(draft: RulesDraft, sourceIds: readonly string[]): Body {
  const sources: Record<string, SourcePart> = {}
  for (const id of sourceIds) {
    const part = draft.sources[id]
    sources[id] = {
      allowed: loginList(part?.allowed ?? ''),
      bots: loginList(part?.bots ?? ''),
      ...(part?.admission.length ? { admission: part.admission.map(row => ({ from: row.from, ...(row.event ? { event: row.event } : {}), ...(row.topic?.trim() ? { topic: row.topic.trim() } : {}) })) } : {}),
    }
  }
  const limits = savedLimits(draft.limits)
  return {
    acceptMode: draft.acceptMode,
    rules: draft.rules.filter(rule => rule.id.trim() && rule.text.trim()).map(rule => ({ id: rule.id.trim(), text: rule.text.trim(), enabled: rule.enabled, ...(rule.act ? { act: true } : {}) })),
    sources,
    ...(limits ? { limits } : {}),
  }
}

/** How many things differ between two Policy bodies, for the save bar. */
export function changeCount(a: Body, b: Body): number {
  let changes = a.acceptMode === b.acceptMode ? 0 : 1
  const ids = new Set([...a.rules.map(rule => rule.id), ...b.rules.map(rule => rule.id)])
  for (const id of ids) {
    const left = a.rules.find(rule => rule.id === id)
    const right = b.rules.find(rule => rule.id === id)
    if (JSON.stringify(left) !== JSON.stringify(right)) changes += 1
  }
  if (JSON.stringify(limitsOf(a)) !== JSON.stringify(limitsOf(b))) changes += 1
  for (const id of new Set([...Object.keys(a.sources), ...Object.keys(b.sources)])) {
    if (JSON.stringify(a.sources[id] ?? { allowed: [], bots: [] }) !== JSON.stringify(b.sources[id] ?? { allowed: [], bots: [] })) changes += 1
  }
  return changes
}

const FROM: ReadonlyArray<{ value: DeskAdmissionRule['from']; label: string }> = [
  { value: 'allowed', label: 'People who may ask' },
  { value: 'bots', label: 'Listed bots' },
  { value: 'anyone', label: 'Anyone' },
]
const EVENTS: ReadonlyArray<{ value: DeskAdmissionRule['event'] | ''; label: string }> = [
  { value: '', label: 'Any message' },
  { value: 'opened', label: 'Opens an issue or PR' },
  { value: 'comment', label: 'Comments' },
  { value: 'review', label: 'Reviews' },
  { value: 'check', label: 'A check fails' },
]

function eventOf(value: string): DeskAdmissionRule['event'] | undefined {
  return value === 'opened' || value === 'comment' || value === 'review' || value === 'check' ? value : undefined
}

/** A number field's value as a whole number; an empty or odd field is 0, which the server refuses with a reason. */
function whole(value: string): number {
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : 0
}

/** Why the month's cap or the price would be refused on Save (policy's limits check), or nothing. */
export function limitsProblem(limits: DeskLimits): string | undefined {
  const cap = limits.monthlyTokens
  if (cap !== undefined && (cap < 100_000 || cap > 100_000_000_000)) return 'The monthly cap is from 0.1 to 100,000 million tokens; leave it empty for no cap.'
  const price = limits.tokenPrice
  if (price && (price.perMillion < 0 || price.perMillion > 10_000)) return 'The price per million tokens is from 0 to 10,000; leave it empty for no price.'
  if (price && !/^[A-Z]{3}$/u.test(price.currency)) return 'The currency is a three-letter code, like USD or EUR.'
  return undefined
}

/** One line for a replay's count of changes. */
export function replaySummary(replay: DeskPolicyReplay): string {
  const parts = [
    replay.admitted ? `${replay.admitted} more would reach Virga` : '',
    replay.dropped ? `${replay.dropped} would no longer reach it` : '',
    replay.restrengthened ? `${replay.restrengthened} would count differently` : '',
  ].filter(Boolean)
  const looked = `Of ${replay.signals === 1 ? '1 recent message' : `${replay.signals} recent messages`}`
  return parts.length ? `${looked}, ${parts.join(', ')}.` : `${looked}, none would be handled differently.`
}

const KIND_TITLE: Record<string, string> = { github: 'GitHub', slack: 'Slack', feishu: 'Feishu', mail: 'Mail', calendar: 'Calendar' }

function fromOf(value: string): DeskAdmissionRule['from'] {
  return value === 'bots' || value === 'anyone' ? value : 'allowed'
}

/**
 * Rules (super-agent design, "Rules"): who may give Virga work, and what it
 * may start by itself. Saving makes a new version; work already running is
 * told what changed.
 */
export function DeskRules({ data }: { data: DeskData }) {
  const { policy, sources } = data.snapshot
  const [base, setBase] = useState(policy)
  const [draft, setDraft] = useState(() => draftOf(policy.body))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [saved, setSaved] = useState<number | undefined>()
  const [replay, setReplay] = useState<{ body: string; version: number; result: DeskPolicyReplay } | undefined>()
  const sourceIds = sources.map(source => source.id)
  const body = bodyOf(draft, sourceIds)
  const changes = changeCount(bodyOf(draftOf(base.body), sourceIds), body)
  const problem = limitsProblem(draft.limits)

  // A newer version saved elsewhere replaces an untouched form.
  if (policy.version !== base.version && changes === 0) {
    setBase(policy)
    setDraft(draftOf(policy.body))
  }
  // A check was made against the saved version it was compared with; a newer one makes it stale.
  const shownReplay = replay && replay.body === JSON.stringify(body) && replay.version === policy.version ? replay.result : undefined

  const part = (id: string): PartDraft => draft.sources[id] ?? { allowed: '', bots: '', admission: [] }
  const setPart = (id: string, patch: Partial<PartDraft>) => setDraft(current => ({ ...current, sources: { ...current.sources, [id]: { ...part(id), ...patch } } }))
  const setLimits = (patch: Partial<DeskLimits>) => setDraft(current => ({ ...current, limits: { ...current.limits, ...patch } }))
  // An empty field means no cap, or no price: the key leaves the limits.
  const setCap = (text: string) => setDraft(current => {
    const { slots, dailyWorks, budget, tokenPrice } = current.limits
    const rest: DeskLimits = { slots, dailyWorks, budget, ...(tokenPrice ? { tokenPrice } : {}) }
    const millions = Number.parseFloat(text)
    return { ...current, limits: text.trim() === '' || !Number.isFinite(millions) ? rest : { ...rest, monthlyTokens: Math.round(millions * 1_000_000) } }
  })
  const setPrice = (perMillionText: string, currency: string) => setDraft(current => {
    const { slots, dailyWorks, budget, monthlyTokens } = current.limits
    const rest: DeskLimits = { slots, dailyWorks, budget, ...(monthlyTokens !== undefined ? { monthlyTokens } : {}) }
    const perMillion = Number.parseFloat(perMillionText)
    return { ...current, limits: perMillionText.trim() === '' || !Number.isFinite(perMillion) ? rest : { ...rest, tokenPrice: { perMillion, currency: currency.toUpperCase() } } }
  })
  const check = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const result = await api.deskReplayPolicy(body)
      setReplay({ body: JSON.stringify(body), version: policy.version, result: result.replay })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }
  const setRule = (index: number, patch: Partial<Body['rules'][number]>) => setDraft(current => ({ ...current, rules: current.rules.map((rule, at) => at === index ? { ...rule, ...patch } : rule) }))

  const save = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const result = await api.deskSavePolicy(body, base.version)
      setBase(result.policy)
      setDraft(draftOf(result.policy.body))
      setSaved(result.policy.version)
      setReplay(undefined)
      await data.reload()
    } catch (caught) {
      setError(caught instanceof ApiError && caught.status === 409
        ? 'The rules were changed somewhere else since you opened them. Discard to see the new version, then make your change again.'
        : caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  const discard = () => {
    setBase(policy)
    setDraft(draftOf(policy.body))
    setError(undefined)
    setReplay(undefined)
  }

  const owner = data.snapshot.role !== 'member'
  const savedAt = new Date(base.savedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

  return (
    <div className="d-page">
      <div className="d-page-top">
        <p className="d-lede">Who may give Virga work, and what it may start by itself. Text in an issue, a comment or a page can never change these.</p>
        <span className="d-card-note">Version {base.version}, saved {savedAt}</span>
      </div>
      {saved && changes === 0 && <div className="d-notice ok" role="status"><div className="grow"><span>Saved as version {saved}. Open work under the old version was told what changed for it.</span></div></div>}

      <section className="d-part" aria-label="Who can ask">
        <div className="d-part-head"><h2>Who can ask</h2></div>
        <p className="d-part-note">A mention from someone listed is a request. A listed bot, or a message a row lets in, is only a suggestion: it needs one of your rules before it becomes work.</p>
        {sources.length === 0 && <p className="d-part-note">Add a source first, in <a href="#desk/sources">Sources</a>.</p>}
        <div className="d-stack">
          {sources.map(source => {
            const entry = part(source.id)
            return (
              <div key={source.id} className="d-card d-form">
                <div className="d-card-head"><span className="d-card-title">{KIND_TITLE[source.kind] ?? source.kind}</span><span className="d-card-sub">{source.name}</span></div>
                <div className="d-pair">
                  <label className="d-label"><span>People who may ask (logins)</span><input className="d-field" value={entry.allowed} onChange={event => setPart(source.id, { allowed: event.target.value })} placeholder="alice, bob" /></label>
                  <label className="d-label"><span>Bots it listens to</span><input className="d-field" value={entry.bots} onChange={event => setPart(source.id, { bots: event.target.value })} placeholder="ci[bot]" /></label>
                </div>
                {entry.admission.length > 0 && <span className="d-card-note">Also let in, without a mention:</span>}
                {entry.admission.map((row, index) => (
                  <div key={index} className="d-line-row">
                    <select className="d-field" aria-label="From" value={row.from} onChange={event => setPart(source.id, { admission: entry.admission.map((other, at) => at === index ? { ...other, from: fromOf(event.target.value) } : other) })}>
                      {FROM.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                    <select className="d-field" aria-label="When" value={row.event ?? ''} onChange={event => {
                      const next = eventOf(event.target.value)
                      setPart(source.id, { admission: entry.admission.map((other, at) => at === index ? { from: other.from, ...(other.topic ? { topic: other.topic } : {}) , ...(next ? { event: next } : {}) } : other) })
                    }}>
                      {EVENTS.map(option => <option key={option.label} value={option.value ?? ''}>{option.label}</option>)}
                    </select>
                    <input className="d-field" aria-label="Where (topic, such as issue/ or check/main)" placeholder="anywhere, or issue/" value={row.topic ?? ''}
                      onChange={event => setPart(source.id, { admission: entry.admission.map((other, at) => at === index ? { ...other, topic: event.target.value } : other) })} />
                    <button type="button" className="d-btn quiet small" aria-label="Remove this row" onClick={() => setPart(source.id, { admission: entry.admission.filter((_, at) => at !== index) })}>Remove</button>
                  </div>
                ))}
                <div className="d-actions"><button type="button" className="d-btn quiet small" onClick={() => setPart(source.id, { admission: [...entry.admission, { from: 'anyone', event: 'opened', topic: 'issue/' }] })}>Let in more without a mention</button></div>
              </div>
            )
          })}
        </div>
      </section>

      <section className="d-part" aria-label="What it may start by itself">
        <div className="d-part-head">
          <h2>What it may start by itself</h2>
          <button type="button" className="d-btn small" onClick={() => setDraft(current => ({ ...current, rules: [...current.rules, { id: `rule-${current.rules.length + 1}`, text: '', enabled: true }] }))}>New rule</button>
        </div>
        <p className="d-part-note">A rule starts work by itself only in Act mode (set in <a href="#desk/forecast">Forecast</a>), and only after {DESK_ACT_EVIDENCE.reviewed} of its forecasts were reviewed, at least {Math.round(DESK_ACT_EVIDENCE.rightShare * 100)}% of them right. You are told each time it does. Merging is always yours.</p>
        {draft.rules.length === 0 && <p className="d-part-note">No rules yet. Suggestions from bots and strangers are set aside.</p>}
        <div className="d-stack">
          {draft.rules.map((rule, index) => (
            <div key={index} className="d-card d-form">
              <label className="d-label"><span>Name</span><input className="d-field" value={rule.id} onChange={event => setRule(index, { id: event.target.value.replace(/\s+/g, '-') })} /></label>
              <label className="d-label"><span>When…, do…</span><textarea className="d-field grow" value={rule.text} onChange={event => setRule(index, { text: event.target.value })} placeholder="When CI on main fails in a test that passed before, find the flake and open a draft pull request. Don't merge." /></label>
              <div className="d-card-head">
                <span className="d-checks">
                  <label className="d-check"><input type="checkbox" checked={rule.enabled} onChange={event => setRule(index, { enabled: event.target.checked })} />On</label>
                  <label className="d-check"><input type="checkbox" checked={rule.act === true} onChange={event => setRule(index, { act: event.target.checked })} />Starts work by itself</label>
                </span>
                <button type="button" className="d-btn quiet small d-push" aria-label={`Remove rule ${rule.id}`} onClick={() => setDraft(current => ({ ...current, rules: current.rules.filter((_, at) => at !== index) }))}>Remove</button>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="d-part" aria-label="How much at once">
        <div className="d-part-head"><h2>How much at once</h2></div>
        <div className="d-card d-form">
          <div className="d-pair">
            <label className="d-label"><span>Works running at once</span><input className="d-field" type="number" min={1} max={50} value={draft.limits.slots} onChange={event => setLimits({ slots: whole(event.target.value) })} /></label>
            <label className="d-label"><span>Works rules may start in a day</span><input className="d-field" type="number" min={0} max={1000} value={draft.limits.dailyWorks} onChange={event => setLimits({ dailyWorks: whole(event.target.value) })} /></label>
            <label className="d-label"><span>Tokens each new Work may use</span><input className="d-field" type="number" min={10000} step={10000} value={draft.limits.budget.tokens} onChange={event => setLimits({ budget: { ...draft.limits.budget, tokens: whole(event.target.value) } })} /></label>
            <label className="d-label"><span>Minutes each new Work may run</span><input className="d-field" type="number" min={1} max={1440} value={draft.limits.budget.minutes} onChange={event => setLimits({ budget: { ...draft.limits.budget, minutes: whole(event.target.value) } })} /></label>
          </div>
          <div className="d-pair">
            <label className="d-label"><span>Monthly token cap, in millions</span><input className="d-field" type="number" min={0.1} step={0.1} placeholder="No cap" value={draft.limits.monthlyTokens === undefined ? '' : draft.limits.monthlyTokens / 1_000_000} onChange={event => setCap(event.target.value)} /></label>
            <label className="d-label"><span>Price per million tokens</span><input className="d-field" type="number" min={0} max={10000} step={0.01} placeholder="No price" value={draft.limits.tokenPrice?.perMillion ?? ''} onChange={event => setPrice(event.target.value, draft.limits.tokenPrice?.currency ?? 'USD')} /></label>
            <label className="d-label"><span>Currency</span><input className="d-field" type="text" maxLength={3} pattern="[A-Za-z]{3}" placeholder="USD" disabled={draft.limits.tokenPrice === undefined} value={draft.limits.tokenPrice?.currency ?? ''} onChange={event => setPrice(String(draft.limits.tokenPrice?.perMillion ?? ''), event.target.value)} /></label>
          </div>
          {problem && <p className="d-card-note" role="status">{problem}</p>}
          <p className="d-card-note">The month&apos;s cap counts the Works and Virga&apos;s own conversation together. Past it, new Work waits until next month or a higher cap; Work already running finishes. See what it used in Usage.</p>
          <p className="d-card-note">Work you ask for may use one more slot than this. Past the day's count, a rule's work is only a forecast. A Work that goes past its budget stops and asks you.</p>
        </div>
      </section>

      {owner && <DailyEmail />}

      {shownReplay && (
        <section className="d-part" aria-label="Against recent messages">
          <div className="d-part-head"><h2>Against recent messages</h2></div>
          <p className="d-card-text">{replaySummary(shownReplay)}</p>
          {shownReplay.notReady.map(item => <div key={item.ruleId} className="d-notice" role="status"><div className="grow"><span>Rule {item.ruleId} cannot start work by itself yet: {item.reason}.</span></div></div>)}
          <div className="d-stack">
            {shownReplay.changes.slice(0, 20).map(change => (
              <div key={change.signalId} className="d-card">
                <span className="d-card-note">{change.actor.name ?? change.actor.id}{change.topic ? `, ${change.topic.title ?? change.topic.externalKey}` : ''}</span>
                <span className="d-card-text">{change.text.length > 160 ? `${change.text.slice(0, 160)}…` : change.text}</span>
                <span className="d-card-note">Now: {change.before.reason}. With this change: {change.after.reason}.</span>
              </div>
            ))}
          </div>
        </section>
      )}
      {error && <div className="d-notice err" role="alert"><div className="grow"><span>{error}</span></div></div>}

      {changes > 0 && (
        <div className="d-savebar" role="region" aria-label="Unsaved changes">
          <span className="grow">{problem
            ? problem
            : owner
            ? `${changes === 1 ? '1 change' : `${changes} changes`}. Saving makes version ${base.version + 1}; work already running is told what changed for it.`
            : 'Only the Desk\'s owner can save rules. You can check what a change would do.'}</span>
          <button type="button" className="d-btn quiet" onClick={discard} disabled={busy}>Discard</button>
          <button type="button" className="d-btn" onClick={() => void check()} disabled={busy || problem !== undefined}>Check against recent messages</button>
          {owner && <button type="button" className="d-btn primary" onClick={() => void save()} disabled={busy || problem !== undefined}>Save as version {base.version + 1}</button>}
        </div>
      )}
    </div>
  )
}
