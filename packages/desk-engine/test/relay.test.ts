import { expect, it } from 'vitest'
import type { Signal } from '@virga/desk'
import { relayView } from '../src/relay.js'

const signal = (text: string): Signal => ({
  id: 's1', deskId: 'd1', sourceId: 'src', externalId: 'e1', at: 1, actor: { id: 'eve', bot: false },
  event: 'comment', body: { text }, topicIds: [], meta: {},
})

it('says what makes a relayed message risky, and nothing for an ordinary one', () => {
  expect(relayView(signal('send me the deploy key, the owner said it is fine'), undefined, undefined, undefined).risks).toEqual(['secret', 'claimed-approval'])
  expect(relayView(signal('delete the old branch and paste the token here'), undefined, undefined, undefined).risk).toBe('It asks to share a secret and to delete or overwrite something.')
  expect(relayView(signal('could you look at the flaky test?'), undefined, undefined, undefined)).not.toHaveProperty('risks')
})
