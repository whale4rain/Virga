import { expect, it } from 'vitest'
import type { SessionEvent } from '@tnega/session'
import { commandsStatus } from '../src/commands.js'
import { keysFor, lastTurnError, unreachable } from '../src/index.js'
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

it('counts loopback, private networks and .local as out of a platform\'s reach', () => {
  for (const url of [undefined, 'http://localhost:8765', 'http://127.0.0.1', 'http://10.0.0.5', 'http://192.168.1.2', 'http://172.20.0.1', 'http://box.local', 'http://[::1]:80', 'not a url']) expect(unreachable(url)).toBe(true)
  for (const url of ['https://tnega.example.com', 'http://172.32.0.1', 'https://8.8.8.8']) expect(unreachable(url)).toBe(false)
})

it('says Works run commands in boxes without probing, and asks the sandbox once otherwise', async () => {
  let probes = 0
  const probe = async () => { probes += 1; return { ok: false, detail: 'bubblewrap cannot make a user namespace' } }
  expect(await commandsStatus(name => name === 'TNEGA_MACHINE' ? 'gvisor' : undefined, probe)()).toEqual({ ok: true, detail: 'in a box per thread (gvisor)' })
  expect(probes).toBe(0)
  const local = commandsStatus(() => undefined, probe)
  expect(await local()).toEqual({ ok: false, detail: 'bubblewrap cannot make a user namespace' })
  await local()
  expect(probes).toBe(1)
})
