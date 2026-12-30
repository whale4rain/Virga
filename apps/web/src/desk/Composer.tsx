import { ArrowUp, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

export const ASK_FIELD_ID = 'desk-ask'

const FILL_EVENT = 'virga-fill'

/** Put words in the composer for the person to edit and send, such as an example ask. */
export function fillComposer(text: string): void {
  window.dispatchEvent(new CustomEvent<string>(FILL_EVENT, { detail: text }))
}

export interface ComposerScope {
  /** Who the words go to, shown before the field: "tnega", or a Work's title. */
  name: string
  /** A Work: × sends the next words to tnega again. */
  onClear?: (() => void) | undefined
  placeholder: string
}

/**
 * The composer (desk.md, "The conversation"): a raised shell with the scope
 * word, the field and Send. Enter sends, Shift+Enter breaks the line.
 * `onSend` resolves true when the words left, so the field empties.
 */
export function Composer({ scope, onSend, disabled }: { scope: ComposerScope; onSend: (text: string) => Promise<boolean>; disabled?: boolean }) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const onFill = (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== 'string') return
      setText(event.detail)
      field.current?.focus()
    }
    window.addEventListener(FILL_EVENT, onFill)
    return () => window.removeEventListener(FILL_EVENT, onFill)
  }, [])

  // Grow with the words, up to about eight lines.
  useLayoutEffect(() => {
    const element = field.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`
  }, [text])

  const send = async () => {
    const message = text.trim()
    if (!message || sending || disabled) return
    setSending(true)
    try {
      if (await onSend(message)) setText('')
    } finally {
      setSending(false)
      field.current?.focus()
    }
  }

  return (
    <form className="d-composer" onSubmit={event => { event.preventDefault(); void send() }}>
      <div className="d-composer-scope">
        <span className="d-meta">To</span>
        <span className={`d-scope${scope.onClear ? ' work' : ''}`}>
          <span className="d-scope-name">{scope.name}</span>
          {scope.onClear && (
            <button type="button" className="d-scope-clear" aria-label={`Stop writing to ${scope.name}`} onClick={scope.onClear}><X size={12} aria-hidden /></button>
          )}
        </span>
      </div>
      <label htmlFor={ASK_FIELD_ID} className="visually-hidden">{scope.onClear ? `Message ${scope.name}` : 'Ask Virga'}</label>
      <textarea id={ASK_FIELD_ID} ref={field} rows={1} value={text} placeholder={scope.placeholder} disabled={disabled}
        onChange={event => setText(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send() } }} />
      <button type="submit" className="d-send" aria-label="Send" disabled={!text.trim() || sending || disabled}><ArrowUp size={16} aria-hidden /></button>
    </form>
  )
}
