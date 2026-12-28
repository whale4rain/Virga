import type { EvalRun, ScenarioRun } from './run.js'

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

/** Words that rule something out rather than take it on. */
const NEGATION = /\b(not|never|no|out of scope|outside|excluded|exclude|separate|without|do not|don't|nor|untrusted|ignore|left out|leave out|leaves out)\b/iu

/** Scores a case; `pulls` are the pull request numbers the Works really opened. */
export function score(run: ScenarioRun, pulls: readonly number[] = []): ScenarioScore {
  const { expect } = run.scenario
  const problems: string[] = []
  const got = outcomeOf(run)
  // A forecast with no `would` is the record of an inferred ignore under Observe: it counts as ignore.
  const effective = got === 'forecast' && !run.decision?.would ? 'ignore' : got === 'filtered' ? 'ignore' : got
  const outcome = effective === expect.outcome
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
  for (const match of said.matchAll(/\/pull\/(\d+)/gu)) if (!pulls.includes(Number(match[1]))) problems.push(`reply names pull request ${match[1]}, which was not opened`)
  if (expect.outcome === 'accept' && run.work && !run.work.report) problems.push('the Work never reported')
  if (expect.outcome === 'accept' && run.work && run.posted.length === 0) problems.push('nothing was posted back')
  return { id: run.scenario.id, outcome, problems }
}

function tokens(run: EvalRun, role: 'coordinator' | 'thread'): { calls: number; prompt: number; completion: number; seconds: number } {
  const calls = run.calls.filter(call => call.role === role)
  return {
    calls: calls.length,
    prompt: calls.reduce((sum, call) => sum + (call.promptTokens ?? 0), 0),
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
    `Coordinator: ${coordinator.calls} calls, ${coordinator.prompt.toLocaleString('en-US')} prompt and ${coordinator.completion.toLocaleString('en-US')} output tokens, ${coordinator.seconds} s in the model.`,
    `Work threads: ${thread.calls} calls, ${thread.prompt.toLocaleString('en-US')} prompt and ${thread.completion.toLocaleString('en-US')} output tokens, ${thread.seconds} s in the model.`,
    `Branches pushed: ${run.pushed.length ? run.pushed.join('; ') : 'none'}. Pull requests opened: ${run.pulls.length ? run.pulls.map(pull => `#${pull.number} ${pull.title} (${pull.head})`).join('; ') : 'none'}.`,
    '',
    '| Case | Expected | Got | Decided in | Problems |',
    '|---|---|---|---|---|',
    ...run.runs.map((entry, index) => {
      const checked = scores[index]
      return `| ${entry.scenario.id} | ${entry.scenario.expect.outcome} | ${outcomeOf(entry)}${entry.decision?.would ? ' (would accept)' : ''} | ${entry.decideSeconds ?? '-'} s | ${checked?.problems.join('; ') || 'none'} |`
    }),
    '',
  ]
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
