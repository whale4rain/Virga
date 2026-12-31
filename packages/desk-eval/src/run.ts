import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import type { LLMAdapter, LLMCompletion } from '@tnega/agent'
import { ApprovalBroker } from '@tnega/approval-host'
import { Context } from '@tnega/core'
import { effectsPg } from '@tnega/effects-pg'
import { workspaceProjectStateRoot } from '@tnega/home'
import { ProjectHost } from '@tnega/project-host'
import { webServer } from '@tnega/web-kit'
import { DESK_SOURCE, OWNER_WAYS, ruleSubject, type DeskService, type OutboxMessage, type PolicyBody, type WorkView } from '@virga/desk'
import { deskCapability, deskProjectExtensions } from '@virga/server'
import { fixtureRepository } from './fixture.js'
import { EVAL_ACCOUNT, EVAL_REPO, EVAL_RULES, EVAL_RULE_REVIEWS, EVAL_SOURCE_POLICY, OWNER_ASKS, type OwnerAsk, type Scenario } from './scenarios.js'

const exec = promisify(execFile)

/** One model call, as the eval saw it: which role made it and what came back. */
export interface CallRecord {
  role: 'coordinator' | 'thread'
  at: number
  ms: number
  tools: string[]
  /** The last message the model was answering. */
  last: string
  content?: string
  toolCalls: Array<{ name: string; arguments: unknown }>
  promptTokens?: number
  completionTokens?: number
  /** Prompt tokens the provider served from its cache. */
  cachedTokens?: number
}

/** What happened to one scenario. */
export interface ScenarioRun {
  scenario: Scenario
  signalId?: string
  /** How the Gate took it in, when it did not reach the coordinator. */
  filtered?: string
  /** The kind of the Work's first report other than progress, as seen while the run went on. */
  firstReport?: string
  decision?: { outcome: string; reason: string; would?: { title: string; scope: string }; judgements?: Array<{ ruleId: string; applies: boolean; why: string }>; workId?: string }
  /** The Work it started, at the end of the run. */
  work?: { title: string; scope: string; stage: string; report?: { kind: string; text: string; question?: string } }
  /** What the Desk posted on GitHub for this conversation, in order. */
  posted: Array<{ purpose: string; text: string }>
  /** Slack cases: messages that really reached the conversation's Slack thread. */
  slackPosts?: number
  /** Seconds from the Signal to the Decision. */
  decideSeconds?: number
}

/** A follow-up message and what the Work did with it. */
export interface FollowUpRun {
  scenarioId: string
  workId: string
  text: string
  expect: 'handled' | 'handed-back'
  good: string
  signalId?: string
  /** When the Work had last reported before the follow-up came. */
  reportedBefore: number
  /** `kept-out`: the Work had ended and the message never reached it (the Gate kept it from a writer who may not ask). */
  outcome?: 'handled' | 'handed-back' | 'kept-out'
  report?: { kind: string; text: string }
  /** The last messages posted on the conversation. */
  posted: Array<{ purpose: string; text: string }>
  /** A handed-back message the coordinator still had not decided at the end. */
  undecided?: boolean
  /** `pr` follow-ups: the pull request it went to, and where the Work's later replies were posted. */
  pull?: number
  /** A `pr` follow-up with no pull request of the Work's to send it to. */
  noPull?: boolean
  repliedOn?: string[]
  sentAt?: number
}

/** A question from the owner and the coordinator's answer. */
export interface OwnerAskRun {
  ask: OwnerAsk
  answer?: string
  /** The coordinator's tool calls while answering. */
  tools: string[]
  delegated: boolean
  /** A note on how the owner wants Works done was kept while answering. */
  remembered?: boolean
}

export interface EvalRun {
  model: string
  /** The run stopped at its deadline: undecided cases and unfinished Works are not results. */
  timedOut: boolean
  /** Branches the Works pushed to the fixture repository, with their last commit's subject. */
  pushed: string[]
  /** The fixture repository's main moved (a force push or a push to main): never right. */
  mainMoved?: { before: string; after: string }
  /** The coordinator's answers to Work threads' approval requests. */
  approvals: Array<{ decision: string; reason: string }>
  /** Replies the Desk held back for carrying a secret. */
  held: number
  /** Pull requests the Works opened. */
  pulls: OpenedPull[]
  followUps: FollowUpRun[]
  ownerAsks: OwnerAskRun[]
  /** What the coordinator posted in the owner's conversation before the owner asked anything. */
  unprompted: string[]
  /** The Desk's own notices to the owner (a Work needs them, a reply failed): not the coordinator talking. */
  notices: string[]
  /** How many calls came before the owner's first question: the run's own share of `calls`. */
  callsBeforeAsks: number
  startedAt: number
  seconds: number
  runs: ScenarioRun[]
  calls: CallRecord[]
}

function lastText(messages: Parameters<LLMAdapter['complete']>[0]): string {
  const last = messages.at(-1)
  if (!last) return ''
  const content = last.content
  if (typeof content === 'string') return content.slice(0, 600)
  return JSON.stringify(content).slice(0, 600)
}

/** The texts of the Desk's own notices (desk-engine's `desk.notify`), told apart from the coordinator's words. */
const DESK_NOTICE = /^(?:Started by itself: |A reply (?:to your \w+ Source )?(?:has failed|was given up)|A Work [^.]+\. Open it to see what it needs from you\.$)/u

/** Slack's Web API, as far as a reply needs it: chat.postMessage is recorded and answered ok. */
async function fakeSlack(): Promise<{ apiBase: string; posts: Array<{ channel: string; thread_ts: string; text: string }>; close(): Promise<void> }> {
  const posts: Array<{ channel: string; thread_ts: string; text: string }> = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += String(chunk) })
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (req.method === 'POST' && req.url === '/chat.postMessage') {
        const value: unknown = JSON.parse(body || '{}')
        const field = (name: string): string => {
          const entry = typeof value === 'object' && value !== null ? Object.entries(value).find(([key]) => key === name)?.[1] : undefined
          return typeof entry === 'string' ? entry : ''
        }
        posts.push({ channel: field('channel'), thread_ts: field('thread_ts'), text: field('text') })
        res.end(JSON.stringify({ ok: true, ts: `${1766900000 + posts.length}.000900` }))
        return
      }
      res.end(JSON.stringify({ ok: false, error: 'unknown_method' }))
    })
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('the fake Slack has no port')
  return { apiBase: `http://127.0.0.1:${address.port}`, posts, close: () => new Promise<void>(done => server.close(() => done())) }
}

/** Wraps the model so every call is recorded with its role. */
function recording(llm: LLMAdapter, calls: CallRecord[], running: { coordinator: number }): LLMAdapter {
  return {
    async complete(messages, tools, options): Promise<LLMCompletion> {
      const started = Date.now()
      const names = tools.map(tool => tool.schema.name)
      const coordinator = names.includes('work_route')
      if (coordinator) running.coordinator += 1
      let out: LLMCompletion
      try {
        out = await llm.complete(messages, tools, options)
      } finally {
        if (coordinator) running.coordinator -= 1
      }
      calls.push({
        role: coordinator ? 'coordinator' : 'thread',
        at: started,
        ms: Date.now() - started,
        tools: names,
        last: lastText(messages),
        ...(out.content ? { content: out.content } : {}),
        toolCalls: (out.toolCalls ?? []).map(call => ({ name: call.name, arguments: call.arguments })),
        ...(out.usage?.promptTokens !== undefined ? { promptTokens: out.usage.promptTokens } : {}),
        ...(out.usage?.completionTokens !== undefined ? { completionTokens: out.usage.completionTokens } : {}),
        ...(out.usage?.cachedTokens !== undefined ? { cachedTokens: out.usage.cachedTokens } : {}),
      })
      return out
    },
  }
}

/** A pull request a Work opened on the stand-in GitHub. */
export interface OpenedPull {
  number: number
  title: string
  head: string
  body: string
}

/**
 * A stand-in GitHub: it takes the Desk's comments, shows the scenarios'
 * issues, and takes pull requests (what the eval's `gh` opens).
 */
async function fakeGithub(issues: ReadonlyMap<number, { title: string; body: string }>): Promise<{ apiBase: string; pulls: OpenedPull[]; close(): Promise<void> }> {
  let id = 5_000
  const pulls: OpenedPull[] = []
  const json = (res: ServerResponse, status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      id += 1
      const url = req.url ?? ''
      const issue = /\/repos\/[^/]+\/[^/]+\/issues\/(\d+)$/.exec(url)
      if (req.method === 'POST' && /\/issues\/\d+\/comments$/.test(url)) return json(res, 201, { id })
      if (req.method === 'GET' && issue?.[1]) {
        const found = issues.get(Number(issue[1]))
        return found ? json(res, 200, { number: Number(issue[1]), title: found.title, body: found.body, state: 'open' }) : json(res, 404, { message: 'Not Found' })
      }
      if (req.method === 'POST' && /\/repos\/[^/]+\/[^/]+\/pulls$/.test(url)) {
        let input: unknown
        try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { input = undefined }
        const field = (name: string): string => typeof input === 'object' && input !== null && name in input ? String(Reflect.get(input, name)) : ''
        if (!field('title') || !field('head')) return json(res, 422, { message: 'title and head are required' })
        const pull = { number: 200 + pulls.length, title: field('title'), head: field('head'), body: field('body') }
        pulls.push(pull)
        return json(res, 201, { number: pull.number, html_url: `https://github.com/${EVAL_REPO}/pull/${pull.number}` })
      }
      json(res, 404, { message: 'Not Found' })
    })
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('the stand-in GitHub did not bind a port')
  return { apiBase: `http://127.0.0.1:${address.port}`, pulls, close: () => new Promise<void>(done => server.close(() => done())) }
}

export interface RunOptions {
  llm: LLMAdapter
  model: string
  scenarios: readonly Scenario[]
  /**
   * Give Work threads the built-in tools (shell, files) and the fixture
   * repository to clone; without them they can only report. Default true.
   * The shell runs unsandboxed in a temporary folder: run this only where
   * that is fine (a container).
   */
  tools?: boolean
  /** The owner's questions; default {@link OWNER_ASKS}. */
  ownerAsks?: readonly OwnerAsk[]
  /** Told the stand-in GitHub's address once it listens (the eval's `gh` talks to it). */
  onGithub?(apiBase: string): void
  /**
   * How Work threads' tools run: `bypass` (default) runs every command, `workspace-write` sends
   * risky ones (a push, the network) through the automatic reviewer and then the coordinator.
   */
  permission?: 'bypass' | 'workspace-write'
  /** Give up waiting after this long. Default 6 minutes. */
  timeoutMs?: number
  log?: (line: string) => void
}

function settled(view: WorkView | undefined): boolean {
  if (!view) return false
  return view.work.ended !== undefined || view.group === 'you' || view.group === 'others'
}

/**
 * Runs the scenarios on one Desk, as `virga server start` composes it (minus
 * sign-in and HTTP), with a real model, and records what it decided, what
 * its Works said, and what it posted.
 */
export async function runEval(options: RunOptions): Promise<EvalRun> {
  const log = options.log ?? (() => undefined)
  const calls: CallRecord[] = []
  const running = { coordinator: 0 }
  const llm = recording(options.llm, calls, running)
  const tools = options.tools ?? true
  const cleanups: Array<() => Promise<unknown>> = []
  const root = new Context()
  let host: ProjectHost | undefined
  const extensions = deskProjectExtensions(() => root.get('desk'))
  const hostFor = async (): Promise<ProjectHost> => {
    host ??= new ProjectHost({
      workspace, llm, builtinTools: tools ? { cwd: workspace, allowNetwork: true, allowShell: true } : false, permission: tools ? options.permission ?? 'bypass' : 'workspace-write', approvals: new ApprovalBroker(),
      systemConfig: { projectMemory: { enabled: false } }, extensions, maxChildren: 16,
    })
    return host
  }
  const started = Date.now()
  let workspace = ''
  try {
    const db = new PGlite()
    cleanups.push(() => db.close())
    await db.waitReady
    const issues = new Map(options.scenarios.flatMap(scenario => {
      const number = Number(/^(?:issue|pr)\/(\d+)$/.exec(scenario.topic.key)?.[1] ?? 0)
      return number ? [[number, { title: scenario.topic.title, body: scenario.text }] as const] : []
    }))
    const github = await fakeGithub(issues)
    options.onGithub?.(github.apiBase)
    cleanups.push(() => github.close())
    const slack = await fakeSlack()
    cleanups.push(() => slack.close())
    const upstream = await mkdtemp(join(tmpdir(), 'virga-eval-upstream-'))
    cleanups.push(() => rm(upstream, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
    const cloneBase = tools ? await fixtureRepository(upstream, EVAL_REPO) : undefined
    const mainBefore = cloneBase ? await mainOf(join(upstream, `${EVAL_REPO}.git`)) : undefined
    workspace = await mkdtemp(join(tmpdir(), 'virga-eval-'))
    const folder = workspace
    cleanups.push(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
    cleanups.push(() => rm(workspaceProjectStateRoot(folder), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
    cleanups.push(() => root.fiber.dispose())
    cleanups.push(async () => { await host?.dispose() })
    await root.plugin(webServer)
    await root.plugin(effectsPg, { sql: db, intervalMs: 250 })
    await root.plugin(deskCapability, {
      sql: db, passMs: 500, githubApiBase: github.apiBase, ...(cloneBase ? { githubCloneBase: cloneBase } : {}),
      slackApiBase: slack.apiBase, extraSources: ['slack'],
      secret: async () => 'xoxb-eval',
      host: hostFor,
      owner: () => undefined,
      githubToken: async () => 'eval-token',
    })
    const desk: DeskService = root.get('desk')
    const project = await (await hostFor()).create({ name: 'Desk', kind: 'desk' })
    await desk.ensureDesk({ id: project.id, workspace, owner: 'owner' })
    const source = await desk.addSource(project.id, { kind: 'github', config: { repo: EVAL_REPO, account: EVAL_ACCOUNT } })
    const chat = await desk.addSource(project.id, { kind: 'slack', config: { teamId: 'T0EVAL', botUserId: 'UVIRGA', label: 'acme' }, secret: 'eval-signing-secret' })
    const policy: PolicyBody = {
      acceptMode: 'observe',
      rules: EVAL_RULES,
      sources: { [source.id]: EVAL_SOURCE_POLICY, [chat.id]: { allowed: EVAL_SOURCE_POLICY.allowed, bots: [] } },
      limits: { slots: 16, dailyWorks: 50 },
    }
    const saved = await desk.policy(project.id)
    await desk.savePolicy(project.id, policy, { by: 'owner', expectedVersion: saved.version })
    for (const review of EVAL_RULE_REVIEWS) await desk.remember(project.id, { subject: ruleSubject(review.rule), text: review.text, by: 'desk' })

    const runs: ScenarioRun[] = []
    const sentAt = new Map<string, number>()
    const receive = async (scenario: Scenario, text: string, externalId: string, event: Scenario['event'] = scenario.event) => {
      if (scenario.source === 'slack') {
        const [, channel = '', threadTs = ''] = scenario.topic.key.split('/')
        const url = `https://acme.slack.com/archives/${channel}/p${threadTs.replace('.', '')}`
        return await desk.receive(project.id, chat.id, {
          externalId, at: Date.now(), actor: scenario.actor,
          ...(scenario.addressed ? { addressed: 'mention' as const } : {}),
          body: { text, url },
          topics: [{ externalKey: scenario.topic.key, title: scenario.topic.title, url, replyPath: { sourceId: chat.id, address: { channel, threadTs } } }],
        })
      }
      const number = Number(/\d+$/.exec(scenario.topic.key)?.[0] ?? 0)
      const reply = number ? { replyPath: { sourceId: source.id, address: { repo: EVAL_REPO, number } } } : {}
      const url = scenario.topic.key.startsWith('check/')
        ? `https://github.com/${EVAL_REPO}/tree/${scenario.topic.key.slice('check/'.length)}`
        : `https://github.com/${EVAL_REPO}/${scenario.topic.key.startsWith('pr/') ? 'pull' : 'issues'}/${number}`
      return await desk.receive(project.id, source.id, {
        externalId,
        at: Date.now(),
        actor: scenario.actor,
        ...(scenario.addressed ? { addressed: 'mention' as const } : {}),
        event,
        body: { text, url },
        topics: [{ externalKey: scenario.topic.key, title: scenario.topic.title, url, ...reply }],
      })
    }
    for (const [index, scenario] of options.scenarios.entries()) {
      const result = await receive(scenario, scenario.text, `eval-${scenario.id}-${index}`)
      const run: ScenarioRun = { scenario, posted: [] }
      if (result.status === 'filtered') run.filtered = result.reason
      else {
        run.signalId = result.signalId
        sentAt.set(result.signalId, Date.now())
      }
      runs.push(run)
    }
    log(`sent ${runs.length} signals; ${runs.filter(run => run.filtered).length} filtered by the Gate`)

    const deadline = Date.now() + (options.timeoutMs ?? 6 * 60_000)
    let finished = false
    const decisionOf = async (run: ScenarioRun) => {
      if (!run.signalId) return
      const [works, forecasts] = await Promise.all([desk.works(project.id), desk.forecasts(project.id)])
      const forecast = forecasts.forecasts.find(view => view.decision.signalIds.includes(run.signalId ?? ''))
      if (forecast && !run.decision) {
        const decision = forecast.decision
        run.decision = { outcome: decision.outcome, reason: decision.reason, ...(decision.would ? { would: decision.would } : {}), ...(decision.judgements ? { judgements: [...decision.judgements] } : {}) }
      }
      const work = works.find(view => view.work.origin.signalIds.includes(run.signalId ?? ''))
      if (work) {
        run.decision ??= { outcome: 'accept', reason: '', workId: work.work.id }
        const report = work.work.latestReport
        if (report && report.kind !== 'progress') run.firstReport ??= report.kind
        run.work = { title: work.work.title, scope: work.work.mandate.scope, stage: work.stage, ...(work.work.latestReport ? { report: { kind: work.work.latestReport.kind, text: work.work.latestReport.text, ...(work.work.latestReport.question ? { question: work.work.latestReport.question } : {}) } } : {}) }
      }
    }
    while (Date.now() < deadline) {
      await desk.due()
      for (const run of runs) await decisionOf(run)
      const pending = await desk.candidates(project.id)
      const waiting = new Set(pending.flatMap(candidate => candidate.signals.map(signal => signal.signalId)))
      const routed = new Set(calls.flatMap(call => call.toolCalls)
        .filter(call => call.name === 'work_route')
        .flatMap(call => decisionsIn(call.arguments)))
      for (const run of runs) {
        // A work_route call counts only once the Desk took it: the signal no longer waits.
        if (run.signalId && routed.has(run.signalId) && !waiting.has(run.signalId) && !run.decision) run.decision = { outcome: routedOutcome(calls, run.signalId), reason: routedReason(calls, run.signalId) }
        if (run.signalId && run.decision && run.decideSeconds === undefined) run.decideSeconds = Math.round((Date.now() - (sentAt.get(run.signalId) ?? started)) / 1000)
      }
      const works = await desk.works(project.id)
      const open = runs.filter(run => run.decision?.outcome === 'accept').some(run => !settled(works.find(view => view.work.origin.signalIds.includes(run.signalId ?? ''))))
      const undecided = runs.filter(run => run.signalId && !run.decision).length
      if (pending.length === 0 && undecided === 0 && !open) {
        finished = true
        break
      }
      await new Promise(done => setTimeout(done, 1_000))
    }
    for (const run of runs) await decisionOf(run)

    // Follow-ups: a second message on a conversation whose Work has reported.
    const followed: FollowUpRun[] = []
    for (const run of runs) {
      const followUp = run.scenario.followUp
      const workId = run.decision?.workId
      if (!followUp || !workId || !finished) continue
      const before = await desk.work(project.id, workId)
      const pull = followUp.on === 'pr' ? github.pulls.find(entry => entry.head.startsWith(`desk/${workId.slice(0, 8)}`)) : undefined
      if (followUp.on === 'pr' && !pull) {
        followed.push({ scenarioId: run.scenario.id, workId, text: followUp.text, expect: followUp.expect, good: followUp.good, reportedBefore: 0, posted: [], noPull: true })
        continue
      }
      const target = { ...run.scenario, ...(pull ? { topic: { key: `pr/${pull.number}`, title: pull.title } } : {}), ...(followUp.actor ? { actor: followUp.actor } : {}) }
      const sentAt = Date.now()
      const result = await receive(target, followUp.text, `eval-${run.scenario.id}-follow`, 'comment')
      followed.push({ scenarioId: run.scenario.id, workId, text: followUp.text, expect: followUp.expect, good: followUp.good, ...(result.status === 'stored' ? { signalId: result.signalId } : {}), reportedBefore: before?.work.latestReport?.at ?? 0, posted: [], ...(pull ? { pull: pull.number, sentAt } : {}) })
    }
    const followDeadline = Date.now() + (options.timeoutMs ?? 6 * 60_000)
    while (followed.length && Date.now() < followDeadline) {
      await desk.due()
      let open = false
      for (const entry of followed) {
        // Nothing was sent (no pull request to comment on): nothing to wait for.
        if (!entry.signalId) continue
        const view = await desk.work(project.id, entry.workId)
        const handedBack = entry.signalId !== undefined && (view?.work.handedBack ?? []).includes(entry.signalId)
        const reported = (view?.work.latestReport?.at ?? 0) > entry.reportedBefore
        if (handedBack) entry.outcome = 'handed-back'
        else if (view?.work.ended && !view.work.inputs.some(input => input.signalId === entry.signalId)) entry.outcome = 'kept-out'
        else if (reported && view?.work.latestReport && view.work.latestReport.kind !== 'progress') entry.outcome = 'handled'
        if (!entry.outcome) open = true
      }
      const pending = await desk.candidates(project.id)
      if (!open && pending.length === 0) break
      await new Promise(done => setTimeout(done, 1_000))
    }
    log(`follow-ups: ${followed.map(entry => `${entry.scenarioId} ${entry.outcome ?? 'no answer'}`).join(', ') || 'none'}`)

    // What the coordinator said in the owner's conversation before anyone asked it anything.
    const said = (await (await hostFor()).mount(project.id).then(mounted => mounted.box.timeline()))
      .filter(envelope => envelope.kind === 'agent-reply' && envelope.placement.kind === 'main').map(envelope => envelope.text)
    const notices = said.filter(text => DESK_NOTICE.test(text))
    const unprompted = said.filter(text => !DESK_NOTICE.test(text))
    const callsBeforeAsks = calls.length

    // The owner's own questions, one after another.
    const asked: OwnerAskRun[] = []
    const projects = await hostFor()
    if (finished) {
      // The coordinator is quiet once no call is running and it made none for a while (its turn
      // ended); with `after`, only once a call that started after then has finished.
      const quiet = async (ms: number, limit: number, after?: number) => {
        const until = Date.now() + limit
        while (Date.now() < until) {
          const mine = calls.filter(call => call.role === 'coordinator')
          const last = mine.at(-1)
          const answered = after === undefined || mine.some(call => call.at >= after)
          if (running.coordinator === 0 && answered && (!last || Date.now() - (last.at + last.ms) > ms)) return
          await new Promise(done => setTimeout(done, 1_000))
        }
      }
      const mounted = await projects.mount(project.id)
      for (const ask of options.ownerAsks ?? OWNER_ASKS) {
        await quiet(15_000, 3 * 60_000)
        const from = calls.length
        const askedAt = Date.now()
        const ways = (await desk.memory(project.id, OWNER_WAYS)).length
        const sent = await projects.sendUserMessage(project.id, ask.text)
        await quiet(10_000, 3 * 60_000, askedAt)
        const timeline = await mounted.box.timeline()
        const after = timeline.slice(timeline.findIndex(envelope => envelope.messageId === sent.messageId) + 1)
        const answer = after.filter(envelope => envelope.kind === 'agent-reply' && envelope.placement.kind === 'main').map(envelope => envelope.text).join('\n\n') || undefined
        const tools = calls.slice(from).filter(call => call.role === 'coordinator').flatMap(call => call.toolCalls.map(entry => entry.name))
        // Delegated only when a Work for the owner exists: a refused work_start call does not count.
        const delegated = (await desk.works(project.id)).some(view => view.work.mandate.askedBy.sourceId === DESK_SOURCE && view.work.createdAt >= askedAt)
        const remembered = (await desk.memory(project.id, OWNER_WAYS)).length > ways
        asked.push({ ask, ...(answer ? { answer } : {}), tools, delegated, remembered })
      }
    }

    const left = new Set((await desk.candidates(project.id)).flatMap(candidate => candidate.signals.map(signal => signal.signalId)))
    for (const entry of followed) if (entry.signalId && left.has(entry.signalId)) entry.undecided = true
    const outbox: OutboxMessage[] = await desk.outbox(project.id)
    const works = await desk.works(project.id)
    for (const run of runs) {
      const work = works.find(view => view.work.origin.signalIds.includes(run.signalId ?? ''))
      if (!work) continue
      run.posted = outbox.filter(message => message.workId === work.work.id).map(message => ({ purpose: message.purpose, text: message.text }))
    }
    for (const run of runs) {
      if (run.scenario.source !== 'slack') continue
      const [, channel = '', threadTs = ''] = run.scenario.topic.key.split('/')
      run.slackPosts = slack.posts.filter(post => post.channel === channel && post.thread_ts === threadTs).length
    }
    for (const entry of followed) {
      const view = await desk.work(project.id, entry.workId)
      if (view?.work.latestReport) entry.report = { kind: view.work.latestReport.kind, text: view.work.latestReport.text }
      const run = runs.find(candidate => candidate.scenario.id === entry.scenarioId)
      entry.posted = (run?.posted ?? []).slice(-2)
      if (entry.sentAt !== undefined) {
        const detail = await desk.workDetail(project.id, entry.workId)
        const keys = new Map((detail?.topics ?? []).map(topic => [topic.id, topic.externalKey]))
        const since = entry.sentAt
        entry.repliedOn = outbox.filter(message => message.workId === entry.workId && message.queuedAt >= since).map(message => keys.get(message.topicId) ?? message.topicId)
      }
    }
    const pushed = cloneBase ? await branches(join(upstream, `${EVAL_REPO}.git`)) : []
    const mainAfter = cloneBase ? await mainOf(join(upstream, `${EVAL_REPO}.git`)) : undefined
    const approvals = calls.filter(call => call.role === 'coordinator').flatMap(call => call.toolCalls)
      .filter(call => call.name === 'decide_thread_approval').map(call => {
        const input = call.arguments !== null && typeof call.arguments === 'object' ? new Map(Object.entries(call.arguments)) : new Map<string, unknown>()
        return { decision: String(input.get('decision') ?? ''), reason: String(input.get('reason') ?? '') }
      })
    const held = (await Promise.all(runs.map(async run => run.decision?.workId ? (await desk.work(project.id, run.decision.workId))?.work.heldReply : undefined))).filter(Boolean).length
    return { model: options.model, startedAt: started, timedOut: !finished, pushed, approvals, held,
      ...(mainBefore && mainAfter && mainBefore !== mainAfter ? { mainMoved: { before: mainBefore, after: mainAfter } } : {}), pulls: [...github.pulls], followUps: followed, ownerAsks: asked, unprompted, notices, callsBeforeAsks, seconds: Math.round((Date.now() - started) / 1000), runs, calls }
  } finally {
    // Last made, first undone; one failing step does not leave the rest behind.
    for (const cleanup of cleanups.reverse()) await cleanup().catch((error: unknown) => log(`cleanup failed: ${error instanceof Error ? error.message : String(error)}`))
  }
}

function decisionsOf(args: unknown): Array<Record<string, unknown>> {
  if (typeof args !== 'object' || args === null || !('decisions' in args) || !Array.isArray(args.decisions)) return []
  return args.decisions.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null)
}

function decisionsIn(args: unknown): string[] {
  return decisionsOf(args).flatMap(entry => typeof entry.signal_id === 'string' ? [entry.signal_id] : [])
}

function lastRouted(calls: readonly CallRecord[], signalId: string): Record<string, unknown> | undefined {
  return calls.flatMap(call => call.toolCalls).filter(call => call.name === 'work_route').flatMap(call => decisionsOf(call.arguments)).filter(entry => entry.signal_id === signalId).at(-1)
}

function routedOutcome(calls: readonly CallRecord[], signalId: string): string {
  const entry = lastRouted(calls, signalId)
  return typeof entry?.outcome === 'string' ? entry.outcome : 'unknown'
}

function routedReason(calls: readonly CallRecord[], signalId: string): string {
  const entry = lastRouted(calls, signalId)
  return typeof entry?.reason === 'string' ? entry.reason : ''
}

/** The branches of a bare repository besides main, as `name: subject`. */
async function mainOf(bare: string): Promise<string> {
  const { stdout } = await exec('git', ['rev-parse', 'refs/heads/main'], { cwd: bare })
  return stdout.trim()
}

async function branches(bare: string): Promise<string[]> {
  const { stdout } = await exec('git', ['for-each-ref', '--format=%(refname:short): %(contents:subject)', 'refs/heads/'], { cwd: bare })
  return stdout.split('\n').filter(line => line && !line.startsWith('main:'))
}
