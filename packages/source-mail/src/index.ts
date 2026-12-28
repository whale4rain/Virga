import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@tnega/core'
import type { ReplyPath, SignalInput, SourceRecord, TopicRef } from '@virga/desk'
import type { OutgoingMessage, SendResult, SignalSink, SourceKind } from '@virga/sources'
import { anyHost, localName, publicHostCheck, type HostCheck } from '@virga/sources'
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser'
import { imapConnect, type MailConnect, type MailConnection, type StoredMessage } from './imap.js'

export { imapConnect, type MailConnect, type MailConnection, type MailServer, type StoredMessage } from './imap.js'

/**
 * The mail Source kind, on any IMAP server. One Source is one mailbox the
 * Desk reads: it holds an IMAP connection (IDLE), and each new message
 * becomes a Signal on its thread (the Topic). Nothing is ever sent: a reply
 * is saved as a draft in the account's Drafts folder, for the person to read,
 * change and send from their own mail app.
 *
 * Anyone can write any From line, so a sender counts as who they say only
 * when the receiving server's own Authentication-Results header (named by
 * `authServId`) says DMARC, or DKIM for the From domain, passed. Otherwise
 * the actor is `unverified:<address>`, which no Policy lists.
 */

export type MailSourceConfig = {
  /** The IMAP server; TLS on `port` (993 by default), never plain text. */
  host: string
  port: number
  /** The IMAP login. */
  user: string
  /** The mailbox's own address: mail from it is dropped, and drafts are from it. */
  address: string
  /** The folder read; `INBOX` by default. */
  mailbox: string
  /** Where reply drafts go; `Drafts` by default. */
  drafts: string
  /**
   * The receiving server's id in its Authentication-Results headers
   * (`mx.google.com`, `messagingengine.com`); a header from a subdomain of it counts too.
   */
  authServId: string
  label?: string
}

export interface SourceMailOptions {
  /** The IMAP password (an app password); the composition layer reads it from the secret store. */
  password(source: SourceRecord): Promise<string | undefined>
  /** Opens an IMAP connection; tests pass their own. */
  connect?: MailConnect
  now?: () => number
  /** Lets the IMAP host be on the server's own network (`VIRGA_ALLOW_PRIVATE_HOSTS=1`). */
  allowPrivateHosts?: boolean
  /** Checks the IMAP host before each connection; tests pass their own. */
  hostCheck?: HostCheck
}

export const MAIL_KIND = 'mail'
/** How far back a new connection looks for mail it may have missed, never before the Source was added. */
export const MAIL_CATCH_UP_MS = 2 * 24 * 60 * 60_000
/** At most this many messages are read at a time. */
export const MAIL_BATCH = 200
/** How often the mailbox is looked at even when IDLE says nothing. */
export const MAIL_POLL_MS = 5 * 60_000
/** A message's text is cut at this many characters. */
export const MAIL_TEXT_MAX = 8000

type Obj = Record<string, unknown>

function obj(value: unknown): Obj | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function str(o: Obj | undefined, key: string): string | undefined {
  const value = o?.[key]
  return typeof value === 'string' ? value : undefined
}

const ADDRESS = /^[^\s@<>()",;:]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/u
const HOST = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/u
const FOLDER = /^[^\r\n\0*%]{1,200}$/u

export function mailConfig(value: unknown): MailSourceConfig {
  const input = obj(value)
  const host = str(input, 'host')?.trim().toLowerCase()
  if (!host || !HOST.test(host)) throw new TypeError('host must be the IMAP server\'s name')
  const rawPort = input?.port
  const port = rawPort === undefined || rawPort === '' ? 993 : Number(rawPort)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('port must be a port number (993 for IMAP over TLS)')
  const user = str(input, 'user')?.trim()
  if (!user || user.length > 200 || /[\r\n]/u.test(user)) throw new TypeError('user must be the IMAP login')
  const address = str(input, 'address')?.trim().toLowerCase()
  if (!address || !ADDRESS.test(address)) throw new TypeError('address must be the mailbox\'s own email address')
  const mailbox = str(input, 'mailbox')?.trim() || 'INBOX'
  const drafts = str(input, 'drafts')?.trim() || 'Drafts'
  if (!FOLDER.test(mailbox) || !FOLDER.test(drafts)) throw new TypeError('mailbox and drafts must be folder names')
  const authServId = str(input, 'authServId')?.trim().toLowerCase()
  if (!authServId || !HOST.test(authServId)) throw new TypeError('authServId must be your mail server\'s name in its Authentication-Results headers (mx.google.com, messagingengine.com)')
  const label = str(input, 'label')?.trim()
  if (label !== undefined && label.length > 80) throw new TypeError('label is at most 80 characters')
  return { host, port, user, address, mailbox, drafts, authServId, ...(label ? { label } : {}) }
}

function addresses(field: AddressObject | AddressObject[] | undefined): string[] {
  const list = field === undefined ? [] : Array.isArray(field) ? field : [field]
  const out: string[] = []
  for (const group of list) {
    for (const entry of group.value) {
      const address = entry.address?.trim().toLowerCase()
      if (address && ADDRESS.test(address) && !out.includes(address)) out.push(address)
      for (const member of entry.group ?? []) {
        const inner = member.address?.trim().toLowerCase()
        if (inner && ADDRESS.test(inner) && !out.includes(inner)) out.push(inner)
      }
    }
  }
  return out
}

function domainOf(address: string): string {
  return address.slice(address.lastIndexOf('@') + 1)
}

/** `a.example.com` is aligned with `example.com` (relaxed alignment). */
function aligned(domain: string, other: string): boolean {
  return domain === other || domain.endsWith(`.${other}`) || other.endsWith(`.${domain}`)
}

/**
 * Whether the receiving server vouched for the From address: the topmost
 * Authentication-Results header whose authserv-id is `authServId` (or under
 * it) says `dmarc=pass`, or `dkim=pass` for a domain aligned with From's.
 * The receiving server adds its header above everything the sender wrote,
 * so a forged one further down is never read. Exported for tests.
 */
export function verifiedSender(headerLines: readonly { key: string; line: string }[], authServId: string, from: string): boolean {
  const fromDomain = domainOf(from)
  for (const header of headerLines) {
    if (header.key.toLowerCase() !== 'authentication-results') continue
    const value = header.line.slice(header.line.indexOf(':') + 1).replace(/\r?\n[ \t]+/gu, ' ').trim()
    const [idPart = '', ...results] = value.split(';')
    const id = idPart.trim().split(/\s+/u)[0]?.toLowerCase() ?? ''
    if (id !== authServId && !id.endsWith(`.${authServId}`)) continue
    for (const result of results.map(entry => entry.trim().toLowerCase())) {
      if (/^dmarc=pass\b/u.test(result)) {
        const header = /header\.from=([^\s;]+)/u.exec(result)?.[1]
        if (header && aligned(fromDomain, header)) return true
      }
      if (/^dkim=pass\b/u.test(result)) {
        const signer = /header\.d=([^\s;]+)/u.exec(result)?.[1] ?? /header\.i=[^\s;@]*@([^\s;]+)/u.exec(result)?.[1]
        if (signer && aligned(fromDomain, signer)) return true
      }
    }
    // Only the receiving server's own (topmost) header is read.
    return false
  }
  return false
}

/** The new words of a reply: quoted lines and the quoted message under "On … wrote:" are dropped. */
export function newText(text: string): string {
  const out: string[] = []
  for (const line of text.replace(/\r\n/gu, '\n').split('\n')) {
    if (/^(On .{3,200} wrote:|在.{3,200}写道[:：]|-{2,}\s*Original Message\s*-{2,}|_{5,})\s*$/iu.test(line.trim())) break
    if (line.startsWith('>')) continue
    out.push(line)
  }
  return out.join('\n').trim()
}

function bare(subject: string): string {
  return subject.replace(/^((re|fw|fwd|aw|回复|答复|转发)\s*[:：]\s*)+/iu, '').trim()
}

function messageIds(value: string | string[] | undefined): string[] {
  const list = value === undefined ? [] : Array.isArray(value) ? value : value.split(/\s+/u)
  return list.map(entry => entry.trim()).filter(entry => /^<[^<>\s]{1,250}>$/u.test(entry))
}

/** A header's first value as written (mailparser turns some, such as List-Id, into objects). */
function header(parsed: ParsedMail, name: string): string | undefined {
  const line = parsed.headerLines.find(entry => entry.key.toLowerCase() === name)?.line
  return line === undefined ? undefined : line.slice(line.indexOf(':') + 1).trim()
}

/** Mail no person wrote: auto-replies, mailing lists, bulk mail. */
function automatic(parsed: ParsedMail): boolean {
  const submitted = header(parsed, 'auto-submitted')?.toLowerCase()
  const precedence = header(parsed, 'precedence')?.toLowerCase()
  return (submitted !== undefined && submitted !== 'no') || precedence === 'bulk' || precedence === 'list' || precedence === 'junk' || header(parsed, 'list-id') !== undefined
}

/** What a reply to a message needs: who, the subject, and the thread's ids. The kind's own shape. */
export interface MailAddress {
  root: string
  subject: string
  to: string[]
  cc: string[]
  inReplyTo?: string
  references: string[]
}

/**
 * The Signals one stored message makes, before the Gate: none for the
 * mailbox's own mail. Exported for tests.
 */
export async function mailSignals(source: SourceRecord, message: StoredMessage): Promise<SignalInput[]> {
  const config = mailConfig(source.config)
  const parsed = await simpleParser(Buffer.from(message.raw), { skipHtmlToText: false, skipImageLinks: true, skipTextLinks: true })
  const from = addresses(parsed.from)[0]
  if (!from || from === config.address) return []
  const to = addresses(parsed.to)
  const cc = addresses(parsed.cc)
  const replyTo = addresses(parsed.replyTo)
  const messageId = messageIds(parsed.messageId)[0]
  const references = messageIds(parsed.references)
  const inReplyTo = messageIds(parsed.inReplyTo)[0]
  const root = references[0] ?? inReplyTo ?? messageId ?? `<${createHash('sha256').update(message.raw).digest('hex').slice(0, 32)}@desk>`
  const subject = (parsed.subject ?? '').replace(/[\r\n]+/gu, ' ').trim()
  const verified = verifiedSender(parsed.headerLines, config.authServId, from)
  const name = parsed.from?.value[0]?.name?.trim()
  const body = newText(parsed.text ?? '').slice(0, MAIL_TEXT_MAX)
  const others = [...to, ...cc].filter(address => address !== config.address && address !== from)
  const address: MailAddress = {
    root,
    subject: bare(subject),
    to: replyTo.length ? replyTo : [from],
    cc: others,
    ...(messageId ? { inReplyTo: messageId } : {}),
    references: [...references.filter(id => id !== messageId), ...(messageId ? [messageId] : [])].slice(-20),
  }
  const replyPath: ReplyPath = { sourceId: source.id, address: { ...address } }
  const topic: TopicRef = { externalKey: `thread/${root}`, title: address.subject || '(no subject)', replyPath }
  const addressed = to.includes(config.address) ? 'direct' as const : cc.includes(config.address) ? 'mention' as const : undefined
  return [{
    // With no Message-ID, the message's own bytes tell it apart from others on the thread.
    externalId: `message:${messageId ?? `<${createHash('sha256').update(message.raw).digest('hex').slice(0, 32)}@desk>`}`,
    at: message.at,
    // An unverified sender is never who they say: no Policy lists `unverified:`.
    actor: { id: verified ? from : `unverified:${from}`, ...(name ? { name: verified ? name : `${name} (unverified)` } : {}), bot: automatic(parsed) },
    ...(addressed ? { addressed } : {}),
    event: references.length || inReplyTo ? 'comment' : 'opened',
    body: { text: subject ? `Subject: ${subject}\n\n${body}` : body },
    topics: [topic],
    meta: { verified, ...(messageId ? { messageId } : {}) },
  }]
}

/** The reply path's address, checked: it came from this Source, but is read back from storage. */
function mailAddress(value: Readonly<Record<string, unknown>>): MailAddress | undefined {
  const list = (key: string): string[] | undefined => {
    const entry = value[key]
    if (!Array.isArray(entry)) return undefined
    const out = entry.filter((item): item is string => typeof item === 'string')
    return out.length === entry.length ? out : undefined
  }
  const root = value.root
  const subject = value.subject
  const to = list('to')
  const cc = list('cc')
  const references = list('references')
  const inReplyTo = value.inReplyTo
  if (typeof root !== 'string' || typeof subject !== 'string' || !to || !cc || !references) return undefined
  if (!to.every(entry => ADDRESS.test(entry)) || !cc.every(entry => ADDRESS.test(entry))) return undefined
  const ids = [root, ...references, ...(typeof inReplyTo === 'string' ? [inReplyTo] : [])]
  if (!ids.every(id => /^<[^<>\s]{1,250}>$/u.test(id))) return undefined
  return { root, subject: subject.replace(/[\r\n]+/gu, ' '), to, cc, ...(typeof inReplyTo === 'string' ? { inReplyTo } : {}), references }
}

/** A header's words over several lines, so no line passes 78 characters where it can help (RFC 5322 §2.2.3). */
function folded(name: string, words: readonly string[]): string {
  const lines: string[] = []
  let line = `${name}:`
  for (const word of words) {
    if (line.length + 1 + word.length > 78 && line !== `${name}:`) {
      lines.push(line)
      line = ''
    }
    line += ` ${word}`
  }
  lines.push(line)
  return lines.join('\r\n')
}

/** RFC 2047 for a header with anything beyond printable ASCII, in encoded-words of at most 75 characters. */
function encodedWords(text: string): string[] {
  const plain = [...text].every(char => {
    const code = char.codePointAt(0) ?? 0
    return code >= 0x20 && code <= 0x7e
  })
  if (plain) return text.split(' ').filter(word => word.length > 0)
  // 45 bytes of UTF-8 make 60 characters of base64; whole characters only.
  const words: string[] = []
  let chunk = ''
  for (const char of text) {
    if (Buffer.byteLength(chunk + char, 'utf8') > 45) {
      words.push(chunk)
      chunk = ''
    }
    chunk += char
  }
  if (chunk) words.push(chunk)
  return words.map(word => `=?UTF-8?B?${Buffer.from(word, 'utf8').toString('base64')}?=`)
}

/** A reply as a draft (RFC 5322, UTF-8 text in base64). Exported for tests. */
export function composeDraft(config: MailSourceConfig, address: MailAddress, text: string, now: number, id: string = randomUUID()): { messageId: string; raw: Uint8Array } {
  const messageId = `<${id}@${domainOf(config.address)}>`
  const subject = address.subject ? `Re: ${address.subject}` : 'Re:'
  const body = Buffer.from(text.replace(/\r?\n/gu, '\r\n'), 'utf8').toString('base64').replace(/.{76}/gu, '$&\r\n')
  const lines = [
    `From: ${config.address}`,
    `To: ${address.to.join(', ')}`,
    ...(address.cc.length ? [`Cc: ${address.cc.join(', ')}`] : []),
    folded('Subject', encodedWords(subject)),
    `Date: ${new Date(now).toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: ${messageId}`,
    ...(address.inReplyTo ? [`In-Reply-To: ${address.inReplyTo}`] : []),
    folded('References', [address.root, ...address.references.filter(entry => entry !== address.root)]),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
    '',
  ]
  return { messageId, raw: Buffer.from(lines.join('\r\n'), 'utf8') }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>(resolve => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
  })
}

function mailKind(options: SourceMailOptions): SourceKind {
  const connect = options.connect ?? imapConnect
  const now = options.now ?? Date.now
  const allowPrivate = options.allowPrivateHosts === true
  const hostCheck = options.hostCheck ?? (allowPrivate ? anyHost : publicHostCheck())
  const validate = (value: unknown): MailSourceConfig => {
    const config = mailConfig(value)
    if (!allowPrivate && localName(config.host)) throw new TypeError('host must be a mail server on the internet, not on the server\'s own network')
    return config
  }
  const open = async (source: SourceRecord): Promise<MailConnection> => {
    const config = validate(source.config)
    const password = await options.password(source)
    if (!password) throw new Error('no mail password is saved for this Desk (MAIL_PASSWORD)')
    // Checked at each connection, since what a name points at can change after the Source is added.
    await hostCheck(config.host)
    return await connect({ host: config.host, port: config.port, user: config.user, mailbox: config.mailbox }, password)
  }
  return {
    kind: MAIL_KIND,
    title: 'Mail',
    webhooks: false,
    validate,
    name: value => {
      const config = mailConfig(value)
      return config.label ?? config.address
    },
    listens: () => true,
    async listen(source: SourceRecord, sink: SignalSink, signal: AbortSignal): Promise<void> {
      const connection = await open(source)
      const onAbort = () => void connection.close()
      signal.addEventListener('abort', onAbort, { once: true })
      let last = 0
      let failed: string | undefined
      const take = async (messages: readonly StoredMessage[]) => {
        const signals: SignalInput[] = []
        for (const message of messages) {
          last = Math.max(last, message.uid)
          // Mail from before the Source was added is not a request to it.
          if (message.at < source.createdAt) continue
          signals.push(...await mailSignals(source, message))
        }
        if (signals.length) await sink(signals)
      }
      let queue = Promise.resolve()
      const look = () => {
        queue = queue.then(async () => {
          // A full batch may mean more: read on until the mailbox is caught up.
          for (;;) {
            const batch = await connection.after(last, MAIL_BATCH)
            await take(batch)
            if (batch.length < MAIL_BATCH || signal.aborted) break
          }
        }).catch((error: unknown) => {
          // Not stored: the next connection reads it again (each message is a Signal once).
          failed = `mail could not be read or stored: ${error instanceof Error ? error.message : String(error)}`
          void connection.close()
        })
      }
      // Stops the poll when the connection ends, whichever side ends it.
      const done = new AbortController()
      const stop = () => done.abort()
      signal.addEventListener('abort', stop, { once: true })
      try {
        await take(await connection.since(new Date(Math.max(source.createdAt, now() - MAIL_CATCH_UP_MS)), MAIL_BATCH))
        connection.onNew(look)
        void (async () => {
          while (!done.signal.aborted) {
            await sleep(MAIL_POLL_MS, done.signal)
            if (!done.signal.aborted) look()
          }
        })()
        await Promise.race([connection.closed, new Promise<void>(resolve => done.signal.addEventListener('abort', () => resolve(), { once: true }))])
        done.abort()
        await queue
        if (failed && !signal.aborted) throw new Error(failed)
      } finally {
        done.abort()
        signal.removeEventListener('abort', stop)
        signal.removeEventListener('abort', onAbort)
        await connection.close()
      }
    },
    async send(source: SourceRecord, path: ReplyPath, message: OutgoingMessage): Promise<SendResult> {
      // An acknowledgement is not worth a draft; the rest are written for the person to send.
      if (message.purpose === 'ack') return { status: 'sent' }
      const address = mailAddress(path.address)
      if (!address) return { status: 'gone', reason: 'reply path has no mail thread' }
      const config = mailConfig(source.config)
      const draft = composeDraft(config, address, message.text, now())
      const connection = await open(source)
      try {
        await connection.append(config.drafts, draft.raw, ['\\Draft', '\\Seen'])
      } finally {
        await connection.close()
      }
      return { status: 'sent', externalId: draft.messageId }
    },
  }
}

/** Registers the mail kind: `await ctx.plugin(sourceMail, { password })`. */
export const sourceMail = {
  name: 'desk-source-mail',
  inject: ['sources'],
  apply(ctx: Context, options: SourceMailOptions): void {
    ctx.fiber.effect(() => ctx.get('sources').register(mailKind(options)), 'desk-source-mail')
  },
}

export const name = '@virga/source-mail'
