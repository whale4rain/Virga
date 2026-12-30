import pg from 'pg'
import type { Context } from '@tnega/core'
import { DeskError, type Assignment, type Decision, type DecisionOutcome, type DeskRecord, type DigestSetting, type PushDevice, type Disposition, type Follow, type MemoryNote, type OutboxMessage, type PolicyRecord, type Signal, type SourceRecord, type Topic, type UsageDay, type Used, type Work } from '@virga/desk'
import { DeskStore, type AtomicOptions, type DeskEffectRow, type DeskTx, type PushKeys } from '@virga/desk-store'
import type { DeskArea, DeskChange } from '@virga/desk'
import * as decode from './decode.js'
import { column, json, millis, poolClient, sqlState, textColumn, type SqlClient, type SqlQueryable } from './sql.js'

export { poolClient, type PgPoolLike, type SqlClient, type SqlQueryable } from './sql.js'

/**
 * The Desk's tables (docs/plans/super-agent-backend.md §6). Every table
 * carries `desk_id`; ids are opaque, and the platform's own names are unique
 * only within one Desk. Each row keeps its whole record in `data`, with the
 * columns that queries need beside it.
 */
const TABLES = [
  `create table if not exists desk (
    id text primary key, data jsonb not null)`,
  `create table if not exists desk_source (
    id text primary key, desk_id text not null, kind text not null, name text not null,
    hook_id text unique, data jsonb not null,
    unique (desk_id, kind, name))`,
  `create table if not exists desk_signal (
    id text primary key, desk_id text not null, source_id text not null, external_id text not null,
    at timestamptz not null, data jsonb not null,
    unique (desk_id, source_id, external_id))`,
  `create table if not exists desk_topic (
    id text primary key, desk_id text not null, source_id text not null, external_key text not null,
    active boolean not null, data jsonb not null,
    unique (desk_id, source_id, external_key))`,
  `create index if not exists desk_topic_active on desk_topic (desk_id) where active`,
  `create table if not exists desk_signal_topic (
    desk_id text not null, topic_id text not null, at timestamptz not null, signal_id text not null, human boolean not null,
    primary key (desk_id, topic_id, at, signal_id))`,
  `create table if not exists desk_disposition (
    signal_id text primary key, desk_id text not null, data jsonb not null)`,
  `create table if not exists desk_policy (
    desk_id text not null, version int not null, data jsonb not null,
    primary key (desk_id, version))`,
  `create table if not exists desk_decision (
    id text primary key, desk_id text not null, topic_id text not null, at timestamptz not null, data jsonb not null)`,
  `create table if not exists desk_work (
    id text primary key, desk_id text not null, open boolean not null, created_at timestamptz not null, data jsonb not null)`,
  `create index if not exists desk_work_open on desk_work (desk_id) where open`,
  `create table if not exists desk_follow (
    desk_id text not null, topic_id text not null, work_id text not null, data jsonb not null,
    primary key (desk_id, topic_id, work_id))`,
  `create index if not exists desk_follow_work on desk_follow (desk_id, work_id)`,
  `create table if not exists desk_assignment (
    id text primary key, desk_id text not null, work_id text not null, thread_id text,
    created_at timestamptz not null, data jsonb not null)`,
  `create index if not exists desk_assignment_work on desk_assignment (desk_id, work_id)`,
  `create index if not exists desk_assignment_thread on desk_assignment (desk_id, thread_id)`,
  `create table if not exists desk_effect (
    desk_id text not null, kind text not null, key text not null, payload jsonb not null,
    created_at timestamptz not null default clock_timestamp(), claimed_until timestamptz,
    primary key (desk_id, kind, key))`,
  `create index if not exists desk_effect_created on desk_effect (created_at)`,
  `create table if not exists desk_outbox (
    id text primary key, desk_id text not null, work_id text, topic_id text not null,
    queued_at timestamptz not null, data jsonb not null)`,
  `create index if not exists desk_outbox_work on desk_outbox (desk_id, work_id)`,
  `create table if not exists desk_memory (
    id text primary key, desk_id text not null, subject text not null, at timestamptz not null, data jsonb not null)`,
  `create index if not exists desk_memory_subject on desk_memory (desk_id, subject, at desc)`,
]

/**
 * Changes to the tables after the first version, in order, each applied once
 * (`desk_schema` keeps the version). Append; never edit one that shipped. A
 * database from before versions existed has every table of {@link TABLES}
 * already, so it starts at version 1.
 */
export const MIGRATIONS: ReadonlyArray<{ version: number; name: string; statements: readonly string[] }> = [
  {
    version: 2,
    name: 'desk revision for change streams',
    statements: ['create table if not exists desk_revision (desk_id text primary key, revision bigint not null)'],
  },
  {
    version: 3,
    name: 'indexes for Desks with long histories',
    statements: [
      'create index if not exists desk_work_created on desk_work (desk_id, created_at)',
      'create index if not exists desk_signal_at on desk_signal (desk_id, at)',
      'create index if not exists desk_decision_at on desk_decision (desk_id, at)',
      'create index if not exists desk_outbox_queued on desk_outbox (desk_id, queued_at)',
    ],
  },
  {
    version: 4,
    name: 'usage by day, for the owner to see and cap',
    statements: [
      `create table if not exists desk_usage (
        desk_id text not null, day date not null, side text not null,
        tokens bigint not null default 0, minutes double precision not null default 0,
        primary key (desk_id, day, side))`,
      'create table if not exists desk_usage_read (desk_id text primary key, read_at timestamptz not null)',
    ],
  },
  {
    version: 5,
    name: 'when each Source last reached this server',
    statements: [
      `create table if not exists desk_source_heard (
        desk_id text not null, source_id text not null, at timestamptz not null,
        primary key (desk_id, source_id))`,
      // A start from what was kept: the newest Signal's own time.
      `insert into desk_source_heard (desk_id, source_id, at)
        select desk_id, source_id, max(at) from desk_signal group by desk_id, source_id
        on conflict do nothing`,
    ],
  },
  {
    version: 6,
    name: 'usage by Work, for the month',
    statements: [
      `create table if not exists desk_usage_work (
        desk_id text not null, month text not null, work_id text not null,
        tokens bigint not null default 0, minutes double precision not null default 0,
        primary key (desk_id, month, work_id))`,
      'create index if not exists desk_usage_work_top on desk_usage_work (desk_id, month, tokens desc)',
    ],
  },
  {
    version: 7,
    name: 'what usage cost at the model\'s own price',
    statements: [
      'alter table desk_usage add column if not exists cost double precision not null default 0',
      'alter table desk_usage_work add column if not exists cost double precision not null default 0',
    ],
  },
  {
    version: 8,
    name: 'reaching people away from the screen: push devices and the daily digest',
    statements: [
      `create table if not exists desk_push_device (
        desk_id text not null, id text not null, account_id text not null, endpoint text not null,
        p256dh text not null, auth text not null, device text, created_at timestamptz not null,
        primary key (desk_id, id), unique (desk_id, endpoint))`,
      `create table if not exists desk_digest (
        desk_id text primary key, email text not null, hour int not null, sent_day text)`,
    ],
  },
  {
    version: 9,
    name: 'one key pair for signing pushes, shared by every server process',
    statements: [
      `create table if not exists desk_push_keys (
        id int primary key check (id = 1), public_key text not null, private_key text not null)`,
    ],
  },
  {
    version: 10,
    name: 'the daily mail links to the Desk screen the owner used',
    statements: ['alter table desk_digest add column if not exists screen text'],
  },
]

/** The version this code expects; a database already past it is from newer code. */
export const DESK_SCHEMA_VERSION = Math.max(1, ...MIGRATIONS.map(migration => migration.version))

/**
 * Creates the tables and applies the {@link MIGRATIONS} this database lacks,
 * in one transaction; several servers starting together wait for each other.
 * A database at a newer version than this code refuses to start, rather than
 * writing rows a newer server would misread.
 */
export async function bootstrapDeskTables(sql: SqlClient): Promise<number> {
  return await sql.transaction(async tx => {
    await tx.query(`select pg_advisory_xact_lock(hashtextextended('tnega:desk-schema', 0))`)
    for (const statement of TABLES) await tx.query(statement)
    await tx.query('create table if not exists desk_schema (id int primary key, version int not null, applied_at timestamptz not null default now())')
    const { rows } = await tx.query('select version from desk_schema where id = 1')
    let version = rows[0] === undefined ? 1 : Number(column(rows[0], 'version'))
    if (version > DESK_SCHEMA_VERSION) {
      throw new Error(`the Desk's tables are at version ${version}, newer than this server knows (${DESK_SCHEMA_VERSION}): run the newer Virga`)
    }
    for (const migration of MIGRATIONS) {
      if (migration.version <= version) continue
      for (const statement of migration.statements) await tx.query(statement)
      version = migration.version
    }
    await tx.query(
      `insert into desk_schema (id, version) values (1, $1)
       on conflict (id) do update set version = excluded.version, applied_at = now() where desk_schema.version <> excluded.version`,
      [version],
    )
    return version
  })
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

function data(rows: readonly unknown[]): Array<Record<string, unknown>> {
  return rows.map(row => json(row, 'data'))
}

function first<T>(rows: readonly unknown[], read: (value: unknown) => T): T | undefined {
  const row = rows[0]
  return row === undefined ? undefined : read(json(row, 'data'))
}

class PgDeskTx implements DeskTx {
  /** What this transaction wrote: after commit, the store tells its watchers. */
  readonly touched = new Set<DeskArea>()

  constructor(readonly deskId: string, private readonly sql: SqlQueryable) {}

  private async rows(text: string, params: unknown[]): Promise<unknown[]> {
    return (await this.sql.query(text, params)).rows
  }

  async desk(): Promise<DeskRecord | undefined> {
    return first(await this.rows('select data from desk where id = $1', [this.deskId]), decode.desk)
  }

  async putDesk(record: DeskRecord): Promise<void> {
    this.touched.add('desk')
    await this.sql.query('insert into desk (id, data) values ($1, $2) on conflict (id) do update set data = excluded.data', [record.id, record])
  }

  async source(id: string): Promise<SourceRecord | undefined> {
    return first(await this.rows('select data from desk_source where desk_id = $1 and id = $2', [this.deskId, id]), decode.source)
  }

  async sourceByName(kind: string, name: string): Promise<SourceRecord | undefined> {
    return first(await this.rows('select data from desk_source where desk_id = $1 and kind = $2 and name = $3', [this.deskId, kind, name]), decode.source)
  }

  async sources(): Promise<SourceRecord[]> {
    return data(await this.rows('select data from desk_source where desk_id = $1 order by name', [this.deskId])).map(decode.source)
  }

  async putSource(record: SourceRecord): Promise<void> {
    this.touched.add('sources')
    await this.sql.query(
      `insert into desk_source (id, desk_id, kind, name, hook_id, data) values ($1, $2, $3, $4, $5, $6)
       on conflict (id) do update set name = excluded.name, hook_id = excluded.hook_id, data = excluded.data`,
      [record.id, this.deskId, record.kind, record.name, record.hookId ?? null, record],
    )
  }

  async policy(): Promise<PolicyRecord | undefined> {
    return first(await this.rows('select data from desk_policy where desk_id = $1 order by version desc limit 1', [this.deskId]), decode.policy)
  }

  async policyAt(version: number): Promise<PolicyRecord | undefined> {
    return first(await this.rows('select data from desk_policy where desk_id = $1 and version = $2', [this.deskId, version]), decode.policy)
  }

  async putPolicy(record: PolicyRecord): Promise<void> {
    this.touched.add('policy')
    await this.sql.query('insert into desk_policy (desk_id, version, data) values ($1, $2, $3)', [this.deskId, record.version, record])
  }

  async insertSignal(signal: Signal): Promise<boolean> {
    const rows = await this.rows(
      `insert into desk_signal (id, desk_id, source_id, external_id, at, data) values ($1, $2, $3, $4, $5, $6)
       on conflict (desk_id, source_id, external_id) do nothing returning id`,
      [signal.id, this.deskId, signal.sourceId, signal.externalId, iso(signal.at), signal],
    )
    // A redelivered webhook stores nothing and changes nothing a screen shows.
    if (rows.length > 0) this.touched.add('signals')
    return rows.length > 0
  }

  async signal(id: string): Promise<Signal | undefined> {
    return first(await this.rows('select data from desk_signal where desk_id = $1 and id = $2', [this.deskId, id]), decode.signal)
  }

  async signals(options: { since: number; limit: number }): Promise<Signal[]> {
    const rows = await this.rows('select data from desk_signal where desk_id = $1 and at >= $2 order by at desc limit $3', [this.deskId, iso(options.since), options.limit])
    return data(rows).map(decode.signal)
  }

  async relaySignals(options: { since: number; limit: number }): Promise<Signal[]> {
    const rows = await this.rows(
      `select s.data from desk_signal s join desk_disposition d on d.signal_id = s.id and d.desk_id = s.desk_id
       where s.desk_id = $1 and s.at >= $2 and d.data->>'kind' = 'filtered' and d.data->>'reason' like '%not_allowed' and d.data->'relay' is null
       order by s.at desc limit $3`,
      [this.deskId, iso(options.since), options.limit],
    )
    return data(rows).map(decode.signal)
  }

  async signalByExternal(sourceId: string, externalId: string): Promise<Signal | undefined> {
    return first(await this.rows('select data from desk_signal where desk_id = $1 and source_id = $2 and external_id = $3', [this.deskId, sourceId, externalId]), decode.signal)
  }

  async topic(id: string): Promise<Topic | undefined> {
    return first(await this.rows('select data from desk_topic where desk_id = $1 and id = $2', [this.deskId, id]), decode.topic)
  }

  async topicByKey(sourceId: string, externalKey: string): Promise<Topic | undefined> {
    return first(await this.rows('select data from desk_topic where desk_id = $1 and source_id = $2 and external_key = $3', [this.deskId, sourceId, externalKey]), decode.topic)
  }

  async putTopic(topic: Topic): Promise<void> {
    this.touched.add('signals')
    this.touched.add('works')
    const active = topic.queued.length > 0 || topic.assessment !== undefined
    await this.sql.query(
      `insert into desk_topic (id, desk_id, source_id, external_key, active, data) values ($1, $2, $3, $4, $5, $6)
       on conflict (id) do update set active = excluded.active, data = excluded.data`,
      [topic.id, this.deskId, topic.sourceId, topic.externalKey, active, topic],
    )
  }

  async activeTopics(): Promise<Topic[]> {
    return data(await this.rows('select data from desk_topic where desk_id = $1 and active', [this.deskId])).map(decode.topic)
  }

  async lastSignalAt(topicId: string): Promise<number | undefined> {
    const [row] = await this.rows('select max(at) as at from desk_signal_topic where desk_id = $1 and topic_id = $2', [this.deskId, topicId])
    return row !== undefined && column(row, 'at') !== null ? millis(row, 'at') : undefined
  }

  async linkSignalTopic(signalId: string, topicId: string, at: number, human: boolean): Promise<void> {
    this.touched.add('signals')
    await this.sql.query(
      `insert into desk_signal_topic (desk_id, topic_id, at, signal_id, human) values ($1, $2, $3, $4, $5) on conflict do nothing`,
      [this.deskId, topicId, iso(at), signalId, human],
    )
  }

  async disposition(signalId: string): Promise<Disposition | undefined> {
    return first(await this.rows('select data from desk_disposition where desk_id = $1 and signal_id = $2', [this.deskId, signalId]), decode.disposition)
  }

  async putDisposition(signalId: string, disposition: Disposition): Promise<void> {
    this.touched.add('signals')
    await this.sql.query(
      'insert into desk_disposition (signal_id, desk_id, data) values ($1, $2, $3) on conflict (signal_id) do update set data = excluded.data',
      [signalId, this.deskId, disposition],
    )
  }

  async putDecision(decision: Decision): Promise<void> {
    this.touched.add('decisions')
    await this.sql.query(
      `insert into desk_decision (id, desk_id, topic_id, at, data) values ($1, $2, $3, $4, $5)
       on conflict (id) do update set data = excluded.data`,
      [decision.id, this.deskId, decision.topicId, iso(decision.at), decision],
    )
  }

  async decision(id: string): Promise<Decision | undefined> {
    return first(await this.rows('select data from desk_decision where desk_id = $1 and id = $2', [this.deskId, id]), decode.decision)
  }

  async decisions(options: { outcome: DecisionOutcome; since: number; limit: number }): Promise<Decision[]> {
    const rows = await this.rows(
      `select data from desk_decision where desk_id = $1 and data->>'outcome' = $2 and at >= $3 order by at desc limit $4`,
      [this.deskId, options.outcome, iso(options.since), options.limit],
    )
    return data(rows).map(decode.decision)
  }

  async work(id: string): Promise<Work | undefined> {
    return first(await this.rows('select data from desk_work where desk_id = $1 and id = $2', [this.deskId, id]), decode.work)
  }

  async putWork(work: Work): Promise<void> {
    this.touched.add('works')
    await this.sql.query(
      `insert into desk_work (id, desk_id, open, created_at, data) values ($1, $2, $3, $4, $5)
       on conflict (id) do update set open = excluded.open, data = excluded.data`,
      [work.id, this.deskId, work.ended === undefined, iso(work.createdAt), work],
    )
  }

  async works(options: { open?: boolean; since?: number; ended?: number } = {}): Promise<Work[]> {
    const rows = options.open
      ? await this.rows('select data from desk_work where desk_id = $1 and open order by created_at', [this.deskId])
      : options.since !== undefined
        ? await this.rows('select data from desk_work where desk_id = $1 and created_at >= $2 order by created_at', [this.deskId, iso(options.since)])
        : options.ended !== undefined
          ? await this.rows(
            `select data from desk_work where desk_id = $1 and (open or id in (
               select id from desk_work where desk_id = $1 and not open order by created_at desc limit $2))
             order by created_at`, [this.deskId, options.ended])
          : await this.rows('select data from desk_work where desk_id = $1 order by created_at', [this.deskId])
    return data(rows).map(decode.work)
  }

  async follows(topicIds: readonly string[]): Promise<Follow[]> {
    if (topicIds.length === 0) return []
    return data(await this.rows('select data from desk_follow where desk_id = $1 and topic_id = any($2)', [this.deskId, [...topicIds]])).map(decode.follow)
  }

  async followsOf(workId: string): Promise<Follow[]> {
    return data(await this.rows('select data from desk_follow where desk_id = $1 and work_id = $2', [this.deskId, workId])).map(decode.follow)
  }

  async putFollow(follow: Follow): Promise<void> {
    this.touched.add('works')
    await this.sql.query(
      `insert into desk_follow (desk_id, topic_id, work_id, data) values ($1, $2, $3, $4)
       on conflict (desk_id, topic_id, work_id) do update set data = excluded.data`,
      [this.deskId, follow.topicId, follow.workId, follow],
    )
  }

  async deleteFollow(topicId: string, workId: string): Promise<void> {
    this.touched.add('works')
    await this.sql.query('delete from desk_follow where desk_id = $1 and topic_id = $2 and work_id = $3', [this.deskId, topicId, workId])
  }

  async assignment(id: string): Promise<Assignment | undefined> {
    return first(await this.rows('select data from desk_assignment where desk_id = $1 and id = $2', [this.deskId, id]), decode.assignment)
  }

  async assignmentsOf(workId: string): Promise<Assignment[]> {
    return data(await this.rows('select data from desk_assignment where desk_id = $1 and work_id = $2 order by created_at', [this.deskId, workId])).map(decode.assignment)
  }

  async assignmentOfThread(threadId: string): Promise<Assignment | undefined> {
    return first(await this.rows('select data from desk_assignment where desk_id = $1 and thread_id = $2 order by created_at desc limit 1', [this.deskId, threadId]), decode.assignment)
  }

  async putAssignment(assignment: Assignment): Promise<void> {
    this.touched.add('works')
    await this.sql.query(
      `insert into desk_assignment (id, desk_id, work_id, thread_id, created_at, data) values ($1, $2, $3, $4, $5, $6)
       on conflict (id) do update set thread_id = excluded.thread_id, data = excluded.data`,
      [assignment.id, this.deskId, assignment.workId, assignment.threadId ?? null, iso(assignment.createdAt), assignment],
    )
  }

  async outboxMessage(id: string): Promise<OutboxMessage | undefined> {
    return first(await this.rows('select data from desk_outbox where desk_id = $1 and id = $2', [this.deskId, id]), decode.outbox)
  }

  async outbox(workId?: string, since?: number): Promise<OutboxMessage[]> {
    const from = iso(since ?? 0)
    const rows = workId === undefined
      ? await this.rows('select data from desk_outbox where desk_id = $1 and queued_at >= $2 order by queued_at, id', [this.deskId, from])
      : await this.rows('select data from desk_outbox where desk_id = $1 and work_id = $2 and queued_at >= $3 order by queued_at, id', [this.deskId, workId, from])
    return data(rows).map(decode.outbox)
  }

  async putOutbox(message: OutboxMessage): Promise<void> {
    this.touched.add('works')
    await this.sql.query(
      `insert into desk_outbox (id, desk_id, work_id, topic_id, queued_at, data) values ($1, $2, $3, $4, $5, $6)
       on conflict (id) do update set data = excluded.data`,
      [message.id, this.deskId, message.workId ?? null, message.topicId, iso(message.queuedAt), message],
    )
  }

  async memory(options: { subjects?: readonly string[]; limit: number }): Promise<MemoryNote[]> {
    const rows = options.subjects
      ? await this.rows('select data from desk_memory where desk_id = $1 and subject = any($2::text[]) order by at desc, id limit $3', [this.deskId, [...options.subjects], options.limit])
      : await this.rows('select data from desk_memory where desk_id = $1 order by at desc, id limit $2', [this.deskId, options.limit])
    return data(rows).map(decode.memoryNote)
  }

  async putMemory(note: MemoryNote): Promise<void> {
    this.touched.add('memory')
    await this.sql.query(
      'insert into desk_memory (id, desk_id, subject, at, data) values ($1, $2, $3, $4, $5) on conflict (id) do update set data = excluded.data',
      [note.id, this.deskId, note.subject, iso(note.at), note],
    )
  }

  async deleteMemory(id: string): Promise<boolean> {
    this.touched.add('memory')
    return (await this.sql.query('delete from desk_memory where desk_id = $1 and id = $2 returning id', [this.deskId, id])).rows.length > 0
  }

  async trimMemory(subject: string, keep: number): Promise<void> {
    this.touched.add('memory')
    await this.sql.query(
      `delete from desk_memory where desk_id = $1 and subject = $2 and id not in (
         select id from desk_memory where desk_id = $1 and subject = $2 order by at desc, id limit $3)`,
      [this.deskId, subject, keep],
    )
  }

  async addUsage(day: string, side: 'works' | 'coordinator', used: Used): Promise<void> {
    if (used.tokens <= 0 && used.minutes <= 0) return
    this.touched.add('usage')
    await this.sql.query(
      `insert into desk_usage (desk_id, day, side, tokens, minutes, cost) values ($1, $2::date, $3, $4, $5, $6)
       on conflict (desk_id, day, side) do update set tokens = desk_usage.tokens + excluded.tokens, minutes = desk_usage.minutes + excluded.minutes,
         cost = desk_usage.cost + excluded.cost`,
      [this.deskId, day, side, Math.max(0, Math.round(used.tokens)), Math.max(0, used.minutes), Math.max(0, used.cost ?? 0)],
    )
  }

  async pushDevices(accountId?: string): Promise<PushDevice[]> {
    const { rows } = await this.sql.query(
      `select id, account_id, endpoint, p256dh, auth, device, created_at from desk_push_device
        where desk_id = $1 and ($2::text is null or account_id = $2) order by created_at`,
      [this.deskId, accountId ?? null],
    )
    return rows.map(row => {
      const device = column(row, 'device')
      return {
        id: textColumn(row, 'id'), deskId: this.deskId, accountId: textColumn(row, 'account_id'), endpoint: textColumn(row, 'endpoint'),
        keys: { p256dh: textColumn(row, 'p256dh'), auth: textColumn(row, 'auth') },
        ...(typeof device === 'string' ? { device } : {}), createdAt: millis(row, 'created_at'),
      }
    })
  }

  async putPushDevice(device: PushDevice): Promise<void> {
    await this.sql.query('delete from desk_push_device where desk_id = $1 and endpoint = $2 and id <> $3', [this.deskId, device.endpoint, device.id])
    await this.sql.query(
      `insert into desk_push_device (desk_id, id, account_id, endpoint, p256dh, auth, device, created_at) values ($1, $2, $3, $4, $5, $6, $7, $8)
        on conflict (desk_id, id) do update set account_id = excluded.account_id, endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth, device = excluded.device`,
      [this.deskId, device.id, device.accountId, device.endpoint, device.keys.p256dh, device.keys.auth, device.device ?? null, new Date(device.createdAt)],
    )
  }

  async deletePushDevice(id: string): Promise<boolean> {
    const { rows } = await this.sql.query('delete from desk_push_device where desk_id = $1 and id = $2 returning id', [this.deskId, id])
    return rows.length > 0
  }

  async digest(): Promise<DigestSetting | undefined> {
    const { rows } = await this.sql.query('select email, hour, sent_day, screen from desk_digest where desk_id = $1', [this.deskId])
    const row = rows[0]
    if (!row) return undefined
    const sentDay = column(row, 'sent_day')
    const screen = column(row, 'screen')
    return {
      deskId: this.deskId, email: textColumn(row, 'email'), hour: Number(column(row, 'hour')),
      ...(typeof sentDay === 'string' ? { sentDay } : {}), ...(typeof screen === 'string' ? { screen } : {}),
    }
  }

  async setDigest(setting: DigestSetting | undefined): Promise<void> {
    if (!setting) {
      await this.sql.query('delete from desk_digest where desk_id = $1', [this.deskId])
      return
    }
    await this.sql.query(
      `insert into desk_digest (desk_id, email, hour, sent_day, screen) values ($1, $2, $3, $4, $5)
        on conflict (desk_id) do update set email = excluded.email, hour = excluded.hour, sent_day = excluded.sent_day, screen = excluded.screen`,
      [this.deskId, setting.email, setting.hour, setting.sentDay ?? null, setting.screen ?? null],
    )
  }

  async addWorkUsage(month: string, workId: string, used: Used): Promise<void> {
    if (used.tokens <= 0 && used.minutes <= 0) return
    this.touched.add('usage')
    await this.sql.query(
      `insert into desk_usage_work (desk_id, month, work_id, tokens, minutes, cost) values ($1, $2, $3, $4, $5, $6)
       on conflict (desk_id, month, work_id) do update set tokens = desk_usage_work.tokens + excluded.tokens, minutes = desk_usage_work.minutes + excluded.minutes,
         cost = desk_usage_work.cost + excluded.cost`,
      [this.deskId, month, workId, Math.max(0, Math.round(used.tokens)), Math.max(0, used.minutes), Math.max(0, used.cost ?? 0)],
    )
  }

  async topWorkUsage(month: string, limit: number): Promise<Array<{ workId: string } & Used>> {
    const { rows } = await this.sql.query(
      'select work_id, tokens::float8 as tokens, minutes, cost from desk_usage_work where desk_id = $1 and month = $2 order by tokens desc, minutes desc limit $3',
      [this.deskId, month, limit],
    )
    return rows.map(row => ({ workId: textColumn(row, 'work_id'), tokens: Number(column(row, 'tokens')), minutes: Number(column(row, 'minutes')), cost: Number(column(row, 'cost')) }))
  }

  async usage(from: string, to: string): Promise<UsageDay[]> {
    const { rows } = await this.sql.query(
      `select to_char(day, 'YYYY-MM-DD') as day, side, tokens::float8 as tokens, minutes, cost from desk_usage
        where desk_id = $1 and day between $2::date and $3::date order by day`,
      [this.deskId, from, to],
    )
    const days = new Map<string, UsageDay>()
    for (const row of rows) {
      const day = textColumn(row, 'day')
      const entry = days.get(day) ?? { day, works: { tokens: 0, minutes: 0 }, coordinator: { tokens: 0, minutes: 0 } }
      const cost = Number(column(row, 'cost'))
      const used = { tokens: Number(column(row, 'tokens')), minutes: Number(column(row, 'minutes')), ...(cost > 0 ? { cost } : {}) }
      if (textColumn(row, 'side') === 'coordinator') entry.coordinator = used
      else entry.works = used
      days.set(day, entry)
    }
    return [...days.values()]
  }

  async lastSignalBySource(): Promise<Record<string, number>> {
    const { rows } = await this.sql.query('select source_id, at from desk_source_heard where desk_id = $1', [this.deskId])
    return Object.fromEntries(rows.map(row => [textColumn(row, 'source_id'), millis(row, 'at')]))
  }

  async sourceHeard(sourceId: string, at: number): Promise<void> {
    await this.sql.query(
      `insert into desk_source_heard (desk_id, source_id, at) values ($1, $2, $3)
        on conflict (desk_id, source_id) do update set at = greatest(desk_source_heard.at, excluded.at)`,
      [this.deskId, sourceId, new Date(at)],
    )
  }

  async usageReadAt(): Promise<number | undefined> {
    const { rows } = await this.sql.query('select read_at from desk_usage_read where desk_id = $1', [this.deskId])
    return rows[0] === undefined ? undefined : millis(rows[0], 'read_at')
  }

  async setUsageReadAt(at: number): Promise<void> {
    await this.sql.query(
      'insert into desk_usage_read (desk_id, read_at) values ($1, $2) on conflict (desk_id) do update set read_at = excluded.read_at',
      [this.deskId, new Date(at)],
    )
  }

  async enqueue(effect: Omit<DeskEffectRow, 'deskId' | 'createdAt'>): Promise<void> {
    await this.sql.query(
      'insert into desk_effect (desk_id, kind, key, payload) values ($1, $2, $3, $4) on conflict do nothing',
      [this.deskId, effect.kind, effect.key, effect.payload],
    )
  }
}

export interface DeskStorePgConfig {
  /** `postgresql://…`; the plugin opens a small pool and closes it with the plugin. */
  url?: string
  /** A client the caller owns (PGlite in tests). Wins over `url`. */
  sql?: SqlClient
  bootstrap?: boolean
  /** How long a command waits for its Desk's lock. Default 5 s. */
  lockTimeoutMs?: number
}

/** How long a relay holds the rows it claimed. */
const RELAY_CLAIM_SECONDS = 30

/** The Postgres error for a lock that was not granted in time. */
const LOCK_NOT_AVAILABLE = '55P03'

class PgDeskStore extends DeskStore {
  constructor(ctx: Context, private readonly sql: SqlClient, private readonly lockTimeoutMs: number) {
    super(ctx)
  }

  async atomic<T>(deskId: string, work: (tx: DeskTx) => Promise<T>, options: AtomicOptions = {}): Promise<T> {
    try {
      const outcome = await this.sql.transaction(async (tx): Promise<{ result: T; change?: DeskChange }> => {
        if (options.lock !== false) {
          // A blocking lock: commands for one Desk wait for each other, on every server.
          await tx.query(`set local lock_timeout = '${Math.max(1, Math.round(this.lockTimeoutMs))}ms'`)
          await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`tnega:desk:${deskId}`])
        }
        const desk = new PgDeskTx(deskId, tx)
        const result = await work(desk)
        if (desk.touched.size === 0) return { result }
        // One number per Desk that every write moves on, so a screen on another server sees it too.
        const { rows } = await tx.query(
          `insert into desk_revision (desk_id, revision) values ($1, 1)
           on conflict (desk_id) do update set revision = desk_revision.revision + 1 returning revision`,
          [deskId],
        )
        const change: DeskChange = { deskId, revision: Number(column(rows[0], 'revision')), areas: [...desk.touched].sort() }
        return { result, change }
      })
      if (outcome.change) this.changed(outcome.change)
      return outcome.result
    } catch (error) {
      if (sqlState(error) === LOCK_NOT_AVAILABLE) throw new DeskError(`Desk ${deskId} is busy; try again`, 'DESK_BUSY', { cause: error })
      throw error
    }
  }

  async revision(deskId: string): Promise<number> {
    const { rows } = await this.sql.query('select revision from desk_revision where desk_id = $1', [deskId])
    return rows[0] === undefined ? 0 : Number(column(rows[0], 'revision'))
  }

  async desks(): Promise<DeskRecord[]> {
    return data((await this.sql.query('select data from desk order by id')).rows).map(decode.desk)
  }

  async pushKeys(fresh: PushKeys): Promise<PushKeys> {
    await this.sql.query('insert into desk_push_keys (id, public_key, private_key) values (1, $1, $2) on conflict (id) do nothing', [fresh.publicKey, fresh.privateKey])
    const row = (await this.sql.query('select public_key, private_key from desk_push_keys where id = 1')).rows[0]
    if (row === undefined) throw new Error('the push keys could not be read back')
    return { publicKey: textColumn(row, 'public_key'), privateKey: textColumn(row, 'private_key') }
  }

  async allSources(): Promise<SourceRecord[]> {
    return data((await this.sql.query('select data from desk_source order by desk_id, name')).rows).map(decode.source)
  }

  async sourceByHook(hookId: string): Promise<SourceRecord | undefined> {
    return first((await this.sql.query('select data from desk_source where hook_id = $1', [hookId])).rows, decode.source)
  }

  /**
   * Claims rows first (one statement, `for update skip locked`, a short
   * claim), so two servers relaying at once take different rows; then sends
   * each and deletes it, with no transaction held across the send (the effect
   * queue may share this database connection). A row whose send fails is let
   * go for the next round, and only its own Desk's later rows wait behind it.
   * A server that dies holding a claim loses it after the claim runs out.
   */
  async relayEffects(send: (effect: DeskEffectRow) => Promise<void>, limit = 20): Promise<number> {
    const { rows } = await this.sql.query(
      `update desk_effect set claimed_until = clock_timestamp() + interval '${RELAY_CLAIM_SECONDS} seconds'
        where (desk_id, kind, key) in (
          select desk_id, kind, key from desk_effect
           where claimed_until is null or claimed_until < clock_timestamp()
           order by created_at limit $1 for update skip locked)
        returning desk_id, kind, key, payload, created_at`,
      [limit],
    )
    const effects: DeskEffectRow[] = rows.map(row => ({
      deskId: textColumn(row, 'desk_id'), kind: textColumn(row, 'kind'), key: textColumn(row, 'key'),
      payload: json(row, 'payload'), createdAt: millis(row, 'created_at'),
    })).sort((a, b) => a.createdAt - b.createdAt)
    const stuck = new Set<string>()
    let sent = 0
    for (const effect of effects) {
      const where = [effect.deskId, effect.kind, effect.key]
      if (!stuck.has(effect.deskId)) {
        try {
          await send(effect)
          await this.sql.query('delete from desk_effect where desk_id = $1 and kind = $2 and key = $3', where)
          sent += 1
          continue
        } catch {
          // Its Desk's later rows keep their order behind it; other Desks go on.
          stuck.add(effect.deskId)
        }
      }
      await this.sql.query('update desk_effect set claimed_until = null where desk_id = $1 and kind = $2 and key = $3', where)
    }
    return sent
  }
}

/** Mount: `await ctx.plugin(deskStorePg, { url: process.env.DATABASE_URL })`. */
export const deskStorePg = {
  name: 'desk-store-pg',
  async apply(ctx: Context, config: DeskStorePgConfig): Promise<void> {
    const pool = config.sql ? undefined : new pg.Pool({ connectionString: config.url, max: 4 })
    // An idle connection that Postgres closes must not crash the server; the pool reconnects on the next query.
    pool?.on('error', error => console.warn(`[desk-store-pg] lost an idle Postgres connection: ${error.message}`))
    const sql = config.sql ?? (pool ? poolClient(pool) : undefined)
    if (!sql) throw new TypeError('desk-store-pg needs a url or a sql client')
    try {
      if (config.bootstrap !== false) await bootstrapDeskTables(sql)
    } catch (error) {
      await pool?.end()
      throw error
    }
    new PgDeskStore(ctx, sql, config.lockTimeoutMs ?? 5_000)
    ctx.fiber.effect(() => async () => { await pool?.end() }, 'desk-store-pg/pool')
  },
}

export const name = '@virga/desk-store-pg'

/**
 * Whether the database at `url` answers, and the Desk's schema version there
 * (`undefined` before the first start made the tables). Reads only.
 */
export async function probeDeskDatabase(url: string): Promise<{ version?: number }> {
  const pool = new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 5_000, query_timeout: 5_000 })
  try {
    await pool.query('select 1')
    const { rows } = await pool.query(`select to_regclass('desk_schema') is not null as present`)
    if (rows[0] === undefined || column(rows[0], 'present') !== true) return {}
    const versions = await pool.query('select version from desk_schema where id = 1')
    return versions.rows[0] === undefined ? {} : { version: Number(column(versions.rows[0], 'version')) }
  } finally {
    await pool.end()
  }
}
