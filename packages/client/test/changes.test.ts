import { expect, it } from 'vitest'
import { createDeskClient, type DeskChange } from '../src/index.js'

function sse(chunks: string[]): Response {
  const encoder = new TextEncoder()
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  }), { headers: { 'content-type': 'text/event-stream' } })
}

it('reads change frames split across chunks, skips other lines, and reconnects when the stream drops', async () => {
  const seen: DeskChange[] = []
  const asked: Array<string | null> = []
  const abort = new AbortController()
  let calls = 0
  const client = createDeskClient({
    deskId: () => 'shared-1',
    fetch: async (_url, init) => {
      asked.push(new Headers(init?.headers).get('x-virga-desk'))
      calls += 1
      if (calls === 1) return sse(['retry: 2000\n\nevent: desk\ndata: {"revision":3}\n\n: ping\n\nevent: de', 'sk\ndata: {"revision":4,"areas":["works","nope"]}\n\n'])
      abort.abort()
      return sse(['event: desk\ndata: {"revision":5}\n\n'])
    },
  })
  await client.deskChanges(change => seen.push(change), abort.signal, 1)
  expect(seen.slice(0, 2)).toEqual([{ revision: 3 }, { revision: 4, areas: ['works'] }])
  expect(calls).toBe(2)
  expect(asked).toEqual(['shared-1', 'shared-1'])
})

it('gives up when signed out instead of retrying', async () => {
  const client = createDeskClient({ fetch: async () => new Response(JSON.stringify({ error: 'sign in' }), { status: 401 }) })
  await expect(client.deskChanges(() => undefined, new AbortController().signal, 1)).rejects.toMatchObject({ status: 401 })
})
