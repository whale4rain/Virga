import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@tnega/core'
import type { ServerExtension, ServerExtensionHost } from '@tnega/host'
import type { SqlClient } from '@virga/desk-store-pg'
import { GITHUB_TOKEN_SECRET, deskCapability, deskProjectExtensions, deskSourcesFrom, serverSecrets, type DeskCapabilitySpec, type DeskExtraSource } from './capability.js'
import { terminalsWithoutServerKeys, withoutServerKeys } from './child-env.js'
import { smtpSender } from '@virga/desk-digest'
import { cachedBalance, configuredModelPrice, modelBalance } from './balance.js'
import { resolveTnegaHome } from '@tnega/home'
import { defaultServerDir } from '@tnega/cli/server-command'
import { systemConfigPath } from '@tnega/config'
import { formatDeskLog } from '@virga/desk'
import { DESK_SCHEMA_VERSION, probeDeskDatabase } from '@virga/desk-store-pg'
import { makeBackup, scheduleBackups, type BackupPlan } from './backup.js'
import { commandsStatus } from './commands.js'
import { probeModel } from './model-probe.js'
import { virgaWeb } from './web.js'

export * from './capability.js'
export * from './web.js'
export * from './health.js'
export * from './balance.js'
export * from './backup.js'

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
        ...(host.setting('VIRGA_PUSH_SUBJECT') ? { pushSubject: host.setting('VIRGA_PUSH_SUBJECT') ?? '' } : {}),
        ...(() => {
          // A push service beyond the browsers' own, such as a self-hosted one: VIRGA_PUSH_HOSTS=push.example.org,.push.example.net
          const hosts = (host.setting('VIRGA_PUSH_HOSTS') ?? '').split(',').map(entry => entry.trim().toLowerCase()).filter(Boolean)
          return hosts.length ? { pushHosts: hosts } : {}
        })(),
        ...(() => {
          // The daily digest's mail: VIRGA_SMTP_URL (smtps://user:password@host:465) from VIRGA_MAIL_FROM.
          const url = host.setting('VIRGA_SMTP_URL')
          const from = host.setting('VIRGA_MAIL_FROM')
          return url && from ? { mail: smtpSender(url, from) } : {}
        })(),
        ...await configuredModelPrice().then(price => price ? { modelPrice: price } : {}).catch(() => ({})),
        // The provider's balance, every 10 minutes, so the owner hears before it runs out (VIRGA_BALANCE=off: never).
        ...(host.setting('VIRGA_BALANCE') !== 'off' ? { balance: cachedBalance(() => modelBalance(withSetting(process.env, 'VIRGA_BALANCE_URL', host.setting('VIRGA_BALANCE_URL')))) } : {}),
        ...(() => {
          const warn = Number(host.setting('VIRGA_BALANCE_WARN'))
          return Number.isFinite(warn) && warn > 0 ? { balanceWarn: warn } : {}
        })(),
        serverSecrets: settingSecrets(name => host.setting(name)),
      }
      // Works' commands and Workbench terminals on this machine start without the server's own keys, unless VIRGA_COMMAND_ENV=all.
      if (host.setting('VIRGA_COMMAND_ENV') !== 'all') {
        const held = [...serverSecrets(process.env), ...spec.serverSecrets ?? []]
        ctx.fiber.effect(() => withoutServerKeys(() => held), 'commands without server keys')
        ctx.fiber.effect(() => terminalsWithoutServerKeys(() => held), 'terminals without server keys')
      }
      // A backup a day of everything the server keeps, unless VIRGA_BACKUP=off.
      if (host.databaseUrl && !options.sql && host.setting('VIRGA_BACKUP') !== 'off') {
        const plan = backupPlan(host.databaseUrl, name => host.setting(name))
        // An upgrade that moves the Desk's tables starts from a backup taken just before.
        const { version } = await probeDeskDatabase(host.databaseUrl)
        if (version !== undefined && version < DESK_SCHEMA_VERSION) {
          try {
            const made = await makeBackup(plan)
            console.log(`[virga] backup before the Desk's tables move from version ${version} to ${DESK_SCHEMA_VERSION}: ${made.file}`)
          } catch (error) {
            throw new Error(`could not back up before the Desk's tables move from version ${version} to ${DESK_SCHEMA_VERSION} (${error instanceof Error ? error.message.split('\n')[0] : String(error)}). Fix that (pnpm virga backup shows it), or set VIRGA_BACKUP=off to upgrade without a backup.`, { cause: error })
          }
        }
        const keep = Number(host.setting('VIRGA_BACKUP_KEEP') ?? 7)
        const backups = scheduleBackups({
          plan,
          keep: Number.isInteger(keep) && keep > 0 ? keep : 7,
          claim: async () => {
            const leases = ctx.get('leases', false)
            if (!leases) return async () => undefined
            const claimed = await leases.claim('virga:backup', { ttlMs: 30 * 60_000 })
            return claimed.held ? async () => { await leases.release(claimed.grant) } : undefined
          },
          log: (level, text) => {
            const line = formatDeskLog({ level, text }, Date.now())
            if (level === 'info') console.log(line)
            else console.warn(line)
          },
        })
        ctx.fiber.effect(() => () => backups.stop(), 'virga backups')
        spec.backups = () => backups.status()
      }
      await ctx.plugin(deskCapability, spec)
      const webRoot = options.webRoot ?? defaultWebRoot()
      if (!existsSync(join(webRoot, 'index.html'))) console.warn(`[virga] no Desk screen at ${webRoot}: run pnpm build`)
      await ctx.plugin(virgaWeb, { root: webRoot })
      console.log(`[virga] the Desk is on: ${['GitHub', ...extraSources.map(kind => SOURCE_TITLES[kind])].join(', ')} webhooks reach /hooks/<id>; the Desk screen is at /virga/`)
    },
  }
}

/** The environment with one setting from server.env added, when it has one. */
function withSetting(env: NodeJS.ProcessEnv, name: string, value: string | undefined): NodeJS.ProcessEnv {
  return value ? { ...env, [name]: value } : env
}

/** The server's own secrets among its settings: the master key and the database password. */
export function settingSecrets(setting: (name: string) => string | undefined): string[] {
  const out: string[] = []
  const master = setting('TNEGA_MASTER_KEY')
  if (master) out.push(master)
  for (const name of ['DATABASE_URL', 'TNEGA_GATEWAY_DATABASE_URL', 'VIRGA_SMTP_URL']) {
    const url = setting(name)
    try {
      const password = url ? decodeURIComponent(new URL(url).password) : ''
      if (password.length >= 8) out.push(password)
    } catch {
      // Not a URL: nothing to take from it.
    }
  }
  return out
}

/** What a backup takes on this server, from its settings: `VIRGA_BACKUP_DIR`, default `<tnega home>/backups`. */
export function backupPlan(databaseUrl: string, setting: (name: string) => string | undefined): BackupPlan {
  const home = resolveTnegaHome()
  const serverDir = defaultServerDir(process.env)
  const membersRoot = resolve(setting('TNEGA_MEMBERS_ROOT') ?? join(serverDir, 'members'))
  return {
    databaseUrl, home, serverDir, membersRoot,
    configFile: systemConfigPath(),
    dir: resolve(setting('VIRGA_BACKUP_DIR') ?? join(home, 'backups')),
    ...(() => {
      const passphrase = setting('VIRGA_BACKUP_PASSPHRASE')
      return passphrase ? { passphrase } : {}
    })(),
  }
}

export const name = '@virga/server'
