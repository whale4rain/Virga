import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { Context } from '@tnega/core'
import { effectsPg } from '@tnega/effects-pg'
import type { ServerExtensionHost } from '@tnega/host'
import type { ProjectExtension, ProjectHost } from '@tnega/project-host'
import { webServer } from '@tnega/web-kit'
import { VIRGA_WEB_PATH, virga, webFile } from '../src/index.js'

let db: PGlite
const cleanups: Array<() => Promise<void>> = []
beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
})
afterAll(async () => { await db.close() })
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.restoreAllMocks()
})

let removed = false

function fakeHost(overrides: Partial<ServerExtensionHost> = {}, settings: Record<string, string> = {}) {
  const added: ProjectExtension[] = []
  removed = false
  const host: ServerExtensionHost = {
    databaseUrl: 'postgresql://unused/db',
    signIn: true,
    projectHost: () => Promise.reject(new Error('no project host in this test')) as Promise<ProjectHost>,
    member: () => undefined,
    secret: async () => undefined,
    rememberSecret: async () => undefined,
    forgetSecret: async () => false,
    setting: name => settings[name],
    addProjectExtensions: extensions => {
      added.push(...extensions)
      return () => { removed = true }
    },
    ...overrides,
  }
  return { host, added }
}

async function root(withEffects: boolean): Promise<Context> {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(webServer)
  if (withEffects) await ctx.plugin(effectsPg, { sql: db, intervalMs: 0 })
  return ctx
}

it('stays off, and says why, on a server without sign-in, Postgres or the control loop', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  for (const [withEffects, overrides, reason] of [
    [true, { signIn: false }, /sign in/],
    [true, { databaseUrl: undefined }, /Postgres/],
    [false, {}, /control loop/],
  ] as const) {
    const ctx = await root(withEffects)
    const { host, added } = fakeHost('signIn' in overrides ? { signIn: overrides.signIn } : {})
    if ('databaseUrl' in overrides) delete host.databaseUrl
    await ctx.plugin(virga({ sql: db }), host)
    expect(added).toEqual([])
    expect(ctx.get('desk', false)).toBeUndefined()
    expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(reason))
  }
})

it('adds no Project tools when its own settings are wrong', async () => {
  const ctx = await root(true)
  const { host, added } = fakeHost({}, { VIRGA_SOURCES: 'teams' })
  await expect(Promise.resolve(ctx.plugin(virga({ sql: db }), host))).rejects.toThrow(/teams is not a Source kind/)
  expect(added).toEqual([])
})

it('stays off when the server says VIRGA=off', async () => {
  const ctx = await root(true)
  const { host, added } = fakeHost({}, { VIRGA: 'off' })
  await ctx.plugin(virga({ sql: db }), host)
  expect(added).toEqual([])
  expect(ctx.get('desk', false)).toBeUndefined()
})

it('mounts the Desk, its Project tools and the Desk screen, and takes them away on dispose', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  const webRoot = await mkdtemp(join(tmpdir(), 'virga-web-'))
  cleanups.push(() => rm(webRoot, { recursive: true, force: true }))
  await writeFile(join(webRoot, 'index.html'), '<!doctype html><title>Virga</title>')
  const ctx = await root(true)
  const { host, added } = fakeHost({}, { VIRGA_SOURCES: 'slack' })
  const fiber = await ctx.plugin(virga({ sql: db, webRoot, passMs: 0 }), host)
  expect(added.map(extension => extension.name).sort()).toEqual(['desk-route-tools', 'desk-thread-limit', 'desk-work-tools'])
  expect(ctx.get('desk', false)).toBeDefined()
  expect(ctx.get('sources').kinds().map(kind => kind.kind).sort()).toEqual(['github', 'slack'])
  const web = ctx.get('webServer')
  expect(web.match('GET', `${VIRGA_WEB_PATH}desk/work`).kind).toBe('route')
  expect(web.match('GET', '/api/desk').kind).toBe('route')
  await fiber.dispose()
  expect(removed).toBe(true)
  expect(ctx.get('desk', false)).toBeUndefined()
  expect(web.match('GET', `${VIRGA_WEB_PATH}desk/work`).kind).not.toBe('route')
  expect(web.match('GET', '/api/desk').kind).not.toBe('route')
})

it('serves only files inside the Desk screen\'s folder', () => {
  const base = join(tmpdir(), 'virga-web')
  expect(webFile(base, VIRGA_WEB_PATH)).toBe(join(base, 'index.html'))
  expect(webFile(base, `${VIRGA_WEB_PATH}assets/app.js`)).toBe(join(base, 'assets', 'app.js'))
  expect(webFile(base, `${VIRGA_WEB_PATH}..%2f..%2fetc/passwd`)).toBeUndefined()
  expect(webFile(base, `${VIRGA_WEB_PATH}%E0`)).toBeUndefined()
})
