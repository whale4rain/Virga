import { EventEmitter } from 'node:events'
import { expect, it } from 'vitest'
import type { DeskChange } from '@virga/desk'
import { DeskStreams } from '../src/stream.js'

/** A response that records what was written to it. */
function response() {
  const emitter = new EventEmitter()
  const written: string[] = []
  let ended = false
  const res = {
    destroyed: false,
    emit: (event: string) => emitter.emit(event),
    on: (event: 'close', listener: () => void) => emitter.on(event, listener),
    writeHead: () => undefined,
    write: (chunk: string) => { written.push(chunk); return true },
    end: () => { ended = true; res.destroyed = true; emitter.emit('close') },
  }
  const frames = () => written.filter(chunk => chunk.startsWith('event: desk')).map(chunk => JSON.parse(chunk.split('data: ')[1] ?? '{}') as unknown)
  return { res, frames, ended: () => ended }
}

function fakeDesk() {
  const revisions = new Map<string, number>()
  const listeners = new Set<(change: DeskChange) => void>()
  return {
    revisions,
    emit: (change: DeskChange) => { for (const listener of listeners) listener(change) },
    service: {
      revision: async (deskId: string) => revisions.get(deskId) ?? 0,
      watch: (listener: (change: DeskChange) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    },
    listeners,
  }
}

const wait = (ms: number) => new Promise(done => setTimeout(done, ms))

it('sends a write made on another server once polling finds the new revision, without areas', async () => {
  const desk = fakeDesk()
  desk.revisions.set('d1', 4)
  const streams = new DeskStreams(desk.service, 10)
  const one = response()
  await streams.open('d1', one.res)
  expect(one.frames()).toEqual([{ revision: 4 }])
  desk.revisions.set('d1', 6)
  await wait(40)
  expect(one.frames()).toEqual([{ revision: 4 }, { revision: 6 }])
  // A local change already sent by polling is not sent twice.
  desk.emit({ deskId: 'd1', revision: 6, areas: ['works'] })
  expect(one.frames()).toHaveLength(2)
  desk.emit({ deskId: 'd1', revision: 7, areas: ['works'] })
  expect(one.frames().at(-1)).toEqual({ revision: 7, areas: ['works'] })
  streams.close()
})

it('stops polling a Desk when its last screen goes, and ends every stream on close', async () => {
  const desk = fakeDesk()
  const streams = new DeskStreams(desk.service, 10)
  const a = response()
  const b = response()
  await streams.open('d1', a.res)
  await streams.open('d2', b.res)
  expect(streams.size).toBe(2)
  a.res.emit('close')
  expect(streams.size).toBe(1)
  streams.close()
  expect(b.ended()).toBe(true)
  expect(streams.size).toBe(0)
  expect(desk.listeners.size).toBe(0)
})

it('does not keep a client that hung up before its stream opened', async () => {
  const desk = fakeDesk()
  let release: () => void = () => undefined
  const slow = { ...desk.service, revision: () => new Promise<number>(done => { release = () => done(2) }) }
  const streams = new DeskStreams(slow, 10)
  const gone = response()
  const opening = streams.open('d1', gone.res)
  gone.res.destroyed = true
  gone.res.emit('close')
  release()
  await opening
  expect(streams.size).toBe(0)
  const late = response()
  late.res.destroyed = true
  await streams.open('d1', late.res)
  expect(streams.size).toBe(0)
  streams.close()
})
