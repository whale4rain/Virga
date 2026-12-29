import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { backupsIn, checkBackup, makeBackup, otherDatabase, pruneBackups, restoreBackup } from '../src/backup.js'

const folders: string[] = []
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
})

async function folder(): Promise<string> {
  const made = await mkdtemp(join(tmpdir(), 'virga-backup-test-'))
  folders.push(made)
  return made
}

it('lists backups newest first, and keeps only the newest few', async () => {
  const dir = await folder()
  for (const [index, name] of ['virga-backup-a.tgz', 'virga-backup-b.tgz', 'virga-backup-c.tgz', 'other.tgz', 'virga-backup-d.tgz.partial'].entries()) {
    await writeFile(join(dir, name), 'x')
    const at = new Date(Date.UTC(2026, 11, 20 + index))
    await utimes(join(dir, name), at, at)
  }
  expect((await backupsIn(dir)).map(entry => entry.file.slice(dir.length + 1))).toEqual(['virga-backup-c.tgz', 'virga-backup-b.tgz', 'virga-backup-a.tgz'])
  expect(await pruneBackups(dir, 2)).toEqual([join(dir, 'virga-backup-a.tgz')])
  expect((await backupsIn(dir)).length).toBe(2)
  // Never every one of them, whatever is asked.
  await pruneBackups(dir, 0)
  expect((await backupsIn(dir)).length).toBe(1)
  expect(await backupsIn(join(dir, 'missing'))).toEqual([])
})

it('names a database beside another on the same server', () => {
  expect(otherDatabase('postgres://virga:secret@db.example:5432/virga?sslmode=require', 'virga_check_1')).toBe('postgres://virga:secret@db.example:5432/virga_check_1?sslmode=require')
})

/**
 * A real round trip, when a Postgres the tests may create databases on is named
 * (`VIRGA_TEST_DATABASE_URL`, for example postgres://postgres@localhost:5433/postgres).
 */
const server = process.env.VIRGA_TEST_DATABASE_URL
it.runIf(server)('backs up a database and the home, checks the backup, and restores it into empty places only', async () => {
  const url = server ?? ''
  const name = `virga_backup_${Date.now().toString(36)}`
  const restored = `${name}_restored`
  const psql = (target: string, sql: string) => execFileSync('psql', ['--no-psqlrc', '-At', '-d', target, '-c', sql]).toString().trim()
  psql(url, `create database ${name}`)
  psql(url, `create database ${restored}`)
  try {
    const source = otherDatabase(url, name)
    psql(source, `create table desk_schema (id int primary key, version int not null); insert into desk_schema values (1, 4);
      create table desk (id text primary key); insert into desk values ('d1');
      create table desk_work (id text primary key); insert into desk_work values ('w1'), ('w2');`)
    const home = await folder()
    await mkdir(join(home, 'server'), { recursive: true })
    await writeFile(join(home, 'server', 'server.env'), 'TNEGA_MASTER_KEY=k\n')
    const made = await makeBackup({ databaseUrl: source, home, dir: join(home, 'backups') })
    expect(made.file.startsWith(join(home, 'backups'))).toBe(true)
    await expect(checkBackup(made.file, source)).resolves.toMatchObject({ schema: 4, desks: 1, works: 2, files: ['home.tar'] })

    // Not over a database with tables, nor into a folder with files.
    await expect(restoreBackup(made.file, source, { home: await folder() })).rejects.toThrow(/not empty/)
    await expect(restoreBackup(made.file, otherDatabase(url, restored), { home })).rejects.toThrow(/has files/)
    const fresh = join(await folder(), 'home')
    await restoreBackup(made.file, otherDatabase(url, restored), { home: fresh })
    expect(psql(otherDatabase(url, restored), 'select count(*) from desk_work')).toBe('2')
    expect(await readFile(join(fresh, 'server', 'server.env'), 'utf8')).toBe('TNEGA_MASTER_KEY=k\n')
    // The backups folder was not backed up into itself.
    await expect(readFile(join(fresh, 'backups', made.file.slice(join(home, 'backups').length + 1)))).rejects.toThrow()
  } finally {
    psql(url, `drop database if exists ${name}`)
    psql(url, `drop database if exists ${restored}`)
  }
})
