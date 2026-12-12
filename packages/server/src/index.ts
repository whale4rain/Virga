import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@tnega/core'
import type { ServerExtension, ServerExtensionHost } from '@tnega/host'
import { GITHUB_TOKEN_SECRET } from '@tnega/runtime'
import type { SqlClient } from '@virga/desk-store-pg'
import { deskCapability, deskProjectExtensions, deskSourcesFrom, type DeskCapabilitySpec, type DeskExtraSource } from './capability.js'
import { virgaWeb } from './web.js'

export * from './capability.js'
export * from './web.js'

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
      const extraSources = deskSourcesFrom(host.setting('VIRGA_SOURCES') ?? host.setting('TNEGA_DESK_SOURCES'))
      // Before the engine starts: a Desk effect from before a restart may make a Project host at once.
      ctx.fiber.effect(() => host.addProjectExtensions(deskProjectExtensions(() => ctx.get('desk'))), 'desk project tools')
      const spec: DeskCapabilitySpec = {
        ...(options.sql ? { sql: options.sql } : host.databaseUrl ? { url: host.databaseUrl } : {}),
        ...(options.githubApiBase ? { githubApiBase: options.githubApiBase } : {}),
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
        extraSources,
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
