import { Fragment, useRef, useState } from 'react'
import { conversationItems, type ConversationDecision, type ConversationState } from '@virga/client/conversation'
import type { DeskWorkView } from '@virga/client/desk'
import { deskWorkTouched } from '@virga/client/desk'
import { Markdown } from '../ui/Markdown'
import { Bead, Signal } from '../ui/Signal'
import { deskHash, originTopic, rowLine, shortTime, signalOf, stageLabel, topicLabel, originLine } from './model'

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

/** The Desk's own word that a Work needs you: a quiet line, then the Work itself. */
function NoticeItem({ text, at, view }: { text: string; at: number; view: DeskWorkView | undefined }) {
  return (
    <li className="d-msg notice">
      {/* The Work is named, not drawn again: its chip and its moment already show it (desk.md, "Notices"). */}
      <p className="d-notice-line">
        <span>{text}{view && <> <a href={deskHash({ page: 'work', workId: view.work.id })}>{view.work.title}</a></>}</span>
        <span className="d-msg-time">{clock(at)}</span>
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
  const all = conversationItems(state, shown, works.map(view => ({ id: view.work.id, threadId: view.assignment?.threadId })))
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
  const isNews = (item: (typeof all)[number]) => since !== undefined && item.at > since && item.at <= until && item.kind !== 'you'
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
      {items.map(item => {
        const day = dayOf(item.at, now)
        const divider = day !== lastDay ? <li className="d-day" aria-hidden><span>{day}</span></li> : null
        lastDay = day
        const body = item.kind === 'you'
          ? <li className="d-msg you"><div className="d-bubble">{item.text}</div><span className="d-msg-time">{clock(item.at)}</span></li>
          : item.kind === 'tnega'
            ? <li className="d-msg tnega"><Markdown text={item.text} /><span className="d-msg-time">{clock(item.at)}</span></li>
            : item.kind === 'notice'
              ? <NoticeItem text={item.text} at={item.at} view={item.workId ? byId.get(item.workId) : undefined} />
              : <li className="d-msg works">{item.workIds.map(id => byId.get(id)).filter(view => view !== undefined).map(view => <WorkChip key={view.work.id} view={view} now={now} doing={view.assignment?.threadId ? state.running?.[view.assignment.threadId] : undefined} />)}</li>
        const away = item === firstNew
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
