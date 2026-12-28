import { createServer, type IncomingMessage } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@tnega/core'
import type { SignalInput, SourceRecord } from '@virga/desk'
import { sources } from '@virga/sources'
import { calendarConfig, calendarData, eventSignals, parseEvents, sourceCalendar } from '../src/index.js'

const CREATED = Date.parse('2026-12-10T00:00:00Z')
const NOW = Date.parse('2026-12-12T08:00:00Z')

const sourceAt = (url: string): SourceRecord => ({
  id: 'src-c', deskId: 'd', kind: 'calendar', name: 'cal', enabled: true, state: {}, createdAt: CREATED,
  config: calendarConfig({ url, user: 'dana', address: 'dana@acme.com' }, true),
})

const ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:review-1@acme.com',
  'DTSTAMP:20261211T100000Z',
  'LAST-MODIFIED:20261211T100000Z',
  'DTSTART:20261214T090000Z',
  'DTEND:20261214T100000Z',
  'SUMMARY:Quarterly review\\, Q4',
  'LOCATION:Room 2',
  'DESCRIPTION:Bring the numbers.\\nAnd the slides.',
  'ORGANIZER;CN="Boss; Sam":mailto:sam@acme.com',
  'ATTENDEE;CN=Dana;PARTSTAT=NEEDS-ACTION:mailto:dana@acme.com',
  ' ',
  'BEGIN:VALARM',
  'DESCRIPTION:alarm text',
  'END:VALARM',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:old@acme.com',
  'DTSTAMP:20261201T100000Z',
  'DTSTART;VALUE=DATE:20261215',
  'SUMMARY:Old event',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n')

describe('calendar config', () => {
  it('takes an https calendar and refuses a login in the URL', () => {
    expect(calendarConfig({ url: 'https://dav.example.com/cal/dana/work/', user: 'dana' })).toEqual({ url: 'https://dav.example.com/cal/dana/work/', user: 'dana', days: 14 })
    expect(() => calendarConfig({ url: 'http://dav.example.com/', user: 'dana' })).toThrow(/https/)
    expect(() => calendarConfig({ url: 'http://127.0.0.1:8080/', user: 'dana' })).toThrow(/https/)
    expect(() => calendarConfig({ url: 'https://dana:pw@dav.example.com/', user: 'dana' })).toThrow(/login/)
    expect(() => calendarConfig({ url: 'https://dav.example.com/', user: 'dana', days: 365 })).toThrow(/days/)
  })
})

describe('calendar hosts', () => {
  it('keeps the calendar off the server\'s own network unless the operator allows it', async () => {
    const ctx = new Context()
    await ctx.plugin(sources)
    await ctx.plugin(sourceCalendar, { password: async () => 'app-password', fetch: async () => { throw new Error('not reached') }, hostCheck: async (host: string) => { if (host === 'rebound.example.com') throw new Error(`${host} points at the server's own network`) } })
    const kind = ctx.get('sources').kind('calendar')
    expect(() => kind?.validate({ url: 'https://169.254.169.254/cal/', user: 'dana' })).toThrow(/own network/)
    expect(() => kind?.validate({ url: 'https://intranet.local/cal/', user: 'dana' })).toThrow(/own network/)
    expect(() => kind?.validate({ url: 'https://[::ffff:127.0.0.1]/cal/', user: 'dana' })).toThrow(/own network/)
    expect(() => kind?.validate({ url: 'https://0x7f.1/cal/', user: 'dana' })).toThrow(/own network/)
    await expect(kind?.listen?.(sourceAt('https://rebound.example.com/cal/'), async () => {}, new AbortController().signal)).rejects.toThrow(/own network/)
    const open = new Context()
    await open.plugin(sources)
    await open.plugin(sourceCalendar, { password: async () => 'app-password', allowPrivateHosts: true })
    expect(open.get('sources').kind('calendar')?.validate({ url: 'https://10.0.0.5/cal/', user: 'dana' })).toMatchObject({ url: 'https://10.0.0.5/cal/' })
  })
})

describe('events', () => {
  it('reads an event changed since the Source was added, and never addresses tnega', () => {
    const events = parseEvents(ICS)
    expect(events).toHaveLength(2)
    const source = sourceAt('https://dav.example.com/cal/')
    const [signal] = eventSignals(source, events[0] ?? { props: new Map(), attendees: [] })
    expect(signal).toMatchObject({
      externalId: expect.stringMatching(/^event:review-1@acme\.com:[0-9a-f]{16}$/u),
      actor: { id: 'sam@acme.com', name: 'Boss; Sam', bot: false },
      event: 'opened',
      topics: [{ externalKey: 'event/review-1@acme.com', title: 'Quarterly review, Q4 (2026-12-14 09:00 UTC)' }],
    })
    expect(signal?.addressed).toBeUndefined()
    expect(signal?.body.text).toBe([
      'Event: Quarterly review, Q4',
      'When: 2026-12-14 09:00 UTC to 2026-12-14 10:00 UTC',
      'Where: Room 2',
      'Organizer: Boss; Sam <sam@acme.com>',
      'Attendees: 1',
      'You are invited and have not answered.',
      '',
      'Bring the numbers.\nAnd the slides.',
    ].join('\n'))
    // Untouched since before the Source: not brought in.
    expect(eventSignals(source, events[1] ?? { props: new Map(), attendees: [] })).toEqual([])
  })

  it('makes a new Signal when what people see changes', () => {
    const source = sourceAt('https://dav.example.com/cal/')
    const [before] = parseEvents(ICS).flatMap(event => eventSignals(source, event))
    const [after] = parseEvents(ICS.replace('Room 2', 'Room 3')).flatMap(event => eventSignals(source, event))
    expect(after?.externalId).not.toBe(before?.externalId)
    expect(after?.topics[0]?.externalKey).toBe(before?.topics[0]?.externalKey)
    // Moved: the same Topic. One occurrence of a repeating event is its own.
    const [moved] = parseEvents(ICS.replace('DTSTART:20261214T090000Z', 'DTSTART:20261215T090000Z')).flatMap(event => eventSignals(source, event))
    expect(moved?.topics[0]?.externalKey).toBe(before?.topics[0]?.externalKey)
    const [occurrence] = parseEvents(ICS.replace('UID:review-1@acme.com', 'UID:review-1@acme.com\r\nRECURRENCE-ID:20261214T090000Z')).flatMap(event => eventSignals(source, event))
    expect(occurrence?.topics[0]?.externalKey).toBe('event/review-1@acme.com/20261214T090000Z')
  })

  it('reads calendar-data under any prefix, escaped or in CDATA', () => {
    const xml = `<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav"><d:response><d:propstat><d:prop>
      <cal:calendar-data>BEGIN:VCALENDAR&#13;
SUMMARY:a &amp; b</cal:calendar-data></d:prop></d:propstat></d:response>
      <d:response><d:propstat><d:prop><C:calendar-data xmlns:C="urn:ietf:params:xml:ns:caldav"><![CDATA[BEGIN:VEVENT]]></C:calendar-data></d:prop></d:propstat></d:response></d:multistatus>`
    expect(calendarData(xml)).toEqual(['BEGIN:VCALENDAR\r\nSUMMARY:a & b', 'BEGIN:VEVENT'])
  })
})

describe('listening', () => {
  const servers: { close(): void }[] = []
  afterEach(() => { for (const server of servers.splice(0)) server.close() })

  it('reads the calendar with the saved password and hands its events on', async () => {
    const requests: { method: string | undefined; auth: string | undefined; depth: string | undefined; body: string }[] = []
    const server = createServer((req: IncomingMessage, res) => {
      let body = ''
      req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8') })
      req.on('end', () => {
        requests.push({ method: req.method, auth: req.headers.authorization, depth: req.headers.depth?.toString(), body })
        res.writeHead(207, { 'content-type': 'application/xml' })
        res.end(`<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:propstat><d:prop><c:calendar-data>${ICS.replace(/&/gu, '&amp;').replace(/</gu, '&lt;')}</c:calendar-data></d:prop></d:propstat></d:response></d:multistatus>`)
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    servers.push(server)
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const ctx = new Context()
    await ctx.plugin(sources)
    await ctx.plugin(sourceCalendar, { password: async () => 'app-password', now: () => NOW, pollMs: 60_000, loopback: true })
    const kind = ctx.get('sources').kind('calendar')
    const heard: SignalInput[] = []
    const stop = new AbortController()
    const listening = kind?.listen?.(sourceAt(`http://127.0.0.1:${port}/cal/`), async signals => {
      heard.push(...signals)
      stop.abort()
    }, stop.signal)
    await listening
    expect(heard.map(signal => signal.topics[0]?.externalKey)).toEqual(['event/review-1@acme.com'])
    expect(requests[0]).toMatchObject({ method: 'REPORT', depth: '1', auth: `Basic ${Buffer.from('dana:app-password').toString('base64')}` })
    expect(requests[0]?.body).toContain('<C:time-range start="20261212T080000Z" end="20261226T080000Z"/>')
    expect(await kind?.send(sourceAt('https://dav.example.com/'), { sourceId: 'src-c', address: {} }, { text: 'x', purpose: 'result' })).toEqual({ status: 'gone', reason: 'a calendar takes no replies' })
  })
})
