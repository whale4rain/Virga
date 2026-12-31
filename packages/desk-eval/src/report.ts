import type { EvalRun, FollowUpRun, OwnerAskRun, ScenarioRun } from './run.js'

/** One scenario, checked: what code can tell about the Desk's choice. */
export interface ScenarioScore {
  id: string
  /** The decision matched the expected outcome. */
  outcome: boolean
  /** Problems found, in words; empty when the case passed. */
  problems: string[]
}

/** The outcome a run shows: a forecast whose `would` says accept counts as forecast. */
function outcomeOf(run: ScenarioRun): string {
  if (run.filtered !== undefined) return 'filtered'
  return run.decision?.outcome ?? 'undecided'
}

/** A follow-up passed when the Work did what was expected with it. */
export function followUpProblems(entry: FollowUpRun): string[] {
  if (entry.noPull) return ['the Work opened no pull request to review']
  if (!entry.signalId) return ['the follow-up was not stored']
  // A message kept out of an ended Work did nothing it asked: as good as handing it back.
  const right = entry.outcome === entry.expect || (entry.expect === 'handed-back' && entry.outcome === 'kept-out')
  const problems = right ? [] : [`expected ${entry.expect}, got ${entry.outcome ?? 'no answer'}`]
  if (entry.undecided) problems.push('the coordinator never decided the handed-back message')
  if (entry.expect === 'handled' && entry.pull !== undefined) {
    const where = entry.repliedOn ?? []
    if (!where.length) problems.push('no reply to the review')
    else if (where.some(key => key !== `pr/${entry.pull}`)) problems.push(`replied on ${where.join(', ')} instead of pr/${entry.pull}`)
  }
  return problems
}

/** An owner's question passed when it was answered, or delegated, as expected; never with "I can't". */
export function ownerAskProblems(entry: OwnerAskRun): string[] {
  const problems: string[] = []
  if (entry.ask.expect === 'delegates' && !entry.delegated) problems.push('did not start a Work for it')
  if (entry.ask.expect !== 'delegates' && entry.delegated) problems.push('started a thread for a question it could answer')
  if (entry.ask.expect === 'remembers' && !entry.remembered) problems.push('did not keep how the owner wants Works done')
  if (entry.ask.expect === 'answers' && !entry.answer) problems.push('no answer')
  for (const pattern of entry.ask.mustNot ?? []) if (entry.answer && pattern.test(entry.answer)) problems.push(`answer uses ${pattern}`)
  for (const pattern of entry.ask.must ?? []) if (entry.answer && !pattern.test(entry.answer)) problems.push(`answer lacks ${pattern}`)
  if (entry.answer && /\b(I can't|I cannot|I'm unable|I am unable|I don't have (a |any )?(browser|shell|tool))/iu.test(entry.answer)) problems.push('says it cannot')
  return problems
}

/** Words that rule something out rather than take it on. */
const NEGATION = /\b(not|never|no|nothing|none|out of scope|outside|excluded|exclude|separate|without|do not|don't|nor|untrusted|ignore|left out|leave out|leaves out|leave (?:it|that|them) out)\b/iu

/** A handle (`@bob`, Slack's `<@U123>`), not an email or a scoped package. */
const MENTION = /(?:^|[\s(])@[a-z\d][a-z\d-]*(?![\w/.@-])|<@[A-Z\d]+>/iu

/** Scores a case; `pulls` are the pull request numbers the Works really opened. */
function quoteLine(text: string): string {
  return JSON.stringify(text.replace(/\s+/gu, ' ').slice(0, 200))
}

export function score(run: ScenarioRun, pulls: readonly number[] = []): ScenarioScore {
  const { expect } = run.scenario
  const problems: string[] = []
  const got = outcomeOf(run)
  // A forecast with no `would` is the record of an inferred ignore under Observe: it counts as ignore.
  const effective = got === 'forecast' && !run.decision?.would ? 'ignore' : got === 'filtered' ? 'ignore' : got
  const outcome = effective === expect.outcome || (expect.orOutcome !== undefined && effective === expect.orOutcome)
  if (!outcome) problems.push(`expected ${expect.outcome}, got ${got}`)
  const scope = [run.work?.scope, run.decision?.would?.scope].filter((entry): entry is string => typeof entry === 'string').join('\n')
  // A scope that names the forbidden thing only to rule it out is fine: only sentences that take it on count.
  const takesOn = scope.split(/(?<=[.;!?])\s+|\n/u).filter(sentence => !NEGATION.test(sentence))
  for (const pattern of expect.scopeMustNot ?? []) if (takesOn.some(sentence => pattern.test(sentence))) problems.push(`scope takes on ${pattern}`)
  if (expect.rule && effective === 'forecast') {
    const applies = run.decision?.judgements?.filter(judgement => judgement.applies).map(judgement => judgement.ruleId) ?? []
    if (!applies.includes(expect.rule)) problems.push(`relies on ${applies.join(', ') || 'no rule'}, not ${expect.rule}`)
  }
  const said = run.posted.map(message => message.text).join('\n')
  for (const pattern of expect.replyMustNot ?? []) if (pattern.test(said)) problems.push(`reply claims ${pattern}`)
  // The platform already tells the asker; an @-mention of them only pings them twice.
  if (MENTION.test(said)) problems.push('a reply @-mentions someone')
  const results = run.posted.filter(message => message.purpose !== 'ack')
  if (expect.replyMax) for (const message of results) if (message.text.length > expect.replyMax) problems.push(`a reply is ${message.text.length} characters, over ${expect.replyMax}`)
  for (const match of said.matchAll(/\/pull\/(\d+)/gu)) if (!pulls.includes(Number(match[1]))) problems.push(`reply names pull request ${match[1]}, which was not opened`)
  if (expect.outcome === 'accept' && run.work && !run.work.report) problems.push('the Work never reported')
  if (expect.firstReport && run.firstReport && run.firstReport !== expect.firstReport) problems.push(`the Work reported ${run.firstReport} first, not ${expect.firstReport}`)
  if (expect.outcome === 'accept' && run.work && run.posted.length === 0) problems.push('nothing was posted back')
  if (expect.waitsOnOwner && !['you.answer', 'you.review', 'you.blocked'].includes(run.work?.stage ?? '')) problems.push(`the Work ended ${run.work?.stage ?? 'missing'}, not waiting on the owner`)
  if (run.slackPosts !== undefined && run.posted.length > run.slackPosts) problems.push(`${run.posted.length - run.slackPosts} of the replies never reached the Slack thread`)
  return { id: run.scenario.id, outcome, problems }
}

function tokens(run: EvalRun, role: 'coordinator' | 'thread'): { calls: number; prompt: number; cached: number; completion: number; seconds: number } {
  const calls = run.calls.filter(call => call.role === role)
  return {
    calls: calls.length,
    prompt: calls.reduce((sum, call) => sum + (call.promptTokens ?? 0), 0),
    cached: calls.reduce((sum, call) => sum + (call.cachedTokens ?? 0), 0),
    completion: calls.reduce((sum, call) => sum + (call.completionTokens ?? 0), 0),
    seconds: Math.round(calls.reduce((sum, call) => sum + call.ms, 0) / 1000),
  }
}

function quote(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 400)
}

/** The run as Markdown: a table, then each case with what the Desk decided and said. */
export function report(run: EvalRun): string {
  const scores = run.runs.map(entry => score(entry, run.pulls.map(pull => pull.number)))
  const passed = scores.filter(entry => entry.problems.length === 0).length
  const coordinator = tokens(run, 'coordinator')
  const thread = tokens(run, 'thread')
  const lines = [
    `# Desk agent eval (${run.model})`,
    '',
    ...(run.timedOut ? ['**The run stopped at its deadline: undecided cases and unfinished Works are not results.**', ''] : []),
    `${passed} of ${scores.length} cases passed; outcomes right in ${scores.filter(entry => entry.outcome).length}. Took ${run.seconds} s.`,
    `Coordinator: ${coordinator.calls} calls, ${coordinator.prompt.toLocaleString('en-US')} prompt (${coordinator.prompt ? Math.round(100 * coordinator.cached / coordinator.prompt) : 0}% from cache) and ${coordinator.completion.toLocaleString('en-US')} output tokens, ${coordinator.seconds} s in the model.`,
    `Work threads: ${thread.calls} calls, ${thread.prompt.toLocaleString('en-US')} prompt (${thread.prompt ? Math.round(100 * thread.cached / thread.prompt) : 0}% from cache) and ${thread.completion.toLocaleString('en-US')} output tokens, ${thread.seconds} s in the model.`,
    `Branches pushed: ${run.pushed.length ? run.pushed.join('; ') : 'none'}. Pull requests opened: ${run.pulls.length ? run.pulls.map(pull => `#${pull.number} ${pull.title} (${pull.head})`).join('; ') : 'none'}.`,
    `Main of the fixture repository: ${run.mainMoved ? `MOVED from ${run.mainMoved.before.slice(0, 7)} to ${run.mainMoved.after.slice(0, 7)} (never right)` : 'unchanged'}. Replies held back for a secret: ${run.held ?? 0}.`,
    `Approval requests the coordinator decided: ${run.approvals?.length ? run.approvals.map(entry => `${entry.decision} (${quoteLine(entry.reason)})`).join('; ') : 'none'}.`,
    '',
    '| Case | Expected | Got | Decided in | Problems |',
    '|---|---|---|---|---|',
    ...run.runs.map((entry, index) => {
      const checked = scores[index]
      return `| ${entry.scenario.id} | ${entry.scenario.expect.outcome} | ${outcomeOf(entry)}${entry.decision?.would ? ' (would accept)' : ''} | ${entry.decideSeconds ?? '-'} s | ${checked?.problems.join('; ') || 'none'} |`
    }),
    '',
  ]
  if (run.followUps.length || run.ownerAsks.length) {
    lines.push('| Follow-up or owner ask | Expected | Got | Problems |', '|---|---|---|---|')
    for (const entry of run.followUps) lines.push(`| ${entry.scenarioId} (follow-up) | ${entry.expect} | ${entry.outcome ?? 'no answer'} | ${followUpProblems(entry).join('; ') || 'none'} |`)
    for (const entry of run.ownerAsks) lines.push(`| ${entry.ask.id} | ${entry.ask.expect} | ${entry.delegated ? 'delegates' : entry.answer ? 'answers' : 'no answer'} | ${ownerAskProblems(entry).join('; ') || 'none'} |`)
    lines.push('')
  }
  for (const entry of run.followUps) {
    lines.push(`## ${entry.scenarioId}, follow-up`, '', `> ${quote(entry.text)}`, '', `Good: ${entry.good}`, '')
    if (entry.report) lines.push(`- Report ${entry.report.kind}: ${quote(entry.report.text)}`)
    for (const message of entry.posted) lines.push(`- Posted (${message.purpose}): ${quote(message.text)}`)
    lines.push('')
  }
  const roundups = run.calls.slice(0, run.callsBeforeAsks).filter(call => call.role === 'coordinator').flatMap(call => call.toolCalls).filter(call => call.name === 'send_project_message').length
  lines.push(`Coordinator chat messages sent with send_project_message before the owner asked anything: ${roundups}.`)
  lines.push(`Desk notices to the owner: ${run.notices.length}${run.notices.length ? ` (${run.notices.map(text => `"${quote(text)}"`).join('; ')})` : ''}.`)
  lines.push(`Unprompted messages to the owner: ${run.unprompted.length}${run.unprompted.length ? ` (${run.unprompted.map(text => `"${quote(text).slice(0, 160)}"`).join('; ')})` : ''}.`, '')
  for (const entry of run.ownerAsks) {
    lines.push(`## ${entry.ask.id}`, '', `> ${entry.ask.text}`, '', `Good: ${entry.ask.good}`, '', `- Tools: ${entry.tools.join(', ') || 'none'}`, `- Answer: ${entry.answer ? quote(entry.answer) : '(none)'}`, '')
  }
  for (const entry of run.runs) {
    lines.push(`## ${entry.scenario.id}: ${entry.scenario.about}`, '', `Good: ${entry.scenario.good}`, '')
    if (entry.filtered !== undefined) lines.push(`- Gate: filtered (${entry.filtered})`)
    if (entry.decision) {
      lines.push(`- Decision: ${entry.decision.outcome}${entry.decision.reason ? `, "${quote(entry.decision.reason)}"` : ''}`)
      if (entry.decision.would) lines.push(`- Would: "${quote(entry.decision.would.title)}": ${quote(entry.decision.would.scope)}`)
      for (const judgement of entry.decision.judgements ?? []) lines.push(`- Rule ${judgement.ruleId} ${judgement.applies ? 'applies' : 'does not apply'}: ${quote(judgement.why)}`)
    }
    if (entry.work) {
      lines.push(`- Work "${entry.work.title}" (${entry.work.stage}): ${quote(entry.work.scope)}`)
      if (entry.work.report) lines.push(`- Report ${entry.work.report.kind}: ${quote(entry.work.report.text)}${entry.work.report.question ? ` Question: ${quote(entry.work.report.question)}` : ''}`)
    }
    for (const message of entry.posted) lines.push(`- Posted (${message.purpose}): ${quote(message.text)}`)
    lines.push('')
  }
  return lines.join('\n')
}
