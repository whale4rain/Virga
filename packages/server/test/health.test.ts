import { expect, it } from 'vitest'
import type { SessionEvent } from '@tnega/session'
import { commandsStatus } from '../src/commands.js'
import { awayCheck, backupCheck, keysFor, lastTurnError, serverSecrets, settingSecrets, unreachable } from '../src/index.js'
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

it('says so when the server\'s backups fail or stop, and nothing while they are made', () => {
  const now = Date.UTC(2026, 11, 29)
  const newest = (hours: number) => ({ file: '/b/virga-backup-x.tgz', at: now - hours * 3_600_000, bytes: 1 })
  expect(backupCheck({ dir: '/b', newest: newest(20) }, now)).toBeUndefined()
  expect(backupCheck({ dir: '/b' }, now)).toBeUndefined()
  expect(backupCheck({ dir: '/b', newest: newest(50) }, now)).toMatchObject({ id: 'backup', ok: false, title: 'The server has made no backup for two days' })
  expect(backupCheck({ dir: '/b', newest: newest(1), failed: { at: now, error: 'pg_dump: server version mismatch' } }, now)).toMatchObject({ ok: false, detail: 'pg_dump: server version mismatch' })
})

it('knows the server\'s own secrets: keys in its environment, its master key and database password', () => {
  expect(serverSecrets({ DEEPSEEK_API_KEY: 'sk-1234567890', GH_TOKEN: 'ghp_abcdefgh', PATH: '/usr/bin', SHORT_KEY: 'abc' })).toEqual(['sk-1234567890', 'ghp_abcdefgh'])
  const settings: Record<string, string> = { TNEGA_MASTER_KEY: 'master-key-value', DATABASE_URL: 'postgres://virga:pa%24sword9@db/virga' }
  expect(settingSecrets(name => settings[name])).toEqual(['master-key-value', 'pa$sword9'])
})

it('says how Virga reaches the owner away from the screen, and what to set when it cannot', () => {
  expect(awayCheck({ push: true, mail: false, devices: 0 })).toMatchObject({
    id: 'away', ok: false, title: 'Nothing reaches you away from this screen',
    fix: 'Turn on notifications in a browser on your phone or computer, or ask whoever runs this server to set VIRGA_SMTP_URL and VIRGA_MAIL_FROM for a daily email.',
  })
  // Mail the server could send, but no one set: still nothing reaches them.
  expect(awayCheck({ push: true, mail: true, devices: 0 })).toMatchObject({ ok: false, fix: expect.stringContaining('set a daily email in Rules') })
  expect(awayCheck({ push: true, mail: false, devices: 2 })).toMatchObject({ id: 'away', ok: true, detail: 'pushes to 2 devices' })
  expect(awayCheck({ push: true, mail: true, devices: 1, digestHour: 7 }).detail).toBe('pushes to 1 device; a daily email at 07:00 UTC')
})
