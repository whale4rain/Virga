import { mkdir } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { HttpError } from '@tnega/web-kit'
import type { Context, Plugin } from '@tnega/core'
import { deskRole, type DeskRole, type DeskService, type SourceRecord } from '@virga/desk'
import { deskEngine } from '@virga/desk-engine'
import { deskRoutes } from '@virga/desk-routes'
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
import { deskRouteTools } from '@virga/tool-desk-route'
import { workTools } from '@virga/tool-work'

/** Source kinds besides GitHub a server may turn on; `lark` is Feishu's international API. */
export type DeskExtraSource = 'slack' | 'feishu' | 'lark' | 'mail' | 'calendar'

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
  /** How often the engine's pass runs; default 2 s. */
  passMs?: number
  /** The Project host of a folder: the same one the HTTP routes use. */
  host(workspace: string): Promise<DeskHost>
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
}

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
      })
    }
    if (extra.includes('feishu') || extra.includes('lark')) {
      await ctx.plugin(sourceFeishu, {
        appSecret: (source: SourceRecord) => folderSecret(source, FEISHU_APP_SECRET),
        ...(extra.includes('lark') ? { apiBase: LARK_API } : {}),
      })
    }
    if (extra.includes('mail')) await ctx.plugin(sourceMail, { password: (source: SourceRecord) => folderSecret(source, MAIL_PASSWORD_SECRET) })
    if (extra.includes('calendar')) await ctx.plugin(sourceCalendar, { password: (source: SourceRecord) => folderSecret(source, CALDAV_PASSWORD_SECRET) })
    await ctx.plugin(deskEngine, spec.passMs !== undefined ? { passMs: spec.passMs } : {})
    await ctx.plugin(deskThreads, { host: spec.host })
    // Sources on Socket Mode or a long connection: one listener each in the cluster.
    await ctx.plugin(sourceListeners, {
      report: (problem: string, source?: SourceRecord) => console.warn(source ? `[virga] ${source.kind} Source ${source.name}: ${problem}` : `[virga] Source listeners: ${problem}`),
    })
    const making = new Map<string, Promise<string>>()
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
    await ctx.plugin(deskRoutes, {
      available: (req: IncomingMessage) => spec.owner(req) !== undefined,
      deskFor: async (req: IncomingMessage) => {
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
      },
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
    })
  },
}

/**
 * The Desk's coordinator and Work tools, for a Project host's `extensions`.
 * Hand them to the hosts before mounting {@link deskCapability}: a Desk effect
 * left from before a restart may make a host as soon as the engine starts.
 */
export function deskProjectExtensions(deskOf: () => DeskService) {
  return [deskRouteTools(deskOf), workTools(deskOf)]
}
