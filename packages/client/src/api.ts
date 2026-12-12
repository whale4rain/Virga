import { ApiError, errorFrom } from '@tnega/client/api'
import { TNEGA_PROTOCOL } from '@tnega/client/types'
import type { DeskMember, DeskDecision, DeskDisposition, DeskForecast, DeskContact, DeskContactSuggestion, DeskMemoryNote, DeskPolicy, DeskPolicyReplay, DeskRelay, DeskSnapshot, DeskSource, DeskWorkDetail, DeskWorkView } from './desk.js'

export { ApiError }

export interface DeskClientOptions {
  /** Origin of the tnega server; empty for the page's own (the Desk screen is served there). */
  baseUrl?: string
  /** Defaults to the global `fetch`, looked up on every call so tests can stub it. */
  fetch?: typeof fetch
  /** A shared Desk to open instead of the signed-in person's own (sent as `x-virga-desk`), read on every call. */
  deskId?: () => string | undefined
}

interface CallInit {
  method?: string
  body?: unknown
  signal?: AbortSignal | undefined
}

/** The Desk's HTTP API (`/api/desk*`) and the Project message call the Desk's own conversation uses. */
export function createDeskClient(options: DeskClientOptions = {}) {
  const base = (options.baseUrl ?? '').replace(/\/+$/u, '')
  async function call<T>(path: string, init: CallInit = {}): Promise<T> {
    const headers: Record<string, string> = { 'x-tnega-client': '1', 'x-tnega-protocol': String(TNEGA_PROTOCOL) }
    if (init.body !== undefined) headers['content-type'] = 'application/json'
    const shared = options.deskId?.()
    if (shared) headers['x-virga-desk'] = shared
    const response = await (options.fetch ?? globalThis.fetch)(`${base}${path}`, {
      method: init.method ?? 'GET',
      headers,
      ...(init.signal ? { signal: init.signal } : {}),
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    })
    if (!response.ok) throw await errorFrom(response)
    return await response.json() as T
  }
  const desk = (path: string): string => `/api/desk${path}`
  const id = encodeURIComponent
  return {
    /** The signed-in person's Desk: its Sources and Policy. */
    desk: (signal?: AbortSignal) => call<DeskSnapshot>(desk(''), { signal }),
    /** Share this Desk with another account on the server (the owner). */
    deskShare: (login: string) => call<{ member: DeskMember }>(desk('/members'), { method: 'POST', body: { login } }),
    /** Stop sharing with an account (the owner), or leave a shared Desk (a member, with their own id). */
    deskUnshare: (accountId: string) => call<{ ok: true }>(desk(`/members/${id(accountId)}`), { method: 'DELETE' }),
    deskWorks: (signal?: AbortSignal) => call<{ works: DeskWorkView[] }>(desk('/works'), { signal }),
    deskWork: (workId: string, signal?: AbortSignal) => call<{ work: DeskWorkDetail }>(desk(`/works/${id(workId)}`), { signal }),
    /** Tell a Work's thread something; it reads it on its next turn. */
    deskTellWork: (workId: string, text: string) => call<{ work: DeskWorkView }>(desk(`/works/${id(workId)}/messages`), { method: 'POST', body: { text } }),
    deskStopWork: (workId: string, reason?: string) => call<{ work: DeskWorkView }>(desk(`/works/${id(workId)}/stop`), { method: 'POST', body: reason ? { reason } : {} }),
    deskRetryWork: (workId: string) => call<{ work: DeskWorkView }>(desk(`/works/${id(workId)}/retry`), { method: 'POST', body: {} }),
    /** Put a message the Desk filtered or set aside in front of the coordinator again. */
    deskReassess: (signalId: string) => call<{ ok: true; disposition: DeskDisposition }>(desk(`/signals/${id(signalId)}/reassess`), { method: 'POST', body: {} }),
    deskAddSource: (kind: string, config: Readonly<Record<string, unknown>>, secret?: string) =>
      call<{ source: DeskSource; hookSecret?: string }>(desk('/sources'), { method: 'POST', body: { kind, config, ...(secret !== undefined ? { secret } : {}) } }),
    deskSetSource: (sourceId: string, patch: { enabled: boolean }) =>
      call<{ source: DeskSource }>(desk(`/sources/${id(sourceId)}`), { method: 'PUT', body: patch }),
    /** What the Desk would have taken on since a time (default: the last week). */
    deskForecast: (since?: number, signal?: AbortSignal) =>
      call<DeskForecast>(since === undefined ? desk('/forecast') : `${desk('/forecast')}?${new URLSearchParams({ since: String(since) }).toString()}`, { signal }),
    deskReviewForecast: (decisionId: string, right: boolean, note?: string) =>
      call<{ decision: DeskDecision }>(desk(`/forecast/${id(decisionId)}/review`), { method: 'POST', body: { right, ...(note ? { note } : {}) } }),
    deskSavePolicy: (policy: DeskPolicy['body'], expectedVersion: number) =>
      call<{ policy: DeskPolicy }>(desk('/policy'), { method: 'PUT', body: { policy, expectedVersion } }),
    /** What a draft Policy would have changed on recorded messages (default: the last week); nothing is saved. */
    deskReplayPolicy: (policy: DeskPolicy['body'], since?: number) =>
      call<{ replay: DeskPolicyReplay }>(desk('/policy/replay'), { method: 'POST', body: { policy, ...(since !== undefined ? { since } : {}) } }),
    /** Messages for you from people who may not ask tnega. */
    deskRelays: (signal?: AbortSignal) => call<{ relays: DeskRelay[] }>(desk('/relays'), { signal }),
    /** Do it and reply (tnega takes it as your request), just reply with `text`, or ignore it. */
    deskAnswerRelay: (signalId: string, action: 'do' | 'reply' | 'ignore', text?: string) =>
      call<{ ok: true; disposition: DeskDisposition }>(desk(`/relays/${id(signalId)}`), { method: 'POST', body: { action, ...(text ? { text } : {}) } }),
    deskContacts: (signal?: AbortSignal) => call<{ contacts: DeskContact[]; suggestions: DeskContactSuggestion[] }>(desk('/contacts'), { signal }),
    deskSaveContact: (contact: { id?: string; name: string; accounts: DeskContact['accounts'] }) => contact.id
      ? call<{ contact: DeskContact }>(desk(`/contacts/${id(contact.id)}`), { method: 'PUT', body: { name: contact.name, accounts: contact.accounts } })
      : call<{ contact: DeskContact }>(desk('/contacts'), { method: 'POST', body: { name: contact.name, accounts: contact.accounts } }),
    /** Notes the Desk keeps: one subject's, or all. */
    deskMemory: (subject?: string, signal?: AbortSignal) =>
      call<{ notes: DeskMemoryNote[] }>(subject ? `${desk('/memory')}?${new URLSearchParams({ subject }).toString()}` : desk('/memory'), { signal }),
    deskRemember: (subject: string, text: string) => call<{ note: DeskMemoryNote }>(desk('/memory'), { method: 'POST', body: { subject, text } }),
    deskForget: (noteId: string) => call<{ ok: true }>(desk(`/memory/${id(noteId)}`), { method: 'DELETE' }),
    deskDeleteContact: (contactId: string) => call<{ ok: true }>(desk(`/contacts/${id(contactId)}`), { method: 'DELETE' }),
    /** Say something in the Desk's own conversation (its Project's main timeline). */
    sendToDesk: (workspace: string, deskId: string, text: string) =>
      call<{ messageId: string; createdAt: number }>(`/api/projects/${id(deskId)}/messages?${new URLSearchParams({ workspace }).toString()}`, { method: 'POST', body: { text } }),
  }
}

export type DeskClient = ReturnType<typeof createDeskClient>
