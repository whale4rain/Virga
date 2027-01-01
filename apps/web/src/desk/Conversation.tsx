import { Check } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DESK_SENDER } from '@virga/client/conversation'
import { api } from '../lib/api'
import { useAwaySince } from '../lib/seen'
import { DecisionMoment, Timeline } from './Timeline'
import type { DeskData } from './DeskApp'
import { Composer, fillComposer, type ComposerScope } from './Composer'
import { AwayHint, failingChecks, Health, useHealth } from './Health'
import { Moments, useRelays } from './Moments'
import { deskHash, greeting, todaySummary, turnCounts, waitsForCap, waitsForSlot } from './model'

/** Opens the Desk's own conversation in tnega's app, where its threads can be read in full. */
export function openInTnega(workspace: string, deskId: string): void {
  try {
    localStorage.setItem('tnega.workspace', workspace)
    localStorage.setItem('tnega.mode', 'projects')
  } catch { /* storage is optional: the link still opens the project */ }
  location.href = `/#p/${deskId}`
}

/** Asks that show what Virga is for, offered until the person has said something. */
export const EXAMPLE_ASKS: readonly string[] = [
  'What can you do for me here?',
  'Tell me when CI on main fails, and say why',
  'Look at the open pull requests and tell me which need me',
]

const HIDE_KEY = 'virga.firstRun.hidden'
const hideKey = (deskId: string) => `${HIDE_KEY}.${deskId}`

/** The three setup steps, each done or not; the first run shows until all are. */
export function setupSteps(data: Pick<DeskData, 'snapshot' | 'works'>, answered: boolean) {
  const policy = data.snapshot.policy.body
  return [
    { done: data.snapshot.sources.length > 0, title: 'Connect where people ask you for things', line: 'GitHub, Slack, Feishu, mail or a calendar.', href: deskHash({ page: 'sources', adding: true }), action: 'Add a source' },
    { done: Object.values(policy.sources).some(entry => entry.allowed.length > 0), title: 'Say who may ask Virga', line: 'Anyone else is filtered, or passed to you.', href: deskHash({ page: 'rules' }), action: 'Open rules' },
    { done: answered || data.works.length > 0, title: 'Ask Virga for something', line: 'Below, in your own words. It answers here.', href: undefined, action: undefined },
  ]
}

/** The first run (desk.md): three steps, each ticked once it is done, and a way to hide them. */
function FirstRun({ steps, said, examples, onHide }: { steps: ReturnType<typeof setupSteps>; said: boolean; examples: boolean; onHide: () => void }) {
  const left = steps.filter(step => !step.done).length
  return (
    <section className="d-first" aria-label="Get started">
      <div className="d-first-head">
        <span className="d-meta">{left === steps.length ? 'Three steps to start' : `${left} of ${steps.length} steps left`}</span>
        <button type="button" className="d-btn quiet small" onClick={onHide}>Hide these steps</button>
      </div>
      <ol className="d-first-run">
        {steps.map((step, index) => (
          <li key={step.title} className={step.done ? 'done' : undefined}>
            <span className="d-step-mark" aria-hidden>{step.done ? <Check size={14} /> : index + 1}</span>
            <span className="d-step-text"><span className="d-step-title">{step.title}</span><span className="d-meta">{step.line}</span></span>
            {step.href && !step.done && <a className="d-btn" href={step.href}>{step.action}</a>}
            {step.done && <span className="visually-hidden">Done</span>}
          </li>
        ))}
      </ol>
      {!said && examples && (
        <div className="d-examples" role="group" aria-label="Try asking">
          {EXAMPLE_ASKS.map(ask => <button key={ask} type="button" className="d-example" onClick={() => fillComposer(ask)}>{ask}</button>)}
        </div>
      )}
    </section>
  )
}

/**
 * The conversation surface (desk.md, "The conversation"): the greeting and
 * one line of what waits, your moves, and the composer. Its scope follows
 * the Work open on the panel.
 */
/** A Work that finished (done or merged, not stopped, dropped or closed) after you were last here. */
function finishedWhileAway(view: DeskData['works'][number], since: number): boolean {
  const ended = view.work.ended
  return ended !== undefined && ended.at > since && (ended.outcome === 'completed' || ended.outcome === 'merged')
}

export function Conversation({ data, openWork }: { data: DeskData; openWork?: { id: string; title: string; resumes?: boolean } | undefined }) {
  const { relays, setRelays, error: relayError } = useRelays(data.now)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | undefined>()
  // Decisions answered here, hidden at once even if reading the conversation again fails.
  const [answered, setAnswered] = useState<string[]>([])
  const { desk, role } = data.snapshot
  const member = role === 'member'
  const counts = turnCounts(data.works)
  const { checks, reload: reloadHealth } = useHealth(data)
  const conversation = data.conversation
  // Only the person's own words count as having asked; the Desk's messages and notices do not.
  const said = conversation.state?.messages.some(message => message.sender.kind === 'user') ?? false
  const [hidden, setHidden] = useState(() => localStorage.getItem(hideKey(desk.id)) === '1')
  // The third step is done once Virga answered you, not when an ask went unanswered (say, out of credit).
  const heard = said && (conversation.state?.messages.some(message => message.sender.kind === 'agent' && message.sender.id !== DESK_SENDER && message.recipients.some(to => to.kind === 'user')) ?? false)
  const steps = setupSteps(data, heard)
  // The steps stay until each is done or the person hides them; the greeting explains Virga only before anything is.
  const firstRun = !member && !hidden && steps.some(step => !step.done)
  const fresh = firstRun && steps.every(step => !step.done)
  const away = useAwaySince(desk.id)
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)

  // Keep the newest words in view while the reader is at the bottom; leave them be once they scroll up.
  const onScroll = () => {
    const element = scroller.current
    if (element) pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
  }
  const size = (conversation.state?.messages.length ?? 0) + (conversation.state?.live.length ?? 0) + (conversation.state?.decisions.length ?? 0)
  useLayoutEffect(() => {
    const element = scroller.current
    if (element && pinned.current) element.scrollTop = element.scrollHeight
  }, [size, conversation.state?.thinking])
  // Moments that arrive later (health, a Work's ask, a decision) grow the column: stay at the bottom if you were there.
  useEffect(() => {
    const element = scroller.current
    const column = element?.firstElementChild
    if (!element || !column || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => { if (pinned.current) element.scrollTop = element.scrollHeight })
    observer.observe(column)
    return () => observer.disconnect()
  }, [])
  // On opening, start at the newest words.
  const opened = Boolean(conversation.state)
  useEffect(() => {
    const element = scroller.current
    if (!opened || !element) return
    // Back after a while: start where the news starts, as a chat app does, when it is more than a screen away.
    const line = element.querySelector<HTMLElement>('.d-since')
    const top = line ? line.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop : undefined
    if (top !== undefined && element.scrollHeight - top > element.clientHeight) {
      element.scrollTop = Math.max(0, top - 64)
      pinned.current = false
      return
    }
    element.scrollTop = element.scrollHeight
  }, [opened])

  const sendToDesk = async (text: string): Promise<boolean> => {
    try {
      const result = await api.sendToDesk(desk.workspace, desk.id, text)
      pinned.current = true
      if (conversation.state) {
        conversation.sent(text, result.messageId, result.createdAt)
        setNotice(undefined)
      } else {
        setNotice({ ok: true, text: 'Sent. Virga answers in the conversation; new work shows up in Work.' })
      }
      return true
    } catch (caught) {
      setNotice({ ok: false, text: caught instanceof Error ? caught.message : String(caught) })
      return false
    }
  }
  const sendToWork = async (workId: string, text: string): Promise<boolean> => {
    try {
      await api.deskTellWork(workId, text)
      setNotice({ ok: true, text: 'Sent to the work. Its thread reads it on its next turn.' })
      await data.reload()
      return true
    } catch (caught) {
      setNotice({ ok: false, text: caught instanceof Error ? caught.message : String(caught) })
      return false
    }
  }

  const scope: ComposerScope | undefined = openWork
    ? { name: openWork.title, onClear: () => data.go({ page: 'work' }), placeholder: openWork.resumes ? 'Ask for more, and it picks this up again' : 'Tell this work something' }
    : member ? undefined : { name: 'Virga', placeholder: 'Ask Virga anything, or paste a link to an issue' }

  return (
    <section className="d-chat" aria-label="Conversation">
      <div className="d-chat-scroll" ref={scroller} onScroll={onScroll}>
        <div className="d-chat-column">
          <header className="d-hello">
            <h1 className="d-greeting">{greeting(new Date(data.now).getHours())}</h1>
            <p className="d-hello-line">{fresh ? 'Virga listens where people ask you for things, does what you allow, and tells you when it is your move.' : todaySummary(counts, { messages: relays.length, setup: failingChecks(checks, firstRun && !steps[0]?.done).length, finished: data.works.filter(view => finishedWhileAway(view, away.since)).length, slotWaits: data.works.filter(waitsForSlot).length, capWaits: data.works.filter(waitsForCap).length })}</p>
          </header>
          {firstRun && <FirstRun steps={steps} said={said} examples={!openWork} onHide={() => { localStorage.setItem(hideKey(desk.id), '1'); setHidden(true) }} />}
          {conversation.error && !conversation.state && (
            <div className="d-notice err" role="alert"><div className="grow"><strong>Could not read the conversation</strong><span>{conversation.error}</span></div><button type="button" className="d-btn" onClick={() => void conversation.reload()}>Try again</button></div>
          )}
          {conversation.state && <Timeline key={desk.id} state={conversation.state} works={data.works} now={data.now} since={away.since} until={away.until} />}
          {conversation.state?.decisions.filter(decision => !answered.includes(decision.id)).map(decision => (
            <DecisionMoment key={decision.id} decision={decision} onChoose={async choice => {
              await api.deskDecide(desk.workspace, desk.id, decision.id, choice)
              setAnswered(current => [...current, decision.id])
              void conversation.reload()
            }} />
          ))}
          {relayError && relays.length === 0 && <div className="d-notice err" role="alert"><div className="grow"><span>Could not read messages for you: {relayError}</span></div></div>}
          <Health data={data} checks={checks} reload={reloadHealth} firstRun={firstRun && !steps[0]?.done} />
          <AwayHint data={data} checks={checks} firstRun={firstRun} />
        </div>
      </div>
      <div className="d-chat-foot">
        <div className="d-chat-column">
          {conversation.dropped && <p className="d-offline" role="status">Lost touch with the conversation. Reconnecting…</p>}
          {/* Your move stays above the composer, not in the scrolling log: it is the inbox, the log is the history. */}
          <Moments data={data} relays={relays} openWorkId={openWork?.id} onRelayDone={signalId => setRelays(current => current.filter(entry => entry.signalId !== signalId))} />
          {notice && (
            <div className={`d-notice ${notice.ok ? 'ok' : 'err'}`} role={notice.ok ? 'status' : 'alert'}>
              <div className="grow"><span>{notice.text}</span></div>
              {notice.ok && !openWork && <button type="button" className="d-btn quiet small" onClick={() => openInTnega(desk.workspace, desk.id)}>Open in Virga</button>}
              <button type="button" className="d-btn quiet small" onClick={() => setNotice(undefined)}>Dismiss</button>
            </div>
          )}
          {scope
            ? <Composer scope={scope} onSend={text => openWork ? sendToWork(openWork.id, text) : sendToDesk(text)} />
            : <p className="d-meta d-member-line">This Desk is shared with you. Its owner talks to Virga; you can answer and steer its work.</p>}
        </div>
      </div>
    </section>
  )
}
