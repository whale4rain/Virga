import { expect, it } from 'vitest'
import { internalsIn, modelProblem } from '../src/index.js'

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
