import { describe, expect, it } from 'vitest'
import { Context } from '@tnega/core'
import type { SignalInput, SourceRecord } from '@virga/desk'
import { anyHost, sources } from '@virga/sources'
import { composeDraft, mailConfig, mailSignals, newText, sourceMail, verifiedSender, type MailConnect, type MailConnection, type StoredMessage } from '../src/index.js'

const CREATED = Date.parse('2026-12-10T00:00:00Z')
const config = { host: 'imap.example.com', user: 'desk@example.com', address: 'desk@example.com', authServId: 'mx.example.com' }
const source: SourceRecord = { id: 'src-m', deskId: 'd', kind: 'mail', name: 'desk@example.com', enabled: true, state: {}, createdAt: CREATED, config: mailConfig(config) }

function raw(lines: readonly string[], body = 'Could you renew the staging cert?\r\n\r\nOn Mon, Dana wrote:\r\n> old words'): Uint8Array {
  return Buffer.from([...lines, 'Content-Type: text/plain; charset=utf-8', '', body].join('\r\n'))
}

const PASS = 'Authentication-Results: mx.example.com; dkim=pass header.d=acme.com; spf=pass; dmarc=pass header.from=acme.com'
const dana = (extra: readonly string[] = [], auth = PASS): string[] => [
  auth,
  'From: Dana Lee <dana@acme.com>',
  'To: desk@example.com',
  'Cc: Sam <sam@acme.com>',
  'Subject: Re: Staging cert',
  'Message-ID: <m2@acme.com>',
  'In-Reply-To: <m1@acme.com>',
  'References: <m1@acme.com>',
  'Date: Thu, 10 Dec 2026 09:00:00 +0000',
  ...extra,
]

const stored = (uid: number, lines: readonly string[], at = CREATED + 1000): StoredMessage => ({ uid, at, raw: raw(lines) })

describe('mail config', () => {
  it('fills the defaults and refuses what is not a mailbox', () => {
    expect(mailConfig(config)).toEqual({ ...config, port: 993, mailbox: 'INBOX', drafts: 'Drafts' })
    expect(() => mailConfig({ ...config, address: 'nope' })).toThrow(/address/)
    expect(() => mailConfig({ ...config, authServId: '' })).toThrow(/Authentication-Results/)
    expect(() => mailConfig({ ...config, mailbox: 'IN\r\nBOX' })).toThrow(/folder/)
    expect(() => mailConfig({ ...config, port: 70000 })).toThrow(/port/)
  })

  it('keeps the IMAP host off the server\'s own network unless the operator allows it', async () => {
    const ctx = new Context()
    await ctx.plugin(sources)
    let connected = 0
    const connect: MailConnect = async () => { connected++; throw new Error('not reached') }
    await ctx.plugin(sourceMail, { password: async () => 'app-password', connect, hostCheck: async (host: string) => { if (host === 'rebound.example.com') throw new Error(`${host} points at the server's own network`) } })
    const kind = ctx.get('sources').kind('mail')
    expect(() => kind?.validate({ ...config, host: '169.254.169.254' })).toThrow(/own network/)
    expect(() => kind?.validate({ ...config, host: 'localhost' })).toThrow(/own network/)
    // A name that pointed elsewhere when it was added is checked again before each connection.
    const rebound = { ...source, config: mailConfig({ ...config, host: 'rebound.example.com' }) }
    await expect(kind?.listen?.(rebound, async () => {}, new AbortController().signal)).rejects.toThrow(/own network/)
    expect(connected).toBe(0)
    const open = new Context()
    await open.plugin(sources)
    await open.plugin(sourceMail, { password: async () => 'app-password', connect, allowPrivateHosts: true })
    expect(open.get('sources').kind('mail')?.validate({ ...config, host: '10.0.0.5' })).toMatchObject({ host: '10.0.0.5' })
  })
})

describe('who sent it', () => {
  const header = (line: string) => [{ key: 'authentication-results', line }]
  it('trusts only the receiving server\'s own header', () => {
    expect(verifiedSender(header(PASS), 'mx.example.com', 'dana@acme.com')).toBe(true)
    expect(verifiedSender(header('Authentication-Results: mx2.mx.example.com; dkim=pass header.d=acme.com'), 'mx.example.com', 'dana@acme.com')).toBe(true)
    // Signed by someone else's domain, or by another server.
    expect(verifiedSender(header('Authentication-Results: mx.example.com; dkim=pass header.d=evil.com; dmarc=fail'), 'mx.example.com', 'dana@acme.com')).toBe(false)
    expect(verifiedSender(header('Authentication-Results: evil.com; dmarc=pass header.from=acme.com'), 'mx.example.com', 'dana@acme.com')).toBe(false)
    // DMARC passed for some domain, but which one is not said.
    expect(verifiedSender(header('Authentication-Results: mx.example.com; dmarc=pass'), 'mx.example.com', 'dana@acme.com')).toBe(false)
    // A forged header below the server's own is never read.
    expect(verifiedSender([
      { key: 'authentication-results', line: 'Authentication-Results: mx.example.com; dmarc=fail header.from=acme.com' },
      { key: 'authentication-results', line: PASS },
    ], 'mx.example.com', 'dana@acme.com')).toBe(false)
  })
})

describe('mail signals', () => {
  it('makes a Signal on the thread, with the new words only', async () => {
    const [signal] = await mailSignals(source, stored(1, dana()))
    expect(signal).toMatchObject({
      externalId: 'message:<m2@acme.com>',
      actor: { id: 'dana@acme.com', name: 'Dana Lee', bot: false },
      addressed: 'direct',
      event: 'comment',
      body: { text: 'Subject: Re: Staging cert\n\nCould you renew the staging cert?' },
      topics: [{ externalKey: 'thread/<m1@acme.com>', title: 'Staging cert', replyPath: { sourceId: 'src-m', address: { root: '<m1@acme.com>', subject: 'Staging cert', to: ['dana@acme.com'], cc: ['sam@acme.com'], inReplyTo: '<m2@acme.com>', references: ['<m1@acme.com>', '<m2@acme.com>'] } } }],
    })
  })

  it('never takes an unverified sender for who they say', async () => {
    const [signal] = await mailSignals(source, stored(1, dana([], 'Authentication-Results: mx.example.com; dmarc=fail header.from=acme.com')))
    expect(signal?.actor).toEqual({ id: 'unverified:dana@acme.com', name: 'Dana Lee (unverified)', bot: false })
  })

  it('drops its own mail and marks automatic mail as a bot\'s', async () => {
    expect(await mailSignals(source, stored(1, ['From: desk@example.com', 'To: dana@acme.com', 'Subject: x', 'Message-ID: <own@example.com>']))).toEqual([])
    const [list] = await mailSignals(source, stored(2, dana(['List-Id: <ops.acme.com>'])))
    expect(list?.actor.bot).toBe(true)
    const [auto] = await mailSignals(source, stored(3, dana(['Auto-Submitted: auto-replied'])))
    expect(auto?.actor.bot).toBe(true)
  })

  it('tells replies with no Message-ID apart', async () => {
    const bare = (body: string) => ({ uid: 1, at: CREATED + 1, raw: raw(dana().filter(line => !line.startsWith('Message-ID')), body) })
    const [a] = await mailSignals(source, bare('first'))
    const [b] = await mailSignals(source, bare('second'))
    expect(a?.externalId).not.toBe(b?.externalId)
    expect(a?.topics[0]?.externalKey).toBe(b?.topics[0]?.externalKey)
  })

  it('cuts quoted text', () => {
    expect(newText('Yes please.\n\n在 2026年12月10日，Dana 写道：\n> 旧的')).toBe('Yes please.')
    expect(newText('a\n> b\nc')).toBe('a\nc')
  })
})

describe('drafts', () => {
  it('writes a reply on the thread, from the mailbox, with no header injection', () => {
    const draft = composeDraft(mailConfig(config), { root: '<m1@acme.com>', subject: 'Cert\r\nBcc: evil@x.com', to: ['dana@acme.com'], cc: ['sam@acme.com'], inReplyTo: '<m2@acme.com>', references: ['<m1@acme.com>', '<m2@acme.com>'] }, '已续期。\nDone.', CREATED, 'id1')
    const text = Buffer.from(draft.raw).toString('utf8')
    expect(draft.messageId).toBe('<id1@example.com>')
    expect(text).toContain('From: desk@example.com\r\nTo: dana@acme.com\r\nCc: sam@acme.com\r\n')
    expect(text).toContain('In-Reply-To: <m2@acme.com>\r\nReferences: <m1@acme.com> <m2@acme.com>\r\n')
    expect(text).not.toMatch(/^Bcc:/mu)
    expect(text).toContain(`\r\n\r\n${Buffer.from('已续期。\r\nDone.').toString('base64')}`)
  })

  it('folds long headers', () => {
    const references = Array.from({ length: 40 }, (_, i) => `<message-${i}@acme.com>`)
    const draft = composeDraft(mailConfig(config), { root: '<message-0@acme.com>', subject: '季度复盘'.repeat(20), to: ['dana@acme.com'], cc: [], references }, 'x', CREATED, 'id2')
    const head = Buffer.from(draft.raw).toString('utf8').split('\r\n\r\n')[0] ?? ''
    expect(head.split('\r\n').every(line => line.length <= 998)).toBe(true)
    expect(head.split('\r\n').filter(line => line.startsWith(' ')).length).toBeGreaterThan(5)
    expect(head).toMatch(/^Subject: =\?UTF-8\?B\?/mu)
  })
})

/** A mailbox in memory: `deliver` adds mail and tells the listener, like IMAP IDLE. */
function mailbox() {
  const messages: StoredMessage[] = []
  const appended: { folder: string; raw: string; flags: readonly string[] }[] = []
  const listeners: (() => void)[] = []
  let close: (reason: string) => void = () => undefined
  const connect: MailConnect = async (_server, password) => {
    if (password !== 'app-password') throw new Error('login failed')
    const closed = new Promise<string>(resolve => { close = resolve })
    const connection: MailConnection = {
      since: async since => messages.filter(message => message.at >= since.getTime() - 86_400_000),
      after: async (uid, limit) => messages.filter(message => message.uid > uid).slice(0, limit),
      onNew: callback => { listeners.push(callback) },
      closed,
      append: async (folder, data, flags) => { appended.push({ folder, raw: Buffer.from(data).toString('utf8'), flags }) },
      close: async () => close('closed here'),
    }
    return connection
  }
  return {
    connect, appended, messages,
    deliver(message: StoredMessage) {
      messages.push(message)
      for (const listener of listeners) listener()
    },
    drop: () => close('server went away'),
  }
}

async function kind(box: ReturnType<typeof mailbox>) {
  const ctx = new Context()
  await ctx.plugin(sources)
  await ctx.plugin(sourceMail, { password: async () => 'app-password', connect: box.connect, now: () => CREATED + 60_000, hostCheck: anyHost })
  const found = ctx.get('sources').kind('mail')
  if (!found?.listen) throw new Error('no mail kind')
  return found
}

describe('listening', () => {
  it('reads what it missed since the Source was added, then new mail, and drafts replies', async () => {
    const box = mailbox()
    box.messages.push(stored(1, [...dana(), 'X-Old: yes'].map(line => line.replace('<m2@acme.com>', '<old@acme.com>')), CREATED - 1000))
    box.messages.push(stored(2, dana()))
    const mail = await kind(box)
    const heard: SignalInput[] = []
    const stop = new AbortController()
    const listening = mail.listen?.(source, async signals => { heard.push(...signals) }, stop.signal)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(heard.map(signal => signal.externalId)).toEqual(['message:<m2@acme.com>'])
    box.deliver(stored(3, dana().map(line => line.replace('<m2@acme.com>', '<m3@acme.com>'))))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(heard.map(signal => signal.externalId)).toEqual(['message:<m2@acme.com>', 'message:<m3@acme.com>'])
    stop.abort()
    await listening

    const path = heard[1]?.topics[0]?.replyPath
    if (!path) throw new Error('no reply path')
    expect(await mail.send(source, path, { text: 'On it', purpose: 'ack' })).toEqual({ status: 'sent' })
    expect(box.appended).toEqual([])
    const sent = await mail.send(source, path, { text: 'Renewed.', purpose: 'result' })
    expect(sent).toMatchObject({ status: 'sent', externalId: expect.stringMatching(/@example\.com>$/u) })
    expect(box.appended).toEqual([expect.objectContaining({ folder: 'Drafts', flags: ['\\Draft', '\\Seen'], raw: expect.stringContaining('In-Reply-To: <m3@acme.com>') })])
    expect(await mail.send(source, { sourceId: 'src-m', address: { channel: 'C1' } }, { text: 'x', purpose: 'result' })).toMatchObject({ status: 'gone' })
  })

  it('ends when the server drops the connection, and fails when a message cannot be stored', async () => {
    const box = mailbox()
    const mail = await kind(box)
    const stop = new AbortController()
    const listening = mail.listen?.(source, async () => undefined, stop.signal)
    await new Promise(resolve => setTimeout(resolve, 10))
    box.drop()
    await expect(listening).resolves.toBeUndefined()

    const failing = mail.listen?.(source, async () => { throw new Error('store down') }, stop.signal)
    await new Promise(resolve => setTimeout(resolve, 10))
    box.deliver(stored(5, dana()))
    await expect(failing).rejects.toThrow(/store down/)
  })
})
