import { expect, it } from 'vitest'
import type { DeskCheck } from '@virga/client/desk'
import { failingChecks, fixRoute } from './Health'

const checks: DeskCheck[] = [
  { id: 'model', ok: false, title: 'Virga could not reach its model', fix: 'Check the model key on the server.' },
  { id: 'sources', ok: false, title: 'No sources yet' },
  { id: 'key:src-1', ok: false, title: 'GitHub has no token', sourceId: 'src-1' },
  { id: 'replies', ok: true, title: 'Replies get through' },
]

it('shows what fails, leaving "no sources" to the first-run steps', () => {
  expect(failingChecks(checks, true).map(check => check.id)).toEqual(['model', 'key:src-1'])
  expect(failingChecks(checks, false).map(check => check.id)).toEqual(['model', 'sources', 'key:src-1'])
})

it('sends each fix to the page that fixes it', () => {
  expect(fixRoute({ id: "key:src-1", ok: false, title: "x" })).toEqual({ route: { page: 'sources' }, label: 'Open Sources' })
  expect(fixRoute({ id: "model", ok: false, title: "x" })).toBeUndefined()
})
