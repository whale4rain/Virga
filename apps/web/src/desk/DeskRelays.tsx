import { useEffect, useState } from 'react'
import type { DeskRelay } from '@virga/client/desk'
import { api } from '../lib/api'
import type { DeskData } from './DeskApp'

const KIND_TITLE: Record<string, string> = { github: 'GitHub', slack: 'Slack', feishu: 'Feishu' }

/** Who wrote, and where: the owner's name for them first. */
export function relayFrom(relay: DeskRelay): string {
  const who = relay.contact ?? relay.actor.name ?? relay.actor.id
  const where = relay.topic?.title ?? relay.sourceName
  return `${who} · ${KIND_TITLE[relay.sourceKind] ?? relay.sourceKind}, ${where}`
}

/**
 * Messages for you (super-agent design, "Relay"): someone who may not ask
 * tnega addressed it. Do it and reply makes it your own request; Just reply
 * answers there without any work; Ignore sets it aside.
 */
export function DeskRelays({ data }: { data: DeskData }) {
  const [relays, setRelays] = useState<DeskRelay[]>([])
  const [replying, setReplying] = useState<string | undefined>()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [loadError, setLoadError] = useState<string | undefined>()

  useEffect(() => {
    let live = true
    api.deskRelays().then(
      result => { if (live) { setRelays(result.relays); setLoadError(undefined) } },
      (caught: unknown) => { if (live) setLoadError(caught instanceof Error ? caught.message : String(caught)) },
    )
    return () => { live = false }
  }, [data.now])

  if (loadError && relays.length === 0) return <div className="desk-notice err" role="alert"><div className="grow"><span>Could not read messages for you: {loadError}</span></div></div>
  if (relays.length === 0) return null

  const answer = async (relay: DeskRelay, action: 'do' | 'reply' | 'ignore') => {
    setBusy(true)
    setError(undefined)
    try {
      await api.deskAnswerRelay(relay.signalId, action, action === 'reply' ? text.trim() : undefined)
      setRelays(current => current.filter(entry => entry.signalId !== relay.signalId))
      setReplying(undefined)
      setText('')
      await data.reload()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="desk-entry" style={{ gap: 10 }} aria-label="Messages for you">
      <h2 className="desk-h2">Messages for you</h2>
      <p className="meta">People who may not ask tnega wrote to it. You decide.</p>
      {error && <div className="desk-notice err" role="alert"><div className="grow"><span>{error}</span></div></div>}
      {relays.map(relay => (
        <div key={relay.signalId} className="desk-card desk-form">
          <div className="meta">{relayFrom(relay)}</div>
          <div className="desk-quote">{relay.text}</div>
          {replying === relay.signalId
            ? (
              <form className="desk-form" onSubmit={event => { event.preventDefault(); void answer(relay, 'reply') }}>
                <label>Your reply<textarea className="desk-field" value={text} onChange={event => setText(event.target.value)} /></label>
                <div className="desk-actions">
                  <button type="submit" className="desk-btn primary" disabled={busy || !text.trim()}>Send reply</button>
                  <button type="button" className="desk-btn quiet" onClick={() => setReplying(undefined)}>Cancel</button>
                </div>
              </form>
            )
            : (
              <div className="desk-actions">
                <button type="button" className="desk-btn primary" disabled={busy} aria-label={`Do it and reply: ${relayFrom(relay)}`} onClick={() => void answer(relay, 'do')}>Do it and reply</button>
                <button type="button" className="desk-btn" disabled={busy} aria-label={`Just reply: ${relayFrom(relay)}`} onClick={() => { setReplying(relay.signalId); setText('') }}>Just reply</button>
                <button type="button" className="desk-btn quiet" disabled={busy} aria-label={`Ignore: ${relayFrom(relay)}`} onClick={() => void answer(relay, 'ignore')}>Ignore</button>
                {relay.url && <a className="desk-btn quiet" href={relay.url} target="_blank" rel="noreferrer">Open</a>}
              </div>
            )}
        </div>
      ))}
    </section>
  )
}
