import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@tnega/core'
import type { ServerExtension, ServerExtensionHost } from '@tnega/host'
import type { SqlClient } from '@virga/desk-store-pg'
import { GITHUB_TOKEN_SECRET, deskCapability, deskProjectExtensions, deskSourcesFrom, type DeskCapabilitySpec, type DeskExtraSource } from './capability.js'
import { commandsStatus } from './commands.js'
import { probeModel } from './model-probe.js'
import { virgaWeb } from './web.js'

export * from './capability.js'
export * from './web.js'
export * from './health.js'

const SOURCE_TITLES: Record<DeskExtraSource, string> = { slack: 'Slack', feishu: 'Feishu', lark: 'Lark', mail: 'Mail', calendar: 'Calendar' }

/** The built Desk screen: `VIRGA_WEB_ROOT`, else `apps/web/dist` in this checkout. */
export function defaultWebRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url))
  return resolve(process.env.VIRGA_WEB_ROOT ?? join(here, '..', '..', '..', 'apps', 'web', 'dist'))
}

export interface VirgaOptions {
  /** The built Desk screen; default {@link defaultWebRoot}. */
  webRoot?: string
  /** GitHub's REST API, when not `https://api.github.com` (GitHub Enterprise; a test's mock). */
  githubApiBase?: string
  /** How often the engine's pass runs; default 2 s. */
  passMs?: number
  /** A database client the caller owns, instead of the server's Postgres (PGlite in tests). */
  sql?: SqlClient
}

/**
 * `VIRGA_GITHUB_API`: GitHub Enterprise's REST API (`https://ghe.example.com/api/v3`).
 * The Desk's GitHub token goes there, so it must be https, or http on this machine (a local mock).
 */
export function githubApiFrom(value: string | undefined): string | undefined {
  const raw = value?.trim()
  if (!raw) return undefined
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new TypeError(`VIRGA_GITHUB_API: ${raw} is not a URL`)
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new TypeError('VIRGA_GITHUB_API must be https (http only on localhost)')
  return url.toString().replace(/\/+$/u, '')
}

/** Why a server cannot have the Desk, or nothing when it can. */
export function missingForDesk(ctx: Context, host: ServerExtensionHost): string | undefined {
  if (!host.signIn) return 'people must sign in (run it as a server)'
  if (!host.databaseUrl) return 'Sessions must live in Postgres'
  if (!ctx.get('effects', false)) return 'the control loop (ctx.effects) is not mounted'
  return undefined
}

/**
 * The super-agent on a tnega server: one Desk per signed-in account, its
 * Sources, engine, routes and the Desk screen at `/virga/`. `VIRGA=off` (or
 * the old `TNEGA_DESK=off`) leaves it out.
 */
export function virga(options: VirgaOptions = {}): ServerExtension {
  return {
    name: 'virga',
    async apply(ctx: Context, host: ServerExtensionHost) {
      if ((host.setting('VIRGA') ?? host.setting('TNEGA_DESK')) === 'off') return
      const missing = missingForDesk(ctx, host)
      if (missing) {
        console.warn(`[virga] the Desk is off: ${missing}`)
        return
      }
      const publicUrl = host.setting('TNEGA_PUBLIC_URL')
      const githubApiBase = options.githubApiBase ?? githubApiFrom(host.setting('VIRGA_GITHUB_API'))
      const extraSources = deskSourcesFrom(host.setting('VIRGA_SOURCES') ?? host.setting('TNEGA_DESK_SOURCES'))
      // Before the engine starts: a Desk effect from before a restart may make a Project host at once.
      ctx.fiber.effect(() => host.addProjectExtensions(deskProjectExtensions(() => ctx.get('desk'))), 'desk project tools')
      const spec: DeskCapabilitySpec = {
        ...(options.sql ? { sql: options.sql } : host.databaseUrl ? { url: host.databaseUrl } : {}),
        ...(githubApiBase ? { githubApiBase } : {}),
        ...(options.passMs !== undefined ? { passMs: options.passMs } : {}),
        host: (workspace: string) => host.projectHost(workspace),
        owner: req => {
          const member = host.member(req)
          return member ? { accountId: member.accountId, workspace: member.workspace } : undefined
        },
        findAccount: async (loginOrId: string) => {
          const account = await ctx.get('accounts', false)?.findAccount(loginOrId)
          return account ? { id: account.id, name: account.name, disabled: account.disabled } : undefined
        },
        githubToken: (workspace: string) => host.secret(workspace, GITHUB_TOKEN_SECRET),
        secret: (workspace: string, name: string) => host.secret(workspace, name),
        rememberSecret: (workspace: string, name: string, value: string) => host.rememberSecret(workspace, name, value),
        forgetSecret: (workspace: string, name: string) => host.forgetSecret(workspace, name),
        extraSources,
        ...(publicUrl ? { publicUrl } : {}),
        ...(host.setting('VIRGA_ALLOW_PRIVATE_HOSTS') === '1' ? { allowPrivateHosts: true } : {}),
        commands: commandsStatus(name => host.setting(name)),
        probeModel: () => probeModel(),
      }
      await ctx.plugin(deskCapability, spec)
      const webRoot = options.webRoot ?? defaultWebRoot()
      if (!existsSync(join(webRoot, 'index.html'))) console.warn(`[virga] no Desk screen at ${webRoot}: run pnpm build`)
      await ctx.plugin(virgaWeb, { root: webRoot })
      console.log(`[virga] the Desk is on: ${['GitHub', ...extraSources.map(kind => SOURCE_TITLES[kind])].join(', ')} webhooks reach /hooks/<id>; the Desk screen is at /virga/`)
    },
  }
}

export const name = '@virga/server'
