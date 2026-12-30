import { useCallback, useEffect, useState } from 'react'
import type { DeskContact, DeskContactSuggestion, DeskMemoryNote, DeskSource } from '@virga/client/desk'
import { api } from '../lib/api'
import { confirmDialog } from '../lib/dialogs'
import { chooseDesk } from './choice'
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
  if (!source) return sourceId
  const kind = KIND_TITLE[source.kind] ?? source.kind
  // "Acme Slack" already says Slack; don't say it twice.
  return source.name.toLowerCase().includes(kind.toLowerCase()) ? source.name : `${kind} ${source.name}`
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
  const [login, setLogin] = useState('')
  const owner = data.snapshot.role !== 'member'
  const members = data.snapshot.desk.members ?? []
  const ownerName = data.snapshot.desks?.find(entry => entry.id === data.snapshot.desk.id)?.name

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
      await data.reload()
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

  const forget = (note: DeskMemoryNote) => (
    <button type="button" className="d-btn quiet small" aria-label={`Forget note: ${note.text}`} disabled={busy} onClick={() => void run(async () => { await api.deskForget(note.id) })}>Forget note</button>
  )

  return (
    <div className="d-page">
      <div className="d-page-top">
        <p className="d-lede">The names you know people by, across sources. A name only changes how messages are shown; who may ask is set in Rules.</p>
        {!draft && <button type="button" className="d-btn" onClick={() => setDraft({ name: '', accounts: [{ sourceId: sources[0]?.id ?? '', actorId: '' }] })} disabled={sources.length === 0}>Add a person</button>}
      </div>
      {error && <div className="d-notice err" role="alert"><div className="grow"><span>{error}</span></div></div>}

      {draft && (
        <form className="d-card raised d-form" aria-label={draft.id ? `Edit ${draft.name}` : 'Add a person'} onSubmit={event => { event.preventDefault(); void save(draft) }}>
          <label className="d-label"><span>Name</span><input className="d-field" value={draft.name} required maxLength={80} onChange={event => setDraft({ ...draft, name: event.target.value })} autoFocus /></label>
          <span className="d-card-note">Their accounts</span>
          {draft.accounts.map((account, index) => (
            <div key={index} className="d-line-row two">
              <select className="d-field" aria-label="Source" value={account.sourceId} onChange={event => setDraft({ ...draft, accounts: draft.accounts.map((other, at) => at === index ? { ...other, sourceId: event.target.value } : other) })}>
                {sources.map(source => <option key={source.id} value={source.id}>{sourceLabel(sources, source.id)}</option>)}
              </select>
              <input className="d-field" aria-label="Account (login or user id)" placeholder="login, U…, ou_…" value={account.actorId}
                onChange={event => setDraft({ ...draft, accounts: draft.accounts.map((other, at) => at === index ? { ...other, actorId: event.target.value } : other) })} />
              <button type="button" className="d-btn quiet small" aria-label={`Remove account ${account.actorId || index + 1}`} onClick={() => setDraft({ ...draft, accounts: draft.accounts.filter((_, at) => at !== index) })}>Remove</button>
            </div>
          ))}
          <div className="d-actions"><button type="button" className="d-btn quiet small" onClick={() => setDraft({ ...draft, accounts: [...draft.accounts, { sourceId: sources[0]?.id ?? '', actorId: '' }] })}>Add an account</button></div>
          <div className="d-actions">
            <button type="submit" className="d-btn primary" disabled={busy || !draft.name.trim()}>Save</button>
            <button type="button" className="d-btn quiet" onClick={() => setDraft(undefined)}>Cancel</button>
          </div>
        </form>
      )}

      {suggestions.length > 0 && !draft && (
        <section className="d-part" aria-label="Maybe the same person">
          <div className="d-part-head"><h2>Maybe the same person</h2></div>
          <div className="d-stack">
            {suggestions.map(suggestion => (
              <div key={suggestion.name} className="d-card">
                <span className="d-card-title">{suggestion.name}</span>
                <span className="d-card-note">{suggestion.accounts.map(account => `${KIND_TITLE[account.sourceKind] ?? account.sourceKind} ${account.sourceName}: ${account.actorId}`).join(', ')}</span>
                <div className="d-actions">
                  <button type="button" className="d-btn" disabled={busy} onClick={() => void save({ name: suggestion.name, accounts: suggestion.accounts.map(account => ({ sourceId: account.sourceId, actorId: account.actorId })) })}>Link as {suggestion.name}</button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="d-part" aria-label="People you know">
        <div className="d-part-head"><h2>People you know</h2></div>
        {contacts.length === 0 && !draft && <p className="d-part-note">Nobody yet. Messages show each account's own name.</p>}
        <div className="d-stack">
          {contacts.map(contact => {
            const about = notes.filter(note => contactSubjects(contact).has(note.subject))
            return (
              <div key={contact.id} className="d-card">
                <div className="d-card-head">
                  <span className="d-card-title">{contact.name}</span>
                  <span className="d-card-sub">{contact.accounts.map(account => `${sourceLabel(sources, account.sourceId)}: ${account.actorId}`).join(', ') || 'No accounts'}</span>
                </div>
                {about.map(note => (
                  <div key={note.id} className="d-note-line"><span className="d-quote-text">{note.text}</span>{forget(note)}</div>
                ))}
                {noting?.subject === `contact:${contact.id}` && (
                  <form className="d-actions" onSubmit={event => { event.preventDefault(); void run(async () => { await api.deskRemember(noting.subject, noting.text); setNoting(undefined) }) }}>
                    <input className="d-field" aria-label={`Note about ${contact.name}`} maxLength={500} value={noting.text} onChange={event => setNoting({ ...noting, text: event.target.value })} autoFocus />
                    <button type="submit" className="d-btn primary" disabled={busy || !noting.text.trim()}>Keep the note</button>
                    <button type="button" className="d-btn quiet" onClick={() => setNoting(undefined)}>Cancel</button>
                  </form>
                )}
                <div className="d-actions">
                  <button type="button" className="d-btn quiet" disabled={busy} aria-label={`Add a note about ${contact.name}`} onClick={() => setNoting({ subject: `contact:${contact.id}`, text: '' })}>Add a note</button>
                  <button type="button" className="d-btn quiet" disabled={busy} aria-label={`Edit ${contact.name}`} onClick={() => setDraft({ id: contact.id, name: contact.name, accounts: contact.accounts.map(account => ({ ...account })) })}>Edit</button>
                  <button type="button" className="d-btn quiet" disabled={busy} aria-label={`Forget ${contact.name}`} onClick={() => void (async () => {
                    if (await confirmDialog({ title: `Forget ${contact.name}?`, message: 'Their accounts show under their own names again, and the notes kept about them as a person are forgotten. Notes on each account stay.', confirmLabel: 'Forget', danger: true })) await run(async () => { await api.deskDeleteContact(contact.id) })
                  })()}>Forget</button>
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {unlinked.length > 0 && (
        <section className="d-part" aria-label="Others Virga remembers">
          <div className="d-part-head"><h2>Others Virga remembers</h2></div>
          <p className="d-part-note">Notes about accounts that are not part of anyone above.</p>
          <div className="d-card">
            {unlinked.map(note => (
              <div key={note.id} className="d-note-line">
                <span><span className="d-card-note">{accountLabel(note.subject)}</span><br /><span className="d-quote-text">{note.text}</span></span>
                {forget(note)}
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="d-part" aria-label="Who shares this Desk">
        <div className="d-part-head"><h2>Who shares this Desk</h2></div>
        {owner ? (
          <>
            <p className="d-part-note">People with an account on this server can share your Desk: they see its work and act on it, messages for you and forecasts. Sources, rules and who shares it stay yours. Work they start or rerun runs in your folder with your keys (such as your GitHub token), so share only with people you would let use them.</p>
            <div className="d-card">
              {members.length === 0 && <span className="d-card-note">Only you.</span>}
              {members.map(member => (
                <div key={member.accountId} className="d-card-head">
                  <span className="d-card-text">{member.name}</span>
                  <button type="button" className="d-btn quiet small d-push" disabled={busy} aria-label={`Stop sharing with ${member.name}`} onClick={() => void (async () => {
                    if (await confirmDialog({ title: `Stop sharing with ${member.name}?`, message: 'They no longer see this Desk.', confirmLabel: 'Stop sharing', danger: true })) await run(async () => { await api.deskUnshare(member.accountId) })
                  })()}>Stop sharing</button>
                </div>
              ))}
              <form className="d-actions" onSubmit={event => { event.preventDefault(); void run(async () => { await api.deskShare(login.trim()); setLogin('') }) }}>
                <input className="d-field" aria-label="Their login on this server" placeholder="their login" value={login} onChange={event => setLogin(event.target.value)} />
                <button type="submit" className="d-btn" disabled={busy || !login.trim()}>Share</button>
              </form>
            </div>
          </>
        ) : (
          <div className="d-card">
            <p className="d-card-text">{ownerName ? `${ownerName} shares this Desk with you.` : 'This Desk is shared with you.'} Its sources, rules and who shares it are theirs.</p>
            <div className="d-actions">
              <button type="button" className="d-btn quiet" disabled={busy || !data.snapshot.you} onClick={() => void (async () => {
                const you = data.snapshot.you
                if (!you || !await confirmDialog({ title: 'Leave this Desk?', message: 'You go back to your own Desk; the owner can share it again.', confirmLabel: 'Leave', danger: true })) return
                await run(async () => {
                  await api.deskUnshare(you)
                  chooseDesk(undefined)
                })
              })()}>Leave this Desk</button>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
