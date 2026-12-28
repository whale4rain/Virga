import { Check } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { DecisionMoment, Timeline } from './Timeline'
import type { DeskData } from './DeskApp'
import { Composer, type ComposerScope } from './Composer'
import { Health } from './Health'
import { Moments, useRelays } from './Moments'
import { deskHash, greeting, todaySummary, turnCounts } from './model'

/** Opens the Desk's own conversation in tnega's app, where its threads can be read in full. */
export function openInTnega(workspace: string, deskId: string): void {
  try {
    localStorage.setItem('tnega.workspace', workspace)
    localStorage.setItem('tnega.mode', 'projects')
  } catch { /* storage is optional: the link still opens the project */ }
  location.href = `/#p/${deskId}`
}

/** The first run (desk.md): three steps, each ticked once it is done. */
function FirstRun({ data }: { data: DeskData }) {
  const policy = data.snapshot.policy.body
  const steps = [
    { done: data.snapshot.sources.length > 0, title: 'Connect where people ask you for things', line: 'GitHub, Slack, Feishu, mail or a calendar.', href: deskHash({ page: 'sources' }), action: 'Add a source' },
    { done: Object.values(policy.sources).some(entry => entry.allowed.length > 0), title: 'Say who may ask Virga', line: 'Anyone else is filtered, or passed to you.', href: deskHash({ page: 'rules' }), action: 'Open rules' },
    { done: data.works.length > 0, title: 'Ask Virga for something', line: 'Below, in your own words. It answers here.', href: undefined, action: undefined },
  ]
  return (
    <ol className="d-first-run" aria-label="Get started">
      {steps.map((step, index) => (
        <li key={step.title} className={step.done ? 'done' : undefined}>
          <span className="d-step-mark" aria-hidden>{step.done ? <Check size={14} /> : index + 1}</span>
          <span className="d-step-text"><span className="d-step-title">{step.title}</span><span className="d-meta">{step.line}</span></span>
          {step.href && !step.done && <a className="d-btn" href={step.href}>{step.action}</a>}
          {step.done && <span className="visually-hidden">Done</span>}
        </li>
      ))}
    </ol>
  )
}

/**
 * The conversation surface (desk.md, "The conversation"): the greeting and
 * one line of what waits, your moves, and the composer. Its scope follows
 * the Work open on the panel.
 */
export function Conversation({ data, openWork }: { data: DeskData; openWork?: { id: string; title: string } | undefined }) {
  const { relays, setRelays, error: relayError } = useRelays(data.now)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | undefined>()
  // Decisions answered here, hidden at once even if reading the conversation again fails.
  const [answered, setAnswered] = useState<string[]>([])
  const { desk, role } = data.snapshot
  const member = role === 'member'
  const counts = turnCounts(data.works)
  const conversation = data.conversation
  const said = (conversation.state?.messages.length ?? 0) > 0
  const firstRun = data.snapshot.sources.length === 0 && data.works.length === 0 && !member && !said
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
  // On opening, start at the newest words.
  const opened = Boolean(conversation.state)
  useEffect(() => {
    const element = scroller.current
    if (opened && element) element.scrollTop = element.scrollHeight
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
    ? { name: openWork.title, onClear: () => data.go({ page: 'work' }), placeholder: 'Tell this work something' }
    : member ? undefined : { name: 'Virga', placeholder: 'Ask Virga anything, or paste a link to an issue' }

  return (
    <section className="d-chat" aria-label="Conversation">
      <div className="d-chat-scroll" ref={scroller} onScroll={onScroll}>
        <div className="d-chat-column">
          <header className="d-hello">
            <h1 className="d-greeting">{greeting(new Date(data.now).getHours())}</h1>
            <p className="d-hello-line">{firstRun ? 'Virga listens where people ask you for things, does what you allow, and tells you when it is your move.' : todaySummary(counts)}</p>
          </header>
          {firstRun && <FirstRun data={data} />}
          {conversation.error && !conversation.state && (
            <div className="d-notice err" role="alert"><div className="grow"><strong>Could not read the conversation</strong><span>{conversation.error}</span></div><button type="button" className="d-btn" onClick={() => void conversation.reload()}>Try again</button></div>
          )}
          {conversation.state && <Timeline state={conversation.state} works={data.works} now={data.now} />}
          {conversation.state?.decisions.filter(decision => !answered.includes(decision.id)).map(decision => (
            <DecisionMoment key={decision.id} decision={decision} onChoose={async choice => {
              await api.deskDecide(desk.workspace, desk.id, decision.id, choice)
              setAnswered(current => [...current, decision.id])
              void conversation.reload()
            }} />
          ))}
          {relayError && relays.length === 0 && <div className="d-notice err" role="alert"><div className="grow"><span>Could not read messages for you: {relayError}</span></div></div>}
          <Health data={data} firstRun={firstRun} />
          <Moments data={data} relays={relays} openWorkId={openWork?.id} onRelayDone={signalId => setRelays(current => current.filter(entry => entry.signalId !== signalId))} />
        </div>
      </div>
      <div className="d-chat-foot">
        <div className="d-chat-column">
          {conversation.dropped && <p className="d-offline" role="status">Lost touch with the conversation. Reconnecting…</p>}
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
