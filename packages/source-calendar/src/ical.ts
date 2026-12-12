/** One property of an iCalendar component: `DTSTART;TZID=Europe/Lisbon:20261210T090000`. */
export interface IcalProperty {
  name: string
  params: Readonly<Record<string, string>>
  value: string
}

/** One VEVENT: its properties by name (the first of each), and every ATTENDEE. */
export interface IcalEvent {
  props: ReadonlyMap<string, IcalProperty>
  attendees: readonly IcalProperty[]
}

/** Lines folded with a leading space or tab are joined (RFC 5545 §3.1). */
function unfold(text: string): string[] {
  return text.replace(/\r\n|\r/gu, '\n').replace(/\n[ \t]/gu, '').split('\n').filter(line => line.length > 0)
}

function parseLine(line: string): IcalProperty | undefined {
  // The value starts at the first colon outside a quoted parameter value.
  let quoted = false
  let colon = -1
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at]
    if (char === '"') quoted = !quoted
    else if (char === ':' && !quoted) {
      colon = at
      break
    }
  }
  if (colon <= 0) return undefined
  // Parameters split at semicolons outside quotes: `CN="Doe; Jane"` is one.
  const parts: string[] = ['']
  let inQuote = false
  for (const char of line.slice(0, colon)) {
    if (char === '"') inQuote = !inQuote
    if (char === ';' && !inQuote) parts.push('')
    else parts[parts.length - 1] += char
  }
  const [name = '', ...rawParams] = parts
  const params: Record<string, string> = {}
  for (const param of rawParams) {
    const equals = param.indexOf('=')
    if (equals > 0) params[param.slice(0, equals).toUpperCase()] = param.slice(equals + 1).replace(/^"|"$/gu, '')
  }
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) }
}

/** The VEVENTs of a calendar object; nested components (VALARM) are skipped. */
export function parseEvents(text: string): IcalEvent[] {
  const events: IcalEvent[] = []
  let current: { props: Map<string, IcalProperty>; attendees: IcalProperty[] } | undefined
  let depth = 0
  for (const line of unfold(text)) {
    const property = parseLine(line)
    if (!property) continue
    if (property.name === 'BEGIN') {
      if (property.value.toUpperCase() === 'VEVENT' && !current) {
        current = { props: new Map(), attendees: [] }
        depth = 0
      } else if (current) depth += 1
      continue
    }
    if (property.name === 'END') {
      if (current && depth === 0 && property.value.toUpperCase() === 'VEVENT') {
        events.push(current)
        current = undefined
      } else if (current) depth -= 1
      continue
    }
    if (!current || depth > 0) continue
    if (property.name === 'ATTENDEE') current.attendees.push(property)
    else if (!current.props.has(property.name)) current.props.set(property.name, property)
  }
  return events
}

/** A TEXT value as written: `\n`, `\,`, `\;` and `\\` read back. */
export function text(value: string | undefined): string {
  return (value ?? '').replace(/\\([nN,;\\])/gu, (_, char: string) => (char === 'n' || char === 'N' ? '\n' : char))
}

/**
 * A DATE or DATE-TIME as milliseconds, for comparing; a floating or
 * TZID time is read as UTC, close enough to order and filter by.
 */
export function time(property: IcalProperty | undefined): number | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/u.exec(property?.value ?? '')
  if (!match) return undefined
  const [, y, mo, d, h = '00', mi = '00', s = '00'] = match
  const at = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s))
  return Number.isFinite(at) ? at : undefined
}

/** A DATE or DATE-TIME for people: `2026-12-10 09:00 UTC`, `2026-12-10 09:00 (Europe/Lisbon)`, `2026-12-10`. */
export function when(property: IcalProperty | undefined): string | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})\d{2}(Z)?)?$/u.exec(property?.value ?? '')
  if (!match) return undefined
  const [, y, mo, d, h, mi, z] = match
  const day = `${y}-${mo}-${d}`
  if (h === undefined) return day
  const zone = z ? ' UTC' : property?.params.TZID ? ` (${property.params.TZID})` : ''
  return `${day} ${h}:${mi}${zone}`
}

/** `mailto:dana@acme.com` → `dana@acme.com`. */
export function calAddress(property: IcalProperty | undefined): string | undefined {
  const value = property?.value.trim()
  if (!value) return undefined
  const address = value.replace(/^mailto:/iu, '').trim().toLowerCase()
  return /^[^\s@<>]+@[^\s@<>]+$/u.test(address) ? address : undefined
}
