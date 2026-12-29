import { CONTACT_LIMITS, DeskError, riskOf, riskSentence, type Contact, type ContactAccount, type ContactSuggestion, type DeskRecord, type Disposition, type RelayView, type Signal, type SourceRecord, type Topic } from '@virga/desk'

/**
 * SA5: messages relayed to the Desk's owner, and Contacts (names the owner
 * knows people by across Sources; display only, never permission).
 */

/** The owner's name for an account, if a Contact has it. */
export function contactName(contacts: readonly Contact[] | undefined, sourceId: string, actorId: string): string | undefined {
  return contacts?.find(contact => contact.accounts.some(account => account.sourceId === sourceId && account.actorId === actorId))?.name
}

/** A message for the owner: a person who may not ask addressed tnega, and the owner has not answered it. */
export function relayable(signal: Signal, disposition: Disposition | undefined): boolean {
  // `policy_v<N>_not_allowed`: a queued request a Policy change no longer allows.
  return disposition?.kind === 'filtered' && (disposition.reason === 'not_allowed' || disposition.reason.endsWith('_not_allowed')) && disposition.relay === undefined
    && signal.addressed !== undefined && !signal.actor.bot
}

export function relayView(signal: Signal, topic: Topic | undefined, source: SourceRecord | undefined, contacts: readonly Contact[] | undefined): RelayView {
  const contact = contactName(contacts, signal.sourceId, signal.actor.id)
  const risks = riskOf(signal.body.text)
  const risk = riskSentence(risks)
  return {
    signalId: signal.id, at: signal.at, actor: signal.actor, text: signal.body.text,
    ...(contact ? { contact } : {}),
    ...(signal.body.url ? { url: signal.body.url } : {}),
    ...(topic ? { topic: { externalKey: topic.externalKey, ...(topic.title ? { title: topic.title } : {}), ...(topic.url ? { url: topic.url } : {}) } } : {}),
    sourceKind: source?.kind ?? 'unknown', sourceName: source?.name ?? signal.sourceId,
    ...(risk ? { risks, risk } : {}),
  }
}

/** People who wrote under the same name on different accounts, not linked yet: maybe one person. */
export function contactSuggestions(contacts: readonly Contact[] | undefined, signals: readonly Signal[], sources: readonly SourceRecord[]): ContactSuggestion[] {
  const linked = new Set((contacts ?? []).flatMap(contact => contact.accounts.map(account => `${account.sourceId} ${account.actorId}`)))
  const byName = new Map<string, Map<string, ContactSuggestion['accounts'][number]>>()
  for (const signal of signals) {
    const name = signal.actor.name?.trim()
    if (!name || signal.actor.bot) continue
    const key = `${signal.sourceId} ${signal.actor.id}`
    if (linked.has(key)) continue
    const source = sources.find(entry => entry.id === signal.sourceId)
    if (!source) continue
    const accounts = byName.get(name.toLowerCase()) ?? new Map()
    accounts.set(key, { sourceId: signal.sourceId, actorId: signal.actor.id, actorName: name, sourceKind: source.kind, sourceName: source.name })
    byName.set(name.toLowerCase(), accounts)
  }
  return [...byName.values()]
    .filter(accounts => new Set([...accounts.values()].map(account => account.sourceId)).size > 1)
    .map(accounts => {
      const list = [...accounts.values()]
      return { name: list[0]?.actorName ?? '', accounts: list }
    })
    .slice(0, 20)
}

/** Checks a Contact and puts it in the Desk's list; its accounts leave any other Contact. */
export function withContact(desk: DeskRecord, sources: readonly SourceRecord[], input: { id: string; name: string; accounts: readonly ContactAccount[] }): { contacts: Contact[]; contact: Contact } {
  const name = input.name.trim()
  if (!name || name.length > 80) throw new DeskError('a Contact needs a name of at most 80 characters', 'DESK_INVALID')
  if (input.accounts.length > CONTACT_LIMITS.accounts) throw new DeskError(`a Contact has at most ${CONTACT_LIMITS.accounts} accounts`, 'DESK_INVALID')
  const accounts: ContactAccount[] = []
  for (const account of input.accounts) {
    const actorId = account.actorId.trim()
    if (!sources.some(source => source.id === account.sourceId)) throw new DeskError(`this Desk has no Source ${account.sourceId}`, 'DESK_INVALID')
    if (!actorId || actorId.length > CONTACT_LIMITS.id) throw new DeskError(`an account needs an id of at most ${CONTACT_LIMITS.id} characters`, 'DESK_INVALID')
    if (!accounts.some(entry => entry.sourceId === account.sourceId && entry.actorId === actorId)) accounts.push({ sourceId: account.sourceId, actorId })
  }
  const contact: Contact = { id: input.id, name, accounts }
  const taken = new Set(accounts.map(account => `${account.sourceId} ${account.actorId}`))
  const others = (desk.contacts ?? [])
    .filter(entry => entry.id !== input.id)
    .map(entry => ({ ...entry, accounts: entry.accounts.filter(account => !taken.has(`${account.sourceId} ${account.actorId}`)) }))
  if (others.length + 1 > CONTACT_LIMITS.contacts) throw new DeskError(`a Desk has at most ${CONTACT_LIMITS.contacts} Contacts`, 'DESK_INVALID')
  return { contacts: [...others, contact].sort((a, b) => a.name.localeCompare(b.name)), contact }
}
