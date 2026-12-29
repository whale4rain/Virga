import { expect, it } from 'vitest'
import { workMarker } from '@virga/desk'
import { workTools } from '../src/index.js'

it('keeps a Desk Work thread\'s reports unread by the coordinator, and only those', () => {
  const tools = workTools(() => { throw new Error('the Desk is not needed here') })
  const brief = `${workMarker('w1')} Fix the typo`
  expect(tools.quietReports({ kind: 'desk' }, { goal: brief })).toBe('unread')
  expect(tools.quietReports({ kind: 'desk' }, { goal: 'Look into the flaky test' })).toBe(false)
  expect(tools.quietReports({ kind: 'coding' }, { goal: brief })).toBe(false)
})
