import { type Assignment, type DeskLimits, type PolicyBody, type PolicyReplay, type ReplayChange, type Work } from '@virga/desk'
import { actNotReady, gate, newlyActing } from '@virga/policy'
import type { DeskTx } from '@virga/desk-store'

/**
 * SA6 (docs/plans/super-agent-backend.md §10): how much the Desk takes on by
 * itself. Work slots, the daily limit, budgets and Policy replay, as helpers
 * the engine calls inside its transactions.
 */

/** How far back forecasts count as evidence that a rule may act. */
export const ACT_EVIDENCE_WINDOW_MS = 30 * 24 * 60 * 60_000
const DAY_MS = 24 * 60 * 60_000

/** A person asked for it (or the Desk's owner took it up): it may use the slot kept for people. */
export function personWork(work: Work): boolean {
  return work.mandate.strength === 'explicit' || work.mandate.grantedBy !== undefined
}

/**
 * Whether a Work's latest Assignment holds a slot: launching or running, also
 * while it waits for an answer, since an answer goes straight to its thread.
 * Not one that finished its part and only follows its own open pull request
 * (it said ready): reviews come back to it and run at once, but meanwhile
 * nothing runs, and holding the slot would keep new asks waiting for days.
 */
function holdsSlot(work: Work, latest: Assignment | undefined, onOwnPull: boolean): boolean {
  if (!latest || work.ended) return false
  if (latest.status === 'running' && onOwnPull) {
    const report = work.latestReport
    const pending = work.inputs.some(input => input.deliveredAt === undefined || (report !== undefined && input.at > report.at))
    // Only `ready`: `progress` comes in the middle of a turn, which still runs.
    if (report && report.kind === 'ready' && !pending) return false
  }
  return latest.status === 'pending' || latest.status === 'running'
}

/** Open Works with their latest Assignment, and whether each follows an open pull request of its own. */
async function openWorks(tx: DeskTx): Promise<Array<{ work: Work; latest: Assignment | undefined; onOwnPull: boolean }>> {
  const out = []
  for (const work of await tx.works({ open: true })) {
    const latest = (await tx.assignmentsOf(work.id)).at(-1)
    const onOwnPull = latest?.status === 'running' && (await tx.followsOf(work.id)).some(follow => follow.own && !follow.closed)
    out.push({ work, latest, onOwnPull })
  }
  return out
}

/** Assignments waiting to launch. */
export async function waitingAssignments(tx: DeskTx): Promise<Assignment[]> {
  return (await openWorks(tx)).flatMap(entry => entry.latest?.status === 'waiting' ? [entry.latest] : [])
}

/** Whether a new Assignment for this Work may launch now, or waits for a slot. */
export async function slotFree(tx: DeskTx, limits: DeskLimits, work: Work): Promise<boolean> {
  const others = (await openWorks(tx)).filter(entry => entry.work.id !== work.id)
  const held = others.filter(entry => holdsSlot(entry.work, entry.latest, entry.onOwnPull)).length
  // Works already waiting go first: people's for anyone, everyone's for a rule's.
  const ahead = others.filter(entry => entry.latest?.status === 'waiting' && (personWork(entry.work) || !personWork(work))).length
  return held + ahead < limits.slots + (personWork(work) ? 1 : 0)
}

/**
 * Waiting Assignments that may launch now, in order: people's work first,
 * then the oldest. Each one taken counts against the slots.
 */
export async function launchable(tx: DeskTx, limits: DeskLimits): Promise<Array<{ work: Work; assignment: Assignment }>> {
  const all = await openWorks(tx)
  let held = all.filter(entry => holdsSlot(entry.work, entry.latest, entry.onOwnPull)).length
  const waiting = all
    .flatMap(entry => entry.latest?.status === 'waiting' ? [{ work: entry.work, assignment: entry.latest }] : [])
    .sort((a, b) => Number(personWork(b.work)) - Number(personWork(a.work)) || a.assignment.createdAt - b.assignment.createdAt)
  const out = []
  for (const entry of waiting) {
    if (held >= limits.slots + (personWork(entry.work) ? 1 : 0)) continue
    out.push(entry)
    held += 1
  }
  return out
}

/** Works rules started by themselves in the last day: the daily limit counts these. */
export async function startedByRules(tx: DeskTx, now: number): Promise<number> {
  return (await tx.works({ since: now - DAY_MS })).filter(work => !personWork(work) && work.createdAt > now - DAY_MS).length
}

/** Reviewed forecasts per rule since `since`. */
export async function ruleReviews(tx: DeskTx, since: number, max: number): Promise<Map<string, { forecasts: number; right: number; wrong: number }>> {
  const counts = new Map<string, { forecasts: number; right: number; wrong: number }>()
  for (const decision of await tx.decisions({ outcome: 'forecast', since, limit: max })) {
    for (const judgement of decision.judgements ?? []) {
      if (!judgement.applies) continue
      const row = counts.get(judgement.ruleId) ?? { forecasts: 0, right: 0, wrong: 0 }
      row.forecasts += 1
      if (decision.review?.right === true) row.right += 1
      if (decision.review?.right === false) row.wrong += 1
      counts.set(judgement.ruleId, row)
    }
  }
  return counts
}

/** Rules a draft lets act that have not earned it yet. */
export async function rulesNotReady(tx: DeskTx, saved: PolicyBody | undefined, draft: PolicyBody, now: number, max: number): Promise<Array<{ ruleId: string; reason: string }>> {
  const fresh = newlyActing(saved, draft)
  if (fresh.length === 0) return []
  const counts = await ruleReviews(tx, now - ACT_EVIDENCE_WINDOW_MS, max)
  return fresh.flatMap(ruleId => {
    const reason = actNotReady(counts.get(ruleId) ?? { right: 0, wrong: 0 })
    return reason ? [{ ruleId, reason }] : []
  })
}

function answer(result: ReturnType<typeof gate>): ReplayChange['before'] {
  return result.admitted ? { admitted: true, strength: result.strength, reason: result.reason } : { admitted: false, reason: result.reason }
}

/** Runs the saved and the draft Policy's Gate over recorded Signals and lists where they differ. */
export async function replay(tx: DeskTx, saved: PolicyBody, draft: PolicyBody, options: { since: number; limit: number; now: number; max: number }): Promise<PolicyReplay> {
  const signals = await tx.signals({ since: options.since, limit: options.limit })
  const changes: ReplayChange[] = []
  let admitted = 0
  let dropped = 0
  let restrengthened = 0
  for (const signal of signals) {
    const topic = signal.topicIds[0] ? await tx.topic(signal.topicIds[0]) : undefined
    const before = answer(gate(signal, saved, topic?.externalKey))
    const after = answer(gate(signal, draft, topic?.externalKey))
    if (before.admitted === after.admitted && before.strength === after.strength) continue
    if (!before.admitted) admitted += 1
    else if (!after.admitted) dropped += 1
    else restrengthened += 1
    if (changes.length < 50) {
      changes.push({
        signalId: signal.id, at: signal.at, actor: signal.actor, text: signal.body.text, before, after,
        ...(topic ? { topic: { externalKey: topic.externalKey, ...(topic.title ? { title: topic.title } : {}), ...(topic.url ? { url: topic.url } : {}) } } : {}),
      })
    }
  }
  return {
    since: options.since, signals: signals.length, admitted, dropped, restrengthened, changes,
    notReady: await rulesNotReady(tx, saved, draft, options.now, options.max),
  }
}

/** Whether what was used is past the budget, and a line saying by how much. */
export function overBudget(work: Work, used: { tokens: number; minutes: number }): string | undefined {
  const { tokens, minutes } = work.mandate.budget
  if (used.tokens > tokens) return `it used ${used.tokens.toLocaleString('en-US')} tokens of its ${tokens.toLocaleString('en-US')}`
  if (used.minutes > minutes) return `it worked ${Math.round(used.minutes)} minutes of its ${minutes}`
  return undefined
}
