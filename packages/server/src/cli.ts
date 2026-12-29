import { runServerCommand, terminalIo } from '@tnega/cli/server-command'
import { defaultServerDir, loadServerSettings } from '@tnega/cli/server-command'
import { backupsIn, checkBackup, makeBackup, restoreBackup } from './backup.js'
import { doctor, formatDoctor } from './doctor.js'
import { backupPlan, virga, type VirgaOptions } from './index.js'

const USAGE = `virga: tnega's server with the super-agent Desk

Usage: virga server <command>
       virga doctor          what stands between this checkout and a working Desk
       virga backup [--to <dir>]
                             one file with the database, server.env, the members'
                             folders and the model settings (the server also makes
                             one a day; VIRGA_BACKUP=off stops that)
       virga backup check [<file>]
                             restores a backup's database into a scratch database
                             and counts what is in it (default: the newest)
       virga restore <file> [--database-url <empty db>] [--home <dir>]
                             puts a backup back on a new machine; overwrites nothing

The \`tnega server\` commands init, start, user, invite and pair work here with
the same settings (server.env); \`start\` also mounts the Desk. \`deploy\` is
not offered: its image runs tnega alone. See docs/guide.md.
Settings it reads: VIRGA=off, VIRGA_SOURCES=slack,feishu|lark,mail,calendar,
VIRGA_GITHUB_API (GitHub Enterprise's REST API), VIRGA_ALLOW_PRIVATE_HOSTS=1
(mail and calendar Sources may name hosts on the server's own network),
VIRGA_BACKUP=off, VIRGA_BACKUP_DIR (default <tnega home>/backups), VIRGA_BACKUP_KEEP=7.
`

function flag(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}

async function settingsOf(env: NodeJS.ProcessEnv): Promise<{ databaseUrl: string; setting: (name: string) => string | undefined }> {
  const settings = await loadServerSettings(defaultServerDir(env), env)
  return { databaseUrl: settings.databaseUrl, setting: name => env[name]?.trim() || settings.file[name]?.trim() || undefined }
}

async function backupCommand(args: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  const { databaseUrl, setting } = await settingsOf(env)
  const plan = backupPlan(databaseUrl, setting)
  if (args[0] === 'check') {
    const file = args[1] ?? (await backupsIn(plan.dir))[0]?.file
    if (!file) throw new Error(`no backup in ${plan.dir}: run virga backup first`)
    const checked = await checkBackup(file, databaseUrl)
    process.stdout.write(`ok: ${file} (made ${checked.at}) restores: Desk schema ${checked.schema}, ${checked.desks} Desks, ${checked.works} Works; with ${checked.files.join(', ') || 'no files'}\n`)
    return 0
  }
  const to = flag(args, '--to')
  const made = await makeBackup(to ? { ...plan, dir: to } : plan)
  process.stdout.write(`${made.file} (${Math.round(made.bytes / 1024)} KiB). It holds server.env, the key to every saved secret: keep it as private as the server.\n`)
  return 0
}

async function restoreCommand(args: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  const file = args[0]
  if (!file || file.startsWith('--')) throw new Error('virga restore <file>: name the backup file')
  const databaseUrl = flag(args, '--database-url') ?? (await settingsOf(env)).databaseUrl
  const home = flag(args, '--home')
  const restored = await restoreBackup(file, databaseUrl, home ? { home } : {})
  process.stdout.write(`restored the database and ${[restored.home, restored.membersRoot, restored.configFile].filter(Boolean).join(', ')}. If DATABASE_URL in server.env is not this database, change it; then pnpm virga doctor and pnpm virga server start.\n`)
  return 0
}

/** `virga server …`: tnega's server command, with the Desk mounted on \`start\`. */
export async function main(argv: readonly string[], options: VirgaOptions = {}): Promise<number> {
  const [command, ...rest] = argv
  if (command === 'doctor') {
    const checks = await doctor({ env: process.env, node: process.versions.node })
    process.stdout.write(formatDoctor(checks))
    return checks.some(check => check.status === 'fail') ? 1 : 0
  }
  if (command === 'backup' || command === 'restore') {
    try {
      return command === 'backup' ? await backupCommand(rest, process.env) : await restoreCommand(rest, process.env)
    } catch (error) {
      process.stdout.write(`error: ${error instanceof Error ? error.message : String(error)}\n`)
      return 2
    }
  }
  if (command !== 'server') {
    process.stdout.write(USAGE)
    return command === undefined || command === 'help' || command === '--help' ? 0 : 2
  }
  if (rest[0] === 'deploy') {
    process.stdout.write('error: virga server deploy is not offered yet: tnega\'s image runs tnega alone, without the Desk. Run `virga server start` on the host (docs/guide.md).\n')
    return 2
  }
  try {
    return await runServerCommand(rest, terminalIo(), process.env, { extensions: [virga(options)] })
  } catch (error) {
    process.stdout.write(`error: ${error instanceof Error ? error.message : String(error)}\n`)
    if (rest[0] === 'start' || rest[0] === 'init') process.stdout.write('pnpm virga doctor says what is missing and how to fix it.\n')
    return 2
  }
}
