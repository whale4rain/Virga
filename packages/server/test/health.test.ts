import { expect, it } from 'vitest'
import type { SessionEvent } from '@tnega/session'
import { keysFor, lastTurnError } from '../src/index.js'
import type { SourceRecord } from '@virga/desk'

const end = (seq: number, error?: string): SessionEvent => ({ id: `e${seq}`, seq, ts: seq, type: 'turn/end', payload: { turn: seq, ...(error ? { error: { message: error } } : {}) } })

it('says the coordinator\'s last turn failed only when the newest ended turn did', () => {
  expect(lastTurnError([])).toBeUndefined()
  expect(lastTurnError([end(1, '400 Model not found'), end(2)])).toBeUndefined()
  expect(lastTurnError([end(1), end(2, '400 Model not found')])).toBe('400 Model not found')
})

it('needs the kind\'s key, and the app token only on Socket Mode', () => {
  const source = (kind: string, config: Record<string, unknown> = {}): SourceRecord => ({ id: 's', deskId: 'd', kind, name: 'n', config, enabled: true, createdAt: 0, state: {} })
  expect(keysFor(source('github'))).toEqual(['GITHUB_TOKEN'])
  expect(keysFor(source('slack'))).toEqual(['SLACK_BOT_TOKEN'])
  expect(keysFor(source('slack', { connection: 'socket' }))).toEqual(['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN'])
  expect(keysFor(source('calendar'))).toEqual(['CALDAV_PASSWORD'])
})
