import { expect, it } from 'vitest'
import type { DeskWorkView } from '@virga/client/desk'
import { jumpTargets } from './Jump'

function view(id: string, title: string, group: DeskWorkView['group'], stage: DeskWorkView['stage']): DeskWorkView {
  return {
    stage, group, follows: [], topics: [],
    work: {
      id, title, createdAt: 1, inputs: [],
      mandate: { askedBy: { sourceId: 's', actor: { id: 'a', bot: false } }, topicId: 't', strength: 'explicit', scope: '', rules: [], policyVersion: 1 },
      origin: { signalId: 'g', topicId: 't' },
    },
  }
}

const works = [
  view('w1', 'Upgrade staging Postgres', 'tnega', 'tnega.working'),
  view('w2', 'Renew the staging certificate', 'you', 'you.answer'),
  view('w3', 'Bump Playwright', 'done', 'ended'),
]

it('lists your turn first, then the rest, then the pages', () => {
  expect(jumpTargets(works, '').map(target => target.title)).toEqual([
    'Renew the staging certificate', 'Upgrade staging Postgres', 'Bump Playwright', 'All work', 'Sources', 'Rules', 'Forecast', 'People', 'Usage',
  ])
})

it('finds by every word, in titles and hints, and opens the Work', () => {
  const found = jumpTargets(works, 'staging cert')
  expect(found.map(target => target.title)).toEqual(['Renew the staging certificate'])
  expect(found[0]?.route).toEqual({ page: 'work', workId: 'w2' })
  expect(jumpTargets(works, 'who may').map(target => target.title)).toEqual(['Rules'])
  expect(jumpTargets(works, 'nothing like this')).toEqual([])
})

it('keeps a matching page when many Works match too', () => {
  const many = Array.from({ length: 20 }, (_, index) => view(`m${index}`, `Rules check ${index}`, 'done', 'ended'))
  const found = jumpTargets(many, 'rules')
  expect(found).toHaveLength(12)
  expect(found.at(-1)?.title).toBe('Rules')
})
