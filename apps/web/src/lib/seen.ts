import { useEffect, useState, useSyncExternalStore } from 'react'
import type { DeskWorkView } from '@virga/client/desk'

/**
 * What you have already seen on a Desk (docs/design/desk.md, "While you were
 * away"): when you last had the conversation open, and when you last opened
 * each Work. Kept in this browser, per Desk; a Desk opened here for the first
 * time starts with nothing new.
 */
export interface SeenRecord {
  /** When this browser first opened the Desk: nothing before it counts as new. */
  since: number
  /** When the conversation was last on screen. */
  desk: number
  /** When each Work was last opened, by id. */
  works: Record<string, number>
}

const KEY = (deskId: string) => `virga.seen.${deskId}`
/** At most this many Works are remembered; the oldest opened are forgotten first. */
const KEEP = 500
/** Hidden this long, and coming back counts as coming back. */
const AWAY_MS = 15 * 60_000

function storage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is SeenRecord {
  if (typeof value !== 'object' || value === null) return false
  const since: unknown = Reflect.get(value, 'since')
  const desk: unknown = Reflect.get(value, 'desk')
  const works: unknown = Reflect.get(value, 'works')
  return typeof since === 'number' && typeof desk === 'number' && typeof works === 'object' && works !== null
    && Object.values(works).every(at => typeof at === 'number')
}

export function readSeen(deskId: string, now: number): SeenRecord {
  const raw = storage()?.getItem(KEY(deskId))
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (isRecord(parsed)) return parsed
    } catch {
      // A broken record starts again.
    }
  }
  return { since: now, desk: now, works: {} }
}

const listeners = new Set<() => void>()
/** The last record read for each Desk, with the text it came from, so a read returns the same object until it changes. */
const cache = new Map<string, { raw: string | null | undefined; record: SeenRecord }>()

function write(deskId: string, record: SeenRecord, notify = true): void {
  const entries = Object.entries(record.works)
  const works = entries.length > KEEP ? Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, KEEP)) : record.works
  const next = { ...record, works }
  const raw = JSON.stringify(next)
  try {
    storage()?.setItem(KEY(deskId), raw)
  } catch {
    // A full or blocked storage only forgets what was seen.
  }
  cache.set(deskId, { raw: storage()?.getItem(KEY(deskId)), record: next })
  if (notify) for (const listener of listeners) listener()
}

function current(deskId: string): SeenRecord {
  const raw = storage()?.getItem(KEY(deskId))
  const cached = cache.get(deskId)
  if (cached && cached.raw === raw) return cached.record
  // Another tab may have written it; or this is the first time the Desk is opened here.
  if (!raw && cached) return cached.record
  const record = readSeen(deskId, Date.now())
  if (raw) cache.set(deskId, { raw, record })
  // Read during render (useSyncExternalStore's snapshot): store it without telling other components.
  else write(deskId, record, false)
  return cache.get(deskId)?.record ?? record
}

/** When you last opened a Work here; undefined when never (or before this browser knew the Desk). */
export function workSeenAt(deskId: string, workId: string): number | undefined {
  const record = current(deskId)
  return record.works[workId] ?? (record.since > 0 ? record.since : undefined)
}

/** You opened a Work: what it says up to now is seen. */
export function markWorkSeen(deskId: string, workId: string, at = Date.now()): void {
  const record = current(deskId)
  if ((record.works[workId] ?? 0) >= at) return
  write(deskId, { ...record, works: { ...record.works, [workId]: at } })
}

/** The conversation was on screen until `at`. */
export function markDeskSeen(deskId: string, at = Date.now()): void {
  const record = current(deskId)
  if (record.desk >= at) return
  write(deskId, { ...record, desk: at })
}

/** The last thing about a Work worth telling you: it started, reported, asked, ended, or heard something new. */
export function newsAt(view: DeskWorkView): number {
  const work = view.work
  const heard = work.inputs.filter(input => input.kind !== 'note').map(input => input.at)
  return Math.max(work.createdAt, work.ended?.at ?? 0, work.latestReport?.at ?? 0, work.ask?.at ?? 0, ...heard)
}

/** Whether a Work has news you have not opened yet. */
export function isNew(record: SeenRecord, view: DeskWorkView): boolean {
  const at = newsAt(view)
  return at > record.since && at > (record.works[view.work.id] ?? 0)
}

/** The Desk's seen record, kept up to date as you open Works. */
export function useSeen(deskId: string): SeenRecord {
  return useSyncExternalStore(
    listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => current(deskId),
    () => current(deskId),
  )
}

/**
 * When the conversation was last on screen before this visit (`since`), and
 * when this visit began (`until`): what came between them is "since you were
 * here". Both stay put while you read, so a reply that arrives while you are
 * here is not news; the record moves on as the conversation stays in view, so
 * the next visit starts from when you left.
 */
export function useAwaySince(deskId: string): { since: number; until: number } {
  const start = () => {
    const record = current(deskId)
    return { deskId, since: Math.max(record.desk, record.since), until: Date.now() }
  }
  const [state, setState] = useState(start)
  // Another Desk opened in the same screen starts from its own record.
  const shown = state.deskId === deskId ? state : start()
  if (state.deskId !== deskId) setState(shown)
  useEffect(() => {
    const mark = () => {
      if (document.visibilityState !== 'visible') return
      // Back after a while in another tab: what came meanwhile is new again.
      const record = current(deskId)
      if (Date.now() - record.desk > AWAY_MS) setState({ deskId, since: record.desk, until: Date.now() })
      markDeskSeen(deskId)
    }
    mark()
    const timer = setInterval(mark, 30_000)
    const onHide = () => markDeskSeen(deskId)
    document.addEventListener('visibilitychange', mark)
    window.addEventListener('pagehide', onHide)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', mark)
      window.removeEventListener('pagehide', onHide)
    }
  }, [deskId])
  return { since: shown.since, until: shown.until }
}
