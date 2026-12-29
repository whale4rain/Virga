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

it('knows a reply that claims a pull request the Work never opened or followed', () => {
  const detail = { topics: [{ externalKey: 'issue/7' }, { externalKey: 'pr/12' }] }
  expect(unknownPulls('Opened https://github.com/acme/widgets/pull/12.', undefined, detail)).toEqual([])
  expect(unknownPulls('Opened https://github.com/acme/widgets/pull/13.', undefined, detail)).toEqual([13])
  expect(unknownPulls('Opened https://github.com/acme/widgets/pull/13.', 'https://github.com/acme/widgets/pull/13', detail)).toEqual([])
  // Pointing at someone else's pull request in an answer is fine.
  expect(unknownPulls('This was fixed in https://github.com/acme/widgets/pull/45 last week.', undefined, detail)).toEqual([])
})
