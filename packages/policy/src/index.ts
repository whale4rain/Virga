import { createHash } from 'node:crypto'
import { ACT_EVIDENCE, quotedField, type AcceptMode, type AdmissionRule, type Budget, type DeskLimits, type Mandate, type PolicyBody, type PolicyRule, type Signal, type SignalEvent, type SourcePolicy, type Strength } from '@virga/desk'

/**
 * The Desk's Policy in plain code: the Gate, the version hash and the
 * validation of a saved body. No model and no I/O, so every rule is a test.
 */

export const DEFAULT_POLICY: PolicyBody = { acceptMode: 'observe', rules: [], sources: {} }

/** The Gate's answer: a strength, or why the Signal is not admitted. */
export type GateResult =
  | { admitted: true; strength: Strength; reason: string }
  | { admitted: false; reason: string }

/**
 * An admission row's `topic` names a Topic key or a family of them: `issue/`
 * matches every issue, `check/main` matches `check/main` and `check/main/...`
 * but not `check/main-experimental`, and `issue/1` does not match `issue/12`.
 */
export function topicMatches(pattern: string, key: string): boolean {
  if (pattern.endsWith('/')) return key.startsWith(pattern)
  return key === pattern || key.startsWith(`${pattern}/`)
}

/** Whether one admission row takes a Signal on a Topic with this key. */
export function admits(row: AdmissionRule, signal: Pick<Signal, 'actor' | 'event'>, part: SourcePolicy, topicKey: string | undefined): boolean {
  if (row.event !== undefined && row.event !== signal.event) return false
  if (row.topic !== undefined && !topicMatches(row.topic, topicKey ?? '')) return false
  if (row.from === 'anyone') return true
  if (row.from === 'bots') return signal.actor.bot && part.bots.includes(signal.actor.id)
  return !signal.actor.bot && part.allowed.includes(signal.actor.id)
}

/**
 * Who may start work (dsh-superagent 002, Strength table):
 *
 * - an allowed person who addresses tnega is an explicit request;
 * - a bot on the Source's bot list that addresses tnega is an inferred
 *   candidate, never explicit;
 * - a message a row of the Source's admission table takes (a new issue from
 *   anyone, a failed check on main) is an inferred candidate, addressed or not;
 * - inferred candidates are not admitted while the accept mode is `off`;
 * - everything else is not admitted.
 *
 * A person's follow-up on a Topic a Work follows never reaches the Gate: it
 * belongs to that Work. `topicKey` is the primary Topic's key, for the
 * admission table.
 */
export function gate(signal: Pick<Signal, 'actor' | 'addressed' | 'sourceId' | 'event'>, policy: PolicyBody, topicKey?: string): GateResult {
  const part: SourcePolicy = policy.sources[signal.sourceId] ?? { allowed: [], bots: [] }
  if (signal.addressed && !signal.actor.bot && part.allowed.includes(signal.actor.id)) {
    return { admitted: true, strength: 'explicit', reason: 'allowed_person' }
  }
  const listedBot = signal.addressed !== undefined && signal.actor.bot && part.bots.includes(signal.actor.id)
  const row = (part.admission ?? []).findIndex(entry => admits(entry, signal, part, topicKey))
  if (listedBot || row >= 0) {
    if (policy.acceptMode === 'off') return { admitted: false, reason: 'accept_mode_off' }
    return { admitted: true, strength: 'inferred', reason: listedBot ? 'listed_bot' : `admission_${row + 1}` }
  }
  if (!signal.addressed) return { admitted: false, reason: 'not_addressed' }
  if (signal.actor.bot) return { admitted: false, reason: 'bot_not_listed' }
  return { admitted: false, reason: 'not_allowed' }
}

/**
 * Whether a Work's Mandate still holds under a Policy: an explicit one while
 * its requester is still allowed on that Source; an inferred one while the
 * Desk acts on inferred requests and every rule it relied on is still on
 * with the same words. A Mandate the Desk's owner granted (reassess) holds
 * while the Source is in the Policy.
 */
export function mandateHolds(mandate: Mandate, policy: PolicyBody, granted?: PolicyBody): boolean {
  const part = policy.sources[mandate.askedBy.sourceId]
  if (mandate.grantedBy) return part !== undefined
  if (mandate.strength === 'explicit') return part?.allowed.includes(mandate.askedBy.actor.id) === true
  if (!acceptsInferred(policy.acceptMode)) return false
  return mandate.rules.every(id => {
    const now = policy.rules.find(rule => rule.id === id)
    const then = granted?.rules.find(rule => rule.id === id)
    // A rule granted before rules could act on their own (`act` absent then) keeps holding while it is on.
    const acting = now?.act === true || then?.act === undefined
    return now?.enabled === true && acting && (then === undefined || then.text === now.text)
  })
}

/** Why a Policy change bears on a Work's Mandate; empty when it does not. */
export function policyEffects(mandate: Mandate, before: PolicyBody, after: PolicyBody): string[] {
  const reasons: string[] = []
  const asker = quotedField(mandate.askedBy.actor.name ?? mandate.askedBy.actor.id)
  const was = before.sources[mandate.askedBy.sourceId]
  const now = after.sources[mandate.askedBy.sourceId]
  if (mandate.strength === 'explicit' && !mandate.grantedBy && was?.allowed.includes(mandate.askedBy.actor.id) && !now?.allowed.includes(mandate.askedBy.actor.id)) {
    reasons.push(`${asker}, who asked for this Work, may no longer start work on this Source`)
  }
  if (mandate.grantedBy && was && !now) reasons.push('the Source this Work came from was removed from the Policy')
  if (mandate.strength === 'inferred') {
    if (acceptsInferred(before.acceptMode) && !acceptsInferred(after.acceptMode)) reasons.push(`the Desk no longer acts on inferred requests (accept mode ${after.acceptMode})`)
    for (const id of mandate.rules) {
      const then = before.rules.find(rule => rule.id === id)
      const rule = after.rules.find(entry => entry.id === id)
      if (!rule) {
        if (then) reasons.push(`rule ${id}, which this Work relies on, was removed`)
      } else if (!then) reasons.push(`rule ${id}, which this Work relied on, is back and reads: ${rule.text}`)
      else if (!rule.enabled && then.enabled) reasons.push(`rule ${id}, which this Work relies on, was turned off`)
      else if (then.act === true && rule.act !== true) reasons.push(`rule ${id}, which this Work relies on, may no longer start work by itself`)
      else if (then && then.text !== rule.text) reasons.push(`rule ${id}, which this Work relies on, now reads: ${rule.text}`)
    }
  }
  return reasons
}

/** Whether the Desk acts on inferred candidates at all (Act mode); each rule still has to be allowed to. */
export function acceptsInferred(mode: AcceptMode): boolean {
  return mode === 'act'
}

/**
 * The rules among `applying` that let an inferred request start work by
 * itself: on, allowed to act, in Act mode. Empty: it is only a forecast.
 */
export function actingRules(policy: PolicyBody, applying: readonly string[]): string[] {
  if (!acceptsInferred(policy.acceptMode)) return []
  return applying.filter(id => policy.rules.some(rule => rule.id === id && rule.enabled && rule.act === true))
}

/** Rules a new body lets act that the saved one did not, or whose words changed: their evidence was for other words. */
export function newlyActing(before: PolicyBody | undefined, after: PolicyBody): string[] {
  return after.rules.filter(rule => {
    if (rule.act !== true) return false
    const was = before?.rules.find(entry => entry.id === rule.id)
    return was?.act !== true || was.text !== rule.text
  }).map(rule => rule.id)
}

/** Why a rule has not earned acting by itself yet, from its reviewed forecasts; `undefined` when it has. */
export function actNotReady(counts: { right: number; wrong: number }): string | undefined {
  const reviewed = counts.right + counts.wrong
  if (reviewed < ACT_EVIDENCE.reviewed) return `only ${reviewed} of its forecasts were reviewed; ${ACT_EVIDENCE.reviewed} are needed`
  if (counts.right / reviewed < ACT_EVIDENCE.rightShare) return `${counts.right} of ${reviewed} reviewed forecasts were right; ${Math.round(ACT_EVIDENCE.rightShare * 100)}% are needed`
  return undefined
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, stable(entry)]))
  }
  return value
}

/** The hash of rules, accept mode and Source parts; every Mandate records the version it relied on. */
export function policyHash(body: PolicyBody): string {
  return createHash('sha256').update(JSON.stringify(stable(body))).digest('hex').slice(0, 16)
}

function strings(value: unknown, what: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some(entry => typeof entry !== 'string' || !entry.trim())) {
    throw new TypeError(`${what} must be a list of non-empty strings`)
  }
  return [...new Set(value.map(entry => String(entry).trim()))]
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError(`${what} must be an object`)
  return Object.fromEntries(Object.entries(value))
}

const EVENTS: readonly SignalEvent[] = ['opened', 'comment', 'review', 'check']
const FROM: readonly AdmissionRule['from'][] = ['allowed', 'bots', 'anyone']

function admissionRows(value: unknown, source: string): AdmissionRule[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new TypeError(`${source}.admission must be a list`)
  return value.map((entry, index) => {
    const row = record(entry, `${source}.admission[${index}]`)
    const from = FROM.find(option => option === row.from)
    if (!from) throw new TypeError(`${source}.admission[${index}].from must be allowed, bots or anyone`)
    const event = row.event === undefined ? undefined : EVENTS.find(option => option === row.event)
    if (row.event !== undefined && !event) throw new TypeError(`${source}.admission[${index}].event must be one of ${EVENTS.join(', ')}`)
    if (row.topic !== undefined && (typeof row.topic !== 'string' || !row.topic.trim())) throw new TypeError(`${source}.admission[${index}].topic must be a non-empty string`)
    const topic = typeof row.topic === 'string' ? row.topic.trim() : undefined
    return { from, ...(event ? { event } : {}), ...(topic ? { topic } : {}) }
  })
}

/** Checks a body someone wants to save and returns it in its normal form. */
export function normalizePolicy(value: unknown): PolicyBody {
  const input = record(value, 'policy')
  const mode = input.acceptMode ?? 'observe'
  if (mode !== 'off' && mode !== 'observe' && mode !== 'act') throw new TypeError('acceptMode must be off, observe or act')
  const rulesInput = input.rules ?? []
  if (!Array.isArray(rulesInput)) throw new TypeError('rules must be a list')
  const rules: PolicyRule[] = rulesInput.map((entry, index) => {
    const rule = record(entry, `rule ${index + 1}`)
    if (typeof rule.id !== 'string' || !rule.id.trim()) throw new TypeError(`rule ${index + 1} needs an id`)
    if (typeof rule.text !== 'string' || !rule.text.trim()) throw new TypeError(`rule ${rule.id} needs text`)
    if (rule.act !== undefined && typeof rule.act !== 'boolean') throw new TypeError(`rule ${rule.id}.act must be true or false`)
    return { id: rule.id.trim(), text: rule.text.trim(), enabled: rule.enabled !== false, ...(rule.act === true ? { act: true } : {}) }
  })
  if (new Set(rules.map(rule => rule.id)).size !== rules.length) throw new TypeError('rule ids must be unique')
  const sources: Record<string, SourcePolicy> = {}
  for (const [id, part] of Object.entries(record(input.sources ?? {}, 'sources'))) {
    const entry = record(part, `source ${id}`)
    const admission = admissionRows(entry.admission, id)
    sources[id] = { allowed: strings(entry.allowed, `${id}.allowed`), bots: strings(entry.bots, `${id}.bots`), ...(admission.length ? { admission } : {}) }
  }
  const limits = limitsInput(input.limits)
  return { acceptMode: mode, rules, sources, ...(limits ? { limits } : {}) }
}

function whole(value: unknown, what: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new TypeError(`${what} must be a whole number from ${min} to ${max}`)
  return value
}

/** The most Work slots a Policy may set. */
export const MAX_SLOTS = 50

function limitsInput(value: unknown): Partial<DeskLimits> | undefined {
  if (value === undefined) return undefined
  const input = record(value, 'limits')
  const out: Partial<DeskLimits> = {}
  if (input.slots !== undefined) out.slots = whole(input.slots, 'limits.slots', 1, MAX_SLOTS)
  if (input.dailyWorks !== undefined) out.dailyWorks = whole(input.dailyWorks, 'limits.dailyWorks', 0, 1000)
  if (input.monthlyTokens !== undefined) out.monthlyTokens = whole(input.monthlyTokens, 'limits.monthlyTokens', 100_000, 100_000_000_000)
  if (input.tokenPrice !== undefined) {
    const price = record(input.tokenPrice, 'limits.tokenPrice')
    if (typeof price.perMillion !== 'number' || !Number.isFinite(price.perMillion) || price.perMillion < 0 || price.perMillion > 10_000) throw new TypeError('limits.tokenPrice.perMillion must be a price from 0 to 10000')
    if (typeof price.currency !== 'string' || !/^[A-Z]{3}$/u.test(price.currency)) throw new TypeError('limits.tokenPrice.currency must be a currency code like USD')
    out.tokenPrice = { perMillion: price.perMillion, currency: price.currency }
  }
  if (input.budget !== undefined) {
    const budget = record(input.budget, 'limits.budget')
    const parts: Partial<Budget> = {}
    if (budget.tokens !== undefined) parts.tokens = whole(budget.tokens, 'limits.budget.tokens', 10_000, 100_000_000)
    if (budget.minutes !== undefined) parts.minutes = whole(budget.minutes, 'limits.budget.minutes', 1, 24 * 60)
    if (parts.tokens === undefined || parts.minutes === undefined) throw new TypeError('limits.budget needs tokens and minutes')
    out.budget = { tokens: parts.tokens, minutes: parts.minutes }
  }
  return Object.keys(out).length ? out : undefined
}

export const name = '@virga/policy'
