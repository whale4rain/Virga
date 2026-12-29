import { mkdir } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { HttpError } from '@tnega/web-kit'
import { GITHUB_TOKEN_SECRET } from '@tnega/runtime'
import type { Context, Plugin } from '@tnega/core'
import { deskRole, formatDeskLog, type DeskLog, type DeskRecord, type ModelPrice, type DeskRole, type DeskService, type SourceRecord } from '@virga/desk'
import { deskEngine } from '@virga/desk-engine'
import { deskRoutes } from '@virga/desk-routes'
import { deskPush, makeVapidKeys, type VapidKeys } from '@virga/desk-push'
import { deskDigest, type MailSender } from '@virga/desk-digest'
import { sourceCalendar } from '@virga/source-calendar'
import { sourceFeishu } from '@virga/source-feishu'
import { sourceGithub } from '@virga/source-github'
import { sourceListeners } from '@virga/source-listeners'
import { sourceMail } from '@virga/source-mail'
import { sourceSlack } from '@virga/source-slack'
import { sources } from '@virga/sources'
import { deskStorePg, type SqlClient } from '@virga/desk-store-pg'
import { deskThreads, type DeskProjectHost } from '@virga/desk-threads'
import type { ProjectKind, ProjectRecord } from '@tnega/project'
import type { ProjectExtension } from '@tnega/project-host'
import { MAX_SLOTS } from '@virga/policy'
import type { BackupStatus } from './backup.js'
import type { ModelBalance } from './balance.js'
import { coordinatorFailure, deskHealth, type CommandsStatus, type DeskCheck } from './health.js'

/**
 * How long a Desk's health answer is reused: long enough that several tabs asking at once read the
 * coordinator's session once, short enough that a screen asking right after a failed turn sees it.
 */
const HEALTH_CACHE_MS = 1_000
import { deskRouteTools } from '@virga/tool-desk-route'
import { workTools } from '@virga/tool-work'

/** Source kinds besides GitHub a server may turn on; `lark` is Feishu's international API. */
export type DeskExtraSource = 'slack' | 'feishu' | 'lark' | 'mail' | 'calendar'

/** The token GitHub replies are written with: tnega's own name, the one its threads push with. */
export { GITHUB_TOKEN_SECRET }
/** The secrets in a Desk folder that its Sources write with. */
export const SLACK_BOT_TOKEN_SECRET = 'SLACK_BOT_TOKEN'
/** Slack's app-level token (`xapp-…`), for a Source on Socket Mode. */
export const SLACK_APP_TOKEN_SECRET = 'SLACK_APP_TOKEN'
export const FEISHU_APP_SECRET = 'FEISHU_APP_SECRET'
/** The IMAP app password a mail Source reads and saves drafts with. */
export const MAIL_PASSWORD_SECRET = 'MAIL_PASSWORD'
/** The CalDAV app password a calendar Source reads with. */
export const CALDAV_PASSWORD_SECRET = 'CALDAV_PASSWORD'
const LARK_API = 'https://open.larksuite.com/open-apis'

/** Reads `VIRGA_SOURCES` (`slack,feishu`); unknown names are a setup mistake and say so. */
export function deskSourcesFrom(value: string | undefined): DeskExtraSource[] {
  const out: DeskExtraSource[] = []
  for (const raw of (value ?? '').split(',')) {
    const name = raw.trim().toLowerCase()
    if (!name || name === 'github') continue
    if (name !== 'slack' && name !== 'feishu' && name !== 'lark' && name !== 'mail' && name !== 'calendar') throw new TypeError(`VIRGA_SOURCES: ${name} is not a Source kind (slack, feishu, lark, mail, calendar)`)
    if (!out.includes(name)) out.push(name)
  }
  if (out.includes('feishu') && out.includes('lark')) throw new TypeError('VIRGA_SOURCES: choose feishu or lark, not both')
  return out
}

/** The Project host calls a Desk needs: find, make and mount its project. */
export interface DeskHost extends DeskProjectHost {
  list(): Promise<ProjectRecord[]>
  create(input: { name: string; kind?: ProjectKind }): Promise<ProjectRecord>
}

export interface DeskCapabilitySpec {
  /** The database the Desk lives in: the server's, with its effects queue. */
  url?: string
  /** A database client the caller owns, instead of `url` (PGlite in tests). */
  sql?: SqlClient
  /** GitHub's REST API, when not `https://api.github.com` (GitHub Enterprise; a test's mock). */
  githubApiBase?: string
  /** Where a Work's repository is cloned from, when not the web address that goes with `githubApiBase` (a test's local repositories). */
  githubCloneBase?: string
  /** Where Slack's Web API is (a test's mock server); Slack's own by default. */
  slackApiBase?: string
  /** How often the engine's pass runs; default 2 s. */
  passMs?: number
  /** The Project host of a folder: the same one the HTTP routes use. */
  host(workspace: string): Promise<DeskHost>
  /** Secrets from the server's settings (server.env) that are not in its environment. */
  serverSecrets?: string[]
  /** The server's automatic backups, for the health list. */
  backups?: () => Promise<BackupStatus>
  /** The model provider's balance, when it tells one; and below how much to warn. */
  balance?: () => Promise<ModelBalance | undefined>
  balanceWarn?: number
  /** Who pushes come from, for the push services (`VIRGA_PUSH_SUBJECT`): `mailto:` or https. */
  pushSubject?: string
  /** Sends the daily digest's mail (`VIRGA_SMTP_URL`); absent, the digest cannot be turned on. */
  mail?: MailSender
  /** The model's own price, when known (DeepSeek's API): usage then carries its cost. */
  modelPrice?: ModelPrice
  /** Where the Desk's log lines go; default: the server's stdout and stderr. */
  log?: (entry: DeskLog) => void
  /** An account on this server by login or id: to share a Desk, and to name a shared Desk's owner. */
  findAccount?(loginOrId: string): Promise<{ id: string; name: string; disabled: boolean } | undefined>
  /** The signed-in person's account and the folder their Desk lives in; `undefined` signed out. */
  owner(req: IncomingMessage): { accountId: string; workspace: string } | undefined
  /** The token replies on GitHub are written with, from the Desk folder's remembered secrets. */
  githubToken(workspace: string): Promise<string | undefined>
  /** Source kinds besides GitHub, from `VIRGA_SOURCES`; none by default. */
  extraSources?: readonly DeskExtraSource[]
  /** A secret remembered in a Desk folder: the Slack bot token, the Feishu App Secret. */
  secret?(workspace: string, name: string): Promise<string | undefined>
  /** Remembers a key the owner typed on the Desk screen in the Desk's folder; absent, keys are set elsewhere only. */
  rememberSecret?(workspace: string, name: string, value: string): Promise<void>
  forgetSecret?(workspace: string, name: string): Promise<boolean>
  /** The server's public URL (`TNEGA_PUBLIC_URL`): whether platforms can reach its webhooks. */
  publicUrl?: string
  /** One tiny request to the model, asked while it refuses the account; `undefined` when it answers. */
  probeModel?: () => Promise<string | undefined>
  /** Whether Works can run commands on this server, for the health list. */
  commands?: () => Promise<CommandsStatus>
  /** Mail and calendar Sources may name hosts on the server's own network (`VIRGA_ALLOW_PRIVATE_HOSTS=1`). */
  allowPrivateHosts?: boolean
}

/** The keys a Source needs to work: the kind's, and Socket Mode's app token. */
export function keysFor(source: SourceRecord): string[] {
  const names = DESK_KEYS.filter(key => key.kinds.includes(source.kind) && key.name !== SLACK_APP_TOKEN_SECRET).map(key => key.name)
  if (source.kind === 'slack' && source.config.connection === 'socket') names.push(SLACK_APP_TOKEN_SECRET)
  return names
}

/** The keys a Desk's Sources write or listen with, and the Source kinds each is for. */
export const DESK_KEYS: ReadonlyArray<{ name: string; kinds: readonly string[]; title: string }> = [
  { name: GITHUB_TOKEN_SECRET, kinds: ['github'], title: 'GitHub token: replies on issues and pull requests' },
  { name: SLACK_BOT_TOKEN_SECRET, kinds: ['slack'], title: 'Slack bot token (xoxb-…): replies in threads' },
  { name: SLACK_APP_TOKEN_SECRET, kinds: ['slack'], title: 'Slack app-level token (xapp-…): Socket Mode only' },
  { name: FEISHU_APP_SECRET, kinds: ['feishu'], title: 'Feishu / Lark App Secret' },
  { name: MAIL_PASSWORD_SECRET, kinds: ['mail'], title: 'Mail app password (IMAP)' },
  { name: CALDAV_PASSWORD_SECRET, kinds: ['calendar'], title: 'Calendar app password (CalDAV)' },
]

/**
 * The super-agent Desk on a server (docs/plans/super-agent-backend.md, SA0 +
 * SA1): its Postgres store, the Source kinds (GitHub), the engine, the
 * executor adapter that reaches the Desk's project, and its routes. Needs
 * `ctx.effects` and `ctx.webServer`. The Project host gets the Desk's tools
 * through {@link deskProjectExtensions}.
 *
 * A person's Desk is made on first use: a project of kind `desk` in their
 * folder, whose id is the Desk's id.
 */
export const deskCapability: Plugin = {
  name: 'capability:desk',
  async apply(ctx: Context, spec: DeskCapabilitySpec) {
    await ctx.plugin(deskStorePg, spec.sql ? { sql: spec.sql } : { ...(spec.url ? { url: spec.url } : {}) })
    await ctx.plugin(sources)
    await ctx.plugin(sourceGithub, {
      token: async (source: SourceRecord) => {
        const desk = await ctx.get('desk', false)?.desk(source.deskId)
        return desk ? await spec.githubToken(desk.workspace) : undefined
      },
      ...(spec.githubApiBase ? { apiBase: spec.githubApiBase } : {}),
      ...(spec.githubCloneBase ? { cloneBase: spec.githubCloneBase } : {}),
    })
    const folderSecret = async (source: SourceRecord, name: string): Promise<string | undefined> => {
      const desk = await ctx.get('desk', false)?.desk(source.deskId)
      return desk ? await spec.secret?.(desk.workspace, name) : undefined
    }
    const extra = spec.extraSources ?? []
    if (extra.includes('slack')) {
      await ctx.plugin(sourceSlack, {
        token: (source: SourceRecord) => folderSecret(source, SLACK_BOT_TOKEN_SECRET),
        appToken: (source: SourceRecord) => folderSecret(source, SLACK_APP_TOKEN_SECRET),
        ...(spec.slackApiBase ? { apiBase: spec.slackApiBase } : {}),
      })
    }
    if (extra.includes('feishu') || extra.includes('lark')) {
      await ctx.plugin(sourceFeishu, {
        appSecret: (source: SourceRecord) => folderSecret(source, FEISHU_APP_SECRET),
        ...(extra.includes('lark') ? { apiBase: LARK_API } : {}),
      })
    }
    const allowPrivateHosts = spec.allowPrivateHosts === true
    if (extra.includes('mail')) await ctx.plugin(sourceMail, { password: (source: SourceRecord) => folderSecret(source, MAIL_PASSWORD_SECRET), allowPrivateHosts })
    if (extra.includes('calendar')) await ctx.plugin(sourceCalendar, { password: (source: SourceRecord) => folderSecret(source, CALDAV_PASSWORD_SECRET), allowPrivateHosts })
    const commands = spec.commands
    // One line each in the server's log (journalctl for a systemd unit): what failed and why.
    const log = spec.log ?? ((entry: DeskLog) => {
      const line = formatDeskLog(entry, Date.now())
      if (entry.level === 'info') console.log(line)
      else console.warn(line)
    })
    await ctx.plugin(deskEngine, {
      log,
      ...(spec.modelPrice ? { modelCurrency: spec.modelPrice.currency } : {}),
      pushes: Boolean(spec.secret && spec.rememberSecret),
      // Never posted outside: the Desk's saved keys, and the server's own from its environment.
      secrets: async (record: DeskRecord, sources: readonly SourceRecord[]) => {
        const names = new Set<string>([GITHUB_TOKEN_SECRET])
        for (const source of sources) for (const name of keysFor(source)) names.add(name)
        const values: string[] = []
        for (const name of names) {
          const value = name === GITHUB_TOKEN_SECRET ? await spec.githubToken(record.workspace) : await spec.secret?.(record.workspace, name)
          if (value) values.push(value)
        }
        return [...values, ...serverSecrets(process.env), ...spec.serverSecrets ?? []]
      },
      ...(spec.passMs !== undefined ? { passMs: spec.passMs } : {}),
      ...(commands ? { capabilities: async () => ({ commands: await commands() }) } : {}),
      coordinatorError: (deskId: string) => coordinatorFailure(ctx, deskId, spec.host),
      ...(spec.probeModel ? { probeModel: spec.probeModel } : {}),
    })
    await ctx.plugin(deskThreads, { host: spec.host, log, ...(spec.modelPrice ? { price: spec.modelPrice } : {}) })
    // Sources on Socket Mode or a long connection: one listener each in the cluster.
    await ctx.plugin(sourceListeners, {
      report: (problem: string, source?: SourceRecord) => console.warn(source ? `[virga] ${source.kind} Source ${source.name}: ${problem}` : `[virga] Source listeners: ${problem}`),
    })
    const making = new Map<string, Promise<string>>()
    const healthCache = new Map<string, { at: number; checks: Promise<DeskCheck[]> }>()
    // A key saved or a Source added shows at once, not after the cache runs out.
    ctx.fiber.effect(() => ctx.get('desk').watch(change => { healthCache.delete(change.deskId) }), 'desk health cache')
    const deskOf = async (accountId: string, workspace: string): Promise<string> => {
      // An owner's or a new member's folder may not exist yet.
      await mkdir(workspace, { recursive: true })
      const host = await spec.host(workspace)
      const found = (await host.list()).find(record => record.kind === 'desk')
      const record = found ?? await host.create({ name: 'Desk', kind: 'desk' })
      await ctx.get('desk').ensureDesk({ id: record.id, workspace, owner: accountId })
      return record.id
    }
    const ownDesk = async (accountId: string, workspace: string): Promise<string> => {
      // One Desk per account: two first requests at once make one.
      let pending = making.get(accountId)
      if (!pending) {
        pending = deskOf(accountId, workspace)
        making.set(accountId, pending)
        void pending.finally(() => { if (making.get(accountId) === pending) making.delete(accountId) }).catch(() => undefined)
      }
      return await pending
    }
    const deskFor = async (req: IncomingMessage): Promise<{ deskId: string; accountId: string; role: DeskRole } | undefined> => {
      const owner = spec.owner(req)
      if (!owner) return undefined
      // A Desk shared with this account, when the request names one.
      const asked = req.headers['x-virga-desk']
      const wanted = typeof asked === 'string' ? asked.trim() : ''
      if (wanted) {
        const shared = await ctx.get('desk').desk(wanted)
        const role = shared ? deskRole(shared, owner.accountId) : undefined
        if (shared && role) return { deskId: shared.id, accountId: owner.accountId, role }
        throw new HttpError(404, 'no such Desk for this account')
      }
      return { deskId: await ownDesk(owner.accountId, owner.workspace), accountId: owner.accountId, role: 'owner' as const }
    }
    await ctx.plugin(deskRoutes, {
      available: (req: IncomingMessage) => spec.owner(req) !== undefined,
      deskFor,
      desksFor: async (req: IncomingMessage) => {
        const owner = spec.owner(req)
        if (!owner) return []
        await ownDesk(owner.accountId, owner.workspace)
        const out: { id: string; role: DeskRole; name: string }[] = []
        for (const record of await ctx.get('desk').desksOf(owner.accountId)) {
          const role = deskRole(record, owner.accountId)
          if (!role) continue
          const account = await spec.findAccount?.(record.owner)
          out.push({ id: record.id, role, name: account?.name ?? record.owner })
        }
        return out
      },
      ...(spec.findAccount ? { findAccount: spec.findAccount } : {}),
      ...(spec.publicUrl ? { publicUrl: spec.publicUrl } : {}),
      health: (deskId: string) => {
        // It reads the coordinator's whole session: a screen asking often gets the answer from a few seconds ago.
        const cached = healthCache.get(deskId)
        if (cached && cached.at > Date.now() - HEALTH_CACHE_MS) return cached.checks
        const checks = deskHealth(ctx, deskId, {
          host: spec.host,
          secret: async (workspace: string, name: string) => name === GITHUB_TOKEN_SECRET ? await spec.githubToken(workspace) : await spec.secret?.(workspace, name),
          keyFor: keysFor,
          ...(spec.publicUrl ? { publicUrl: spec.publicUrl } : {}),
          ...(spec.commands ? { commands: spec.commands } : {}),
          ...(spec.backups ? { backups: spec.backups } : {}),
          ...(spec.balance ? { balance: spec.balance } : {}),
          ...(spec.balanceWarn !== undefined ? { balanceWarn: spec.balanceWarn } : {}),
          away: { push: Boolean(spec.secret && spec.rememberSecret), mail: spec.mail !== undefined },
        })
        healthCache.set(deskId, { at: Date.now(), checks })
        void checks.catch(() => healthCache.delete(deskId))
        return checks
      },
      ...(spec.rememberSecret && spec.forgetSecret && spec.secret ? { keys: deskKeys(ctx, deskId => healthCache.delete(deskId), spec.secret, spec.rememberSecret, spec.forgetSecret) } : {}),
    })
    // Away from the screen: pushes to people's devices, and the owner's daily mail.
    const secret = spec.secret
    const remember = spec.rememberSecret
    if (secret && remember) {
      await ctx.plugin(deskPush, {
        deskFor,
        vapid: async (deskId: string) => {
          const record = await ctx.get('desk').desk(deskId)
          if (!record) throw new Error(`no Desk ${deskId}`)
          return await vapidKeys(record.workspace, secret, remember)
        },
        subject: spec.pushSubject ?? (spec.publicUrl?.startsWith('https://') ? spec.publicUrl : 'mailto:virga@localhost.invalid'),
        log,
      })
    }
    const base = spec.publicUrl?.replace(/\/+$/u, '')
    await ctx.plugin(deskDigest, {
      deskFor,
      ...(spec.mail ? { send: spec.mail } : {}),
      ...(base ? { screenUrl: `${base}/virga/` } : {}),
      log,
    })
  },
}

/** A Desk's VAPID keys, made once and kept sealed in its folder's remembered secrets. */
const vapidMade = new Map<string, Promise<VapidKeys>>()
async function vapidKeys(
  workspace: string,
  secret: (workspace: string, name: string) => Promise<string | undefined>,
  remember: (workspace: string, name: string, value: string) => Promise<void>,
): Promise<VapidKeys> {
  const saved = await secret(workspace, VAPID_SECRET)
  if (saved) {
    const parsed: unknown = JSON.parse(saved)
    const publicKey: unknown = typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'publicKey') : undefined
    const privateKey: unknown = typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'privateKey') : undefined
    if (typeof publicKey === 'string' && typeof privateKey === 'string') return { publicKey, privateKey }
  }
  // Two first uses at once make one pair.
  let making = vapidMade.get(workspace)
  if (!making) {
    making = (async () => {
      const keys = makeVapidKeys()
      await remember(workspace, VAPID_SECRET, JSON.stringify(keys))
      return keys
    })()
    vapidMade.set(workspace, making)
    void making.finally(() => vapidMade.delete(workspace)).catch(() => undefined)
  }
  return await making
}

/** Where a Desk's push keys are kept, among its folder's secrets. */
export const VAPID_SECRET = 'VIRGA_PUSH_VAPID'

/** The keys `GET`/`PUT`/`DELETE /api/desk/keys` show and keep, in the Desk's folder, for the kinds this server has. */
function deskKeys(
  ctx: Context,
  changed: (deskId: string) => void,
  read: (workspace: string, name: string) => Promise<string | undefined>,
  remember: (workspace: string, name: string, value: string) => Promise<void>,
  forget: (workspace: string, name: string) => Promise<boolean>,
) {
  const folder = async (deskId: string): Promise<string> => {
    const record = await ctx.get('desk').desk(deskId)
    if (!record) throw new HttpError(404, 'no such Desk')
    return record.workspace
  }
  const offered = () => {
    const kinds = new Set((ctx.get('sources', false)?.kinds() ?? []).map(kind => kind.kind))
    return DESK_KEYS.filter(key => key.kinds.some(kind => kinds.has(kind)))
  }
  const known = (name: string) => {
    const key = offered().find(entry => entry.name === name)
    if (!key) throw new HttpError(404, `${name} is not a key this server's Sources use`)
    return key
  }
  return {
    async list(deskId: string) {
      const workspace = await folder(deskId)
      return await Promise.all(offered().map(async key => ({ name: key.name, title: key.title, kinds: [...key.kinds], saved: Boolean(await read(workspace, key.name)) })))
    },
    async set(deskId: string, name: string, value: string) {
      known(name)
      await remember(await folder(deskId), name, value)
      changed(deskId)
    },
    async forget(deskId: string, name: string) {
      known(name)
      const gone = await forget(await folder(deskId), name)
      changed(deskId)
      return gone
    },
  }
}

/**
 * The Desk's coordinator and Work tools, for a Project host's `extensions`.
 * Hand them to the hosts before mounting {@link deskCapability}: a Desk effect
 * left from before a restart may make a host as soon as the engine starts.
 */
export function deskProjectExtensions(deskOf: () => DeskService): ProjectExtension[] {
  return [deskRouteTools(deskOf), workTools(deskOf), deskThreadLimit]
}

/**
 * The Desk counts its own slots (a Policy's `limits.slots`, plus one for
 * people's asks), so its Project never stops a Work's launch at the host's
 * smaller default.
 */
export const deskThreadLimit: ProjectExtension = {
  name: 'desk-thread-limit',
  maxChildren: record => record.kind === 'desk' ? MAX_SLOTS + 1 : undefined,
  apply: () => undefined,
}

/** The values in the server's environment that are keys: a name ending in KEY, TOKEN, SECRET or PASSWORD. */
export function serverSecrets(env: NodeJS.ProcessEnv): string[] {
  // Not a path or words: a `*_KEY` that names a file would block every reply that names it.
  return Object.entries(env).flatMap(([name, value]) => {
    const held = value?.trim() ?? ''
    return /(?:KEY|TOKEN|SECRET|PASSWORD)$/u.test(name) && held.length >= 8 && !/[\s/\\]/u.test(held) ? [held] : []
  })
}
