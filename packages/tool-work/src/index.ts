import type { Context } from '@tnega/core'
import { internalsIn, isWorkBrief, withoutNames, workFolder, workOfBrief, type DeskService, type ReportKind } from '@virga/desk'
import { ToolInputError, record, type ToolApproval } from '@tnega/tools'

/**
 * A Work thread's Desk tools (docs/plans/super-agent-backend.md §7):
 * `work_ack` posts a short acknowledgement where the request came from;
 * `work_report` says where the Work stands, can post a reply, and names the
 * pull request the Work opened; `topic_follow` and `topic_unrelated` change
 * what the Work hears; `signal_hand_back` gives a message beyond the
 * Mandate to the Desk's Gate. Replies go through the Desk's ordered outbox,
 * never straight to the platform.
 *
 * A project extension, like `@virga/tool-desk-route`: threads of a Desk see
 * these tools; a thread that runs no Work gets an error from them.
 */

export interface DeskProjectTarget {
  record: { id: string; kind?: string }
}

const REPORT_KINDS: readonly ReportKind[] = ['progress', 'waiting', 'ready', 'blocked', 'failed', 'dropped']

function isReportKind(value: unknown): value is ReportKind {
  return REPORT_KINDS.some(kind => kind === value)
}

function caller(agentId: string | undefined): string {
  if (!agentId) throw new Error('Work tools need a live thread identity')
  return agentId
}

function optionalText(input: Record<string, unknown>, name: string): string | undefined {
  const value = input[name]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new ToolInputError(`${name} must be a string`)
  return value.trim() || undefined
}

function flag(input: Record<string, unknown>, name: string): boolean {
  const value = input[name]
  if (value === undefined) return false
  if (typeof value !== 'boolean') throw new ToolInputError(`${name} must be true or false`)
  return value
}

/**
 * These tools change only Desk records; what leaves the Desk (a reply on
 * GitHub) is bounded by the Desk's Policy and the Work's Mandate, not by a
 * per-call approval. In a read-only project the host still asks.
 */
const deskOnly = (): ToolApproval => ({ need: 'none' })

/** What a Desk's threads are told besides the host's thread prompt; it only speaks of Desk Works. */
export const DESK_WORK_INSTRUCTIONS = `In a Desk, a thread whose brief starts with "[Desk work ...]" runs one Work for whoever asked: someone outside this project, or the Desk's owner in the Desk's conversation (the brief says which). The person who asked sees only what you post with work_ack and work_report. The Desk's owner hears from you only through work_report too: a report with kind "blocked" or "failed", or a question without a reply, tells them it needs them. Other messages in this thread reach no one in time. Follow the brief's "How to run this Work". Do the work yourself in this thread, and ask the person who asked through work_report with kind "waiting". For a Desk Work this replaces the general thread steps where they differ: skip the opening read_project unless the brief points to earlier work, your result goes out with work_report, and toward the person who asked you speak as Virga, in the first person.`

/** Project tools a Desk Work's thread never sees: it reports through work_report, never to the owner's conversation, and spawns no threads. */
export const WORK_HIDDEN_TOOLS: readonly string[] = [
  'spawn_thread', 'list_threads', 'send_thread_message', 'send_project_message', 'react_to_message', 'ask_user', 'close_decision', 'decide_thread_approval',
]

/** The extension; the Desk is looked up when a project mounts. */
/**
 * How this server runs a Work, which the person who asked never hears about: a reply naming it
 * is refused so the thread says it in plain words (the Desk also holds one that slips through).
 */
export { withoutNames }

export const SERVER_INTERNALS = /no sandbox backend|\bsandbox(?:ed)? (?:refused|blocked|denied|is unavailable|is not available|won't let)|\bbwrap: |\bapproval (?:card|prompt)s?\b|\bpermission prompts?\b|\b(?:this|my) (?:session|sandbox)\b|(?:^|[\s`'"(])~?\/?\.tnega\/|(?:^|[\s`'"(])\/srv\//iu

/** A report's handoff list, as given. */
function lineList(value: unknown, key: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every((entry): entry is string => typeof entry === 'string')) throw new ToolInputError(`${key} must be a list of short lines`)
  return value
}

/** The answers a waiting report offers, as given (the Desk keeps them only as a closed set of 2 to 4). */
function optionList(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every((entry): entry is string => typeof entry === 'string')) throw new ToolInputError('options must be a list of short answers')
  if (value.some(entry => /^\s*(other|something else|none of these)\b/iu.test(entry))) throw new ToolInputError('options never include a catch-all such as "Other": the person can always write their own answer')
  return value
}


/** Pull requests a reply claims to have opened (`owner/repo#n`) that are neither `pr` nor one the Work opened. */
export function unknownPulls(reply: string, pr: string | undefined, detail: { follows: ReadonlyArray<{ topicId: string; own: boolean }>; topics: ReadonlyArray<{ id: string; url?: string }> } | undefined): string[] {
  const pull = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?=[/?#\s).,;:!]|$)/giu
  const key = (match: RegExpMatchArray) => `${match[1]?.toLowerCase()}#${match[2]}`
  const own = new Set((detail?.follows ?? []).filter(follow => follow.own).map(follow => follow.topicId))
  const known = new Set((detail?.topics ?? []).filter(topic => own.has(topic.id)).flatMap(topic => [...(topic.url ?? '').matchAll(pull)].map(key)))
  for (const match of (pr ?? '').matchAll(pull)) known.add(key(match))
  const given = pr ? /^\s*(?:[\w.-]+\/[\w.-]+)?#(\d+)\s*$/u.exec(pr)?.[1] : undefined
  // Claiming a pull request as this Work's ("I opened …") is what is checked; pointing at someone else's is fine.
  return [...new Set(reply.split(/(?<=[.!?])\s+|\n/u)
    .filter(sentence => /^(?:I(?:'ve| have)? )?(?:opened|created|raised|put up|submitted)\b/iu.test(sentence.trim()) || /\bI(?:'ve| have)? (?:opened|created|raised|put up|submitted)\b/iu.test(sentence))
    .flatMap(sentence => [...sentence.matchAll(pull)])
    .filter(match => !known.has(key(match)) && match[2] !== given)
    .map(key))]
}

function refuseInternals(text: string): void {
  const named = internalsNamed(text)
  if (named) throw new ToolInputError(refusal(named))
}

/** What in a reply's prose names how this server runs a Work, if anything. */
function internalsNamed(text: string): string | undefined {
  // Links, code and repository names are the work's own words: only the prose is checked.
  const prose = withoutNames(text)
  return SERVER_INTERNALS.exec(prose)?.[0] ?? internalsIn(prose)
}

function refusal(named: string): string {
  return `The reply names how this server runs you ("${named}"). The person who asked never hears that: say in plain words what is done and what is missing, for example "I'm blocked on access I don't have, and I've asked the owner." Put the details in text, for the owner.`
}

export function workTools(deskOf: () => DeskService) {
  return {
    name: 'desk-work-tools',
    instructions: (record: { kind?: string }) => record.kind === 'desk' ? { thread: DESK_WORK_INSTRUCTIONS } : undefined,
    // A Work's result reaches the person on the Desk screen; its thread's
    // reports never start a coordinator turn
    // and never join its context: desk_read shows the Works when the person asks.
    quietReports: (record: { kind?: string }, thread: { goal: string }): 'unread' | false => record.kind === 'desk' && isWorkBrief(thread.goal) ? 'unread' : false,
    // A Work's tools start, and write, in its checkout (none there: the Desk's folder).
    threadFolder: (record: { kind?: string }, thread: { goal: string }): string | undefined => {
      const workId = record.kind === 'desk' ? workOfBrief(thread.goal) : undefined
      return workId ? workFolder(workId) : undefined
    },
    // A Work talks only through the Desk's tools: the project's coordination tools would only grow each request.
    hiddenTools: (record: { kind?: string }, thread: { goal: string }) => record.kind === 'desk' && isWorkBrief(thread.goal) ? WORK_HIDDEN_TOOLS : undefined,
    apply(ctx: Context, project: DeskProjectTarget): void {
      if (project.record.kind !== 'desk') return
      const deskId = project.record.id
      const desk = deskOf()
      const tools = ctx.get('tools')
      tools.register({
        approval: deskOnly,
        schema: {
          name: 'work_ack',
          description: 'Post a short acknowledgement where your Work\'s request came from (for example a GitHub comment), such as what you will do. Only for a thread that runs a Desk Work.',
          parameters: { type: 'object', properties: { text: { type: 'string', minLength: 1, description: 'One plain sentence in the first person on what you will do; no @-mentions or greetings.' } }, required: ['text'], additionalProperties: false },
        },
        async execute(input, options) {
          const text = optionalText(record(input), 'text')
          if (!text) throw new ToolInputError('text must not be empty')
          refuseInternals(text)
          const message = await desk.ack(deskId, caller(options.agentId), text)
          return `Queued the acknowledgement (${message.id}); it is posted in order.`
        },
      })
      tools.register({
        approval: deskOnly,
        schema: {
          name: 'work_report',
          description: 'Say where your Desk Work stands. ready: done (a reply is posted as the result); waiting: you need an answer (put it in question); progress, blocked, failed: as named; dropped: the Work cannot or should not be done and ends. reply posts a message where the request came from; leave it out to post nothing.',
          parameters: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: [...REPORT_KINDS] },
              text: { type: 'string', minLength: 1, description: 'For the Desk\'s owner: what happened and anything they can decide, in one or two plain sentences, true to what you did (say what you posted). No tool, sandbox or config internals.' },
              question: { type: 'string', description: 'waiting: the question that needs an answer.' },
              changes: { type: 'array', maxItems: 12, items: { type: 'string', minLength: 1, maxLength: 240 }, description: 'ready: what you changed, one line each ("src/date/parse.js: build dates with Date.UTC").' },
              verified: { type: 'array', maxItems: 12, items: { type: 'string', minLength: 1, maxLength: 240 }, description: 'ready: what you checked and how it went ("pnpm test: 48 passed", "ran it under TZ=Asia/Tokyo: passes").' },
              risks: { type: 'array', maxItems: 12, items: { type: 'string', minLength: 1, maxLength: 240 }, description: 'ready: what is left, unverified or risky; leave it out when nothing is.' },
              options: { type: 'array', minItems: 2, maxItems: 4, items: { type: 'string', minLength: 1, maxLength: 80 }, description: 'waiting, only when the answers really are a short closed set: 2 to 4 answers, each as the person would say it ("Add it to the secrets", "Ask Dana for it"). Never a catch-all such as "Other": they can always write their own answer.' },
              reply: { type: 'string', description: 'A message for the person who asked, posted where they asked. It never names this server, its sandbox, approvals, tools or session.' },
              pr: { type: 'string', description: 'The pull request this Work opened (its link). The Desk follows it: reviews, comments and failed checks reach you, and the Work ends when it is merged or closed.' },
            },
            required: ['kind', 'text'],
            additionalProperties: false,
          },
        },
        async execute(input, options) {
          const value = record(input)
          if (!isReportKind(value.kind)) throw new ToolInputError(`kind must be one of ${REPORT_KINDS.join(', ')}`)
          const text = optionalText(value, 'text')
          if (!text) throw new ToolInputError('text must not be empty')
          const question = optionalText(value, 'question')
          const answers = optionList(value.options)
          const changes = lineList(value.changes, 'changes')
          const verified = lineList(value.verified, 'verified')
          const risks = lineList(value.risks, 'risks')
          const handoff = { ...(changes ? { changes } : {}), ...(verified ? { verified } : {}), ...(risks ? { risks } : {}) }
          const reply = optionalText(value, 'reply')
          const pr = optionalText(value, 'pr')
          // A result that names a pull request the Work never opened or followed would send the
          // asker to someone else's change, or to none.
          const claimed = reply ? unknownPulls(reply, pr, await desk.workDetail(deskId, (await desk.workOfThread(deskId, caller(options.agentId)))?.work.id ?? '')) : []
          if (claimed.length) throw new ToolInputError(`The reply says this Work opened ${claimed.join(', ')}, which it did not open. Name the pull request you opened with pr, or do not claim it.`)
          const refused = reply ? internalsNamed(reply) : undefined
          if (refused) {
            // Where it stands still reaches the owner, so a thread that gives up here is not silent.
            // No pull request (following a closed one would end the Work) and the open question kept.
            const ask = (await desk.workOfThread(deskId, caller(options.agentId)))?.work.ask
            await desk.report(deskId, caller(options.agentId), { kind: 'progress', text, ...(ask ? { question: ask.question, ...(ask.options ? { options: ask.options } : {}) } : {}) })
            throw new ToolInputError(`${refusal(refused)} Your text is kept as progress; call work_report again with kind ${value.kind} and the plain reply.`)
          }
          const view = await desk.report(deskId, caller(options.agentId), {
            kind: value.kind, text, ...(question ? { question } : {}), ...(question && answers ? { options: answers } : {}), ...handoff, ...(reply ? { reply } : {}), ...(pr ? { pr } : {}),
          })
          return `Reported. The Work is ${view.stage}${reply ? '; the reply is queued and posted in order' : ''}${pr ? '; the Desk follows the pull request' : ''}.`
        },
      })
      tools.register({
        approval: deskOnly,
        schema: {
          name: 'topic_follow',
          description: 'Follow another conversation so its new messages reach this Work: a pull request (its link, owner/name#12 or #12) or an issue (its link; #12 always means a pull request). opened: this Work opened it, and the Work ends when it is merged or closed. context: only listen; a person writing there cannot restart the Work once it ends.',
          parameters: {
            type: 'object',
            properties: {
              topic: { type: 'string', minLength: 1, description: 'A link; or owner/name#12 or #12 for a pull request.' },
              opened: { type: 'boolean' },
              context: { type: 'boolean' },
            },
            required: ['topic'],
            additionalProperties: false,
          },
        },
        async execute(input, options) {
          const value = record(input)
          const topic = optionalText(value, 'topic')
          if (!topic) throw new ToolInputError('topic must not be empty')
          const opened = flag(value, 'opened')
          const context = flag(value, 'context')
          if (opened && context) throw new ToolInputError('a conversation this Work opened is not only context')
          const follow = await desk.follow(deskId, caller(options.agentId), { ref: topic, opened, context })
          return `Following ${topic}${follow.own ? ' as this Work\'s own' : follow.context ? ' for context' : ''}.`
        },
      })
      tools.register({
        approval: deskOnly,
        schema: {
          name: 'topic_unrelated',
          description: 'Stop following a conversation that turned out not to be this Work\'s business. Not the one the Work was asked on.',
          parameters: { type: 'object', properties: { topic: { type: 'string', minLength: 1, description: 'The link or reference it was followed by.' } }, required: ['topic'], additionalProperties: false },
        },
        async execute(input, options) {
          const topic = optionalText(record(input), 'topic')
          if (!topic) throw new ToolInputError('topic must not be empty')
          await desk.unrelated(deskId, caller(options.agentId), topic)
          return `No longer following ${topic}.`
        },
      })
      tools.register({
        approval: deskOnly,
        schema: {
          name: 'signal_hand_back',
          description: 'Hand a message you received back to the Desk because it asks for something beyond this Work\'s mandate. The Desk\'s coordinator decides it as a new request. Each message can be handed back once.',
          parameters: {
            type: 'object',
            properties: {
              signal_id: { type: 'string', minLength: 1, description: 'The signal id shown with the message.' },
              reason: { type: 'string', minLength: 1, description: 'Why it is beyond the mandate, in a sentence.' },
            },
            required: ['signal_id', 'reason'],
            additionalProperties: false,
          },
        },
        async execute(input, options) {
          const value = record(input)
          const signalId = optionalText(value, 'signal_id')
          const reason = optionalText(value, 'reason')
          if (!signalId || !reason) throw new ToolInputError('signal_id and reason must not be empty')
          const disposition = await desk.handBack(deskId, caller(options.agentId), signalId, reason)
          if (disposition.kind === 'queued') return 'Handed back: the coordinator will decide it as a new request.'
          if (disposition.kind === 'fanned-out') return 'Handed back: another Work that follows the same conversation has it.'
          if (disposition.kind === 'filtered') return `Handed back; the Desk's Gate set it aside (${disposition.reason}), so nothing more happens.`
          return 'Handed back.'
        },
      })
    },
  }
}

export const name = '@virga/tool-work'
