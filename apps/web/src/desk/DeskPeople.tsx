import { useCallback, useEffect, useState } from 'react'
import type { DeskContact, DeskContactSuggestion, DeskMemoryNote, DeskSource } from '@virga/client/desk'
import { api } from '../lib/api'
import { confirmDialog } from '../lib/dialogs'
import type { DeskData } from './DeskApp'

const KIND_TITLE: Record<string, string> = { github: 'GitHub', slack: 'Slack', feishu: 'Feishu' }

function accountSubject(account: { sourceId: string; actorId: string }): string {
  return `account:${account.sourceId}:${account.actorId}`
}

/** The notes the coordinator reads about a Contact: theirs, and each linked account's. */
function contactSubjects(contact: DeskContact): Set<string> {
  return new Set([`contact:${contact.id}`, ...contact.accounts.map(accountSubject)])
}

function sourceLabel(sources: readonly DeskSource[], sourceId: string): string {
  const source = sources.find(entry => entry.id === sourceId)
  return source ? `${KIND_TITLE[source.kind] ?? source.kind} ${source.name}` : sourceId
}

interface Draft {
  id?: string
  name: string
  accounts: DeskContact['accounts']
}

/**
 * People (super-agent design, "people, not accounts"): the names you know
 * people by across Sources. They only change how a message is shown; who
 * may ask is still set per Source in Rules.
 */
export function DeskPeople({ data }: { data: DeskData }) {
  const { sources } = data.snapshot
  const [contacts, setContacts] = useState<DeskContact[]>([])
  const [suggestions, setSuggestions] = useState<DeskContactSuggestion[]>([])
  const [notes, setNotes] = useState<DeskMemoryNote[]>([])
  const [noting, setNoting] = useState<{ subject: string; text: string } | undefined>()
  const [draft, setDraft] = useState<Draft | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()

  const load = useCallback(async () => {
    const [result, memory] = await Promise.all([api.deskContacts(), api.deskMemory()])
    setContacts(result.contacts)
    setSuggestions(result.suggestions)
    setNotes(memory.notes)
  }, [])
  useEffect(() => { load().catch(caught => setError(caught instanceof Error ? caught.message : String(caught))) }, [load])

  const run = async (task: () => Promise<void>) => {
    setBusy(true)
    setError(undefined)
    try {
      await task()
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  const linked = new Set(contacts.flatMap(contact => contact.accounts.map(accountSubject)))
  const unlinked = notes.filter(note => note.subject.startsWith('account:') && !linked.has(note.subject))
  const accountLabel = (subject: string): string => {
    const [, sourceId = '', ...actor] = subject.split(':')
    return `${sourceLabel(sources, sourceId)}: ${actor.join(':')}`
  }

  const save = (value: Draft) => run(async () => {
    await api.deskSaveContact({ ...(value.id ? { id: value.id } : {}), name: value.name.trim(), accounts: value.accounts.filter(account => account.actorId.trim()) })
    setDraft(undefined)
  })

  return (
    <div className="desk-page wide">
      <div className="desk-head">
        <div>
          <h1 className="desk-title">People</h1>
          <p className="desk-lede">The names you know people by, across sources. A name only changes how messages are shown; who may ask is set in Rules.</p>
        </div>
        {!draft && <button type="button" className="desk-btn" onClick={() => setDraft({ name: '', accounts: [{ sourceId: sources[0]?.id ?? '', actorId: '' }] })} disabled={sources.length === 0}>Add a person</button>}
      </div>
      {error && <div className="desk-notice err" role="alert"><div className="grow"><span>{error}</span></div></div>}

      {suggestions.length > 0 && !draft && (
        <section className="desk-entry" style={{ gap: 8 }} aria-label="Maybe the same person">
          <h2 className="desk-h2">Maybe the same person</h2>
          {suggestions.map(suggestion => (
            <div key={suggestion.name} className="desk-card desk-form">
              <div><strong>{suggestion.name}</strong></div>
              <div className="meta">{suggestion.accounts.map(account => `${KIND_TITLE[account.sourceKind] ?? account.sourceKind} ${account.sourceName}: ${account.actorId}`).join(' · ')}</div>
              <div className="desk-actions">
                <button type="button" className="desk-btn" disabled={busy} onClick={() => void save({ name: suggestion.name, accounts: suggestion.accounts.map(account => ({ sourceId: account.sourceId, actorId: account.actorId })) })}>Link as {suggestion.name}</button>
              </div>
            </div>
          ))}
        </section>
      )}

      {draft && (
        <form className="desk-card desk-form" onSubmit={event => { event.preventDefault(); void save(draft) }}>
          <label>Name<input className="desk-field" value={draft.name} required maxLength={80} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
          {draft.accounts.map((account, index) => (
            <div key={index} className="desk-admission">
              <select className="desk-field" aria-label="Source" value={account.sourceId} onChange={event => setDraft({ ...draft, accounts: draft.accounts.map((other, at) => at === index ? { ...other, sourceId: event.target.value } : other) })}>
                {sources.map(source => <option key={source.id} value={source.id}>{sourceLabel(sources, source.id)}</option>)}
              </select>
              <input className="desk-field" aria-label="Account (login or user id)" placeholder="login, U…, ou_…" value={account.actorId}
                onChange={event => setDraft({ ...draft, accounts: draft.accounts.map((other, at) => at === index ? { ...other, actorId: event.target.value } : other) })} />
              <button type="button" className="desk-btn quiet small" aria-label={`Remove account ${account.actorId || index + 1}`} onClick={() => setDraft({ ...draft, accounts: draft.accounts.filter((_, at) => at !== index) })}>Remove</button>
            </div>
          ))}
          <div><button type="button" className="desk-btn quiet small" onClick={() => setDraft({ ...draft, accounts: [...draft.accounts, { sourceId: sources[0]?.id ?? '', actorId: '' }] })}>Add an account</button></div>
          <div className="desk-actions">
            <button type="submit" className="desk-btn primary" disabled={busy || !draft.name.trim()}>Save</button>
            <button type="button" className="desk-btn quiet" onClick={() => setDraft(undefined)}>Cancel</button>
          </div>
        </form>
      )}

      {contacts.length === 0 && !draft && <p className="desk-empty">Nobody yet. Messages show each account's own name.</p>}
      <div className="desk-grid">
        {contacts.map(contact => (
          <div key={contact.id} className="desk-card desk-form">
            <div><strong>{contact.name}</strong></div>
            <div className="meta">{contact.accounts.map(account => `${sourceLabel(sources, account.sourceId)}: ${account.actorId}`).join(' · ') || 'No accounts'}</div>
            {notes.filter(note => contactSubjects(contact).has(note.subject)).map(note => (
              <div key={note.id} className="desk-admission">
                <span className="desk-quote">{note.text}</span>
                <button type="button" className="desk-btn quiet small" aria-label={`Forget the note: ${note.text}`} disabled={busy} onClick={() => void run(async () => { await api.deskForget(note.id) })}>Forget</button>
              </div>
            ))}
            {noting?.subject === `contact:${contact.id}` && (
              <form className="desk-form" onSubmit={event => { event.preventDefault(); void run(async () => { await api.deskRemember(noting.subject, noting.text); setNoting(undefined) }) }}>
                <label>Note about {contact.name}<input className="desk-field" maxLength={500} value={noting.text} onChange={event => setNoting({ ...noting, text: event.target.value })} /></label>
                <div className="desk-actions"><button type="submit" className="desk-btn primary" disabled={busy || !noting.text.trim()}>Keep the note</button></div>
              </form>
            )}
            <div className="desk-actions">
              <button type="button" className="desk-btn quiet" disabled={busy} aria-label={`Add a note about ${contact.name}`} onClick={() => setNoting({ subject: `contact:${contact.id}`, text: '' })}>Add a note</button>
              <button type="button" className="desk-btn" disabled={busy} aria-label={`Edit ${contact.name}`} onClick={() => setDraft({ id: contact.id, name: contact.name, accounts: contact.accounts.map(account => ({ ...account })) })}>Edit</button>
              <button type="button" className="desk-btn quiet" disabled={busy} aria-label={`Forget ${contact.name}`} onClick={() => void (async () => {
                if (await confirmDialog({ title: `Forget ${contact.name}?`, message: 'Their accounts show under their own names again, and the notes kept about them as a person are forgotten. Notes on each account stay.', confirmLabel: 'Forget', danger: true })) await run(async () => { await api.deskDeleteContact(contact.id) })
              })()}>Forget</button>
            </div>
          </div>
        ))}
      </div>

      {unlinked.length > 0 && (
        <section className="desk-form" aria-label="Others the Desk remembers">
          <h3>Others the Desk remembers</h3>
          <p className="meta">Notes about accounts that are not part of anyone above.</p>
          {unlinked.map(note => (
            <div key={note.id} className="desk-admission">
              <span className="meta">{accountLabel(note.subject)}</span>
              <span className="desk-quote">{note.text}</span>
              <button type="button" className="desk-btn quiet small" aria-label={`Forget the note: ${note.text}`} disabled={busy} onClick={() => void run(async () => { await api.deskForget(note.id) })}>Forget</button>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
