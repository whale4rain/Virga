import { Service, type Context } from '@tnega/core'
import type {
  Assignment,
  Decision,
  DecisionOutcome,
  DeskChange,
  DeskRecord,
  DigestSetting,
  PushDevice,
  Disposition,
  Follow,
  MemoryNote,
  OutboxMessage,
  PolicyRecord,
  Signal,
  SourceRecord,
  Topic,
  UsageDay,
  Used,
  Work,
} from '@virga/desk'

declare module '@tnega/core' {
  interface ServiceMap {
    deskStore: DeskStore
  }
}

/** One outside action written in a command's transaction; the relay hands it to `ctx.effects`. */
export interface DeskEffectRow {
  deskId: string
  kind: string
  /** Starts with the Desk id (see `deskEffectKey`). */
  key: string
  payload: Readonly<Record<string, unknown>>
  createdAt: number
}

/**
 * Everything one Desk command reads and writes, inside one transaction. A
 * write is visible to later reads of the same transaction and is undone with
 * it. Ids are opaque; the platform's own names are unique only within a Desk.
 */
export interface DeskTx {
  readonly deskId: string
  desk(): Promise<DeskRecord | undefined>
  putDesk(record: DeskRecord): Promise<void>

  source(id: string): Promise<SourceRecord | undefined>
  sourceByName(kind: string, name: string): Promise<SourceRecord | undefined>
  sources(): Promise<SourceRecord[]>
  putSource(record: SourceRecord): Promise<void>

  /** The latest saved version, if any. */
  policy(): Promise<PolicyRecord | undefined>
  /** One saved version: the one a Mandate relied on. */
  policyAt(version: number): Promise<PolicyRecord | undefined>
  putPolicy(record: PolicyRecord): Promise<void>

  /** Stores a Signal; `false` when this Source already has one with its external id. */
  insertSignal(signal: Signal): Promise<boolean>
  signal(id: string): Promise<Signal | undefined>
  signalByExternal(sourceId: string, externalId: string): Promise<Signal | undefined>
  /** Signals that arrived since `since`, newest first. */
  signals(options: { since: number; limit: number }): Promise<Signal[]>
  /** Signals since `since` the Gate set aside as from someone who may not ask, not yet answered by the owner; newest first. */
  relaySignals(options: { since: number; limit: number }): Promise<Signal[]>

  topic(id: string): Promise<Topic | undefined>
  topicByKey(sourceId: string, externalKey: string): Promise<Topic | undefined>
  putTopic(topic: Topic): Promise<void>
  /** Topics with Signals queued or an Assessment in progress. */
  activeTopics(): Promise<Topic[]>
  linkSignalTopic(signalId: string, topicId: string, at: number, human: boolean): Promise<void>
  /** When the latest Signal on a Topic arrived, if any. */
  lastSignalAt(topicId: string): Promise<number | undefined>

  disposition(signalId: string): Promise<Disposition | undefined>
  putDisposition(signalId: string, disposition: Disposition): Promise<void>

  /** Stores a Decision, or replaces it (a review). */
  putDecision(decision: Decision): Promise<void>
  decision(id: string): Promise<Decision | undefined>
  /** Decisions with this outcome made since `since`, newest first. */
  decisions(options: { outcome: DecisionOutcome; since: number; limit: number }): Promise<Decision[]>

  work(id: string): Promise<Work | undefined>
  putWork(work: Work): Promise<void>
  /**
   * Works, oldest first: only open ones with `open`; created at or after `since`; or, with
   * `ended`, every open Work and only that many of the latest ended ones.
   */
  works(options?: { open?: boolean; since?: number; ended?: number }): Promise<Work[]>

  follows(topicIds: readonly string[]): Promise<Follow[]>
  followsOf(workId: string): Promise<Follow[]>
  putFollow(follow: Follow): Promise<void>
  deleteFollow(topicId: string, workId: string): Promise<void>

  assignment(id: string): Promise<Assignment | undefined>
  assignmentsOf(workId: string): Promise<Assignment[]>
  assignmentOfThread(threadId: string): Promise<Assignment | undefined>
  putAssignment(assignment: Assignment): Promise<void>

  outboxMessage(id: string): Promise<OutboxMessage | undefined>
  /** A Work's messages (all the Desk's without `workId`), queued at or after `since` when given; oldest first. */
  outbox(workId?: string, since?: number): Promise<OutboxMessage[]>
  putOutbox(message: OutboxMessage): Promise<void>

  /** Notes, newest first: these subjects', or all (`undefined`). */
  memory(options: { subjects?: readonly string[]; limit: number }): Promise<MemoryNote[]>
  putMemory(note: MemoryNote): Promise<void>
  deleteMemory(id: string): Promise<boolean>
  /** Keeps a subject's newest `keep` notes. */
  trimMemory(subject: string, keep: number): Promise<void>

  /** Adds to a day's usage of the Desk's Works or its coordinator. */
  addUsage(day: string, side: 'works' | 'coordinator', used: Used): Promise<void>
  /** The devices that take this Desk's pushes; with `accountId`, one person's. */
  pushDevices(accountId?: string): Promise<PushDevice[]>
  /** Saves a device; the same endpoint again replaces it. */
  putPushDevice(device: PushDevice): Promise<void>
  /** Forgets a device (gone, or the person took it off); answers whether it was there. */
  deletePushDevice(id: string): Promise<boolean>
  /** The Desk's daily digest, if it has one. */
  digest(): Promise<DigestSetting | undefined>
  /** Sets the digest, or with `undefined` turns it off. */
  setDigest(setting: DigestSetting | undefined): Promise<void>
  /** Adds to one Work's use in a month (`YYYY-MM`). */
  addWorkUsage(month: string, workId: string, used: Used): Promise<void>
  /** The Works that used the most in a month, most first. */
  topWorkUsage(month: string, limit: number): Promise<Array<{ workId: string } & Used>>
  /** Days from `from` to `to` (inclusive, `YYYY-MM-DD`), oldest first; days with no use are left out. */
  usage(from: string, to: string): Promise<UsageDay[]>
  /** When something from each Source last arrived here (not the platform's own event time). */
  lastSignalBySource(): Promise<Record<string, number>>
  /** Something from this Source arrived now: a Signal, or a redelivery of one. */
  sourceHeard(sourceId: string, at: number): Promise<void>
  /** Where the last reading of the coordinator's use ended. */
  usageReadAt(): Promise<number | undefined>
  setUsageReadAt(at: number): Promise<void>

  /** Writes an outside action for the relay; the same kind and key twice is one row. */
  enqueue(effect: Omit<DeskEffectRow, 'deskId' | 'createdAt'>): Promise<void>
}

export interface AtomicOptions {
  /**
   * Take the Desk's lock (default). Commands that write take it, so commands
   * for one Desk run one at a time across server instances; a read that only
   * looks may skip it.
   */
  lock?: boolean
}

/**
 * `ctx.deskStore`: where Desks keep their state. One Provider per state
 * kind (Postgres on a server). The engine is the only writer.
 */
export abstract class DeskStore extends Service {
  constructor(ctx: Context) {
    super(ctx, 'deskStore')
  }

  /**
   * Runs `work` in one transaction for one Desk. With the lock, a command
   * that waits longer than the Provider's lock timeout fails with
   * `DeskError('DESK_BUSY')`, which callers treat as retryable.
   */
  abstract atomic<T>(deskId: string, work: (tx: DeskTx) => Promise<T>, options?: AtomicOptions): Promise<T>

  /** How many writing commands this Desk has had, on every server: 0 before the first. */
  abstract revision(deskId: string): Promise<number>

  private readonly watchers = new Set<(change: DeskChange) => void>()

  /** Hears every write committed through this store in this process; answers how to stop. */
  watch(listener: (change: DeskChange) => void): () => void {
    this.watchers.add(listener)
    return () => { this.watchers.delete(listener) }
  }

  /** A Provider calls this after a writing command commits. A watcher that throws does not stop the others. */
  protected changed(change: DeskChange): void {
    for (const watcher of [...this.watchers]) {
      try {
        watcher(change)
      } catch {
        // A screen's listener must never fail the command that already committed.
      }
    }
  }

  /** Every Desk, for the control loop's pass. */
  abstract desks(): Promise<DeskRecord[]>
  /**
   * The server's one key pair for signing pushes (VAPID): `fresh` is kept if
   * there is none yet, and whichever is kept is answered, so every server
   * process signs with the same pair.
   */
  abstract pushKeys(fresh: PushKeys): Promise<PushKeys>
  /** Every Desk's Sources, in one read. */
  abstract allSources(): Promise<SourceRecord[]>

  /** The Source a webhook URL names, on whichever Desk it is. */
  abstract sourceByHook(hookId: string): Promise<SourceRecord | undefined>

  /**
   * Hands up to `limit` stored effects, oldest first, to `send`, deleting each
   * once `send` returns. Two relays at the same time take different rows.
   * At least once: a relay that dies after `send` leaves its rows to be sent
   * again, so the effect queue (keyed by kind and key) and every handler
   * behind it must take a repeat. A row whose `send` throws stays for the
   * next round, and so do the later rows of its Desk; other Desks go on.
   * Answers how many were sent.
   */
  abstract relayEffects(send: (effect: DeskEffectRow) => Promise<void>, limit?: number): Promise<number>
}

/** A VAPID key pair, base64url as the push services take them. */
export interface PushKeys {
  publicKey: string
  privateKey: string
}

export const name = '@virga/desk-store'
