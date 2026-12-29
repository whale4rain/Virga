import { expect, it } from 'vitest'
import { deepseekPeak, formatDeskLog, internalsIn, knownPrice, modelProblem, onceEvery, responseCost, secretIn, type DeskLog } from '../src/index.js'

it('tells a provider refusing the account from a passing failure', () => {
  expect(modelProblem('LLM request failed with status 402')).toBe('credit')
  expect(modelProblem('{"error":{"message":"Insufficient Balance"}}')).toBe('credit')
  expect(modelProblem('You exceeded your current quota, please check your plan and billing details')).toBe('credit')
  expect(modelProblem('LLM request failed with status 401')).toBe('key')
  expect(modelProblem('Incorrect API key provided')).toBe('key')
  expect(modelProblem('LLM request failed with status 503')).toBeUndefined()
  expect(modelProblem('LLM request aborted: socket hang up')).toBeUndefined()
  expect(modelProblem(undefined)).toBeUndefined()
})

it('catches a reply that describes this server, and lets one about the work through', () => {
  expect(internalsIn('I can\'t run commands: no sandbox backend is usable on this host')).toBe('no sandbox backend')
  expect(internalsIn('spawnSync bwrap ENOENT')).toBe('bwrap')
  expect(internalsIn('Set TNEGA_PUBLIC_URL first')).toBe('TNEGA_PUBLIC_URL')
  expect(internalsIn('see ~/.tnega/server/server.env')).toBe('.tnega/server/server.env')
  expect(internalsIn('It is in /srv/alice/works/w1/README.md', '/srv/alice/')).toBe('/srv/alice')
  expect(internalsIn('See https://github.com/srv/alice/pull/1 and /srv/alicebob', '/srv/alice')).toBeUndefined()
  expect(internalsIn('Fixed github.com/org/app/pull/1', '/app')).toBeUndefined()
  expect(internalsIn('Opened #44: renamed the helper and fixed the home/away toggle.')).toBeUndefined()
  expect(internalsIn('The script fails with ENOENT when /tmp/cache is missing; fixed in /home/runner setup.', '/srv/alice')).toBeUndefined()
  expect(internalsIn('Updated /etc/nginx/nginx.conf and the landlocked-country list; seatbelt warning added.')).toBeUndefined()
  expect(internalsIn('    at run (/app/index.js:10:5)')).toBeUndefined()
})

it('writes a log line on one line, and the same one at most once in a window', () => {
  expect(formatDeskLog({ level: 'warn', deskId: 'd1', workId: 'w1', text: 'a reply failed:\nbad gateway' }, Date.UTC(2026, 11, 29, 12))).toBe('[virga] 2026-12-29T12:00:00.000Z warn desk=d1 work=w1 a reply failed: bad gateway')
  expect(formatDeskLog({ level: 'info', text: 'started' }, 0)).toBe('[virga] 1970-01-01T00:00:00.000Z info started')
  const lines: DeskLog[] = []
  let at = 0
  const log = onceEvery(entry => { lines.push(entry) }, 60_000, () => at)
  log({ level: 'error', deskId: 'd1', text: 'the pass failed' })
  at = 30_000
  log({ level: 'error', deskId: 'd1', text: 'the pass failed' })
  log({ level: 'error', deskId: 'd2', text: 'the pass failed' })
  at = 61_000
  log({ level: 'error', deskId: 'd1', text: 'the pass failed' })
  expect(lines.map(line => line.deskId)).toEqual(['d1', 'd2', 'd1'])
})

it('finds a secret in a reply, by its saved value or its shape, and names it without the value', () => {
  expect(secretIn('Token is ghp_mocktoken123, use it', ['ghp_mocktoken123'])).toBe('one of this Desk\'s saved keys')
  expect(secretIn('use ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123 here')).toBe('a GitHub token')
  expect(secretIn('key sk-proj-abcdefgh1jklmnopqrstuvwx')).toBe('an API key')
  expect(secretIn('we use sk-learn-compatible-transformers here')).toBeUndefined()
  expect(secretIn('xoxb-1234567890-abcdef')).toBe('a Slack token')
  expect(secretIn('-----BEGIN OPENSSH PRIVATE KEY-----')).toBe('a private key')
  expect(secretIn('Fixed in 3f2a9c1e8b7d6a5f4e3d2c1b0a9f8e7d6c5b4a39; see the PR. Risk-free.', ['short'])).toBeUndefined()
})

it("prices DeepSeek's own API by response: cache hits, misses and output, double at peak hours", () => {
  const price = knownPrice('https://api.deepseek.com/v1', 'deepseek-flash')
  expect(price).toMatchObject({ currency: 'USD', cacheHit: 0.003, cacheMiss: 0.15, output: 0.6 })
  expect(knownPrice('https://opencode.ai/zen/go/v1', 'deepseek-flash')).toBeUndefined()
  expect(knownPrice('https://api.deepseek.com/v1', 'someone-else')).toBeUndefined()
  if (!price) return
  // Saturday noon UTC: off-peak. A million prompt tokens, half from the cache, and 100k out.
  const offPeak = Date.UTC(2026, 11, 26, 12)
  expect(responseCost(price, { prompt: 1_000_000, cached: 500_000, completion: 100_000 }, offPeak)).toBeCloseTo(0.5 * 0.15 + 0.5 * 0.003 + 0.1 * 0.6, 6)
  // Tuesday 07:00 UTC: peak, twice as much.
  const peak = Date.UTC(2026, 11, 29, 7)
  expect(deepseekPeak(peak)).toBe(true)
  expect(deepseekPeak(Date.UTC(2026, 11, 29, 5))).toBe(false)
  expect(responseCost(price, { prompt: 1_000_000, cached: 0, completion: 0 }, peak)).toBeCloseTo(0.3, 6)
})
