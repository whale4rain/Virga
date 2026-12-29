import { useCallback, useEffect, useState } from 'react'
import type { DeskKey, DeskSource, DeskSourceKind } from '@virga/client/desk'
import { api } from '../lib/api'
import { confirmDialog } from '../lib/dialogs'
import type { DeskData } from './DeskApp'
import { age, deskHash } from './model'

/** What a Source kind listens to, in words; the GitHub kind hears mentions, issues, its PRs and CI. */
export function listensTo(source: DeskSource): string[] {
  const account = typeof source.config.account === 'string' ? source.config.account : undefined
  if (source.kind === 'github') {
    return [account ? `Mentions of @${account}` : 'Mentions', 'New issues and pull requests', 'Reviews and comments on its pull requests', 'Failed checks']
  }
  if (source.kind === 'slack' || source.kind === 'feishu') {
    return ['Mentions in channels it is in', 'Direct messages', 'Replies in threads it follows']
  }
  if (source.kind === 'mail') return ['New mail in the folder it reads']
  if (source.kind === 'calendar') return ['New and changed events in the coming days']
  return []
}

/** What a card says about a kind beyond what it hears. */
const CARD_NOTE: Record<string, string> = {
  mail: 'Replies are saved as drafts for you to send, never sent.',
  calendar: 'Events start work only through an admission row in Rules and a written rule.',
}

const KIND_TITLE: Record<string, string> = { github: 'GitHub', slack: 'Slack', feishu: 'Feishu', mail: 'Mail', calendar: 'Calendar' }

/** Kinds that always hold a connection (or read on a timer) and take no webhooks. */
const HELD: Record<string, string> = { mail: 'IMAP', calendar: 'CalDAV, every 5 minutes' }

/** The kinds this server can add; an older server that does not say has GitHub alone. */
export function addableKinds(kinds: readonly DeskSourceKind[] | undefined): DeskSourceKind[] {
  return kinds?.length ? [...kinds] : [{ kind: 'github', title: 'GitHub', hookSecret: 'generated' }]
}

interface Field {
  key: string
  label: string
  placeholder: string
  pattern?: string
  optional?: boolean
  /** A credential: typed hidden, like the signing secret. */
  secret?: boolean
  /** Only asked for when the Source takes webhooks. */
  webhookOnly?: boolean
}

/** A kind that can also hold a connection instead of taking webhooks: what the choice is called and needs. */
const CONNECTIONS: Record<string, { value: string; label: string; note: string }> = {
  github: { value: 'poll', label: 'Polling', note: 'For a server with no public address: Virga asks GitHub every 30 seconds with the GitHub key under Keys below, so no webhook is needed.' },
  slack: { value: 'socket', label: 'Socket Mode', note: 'For a server with no public address. Turn on Socket Mode in the Slack app, and save an app-level token (xapp-…, scope connections:write) under Keys below as SLACK_APP_TOKEN.' },
  feishu: { value: 'long', label: 'Long connection', note: 'For a server with no public address. Choose "Receive events through persistent connection" in the app\'s Events and callbacks; the App Secret under Keys below (FEISHU_APP_SECRET) opens it.' },
}

/** The connection a Source holds, when it holds one. */
export function connectionOf(source: DeskSource): string | undefined {
  const held = HELD[source.kind]
  if (held) return held
  const connection = source.config.connection
  return typeof connection === 'string' ? CONNECTIONS[source.kind]?.label : undefined
}

/** What each kind asks for when it is added; `secret` is the platform's own signing secret, never shown again. */
const FORMS: Record<string, { fields: Field[]; secret?: string; note: string }> = {
  github: {
    fields: [
      { key: 'repo', label: 'Repository', placeholder: 'owner/name', pattern: '[\\w.\\-]+/[\\w.\\-]+' },
      { key: 'account', label: "Virga's GitHub account", placeholder: 'acme-virga' },
    ],
    note: "Virga answers as that account; people ask it by mentioning @account. Its token is the GitHub key under Keys below.",
  },
  slack: {
    fields: [
      { key: 'teamId', label: 'Workspace id', placeholder: 'T0123ABCD', pattern: '[TE][A-Z0-9]+' },
      { key: 'botUserId', label: "The app's bot user id", placeholder: 'U0123ABCD', pattern: '[UW][A-Z0-9]+' },
      { key: 'label', label: 'Name', placeholder: 'acme', optional: true },
    ],
    secret: 'Signing secret',
    note: 'From the Slack app\'s Basic Information page. Replies are written with the bot token saved under Keys below as SLACK_BOT_TOKEN.',
  },
  feishu: {
    fields: [
      { key: 'appId', label: 'App id', placeholder: 'cli_a1b2c3', pattern: 'cli_[A-Za-z0-9]+' },
      { key: 'botOpenId', label: "The bot's open id", placeholder: 'ou_…', pattern: 'ou_[A-Za-z0-9]+' },
      { key: 'verificationToken', label: 'Verification Token', placeholder: 'from Events and callbacks', secret: true, webhookOnly: true },
      { key: 'label', label: 'Name', placeholder: 'acme', optional: true },
    ],
    secret: 'Encrypt Key',
    note: 'From the app\'s Events and callbacks page; the app must have an Encrypt Key. Replies use the App Secret saved under Keys below as FEISHU_APP_SECRET.',
  },
  mail: {
    fields: [
      { key: 'address', label: 'Email address', placeholder: 'desk@example.com' },
      { key: 'host', label: 'IMAP server', placeholder: 'imap.example.com' },
      { key: 'user', label: 'Login', placeholder: 'desk@example.com' },
      { key: 'authServId', label: 'Server name in Authentication-Results', placeholder: 'mx.google.com' },
      { key: 'port', label: 'Port', placeholder: '993', pattern: '\\d{1,5}', optional: true },
      { key: 'mailbox', label: 'Folder to read', placeholder: 'INBOX', optional: true },
      { key: 'drafts', label: 'Drafts folder', placeholder: 'Drafts', optional: true },
      { key: 'label', label: 'Name', placeholder: 'work mail', optional: true },
    ],
    note: 'IMAP over TLS with an app password saved under Keys below as MAIL_PASSWORD. Replies are saved as drafts for you to send. A sender counts as who they say only when your mail server\'s Authentication-Results header (open a message\'s headers to find its name) says DMARC or DKIM passed.',
  },
  calendar: {
    fields: [
      { key: 'url', label: 'Calendar address (CalDAV)', placeholder: 'https://dav.example.com/calendars/you/work/' },
      { key: 'user', label: 'Login', placeholder: 'you@example.com' },
      { key: 'address', label: 'Your calendar address', placeholder: 'you@example.com', optional: true },
      { key: 'days', label: 'Days ahead', placeholder: '14', pattern: '\\d{1,2}', optional: true },
      { key: 'label', label: 'Name', placeholder: 'work calendar', optional: true },
    ],
    note: 'Read with an app password saved under Keys below as CALDAV_PASSWORD; Virga never changes the calendar. Events are not requests: they reach a Work only through an admission row in Rules and a written rule.',
  },
}

/** What to do on the platform once a Source is added. */
function setupSteps(kind: string, connected: boolean): string {
  if (kind === 'mail') return 'It connects within a minute and reads new mail from then on. Then say who may ask in Rules (their email addresses).'
  if (kind === 'calendar') return 'It reads the calendar within a minute, then every 5 minutes. To let events start work, add an admission row in Rules and a written rule.'
  if (kind === 'github' && connected) return 'It reads GitHub within a minute, then every 30 seconds, with the GitHub key under Keys below. Then say who may ask in Rules.'
  if (connected) return `It connects within a minute; the Source's card says so. Then say who may ask in Rules (${kind === 'slack' ? 'Slack user ids, U…' : 'Feishu open ids, ou_…'}).`
  if (kind === 'slack') return 'Set it as the Request URL under Event Subscriptions, and subscribe the bot to app_mention, message.channels, message.groups and message.im. Then say who may ask in Rules (Slack user ids, U…).'
  if (kind === 'feishu') return 'Set it as the Request URL under Events and callbacks, and add the event im.message.receive_v1. Then say who may ask in Rules (Feishu open ids, ou_…).'
  return 'Send issue comments, issues, pull requests, reviews and review comments, check runs and check suites. Then say who may ask in Rules.'
}

/**
 * Sources: where Virga listens. A Source
 * only starts work when someone allowed asks there, or a rule allows it.
 */
export function DeskSources({ data, startAdding = false }: { data: DeskData; startAdding?: boolean }) {
  const { sources, policy } = data.snapshot
  const kinds = addableKinds(data.snapshot.kinds)
  const firstKind = startAdding && data.snapshot.role !== 'member' ? kinds[0]?.kind : undefined
  const [adding, setAdding] = useState<string | undefined>(firstKind)
  const [values, setValues] = useState<Record<string, string>>({})
  const [secret, setSecret] = useState('')
  // GitHub cannot reach a server on a private address, so polling is the first choice there.
  const [connected, setConnected] = useState(firstKind === 'github' && privateHost(location.hostname))
  const [added, setAdded] = useState<{ source: DeskSource; secret?: string } | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  // The names you know people by (People), so "who can ask" reads as people, not account ids.
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map())
  useEffect(() => {
    api.deskContacts().then(
      result => setNames(new Map(result.contacts.flatMap(contact => contact.accounts.map((account): [string, string] => [`${account.sourceId}:${account.actorId}`, contact.name])))),
      () => undefined,
    )
  }, [])
  const origin = location.origin
  const form = adding ? FORMS[adding] : undefined
  const owner = data.snapshot.role !== 'member'

  const run = async (task: () => Promise<void>) => {
    setBusy(true)
    setError(undefined)
    try {
      await task()
      await data.reload()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  const open = (kind: string | undefined) => {
    setAdding(kind)
    setValues({})
    setSecret('')
    // GitHub cannot reach a server on a private address, so polling is the first choice there.
    setConnected(kind === 'github' && privateHost(location.hostname))
  }

  // Arriving from "Add a source" elsewhere opens the form at once (also while Sources is already
  // open); the address goes back to Sources, and the route with it, so the next press opens it again.
  useEffect(() => {
    if (!startAdding) return
    if (firstKind !== undefined && adding === undefined) open(firstKind)
    window.history.replaceState(null, '', deskHash({ page: 'sources' }))
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  }, [startAdding])

  const holding = connected && adding !== undefined && CONNECTIONS[adding] !== undefined
  const add = (kind: string) => run(async () => {
    const config: Record<string, string> = {}
    for (const field of FORMS[kind]?.fields ?? []) {
      if (holding && field.webhookOnly) continue
      const value = (values[field.key] ?? '').trim()
      if (value) config[field.key] = field.key === 'account' ? value.replace(/^@/, '') : value
    }
    const connection = holding ? CONNECTIONS[kind]?.value : undefined
    if (connection) config.connection = connection
    const result = await api.deskAddSource(kind, config, FORMS[kind]?.secret && !holding ? secret.trim() : undefined)
    setAdded({ source: result.source, ...(result.hookSecret ? { secret: result.hookSecret } : {}) })
    open(undefined)
  })

  return (
    <div className="d-page">
      <div className="d-page-top">
        <p className="d-lede">Where Virga listens. It only starts work when someone you allow asks there, or when one of your rules allows it.</p>
        {!adding && owner && <button type="button" className="d-btn" onClick={() => open(kinds[0]?.kind)}>Add a source</button>}
      </div>
      {error && <div className="d-notice err" role="alert"><div className="grow"><span>{error}</span></div></div>}

      {added && (
        <div className="d-card raised" role="status">
          <div className="d-card-title">{connectionOf(added.source) ? `Added ${added.source.name}.` : `Added ${added.source.name}. Point ${KIND_TITLE[added.source.kind] ?? added.source.kind} here:`}</div>
          {added.source.hookPath && !connectionOf(added.source) && <span className="d-code">{added.source.hookUrl ?? `${origin}${added.source.hookPath}`}</span>}
          {added.secret && !connectionOf(added.source) && <><span className="d-card-note">with this secret. It is shown once:</span><span className="d-code">{added.secret}</span></>}
          <p className="d-card-note">{setupSteps(added.source.kind, connectionOf(added.source) !== undefined)}</p>
          <div className="d-actions">
            {policy.body.sources[added.source.id] === undefined && <button type="button" className="d-btn primary" onClick={() => data.go({ page: 'rules' })}>Say who may ask</button>}
            <button type="button" className="d-btn" onClick={() => setAdded(undefined)}>Done</button>
          </div>
        </div>
      )}

      {adding && form && (
        <form className="d-card d-form" aria-label="Add a source" onSubmit={event => { event.preventDefault(); void add(adding) }}>
          <div className="d-card-head"><span className="d-card-title">Add a source</span></div>
          {kinds.length > 1 && (
            <div className="d-seg" role="radiogroup" aria-label="Kind of source">
              {kinds.map(kind => (
                <button key={kind.kind} type="button" role="radio" aria-checked={adding === kind.kind} onClick={() => open(kind.kind)}>{kind.title}</button>
              ))}
            </div>
          )}
          {CONNECTIONS[adding] && (
            <div className="d-seg" role="radiogroup" aria-label="How it hears">
              <button type="button" role="radio" aria-checked={!connected} onClick={() => setConnected(false)}>Webhooks</button>
              <button type="button" role="radio" aria-checked={connected} onClick={() => setConnected(true)}>{CONNECTIONS[adding].label}</button>
            </div>
          )}
          <div className="d-pair">
            {form.fields.filter(field => !(holding && field.webhookOnly)).map(field => (
              <label key={field.key} className="d-label">
                <span>{field.label}{field.optional ? <span className="d-opt"> (optional)</span> : null}</span>
                <input className="d-field" value={values[field.key] ?? ''} placeholder={field.placeholder} required={!field.optional}
                  {...(field.secret ? { type: 'password', autoComplete: 'off' } : {})}
                  {...(field.pattern ? { pattern: field.pattern } : {})}
                  onChange={event => { const value = event.target.value; setValues(current => ({ ...current, [field.key]: value })) }} />
              </label>
            ))}
            {form.secret && !holding && (
              <label className="d-label"><span>{form.secret}</span>
                <input className="d-field" type="password" autoComplete="off" value={secret} required onChange={event => setSecret(event.target.value)} />
              </label>
            )}
          </div>
          <p className="d-card-note">{holding ? CONNECTIONS[adding]?.note : form.note}</p>
          <div className="d-actions">
            <button type="submit" className="d-btn primary" disabled={busy}>Add</button>
            <button type="button" className="d-btn quiet" onClick={() => open(undefined)}>Cancel</button>
          </div>
        </form>
      )}

      {sources.length === 0 && !adding && (
        <div className="d-empty">
          <span className="d-empty-title">No sources yet</span>
          <span>Connect one and Virga starts listening there. Most start with where their team already asks for things.</span>
          {owner && kinds.length > 0 && (
            <div className="d-actions">
              {kinds.map(kind => <button key={kind.kind} type="button" className="d-btn small" onClick={() => open(kind.kind)}>{kind.title}</button>)}
            </div>
          )}
        </div>
      )}
      {sources.length > 0 && (
        <div className="d-stack">
          {sources.map(source => {
            const part = policy.body.sources[source.id]
            const allowed = part?.allowed ?? []
            const connection = connectionOf(source)
            return (
              <section key={source.id} className="d-card" aria-label={`${KIND_TITLE[source.kind] ?? source.kind} ${source.name}`}>
                <div className="d-card-head">
                  <span className="d-card-title">{KIND_TITLE[source.kind] ?? source.kind}</span>
                  <span className="d-card-sub">{source.name}</span>
                  <span className="d-card-state">{source.enabled ? (owner ? connection ?? 'Webhook' : 'Listening') : 'Paused'}</span>
                </div>
                <p className="d-card-text">Hears {sentence(listensTo(source))}.</p>
                {CARD_NOTE[source.kind] && <p className="d-card-note">{CARD_NOTE[source.kind]}</p>}
                {/* The first thing to check after connecting one: does it hear anything? */}
                {source.enabled && (
                  <p className="d-card-note">{source.lastSignalAt === undefined
                    ? `Nothing heard yet. ${HEAR_TEST[source.kind] ?? 'Send it a message to check.'}`
                    : `Last heard ${heardAgo(source.lastSignalAt, data.now)}.`}</p>
                )}
                <p className="d-card-note">
                  {allowed.length === 0 ? 'Nobody may ask yet.' : `Who can ask: ${allowed.map(id => names.get(`${source.id}:${id}`) ?? id).join(', ')}.`}
                  {part?.bots.length ? ` Bots it listens to: ${part.bots.join(', ')}.` : ''}
                </p>
                {!connection && source.hookPath && (
                  <details className="d-howto">
                    <summary>Webhook address</summary>
                    <span className="d-code">{source.hookUrl ?? `${origin}${source.hookPath}`}</span>
                  </details>
                )}
                <div className="d-actions">
                  <a className="d-btn" href="#desk/rules">Who can ask</a>
                  {owner && (
                    <button type="button" className="d-btn quiet" disabled={busy} onClick={() => void run(async () => { await api.deskSetSource(source.id, { enabled: !source.enabled }) })}>
                      {source.enabled ? 'Pause' : 'Listen again'}
                    </button>
                  )}
                </div>
              </section>
            )
          })}
        </div>
      )}
      {owner && <Keys reload={data.reload} kinds={[...data.snapshot.sources.map(source => source.kind), ...(adding ? [adding] : [])]} />}
    </div>
  )
}

/**
 * Keys: the tokens Sources use to answer (GitHub, Slack, Feishu, mail,
 * calendar), for the sources this Desk has. A saved key is never shown back;
 * it can be replaced or forgotten.
 */
function Keys({ reload, kinds }: { reload: () => Promise<void>; kinds: readonly string[] }) {
  const [keys, setKeys] = useState<DeskKey[] | undefined>()
  const [editing, setEditing] = useState<string | undefined>()
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const load = useCallback(async () => { setKeys((await api.deskKeys()).keys) }, [])
  useEffect(() => { load().catch(caught => { setKeys([]); setError(caught instanceof Error ? caught.message : String(caught)) }) }, [load])

  const run = async (task: () => Promise<unknown>) => {
    setBusy(true)
    setError(undefined)
    try {
      await task()
      setEditing(undefined)
      setValue('')
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
    reload().catch(() => undefined)
  }

  // Only the keys this Desk's sources use, and any already saved: a new Desk is not asked for every token there is.
  const shown = keys?.filter(key => key.saved || key.kinds.some(kind => kinds.includes(kind)))
  if (shown === undefined || (shown.length === 0 && !error)) return null
  return (
    <section className="d-part" aria-label="Keys">
      <div className="d-part-head"><h2>Keys</h2></div>
      <p className="d-part-note">What Virga answers with on each source. A saved key is kept on this server and never shown again.</p>
      {error && <div className="d-notice err" role="alert"><div className="grow"><span>{error}</span></div></div>}
      <div className="d-stack">
        {shown.map(key => (
          <div key={key.name} className="d-card">
            <div className="d-card-head">
              <span className="d-card-title">{key.title}</span>
              <span className="d-card-sub">{key.name}</span>
              <span className="d-card-state">{key.saved ? 'Saved' : 'Not saved'}</span>
            </div>
            {editing === key.name ? (
              <form className="d-actions" onSubmit={event => { event.preventDefault(); void run(() => api.deskSaveKey(key.name, value.trim())) }}>
                <input className="d-field" type="password" autoComplete="off" aria-label={`${key.title} (${key.name})`} value={value} onChange={event => setValue(event.target.value)} autoFocus />
                <button type="submit" className="d-btn primary" disabled={busy || !value.trim()}>Save</button>
                <button type="button" className="d-btn quiet" onClick={() => { setEditing(undefined); setValue('') }}>Cancel</button>
              </form>
            ) : (
              <div className="d-actions">
                <button type="button" className="d-btn" disabled={busy} aria-label={`${key.saved ? 'Replace' : 'Add'} ${key.title}`} onClick={() => { setEditing(key.name); setValue('') }}>{key.saved ? 'Replace' : 'Add'}</button>
                {key.saved && <button type="button" className="d-btn quiet" disabled={busy} aria-label={`Forget ${key.title}`} onClick={() => void (async () => {
                  if (await confirmDialog({ title: `Forget ${key.title}?`, message: 'Replies on the sources that use it stop until you add it again.', confirmLabel: 'Forget', danger: true })) await run(() => api.deskForgetKey(key.name))
                })()}>Forget</button>}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}

/** A list as one sentence part, "a, b and c", each item starting lower case. */
export function sentence(items: readonly string[]): string {
  const lower = items.map(item => /^[A-Z][a-z]/.test(item) ? item.charAt(0).toLowerCase() + item.slice(1) : item)
  if (lower.length <= 1) return lower[0] ?? 'nothing yet'
  return `${lower.slice(0, -1).join(', ')} and ${lower[lower.length - 1]}`
}

/** A host GitHub cannot send webhooks to: this machine or a private network. */
/** How to check that a new Source hears: one message a person can send. */
const HEAR_TEST: Record<string, string> = {
  github: 'Mention the bot on an issue to check.',
  slack: 'Mention the bot in a channel it is in to check.',
  feishu: 'Message the bot to check.',
  mail: 'Send a mail to the address to check.',
  calendar: 'Add an event in the coming days to check.',
}

function heardAgo(at: number, now: number): string {
  const label = age(at, now)
  return label === 'now' ? 'just now' : `${label} ago`
}

export function privateHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname.endsWith('.local') || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/.test(hostname)
}
