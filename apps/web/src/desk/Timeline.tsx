import { Fragment, useRef, useState } from 'react'
import { conversationItems, type ConversationDecision, type ConversationState } from '@virga/client/conversation'
import type { DeskWorkView } from '@virga/client/desk'
import { deskWorkTouched } from '@virga/client/desk'
import { Markdown } from '../ui/Markdown'
import { Bead, Signal } from '../ui/Signal'
import { deskHash, failingPulls, needsYou, waits, originTopic, rowLine, shortTime, signalOf, stageLabel, topicLabel, originLine } from './model'

function dayOf(at: number, now: number): string {
  const day = new Date(at)
  const today = new Date(now)
  const start = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((start(today) - start(day)) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return day.toLocaleDateString('en-US', { weekday: 'long' })
  return day.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

/** Where a Work came from, in a few words: "You asked", "Dana on #infra", "A rule, on pull request #224". */
function fromLine(view: DeskWorkView): string {
  const where = topicLabel(originTopic(view))
  if (view.work.mandate.strength === 'inferred') return `A rule took it on · ${where}`
  return originLine(view)
}

/** A Work where it started (desk.md: "a Work chip"): signal, title, one grey line, and it opens on the panel. */
export function WorkChip({ view, now, doing }: { view: DeskWorkView; now: number; doing?: string | undefined }) {
  const kind = signalOf(view)
  const stage = stageLabel(view)
  const own = view.stage === 'tnega.working' || view.stage === 'you.answer' || view.stage === 'you.review'
  // While its thread runs, the chip says what it is doing this moment (desk.md, "Following a Work").
  const line = view.stage === 'tnega.working' && doing ? doing : own ? rowLine(view) : `${stage} · ${fromLine(view)}`
  const time = shortTime(deskWorkTouched(view), now)
  return (
    <a className={`d-chip${kind === 'you' ? ' yours' : ''}`} href={deskHash({ page: 'work', workId: view.work.id })}>
      <span className="d-chip-text">
        <span className="d-chip-title">{view.work.title}</span>
        <span className="d-chip-line">{line}</span>
      </span>
      <Signal kind={kind} label={stage} time={time} />
      <span className="d-chip-open" aria-hidden>Open</span>
    </a>
  )
}

/** More settled chips than this in one row fold into a line that counts them. */
const CHIPS_SHOWN = 3

/** What a folded row of Works says: "8 ready to look at, 3 done". */
export function chipsLine(views: readonly DeskWorkView[]): string {
  const counts = new Map<string, number>()
  for (const view of views) {
    const word = view.stage === 'you.review' ? 'ready to look at' : view.work.ended ? 'done' : view.group === 'others' ? 'waiting on others' : waits(view) ? 'waiting to start' : 'running'
    counts.set(word, (counts.get(word) ?? 0) + 1)
  }
  const failing = views.filter(view => failingPulls(view).length > 0).length
  // A red pull request does not hide among green ones.
  return [...counts].map(([word, n]) => `${n} ${word}`).join(', ') + (failing ? ` · ${failing === 1 ? '1 has' : `${failing} have`} failing checks` : '')
}

/**
 * A row of Work chips (desk.md, "Notices"). What needs you or runs is always a chip; when more
 * than three others (ready to look at, done, waiting on others) sit in one row, they fold into one
 * line that counts them, with Show.
 */
function WorkChips({ views, now, running }: { views: readonly DeskWorkView[]; now: number; running?: Readonly<Record<string, string>> | undefined }) {
  const [open, setOpen] = useState(false)
  const live = (view: DeskWorkView) => needsYou(view) || signalOf(view) === 'working'
  const settled = views.filter(view => !live(view))
  const fold = settled.length > CHIPS_SHOWN && !open
  const shown = fold ? views.filter(live) : views
  const chip = (view: DeskWorkView) => <WorkChip key={view.work.id} view={view} now={now} doing={view.assignment?.threadId ? running?.[view.assignment.threadId] : undefined} />
  return (
    <li className="d-msg works">
      {shown.map(chip)}
      {settled.length > CHIPS_SHOWN && (
        <div className="d-chips-fold">
          {fold && <span className="d-chips-line">{settled.length} Works: {chipsLine(settled)}</span>}
          <button type="button" className="d-btn quiet small" aria-expanded={open} aria-label={open ? `Fold the ${settled.length} Works` : `Show the ${settled.length} Works: ${chipsLine(settled)}`} onClick={() => setOpen(value => !value)}>{open ? 'Fold them' : 'Show'}</button>
        </div>
      )}
    </li>
  )
}

/** A choice tnega put to you (a decision card): the question, then each option with what it does. */
export function DecisionMoment({ decision, onChoose }: { decision: ConversationDecision; onChoose: (choice: number) => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const choose = async (choice: number) => {
    setBusy(true)
    setError(undefined)
    try {
      await onChoose(choice)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
      setBusy(false)
    }
  }
  return (
    <article className="d-moment" aria-label={`Virga asks: ${decision.question}`}>
      <p className="d-moment-head"><span className="d-signal d-signal-you"><Bead /></span>Virga asks you</p>
      <p className="d-moment-text">{decision.question}</p>
      <div className="d-options" role="group" aria-label="Your choice">
        {decision.options.map((option, index) => (
          <button key={option.label} type="button" className={`d-option${index === decision.recommended ? ' recommended' : ''}`} disabled={busy}
            aria-label={`${option.label}${index === decision.recommended ? ', recommended' : ''}: ${option.consequence}`} onClick={() => void choose(index)}>
            <span className="d-option-label">{option.label}{index === decision.recommended && <span className="d-option-tag">Recommended</span>}</span>
            {option.consequence && <span className="d-option-line">{option.consequence}</span>}
          </button>
        ))}
      </div>
      {decision.reason && <p className="d-meta">{decision.reason}</p>}
      {error && <p className="d-error" role="alert">{error}</p>}
    </article>
  )
}

/** How many timeline items are drawn at first, and how many more each "Show earlier" adds. */
export const TIMELINE_PAGE = 120

type Item = ReturnType<typeof conversationItems>[number]
type Notice = Extract<Item, { kind: 'notice' }>

/**
 * The conversation settles (desk.md, "Notices"): a notice about a Work that has
 * moved on (answered, running again, done) folds away, only the latest notice
 * for a Work stays, and notices in a row become one line.
 */
export function settleNotices(items: readonly Item[], byId: ReadonlyMap<string, DeskWorkView>, since?: number): Array<{ item: Item; also: Notice[] }> {
  const latest = new Map<string, string>()
  for (const item of items) if (item.kind === 'notice' && item.workId) latest.set(item.workId, item.id)
  const out: Array<{ item: Item; also: Notice[] }> = []
  for (const item of items) {
    if (item.kind === 'notice' && item.workId) {
      const view = byId.get(item.workId)
      if (!view || !needsYou(view) || latest.get(item.workId) !== item.id) continue
    }
    const last = out.at(-1)
    // Work chips with nothing between them (once stale notices fold) are one row, within a day and on
    // one side of "Since you were here", so neither the day line nor that line is lost.
    if (item.kind === 'works' && last?.item.kind === 'works' && sameDay(last.item.at, item.at)
      && (since === undefined || (last.item.at > since) === (item.at > since))) {
      out[out.length - 1] = { item: { ...last.item, workIds: [...last.item.workIds, ...item.workIds] }, also: [] }
      continue
    }
    if (item.kind === 'notice' && item.workId && last?.item.kind === 'notice' && last.item.workId) {
      last.also.push(item)
      continue
    }
    out.push({ item, also: [] })
  }
  return out
}

function sameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString()
}

/** The Desk's own word that Works need you: one quiet line naming them; their moments carry the rest. */
function NoticeItem({ notices, byId }: { notices: readonly Notice[]; byId: ReadonlyMap<string, DeskWorkView> }) {
  const first = notices[0]
  const last = notices.at(-1)
  if (!first || !last) return null
  const views = notices.map(notice => notice.workId ? byId.get(notice.workId) : undefined).filter(view => view !== undefined)
  const link = (view: DeskWorkView) => <a key={view.work.id} href={deskHash({ page: 'work', workId: view.work.id })}>{view.work.title}</a>
  return (
    <li className="d-msg notice">
      <p className="d-notice-line">
        {views.length > 1
          ? <span>{views.length} Works need you: {views.map((view, index) => <Fragment key={view.work.id}>{index > 0 ? ', ' : ''}{link(view)}</Fragment>)}</span>
          : <span>{first.text}{views[0] && <> {link(views[0])}</>}</span>}
        <span className="d-msg-time">{clock(last.at)}</span>
      </p>
    </li>
  )
}

/**
 * The conversation's messages (desk.md, "The conversation"): your words in a
 * bubble, tnega's as plain text with markdown, a Work chip where each Work
 * started, a day line when the day changes, and tnega's answer as it comes.
 */
export function Timeline({ state, works, now, since, until = Infinity }: { state: ConversationState; works: readonly DeskWorkView[]; now: number; since?: number | undefined; until?: number | undefined }) {
  const byId = new Map(works.map(view => [view.work.id, view]))
  const opening = state.messages[0]?.createdAt ?? now
  // Works older than the conversation's first message stay in Work; the chat starts where its words do.
  const shown = works.filter(view => view.work.createdAt >= opening - 60_000).map(view => ({ id: view.work.id, createdAt: view.work.createdAt }))
  const all = settleNotices(conversationItems(state, shown, works.map(view => ({ id: view.work.id, threadId: view.assignment?.threadId }))), byId, since)
  // A long conversation draws its latest part; earlier messages come in pages when asked for.
  const [limit, setLimit] = useState(TIMELINE_PAGE)
  const items = all.length > limit ? all.slice(-limit) : all
  const hidden = all.length - items.length
  const list = useRef<HTMLOListElement>(null)
  // The last page removes the button; focus moves to the list rather than being lost on the page.
  const showEarlier = () => {
    setLimit(value => value + TIMELINE_PAGE)
    if (hidden <= TIMELINE_PAGE) list.current?.focus({ preventScroll: true })
  }
  // "Since you were here": one line before the first thing that came while you were away (not your own words).
  // What arrives while you are here is not news; counted over the whole conversation, not only the part drawn.
  const isNews = ({ item }: (typeof all)[number]) => since !== undefined && item.at > since && item.at <= until && item.kind !== 'you'
  const firstNew = items.find(isNews)
  const newCount = firstNew === undefined ? 0 : all.filter(isNews).length
  let lastDay = ''
  return (
    <ol className="d-timeline" aria-label="Messages" ref={list} tabIndex={-1}>
      {hidden > 0 && (
        <li className="d-earlier">
          <button type="button" className="d-btn quiet small" onClick={showEarlier}>Show earlier messages</button>
          <span className="d-meta">{hidden} more</span>
        </li>
      )}
      {items.map(entry => {
        const { item } = entry
        const day = dayOf(item.at, now)
        const divider = day !== lastDay ? <li className="d-day" aria-hidden><span>{day}</span></li> : null
        lastDay = day
        const body = item.kind === 'you'
          ? <li className="d-msg you"><div className="d-bubble">{item.text}</div><span className="d-msg-time">{clock(item.at)}</span></li>
          : item.kind === 'tnega'
            ? <li className="d-msg tnega"><Markdown text={item.text} /><span className="d-msg-time">{clock(item.at)}</span></li>
            : item.kind === 'notice'
              ? <NoticeItem notices={[item, ...entry.also]} byId={byId} />
              : <WorkChips views={item.workIds.map(id => byId.get(id)).filter(view => view !== undefined)} now={now} running={state.running} />
        const away = entry === firstNew
          ? <li className="d-since" aria-label={`Since you were here: ${newCount} new`}><span aria-hidden>Since you were here</span></li>
          : null
        return <Fragment key={item.id}>{divider}{away}{body}</Fragment>
      })}
      {state.thinking && (
        <li className="d-msg tnega live">
          {state.live
            ? <Markdown text={state.live} />
            : <p className="d-thinking"><span className="d-signal d-signal-working"><Bead /></span>{state.activity ? state.activity : 'Thinking'}</p>}
        </li>
      )}
      <li className="visually-hidden"><span role="status">{state.thinking ? 'Virga is answering' : ''}</span></li>
    </ol>
  )
}
