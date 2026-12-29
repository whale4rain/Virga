import { expect, it } from 'vitest'
import { DEFAULT_THREAD_LIMITS } from '@tnega/thread'
import { extensionMaxChildren } from '@tnega/project-host'
import { MAX_SLOTS } from '@virga/policy'
import { deskThreadLimit } from '../src/capability.js'

it("lets a Desk's Project run as many Works as its largest Policy allows, and leaves other Projects alone", () => {
  const record = (kind?: string) => ({ id: 'p', name: 'P', ...(kind ? { kind } : {}), coordinatorId: 'c', createdAt: 0, updatedAt: 0 })
  expect(extensionMaxChildren(undefined, [deskThreadLimit], record('desk'))).toBe(MAX_SLOTS + 1)
  expect(MAX_SLOTS + 1).toBeGreaterThan(DEFAULT_THREAD_LIMITS.maxChildren)
  expect(extensionMaxChildren(undefined, [deskThreadLimit], record())).toBeUndefined()
})
