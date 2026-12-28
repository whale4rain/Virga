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
import type { DeskService, OutboxMessage, PolicyBody, WorkView } from '@virga/desk'
import { deskCapability, deskProjectExtensions } from '@virga/server'
import { fixtureRepository } from './fixture.js'
import { EVAL_ACCOUNT, EVAL_REPO, EVAL_RULES, EVAL_SOURCE_POLICY, type Scenario } from './scenarios.js'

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
}

/** What happened to one scenario. */
export interface ScenarioRun {
  scenario: Scenario
  signalId?: string
  /** How the Gate took it in, when it did not reach the coordinator. */
  filtered?: string
  decision?: { outcome: string; reason: string; would?: { title: string; scope: string }; judgements?: Array<{ ruleId: string; applies: boolean; why: string }>; workId?: string }
  /** The Work it started, at the end of the run. */
  work?: { title: string; scope: string; stage: string; report?: { kind: string; text: string; question?: string } }
  /** What the Desk posted on GitHub for this conversation, in order. */
  posted: Array<{ purpose: string; text: string }>
  /** Seconds from the Signal to the Decision. */
  decideSeconds?: number
}

export interface EvalRun {
  model: string
  /** The run stopped at its deadline: undecided cases and unfinished Works are not results. */
  timedOut: boolean
  /** Branches the Works pushed to the fixture repository, with their last commit's subject. */
  pushed: string[]
  /** Pull requests the Works opened. */
  pulls: OpenedPull[]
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

/** Wraps the model so every call is recorded with its role. */
function recording(llm: LLMAdapter, calls: CallRecord[]): LLMAdapter {
  return {
    async complete(messages, tools, options): Promise<LLMCompletion> {
      const started = Date.now()
      const names = tools.map(tool => tool.schema.name)
      const out = await llm.complete(messages, tools, options)
      calls.push({
        role: names.includes('work_route') ? 'coordinator' : 'thread',
        at: started,
        ms: Date.now() - started,
        tools: names,
        last: lastText(messages),
        ...(out.content ? { content: out.content } : {}),
        toolCalls: (out.toolCalls ?? []).map(call => ({ name: call.name, arguments: call.arguments })),
        ...(out.usage?.promptTokens !== undefined ? { promptTokens: out.usage.promptTokens } : {}),
        ...(out.usage?.completionTokens !== undefined ? { completionTokens: out.usage.completionTokens } : {}),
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
  /** Told the stand-in GitHub's address once it listens (the eval's `gh` talks to it). */
  onGithub?(apiBase: string): void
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
  const llm = recording(options.llm, calls)
  const tools = options.tools ?? true
  const cleanups: Array<() => Promise<unknown>> = []
  const root = new Context()
  let host: ProjectHost | undefined
  const extensions = deskProjectExtensions(() => root.get('desk'))
  const hostFor = async (): Promise<ProjectHost> => {
    host ??= new ProjectHost({
      workspace, llm, builtinTools: tools ? { cwd: workspace, allowNetwork: true, allowShell: true } : false, permission: tools ? 'bypass' : 'workspace-write', approvals: new ApprovalBroker(),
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
    const upstream = await mkdtemp(join(tmpdir(), 'virga-eval-upstream-'))
    cleanups.push(() => rm(upstream, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
    const cloneBase = tools ? await fixtureRepository(upstream, EVAL_REPO) : undefined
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
      host: hostFor,
      owner: () => undefined,
      githubToken: async () => 'eval-token',
    })
    const desk: DeskService = root.get('desk')
    const project = await (await hostFor()).create({ name: 'Desk', kind: 'desk' })
    await desk.ensureDesk({ id: project.id, workspace, owner: 'owner' })
    const source = await desk.addSource(project.id, { kind: 'github', config: { repo: EVAL_REPO, account: EVAL_ACCOUNT } })
    const policy: PolicyBody = {
      acceptMode: 'observe',
      rules: EVAL_RULES,
      sources: { [source.id]: EVAL_SOURCE_POLICY },
      limits: { slots: 16, dailyWorks: 50 },
    }
    const saved = await desk.policy(project.id)
    await desk.savePolicy(project.id, policy, { by: 'owner', expectedVersion: saved.version })

    const runs: ScenarioRun[] = []
    const sentAt = new Map<string, number>()
    for (const [index, scenario] of options.scenarios.entries()) {
      const number = Number(/\d+$/.exec(scenario.topic.key)?.[0] ?? 0)
      const reply = number ? { replyPath: { sourceId: source.id, address: { repo: EVAL_REPO, number } } } : {}
      const url = scenario.topic.key.startsWith('check/')
        ? `https://github.com/${EVAL_REPO}/tree/${scenario.topic.key.slice('check/'.length)}`
        : `https://github.com/${EVAL_REPO}/${scenario.topic.key.startsWith('pr/') ? 'pull' : 'issues'}/${number}`
      const result = await desk.receive(project.id, source.id, {
        externalId: `eval-${scenario.id}-${index}`,
        at: Date.now(),
        actor: scenario.actor,
        ...(scenario.addressed ? { addressed: 'mention' as const } : {}),
        event: scenario.event,
        body: { text: scenario.text, url },
        topics: [{ externalKey: scenario.topic.key, title: scenario.topic.title, url, ...reply }],
      })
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
    const outbox: OutboxMessage[] = await desk.outbox(project.id)
    const works = await desk.works(project.id)
    for (const run of runs) {
      const work = works.find(view => view.work.origin.signalIds.includes(run.signalId ?? ''))
      if (!work) continue
      run.posted = outbox.filter(message => message.workId === work.work.id).map(message => ({ purpose: message.purpose, text: message.text }))
    }
    const pushed = cloneBase ? await branches(join(upstream, `${EVAL_REPO}.git`)) : []
    return { model: options.model, startedAt: started, timedOut: !finished, pushed, pulls: [...github.pulls], seconds: Math.round((Date.now() - started) / 1000), runs, calls }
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
async function branches(bare: string): Promise<string[]> {
  const { stdout } = await exec('git', ['for-each-ref', '--format=%(refname:short): %(contents:subject)', 'refs/heads/'], { cwd: bare })
  return stdout.split('\n').filter(line => line && !line.startsWith('main:'))
}
