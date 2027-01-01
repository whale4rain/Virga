import { expect, it } from 'vitest'
import { Context } from '@tnega/core'
import type { SourceRecord } from '@virga/desk'
import { sources } from '@virga/sources'
import { checksOf, sourceGithub } from '../src/index.js'

const source: SourceRecord = {
  id: 'src-1', deskId: 'd', kind: 'github', name: 'acme/widgets', enabled: true, state: {}, createdAt: 0,
  config: { repo: 'acme/widgets', account: 'tnega-bot' },
}

it('reads a commit\'s checks as one state, a check that ran again by its newest run', () => {
  expect(checksOf([])).toBeUndefined()
  expect(checksOf([{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }, { id: 2, name: 'lint', status: 'completed', conclusion: 'skipped' }])).toEqual({ state: 'passing' })
  expect(checksOf([{ id: 1, name: 'test', status: 'in_progress' }, { id: 2, name: 'lint', status: 'completed', conclusion: 'success' }])).toEqual({ state: 'pending' })
  expect(checksOf([{ id: 3, name: 'test', status: 'completed', conclusion: 'failure' }, { id: 4, name: 'build', status: 'completed', conclusion: 'timed_out' }, { id: 5, name: 'lint', status: 'queued' }]))
    .toEqual({ state: 'failing', failing: ['build', 'test'] })
  expect(checksOf([{ id: 1, name: 'test', status: 'completed', conclusion: 'cancelled' }])).toEqual({ state: 'failing', failing: ['test'] })
  expect(checksOf([{ id: 1, name: 'test', status: 'completed', conclusion: 'failure' }, { id: 9, name: 'test', status: 'completed', conclusion: 'success' }])).toEqual({ state: 'passing' })
})

it('reads a pull request\'s title and checks from GitHub with the Source\'s token', async () => {
  const asked: Array<{ url: string; auth: string | null }> = []
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input)
    asked.push({ url, auth: new Headers(init?.headers).get('authorization') })
    if (url.endsWith('/repos/acme/widgets/pulls/44')) return Response.json({ title: 'Fix the flaky test', head: { sha: 'abc123' } })
    if (url.includes('/repos/acme/widgets/commits/abc123/check-runs')) return Response.json({ check_runs: [{ id: 1, name: 'test', status: 'completed', conclusion: 'failure' }] })
    return new Response('no', { status: 404 })
  }
  const ctx = new Context()
  await ctx.plugin(sources)
  await ctx.plugin(sourceGithub, { token: async () => 'ghs-token', apiBase: 'https://api.github.example', fetch: fetcher })
  const kind = ctx.get('sources').kind('github')
  expect(await kind?.topicStatus?.(source, 'pr/44')).toMatchObject({
    title: 'Fix the flaky test', checks: { state: 'failing', failing: ['test'] },
    // The failed run as its webhook brings it: same id, on the pull request.
    signals: [{ externalId: 'check-run:1:failure', event: 'check', topics: [{ externalKey: 'pr/44' }] }],
  })
  expect(asked.every(entry => entry.auth === 'Bearer ghs-token')).toBe(true)
  expect(await kind?.topicStatus?.(source, 'issue/12')).toBeUndefined()
  await expect(kind?.topicStatus?.(source, 'pr/45')).rejects.toThrow(/404/)
})
