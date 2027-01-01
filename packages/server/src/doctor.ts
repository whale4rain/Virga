import { existsSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultServerDir, loadServerSettings } from '@tnega/cli/server-command'
import { effectiveLlmConfig, readSystemConfig, systemConfigPath } from '@tnega/config'
import { DESK_SCHEMA_VERSION, probeDeskDatabase } from '@virga/desk-store-pg'
import { deskSourcesFrom } from './capability.js'
import { unreachable } from './health.js'
import { defaultWebRoot, githubApiFrom } from './index.js'

/** One thing `virga doctor` looked at: fine, worth knowing (`warn`), or in the way of starting (`fail`). */
export interface DoctorCheck {
  status: 'ok' | 'warn' | 'fail'
  title: string
  /** What to do about it, as a command or a setting. */
  fix?: string
}

function hasCommand(name: string): boolean {
  return (process.env.PATH ?? '').split(delimiter).some(folder => folder && existsSync(join(folder, process.platform === 'win32' ? `${name}.exe` : name)))
}

export interface DoctorInput {
  env: NodeJS.ProcessEnv
  /** Node's version (`process.versions.node`). */
  node: string
  /** Whether a file exists; tests pass their own. */
  exists?: (path: string) => boolean
  /** Opens the database and reads the Desk's schema version; tests pass their own. */
  probe?: (url: string) => Promise<{ version?: number }>
  /** Whether a command is on the PATH; tests pass their own. */
  hasCommand?: (name: string) => boolean
  /** Whether the server will have a model key; tests pass their own. */
  modelKey?: (env: NodeJS.ProcessEnv) => Promise<boolean>
  /** This checkout's root; default the repository this file is in. */
  root?: string
}

const POSTGRES_HINT = 'docker compose up -d db, then pnpm virga server init --database-url postgresql://virga:virga@localhost:5432/virga'

async function configuredModelKey(env: NodeJS.ProcessEnv): Promise<boolean> {
  const config = existsSync(systemConfigPath()) ? await readSystemConfig() : {}
  return effectiveLlmConfig(config, env).apiKeySet
}

/** A database URL as it may be shown: no user, no password, in the address or its query. */
export function withoutLogin(url: string): string {
  try {
    const parsed = new URL(url)
    parsed.username = ''
    parsed.password = ''
    for (const key of [...parsed.searchParams.keys()]) if (/pass|user|key|secret/iu.test(key)) parsed.searchParams.delete(key)
    return parsed.toString()
  } catch {
    return 'DATABASE_URL'
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** What stands between this checkout and a working Desk, in the order a new person meets it. Reads only. */
export async function doctor(input: DoctorInput): Promise<DoctorCheck[]> {
  const exists = input.exists ?? existsSync
  const root = input.root ?? resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
  const checks: DoctorCheck[] = []
  const major = Number(input.node.split('.')[0])
  checks.push(major >= 22
    ? { status: 'ok', title: `Node ${input.node}` }
    : { status: 'fail', title: `Node ${input.node} is too old`, fix: 'install Node 22 or newer' })
  if (!exists(join(root, 'tnega', 'package.json'))) {
    checks.push({ status: 'fail', title: 'tnega is missing from tnega/', fix: 'git submodule update --init' })
  }
  const tnegaWeb = join(root, 'tnega', 'apps', 'web', 'dist', 'index.html')
  const deskWeb = join(input.env.VIRGA_WEB_ROOT ? resolve(input.env.VIRGA_WEB_ROOT) : defaultWebRoot(), 'index.html')
  checks.push(exists(tnegaWeb) && exists(deskWeb)
    ? { status: 'ok', title: 'The sign-in app and the Desk screen are built' }
    : { status: 'fail', title: `${exists(tnegaWeb) ? 'The Desk screen' : 'tnega\'s sign-in app'} is not built: invite links and /virga/ would answer 404`, fix: 'pnpm build' })

  const dir = defaultServerDir(input.env)
  let databaseUrl: string | undefined
  let publicUrl: string | undefined
  let file: Readonly<Record<string, string>> = {}
  try {
    const settings = await loadServerSettings(dir, input.env)
    databaseUrl = settings.databaseUrl
    publicUrl = settings.publicUrl
    file = settings.file
    checks.push({ status: 'ok', title: `Settings in ${join(dir, 'server.env')}` })
  } catch (error) {
    checks.push({ status: 'fail', title: `No server settings yet (${message(error)})`, fix: `a Postgres 16 database, then pnpm virga server init --database-url <url>; on this machine: ${POSTGRES_HINT}` })
  }
  if (databaseUrl && (input.env.VIRGA_BACKUP ?? file.VIRGA_BACKUP) !== 'off') {
    const dump = (input.hasCommand ?? hasCommand)('pg_dump')
    checks.push(dump
      ? { status: 'ok', title: 'pg_dump is here: the server backs itself up daily' }
      : { status: 'warn', title: 'pg_dump is missing: the server cannot make its daily backup', fix: 'install the Postgres client tools of the database\'s version (apt install postgresql-client-16), or set VIRGA_BACKUP=off' })
  }
  if (databaseUrl) {
    const probe = input.probe ?? probeDeskDatabase
    try {
      const { version } = await probe(databaseUrl)
      if (version !== undefined && version > DESK_SCHEMA_VERSION) {
        checks.push({ status: 'fail', title: `The database's Desk tables are at version ${version}, newer than this Virga (${DESK_SCHEMA_VERSION})`, fix: 'run the newer Virga, or restore the backup taken before it' })
      } else {
        checks.push({ status: 'ok', title: version === undefined ? 'The database answers; the Desk makes its tables on first start' : version < DESK_SCHEMA_VERSION ? `The database answers; its Desk tables move from version ${version} to ${DESK_SCHEMA_VERSION} on start` : 'The database answers, and its Desk tables are up to date' })
      }
    } catch (error) {
      const where = withoutLogin(databaseUrl)
      checks.push({ status: 'fail', title: `The database at ${where} does not answer (${message(error)})`, fix: `start Postgres (${POSTGRES_HINT}), or fix DATABASE_URL in ${join(dir, 'server.env')}` })
    }
  }

  // The server reads a setting from the environment first, then server.env.
  const setting = (key: string): string | undefined => input.env[key]?.trim() || file[key]?.trim() || undefined
  try {
    const key = await (input.modelKey ?? configuredModelKey)(input.env)
    checks.push(key
      ? { status: 'ok', title: 'A model key is set' }
      : { status: 'fail', title: 'No model key: every turn would fail', fix: 'export DEEPSEEK_API_KEY=… (or OPENAI_API_KEY / TNEGA_API_KEY) before pnpm virga server start' })
  } catch (error) {
    checks.push({ status: 'fail', title: `The model settings file cannot be read (${message(error)})`, fix: `fix or move ${systemConfigPath()}` })
  }
  if ((input.env.HTTPS_PROXY || input.env.https_proxy) && input.env.NODE_USE_ENV_PROXY !== '1') {
    checks.push({ status: 'warn', title: 'HTTPS_PROXY is set, but Node\'s fetch ignores it', fix: 'export NODE_USE_ENV_PROXY=1' })
  }
  try {
    const sources = deskSourcesFrom(setting('VIRGA_SOURCES') ?? setting('TNEGA_DESK_SOURCES'))
    checks.push({ status: 'ok', title: `Sources on offer: GitHub${sources.map(kind => `, ${kind}`).join('')}` })
  } catch (error) {
    checks.push({ status: 'fail', title: message(error), fix: 'VIRGA_SOURCES=slack,feishu,mail,calendar (any of them), in server.env' })
  }
  try {
    githubApiFrom(setting('VIRGA_GITHUB_API'))
  } catch (error) {
    checks.push({ status: 'fail', title: message(error), fix: 'VIRGA_GITHUB_API=https://ghe.example.com/api/v3, in server.env' })
  }
  if (publicUrl && unreachable(publicUrl)) {
    checks.push({ status: 'warn', title: `GitHub and Slack cannot reach ${publicUrl}: webhooks will not arrive`, fix: 'set TNEGA_PUBLIC_URL to the public address, or add GitHub Sources with "connection": "poll"' })
  }
  if ((setting('VIRGA') ?? setting('TNEGA_DESK')) === 'off') {
    checks.push({ status: 'warn', title: 'VIRGA=off: the server starts without the Desk', fix: 'remove VIRGA=off from server.env' })
  }
  return checks
}

/** The checks as lines for a terminal: a mark, the title, and the fix under it. */
export function formatDoctor(checks: readonly DoctorCheck[]): string {
  const mark = { ok: 'ok  ', warn: 'note', fail: 'FIX ' } as const
  const lines = checks.flatMap(check => [`${mark[check.status]}  ${check.title}`, ...(check.fix && check.status !== 'ok' ? [`      ${check.fix}`] : [])])
  const failing = checks.filter(check => check.status === 'fail').length
  lines.push('', failing ? `${failing} thing${failing > 1 ? 's' : ''} to fix before pnpm virga server start.` : 'Ready: pnpm virga server start, then open the invite link it prints or <server>/virga/.')
  return `${lines.join('\n')}\n`
}
