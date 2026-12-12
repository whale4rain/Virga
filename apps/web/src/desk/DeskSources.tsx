import { useState } from 'react'
import type { DeskSource, DeskSourceKind } from '@virga/client/desk'
import { api } from '../lib/api'
import type { DeskData } from './DeskApp'

/** What a Source kind listens to, in words; the GitHub kind hears mentions, issues, its PRs and CI. */
export function listensTo(source: DeskSource): string[] {
  const account = typeof source.config.account === 'string' ? source.config.account : undefined
  if (source.kind === 'github') {
    return [account ? `Mentions of @${account}` : 'Mentions', 'New issues and pull requests', 'Reviews and comments on its pull requests', 'Failed checks']
  }
  if (source.kind === 'slack' || source.kind === 'feishu') {
    return ['Mentions in channels it is in', 'Direct messages', 'Replies in threads it follows']
  }
  if (source.kind === 'mail') return ['New mail in the folder it reads', 'Replies saved as drafts, never sent']
  if (source.kind === 'calendar') return ['New and changed events in the coming days', 'Only through your admission rules']
  return []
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
  slack: { value: 'socket', label: 'Socket Mode', note: 'For a server with no public address. Turn on Socket Mode in the Slack app, and save an app-level token (xapp-…, scope connections:write) in this folder\'s secrets as SLACK_APP_TOKEN.' },
  feishu: { value: 'long', label: 'Long connection', note: 'For a server with no public address. Choose "Receive events through persistent connection" in the app\'s Events and callbacks; the App Secret in this folder\'s secrets (FEISHU_APP_SECRET) opens it.' },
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
      { key: 'account', label: "tnega's GitHub account", placeholder: 'tnega-bot' },
    ],
    note: "tnega answers as that account; people ask it by mentioning @account. Its token comes from the folder's GitHub key.",
  },
  slack: {
    fields: [
      { key: 'teamId', label: 'Workspace id', placeholder: 'T0123ABCD', pattern: '[TE][A-Z0-9]+' },
      { key: 'botUserId', label: "The app's bot user id", placeholder: 'U0123ABCD', pattern: '[UW][A-Z0-9]+' },
      { key: 'label', label: 'Name', placeholder: 'acme', optional: true },
    ],
    secret: 'Signing secret',
    note: 'From the Slack app\'s Basic Information page. Replies are written with the bot token saved in this folder\'s secrets as SLACK_BOT_TOKEN.',
  },
  feishu: {
    fields: [
      { key: 'appId', label: 'App id', placeholder: 'cli_a1b2c3', pattern: 'cli_[A-Za-z0-9]+' },
      { key: 'botOpenId', label: "The bot's open id", placeholder: 'ou_…', pattern: 'ou_[A-Za-z0-9]+' },
      { key: 'verificationToken', label: 'Verification Token', placeholder: 'from Events and callbacks', secret: true, webhookOnly: true },
      { key: 'label', label: 'Name', placeholder: 'acme', optional: true },
    ],
    secret: 'Encrypt Key',
    note: 'From the app\'s Events and callbacks page; the app must have an Encrypt Key. Replies use the App Secret saved in this folder\'s secrets as FEISHU_APP_SECRET.',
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
    note: 'IMAP over TLS with an app password saved in this folder\'s secrets as MAIL_PASSWORD. Replies are saved as drafts for you to send. A sender counts as who they say only when your mail server\'s Authentication-Results header (open a message\'s headers to find its name) says DMARC or DKIM passed.',
  },
  calendar: {
    fields: [
      { key: 'url', label: 'Calendar address (CalDAV)', placeholder: 'https://dav.example.com/calendars/you/work/' },
      { key: 'user', label: 'Login', placeholder: 'you@example.com' },
      { key: 'address', label: 'Your calendar address', placeholder: 'you@example.com', optional: true },
      { key: 'days', label: 'Days ahead', placeholder: '14', pattern: '\\d{1,2}', optional: true },
      { key: 'label', label: 'Name', placeholder: 'work calendar', optional: true },
    ],
    note: 'Read with an app password saved in this folder\'s secrets as CALDAV_PASSWORD; tnega never changes the calendar. Events are not requests: they reach a Work only through an admission row in Rules and a written rule.',
  },
}

/** What to do on the platform once a Source is added. */
function setupSteps(kind: string, connected: boolean): string {
  if (kind === 'mail') return 'It connects within a minute and reads new mail from then on. Then say who may ask in Rules (their email addresses).'
  if (kind === 'calendar') return 'It reads the calendar within a minute, then every 5 minutes. To let events start work, add an admission row in Rules and a written rule.'
  if (connected) return `It connects within a minute; the Source's card says so. Then say who may ask in Rules (${kind === 'slack' ? 'Slack user ids, U…' : 'Feishu open ids, ou_…'}).`
  if (kind === 'slack') return 'Set it as the Request URL under Event Subscriptions, and subscribe the bot to app_mention, message.channels, message.groups and message.im. Then say who may ask in Rules (Slack user ids, U…).'
  if (kind === 'feishu') return 'Set it as the Request URL under Events and callbacks, and add the event im.message.receive_v1. Then say who may ask in Rules (Feishu open ids, ou_…).'
  return 'Send issue comments, issues, pull requests, reviews and review comments, check runs and check suites. Then say who may ask in Rules.'
}

/**
 * Sources (super-agent design, "Sources"): where tnega listens. A Source
 * only starts work when someone allowed asks there, or a rule allows it.
 */
export function DeskSources({ data }: { data: DeskData }) {
  const { sources, policy } = data.snapshot
  const kinds = addableKinds(data.snapshot.kinds)
  const [adding, setAdding] = useState<string | undefined>()
  const [values, setValues] = useState<Record<string, string>>({})
  const [secret, setSecret] = useState('')
  const [connected, setConnected] = useState(false)
  const [added, setAdded] = useState<{ source: DeskSource; secret?: string } | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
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
    setConnected(false)
  }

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
    <div className="desk-page wide">
      <div className="desk-head">
        <div>
          <h1 className="desk-title">Sources</h1>
          <p className="desk-lede">Where tnega listens. It only starts work when someone you allow asks there, or when one of your rules allows it.</p>
        </div>
        {!adding && owner && <button type="button" className="desk-btn" onClick={() => open(kinds[0]?.kind)}>Add a source</button>}
      </div>
      {error && <div className="desk-notice err" role="alert"><div className="grow"><span>{error}</span></div></div>}

      {added && (
        <div className="desk-notice ok" role="status">
          <div className="grow">
            <strong>{connectionOf(added.source) ? `Added ${added.source.name}.` : `Added ${added.source.name}. Point ${KIND_TITLE[added.source.kind] ?? added.source.kind} here:`}</strong>
            {added.source.hookPath && !connectionOf(added.source) && <span className="desk-secret">{origin}{added.source.hookPath}</span>}
            {added.secret && !connectionOf(added.source) && <><span>with this secret. It is shown once:</span><span className="desk-secret">{added.secret}</span></>}
            <span className="meta">{setupSteps(added.source.kind, connectionOf(added.source) !== undefined)}</span>
          </div>
          <button type="button" className="desk-btn small" onClick={() => setAdded(undefined)}>Done</button>
        </div>
      )}

      {adding && form && (
        <form className="desk-card desk-form" onSubmit={event => { event.preventDefault(); void add(adding) }}>
          <div className="desk-head" style={{ alignItems: 'center' }}>
            <div className="desk-h2">Add a source</div>
            {kinds.length > 1 && (
              <div className="desk-seg" role="radiogroup" aria-label="Kind of source">
                {kinds.map(kind => (
                  <button key={kind.kind} type="button" role="radio" aria-checked={adding === kind.kind} onClick={() => open(kind.kind)}>{kind.title}</button>
                ))}
              </div>
            )}
          </div>
          {CONNECTIONS[adding] && (
            <div className="desk-seg" role="radiogroup" aria-label="How it hears">
              <button type="button" role="radio" aria-checked={!connected} onClick={() => setConnected(false)}>Webhooks</button>
              <button type="button" role="radio" aria-checked={connected} onClick={() => setConnected(true)}>{CONNECTIONS[adding].label}</button>
            </div>
          )}
          <div className="desk-form-grid">
            {form.fields.filter(field => !(holding && field.webhookOnly)).map(field => (
              <label key={field.key}>{field.label}{field.optional ? ' (optional)' : ''}
                <input className="desk-field" value={values[field.key] ?? ''} placeholder={field.placeholder} required={!field.optional}
                  {...(field.secret ? { type: 'password', autoComplete: 'off' } : {})}
                  {...(field.pattern ? { pattern: field.pattern } : {})}
                  onChange={event => { const value = event.target.value; setValues(current => ({ ...current, [field.key]: value })) }} />
              </label>
            ))}
            {form.secret && !holding && (
              <label>{form.secret}
                <input className="desk-field" type="password" autoComplete="off" value={secret} required onChange={event => setSecret(event.target.value)} />
              </label>
            )}
          </div>
          <p className="meta">{holding ? CONNECTIONS[adding]?.note : form.note}</p>
          <div className="desk-actions">
            <button type="submit" className="desk-btn primary" disabled={busy}>Add</button>
            <button type="button" className="desk-btn quiet" onClick={() => open(undefined)}>Cancel</button>
          </div>
        </form>
      )}

      {sources.length === 0 && !adding && <p className="desk-empty">No sources yet. Add {kinds.map(kind => kind.title).join(' or ')} to start.</p>}
      <div className="desk-grid">
        {sources.map(source => {
          const part = policy.body.sources[source.id]
          const allowed = part?.allowed ?? []
          return (
            <div key={source.id} className="desk-card desk-source">
              <div className="desk-source-head">
                <span className="name">{KIND_TITLE[source.kind] ?? source.kind}</span>
                <span className="mono">{source.name}</span>
                {!source.enabled && <span className="desk-pill">Paused</span>}
              </div>
              <div className="desk-listen">{listensTo(source).map(entry => <span key={entry}>{entry}</span>)}</div>
              <div className="meta">{allowed.length === 0 ? 'Nobody may ask yet: add people in Rules.' : `Who can ask: ${allowed.join(', ')}`}{part?.bots.length ? ` · bots: ${part.bots.join(', ')}` : ''}</div>
              {connectionOf(source)
                ? <div className="meta">Over {connectionOf(source)}</div>
                : source.hookPath && <div className="meta">Webhook <span className="mono desk-wrap">{origin}{source.hookPath}</span></div>}
              <div className="desk-actions">
                <a className="desk-btn" href="#desk/rules">Who can ask</a>
                {owner && (
                  <button type="button" className="desk-btn quiet" disabled={busy} onClick={() => void run(async () => { await api.deskSetSource(source.id, { enabled: !source.enabled }) })}>
                    {source.enabled ? 'Pause' : 'Listen again'}
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
