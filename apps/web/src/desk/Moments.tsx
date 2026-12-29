import { useEffect, useState } from 'react'
import type { DeskRelay, DeskWorkView } from '@virga/client/desk'
import { api } from '../lib/api'
import { Bead } from '../ui/Signal'
import { confirmDialog } from '../lib/dialogs'
import { AnswerBox } from './Answer'
import type { DeskData } from './DeskApp'
import { askedInDesk, deskHash, needsYou, failingPulls, nextStep, originTopic, rowLine, shortened, topicLabel } from './model'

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

function RelayMoment({ relay, data, onDone, replying, setReplying }: { relay: DeskRelay; data: DeskData; onDone: () => void; replying: boolean; setReplying: (open: boolean) => void }) {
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

  const doIt = async () => {
    const ok = await confirmDialog({
      title: `Do what ${relay.contact ?? relay.actor.name ?? relay.actor.id} asked?`,
      message: `They may not ask Virga themselves. Virga takes it on as if you asked, with your permissions: “${shortened(relay.text, 160).text}”${relay.risk ? ` ${relay.risk}` : ''}`,
      confirmLabel: 'Do it',
      ...(relay.risk ? { danger: true } : {}),
    })
    if (ok) await answer('do')
  }

  return (
    <li className="d-move" aria-label={`Message for you from ${from}`}>
      <p className="d-move-title">{from}</p>
      <blockquote className="d-quote-text d-move-line">{shortened(relay.text, 200).text}</blockquote>
      {relay.risk && <p className="d-move-risk">{relay.risk}</p>}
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
            {/* They may not ask Virga: nothing here is the default, and doing it asks first (desk.md, "Messages for you"). */}
            <button type="button" className="d-btn small" disabled={busy} aria-label={`Just reply: ${from}`} onClick={() => { setReplying(true); setText('') }}>Just reply</button>
            <button type="button" className="d-btn small" disabled={busy} aria-label={`Do it and reply: ${from}`} onClick={() => void doIt()}>Do it and reply</button>
            <button type="button" className="d-btn quiet small" disabled={busy} aria-label={`Ignore: ${from}`} onClick={() => void answer('ignore')}>Ignore</button>
            {relay.url && <a className="d-btn quiet" href={relay.url} target="_blank" rel="noreferrer" aria-label={`Open where ${relay.contact ?? relay.actor.name ?? relay.actor.id} wrote`}>Open</a>}
          </div>
        )}
    </li>
  )
}

function AskRow({ view, data, open, onOpen }: { view: DeskWorkView; data: DeskData; open: boolean; onOpen: (open: boolean) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const ask = view.work.ask
  // A Work that could not reach its thread is run again from here too, as on its page: no row without a way on.
  const step = nextStep(view) ?? (!ask && view.stage === 'you.delivery' ? 'rerun' : undefined)
  // A blocked or failed Work without a question says what stopped it, briefly; its page has the rest.
  const held = view.work.heldReply
  // A red pull request says so first, as on every row (rowLine); else its question.
  const line = shortened(held || failingPulls(view).length > 0 || !ask ? rowLine(view) : ask.question, 200).text
  const options = open || held ? [] : [...new Set((ask?.options ?? []).map(option => option.trim()).filter(Boolean))].slice(0, 4)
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
  // The same question as on the Work's page: stopping is not undone by a click.
  const stop = async () => {
    if (await confirmDialog({ title: `Stop ${view.work.title}?`, message: 'Its thread stops now. You can run it again later.', confirmLabel: 'Stop', danger: true })) {
      await act(() => api.deskStopWork(view.work.id, step === 'budget' ? 'Stopped when its budget ran out' : 'Stopped instead of run again'))
    }
  }
  return (
    <li className="d-move" aria-label={ask ? `${view.work.title} asks you` : `${view.work.title} needs you`}>
      <p className="d-move-title"><a href={deskHash({ page: 'work', workId: view.work.id })}>{view.work.title}</a><span className="d-meta"> · {askedInDesk(view) ? 'you asked' : topicLabel(originTopic(view))}</span></p>
      <p className="d-move-line">{line}</p>
      {!open && (
        <div className="d-actions">
          {options.map(option => (
            <button key={option} type="button" className="d-btn small" disabled={busy} aria-label={`${option}: ${view.work.title}`}
              onClick={() => void act(() => api.deskTellWork(view.work.id, option))}>{option}</button>
          ))}
          {ask && <button type="button" className={`d-btn small${options.length ? ' quiet' : ''}`} aria-expanded={false} aria-label={`${options.length ? 'Other answer' : 'Answer'} ${view.work.title}`} onClick={() => onOpen(true)}>{options.length ? 'Other answer' : 'Answer'}</button>}
          {step && <button type="button" className="d-btn small" disabled={busy} aria-label={`${step === 'budget' ? 'Run again with a fresh budget' : 'Run again'}: ${view.work.title}`} onClick={() => void act(() => api.deskRetryWork(view.work.id))}>{step === 'budget' ? 'Run again with a fresh budget' : 'Run again'}</button>}
          {step && <button type="button" className="d-btn quiet small" disabled={busy} aria-label={`Stop it: ${view.work.title}`} onClick={() => void stop()}>Stop it</button>}
        </div>
      )}
      {open && ask && (
        <>
          <AnswerBox view={view} id={`d-ask-${view.work.id}`} autoFocus onSent={async () => { onOpen(false); await data.reload() }} />
          <div className="d-actions"><button type="button" className="d-btn quiet small" onClick={() => onOpen(false)}>Cancel</button></div>
        </>
      )}
      {error && <p className="d-error" role="alert">{error}</p>}
    </li>
  )
}

/**
 * Your move (desk.md, "The conversation"): what needs you, as one short list
 * after the last message, like an inbox. Each row says what it wants in a line;
 * an answer box opens only when you ask for it, one at a time, so there is
 * never more than one place to type besides the composer.
 */
/** "One Work needs you", "A message needs you", "Two Works and a message need you". */
export function needHead(works: number, messages: number): string {
  const number = (n: number) => n === 2 ? 'two' : n === 3 ? 'three' : n === 4 ? 'four' : String(n)
  const parts = [
    ...(works > 0 ? [works === 1 ? 'one Work' : `${number(works)} Works`] : []),
    ...(messages > 0 ? [messages === 1 ? 'a message' : `${number(messages)} messages`] : []),
  ]
  const text = `${parts.join(' and ')} ${works + messages === 1 ? 'needs' : 'need'} you`
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function Moments({ data, relays, onRelayDone, openWorkId }: { data: DeskData; relays: readonly DeskRelay[]; onRelayDone: (signalId: string) => void; openWorkId?: string | undefined }) {
  const [open, setOpen] = useState<string | undefined>()
  const [folded, setFolded] = useState<boolean | undefined>()
  // A Work open on the panel asks there, not twice.
  // One count with one meaning (desk.md, "One count"): the Works that need you, and messages for you.
  const asking = data.works.filter(view => view.work.id !== openWorkId && needsYou(view))
  const total = relays.length + asking.length
  // An answer box whose Work left the list does not reopen (and take focus) when that Work asks again;
  // once nothing needs you, the next thing starts from the default fold again.
  const openGone = open !== undefined && !asking.some(view => view.work.id === open) && !relays.some(relay => `relay:${relay.signalId}` === open)
  useEffect(() => { if (openGone) setOpen(undefined) }, [openGone])
  useEffect(() => { if (total === 0) setFolded(undefined) }, [total])
  if (total === 0) return null
  const head = needHead(asking.length, relays.length)
  // A short list is open; a long one (on a phone, more than one) starts folded to one line, until you open it.
  const phone = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 760px)').matches
  const isFolded = folded ?? (total > 2 || (phone && total > 1))
  const names = [...relays.map(relay => relay.contact ?? relay.actor.name ?? relay.actor.id), ...asking.map(view => view.work.title)]
  if (isFolded) {
    return (
      <section className="d-moment d-your-move folded" aria-label="Your move">
        <button type="button" className="d-move-bar" aria-expanded={false} aria-label={`${head}: ${names.join(", ")}. Show`} onClick={() => setFolded(false)}>
          <span className="d-signal d-signal-you" aria-hidden><Bead /></span>
          <span className="d-move-bar-head">{head}</span>
          <span className="d-move-bar-names">{names.join(', ')}</span>
          <span className="d-move-bar-open" aria-hidden>Show</span>
        </button>
      </section>
    )
  }
  return (
    <section className="d-moment d-your-move" aria-labelledby="d-your-move-head">
      <div className="d-move-head">
        <p id="d-your-move-head" className="d-moment-head"><span className="d-signal d-signal-you" aria-hidden><Bead /></span>{head}</p>
        <button type="button" className="d-btn quiet small" aria-expanded aria-label={`Hide: ${head}`} onClick={() => { setOpen(undefined); setFolded(true) }}>Hide</button>
      </div>
      <ul className="d-move-list">
        {relays.map(relay => <RelayMoment key={relay.signalId} relay={relay} data={data} onDone={() => onRelayDone(relay.signalId)} replying={open === `relay:${relay.signalId}`} setReplying={value => setOpen(value ? `relay:${relay.signalId}` : undefined)} />)}
        {asking.map(view => <AskRow key={view.work.id} view={view} data={data} open={open === view.work.id} onOpen={value => setOpen(value ? view.work.id : undefined)} />)}
      </ul>
    </section>
  )
}
