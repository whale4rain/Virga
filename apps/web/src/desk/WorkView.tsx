import { GitPullRequest, MoreHorizontal } from 'lucide-react'
import { Fragment, useCallback, useEffect, useState } from 'react'
import type { ConversationThread } from '@virga/client/conversation'
import type { DeskInput, DeskReport, DeskTopicView, DeskWorkDetail } from '@virga/client/desk'
import { api, ApiError } from '../lib/api'
import { confirmDialog } from '../lib/dialogs'
import { Menu, type MenuEntry } from '../ui/Menu'
import { AnswerBox, type SentAnswer } from './Answer'
import { markWorkSeen, newsAt, workSeenAt } from '../lib/seen'
import { Bead, Signal } from '../ui/Signal'
import type { DeskData } from './DeskApp'
import { deskWorkTouched } from '@virga/client/desk'
import { limitsOf } from './DeskRules'
import { askedInDesk, askerName, budgetLine, deskHash, waitsForCap, waitsForSlot, originLine, nextStep, shortened, originTopic, ownPullRequests, shortTime, signalOf, stageLabel, stuckReplies, topicLabel } from './model'

const INPUT_WHO: Record<DeskInput['kind'], string> = {
  signal: 'New message',
  note: 'You',
  notice: 'Virga',
}

/** What a note, a notice or a quoted message says, without the Desk's frame line. */
function inputText(input: DeskInput): string {
  // The Desk's own plain line for what it told the agent, when it wrote one; else read from the text.
  if (input.kind === 'notice') return input.shown ?? noticeWords(input.text)
  return input.text.replace(/^The person who owns this Desk wrote to you:\n/, '')
}

/**
 * What the Desk told a Work's agent, in the owner's words (desk.md, "One Work"): the agent's own
 * instructions ("Call work_report now…") are for the agent, never shown word for word.
 */
export function noticeWords(text: string): string {
  if (text.startsWith('Your last turn ended without a result')) return 'Virga reminded it to report what it did.'
  if (text.startsWith('Your last turn stopped on an error')) {
    const error = /^Your last turn stopped on an error \((.*?)\)\./s.exec(text)?.[1]
    return `Virga ran it again after an error stopped it${error ? `: ${error}` : ''}.`
  }
  if (text.startsWith('The person who owns this Desk asked to run this Work again')) return 'You asked to run it again.'
  if (text.startsWith('The model answers again')) return 'Virga told it the model answers again.'
  const policy = /^The Desk's Policy changed \(version (\d+)\), and it bears on this Work: (.*?)\. /s.exec(text)
  if (policy) return `Your rules changed (version ${policy[1]}), and that bears on this Work: ${policy[2]}.`
  // Anything else: its first sentence only, not the instructions after it.
  return /^.*?[.!?](\s|$)/s.exec(text)?.[0]?.trim() ?? text
}

const REPORT_WORD: Record<DeskReport['kind'], string> = {
  progress: 'Progress',
  waiting: 'Waiting',
  ready: 'Ready',
  blocked: 'Blocked',
  failed: 'Failed',
  dropped: 'Dropped',
}

type ActivityEntry =
  | { kind: 'report'; id: string; at: number; report: DeskReport }
  | { kind: 'input'; id: string; at: number; input: DeskInput }

/** What tnega reported and what came in, oldest first: the Work's own story. */
export function activityOf(detail: DeskWorkDetail): ActivityEntry[] {
  const work = detail.work
  const all = work.reports ?? (work.latestReport ? [work.latestReport] : [])
  // Its latest report is already the Now line, or the Result once it ended: the story starts before it.
  const latest = work.latestReport
  const reports = latest ? all.filter(report => !(report.at === latest.at && report.text === latest.text)) : all
  const entries: ActivityEntry[] = [
    ...reports.map((report, index): ActivityEntry => ({ kind: 'report', id: `r${index}-${report.at}`, at: report.at, report })),
    ...work.inputs.filter(input => input.signalId !== work.origin.signalId).map((input): ActivityEntry => ({ kind: 'input', id: input.id, at: input.at, input })),
  ]
  return entries.sort((a, b) => a.at - b.at)
}

/** Its thread's checklist (desk.md, "One Work": "what it is doing"). */
function Plan({ steps, folded }: { steps: NonNullable<ConversationThread['checklist']>; folded: boolean }) {
  const done = steps.filter(step => step.status === 'done').length
  // Once the Work has ended, its plan is history: one line, open on request.
  const [open, setOpen] = useState(!folded)
  return (
    <section className="d-section" aria-labelledby="d-work-plan">
      {/* The toggle sits beside the heading, not in it, so the region stays named "Plan · 3 of 3". */}
      <div className="d-section-headrow">
        <h3 id="d-work-plan" className="d-section-head">Plan<span className="d-when"> · {done} of {steps.length}</span></h3>
        {folded && <button type="button" className="d-btn quiet small" aria-expanded={open} aria-label={open ? 'Hide the plan' : 'Show the plan'} onClick={() => setOpen(value => !value)}>{open ? 'Hide' : 'Show'}</button>}
      </div>
      {open && <ol className="d-plan">
        {steps.map((step, index) => (
          <li key={`${index}-${step.title}`} className={step.status}>
            {step.status === 'active'
              ? <span className="d-signal d-signal-working d-plan-mark"><Bead /></span>
              : <span className={`d-plan-mark ${step.status}`} aria-hidden />}
            <span>{step.title}</span>
            <span className="visually-hidden">{step.status === 'done' ? ', done' : step.status === 'active' ? ', now' : ''}</span>
          </li>
        ))}
      </ol>}
    </section>
  )
}

/** An open pull request's checks in words: "checks pass", "2 checks fail: lint, test", "checks running". */
export function checksLine(checks: DeskTopicView['checks']): string | undefined {
  if (!checks) return undefined
  if (checks.state === 'passing') return 'checks pass'
  if (checks.state === 'pending') return 'checks running'
  const failing = checks.failing ?? []
  if (failing.length === 0) return 'checks fail'
  const names = failing.slice(0, 3).join(', ') + (failing.length > 3 ? `, and ${failing.length - 3} more` : '')
  return `${failing.length === 1 ? '1 check fails' : `${failing.length} checks fail`}: ${names}`
}

/** How long something took, in plain words: "40 minutes", "3 hours", "2 days". */
export function tookLine(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return minutes === 1 ? '1 minute' : `${minutes} minutes`
  const hours = Math.round(minutes / 60)
  if (hours < 36) return hours === 1 ? '1 hour' : `${hours} hours`
  const days = Math.round(hours / 24)
  return days === 1 ? '1 day' : `${days} days`
}

/** What a finished Work did (desk.md, "A finished Work"): how it ended, its last word, what it used. */
function Result({ detail, isNew }: { detail: DeskWorkDetail; isNew: boolean }) {
  const work = detail.work
  const ended = work.ended
  const [all, setAll] = useState(false)
  if (!ended) return null
  const last = work.latestReport
  const short = last ? shortened(last.text) : undefined
  const used = work.spent && (work.spent.tokens > 0 || work.spent.minutes > 0)
    // `spent` is the current run's only (a retry or a resume starts it afresh), so say so.
    ? `Its last run used ${work.spent.tokens.toLocaleString('en-US')} tokens over ${tookLine(work.spent.minutes * 60_000)} of work.`
    : undefined
  return (
    <section className="d-section d-result" aria-labelledby="d-work-result">
      <h3 id="d-work-result" className="d-section-head">Result{isNew && <span className="d-section-new"> · new since you last looked</span>}</h3>
      <p className="d-result-line">{stageLabel(detail)} {when(ended.at)}, {tookLine(ended.at - work.createdAt)} after it was asked.</p>
      {ended.reason && <p className="d-prose">{ended.reason}</p>}
      {last && short && (
        <>
          {/* A stopped or dropped Work's last word may be mid-run: name it, so it does not read as the result. */}
          {last.kind !== 'ready' && <p className="d-meta">Its last report · {REPORT_WORD[last.kind]} · {when(last.at)}</p>}
          <p className="d-prose d-now">{all || !short.rest ? last.text : short.text}</p>
          {short.rest && <button type="button" className="d-btn quiet small d-more" aria-expanded={all} onClick={() => setAll(value => !value)}>{all ? 'Show less' : 'Show all'}</button>}
          <Handoff report={last} />
        </>
      )}
      {used && <p className="d-meta">{used}</p>}
      {ended.outcome !== 'stopped' && <p className="d-meta d-result-hint">To ask for more, write to it below; it picks up where it left off.</p>}
    </section>
  )
}

const HANDOFF: ReadonlyArray<{ key: 'changes' | 'verified' | 'risks'; title: string }> = [
  { key: 'changes', title: 'What changed' },
  { key: 'verified', title: 'How it was checked' },
  { key: 'risks', title: 'What is left' },
]

/**
 * A report's handoff (desk.md, "A finished Work"): what changed, how it was checked and what is
 * left, so you can trust it without opening GitHub. Long lists show five lines until asked.
 */
export function Handoff({ report }: { report: DeskReport }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const parts = HANDOFF.flatMap(part => { const lines = report[part.key]; return lines && lines.length > 0 ? [{ ...part, lines }] : [] })
  if (parts.length === 0) return null
  return (
    <div className="d-handoff">
      {parts.map(part => {
        const all = open.has(part.key) || part.lines.length <= 6
        return (
          <div key={part.key} className="d-handoff-part">
            <p className="d-handoff-head" id={`d-handoff-${part.key}`}>{part.title}</p>
            <ul aria-labelledby={`d-handoff-${part.key}`}>{(all ? part.lines : part.lines.slice(0, 5)).map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}</ul>
            {!all && <button type="button" className="d-btn quiet small d-more" aria-label={`Show all ${part.lines.length}: ${part.title}`} onClick={() => setOpen(current => new Set([...current, part.key]))}>Show all {part.lines.length}</button>}
          </div>
        )
      })}
    </div>
  )
}

const SHOWN = 5

function Activity({ entries, since }: { entries: readonly ActivityEntry[]; since?: number | undefined }) {
  const [all, setAll] = useState(false)
  // What came since you last looked is never folded away, however much it is.
  const firstNew = since === undefined ? -1 : entries.findIndex(entry => entry.at > since && !(entry.kind === 'input' && entry.input.kind === 'note'))
  const hidden = all ? 0 : Math.max(0, Math.min(entries.length - SHOWN, firstNew >= 0 ? firstNew : entries.length))
  return (
    <section className="d-section" aria-labelledby="d-work-activity">
      <h3 id="d-work-activity" className="d-section-head">Activity</h3>
      {hidden > 0 && <button type="button" className="d-btn quiet small d-more" onClick={() => setAll(true)}>Show {hidden} earlier</button>}
      <ol className="d-history">
        {entries.slice(hidden).map((entry, index) => {
          const item = entry.kind === 'report'
          ? (
            <li key={entry.id} className={`report ${entry.report.kind}`}>
              <p className="d-meta">Virga · {REPORT_WORD[entry.report.kind]} · {when(entry.at)}</p>
              <p className="d-prose">{entry.report.text}</p>
              {entry.report.question && <p className="d-prose d-asked">{entry.report.question}</p>}
            </li>
          )
          : (
            <li key={entry.id}>
              <p className="d-meta">{INPUT_WHO[entry.input.kind]} · {when(entry.at)}{entry.input.readAt ? ' · read' : entry.input.deliveredAt ? ' · delivered' : ''}</p>
              <p className={entry.input.kind === 'signal' ? 'd-quote-text' : 'd-prose'}>{inputText(entry.input)}</p>
            </li>
          )
          return firstNew > 0 && index + hidden === firstNew
            ? <Fragment key={entry.id}><li className="d-since" aria-label="New since you last looked"><span aria-hidden>New since you last looked</span></li>{item}</Fragment>
            : item
        })}
      </ol>
    </section>
  )
}

export function when(at: number): string {
  return new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/** Reads one Work, again with each refresh of the Desk. */
export function useWorkDetail(workId: string, now: number) {
  const [detail, setDetail] = useState<DeskWorkDetail | undefined>()
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const load = useCallback(async () => {
    try {
      const result = await api.deskWork(workId)
      setDetail(result.work)
      setMissing(false)
      setError(undefined)
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 404) setMissing(true)
      else setError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [workId])
  useEffect(() => { void load() }, [load, now])
  return { detail, missing, error, load }
}

/**
 * One Work on the panel (desk.md, "One Work"): its state, its question with
 * an answer field, what it is doing, its pull requests, where it came from
 * and what was said since. Stop sits beside its state while it runs; otherwise Stop and Run again wait under the `…` menu.
 */
export function WorkView({ data, workId }: { data: DeskData; workId: string }) {
  const { detail, missing, error: loadError, load } = useWorkDetail(workId, data.now)
  const [busy, setBusy] = useState(false)
  const [allNow, setAllNow] = useState(false)
  const [sent, setSent] = useState<SentAnswer | undefined>()
  const [error, setError] = useState<string | undefined>()
  // When you last looked, held for this visit; the record moves on while the Work is open.
  const deskId = data.snapshot.desk.id
  const [lastLooked] = useState(() => workSeenAt(deskId, workId))
  // At least as late as its own news, so a server clock ahead of this one does not leave it new.
  useEffect(() => { if (detail) markWorkSeen(deskId, workId, Math.max(Date.now(), newsAt(detail))) }, [deskId, workId, detail])

  const act = async (run: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true)
    setError(undefined)
    try {
      await run()
      await Promise.all([load(), data.reload()])
      return true
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
      return false
    } finally {
      setBusy(false)
    }
  }

  if (missing) {
    return (
      <div className="d-empty">
        <p className="d-empty-title">This work is gone</p>
        <p>It may have been removed. <a href="#desk/work">See all work</a></p>
      </div>
    )
  }
  if (!detail) {
    return loadError
      ? <div className="d-notice err" role="alert"><div className="grow"><strong>Could not read this work</strong><span>{loadError}</span></div><button type="button" className="d-btn" onClick={() => void load()}>Try again</button></div>
      : <div className="d-loading" role="status"><span className="d-skeleton w60" /><span className="d-skeleton w90" /><span className="d-skeleton w40" /><span className="visually-hidden">Reading this work</span></div>
  }

  const work = detail.work
  const mandate = work.mandate
  const where = originTopic(detail) ?? detail.topics.find(topic => topic.id === work.origin.topicId)
  const rules = data.snapshot.policy.body.rules
  const ruleNames = mandate.rules.map(id => rules.find(rule => rule.id === id)?.text ?? id)
  const ended = Boolean(work.ended)
  const canRetry = work.ended?.outcome === 'stopped' || detail.stage === 'you.failed' || detail.stage === 'you.blocked' || detail.stage === 'you.delivery' || detail.stage === 'you.answer'
  const step = nextStep(detail)
  // A reply held back for carrying a key is not "it stopped": say what happened, and Run again is not the main way on.
  const held = detail.group === 'you' ? work.heldReply : undefined
  const source = data.snapshot.sources.find(entry => entry.id === mandate.askedBy.sourceId)
  const pulls = ownPullRequests(detail)
  const kind = signalOf(detail)
  const activity = activityOf(detail)
  const threadId = detail.assignment?.threadId
  const steps = threadId ? data.conversation.state?.threads[threadId]?.checklist : undefined
  // What its thread is doing right now; undefined when the thread is not running.
  const doing = threadId ? data.conversation.state?.running?.[threadId] : undefined

  const stop = async () => {
    if (await confirmDialog({ title: 'Stop this work?', message: 'Its thread stops now. You can run it again later.', confirmLabel: 'Stop', danger: true })) await act(() => api.deskStopWork(workId))
  }
  const menu: MenuEntry[] = []
  if (canRetry) menu.push({ kind: 'item', label: 'Run again', onSelect: () => void act(() => api.deskRetryWork(workId)) })
  // While it runs, Stop is in plain view beside its state (desk.md, "Work"); otherwise it waits in the menu.
  if (!ended && kind !== 'working') menu.push({ kind: 'item', label: 'Stop this work', danger: true, onSelect: () => void stop() })
  if (where?.url) menu.push({ kind: 'item', label: `Open ${topicLabel(where)}`, onSelect: () => window.open(where.url, '_blank', 'noopener') })

  // Your answer from this page, while you stay on this Work and it has not ended.
  const answered = sent?.workId === workId && !ended ? sent : undefined

  return (
    <article className="d-work" aria-labelledby="d-work-title">
      <header className="d-work-head">
        <div className="d-work-title-row">
          <h2 id="d-work-title" className="d-work-title">{work.title}</h2>
          {menu.length > 0 && <Menu label="More for this work" button={<MoreHorizontal size={16} aria-hidden />} className="d-btn quiet icon" entries={menu} />}
        </div>
        <p className={`d-work-state${kind === 'you' ? ' yours' : ''}`}>
          <span aria-hidden><Signal kind={kind} label={stageLabel(detail)} time={shortTime(deskWorkTouched(detail), data.now)} /></span>
          <span>{stageLabel(detail)}</span>
          <span className="d-dot-sep" aria-hidden>·</span>
          <span>{askedInDesk(detail) ? originLine(detail) : <>{askerName(detail)} on {where?.url ? <a href={where.url} target="_blank" rel="noreferrer">{topicLabel(where)}</a> : topicLabel(where)}</>}</span>
          {!ended && kind === 'working' && <button type="button" className="d-btn quiet small d-work-stop" disabled={busy} onClick={() => void stop()}>Stop</button>}
        </p>
      </header>

      {(work.ask || step || answered) && (
        <section className="d-moment" aria-label={work.ask || answered ? 'Its question' : 'Its next step'}>
          {(work.ask || step) && <p className="d-moment-head">{held ? 'Virga held back a reply' : work.ask ? 'It asks you' : step === 'rerun' ? 'It stopped' : 'Its budget ran out'}</p>}
          {held && <p className="d-moment-text">It tried to post a reply that carried {held.what}, so nothing was posted and nothing left this server. Tell it below how to go on without the key, or stop it.</p>}
          {/* A held reply's generic "Run it again, or stop it?" is said better above. */}
          {!held && (work.ask ?? answered) && <p className="d-moment-text">{work.ask?.question ?? answered?.question}</p>}
          {step && (
            <div className="d-actions">
              <button type="button" className={`d-btn${held ? '' : ' primary'}`} disabled={busy} onClick={() => void act(() => api.deskRetryWork(workId))}>{step === 'budget' ? 'Run again with a fresh budget' : 'Run again'}</button>
              <button type="button" className="d-btn" disabled={busy} onClick={() => void act(() => api.deskStopWork(workId, step === 'budget' ? 'Stopped when its budget ran out' : 'Stopped instead of run again'))}>Stop it</button>
            </div>
          )}
          {(work.ask || answered) && <AnswerBox view={detail} id="d-work-answer" rows={2} sent={answered} next={data.works.find(view => view.group === 'you' && view.work.ask && view.work.id !== workId)}
            onSent={async answer => { setSent(answer); await Promise.all([load(), data.reload()]) }} />}
        </section>
      )}

      {waitsForSlot(detail) && (() => {
        // Which Works hold the slots, so you can stop one or allow more (desk.md, "Waiting for a slot").
        // A slot is held from launch (pending) until the Work ends, as the engine counts it (desk-engine act.ts holdsSlot).
        const holders = data.works.filter(view => !view.work.ended && view.work.id !== workId && (view.assignment?.status === 'running' || view.assignment?.status === 'pending'))
        const slots = limitsOf(data.snapshot.policy.body).slots
        return (
          <section className="d-moment" aria-label="Why it waits">
            <p className="d-moment-head">It waits for a free slot</p>
            <p className="d-moment-text">Virga runs {slots === 1 ? 'one Work' : `${slots} Works`} at once. It starts by itself when one of these ends:</p>
            {holders.length > 0 && <ul className="d-slot-holders">{holders.map(view => <li key={view.work.id}><a href={deskHash({ page: 'work', workId: view.work.id })}>{view.work.title}</a></li>)}</ul>}
            <div className="d-actions">
              <button type="button" className="d-btn" onClick={() => data.go({ page: 'rules' })}>Allow more at once</button>
            </div>
            <p className="d-meta">To start it now, open one of them and stop it.</p>
          </section>
        )
      })()}

      {waitsForCap(detail) && (
        <section className="d-moment" aria-label="Why it waits">
          <p className="d-moment-head">It waits for the monthly token cap</p>
          <p className="d-moment-text">This month&apos;s token cap is used up, so new Work waits. Work already running finishes. It starts by itself after you raise the cap, or when the next month begins.</p>
          <div className="d-actions">
            <button type="button" className="d-btn" onClick={() => data.go({ page: 'rules' })}>Change the cap</button>
            <button type="button" className="d-btn quiet" onClick={() => data.go({ page: 'usage' })}>See usage</button>
          </div>
        </section>
      )}

      {work.delivery && (
        <div className="d-notice err" role="alert"><div className="grow"><strong>Its thread could not be reached</strong><span>{work.delivery.error}</span></div>
          <button type="button" className="d-btn" disabled={busy} onClick={() => void act(() => api.deskRetryWork(workId))}>Run again</button></div>
      )}
      {stuckReplies(detail).map(reply => (
        <div key={reply.id} className={`d-notice${reply.gaveUp ? ' err' : ''}`} role="status"><div className="grow"><strong>{reply.line}</strong>{reply.detail && <span>{reply.detail}</span>}</div></div>
      ))}
      {(error ?? loadError) && <div className="d-notice err" role="alert"><div className="grow"><span>{error ?? loadError}</span></div></div>}

      <Result detail={detail} isNew={lastLooked !== undefined && (work.ended?.at ?? 0) > lastLooked} />

      {!work.ended && (work.latestReport || doing !== undefined) && (
        <section className="d-section" aria-labelledby="d-work-now">
          <h3 id="d-work-now" className="d-section-head">
            Now
            {lastLooked !== undefined && (work.latestReport?.at ?? 0) > lastLooked && <span className="d-section-new"> · new since you last looked</span>}
          </h3>
          {work.latestReport && (() => {
              const short = shortened(work.latestReport.text)
              return (
                <>
                  <p className="d-prose d-now">{allNow || !short.rest ? work.latestReport.text : short.text}</p>
                  {short.rest && <button type="button" className="d-btn quiet small d-more" aria-expanded={allNow} onClick={() => setAllNow(value => !value)}>{allNow ? 'Show less' : 'Show all'}</button>}
                  {work.latestReport.kind === 'ready' && <Handoff report={work.latestReport} />}
                </>
              )
            })()}
          {/* Its thread's step this moment, live from the conversation stream (desk.md, "Following a Work"). */}
          {!work.ended && doing !== undefined && (
            <p className="d-work-doing"><span className="d-signal d-signal-working" aria-hidden><Bead /></span><span>{doing || 'Starting its next step'}</span></p>
          )}
        </section>
      )}

      {!ended && steps && steps.length > 0 && <Plan steps={steps} folded={false} />}

      {pulls.length > 0 && (
        <section className="d-section" aria-labelledby="d-work-pulls">
          <h3 id="d-work-pulls" className="d-section-head">Pull requests</h3>
          {pulls.map(pull => {
            const label = topicLabel(pull).replace(/^pull request/, 'Pull request')
            const state = pull.closed ? (pull.closed.outcome === 'merged' ? 'Merged' : 'Closed') : 'Open'
            const checks = pull.closed ? undefined : checksLine(pull.checks)
            const body = (
              <>
                <GitPullRequest size={16} aria-hidden className="d-tile-icon" />
                <span className="d-tile-text"><span className="d-tile-title">{pull.title ?? label}</span><span className="d-tile-line">{pull.title ? `${label} · ` : ''}{state}{checks ? ` · ${checks}` : ''}</span></span>
              </>
            )
            return pull.url
              ? <a key={pull.id} className="d-tile" href={pull.url} target="_blank" rel="noreferrer" aria-label={`${pull.title ?? label}, ${state}${checks ? `, ${checks}` : ''}, on GitHub`}>{body}</a>
              : <div key={pull.id} className="d-tile">{body}</div>
          })}
        </section>
      )}

      {ended && steps && steps.length > 0 && <Plan steps={steps} folded />}

      <section className="d-section" aria-labelledby="d-work-origin">
        <h3 id="d-work-origin" className="d-section-head">Where it came from</h3>
        {detail.origin && (
          <blockquote className="d-quote">
            <p>{detail.origin.text}</p>
            <footer>{detail.origin.actor.name ?? detail.origin.actor.id} · {when(detail.origin.at)}</footer>
          </blockquote>
        )}
        <dl className="d-facts">
          <dt>Asked by</dt>
          <dd>{askedInDesk(detail) ? 'You, here' : <>{askerName(detail)}{source ? <>, in {source.name}</> : null}</>}</dd>
          <dt>Allowed by</dt>
          <dd>{mandate.strength === 'explicit'
            ? (mandate.grantedBy ? 'You took it up after it was set aside' : 'They asked Virga by name')
            : `${ruleNames.length ? ruleNames.map(name => `“${name}”`).join(', ') : 'A rule'}`}<span className="d-when"> · rules v{mandate.policyVersion}</span></dd>
          <dt>Scope</dt>
          <dd>{mandate.scope}</dd>
          {mandate.budget && <><dt>Budget</dt><dd>{budgetLine(mandate.budget, work.spent)}</dd></>}
        </dl>
      </section>

      {activity.length > 0 && <Activity entries={activity} since={lastLooked} />}
    </article>
  )
}
