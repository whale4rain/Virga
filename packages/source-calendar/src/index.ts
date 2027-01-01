import { createHash } from 'node:crypto'
import type { Context } from '@tnega/core'
import type { SignalInput, SourceRecord } from '@virga/desk'
import type { SendResult, SignalSink, SourceKind } from '@virga/sources'
import { anyHost, localName, publicHostCheck, type HostCheck } from '@virga/sources'
import { calAddress, parseEvents, text, time, when, type IcalEvent } from './ical.js'

export { parseEvents, type IcalEvent, type IcalProperty } from './ical.js'

/**
 * The calendar Source kind, on any CalDAV server. One Source is one calendar
 * collection the Desk reads every few minutes: each event in the coming
 * days that is new or changed since the Source was added becomes a Signal on
 * that event (the Topic). The Desk never writes to the calendar.
 *
 * An invitation can come from anyone, and its organizer is whatever the
 * sender wrote, so an event never addresses tnega: it reaches a Work only
 * through a row of the Source's admission table and a written rule.
 */

export type CalendarSourceConfig = {
  /** The calendar collection's URL (`https://…/calendars/dana/work/`). */
  url: string
  user: string
  /** Your own calendar address: an event inviting it, not yet answered, says so. */
  address?: string
  /** How many days ahead events are read; 14 by default. */
  days: number
  label?: string
}

export interface SourceCalendarOptions {
  /** The CalDAV password (an app password); the composition layer reads it from the secret store. */
  password(source: SourceRecord): Promise<string | undefined>
  fetch?: typeof fetch
  now?: () => number
  /** How often the calendar is read; default {@link CALENDAR_POLL_MS}. */
  pollMs?: number
  /** Tests only: allow `http://` on a loopback address. A server never sets it. */
  loopback?: boolean
  /** Lets the calendar be on the server's own network (`VIRGA_ALLOW_PRIVATE_HOSTS=1`). */
  allowPrivateHosts?: boolean
  /** Checks the calendar's host before each read; tests pass their own. */
  hostCheck?: HostCheck
}

export const CALENDAR_KIND = 'calendar'
export const CALENDAR_POLL_MS = 5 * 60_000
/** An event's description is cut at this many characters. */
export const CALENDAR_TEXT_MAX = 4000
/** At most this many events are read at once. */
export const CALENDAR_MAX_EVENTS = 500

type Obj = Record<string, unknown>

function obj(value: unknown): Obj | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function str(o: Obj | undefined, key: string): string | undefined {
  const value = o?.[key]
  return typeof value === 'string' ? value : undefined
}

/** A calendar URL: HTTPS (plain HTTP on a loopback address only when `loopback`, for tests); no credentials in it. */
export function calendarUrl(value: string | undefined, loopback = false): string {
  let url: URL
  try {
    url = new URL(value?.trim() ?? '')
  } catch {
    throw new TypeError('url must be the calendar\'s CalDAV address')
  }
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local && loopback)) throw new TypeError('url must use https')
  if (url.username || url.password) throw new TypeError('url must not carry a login; give user, and the password as a secret')
  url.hash = ''
  return url.toString()
}

export function calendarConfig(value: unknown, loopback = false): CalendarSourceConfig {
  const input = obj(value)
  const url = calendarUrl(str(input, 'url'), loopback)
  const user = str(input, 'user')?.trim()
  if (!user || user.length > 200 || /[\r\n:]/u.test(user)) throw new TypeError('user must be the CalDAV login')
  const address = str(input, 'address')?.trim().toLowerCase()
  if (address && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(address)) throw new TypeError('address must be an email address')
  const rawDays = input?.days
  const days = rawDays === undefined || rawDays === '' ? 14 : Number(rawDays)
  if (!Number.isInteger(days) || days < 1 || days > 60) throw new TypeError('days must be 1 to 60')
  const label = str(input, 'label')?.trim()
  if (label !== undefined && label.length > 80) throw new TypeError('label is at most 80 characters')
  return { url, user, ...(address ? { address } : {}), days, ...(label ? { label } : {}) }
}

function stamp(at: number): string {
  return new Date(at).toISOString().replace(/[-:]/gu, '').replace(/\.\d{3}/u, '')
}

/** The calendar-query REPORT: events overlapping the window, recurrences expanded by the server. */
export function calendarQuery(from: number, to: number): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop>
    <D:getetag/>
    <C:calendar-data><C:expand start="${stamp(from)}" end="${stamp(to)}"/></C:calendar-data>
  </D:prop>
  <C:filter>
    <C:comp-filter name="VCALENDAR">
      <C:comp-filter name="VEVENT">
        <C:time-range start="${stamp(from)}" end="${stamp(to)}"/>
      </C:comp-filter>
    </C:comp-filter>
  </C:filter>
</C:calendar-query>`
}

function xmlText(value: string): string {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/u.exec(value)
  if (cdata) return cdata[1] ?? ''
  return value.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/giu, (_, entity: string) => {
    const lower = entity.toLowerCase()
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'amp') return '&'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return '\''
    const code = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10)
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })
}

/** Every `calendar-data` in a multistatus answer, whatever prefix the server gave the CalDAV namespace. */
export function calendarData(xml: string): string[] {
  const out: string[] = []
  for (const match of xml.matchAll(/<(?:[\w-]+:)?calendar-data(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w-]+:)?calendar-data>/gu)) {
    out.push(xmlText(match[1] ?? ''))
  }
  return out
}

/**
 * The Signals one event makes, before the Gate: none for one not touched
 * since the Source was added, so adding a calendar does not bring in
 * everything already on it. A change to what people see (time, place,
 * title, status, your answer) is a new Signal on the same Topic. Exported for tests.
 */
export function eventSignals(source: SourceRecord, event: IcalEvent): SignalInput[] {
  // Read for its address and label only; the URL was checked when the Source was added.
  const config = calendarConfig(source.config, true)
  const uid = event.props.get('UID')?.value.trim()
  if (!uid) return []
  // Not DTSTAMP: some servers set it to when the event was fetched, which would bring in every event.
  const touched = time(event.props.get('LAST-MODIFIED')) ?? time(event.props.get('CREATED'))
  if (touched === undefined || touched < source.createdAt) return []
  // One occurrence of a repeating event is its own Topic; a one-off event keeps its Topic when it moves.
  const recurrence = event.props.get('RECURRENCE-ID')?.value
  const key = recurrence ? `${uid}/${recurrence}` : uid
  const summary = text(event.props.get('SUMMARY')?.value).replace(/\s+/gu, ' ').trim() || '(no title)'
  const start = when(event.props.get('DTSTART'))
  const end = when(event.props.get('DTEND'))
  const location = text(event.props.get('LOCATION')?.value).replace(/\s+/gu, ' ').trim()
  const status = event.props.get('STATUS')?.value.trim().toUpperCase()
  const organizer = event.props.get('ORGANIZER')
  const organizerAddress = calAddress(organizer)
  const mine = config.address ? event.attendees.find(attendee => calAddress(attendee) === config.address) : undefined
  const answer = mine?.params.PARTSTAT?.toUpperCase()
  const description = text(event.props.get('DESCRIPTION')?.value).trim().slice(0, CALENDAR_TEXT_MAX)
  const lines = [
    `Event: ${summary}`,
    ...(start ? [`When: ${start}${end ? ` to ${end}` : ''}`] : []),
    ...(location ? [`Where: ${location}`] : []),
    ...(organizerAddress ? [`Organizer: ${organizer?.params.CN ? `${organizer.params.CN} <${organizerAddress}>` : organizerAddress}`] : []),
    ...(event.attendees.length ? [`Attendees: ${event.attendees.length}`] : []),
    ...(status === 'CANCELLED' ? ['Status: cancelled'] : status === 'TENTATIVE' ? ['Status: tentative'] : []),
    ...(answer === 'NEEDS-ACTION' ? ['You are invited and have not answered.'] : answer ? [`Your answer: ${answer.toLowerCase()}`] : []),
    ...(description ? ['', description] : []),
  ]
  const version = createHash('sha256').update(JSON.stringify([summary, start, end, location, status, answer, description])).digest('hex').slice(0, 16)
  const name = organizer?.params.CN?.trim()
  return [{
    externalId: `event:${key}:${version}`,
    at: touched,
    // Anyone can send an invitation naming any organizer: an event never addresses tnega.
    actor: organizerAddress ? { id: organizerAddress, ...(name ? { name } : {}), bot: false } : { id: 'calendar', name: config.label ?? 'Calendar', bot: true },
    event: 'opened',
    body: { text: lines.join('\n') },
    topics: [{ externalKey: `event/${key}`, title: `${summary}${start ? ` (${start})` : ''}` }],
    meta: { uid, ...(status ? { status } : {}), ...(answer ? { answer } : {}) },
  }]
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>(resolve => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
  })
}

function calendarKind(options: SourceCalendarOptions): SourceKind {
  const fetcher = options.fetch ?? fetch
  const now = options.now ?? Date.now
  const pollMs = options.pollMs ?? CALENDAR_POLL_MS
  const loopback = options.loopback === true
  const allowPrivate = options.allowPrivateHosts === true || loopback
  const hostCheck = options.hostCheck ?? (allowPrivate ? anyHost : publicHostCheck())
  const validate = (value: unknown): CalendarSourceConfig => {
    const config = calendarConfig(value, loopback)
    if (!allowPrivate && localName(new URL(config.url).hostname)) throw new TypeError('url must be a calendar on the internet, not on the server\'s own network')
    return config
  }
  const read = async (source: SourceRecord, signal: AbortSignal): Promise<SignalInput[]> => {
    const config = validate(source.config)
    const password = await options.password(source)
    if (!password) throw new Error('no calendar password is saved for this Desk (CALDAV_PASSWORD)')
    // Checked at each read, since what a name points at can change after the Source is added.
    await hostCheck(new URL(config.url).hostname)
    const from = now()
    const response = await fetcher(config.url, {
      method: 'REPORT',
      headers: {
        'content-type': 'application/xml; charset=utf-8',
        depth: '1',
        authorization: `Basic ${Buffer.from(`${config.user}:${password}`, 'utf8').toString('base64')}`,
      },
      body: calendarQuery(from, from + config.days * 86_400_000),
      // A redirect must not carry the password somewhere else.
      redirect: 'error',
      signal,
    })
    if (response.status !== 207) throw new Error(`the calendar answered ${response.status} to a calendar-query`)
    const signals: SignalInput[] = []
    for (const data of calendarData(await response.text())) {
      for (const event of parseEvents(data)) {
        signals.push(...eventSignals(source, event))
        if (signals.length >= CALENDAR_MAX_EVENTS) return signals
      }
    }
    return signals
  }
  return {
    kind: CALENDAR_KIND,
    title: 'Calendar',
    webhooks: false,
    validate,
    name: value => {
      const config = calendarConfig(value, loopback)
      return config.label ?? new URL(config.url).host
    },
    listens: () => true,
    async listen(source: SourceRecord, sink: SignalSink, signal: AbortSignal): Promise<void> {
      // Each Signal is stored once (by its event and version), so reading the same events again is harmless.
      while (!signal.aborted) {
        const signals = await read(source, signal)
        if (signals.length) await sink(signals)
        await sleep(pollMs, signal)
      }
    },
    async send(): Promise<SendResult> {
      return { status: 'gone', reason: 'a calendar takes no replies' }
    },
  }
}

/** Registers the calendar kind: `await ctx.plugin(sourceCalendar, { password })`. */
export const sourceCalendar = {
  name: 'desk-source-calendar',
  inject: ['sources'],
  apply(ctx: Context, options: SourceCalendarOptions): void {
    ctx.fiber.effect(() => ctx.get('sources').register(calendarKind(options)), 'desk-source-calendar')
  },
}

export const name = '@virga/source-calendar'
