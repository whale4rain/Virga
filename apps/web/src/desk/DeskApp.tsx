import { Jump } from './Jump'
import { ArrowLeft, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import type { DeskSnapshot, DeskWorkView } from '@virga/client/desk'
import { api, ApiError } from '../lib/api'
import { useHost } from '../lib/host'
import { useTheme } from '../lib/theme'
import { useConversation, type Conversation as ConversationFeed } from '../lib/conversation'
import { deskHash, needsYou, PAGE_TITLE, rowLine, widePage, type DeskRoute } from './model'
import { Conversation } from './Conversation'
import { TitleBar } from './TitleBar'
import { WorkList } from './WorkList'
import { WorkView } from './WorkView'
import { DeskForecast } from './DeskForecast'
import { DeskSources } from './DeskSources'
import { DeskRules } from './DeskRules'
import { DeskPeople } from './DeskPeople'
import { DeskUsage } from './DeskUsage'
import { notifyNew, setTabIcon, titleWithCount } from '../lib/notify'
import { chooseDesk, chosenDesk } from './choice'

/** How often the Desk is read again while the page is open, besides each change its stream announces. */
export const DESK_POLL_MS = 30_000

export interface DeskData {
  snapshot: DeskSnapshot
  works: DeskWorkView[]
  /** Read everything again now, after an action. */
  reload: () => Promise<void>
  go: (route: DeskRoute) => void
  now: number
  /** The Desk's conversation, followed live; a shared Desk has none. */
  conversation: ConversationFeed
  /** When the Desk last said its usage changed; Usage reads again on it. */
  usageAt: number
}

/** A page the Desk shows before it has read anything: a title, a line and one way on. */
function Standalone({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="desk">
      <div className="d-standalone">
        <h1 className="d-greeting">{title}</h1>
        {children}
      </div>
    </div>
  )
}

/** The panel (desk.md, "Frame"): All work, one Work, or a How I work page, with Back and Close. */
function Panel({ route, data }: { route: DeskRoute; data: DeskData }) {
  const ref = useRef<HTMLElement>(null)
  const work = route.workId ? data.works.find(view => view.work.id === route.workId) : undefined
  const heading = route.page === 'work' && route.workId ? (work?.work.title ?? 'Work') : PAGE_TITLE[route.page]
  // Move focus to the panel when what it shows changes, so keyboard and screen reader users follow.
  useEffect(() => { ref.current?.focus({ preventScroll: true }) }, [route.page, route.workId])
  const body = route.page === 'work'
    ? (route.workId ? <WorkView key={route.workId} data={data} workId={route.workId} /> : <WorkList key={data.snapshot.desk.id} deskId={data.snapshot.desk.id} works={data.works} now={data.now} running={data.conversation.state?.running} />)
    : route.page === 'forecast' ? <DeskForecast data={data} />
    : route.page === 'sources' ? <DeskSources data={data} startAdding={route.adding === true} />
    : route.page === 'people' ? <DeskPeople data={data} />
    : route.page === 'usage' ? <DeskUsage data={data} usageAt={data.usageAt} />
    : <DeskRules data={data} />
  // On a phone the panel is a sheet: pulling its head down past a short way closes it.
  const pull = useRef<{ y: number; id: number } | undefined>(undefined)
  const [drag, setDrag] = useState(0)
  const sheet = () => window.matchMedia('(max-width: 760px)').matches
  const onDown = (event: PointerEvent<HTMLElement>) => {
    if (!sheet() || event.pointerType === 'mouse' || (event.target instanceof HTMLElement && event.target.closest('a, button'))) return
    pull.current = { y: event.clientY, id: event.pointerId }
  }
  const onMove = (event: PointerEvent<HTMLElement>) => {
    if (pull.current?.id === event.pointerId) setDrag(Math.max(0, event.clientY - pull.current.y))
  }
  const onUp = (event: PointerEvent<HTMLElement>) => {
    if (pull.current?.id !== event.pointerId) return
    const far = event.clientY - pull.current.y > 90
    pull.current = undefined
    setDrag(0)
    if (far) data.go({ page: 'today' })
  }
  // A gesture the browser took over never closes the sheet.
  const onCancel = () => { pull.current = undefined; setDrag(0) }
  return (
    <aside ref={ref} tabIndex={-1} className={`d-panel${widePage(route.page) ? ' wide' : ''}${pull.current ? ' dragging' : ''}`} aria-label={heading}
      style={drag ? { transform: `translateY(${drag}px)` } : undefined}>
      <div className="d-sheet-grip" aria-hidden onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onCancel} />
      <header className="d-panel-head" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onCancel}>
        {route.page === 'work' && route.workId
          ? <a className="d-btn quiet" href={deskHash({ page: 'work' })}><ArrowLeft size={16} aria-hidden />All work</a>
          : <h2 className="d-panel-title">{heading}</h2>}
        <span className="grow" />
        <a className="d-btn quiet icon" href={deskHash({ page: 'today' })} aria-label="Close" title="Close (Esc)"><X size={16} aria-hidden /></a>
      </header>
      <div className="d-panel-body">{body}</div>
    </aside>
  )
}

/**
 * The Desk screen (docs/design/desk.md): the conversation with tnega as home,
 * and the panel beside it for work and How I work. It reads the Desk API
 * every few seconds while open.
 */
export function DeskApp({ route }: { route: DeskRoute }) {
  const theme = useTheme()
  const host = useHost()
  const [snapshot, setSnapshot] = useState<DeskSnapshot | undefined>()
  const [works, setWorks] = useState<DeskWorkView[]>([])
  const [error, setError] = useState<string | undefined>()
  const [signedOut, setSignedOut] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [usageAt, setUsageAt] = useState(0)
  const live = useRef(true)

  const reload = useCallback(async (): Promise<void> => {
    try {
      const [desk, list] = await Promise.all([api.desk(), api.deskWorks()])
      if (!live.current) return
      setSnapshot(desk)
      setSignedOut(false)
      setWorks(list.works)
      setNow(Date.now())
      setError(undefined)
    } catch (caught) {
      if (!live.current) return
      // A shared Desk that is no longer shared: back to the person's own.
      if (caught instanceof ApiError && caught.status === 404 && chosenDesk()) {
        chooseDesk(undefined)
        return await reload()
      }
      setSignedOut(caught instanceof ApiError && caught.status === 401)
      setError(caught instanceof ApiError && caught.status === 404 ? 'There is no Desk for this account on this server.'
        : caught instanceof ApiError && caught.status === 401 ? 'You are signed out. Sign in on the server\'s page, then come back here.'
        : caught instanceof Error ? caught.message : String(caught))
    }
  }, [])

  useEffect(() => {
    live.current = true
    if (!host.desk) return () => { live.current = false }
    void reload()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void reload()
    }, DESK_POLL_MS)
    // Read again when the Desk says something changed; changes that come together are read once.
    const following = new AbortController()
    let pending: ReturnType<typeof setTimeout> | undefined
    let first = true
    void api.deskChanges(change => {
      if (first) { first = false; return }
      // Usage moves every minute while a Work runs: only Usage reads it again, not the whole Desk.
      if (change.areas?.includes('usage')) setUsageAt(Date.now())
      if (change.areas && change.areas.length > 0 && change.areas.every(area => area === 'usage')) return
      if (pending) return
      pending = setTimeout(() => { pending = undefined; void reload() }, 250)
    }, following.signal).catch(() => { void reload() })
    return () => {
      live.current = false
      clearInterval(timer)
      following.abort()
      if (pending) clearTimeout(pending)
    }
  }, [host.desk, reload])

  const go = useCallback((next: DeskRoute) => {
    location.hash = deskHash(next)
  }, [])

  const conversation = useConversation(snapshot?.desk.workspace ?? '', snapshot?.desk.id ?? '', Boolean(snapshot) && snapshot?.role !== 'member')
  const panelOpen = route.page !== 'today'
  // Escape closes the panel, unless a menu, dialog or field handled it first.
  useEffect(() => {
    if (!panelOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('dialog[open]')) return
      // Escape in a field keeps what was typed there; it never closes the page under it.
      const target = event.target
      if (target instanceof HTMLElement && (target.closest('input, textarea, select, [contenteditable="true"]'))) return
      go({ page: 'today' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [panelOpen, go])

  // When the panel closes, give focus back to the composer, so it is not lost on the page.
  const wasOpen = useRef(panelOpen)
  useEffect(() => {
    if (wasOpen.current && !panelOpen) document.getElementById('desk-ask')?.focus({ preventScroll: true })
    wasOpen.current = panelOpen
  }, [panelOpen])

  // Away from the screen (desk.md): the tab's title and icon count what needs you, and the browser
  // tells you about what newly does, when you turned that on.
  const needing = works.filter(needsYou)
  useEffect(() => {
    const work = route.workId ? works.find(view => view.work.id === route.workId) : undefined
    const title = work ? `${work.work.title} · Virga` : route.page === 'today' ? 'Virga' : `${PAGE_TITLE[route.page]} · Virga`
    document.title = titleWithCount(title, needing.length)
    setTabIcon(needing.length)
    // The icon takes the theme's colours, so draw it again when the theme or the system's changes.
    const dark = window.matchMedia?.('(prefers-color-scheme: dark)')
    const redraw = () => requestAnimationFrame(() => setTabIcon(needing.length))
    redraw()
    dark?.addEventListener('change', redraw)
    return () => dark?.removeEventListener('change', redraw)
  }, [route.page, route.workId, works, needing.length, theme])
  const told = useRef<{ seen: Set<string>; first: boolean }>({ seen: new Set(), first: true })
  const needKey = needing.map(view => `${view.work.id}:${view.work.ask?.at ?? view.stage}`).join(',')
  useEffect(() => {
    if (!snapshot) return
    const items = works.filter(needsYou).map(view => ({
      id: `${view.work.id}:${view.work.ask?.at ?? view.stage}`,
      workId: view.work.id,
      title: view.work.ask ? `${view.work.title} asks you` : `${view.work.title} needs you`,
      body: rowLine(view),
      hash: deskHash({ page: 'work', workId: view.work.id }),
    }))
    void notifyNew(items, told.current.seen, told.current.first)
    told.current.first = false
    // Read again only when what needs you changes.
  }, [needKey, snapshot === undefined])

  if (!host.desk) {
    // A server with sign-in hides the Desk from someone signed out: ask them to sign in.
    return host.signIn
      ? (
        <Standalone title="Sign in to open your Desk">
          <p className="d-hello-line">Virga runs on this tnega server. Sign in there, then come back to this page.</p>
          <p><a className="d-btn primary" href="/">Sign in</a></p>
        </Standalone>
      )
      : (
        <Standalone title="Virga is not on this server">
          <p className="d-hello-line">Virga runs on a tnega server started with <span className="d-mono">virga server start</span>, for people signed in to it.</p>
          <p><a className="d-btn primary" href="/">Go to tnega</a></p>
        </Standalone>
      )
  }

  if (!snapshot) {
    if (error) {
      return (
        <Standalone title={signedOut ? 'You are signed out' : 'Virga did not answer'}>
          <p className="d-hello-line">{error}</p>
          <p>{signedOut ? <a className="d-btn primary" href="/">Sign in</a> : <button type="button" className="d-btn primary" onClick={() => void reload()}>Try again</button>}</p>
        </Standalone>
      )
    }
    return (
      <div className="desk">
        <div className="d-standalone" role="status"><span className="d-skeleton w40" /><span className="d-skeleton w60" /><span className="visually-hidden">Reading your Desk</span></div>
      </div>
    )
  }

  const data: DeskData = { snapshot, works, reload, go, now, conversation, usageAt }
  const openWork = route.page === 'work' && route.workId ? works.find(view => view.work.id === route.workId) : undefined

  return (
    <div className={`desk${panelOpen ? ' panel-open' : ''}`}>
      <TitleBar data={data} route={route} theme={theme} yourTurn={works.filter(needsYou).length} onSwitchDesk={() => void reload()} />
      {error && <div className="d-offline" role="status">Lost touch with the server. Trying again… <span className="d-meta">{error}</span></div>}
      <div className="d-body">
        <Conversation data={data} openWork={openWork ? { id: openWork.work.id, title: openWork.work.title, resumes: openWork.work.ended !== undefined && openWork.work.ended.outcome !== 'stopped' } : undefined} />
        {panelOpen && <Panel route={route} data={data} />}
      </div>
      <Jump works={works} go={go} />
    </div>
  )
}
