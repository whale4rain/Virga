import { expect, it } from 'vitest'
import { workMarker } from '@virga/desk'
import { SERVER_INTERNALS, unknownPulls, withoutNames, workTools } from '../src/index.js'

it('keeps a Desk Work thread\'s reports unread by the coordinator, and only those', () => {
  const tools = workTools(() => { throw new Error('the Desk is not needed here') })
  const brief = `${workMarker('w1')} Fix the typo`
  expect(tools.quietReports({ kind: 'desk' }, { goal: brief })).toBe('unread')
  expect(tools.quietReports({ kind: 'desk' }, { goal: 'Look into the flaky test' })).toBe(false)
  expect(tools.quietReports({ kind: 'coding' }, { goal: brief })).toBe(false)
})

it('knows a reply that names how the server runs a Work, and leaves plain words alone', () => {
  expect(SERVER_INTERNALS.test("this session's shell can't run on this host (no sandbox backend)")).toBe(true)
  expect(SERVER_INTERNALS.test('The command waits on an approval card.')).toBe(true)
  expect(SERVER_INTERNALS.test('Its output is in ~/.tnega/spill/x.txt')).toBe(true)
  // Words about the repository's own code are fine.
  for (const plain of ['Fixed the iframe sandbox attribute.', 'Waiting on an approval request from a reviewer.', 'Added TNEGA_HOME docs.', 'The CLI now retries a failed tool call.', 'Fixed the login on this host page.']) {
    expect(SERVER_INTERNALS.test(plain), plain).toBe(false)
  }
  expect(SERVER_INTERNALS.test('Fixed in https://github.com/acme/widgets/pull/12; the tests pass.')).toBe(false)
  expect(SERVER_INTERNALS.test("I'm blocked on access I don't have, and I've asked the owner.")).toBe(false)
})

it('starts a Desk Work\'s thread in its checkout', () => {
  const tools = workTools(() => { throw new Error('the Desk is not needed here') })
  expect(tools.threadFolder({ kind: 'desk' }, { goal: `${workMarker('w1')} Fix the typo` })).toBe('works/w1')
  expect(tools.threadFolder({ kind: 'desk' }, { goal: 'Look into it' })).toBeUndefined()
  expect(tools.threadFolder({ kind: 'coding' }, { goal: `${workMarker('w1')} Fix the typo` })).toBeUndefined()
})

it('checks only a reply\'s prose: links, code and repository names pass', () => {
  const named = (text: string) => SERVER_INTERNALS.test(withoutNames(text))
  expect(named('Opened https://github.com/whale4rain/virga-sandbox/pull/45 with the fix.')).toBe(false)
  expect(named('Fixed `this session` handling in whale4rain/virga-sandbox and src/sandbox/roots.ts.')).toBe(false)
  expect(named('No sandbox backend here, so I stopped.')).toBe(true)
  expect(named('The log is in /srv/alice/works/w1/out.txt')).toBe(true)
})

it('knows a reply that claims a pull request the Work never opened', () => {
  const detail = {
    follows: [{ topicId: 't-issue', own: false }, { topicId: 't-pr', own: true }, { topicId: 't-context', own: false }],
    topics: [{ id: 't-issue', url: 'https://github.com/acme/widgets/issues/7' }, { id: 't-pr', url: 'https://github.com/acme/widgets/pull/12' }, { id: 't-context', url: 'https://github.com/acme/widgets/pull/30' }],
  }
  expect(unknownPulls('Opened https://github.com/acme/widgets/pull/12/files.', undefined, detail)).toEqual([])
  expect(unknownPulls('Opened https://github.com/acme/widgets/pull/13.', undefined, detail)).toEqual(['acme/widgets#13'])
  // Its own pull request named in the same report, in any of its forms.
  expect(unknownPulls('I opened https://github.com/acme/widgets/pull/13#issuecomment-1.', 'https://github.com/acme/widgets/pull/13/', detail)).toEqual([])
  expect(unknownPulls('I opened https://github.com/acme/widgets/pull/13.', 'acme/widgets#13', detail)).toEqual([])
  // The same number on another repository, or a conversation it only follows for context, is not its own.
  expect(unknownPulls('I opened https://github.com/other/repo/pull/12.', undefined, detail)).toEqual(['other/repo#12'])
  expect(unknownPulls('I opened https://github.com/acme/widgets/pull/30.', undefined, detail)).toEqual(['acme/widgets#30'])
  // Pointing at someone else's pull request is fine.
  expect(unknownPulls('This was fixed in https://github.com/acme/widgets/pull/45 last week.', undefined, detail)).toEqual([])
  expect(unknownPulls('This regression was created by https://github.com/acme/widgets/pull/45.', undefined, detail)).toEqual([])
})
