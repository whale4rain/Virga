import { useState } from 'react'
import type { DeskInput, DeskWorkView } from '@virga/client/desk'
import { api } from '../lib/api'
import { deskHash } from './model'

/** Your answer to a Work's question, once sent: the last note you wrote since it asked. */
export function answerTo(view: DeskWorkView): DeskInput | undefined {
  const ask = view.work.ask
  if (!ask) return undefined
  return view.work.inputs.filter(input => input.kind === 'note' && input.at >= ask.at).at(-1)
}

/** Where your answer is, in words: it reached the Work's thread, the Work read it, or it is on its way. */
export function answerState(input: DeskInput): string {
  if (input.readAt) return 'Virga read it and goes on'
  if (input.deliveredAt) return 'Delivered to the Work'
  return 'On its way to the Work'
}

/**
 * Answering a Work's question (docs/design/desk.md, "Answering"): its answers
 * as buttons when it offered a few, a box for your own words, and once sent,
 * your answer and where it is, instead of an empty box that looks unanswered.
 */
export function AnswerBox({ view, id, rows = 1, onSent, compact = false, next }: {
  view: DeskWorkView
  id: string
  rows?: number
  onSent: () => Promise<void> | void
  compact?: boolean
  /** The next Work that needs you, offered once this one is answered, as an inbox moves on. */
  next?: DeskWorkView | undefined
}) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [more, setMore] = useState(false)
  const ask = view.work.ask
  const sent = answerTo(view)
  if (!ask) return null
  const options = (ask.options ?? []).filter(option => option.trim()).slice(0, 4)

  const send = async (answer: string) => {
    const value = answer.trim()
    if (!value) return
    setBusy(true)
    setError(undefined)
    try {
      await api.deskTellWork(view.work.id, value)
      setText('')
      setMore(false)
      await onSent()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  if (sent && !more) {
    return (
      <div className="d-answered" role="status">
        <p className="d-answered-text"><span className="d-meta">You answered</span> {sent.text}</p>
        <p className="d-meta">{answerState(sent)}</p>
        <div className="d-actions">
          {next && <a className="d-btn small" href={deskHash({ page: 'work', workId: next.work.id })} aria-label={`Next that needs you: ${next.work.title}`}>Next: {next.work.title}</a>}
          <button type="button" className="d-btn quiet small" onClick={() => setMore(true)} aria-label={`Add to your answer: ${view.work.title}`}>Add to it</button>
        </div>
      </div>
    )
  }

  return (
    <div className="d-answer">
      {options.length > 0 && (
        <div className="d-options" role="group" aria-label="Its answers">
          {options.map((option, index) => (
            <button key={option} type="button" className={`d-btn${index === 0 ? ' primary' : ''}`} disabled={busy}
              aria-label={`Answer ${view.work.title}: ${option}`} onClick={() => void send(option)}>{option}</button>
          ))}
        </div>
      )}
      <form className="d-inline-answer" onSubmit={event => { event.preventDefault(); void send(text) }}>
        <label className="visually-hidden" htmlFor={id}>Answer: {view.work.title}</label>
        <textarea id={id} className="d-field" rows={rows} value={text} placeholder={options.length > 0 ? 'Or say it in your own words' : 'Your answer'}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(text) } }} />
        <div className="d-actions">
          <button type="submit" className={`d-btn${options.length > 0 ? '' : ' primary'}`} disabled={busy || !text.trim()} aria-label={`Send answer: ${view.work.title}`}>Send answer</button>
          {more && <button type="button" className="d-btn quiet" onClick={() => { setMore(false); setText('') }}>Cancel</button>}
          {compact && <a className="d-btn quiet" href={deskHash({ page: 'work', workId: view.work.id })} aria-label={`Open ${view.work.title}`}>Open</a>}
        </div>
      </form>
      {error && <p className="d-error" role="alert">{error}</p>}
    </div>
  )
}
