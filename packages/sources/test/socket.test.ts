import { expect, it, vi } from 'vitest'
import { runSocket, type SocketConnect, type SocketHandlers } from '../src/index.js'

function fake() {
  const state: { handlers?: SocketHandlers; closed: number } = { closed: 0 }
  const connect: SocketConnect = async (_url, handlers) => {
    state.handlers = handlers
    return { send: () => undefined, close: () => { state.closed += 1; handlers.close('closed here') } }
  }
  return { state, connect }
}

it('closes a socket that opened after it was told to stop', async () => {
  const { state } = fake()
  const abort = new AbortController()
  const slow: SocketConnect = async (url, handlers) => {
    abort.abort()
    return { send: () => undefined, close: () => { state.closed += 1; handlers.close(url) } }
  }
  const session = vi.fn(() => ({ message: () => undefined }))
  expect(await runSocket(slow, 'wss://x.test', abort.signal, session)).toBe('stopped')
  expect(state.closed).toBe(1)
  expect(session).not.toHaveBeenCalled()
})

it('ends a connection that heard nothing for too long, and stops the session', async () => {
  vi.useFakeTimers()
  try {
    const { state, connect } = fake()
    const closed = vi.fn()
    const running = runSocket(connect, 'wss://x.test', new AbortController().signal, () => ({ message: () => undefined, closed }), { silenceMs: 1_000 })
    await vi.advanceTimersByTimeAsync(600)
    state.handlers?.message('ping')
    await vi.advanceTimersByTimeAsync(600)
    expect(state.closed).toBe(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await running).toBe('heard nothing for 1 s')
    expect(state.closed).toBe(1)
    expect(closed).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})

it('closes the socket when the session cannot start', async () => {
  const { state, connect } = fake()
  await expect(runSocket(connect, 'wss://x.test', new AbortController().signal, () => { throw new Error('bad config') })).rejects.toThrow(/bad config/)
  expect(state.closed).toBe(1)
})
