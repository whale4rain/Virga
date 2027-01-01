// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import type { DeskWorkView } from '@virga/client/desk'
import { isNew, markWorkSeen, newsAt, readSeen, workSeenAt } from './seen'

const view = (id: string, extra: Partial<DeskWorkView['work']> = {}): DeskWorkView => ({
  stage: 'tnega.working', group: 'tnega', follows: [], topics: [],
  work: {
    id, title: 'Bump Playwright', createdAt: 100, inputs: [],
    mandate: { askedBy: { sourceId: 's', actor: { id: 'alice', bot: false } }, topicId: 't1', strength: 'explicit', scope: 'Bump it.', rules: [], policyVersion: 1 },
    origin: { signalId: 'sig', topicId: 't1' },
    ...extra,
  },
})

afterEach(() => localStorage.clear())

it('starts a Desk this browser never opened with nothing new', () => {
  const record = readSeen('desk-new', 5_000)
  expect(record).toEqual({ since: 5_000, desk: 5_000, works: {} })
  expect(isNew(record, view('w1', { createdAt: 4_000 }))).toBe(false)
  expect(isNew(record, view('w1', { createdAt: 6_000 }))).toBe(true)
})

it('counts a Work as read once opened, until it has news again', () => {
  localStorage.setItem('virga.seen.desk-1', JSON.stringify({ since: 1, desk: 1, works: {} }))
  const work = view('w1', { latestReport: { kind: 'progress', text: 'Half way.', at: 500 } })
  expect(isNew(readSeen('desk-1', 0), work)).toBe(true)
  markWorkSeen('desk-1', 'w1', 600)
  expect(workSeenAt('desk-1', 'w1')).toBe(600)
  expect(isNew(readSeen('desk-1', 0), work)).toBe(false)
  expect(isNew(readSeen('desk-1', 0), view('w1', { latestReport: { kind: 'ready', text: 'Done.', at: 700 } }))).toBe(true)
})

it('does not call your own note news', () => {
  const work = view('w1', { inputs: [{ id: 'i1', kind: 'note', text: 'Also the docs.', at: 900 }, { id: 'i2', kind: 'signal', text: 'LGTM', at: 800 }] })
  expect(newsAt(work)).toBe(800)
})

it('reads a broken record as a fresh one', () => {
  localStorage.setItem('virga.seen.desk-2', '{"since":"soon"}')
  expect(readSeen('desk-2', 42)).toEqual({ since: 42, desk: 42, works: {} })
})
