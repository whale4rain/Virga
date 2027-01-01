import { useEffect, useRef, useState } from 'react'
import type { DeskInput, DeskWorkView } from '@virga/client/desk'
import { api } from '../lib/api'
import { deskHash } from './model'

/**
 * An answer you sent from this box. The Desk clears a Work's question when you write to it, so the
 * answer is kept here, with the note it became (`inputId`) to follow where it is.
 */
export interface SentAnswer {
  workId: string
  question: string
  /** When the question you answered was asked: a newer question opens the box again. */
  askAt: number
  text: string
  inputId?: string | undefined
}

/** Where your answer is, in words: it reached the Work's thread, the Work read it, or it is on its way. */
export function answerState(input: DeskInput | undefined): string {
  if (input?.readAt) return 'Virga read it and goes on'
  if (input?.deliveredAt) return 'Delivered to the Work'
  return 'On its way to the Work'
}

/**
 * Answering a Work's question (docs/design/desk.md, "Answering"): its answers
 * as buttons when it offered a few, a box for your own words, and once sent
 * (`sent`, kept by the page), your answer and where it is, instead of an empty
 * box that looks unanswered.
 */
export function AnswerBox({ view, id, rows = 1, onSent, compact = false, next, sent, autoFocus = false }: {
  view: DeskWorkView
  /** Opened on demand (the conversation's "Answer"): the box takes focus at once. */
  autoFocus?: boolean
  id: string
  rows?: number
  onSent: (sent: SentAnswer) => Promise<void> | void
  compact?: boolean
  /** The next Work that needs you, offered once this one is answered, as an inbox moves on. */
  next?: DeskWorkView | undefined
  sent?: SentAnswer | undefined
}) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [more, setMore] = useState(false)
  const answeredRef = useRef<HTMLDivElement>(null)
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  const ask = view.work.ask
  const mine = sent && sent.workId === view.work.id ? sent : undefined
  // Asked again after your answer: the box is open for the new question.
  const answered = mine && !more && (!ask || ask.at <= mine.askAt) ? mine : undefined
  const showing = answered !== undefined
  const wasShowing = useRef(showing)
  useEffect(() => { if (autoFocus) fieldRef.current?.focus() }, [autoFocus])
  useEffect(() => {
    // The box you typed in is gone once sent: focus follows to the answer, and back to the box for "Add to it".
    if (showing && !wasShowing.current) answeredRef.current?.focus()
    if (!showing && wasShowing.current) fieldRef.current?.focus()
    wasShowing.current = showing
  }, [showing])

  if (!ask && !mine) return null
  const options = [...new Set((ask?.options ?? []).map(option => option.trim()).filter(Boolean))].slice(0, 4)

  const send = async (answer: string) => {
    const value = answer.trim()
    if (!value) return
    setBusy(true)
    setError(undefined)
    try {
      const { work } = await api.deskTellWork(view.work.id, value)
      const note = work.work.inputs.filter(input => input.kind === 'note').at(-1)
      setText('')
      setMore(false)
      await onSent({ workId: view.work.id, question: ask?.question ?? mine?.question ?? '', askAt: ask?.at ?? mine?.askAt ?? 0, text: value, inputId: note?.id })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  if (answered) {
    const input = view.work.inputs.find(entry => entry.id === answered.inputId)
    return (
      <div className="d-answered" role="status" tabIndex={-1} ref={answeredRef}>
        <p className="d-answered-text"><span className="d-meta">You answered</span> {answered.text}</p>
        <p className="d-meta">{answerState(input)}</p>
        <div className="d-actions">
          {next && <a className="d-btn small" href={deskHash({ page: 'work', workId: next.work.id })}>{`Next: ${next.work.title}`}</a>}
          <button type="button" className="d-btn quiet small" onClick={() => setMore(true)} aria-label={`Add to it: ${view.work.title}`}>Add to it</button>
        </div>
      </div>
    )
  }

  return (
    <div className="d-answer">
      {options.length > 0 && (
        <div className="d-options" role="group" aria-label={`Its answers: ${view.work.title}`}>
          {options.map((option, index) => (
            <button key={option} type="button" className={`d-btn${index === 0 ? ' primary' : ''}`} disabled={busy}
              aria-label={`${option}: ${view.work.title}`} onClick={() => void send(option)}>{option}</button>
          ))}
        </div>
      )}
      <form className="d-inline-answer" onSubmit={event => { event.preventDefault(); void send(text) }}>
        <label className="visually-hidden" htmlFor={id}>Answer: {view.work.title}</label>
        <textarea id={id} ref={fieldRef} className="d-field" rows={rows} value={text} placeholder={options.length > 0 ? 'Or say it in your own words' : 'Your answer'}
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
