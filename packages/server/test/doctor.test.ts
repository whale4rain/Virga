import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { DESK_SCHEMA_VERSION } from '@virga/desk-store-pg'
import { doctor, formatDoctor, withoutLogin } from '../src/doctor.js'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function home(serverEnv?: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'virga-doctor-'))
  dirs.push(dir)
  if (serverEnv !== undefined) {
    await mkdir(join(dir, 'server'), { recursive: true })
    await writeFile(join(dir, 'server', 'server.env'), serverEnv)
  }
  return dir
}

const SETTINGS = 'DATABASE_URL=postgresql://virga:secret@db.example:5432/virga\nTNEGA_MASTER_KEY=k\nTNEGA_PUBLIC_URL=https://desk.example.com\n'

it('says what a fresh clone still needs, each with its fix', async () => {
  const checks = await doctor({ env: { TNEGA_HOME: await home() }, node: '20.11.0', exists: () => false, modelKey: async () => false })
  expect(checks.filter(check => check.status === 'fail').map(check => check.title)).toEqual([
    'Node 20.11.0 is too old',
    'tnega is missing from tnega/',
    'tnega\'s sign-in app is not built: invite links and /virga/ would answer 404',
    expect.stringContaining('No server settings yet'),
    'No model key: every turn would fail',
  ])
  expect(checks.every(check => check.status === 'ok' || check.fix)).toBe(true)
  expect(formatDoctor(checks)).toContain('5 things to fix before pnpm virga server start.')
})

it('is ready when everything is in place, and hides the database password', async () => {
  const env = { TNEGA_HOME: await home(SETTINGS) }
  const ready = await doctor({ env, node: '22.12.0', exists: () => true, modelKey: async () => true, probe: async () => ({ version: DESK_SCHEMA_VERSION }) })
  expect(ready.filter(check => check.status !== 'ok')).toEqual([])
  expect(formatDoctor(ready)).toContain('Ready: pnpm virga server start')
  const down = await doctor({ env, node: '22.12.0', exists: () => true, modelKey: async () => true, probe: async () => { throw new Error('connect ECONNREFUSED') } })
  const failed = down.find(check => check.status === 'fail')
  expect(failed?.title).toBe('The database at postgresql://db.example:5432/virga does not answer (connect ECONNREFUSED)')
  expect(JSON.stringify(down)).not.toContain('secret')
})

it('refuses a database a newer Virga moved on, and notes proxies, bad settings and unreachable webhooks', async () => {
  const env = { TNEGA_HOME: await home('DATABASE_URL=postgresql://localhost/virga\nTNEGA_MASTER_KEY=k\nVIRGA_SOURCES=slack,irc\n'), HTTPS_PROXY: 'http://proxy:8080' }
  const checks = await doctor({ env, node: '22.12.0', exists: () => true, modelKey: async () => true, probe: async () => ({ version: DESK_SCHEMA_VERSION + 1 }) })
  expect(checks.filter(check => check.status !== 'ok').map(check => [check.status, check.title])).toEqual([
    ['fail', expect.stringContaining('newer than this Virga')],
    ['warn', 'HTTPS_PROXY is set, but Node\'s fetch ignores it'],
    ['fail', expect.stringContaining('irc is not a Source kind')],
    ['warn', expect.stringContaining('webhooks will not arrive')],
  ])
})

it('shows a database address without its login, however it is written', () => {
  expect(withoutLogin('postgresql://user:p@ss@db:5432/virga')).toBe('postgresql://db:5432/virga')
  expect(withoutLogin('postgresql://db/virga?user=a&password=b&sslmode=require')).toBe('postgresql://db/virga?sslmode=require')
  expect(withoutLogin('not a url with secret')).toBe('DATABASE_URL')
})
