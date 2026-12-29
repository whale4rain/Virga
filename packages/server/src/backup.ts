import { execFile } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { DESK_SCHEMA_VERSION } from '@virga/desk-store-pg'

const run = promisify(execFile)

/**
 * A Virga server's state in one file: the database (`pg_dump`), the tnega home with
 * `server.env` and the members' folders, and the model settings. `server.env` holds the
 * key that unseals every saved secret, so the file is as private as the server itself.
 */

/** What a backup takes, and where it goes. */
export interface BackupPlan {
  databaseUrl: string
  /** `TNEGA_HOME`, default `~/.tnega`. */
  home: string
  /** The members folder, when it is outside the home. */
  membersRoot?: string
  /** The folder with `server.env`, when it is outside the home (`TNEGA_SERVER_DIR`). */
  serverDir?: string
  /** `~/.config/tnega/config.json`, if there is one. */
  configFile?: string
  /** The folder backups go to; left out of the home's copy. */
  dir: string
  /** Encrypts the file (`VIRGA_BACKUP_PASSPHRASE`): a copy that leaves the machine then gives nothing away. */
  passphrase?: string
}

export interface BackupManifest {
  format: 1
  at: string
  schema: number
  home: string
  membersRoot?: string
  serverDir?: string
  configFile?: string
  /** Where `server.env` was, relative to `home`, when it was inside it. */
  serverEnv?: string
}

export interface BackupFile {
  file: string
  at: number
  bytes: number
}

const PREFIX = 'virga-backup-'
const PLAIN = '.tgz'
const SEALED = '.tgz.enc'

/** An encrypted backup: this, a salt, an IV, AES-256-GCM of the archive, its tag. */
const MAGIC = Buffer.from('VIRGA-BACKUP-ENC1\n')
const SALT_BYTES = 16
const IV_BYTES = 12
const TAG_BYTES = 16

async function keyFrom(passphrase: string, salt: Buffer): Promise<Buffer> {
  return await new Promise((resolve, reject) => {
    scrypt(passphrase, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key))
  })
}

async function sealFile(from: string, to: string, passphrase: string): Promise<void> {
  const salt = randomBytes(SALT_BYTES)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', await keyFrom(passphrase, salt), iv)
  const out = createWriteStream(to, { mode: 0o600 })
  out.write(Buffer.concat([MAGIC, salt, iv]))
  await pipeline(createReadStream(from), cipher, out, { end: false })
  await new Promise<void>((resolve, reject) => out.end(cipher.getAuthTag(), (error?: Error | null) => error ? reject(error) : resolve()))
}

/** Whether a backup file is encrypted (by its first bytes, not its name). */
export async function isSealed(file: string): Promise<boolean> {
  const handle = await open(file, 'r')
  try {
    const head = Buffer.alloc(MAGIC.length)
    await handle.read(head, 0, MAGIC.length, 0)
    return head.equals(MAGIC)
  } finally {
    await handle.close()
  }
}

async function openFile(from: string, to: string, passphrase: string): Promise<void> {
  const size = (await stat(from)).size
  const handle = await open(from, 'r')
  let salt: Buffer, iv: Buffer, tag: Buffer
  try {
    const head = Buffer.alloc(MAGIC.length + SALT_BYTES + IV_BYTES)
    await handle.read(head, 0, head.length, 0)
    salt = head.subarray(MAGIC.length, MAGIC.length + SALT_BYTES)
    iv = head.subarray(MAGIC.length + SALT_BYTES)
    tag = Buffer.alloc(TAG_BYTES)
    await handle.read(tag, 0, TAG_BYTES, size - TAG_BYTES)
  } finally {
    await handle.close()
  }
  const decipher = createDecipheriv('aes-256-gcm', await keyFrom(passphrase, salt), iv)
  decipher.setAuthTag(tag)
  const start = MAGIC.length + SALT_BYTES + IV_BYTES
  if (size < start + TAG_BYTES) throw new Error(`${basename(from)} is cut short: it is not a whole backup`)
  try {
    await pipeline(createReadStream(from, { start, end: size - TAG_BYTES - 1 }), decipher, createWriteStream(to, { mode: 0o600 }))
  } catch (error) {
    // Only a failed check of the tag means the wrong passphrase; a full disk is a full disk.
    if (error instanceof Error && /unable to authenticate|bad decrypt/iu.test(error.message)) {
      throw new Error('the passphrase does not open this backup (or the file was changed)', { cause: error })
    }
    throw error
  }
}

/** `pg_dump` and friends get the password through the environment, never on a command line others can read. */
function pgTarget(databaseUrl: string): { url: string; env: NodeJS.ProcessEnv } {
  const url = new URL(databaseUrl)
  const password = decodeURIComponent(url.password)
  url.password = ''
  return { url: url.toString(), env: { ...process.env, ...(password ? { PGPASSWORD: password } : {}) } }
}

/** A database on the same server under another name (for a check restore). */
export function otherDatabase(databaseUrl: string, name: string): string {
  const url = new URL(databaseUrl)
  url.pathname = `/${name}`
  return url.toString()
}

async function tarFolder(folder: string, out: string, exclude: readonly string[]): Promise<void> {
  // A live server writes while this reads: a file that changed is taken as it was read (GNU tar exit 1), not a failed backup.
  const args = ['-cf', out, '--warning=no-file-changed', '--ignore-failed-read', ...exclude.map(path => `--exclude=./${path.split(sep).join('/')}`), '-C', folder, '.']
  try {
    await run('tar', args, { maxBuffer: 16 * 1024 * 1024 })
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 1 && existsSync(out))) throw error
  }
}

/** Moves a finished file into place whole; across disks, through a hidden copy beside it. */
async function moveInto(from: string, to: string): Promise<void> {
  try {
    await rename(from, to)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EXDEV')) throw error
    const beside = join(dirname(to), `.${basename(to)}.partial`)
    await copyFile(from, beside)
    await chmod(beside, 0o600)
    await rename(beside, to)
  }
}

/** Makes one backup file in `plan.dir`; answers where it is. */
export async function makeBackup(plan: BackupPlan, now: number = Date.now()): Promise<BackupFile> {
  await mkdir(plan.dir, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(tmpdir(), 'virga-backup-'))
  try {
    const { url, env } = pgTarget(plan.databaseUrl)
    await run('pg_dump', ['--format=custom', '--no-owner', '--file', join(stage, 'db.dump'), '--dbname', url], { env, maxBuffer: 16 * 1024 * 1024 })
    // The backups folder is not backed up into itself.
    const inside = relative(plan.home, resolve(plan.dir))
    const exclude = inside && !inside.startsWith('..') ? [inside] : []
    if (existsSync(plan.home)) await tarFolder(plan.home, join(stage, 'home.tar'), exclude)
    const members = plan.membersRoot && relative(plan.home, plan.membersRoot).startsWith('..') ? plan.membersRoot : undefined
    if (members && existsSync(members)) await tarFolder(members, join(stage, 'members.tar'), [])
    const server = plan.serverDir && relative(plan.home, plan.serverDir).startsWith('..') ? plan.serverDir : undefined
    if (server && existsSync(server)) await tarFolder(server, join(stage, 'server.tar'), [])
    if (plan.configFile && existsSync(plan.configFile)) await writeFile(join(stage, 'config.json'), await readFile(plan.configFile), { mode: 0o600 })
    const manifest: BackupManifest = {
      format: 1, at: new Date(now).toISOString(), schema: DESK_SCHEMA_VERSION, home: plan.home,
      ...(members ? { membersRoot: members } : {}), ...(server ? { serverDir: server } : {}), ...(plan.configFile && existsSync(plan.configFile) ? { configFile: plan.configFile } : {}),
      ...(!server && plan.serverDir ? { serverEnv: relative(plan.home, join(plan.serverDir, 'server.env')) } : {}),
    }
    await writeFile(join(stage, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    const name = `${PREFIX}${new Date(now).toISOString().replace(/[:.]/gu, '-')}.tgz`
    const file = join(plan.dir, name)
    // Written in the private stage folder, then moved: it holds the master key, so never readable by others.
    const partial = join(stage, `${name}.partial`)
    const parts = ['manifest.json', 'db.dump', ...['home.tar', 'members.tar', 'server.tar', 'config.json'].filter(part => existsSync(join(stage, part)))]
    await run('tar', ['-czf', partial, '-C', stage, ...parts])
    if (plan.passphrase) {
      const sealed = join(stage, `${name}.enc.partial`)
      await sealFile(partial, sealed, plan.passphrase)
      await rm(partial, { force: true })
      await chmod(sealed, 0o600)
      await moveInto(sealed, `${file}.enc`)
      return { file: `${file}.enc`, at: now, bytes: (await stat(`${file}.enc`)).size }
    }
    // Whole or not at all: a backup cut short never looks like one.
    await chmod(partial, 0o600)
    await moveInto(partial, file)
    return { file, at: now, bytes: (await stat(file)).size }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

/** Backups in a folder, newest first. */
export async function backupsIn(dir: string): Promise<BackupFile[]> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const out: BackupFile[] = []
  for (const name of names) {
    if (!name.startsWith(PREFIX) || !(name.endsWith(PLAIN) || name.endsWith(SEALED))) continue
    const info = await stat(join(dir, name)).catch(() => undefined)
    if (info?.isFile()) out.push({ file: join(dir, name), at: info.mtimeMs, bytes: info.size })
  }
  return out.sort((a, b) => b.at - a.at)
}

/** Keeps the newest `keep` backups and removes the rest. */
export async function pruneBackups(dir: string, keep: number): Promise<string[]> {
  const gone = (await backupsIn(dir)).slice(Math.max(1, keep)).map(entry => entry.file)
  for (const file of gone) await rm(file, { force: true })
  return gone
}

async function unpack(file: string, passphrase?: string): Promise<{ stage: string; manifest: BackupManifest }> {
  const stage = await mkdtemp(join(tmpdir(), 'virga-restore-'))
  try {
    if (await isSealed(file)) {
      if (!passphrase) throw new Error(`${basename(file)} is encrypted: give its passphrase (VIRGA_BACKUP_PASSPHRASE, or --passphrase-file <file>)`)
      const opened = join(stage, 'backup.tgz')
      await openFile(file, opened, passphrase)
      await run('tar', ['-xzf', opened, '-C', stage])
      await rm(opened, { force: true })
    } else {
      await run('tar', ['-xzf', file, '-C', stage])
    }
    return { stage, manifest: manifestFrom(file, JSON.parse(await readFile(join(stage, 'manifest.json'), 'utf8'))) }
  } catch (error) {
    // Opened, the files hold the master key in the clear: never left behind.
    await rm(stage, { recursive: true, force: true })
    throw error
  }
}

function manifestFrom(file: string, raw: unknown): BackupManifest {
  if (typeof raw !== 'object' || raw === null || Reflect.get(raw, 'format') !== 1) throw new Error(`${basename(file)} is not a Virga backup`)
  const text = (key: string): string | undefined => {
    const value: unknown = Reflect.get(raw, key)
    return typeof value === 'string' ? value : undefined
  }
  const schema: unknown = Reflect.get(raw, 'schema')
  const membersRoot = text('membersRoot')
  const serverDir = text('serverDir')
  const configFile = text('configFile')
  const serverEnv = text('serverEnv')
  return {
    format: 1, at: text('at') ?? '', schema: typeof schema === 'number' ? schema : 0, home: text('home') ?? '',
    ...(membersRoot ? { membersRoot } : {}), ...(serverDir ? { serverDir } : {}), ...(configFile ? { configFile } : {}),
    ...(serverEnv ? { serverEnv } : {}),
  }
}

async function psql(databaseUrl: string, sql: string): Promise<string> {
  const { url, env } = pgTarget(databaseUrl)
  const { stdout } = await run('psql', ['--no-psqlrc', '--tuples-only', '--no-align', '--dbname', url, '--command', sql], { env })
  return stdout.trim()
}

export interface BackupCheck {
  at: string
  schema: number
  desks: number
  works: number
  files: string[]
}

/**
 * Restores a backup's database into a scratch database on the same server, counts what is
 * in it, and drops it: a backup that cannot be restored is found now, not on the bad day.
 */
export async function checkBackup(file: string, databaseUrl: string, passphrase?: string): Promise<BackupCheck> {
  const { stage, manifest } = await unpack(file, passphrase)
  const scratch = `virga_check_${Date.now().toString(36)}`
  const admin = otherDatabase(databaseUrl, 'postgres')
  try {
    await psql(admin, `create database ${scratch}`)
    const target = otherDatabase(databaseUrl, scratch)
    const { url, env } = pgTarget(target)
    await run('pg_restore', ['--no-owner', '--exit-on-error', '--dbname', url, join(stage, 'db.dump')], { env, maxBuffer: 16 * 1024 * 1024 })
    const schema = Number(await psql(target, 'select version from desk_schema where id = 1'))
    const desks = Number(await psql(target, 'select count(*) from desk'))
    const works = Number(await psql(target, 'select count(*) from desk_work'))
    const files = (await readdir(stage)).filter(name => name !== 'manifest.json' && name !== 'db.dump').sort()
    return { at: manifest.at, schema, desks, works, files }
  } finally {
    await psql(admin, `drop database if exists ${scratch}`).catch(() => undefined)
    await rm(stage, { recursive: true, force: true })
  }
}

/** Sets `NAME=value` in an env file, in place of its line or after the rest; keeps the file private. */
export async function setEnvLine(file: string, name: string, value: string): Promise<void> {
  const lines = (await readFile(file, 'utf8')).split('\n')
  const at = lines.findIndex(line => line.startsWith(`${name}=`))
  if (at >= 0) lines[at] = `${name}=${value}`
  else {
    if (lines.at(-1) === '') lines.pop()
    lines.push(`${name}=${value}`, '')
  }
  await writeFile(file, lines.join('\n'), { mode: 0o600 })
  await chmod(file, 0o600)
}

async function emptyFolder(folder: string): Promise<boolean> {
  try {
    return (await readdir(folder)).length === 0
  } catch {
    return true
  }
}

/**
 * Puts a backup back: the database into an empty one, the files where they were. It
 * overwrites nothing: a database with tables, or a home folder with files in it, is refused.
 */
export async function restoreBackup(
  file: string,
  databaseUrl: string,
  places: { home?: string; passphrase?: string; setDatabaseUrl?: boolean } = {},
): Promise<{ home: string; membersRoot?: string; configFile?: string; serverEnv?: string }> {
  const { stage, manifest } = await unpack(file, places.passphrase)
  try {
    const home = places.home ?? manifest.home
    const tables = Number(await psql(databaseUrl, `select count(*) from information_schema.tables where table_schema = 'public'`))
    if (tables > 0) throw new Error('the database is not empty: restore into a new one (createdb), then point DATABASE_URL at it')
    if (!await emptyFolder(home)) throw new Error(`${home} has files in it: move it aside, or restore elsewhere with --home`)
    if (manifest.membersRoot && !await emptyFolder(manifest.membersRoot)) throw new Error(`${manifest.membersRoot} has files in it: move it aside first`)
    if (manifest.serverDir && !await emptyFolder(manifest.serverDir)) throw new Error(`${manifest.serverDir} has files in it: move it aside first`)
    if (manifest.configFile && existsSync(manifest.configFile)) throw new Error(`${manifest.configFile} exists: move it aside first`)
    const { url, env } = pgTarget(databaseUrl)
    await run('pg_restore', ['--no-owner', '--exit-on-error', '--dbname', url, join(stage, 'db.dump')], { env, maxBuffer: 16 * 1024 * 1024 })
    if (existsSync(join(stage, 'home.tar'))) {
      await mkdir(home, { recursive: true, mode: 0o700 })
      await run('tar', ['-xf', join(stage, 'home.tar'), '-C', home])
    }
    if (manifest.membersRoot && existsSync(join(stage, 'members.tar'))) {
      await mkdir(manifest.membersRoot, { recursive: true, mode: 0o700 })
      await run('tar', ['-xf', join(stage, 'members.tar'), '-C', manifest.membersRoot])
    }
    if (manifest.serverDir && existsSync(join(stage, 'server.tar'))) {
      await mkdir(manifest.serverDir, { recursive: true, mode: 0o700 })
      await run('tar', ['-xf', join(stage, 'server.tar'), '-C', manifest.serverDir])
    }
    if (manifest.configFile && existsSync(join(stage, 'config.json'))) {
      await mkdir(dirname(manifest.configFile), { recursive: true })
      await writeFile(manifest.configFile, await readFile(join(stage, 'config.json')), { mode: 0o600 })
    }
    // The server.env that came back, pointed at the database it was restored into when one was named.
    const envFile = manifest.serverDir ? join(manifest.serverDir, 'server.env') : join(home, manifest.serverEnv ?? join('server', 'server.env'))
    const serverEnv = existsSync(envFile) ? envFile : undefined
    if (serverEnv && places.setDatabaseUrl) await setEnvLine(serverEnv, 'DATABASE_URL', databaseUrl)
    return {
      home, ...(manifest.membersRoot ? { membersRoot: manifest.membersRoot } : {}), ...(manifest.configFile ? { configFile: manifest.configFile } : {}),
      ...(serverEnv ? { serverEnv } : {}),
    }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

/** What the health list says about backups. */
export interface BackupStatus {
  dir: string
  newest?: BackupFile
  /** The last automatic backup that failed in this process, if the one after it has not worked yet. */
  failed?: { at: number; error: string }
}

export interface BackupSchedule {
  plan: BackupPlan
  /** How many to keep; default 7. */
  keep?: number
  /** Only one server makes it: a lease every server on the database sees (`ctx.leases`). */
  claim?: () => Promise<(() => Promise<void>) | undefined>
  log?: (level: 'info' | 'warn', text: string) => void
  now?: () => number
}

/** A day between automatic backups, checked every hour. */
export const BACKUP_EVERY_MS = 24 * 60 * 60_000
const CHECK_EVERY_MS = 60 * 60_000

/** Makes a backup a day (when the newest is a day old), keeps the last few, and says how it went. */
export function scheduleBackups(schedule: BackupSchedule): { status(): Promise<BackupStatus>; due(): Promise<void>; stop(): void } {
  const now = schedule.now ?? Date.now
  let failed: { at: number; error: string } | undefined
  let running: Promise<void> | undefined
  const due = async (): Promise<void> => {
    if (running) return await running
    running = (async () => {
      const newest = (await backupsIn(schedule.plan.dir))[0]
      if (newest && now() - newest.at < BACKUP_EVERY_MS - CHECK_EVERY_MS) return
      const release = schedule.claim ? await schedule.claim() : async () => undefined
      if (!release) return
      try {
        const made = await makeBackup(schedule.plan, now())
        const gone = await pruneBackups(schedule.plan.dir, schedule.keep ?? 7)
        failed = undefined
        schedule.log?.('info', `backup made: ${made.file} (${Math.round(made.bytes / 1024)} KiB)${gone.length ? `; removed ${gone.length} older` : ''}`)
      } catch (error) {
        failed = { at: now(), error: (error instanceof Error ? error.message : String(error)).split('\n')[0]?.slice(0, 300) ?? '' }
        schedule.log?.('warn', `backup failed, tried again in an hour: ${failed.error}`)
      } finally {
        await release()
      }
    })()
    try {
      await running
    } finally {
      running = undefined
    }
  }
  const timer = setInterval(() => { void due() }, CHECK_EVERY_MS)
  timer.unref()
  // Soon after start, not during it.
  const first = setTimeout(() => { void due() }, 60_000)
  first.unref()
  return {
    async status() {
      const newest = (await backupsIn(schedule.plan.dir))[0]
      return { dir: schedule.plan.dir, ...(newest ? { newest } : {}), ...(failed ? { failed } : {}) }
    },
    due,
    stop() {
      clearInterval(timer)
      clearTimeout(first)
    },
  }
}
