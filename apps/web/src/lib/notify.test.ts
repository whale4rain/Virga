// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { badgeIcon, notifyNew, notifyState, titleWithCount } from './notify'

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })

it('counts what needs you in the tab title and puts a bead on the icon', () => {
  expect(titleWithCount('Virga', 0)).toBe('Virga')
  expect(titleWithCount('Virga', 2)).toBe('(2) Virga')
  const colours = { paper: '#fff', ink: '#000', rust: '#a00' }
  expect(decodeURIComponent(badgeIcon(1, colours))).toContain('<circle')
  expect(decodeURIComponent(badgeIcon(0, colours))).not.toContain('<circle')
})

it('tells the browser only about what is new, only when turned on, and never on the first reading', async () => {
  const shown: string[] = []
  class FakeNotification {
    static permission = 'granted'
    onclick: (() => void) | null = null
    constructor(title: string) { shown.push(title) }
    close() { return undefined }
  }
  vi.stubGlobal('Notification', FakeNotification)
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  const seen = new Set<string>()
  const first = [{ id: 'a', workId: 'a', title: 'A needs you', body: 'x', hash: '#desk/work/a' }]
  expect(notifyState()).toBe('off')
  localStorage.setItem('virga.notify', 'on')
  await notifyNew(first, seen, true)
  expect(shown).toEqual([])
  await notifyNew([...first, { id: 'b', workId: 'b', title: 'B asks you', body: 'y', hash: '#desk/work/b' }], seen, false)
  expect(shown).toEqual(['B asks you'])
  await notifyNew([...first, { id: 'b', workId: 'b', title: 'B asks you', body: 'y', hash: '#desk/work/b' }], seen, false)
  expect(shown).toEqual(['B asks you'])
})

it('tells again about a Work that needs you a second time', async () => {
  const shown: string[] = []
  class FakeNotification {
    static permission = 'granted'
    onclick: (() => void) | null = null
    constructor(title: string) { shown.push(title) }
    close() { return undefined }
  }
  vi.stubGlobal('Notification', FakeNotification)
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  localStorage.setItem('virga.notify', 'on')
  const seen = new Set<string>()
  const failed = { id: 'w:you.failed', workId: 'w', title: 'W needs you', body: 'x', hash: '#desk/work/w' }
  await notifyNew([], seen, true)
  await notifyNew([failed], seen, false)
  await notifyNew([], seen, false)
  await notifyNew([failed], seen, false)
  expect(shown).toEqual(['W needs you', 'W needs you'])
})

it('reads the server\'s URL-safe push key as bytes', async () => {
  const { keyBytes } = await import('./notify')
  expect([...keyBytes('AQID_-8')]).toEqual([1, 2, 3, 255, 239])
})

it('says why pushes could not be set up, and still turns notifications on', async () => {
  const { ApiError } = await import('./api')
  const { pushProblem, pushing, turnNotifications } = await import('./notify')
  class FakeNotification { static permission = 'granted' }
  vi.stubGlobal('Notification', FakeNotification)
  const subscription = { options: { applicationServerKey: null }, toJSON: () => ({ endpoint: 'https://push.example/1' }), unsubscribe: async () => true }
  const registration = { pushManager: { getSubscription: async () => null, subscribe: async () => subscription } }
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => registration, ready: Promise.resolve(registration) } })
  const push = {
    deskPushKey: async () => ({ publicKey: 'AQID' }),
    deskAddPushDevice: async () => { throw new ApiError(400, 'That is not a browser push service') },
    deskRemovePushDevice: async () => ({ ok: true }),
  }
  let joined: () => void = () => undefined
  const pushed = new Promise<void>(resolve => { joined = resolve })
  await expect(turnNotifications(true, push, () => joined())).resolves.toBe('on')
  await pushed
  expect(pushing()).toBe(false)
  expect(pushProblem()).toBe('pushes could not be set up: That is not a browser push service. You are still told while this tab is open')
  Reflect.deleteProperty(navigator, 'serviceWorker')
})

it('says push setup is slow after 15 s, and clears it once the browser answers', async () => {
  vi.useFakeTimers()
  const { pushProblem, pushing, turnNotifications } = await import('./notify')
  class FakeNotification { static permission = 'granted' }
  vi.stubGlobal('Notification', FakeNotification)
  let answer: (value: unknown) => void = () => undefined
  const subscription = { options: { applicationServerKey: null }, toJSON: () => ({ endpoint: 'https://push.example/1' }), unsubscribe: async () => true }
  const registration = { pushManager: { getSubscription: async () => null, subscribe: () => new Promise(resolve => { answer = () => resolve(subscription) }) } }
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => registration, ready: Promise.resolve(registration) } })
  const push = { deskPushKey: async () => ({ publicKey: 'AQID' }), deskAddPushDevice: async () => ({ id: 'dev-1' }), deskRemovePushDevice: async () => ({ ok: true }) }
  const heard: Array<string | undefined> = []
  await expect(turnNotifications(true, push, () => heard.push(pushProblem()))).resolves.toBe('on')
  await vi.advanceTimersByTimeAsync(15_000)
  expect(heard[0]).toMatch(/did not answer in time/)
  answer(subscription)
  await vi.advanceTimersByTimeAsync(10)
  expect(pushing()).toBe(true)
  expect(heard.at(-1)).toBeUndefined()
  vi.useRealTimers()
  Reflect.deleteProperty(navigator, 'serviceWorker')
})
