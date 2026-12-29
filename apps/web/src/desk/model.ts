import type { DeskPolicy, DeskTopicView, DeskWorkDetail, DeskWorkView } from '@virga/client/desk'
import { deskWorkTouched } from '@virga/client/desk'

/**
 * The Desk screen's view model: which page the URL names, which lane a Work
 * sits in, and the one-line words each row shows. Pure, so it is tested
 * without a page.
 */

export type DeskPage = 'today' | 'work' | 'forecast' | 'sources' | 'people' | 'rules' | 'usage'

export interface DeskRoute {
  page: DeskPage
  /** On the work page: the Work that is open. */
  workId?: string
  /** On Sources: open on the add form, as the first-run step does. */
  adding?: boolean
}

export const DESK_PAGES: readonly DeskPage[] = ['today', 'work', 'forecast', 'sources', 'people', 'rules', 'usage']

/** `#desk`, `#desk/work`, `#desk/work/<id>`, `#desk/forecast`…; anything else is not the Desk. */
export function deskRouteFromHash(hash: string): DeskRoute | undefined {
  const match = /^#\/?desk(?:\/([a-z]+)(?:\/([\w-]+))?)?\/?$/.exec(hash)
  if (!match) return undefined
  const page = match[1] ?? 'today'
  if (!DESK_PAGES.some(entry => entry === page)) return undefined
  const known = DESK_PAGES.find(entry => entry === page) ?? 'today'
  if (known === 'sources' && match[2] === 'add') return { page: known, adding: true }
  if (match[2] && known !== 'work') return undefined
  return { page: known, ...(match[2] ? { workId: match[2] } : {}) }
}

export function deskHash(route: DeskRoute): string {
  if (route.page === 'today') return '#desk'
  if (route.page === 'sources' && route.adding) return '#desk/sources/add'
  return route.workId ? `#desk/${route.page}/${route.workId}` : `#desk/${route.page}`
}

/** The status light: snow (your answer), thunderstorm (failed), rain (working), rainbow (ready), clear. */
export type DeskLight = 'warn' | 'err' | 'work' | 'ok' | 'idle'

/** The lanes of Today and the Work list, in the order they are shown. */
export type DeskLane = 'needs' | 'working' | 'ready' | 'others' | 'done'

export const DESK_LANES: readonly DeskLane[] = ['needs', 'working', 'ready', 'others', 'done']

export const LANE_TITLE: Record<DeskLane, string> = {
  needs: 'Needs you',
  working: 'Working',
  ready: 'Ready',
  others: 'Waiting on others',
  done: 'Done',
}

export function laneOf(view: DeskWorkView): DeskLane {
  switch (view.stage) {
    case 'you.answer':
    case 'you.blocked':
    case 'you.failed':
    case 'you.delivery':
      return 'needs'
    case 'you.review':
      return 'ready'
    case 'tnega.queued':
    case 'tnega.working':
      return 'working'
    case 'others':
      return 'others'
    case 'ended':
      return 'done'
  }
}

export function lightOf(view: DeskWorkView): DeskLight {
  switch (view.stage) {
    case 'you.answer':
      return 'warn'
    case 'you.blocked':
    case 'you.failed':
    case 'you.delivery':
      return 'err'
    case 'tnega.queued':
    case 'tnega.working':
      return 'work'
    case 'you.review':
      return 'ok'
    case 'ended':
      return view.work.ended?.outcome === 'merged' || view.work.ended?.outcome === 'completed' ? 'ok' : 'idle'
    case 'others':
      return 'idle'
  }
}

/** Its own open pull requests whose checks fail, as far as the Desk last read them. */
export function failingPulls(view: DeskWorkView): DeskTopicView[] {
  return ownPullRequests(view).filter(topic => !topic.closed && topic.checks?.state === 'failing')
}

/** A Work that needs you: it asks, is stuck, failed or could not reach its thread. Ready to look at is not "needs you" (desk.md, "One count"). */
export function needsYou(view: DeskWorkView): boolean {
  return view.group === 'you' && view.stage !== 'you.review'
}

/** Accepted, but every slot is taken: it starts when a running Work ends (desk.md, "Waiting for a slot"). */
export function waitsForSlot(view: DeskWorkView): boolean {
  return view.stage === 'tnega.queued' && view.assignment?.status === 'waiting' && view.assignment.waitingFor !== 'cap'
}

/** Accepted, but the month's token cap is used up: it starts after a raise or next month. */
export function waitsForCap(view: DeskWorkView): boolean {
  return view.stage === 'tnega.queued' && view.assignment?.status === 'waiting' && view.assignment.waitingFor === 'cap'
}

/** Accepted but not started, for either reason: not running, so no working bead and not "running" in the greeting. */
export function waits(view: DeskWorkView): boolean {
  return waitsForSlot(view) || waitsForCap(view)
}

/** The words next to a light, for a Work's page and screen readers. */
export function stageLabel(view: DeskWorkView): string {
  if (waitsForSlot(view)) return 'Waiting for a free slot'
  if (waitsForCap(view)) return 'Waiting: the month\'s token cap is used up'
  switch (view.stage) {
    case 'you.answer': return 'Needs your answer'
    case 'you.blocked': return 'Blocked'
    case 'you.failed': return 'Failed'
    case 'you.delivery': return 'Could not reach its thread'
    case 'you.review': return 'Ready to look at'
    case 'tnega.queued': return 'Starting'
    case 'tnega.working': return 'Working'
    case 'others': return 'Waiting on others'
    case 'ended': return endedLabel(view)
  }
}

function endedLabel(view: DeskWorkView): string {
  switch (view.work.ended?.outcome) {
    case 'merged': return 'Merged'
    case 'closed': return 'Closed'
    case 'dropped': return 'Dropped'
    case 'stopped': return 'Stopped'
    default: return 'Done'
  }
}

/** One line under the title: the question, else the latest report, else what is happening; a failing check is said first. */
export function rowLine(view: DeskWorkView): string {
  const failing = failingPulls(view)
  const line = rowWords(view)
  if (failing.length === 0) return line
  const names = failing.flatMap(topic => topic.checks?.failing ?? [])
  return `${names.length === 1 ? '1 check fails' : names.length > 1 ? `${names.length} checks fail` : 'Checks fail'} on ${topicLabel(failing[0])} · ${line}`
}

function rowWords(view: DeskWorkView): string {
  const work = view.work
  // A held reply says what happened before its generic question ("Run it again, or stop it?").
  if (work.heldReply && view.group === 'you') return `Virga held back a reply: it carried ${work.heldReply.what}`
  if (work.ask) return work.ask.question
  if (work.delivery) return `Its thread could not be reached: ${work.delivery.error}`
  if (waitsForSlot(view)) return 'Starts when a running Work ends'
  if (waitsForCap(view)) return 'Starts after the cap is raised, or next month'
  if (view.stage === 'tnega.queued') return 'Starting its thread'
  if (work.latestReport) return work.latestReport.text
  if (work.ended?.reason) return work.ended.reason
  return work.mandate.scope
}

/** `issue/212` → `issue #212`, `pr/214` → `pull request #214`, `check/main` → `checks on main`. */
export function topicLabel(topic: Pick<DeskTopicView, 'externalKey' | 'title'> | undefined): string {
  if (!topic) return 'a conversation'
  const [kind, rest] = splitKey(topic.externalKey)
  if (kind === 'issue' && rest) return `issue #${rest}`
  if (kind === 'pr' && rest) return `pull request #${rest}`
  if (kind === 'check' && rest) return `checks on ${rest}`
  return topic.title ?? topic.externalKey
}

function splitKey(key: string): [string, string | undefined] {
  const at = key.indexOf('/')
  return at < 0 ? [key, undefined] : [key.slice(0, at), key.slice(at + 1)]
}

/** The Topic a Work was asked on, when the view names it. */
export function originTopic(view: DeskWorkView): DeskTopicView | undefined {
  return view.topics?.find(topic => topic.id === view.work.origin.topicId)
}

/** Pull requests the Work opened, newest last. */
export function ownPullRequests(view: DeskWorkView): DeskTopicView[] {
  const own = new Set(view.follows.filter(follow => follow.own).map(follow => follow.topicId))
  return (view.topics ?? []).filter(topic => own.has(topic.id))
}

/** The source id of a Work asked for in the Desk itself (you, or Virga for you), not on GitHub or chat. */
export const DESK_SOURCE = 'desk'

/** Whether the Work was asked for in the Desk's own conversation. */
export function askedInDesk(view: DeskWorkView): boolean {
  return view.work.mandate.askedBy.sourceId === DESK_SOURCE
}

/** Where a Work came from, in a few words: "You asked the Desk", or "Dana on issue #212". */
export function originLine(view: DeskWorkView): string {
  return askedInDesk(view) ? 'You asked Virga' : `${askerName(view)} on ${topicLabel(originTopic(view))}`
}

export function askerName(view: DeskWorkView): string {
  const actor = view.work.mandate.askedBy.actor
  return actor.name ?? actor.id
}

/**
 * Where it came from and why it may run: `alice asked on issue #212`, or for
 * an inferred Work the rules it runs under. `rules` names them by text.
 */
export function whyLine(view: DeskWorkView, rules: DeskPolicy['body']['rules'] = []): string {
  const mandate = view.work.mandate
  const where = topicLabel(originTopic(view))
  if (mandate.strength === 'inferred') {
    const named = mandate.rules.map(id => `“${rules.find(rule => rule.id === id)?.text ?? id}”`)
    const under = named.length === 1 ? `Rule ${named[0]}` : named.length > 1 ? `Rules ${named.join(', ')}` : 'A rule'
    return `${under} · ${askerName(view)} on ${where}`
  }
  if (askedInDesk(view)) return 'You asked Virga'
  if (mandate.grantedBy) return `You took it up · ${askerName(view)} on ${where}`
  return `${askerName(view)} asked on ${where}`
}

/** `now`, `12 min`, `3 h`, `2 d`. */
export function age(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h`
  return `${Math.floor(hours / 24)} d`
}

export function greeting(hour: number): string {
  if (hour < 5) return 'Good evening'
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']

function count(n: number, one: string, many: string, lower = false): string {
  const word = n <= 10 ? WORDS[n] ?? String(n) : String(n)
  return `${lower ? word.toLowerCase() : word} ${n === 1 ? one : many}`
}

/** The line under the greeting: what waits for you, what runs, what is ready. */
export function todaySummary(lanes: Readonly<Record<DeskLane, number>>, more: { messages?: number; setup?: number; finished?: number; slotWaits?: number; capWaits?: number } = {}): string {
  const parts: string[] = []
  // Messages for you wait for you as much as Works do; setup problems are said first, as Virga's own.
  const waiting = lanes.needs + (more.messages ?? 0)
  if (more.setup) parts.push(`${count(more.setup, 'thing stops', 'things stop')} Virga from working`)
  if (waiting) parts.push(`${count(waiting, 'thing waits', 'things wait', parts.length > 0)} for you`)
  if (lanes.working) parts.push(`${count(lanes.working, 'piece of work is', 'pieces of work are', parts.length > 0)} running`)
  if (more.capWaits) parts.push(`${count(more.capWaits, 'piece of work waits', 'pieces of work wait', parts.length > 0)} for the monthly token cap`)
  if (more.slotWaits) parts.push(`${count(more.slotWaits, 'piece of work waits', 'pieces of work wait', parts.length > 0)} for a free slot`)
  if (lanes.ready) parts.push(`${count(lanes.ready, 'is', 'are', parts.length > 0)} ready to look at`)
  // While you were away: what finished, said once, after what is still open.
  const finished = more.finished ? `${count(more.finished, 'piece of work', 'pieces of work', parts.length > 0)} finished since you were here` : undefined
  if (parts.length === 0) return finished ? `${finished}. Nothing needs you.` : 'Nothing needs you. Virga is listening.'
  if (finished) parts.push(finished)
  const [first, ...rest] = parts
  if (rest.length === 0) return `${first}.`
  const last = rest.at(-1) ?? ''
  return `${first}. ${rest.length > 1 ? `${capital(rest.slice(0, -1).join(', '))}, and ${last}` : capital(last)}.`
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export interface DeskLaneGroup {
  lane: DeskLane
  works: DeskWorkView[]
}

/** Works by lane, newest change first; empty lanes left out, `doneLimit` most recent finished ones kept. */
export function lanes(views: readonly DeskWorkView[], doneLimit = 5): DeskLaneGroup[] {
  const groups: DeskLaneGroup[] = []
  for (const lane of DESK_LANES) {
    const works = views.filter(view => laneOf(view) === lane).sort((a, b) => deskWorkTouched(b) - deskWorkTouched(a))
    const kept = lane === 'done' ? works.slice(0, doneLimit) : works
    if (kept.length) groups.push({ lane, works: kept })
  }
  return groups
}

export function laneCounts(views: readonly DeskWorkView[]): Record<DeskLane, number> {
  const counts: Record<DeskLane, number> = { needs: 0, working: 0, ready: 0, others: 0, done: 0 }
  for (const view of views) counts[laneOf(view)] += 1
  return counts
}

/** Splits a typed list of logins (`alice, bob` or one per line) into a clean list. */
export function loginList(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map(entry => entry.trim().replace(/^@/, '')).filter(Boolean))]
}

/** A Work's budget, with what its current run used when it was last read. */
export function budgetLine(budget: { tokens: number; minutes: number }, spent?: { tokens: number; minutes: number }): string {
  const tokens = (count: number) => count.toLocaleString('en-US')
  if (!spent) return `${tokens(budget.tokens)} tokens, ${budget.minutes} minutes`
  return `${tokens(spent.tokens)} of ${tokens(budget.tokens)} tokens, ${Math.round(spent.minutes)} of ${budget.minutes} minutes`
}

/** A Work's one signal (desk.md, "Signals"): rust when it is your move, ink while tnega works, else a time. */
export function signalOf(view: DeskWorkView): 'you' | 'working' | 'idle' {
  // Rust only for "needs you" (desk.md, "One count"): ready to look at shows its time.
  if (needsYou(view)) return 'you'
  if (view.group === 'tnega' && !waits(view)) return 'working'
  return 'idle'
}

/** The groups of All work: who has the ball. */
export const GROUP_TITLE: Record<DeskWorkView['group'], string> = {
  you: 'Your turn',
  tnega: 'Virga is on it',
  others: 'Waiting on others',
  done: 'Done',
}

/** `now`, `5m`, `3h`, `Tue`, `Oct 3`: the time a row shows (tnega's app, "Signals"). */
export function shortTime(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const date = new Date(at)
  if (hours < 24 * 6) return date.toLocaleDateString('en-US', { weekday: 'short' })
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** How a panel page is named in its header and in the page title. */
export const PAGE_TITLE: Record<DeskPage, string> = {
  today: 'Desk',
  work: 'Work',
  forecast: 'Forecast',
  sources: 'Sources',
  people: 'People',
  rules: 'Rules',
  usage: 'Usage',
}

/** Pages that need room: they open the panel wide. */
export function widePage(page: DeskPage): boolean {
  return page === 'sources' || page === 'people' || page === 'rules' || page === 'forecast' || page === 'usage'
}

/** For the line under the greeting: your turn (a review too), tnega's, and nothing "ready" apart. */
export function turnCounts(views: readonly DeskWorkView[]): Record<DeskLane, number> {
  const counts: Record<DeskLane, number> = { needs: 0, working: 0, ready: 0, others: 0, done: 0 }
  for (const view of views) {
    if (view.stage === 'you.review') counts.ready += 1
    else if (view.group === 'you') counts.needs += 1
    // Waiting for a slot is not running: the greeting says it apart (todaySummary `slotWaits`).
    else if (view.group === 'tnega' && !waits(view)) counts.working += 1
    else if (view.group === 'others' || view.group === 'tnega') counts.others += 1
    else counts.done += 1
  }
  return counts
}

/** The Work's current run used up its budget: its question is "run again, or stop?", answered with buttons. */
export function budgetUsed(view: DeskWorkView): boolean {
  const { budget } = view.work.mandate
  const spent = view.work.spent
  return Boolean(budget && spent && (spent.tokens >= budget.tokens || spent.minutes >= budget.minutes))
}

/**
 * The Work's replies that are not getting through, as one line each: a reply
 * still being tried after failing, or one that was given up. Sent and
 * waiting replies say nothing.
 */
export function stuckReplies(detail: DeskWorkDetail): Array<{ id: string; line: string; gaveUp: boolean; detail?: string }> {
  // One line per thread and state: several replies stuck on the same thread say it once.
  const seen = new Map<string, { id: string; line: string; gaveUp: boolean; detail?: string }>()
  for (const reply of detail.replies ?? []) {
    if (reply.state !== 'failing' && reply.state !== 'dropped') continue
    const topic = detail.topics.find(entry => entry.id === reply.topicId)
    const where = topic ? topicLabel(topic) : 'its thread'
    const many = (detail.replies ?? []).filter(other => other.topicId === reply.topicId && other.state === reply.state).length
    const what = many > 1 ? `${many} replies on ${where} are` : `A reply on ${where} is`
    const line = reply.state === 'failing'
      ? `${what} not getting through. Virga keeps trying.`
      : `${many > 1 ? `${many} replies on ${where} were` : `A reply on ${where} was`} given up after failing.`
    seen.set(`${reply.topicId}:${reply.state}`, { id: reply.id, line, gaveUp: reply.state === 'dropped', ...(reply.error ? { detail: reply.error } : {}) })
  }
  return [...seen.values()]
}

/**
 * The button a Work's next step needs from you, besides an answer: a fresh
 * budget when its run used it up, or a plain run again when it is blocked or
 * failed. Undefined when an answer (or nothing) is the next step.
 */
export function nextStep(view: DeskWorkView): 'budget' | 'rerun' | undefined {
  if (view.group !== 'you') return undefined
  // A Work waiting for review or delivery is not stuck, whatever it spent.
  if (view.work.ask && budgetUsed(view)) return 'budget'
  if (view.stage === 'you.blocked' || view.stage === 'you.failed') return 'rerun'
  // A run that stalled asks "run it again, or stop it?": the answer is a button, not words.
  const last = view.work.latestReport
  if (view.work.ask && (last?.kind === 'blocked' || last?.kind === 'failed')) return 'rerun'
  return undefined
}

/** A long report, shortened at a sentence near `max` characters; `rest` says whether anything was left out. */
export function shortened(text: string, max = 280): { text: string; rest: boolean } {
  const clean = text.trim()
  if (clean.length <= max) return { text: clean, rest: false }
  const cut = clean.slice(0, max)
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '))
  return { text: end > max / 3 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : max)}…`, rest: true }
}

/** What a search found in one Work: how well it matched, and where, when not in its title. */
export interface WorkMatch {
  view: DeskWorkView
  score: number
  /** Where the words were, when the title alone does not show why it matched: "Asked by Dana", "pull request #212", or a few words of a report. */
  where?: string
}

/**
 * The terms of a search, lowercased: words, and "quoted phrases" kept whole. `#212` names an issue
 * or pull request and is found only there; any number matches only as a whole number (7 is not 71).
 */
export function searchWords(query: string): string[] {
  const terms: string[] = []
  const rest = query.toLowerCase().replace(/"([^"]+)"?/g, (_, phrase: string) => { const clean = phrase.replace(/\s+/g, ' ').trim(); if (clean) terms.push(clean); return ' ' })
  // An unclosed or empty quote is not a word to find.
  for (const word of rest.replace(/"/g, ' ').split(/\s+/)) {
    if (word) terms.push(word)
  }
  return terms
}

/** Whether `text` holds `term`: a number only as a whole number, anything else anywhere. */
export function holds(text: string, term: string): boolean {
  if (/^#\d+$/.test(term)) return holds(text, term.slice(1))
  if (/^\d+$/.test(term)) return new RegExp(`(^|\\D)${term}(\\D|$)`).test(text)
  // A phrase is found across a line break or doubled spaces too.
  return (term.includes(' ') ? text.replace(/\s+/g, ' ') : text).includes(term)
}

/** A few words of `text` around `word`, so a match in a long report can be shown in a row. */
function around(text: string, word: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const at = flat.toLowerCase().indexOf(word)
  if (at < 0) return shortened(flat).text
  const start = Math.max(0, flat.lastIndexOf(' ', Math.max(0, at - 30)) + 1)
  const end = flat.indexOf(' ', Math.min(flat.length, at + word.length + 50))
  return `${start > 0 ? '…' : ''}${flat.slice(start, end < 0 ? flat.length : end)}${end < 0 ? '' : '…'}`
}

/**
 * Finds a Work by any word you remember of it (desk.md, "Finding a Work"): its
 * title, who asked, where (an issue or pull request number, a repo), its scope,
 * and what it reported. Every word must appear somewhere; title matches rank first.
 */
export function matchWork(view: DeskWorkView, words: readonly string[]): WorkMatch | undefined {
  if (words.length === 0) return { view, score: 0 }
  const work = view.work
  const actor = work.mandate.askedBy.actor
  const places = (view.topics ?? []).map(topic => ({ key: topic.externalKey, label: topicLabel(topic), text: `${topicLabel(topic)} ${topic.title ?? ''} ${topic.externalKey}`.toLowerCase() }))
  // What it reported, its handoff included (what changed, how it was checked, what is left), newest first.
  const reports = [...(work.reports ?? (work.latestReport ? [work.latestReport] : []))].reverse()
    .flatMap(report => [report.text, ...(report.changes ?? []), ...(report.verified ?? []), ...(report.risks ?? [])])
  const title = work.title.toLowerCase()
  let score = 0
  let where: string | undefined
  for (const word of words) {
    if (holds(title, word)) { score += 3; continue }
    if (holds(`${actor.name ?? ''} ${actor.id}`.toLowerCase(), word)) { score += 2; where ??= `Asked by ${actor.name ?? actor.id}`; continue }
    // `#7` is issue or pull request 7 only, not any key that ends in 7.
    const place = /^#\d+$/.test(word)
      ? places.find(entry => new RegExp(`^(issue|pr)/${word.slice(1)}$`).test(entry.key))
      : places.find(entry => holds(entry.text, word))
    if (place) { score += 2; where ??= place.label; continue }
    // `#7` names an issue or a pull request: it is found there, not in prose.
    if (/^#\d+$/.test(word)) return undefined
    if (holds(stageLabel(view).toLowerCase(), word)) { score += 1; continue }
    if (holds(work.mandate.scope.toLowerCase(), word)) { score += 1; where ??= around(work.mandate.scope, word); continue }
    const line = reports.find(entry => holds(entry.toLowerCase(), word))
    if (line !== undefined) { score += 1; where ??= around(line, word); continue }
    return undefined
  }
  return where === undefined ? { view, score } : { view, score, where }
}

/** Every Work that matches, best first; ties keep their order. */
export function findWorks(views: readonly DeskWorkView[], query: string): WorkMatch[] {
  const words = searchWords(query)
  return views.flatMap(view => { const match = matchWork(view, words); return match ? [match] : [] })
    .map((match, index) => ({ match, index }))
    .sort((a, b) => b.match.score - a.match.score || a.index - b.index)
    .map(entry => entry.match)
}
