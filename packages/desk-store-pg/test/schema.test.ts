import { PGlite } from '@electric-sql/pglite'
import { afterEach, expect, it } from 'vitest'
import { bootstrapDeskTables, DESK_SCHEMA_VERSION } from '../src/index.js'

const open: PGlite[] = []
afterEach(async () => {
  for (const db of open.splice(0)) await db.close()
})

async function fresh(): Promise<PGlite> {
  const db = new PGlite()
  await db.waitReady
  open.push(db)
  return db
}

const tables = async (db: PGlite) => (await db.query<{ table_name: string }>(`select table_name from information_schema.tables where table_schema = 'public' order by 1`)).rows.map(row => row.table_name)

it('makes every table on a new database and records the version', async () => {
  const db = await fresh()
  expect(await bootstrapDeskTables(db)).toBe(DESK_SCHEMA_VERSION)
  expect(await tables(db)).toEqual(expect.arrayContaining(['desk', 'desk_work', 'desk_revision', 'desk_schema']))
  // A second start changes nothing.
  expect(await bootstrapDeskTables(db)).toBe(DESK_SCHEMA_VERSION)
  expect((await db.query<{ version: number }>('select version from desk_schema')).rows).toEqual([{ version: DESK_SCHEMA_VERSION }])
})

it('brings a database from before versions up to date', async () => {
  const db = await fresh()
  await bootstrapDeskTables(db)
  await db.exec('drop table desk_schema; drop table desk_revision;')
  expect(await bootstrapDeskTables(db)).toBe(DESK_SCHEMA_VERSION)
  expect(await tables(db)).toContain('desk_revision')
})

it('refuses a database a newer server already moved on', async () => {
  const db = await fresh()
  await bootstrapDeskTables(db)
  await db.query('update desk_schema set version = $1', [DESK_SCHEMA_VERSION + 1])
  await expect(bootstrapDeskTables(db)).rejects.toThrow(/newer than this server knows/)
})
