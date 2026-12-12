import { ImapFlow } from 'imapflow'

/** One message as the mailbox holds it. */
export interface StoredMessage {
  uid: number
  /** When the mail server received it. */
  at: number
  /** The whole message (RFC 5322). */
  raw: Uint8Array
}

/**
 * One open IMAP connection on a mailbox: what the mail Source needs of it.
 * The {@link imapConnect} adapter wraps imapflow; tests pass their own.
 */
export interface MailConnection {
  /** Messages received since `since` (whole days, as IMAP searches): the newest `limit`, oldest first. */
  since(since: Date, limit: number): Promise<StoredMessage[]>
  /** Messages with a uid after `uid`: the oldest `limit` of them, oldest first. */
  after(uid: number, limit: number): Promise<StoredMessage[]>
  /** Called when the mailbox has new messages (IMAP IDLE). */
  onNew(callback: () => void): void
  /** Resolves with why the connection ended, from either side. */
  readonly closed: Promise<string>
  /** Stores a message in `folder` with these flags (`\Draft`, `\Seen`). */
  append(folder: string, raw: Uint8Array, flags: readonly string[]): Promise<void>
  close(): Promise<void>
}

export interface MailServer {
  host: string
  port: number
  user: string
  mailbox: string
}

export type MailConnect = (server: MailServer, password: string) => Promise<MailConnection>

const CONNECT_TIMEOUT_MS = 30_000

/** IMAP over TLS (port 993, never plain text) with imapflow. */
export const imapConnect: MailConnect = async (server, password) => {
  const client = new ImapFlow({
    host: server.host,
    port: server.port,
    secure: true,
    auth: { user: server.user, pass: password },
    logger: false,
    connectionTimeout: CONNECT_TIMEOUT_MS,
  })
  let ending = false
  let finish: (reason: string) => void = () => undefined
  const closed = new Promise<string>(resolve => { finish = resolve })
  client.on('close', () => finish('the mail server closed the connection'))
  client.on('error', (error: unknown) => finish(`mail connection error: ${error instanceof Error ? error.message : String(error)}`))
  await client.connect()
  try {
    await client.mailboxOpen(server.mailbox, { readOnly: true })
  } catch (error) {
    // Logged in but no folder: let the session go, or each retry leaves one more open.
    try {
      await client.logout()
    } catch {
      client.close()
    }
    throw error
  }
  const fetchUids = async (uids: readonly number[]): Promise<StoredMessage[]> => {
    if (uids.length === 0) return []
    const out: StoredMessage[] = []
    for await (const message of client.fetch(uids.join(','), { uid: true, internalDate: true, source: true }, { uid: true })) {
      if (!message.source) continue
      const date = message.internalDate instanceof Date ? message.internalDate.getTime() : typeof message.internalDate === 'string' ? Date.parse(message.internalDate) : Date.now()
      out.push({ uid: message.uid, at: Number.isFinite(date) ? date : Date.now(), raw: new Uint8Array(message.source) })
    }
    return out.sort((a, b) => a.uid - b.uid)
  }
  /** `newest`: the last `limit` found (catching up); otherwise the first, so nothing between is skipped. */
  const search = async (query: Parameters<ImapFlow['search']>[0], limit: number, newest: boolean): Promise<StoredMessage[]> => {
    const found = (await client.search(query, { uid: true }) || []).sort((a, b) => a - b)
    return await fetchUids(newest ? found.slice(-limit) : found.slice(0, limit))
  }
  return {
    since: (since, limit) => search({ since }, limit, true),
    after: (uid, limit) => search({ uid: `${uid + 1}:*` }, limit, false).then(list => list.filter(message => message.uid > uid)),
    onNew: callback => { client.on('exists', () => callback()) },
    closed,
    append: async (folder, raw, flags) => {
      await client.append(folder, Buffer.from(raw), [...flags])
    },
    close: async () => {
      if (ending) return
      ending = true
      try {
        await client.logout()
      } catch {
        client.close()
      }
    },
  }
}
