import { useEffect, useState } from 'react'
import type { DeskRelay, DeskWorkView } from '@virga/client/desk'
import { api } from '../lib/api'
import { Bead } from '../ui/Signal'
import type { DeskData } from './DeskApp'
import { askedInDesk, deskHash, nextStep, originTopic, shortened, topicLabel } from './model'

const KIND_TITLE: Record<string, string> = { github: 'GitHub', slack: 'Slack', feishu: 'Feishu', mail: 'Mail', calendar: 'Calendar' }

/** Who wrote, and where: the owner's name for them first. */
export function relayFrom(relay: DeskRelay): string {
  const who = relay.contact ?? relay.actor.name ?? relay.actor.id
  const where = relay.topic?.title ?? relay.sourceName
  return `${who} · ${KIND_TITLE[relay.sourceKind] ?? relay.sourceKind}, ${where}`
}

/** Reads the messages for you, again with each refresh of the Desk. */
export function useRelays(now: number) {
  const [relays, setRelays] = useState<DeskRelay[]>([])
  const [error, setError] = useState<string | undefined>()
  useEffect(() => {
    let live = true
    api.deskRelays().then(
      result => { if (live) { setRelays(result.relays); setError(undefined) } },
      (caught: unknown) => { if (live) setError(caught instanceof Error ? caught.message : String(caught)) },
    )
    return () => { live = false }
  }, [now])
  return { relays, setRelays, error }
}

function RelayMoment({ relay, data, onDone }: { relay: DeskRelay; data: DeskData; onDone: () => void }) {
  const [replying, setReplying] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const from = relayFrom(relay)

  const answer = async (action: 'do' | 'reply' | 'ignore') => {
    setBusy(true)
    setError(undefined)
    try {
      await api.deskAnswerRelay(relay.signalId, action, action === 'reply' ? text.trim() : undefined)
      onDone()
      await data.reload()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="d-moment" aria-label={`Message for you from ${from}`}>
      <p className="d-moment-head"><span className="d-signal d-signal-you"><Bead /></span>{from}</p>
      <blockquote className="d-quote-text">{relay.text}</blockquote>
      <p className="d-meta">They may not ask Virga themselves. You decide.</p>
      {error && <p className="d-error" role="alert">{error}</p>}
      {replying
        ? (
          <form className="d-inline-answer" onSubmit={event => { event.preventDefault(); void answer('reply') }}>
            <label className="visually-hidden" htmlFor={`d-relay-${relay.signalId}`}>Your reply</label>
            <textarea id={`d-relay-${relay.signalId}`} className="d-field" rows={2} value={text} placeholder="Your reply, posted where they wrote" autoFocus onChange={event => setText(event.target.value)} />
            <div className="d-actions">
              <button type="submit" className="d-btn primary" disabled={busy || !text.trim()}>Send reply</button>
              <button type="button" className="d-btn quiet" onClick={() => setReplying(false)}>Cancel</button>
            </div>
          </form>
        )
        : (
          <div className="d-actions">
            <button type="button" className="d-btn primary" disabled={busy} aria-label={`Do it and reply: ${from}`} onClick={() => void answer('do')}>Do it and reply</button>
            <button type="button" className="d-btn" disabled={busy} aria-label={`Just reply: ${from}`} onClick={() => { setReplying(true); setText('') }}>Just reply</button>
            <button type="button" className="d-btn quiet" disabled={busy} aria-label={`Ignore: ${from}`} onClick={() => void answer('ignore')}>Ignore</button>
            {relay.url && <a className="d-btn quiet" href={relay.url} target="_blank" rel="noreferrer" aria-label={`Open where ${relay.contact ?? relay.actor.name ?? relay.actor.id} wrote`}>Open</a>}
          </div>
        )}
    </article>
  )
}

function AskMoment({ view, data }: { view: DeskWorkView; data: DeskData }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const step = nextStep(view)
  // A blocked or failed Work without a question says what stopped it, briefly; its page has the rest.
  const question = view.work.ask?.question ?? shortened(view.work.latestReport?.text ?? 'It stopped.', 200).text
  const act = async (run: () => Promise<unknown>) => {
    setBusy(true)
    setError(undefined)
    try {
      await run()
      await data.reload()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }
  const send = async () => {
    const answer = text.trim()
    if (!answer) return
    setBusy(true)
    setError(undefined)
    try {
      await api.deskTellWork(view.work.id, answer)
      setText('')
      await data.reload()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }
  const id = `d-ask-${view.work.id}`
  return (
    <article className="d-moment" aria-label={view.work.ask ? `${view.work.title} asks you` : `${view.work.title} needs you`}>
      <p className="d-moment-head"><span className="d-signal d-signal-you"><Bead /></span><a href={deskHash({ page: 'work', workId: view.work.id })}>{view.work.title}</a><span className="d-meta"> · {askedInDesk(view) ? 'you asked' : topicLabel(originTopic(view))}</span></p>
      <p className="d-moment-text">{question}</p>
      {step && (
        <div className="d-actions">
          <button type="button" className="d-btn primary" disabled={busy} aria-label={`${step === 'budget' ? 'Run again with a fresh budget' : 'Run again'}: ${view.work.title}`} onClick={() => void act(() => api.deskRetryWork(view.work.id))}>{step === 'budget' ? 'Run again with a fresh budget' : 'Run again'}</button>
          <button type="button" className="d-btn" disabled={busy} aria-label={`Stop it: ${view.work.title}`} onClick={() => void act(() => api.deskStopWork(view.work.id, step === 'budget' ? 'Stopped when its budget ran out' : 'Stopped instead of run again'))}>Stop it</button>
          {!view.work.ask && <a className="d-btn quiet" href={deskHash({ page: 'work', workId: view.work.id })} aria-label={`Open ${view.work.title}`}>Open</a>}
        </div>
      )}
      {error && <p className="d-error" role="alert">{error}</p>}
      {view.work.ask && <form className="d-inline-answer" onSubmit={event => { event.preventDefault(); void send() }}>
        <label className="visually-hidden" htmlFor={id}>Answer: {view.work.title}</label>
        <textarea id={id} className="d-field" rows={1} value={text} placeholder="Your answer"
          onChange={event => setText(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send() } }} />
        <div className="d-actions">
          <button type="submit" className="d-btn primary" disabled={busy || !text.trim()} aria-label={`Send answer: ${view.work.title}`}>Send answer</button>
          <a className="d-btn quiet" href={deskHash({ page: 'work', workId: view.work.id })} aria-label={`Open ${view.work.title}`}>Open</a>
        </div>
      </form>}
    </article>
  )
}

/**
 * Moments (desk.md, "The conversation"): what is your move, after the last
 * message and above the composer. Messages for you, then Works asking a
 * question, each answered right here.
 */
export function Moments({ data, relays, onRelayDone, openWorkId }: { data: DeskData; relays: readonly DeskRelay[]; onRelayDone: (signalId: string) => void; openWorkId?: string | undefined }) {
  // A Work open on the panel asks there, not twice.
  const asking = data.works.filter(view => view.work.id !== openWorkId && ((view.stage === 'you.answer' && view.work.ask) || nextStep(view) !== undefined))
  if (relays.length === 0 && asking.length === 0) return null
  return (
    <section className="d-moments" aria-label="Your move">
      {relays.map(relay => <RelayMoment key={relay.signalId} relay={relay} data={data} onDone={() => onRelayDone(relay.signalId)} />)}
      {asking.map(view => <AskMoment key={view.work.id} view={view} data={data} />)}
    </section>
  )
}
