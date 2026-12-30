import { expect, it } from 'vitest'
import type { DeskReply, DeskReport, DeskWorkStage, DeskWorkView } from '@virga/client/desk'
import { age, budgetLine, signalOf, originLine, deskHash, deskRouteFromHash, findWorks, searchWords, greeting, laneOf, lanes, lightOf, loginList, nextStep, rowLine, shortened, stuckReplies, todaySummary, topicLabel, whyLine } from './model'
import { settleNotices } from './Timeline'
import { activityOf, noticeWords } from './WorkView'

function view(stage: DeskWorkStage, extra: Partial<DeskWorkView['work']> = {}, at = 1): DeskWorkView {
  return {
    stage,
    group: stage.startsWith('you') ? 'you' : stage.startsWith('tnega') ? 'tnega' : stage === 'others' ? 'others' : 'done',
    follows: [{ topicId: 't1', workId: 'w', own: false, context: false }],
    topics: [{ id: 't1', sourceId: 's', externalKey: 'issue/212', url: 'https://github.com/acme/app/issues/212' }],
    work: {
      id: `w-${stage}-${at}`, title: 'Bump Playwright', createdAt: at, inputs: [],
      mandate: { askedBy: { sourceId: 's', actor: { id: 'alice', bot: false } }, topicId: 't1', strength: 'explicit', scope: 'Bump it.', rules: [], policyVersion: 3 },
      origin: { signalId: 'sig', topicId: 't1' },
      ...extra,
    },
  }
}

it('reads the Desk pages from the URL and writes them back', () => {
  expect(deskRouteFromHash('#desk')).toEqual({ page: 'today' })
  expect(deskRouteFromHash('#/desk/forecast')).toEqual({ page: 'forecast' })
  expect(deskRouteFromHash('#desk/work/abc-123')).toEqual({ page: 'work', workId: 'abc-123' })
  expect(deskRouteFromHash('#desk/rules/x')).toBeUndefined()
  expect(deskRouteFromHash('#desk/nope')).toBeUndefined()
  expect(deskRouteFromHash('#p/123')).toBeUndefined()
  expect(deskRouteFromHash('#desktop-session')).toBeUndefined()
  expect(deskHash({ page: 'work', workId: 'abc' })).toBe('#desk/work/abc')
  expect(deskHash({ page: 'today' })).toBe('#desk')
})

it('puts each stage in one lane with one light', () => {
  expect([laneOf(view('you.answer')), lightOf(view('you.answer'))]).toEqual(['needs', 'warn'])
  expect([laneOf(view('you.failed')), lightOf(view('you.failed'))]).toEqual(['needs', 'err'])
  expect([laneOf(view('tnega.working')), lightOf(view('tnega.working'))]).toEqual(['working', 'work'])
  expect([laneOf(view('you.review')), lightOf(view('you.review'))]).toEqual(['ready', 'ok'])
  expect(lightOf(view('ended', { ended: { at: 2, by: 'x', outcome: 'merged' } }))).toBe('ok')
  expect(lightOf(view('ended', { ended: { at: 2, by: 'x', outcome: 'stopped' } }))).toBe('idle')
})

it('shows the question first, then the latest report, and says where a request came from', () => {
  expect(rowLine(view('you.answer', { ask: { question: 'Hold or pin?', at: 2 }, latestReport: { kind: 'waiting', text: 'tests', at: 2 } }))).toBe('Hold or pin?')
  expect(rowLine(view('tnega.working', { latestReport: { kind: 'progress', text: 'Running tests', at: 2 } }))).toBe('Running tests')
  expect(whyLine(view('tnega.working'))).toBe('alice asked on issue #212')
  const inferred = view('tnega.working', { mandate: { askedBy: { sourceId: 's', actor: { id: 'ci[bot]', name: 'CI', bot: true } }, topicId: 't1', strength: 'inferred', scope: 'x', rules: ['flaky'], policyVersion: 3 } })
  expect(whyLine(inferred, [{ id: 'flaky', text: 'Fix flaky tests', enabled: true }])).toBe('Rule “Fix flaky tests” · CI on issue #212')
  expect(topicLabel({ externalKey: 'pr/14' })).toBe('pull request #14')
  expect(topicLabel({ externalKey: 'check/main' })).toBe('checks on main')
})

it('orders lanes and keeps only the latest finished work', () => {
  const done = [1, 2, 3, 4].map(at => view('ended', { ended: { at, by: 'x', outcome: 'completed' } }, at))
  const groups = lanes([...done, view('tnega.working'), view('you.answer', { ask: { question: '?', at: 5 } })], 2)
  expect(groups.map(group => [group.lane, group.works.length])).toEqual([['needs', 1], ['working', 1], ['done', 2]])
  expect(groups.at(-1)?.works.map(entry => entry.work.ended?.at)).toEqual([4, 3])
})

it('words the summary, the greeting, ages and typed logins', () => {
  expect(todaySummary({ needs: 2, working: 1, ready: 0, others: 0, done: 0 })).toBe('Two things wait for you. One piece of work is running.')
  expect(todaySummary({ needs: 0, working: 0, ready: 0, others: 0, done: 3 })).toBe('Nothing needs you. Virga is listening.')
  expect(greeting(9)).toBe('Good morning')
  expect(age(0, 90_000)).toBe('1 min')
  expect(age(0, 3 * 3_600_000)).toBe('3 h')
  expect(loginList('@alice, bob\nbob  carol')).toEqual(['alice', 'bob', 'carol'])
})

it('words a Work budget, with what it used once read', () => {
  expect(budgetLine({ tokens: 400_000, minutes: 60 })).toBe('400,000 tokens, 60 minutes')
  expect(budgetLine({ tokens: 400_000, minutes: 60 }, { tokens: 12_345, minutes: 7.6 })).toBe('12,345 of 400,000 tokens, 8 of 60 minutes')
})

it('says which replies are not getting through, and nothing for sent ones', () => {
  const base = view('tnega.working')
  const replies: DeskReply[] = [
    { id: 'r1', topicId: 't1', purpose: 'ack', text: 'On it', state: 'sent', tries: 1, queuedAt: 1 },
    { id: 'r2', topicId: 't1', purpose: 'result', text: 'Done', state: 'failing', tries: 4, error: 'GitHub said 403', queuedAt: 2 },
    { id: 'r4', topicId: 't1', purpose: 'answer', text: 'Also', state: 'failing', tries: 3, error: 'GitHub said 404', queuedAt: 4 },
    { id: 'r3', topicId: 'gone', purpose: 'answer', text: 'No', state: 'dropped', tries: 9, queuedAt: 3 },
  ]
  const detail = { ...base, topics: base.topics ?? [], replies }
  expect(stuckReplies(detail)).toEqual([
    { id: 'r4', line: '2 replies on issue #212 are not getting through. Virga keeps trying.', gaveUp: false, detail: 'GitHub said 404' },
    { id: 'r3', line: 'A reply on its thread was given up after failing.', gaveUp: true },
  ])
})

it('offers Run again for a blocked or failed Work, a fresh budget when it ran out', () => {
  expect(nextStep(view('you.blocked'))).toBe('rerun')
  expect(nextStep(view('you.failed'))).toBe('rerun')
  expect(nextStep(view('you.answer'))).toBeUndefined()
  // A stalled run asks "run it again, or stop it?": that answer is the buttons.
  expect(nextStep(view('you.answer', { ask: { question: 'Run it again, or stop it?', at: 2 }, latestReport: { kind: 'blocked', text: 'Its run ended without a result.', at: 2 } }))).toBe('rerun')
  expect(nextStep(view('you.answer', { mandate: { ...view('you.answer').work.mandate, budget: { tokens: 10, minutes: 5 } }, spent: { tokens: 12, minutes: 1, at: 1 }, ask: { question: 'Run again?', at: 1 } }))).toBe('budget')
})

it('shortens a long report at a sentence, and says setup and messages wait too', () => {
  const long = `${'The build fails on Node 24 because the docs plugin uses a removed API. '.repeat(6)}`
  const short = shortened(long)
  expect(short.rest).toBe(true)
  expect(short.text.endsWith('.')).toBe(true)
  expect(short.text.length).toBeLessThanOrEqual(280)
  expect(shortened('Short.')).toEqual({ text: 'Short.', rest: false })
  expect(todaySummary({ needs: 1, working: 0, ready: 0, others: 0, done: 0 }, { messages: 1, setup: 2 })).toBe('Two things stop Virga from working. Two things wait for you.')
})

it('says a Work asked for in the Desk came from you, not a repository', () => {
  const base = view('tnega.working')
  const asked = { ...base, work: { ...base.work, mandate: { ...base.work.mandate, askedBy: { sourceId: 'desk', actor: { id: 'acct-mia', bot: false } } } } }
  expect(originLine(asked)).toBe('You asked Virga')
  expect(whyLine(asked)).toBe('You asked Virga')
  expect(originLine(base)).toBe('alice on issue #212')
})

it('says what finished while you were away, after what is still open', () => {
  const none = { needs: 0, working: 0, ready: 0, others: 0, done: 0 }
  expect(todaySummary(none, { finished: 2 })).toBe('Two pieces of work finished since you were here. Nothing needs you.')
  expect(todaySummary({ ...none, needs: 1, working: 2, ready: 1 }, { finished: 1 })).toBe('One thing waits for you. Two pieces of work are running, one is ready to look at, and one piece of work finished since you were here.')
})

it('leaves a Work\'s latest report out of its story, since Now or the Result already says it', () => {
  const first: DeskReport = { kind: 'progress', text: 'Listed the extensions.', at: 2 }
  const last: DeskReport = { kind: 'progress', text: 'Testing on a copy.', at: 3 }
  const running = view('tnega.working', { reports: [first, last], latestReport: last })
  const detail = { ...running, topics: running.topics ?? [] }
  expect(activityOf(detail).map(entry => entry.id)).toEqual(['r0-2'])
  const ended = view('ended', { reports: [first, last], latestReport: last, ended: { at: 4, by: 'tnega', outcome: 'completed' } })
  expect(activityOf({ ...ended, topics: ended.topics ?? [] }).map(entry => entry.id)).toEqual(['r0-2'])
})

it('folds notices about Works that moved on, and joins the rest in a row', () => {
  const you = view('you.answer', { id: 'a' })
  const done = view('ended', { id: 'b' })
  const other = view('you.blocked', { id: 'c' })
  const byId = new Map([['a', you], ['b', done], ['c', other]])
  const notice = (id: string, workId: string, at: number): { kind: 'notice'; id: string; text: string; at: number; workId: string } => ({ kind: 'notice', id, text: 'A Work is stuck.', at, workId })
  const settled = settleNotices([notice('n1', 'a', 1), notice('n2', 'b', 2), notice('n3', 'a', 3), notice('n4', 'c', 4)], byId)
  expect(settled.map(entry => [entry.item.id, ...entry.also.map(item => item.id)])).toEqual([['n3', 'n4']])
})

it('finds a Work by who asked, where, or a word of what it did, and says where', () => {
  const ended = view('ended', { title: 'Fix the install link', reports: [{ kind: 'ready', text: 'Pull request #212 fixes the link in both places and adds a check that fails when a docs link returns 404.', at: 3 }] }, 2)
  const other = view('tnega.working', { title: 'Install the new runner' }, 4)
  expect(findWorks([ended, other], 'alice')[0]?.where).toBe('Asked by alice')
  expect(findWorks([ended], '#212')[0]?.where).toBe('issue #212')
  const byReport = findWorks([ended, other], '404')
  expect(byReport.map(match => match.view.work.title)).toEqual(['Fix the install link'])
  expect(byReport[0]?.where).toContain('returns 404')
  // A title match ranks above a match elsewhere; every word must appear somewhere.
  expect(findWorks([ended, other], 'install').map(match => match.view.work.title)).toEqual(['Fix the install link', 'Install the new runner'])
  expect(findWorks([ended, other], 'install runner').map(match => match.view.work.title)).toEqual(['Install the new runner'])
  expect(findWorks([ended, other], 'install nowhere')).toEqual([])
})

it('finds words in a Work\'s handoff, keeps quoted phrases whole, and matches issue numbers exactly', () => {
  const tz = view('ended', { title: 'Fix the date parser', reports: [{ kind: 'ready', text: 'Done.', at: 3, changes: ['src/date.ts: build dates in UTC'], risks: ['Old rows keep the local time zone'] }] }, 2)
  const seven = { ...view('ended', { title: 'Bump eslint' }, 4), topics: [{ id: 't7', sourceId: 's', externalKey: 'issue/7' }] }
  const seventy = { ...view('ended', { title: 'Bump vite' }, 5), topics: [{ id: 't71', sourceId: 's', externalKey: 'issue/71' }] }
  expect(findWorks([tz, seven, seventy], 'UTC').map(match => match.view.work.title)).toEqual(['Fix the date parser'])
  expect(findWorks([tz], '"time zone"')[0]?.where).toContain('local time zone')
  expect(findWorks([tz], '"zone time"')).toEqual([])
  expect(findWorks([tz, seven, seventy], '#7').map(match => match.view.work.title)).toEqual(['Bump eslint'])
  expect(searchWords('"time  zone" #7 UTC')).toEqual(['time zone', '#7', 'utc'])
  // An unclosed quote is a phrase to its end; a lone or empty quote finds nothing extra.
  expect(searchWords('utc "time zone')).toEqual(['time zone', 'utc'])
  expect(searchWords('utc " ""')).toEqual(['utc'])
  expect(findWorks([{ ...tz, work: { ...tz.work, title: 'Fix the time\nzone' } }], '"time zone"')).toHaveLength(1)
})

it('keeps rust for Works that need you, not for ones ready to look at', () => {
  expect(signalOf(view('you.review'))).toBe('idle')
  expect(signalOf(view('you.blocked'))).toBe('you')
})

it('joins Work chips within a day and on one side of "Since you were here"', () => {
  const byId = new Map([['a', view('ended', { id: 'a' })], ['b', view('ended', { id: 'b' })]])
  const chip = (id: string, at: number): { kind: 'works'; id: string; workIds: string[]; at: number } => ({ kind: 'works', id: `work-${id}`, workIds: [id], at })
  const hour = 3_600_000
  const noon = new Date(2026, 5, 1, 12).getTime()
  expect(settleNotices([chip('a', noon), chip('b', noon + hour)], byId)).toHaveLength(1)
  expect(settleNotices([chip('a', noon), chip('b', noon + 24 * hour)], byId)).toHaveLength(2)
  expect(settleNotices([chip('a', noon), chip('b', noon + hour)], byId, noon + 1)).toHaveLength(2)
})

it('says a failing check first on a row, and #7 is issue or pull request 7 only', () => {
  const red: DeskWorkView = { ...view('you.review'), follows: [{ topicId: 'tp', workId: 'w', own: true, context: false }], topics: [{ id: 'tp', sourceId: 's', externalKey: 'pr/44', checks: { state: 'failing', failing: ['test'] } }] }
  expect(rowLine(red)).toMatch(/^1 check fails on pull request #44 · /)
  const desk7 = { ...view('ended', { title: 'Tidy the docs' }), topics: [{ id: 'td', sourceId: 'desk', externalKey: 'desk/7' }] }
  const issue7 = { ...view('ended', { title: 'Bump eslint' }), topics: [{ id: 't7', sourceId: 's', externalKey: 'issue/7' }] }
  expect(findWorks([desk7, issue7], '#7').map(match => match.view.work.title)).toEqual(['Bump eslint'])
})

it('shows what the Desk told a Work\'s agent in the owner\'s words, never its instructions', () => {
  expect(noticeWords('Your last turn ended without a result. Call work_report now: kind ready…')).toBe('Virga reminded it to report what it did.')
  expect(noticeWords('Your last turn stopped on an error (ECONNRESET). Carry on where you stopped; if the same error comes back, report it with work_report.')).toBe('Virga ran it again after an error stopped it: ECONNRESET.')
  expect(noticeWords('Something else happened. Then do X with tool_y.')).toBe('Something else happened.')
})

it('keeps the away suggestion out of what stops Virga', async () => {
  const { failingChecks } = await import('./Health')
  const away = { id: 'away', ok: false, title: 'Nothing reaches you away from the screen' }
  const model = { id: 'model', ok: false, title: 'The model account has run out' }
  expect(failingChecks([away, model], false).map(check => check.id)).toEqual(['model'])
})
