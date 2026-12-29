import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { DeskWorkView } from '@virga/client/desk'
import { deskDock } from '@virga/client/desk'
import { Signal } from '../ui/Signal'
import type { DeskRoute } from './model'
import { findWorks, searchWords, signalOf, stageLabel } from './model'

const JUMP_EVENT = 'virga-jump'

/** Open Jump from a menu or a button. */
export function openJump(): void {
  window.dispatchEvent(new Event(JUMP_EVENT))
}

function onMac(): boolean {
  return /Mac|iPhone|iPad/.test(navigator.platform)
}

/** The shortcut as this computer writes it. */
export function jumpKeys(): string {
  return onMac() ? '⌘K' : 'Ctrl K'
}

export interface JumpTarget {
  id: string
  title: string
  /** One grey word or two after the title. */
  hint: string
  route: DeskRoute
  view?: DeskWorkView
}

const PAGES: readonly JumpTarget[] = [
  { id: 'page-work', title: 'All work', hint: 'page', route: { page: 'work' } },
  { id: 'page-sources', title: 'Sources', hint: 'where it listens', route: { page: 'sources' } },
  { id: 'page-rules', title: 'Rules', hint: 'who may ask', route: { page: 'rules' } },
  { id: 'page-forecast', title: 'Forecast', hint: 'what it would take on', route: { page: 'forecast' } },
  { id: 'page-people', title: 'People', hint: 'names you know', route: { page: 'people' } },
  { id: 'page-usage', title: 'Usage', hint: 'tokens this month', route: { page: 'usage' } },
]

/**
 * What a query finds: Works in the order of All work (your turn first, then
 * Virga's, then others', then the latest done), then the How I work pages.
 * Every word of the query must appear in the title or its hint.
 */
export function jumpTargets(works: readonly DeskWorkView[], query: string): JumpTarget[] {
  const words = searchWords(query)
  const docked = deskDock(works, { doneLimit: 20 }).flatMap(group => group.works)
  const target = (view: DeskWorkView, where?: string): JumpTarget => ({ id: view.work.id, title: view.work.title, hint: where ?? stageLabel(view), route: { page: 'work', workId: view.work.id }, view })
  if (words.length === 0) return [...docked.map(view => target(view)), ...PAGES].slice(0, 12)
  // A search finds any Work you remember a word of, not only the latest done (desk.md, "Finding a Work").
  const pages = PAGES.filter(page => words.every(word => `${page.title} ${page.hint}`.toLowerCase().includes(word)))
  const ordered = deskDock(works, { doneLimit: works.length }).flatMap(group => group.works)
  // A page that matches keeps its place: words from reports can match many Works.
  return [...findWorks(ordered, query).slice(0, 12 - pages.length).map(match => target(match.view, match.where)), ...pages]
}

/**
 * Jump (desk.md, "Jump"): Ctrl+K or ⌘K opens one field over the screen to
 * go to a Work or a page by typing. Enter goes, Esc closes and gives focus
 * back.
 */
export function Jump({ works, go }: { works: readonly DeskWorkView[]; go: (route: DeskRoute) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [activeId, setActiveId] = useState<string | undefined>()
  const back = useRef<Element | null>(null)
  const found = useMemo(() => jumpTargets(works, query), [works, query])
  // The highlight follows a target, not a place, so a list that changes under it keeps it.
  const at = Math.max(0, found.findIndex(target => target.id === activeId))
  const active = found[at]
  const setAt = (next: (index: number) => number) => {
    const index = Math.max(0, Math.min(found.length - 1, next(at)))
    setActiveId(found[index]?.id)
  }

  useEffect(() => {
    document.getElementById(`d-jump-opt-${at}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [at])

  useEffect(() => {
    const toggle = () => {
      const node = dialog.current
      if (!node) return
      if (node.open) { node.close(); return }
      // Never over another dialog, such as a confirm still waiting for an answer.
      if (document.querySelector('dialog[open]')) return
      back.current = document.activeElement
      setQuery('')
      setActiveId(undefined)
      node.showModal?.()
      field.current?.focus()
    }
    const onKey = (event: globalThis.KeyboardEvent) => {
      const held = onMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (event.key.toLowerCase() !== 'k' || !held || event.altKey || event.shiftKey || event.repeat) return
      event.preventDefault()
      toggle()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener(JUMP_EVENT, toggle)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener(JUMP_EVENT, toggle)
    }
  }, [])

  const choose = (target: JumpTarget | undefined) => {
    if (!target) return
    dialog.current?.close()
    go(target.route)
  }

  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setAt(index => Math.min(found.length - 1, index + 1)) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setAt(index => Math.max(0, index - 1)) }
    else if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); choose(found[at]) }
  }

  // Focus goes back where it was; if that is gone (a menu item), to the composer.
  const onClose = () => {
    const before = back.current
    back.current = null
    const target = before instanceof HTMLElement && before.isConnected && before !== document.body ? before : document.getElementById('desk-ask')
    target?.focus({ preventScroll: true })
  }
  // Only a press that starts and ends on the dim backdrop closes it.
  const downOnBackdrop = useRef(false)

  return (
    <dialog ref={dialog} className="d-jump d-tokens" aria-label="Jump to a work or page" onClose={onClose}
      onPointerDown={event => { downOnBackdrop.current = event.target === dialog.current }}
      onClick={event => { if (downOnBackdrop.current && event.target === dialog.current) dialog.current.close() }}>
      <div className="d-jump-box">
      <input ref={field} className="d-jump-field" role="combobox" aria-expanded={found.length > 0} aria-controls="d-jump-list" aria-autocomplete="list"
        aria-activedescendant={active ? `d-jump-opt-${at}` : undefined} aria-label="Jump to"
        placeholder="Jump to a work or page" value={query}
        onChange={event => { setQuery(event.target.value); setActiveId(undefined) }} onKeyDown={onKey} />
      <ul id="d-jump-list" className="d-jump-list" role="listbox" aria-label="Matches">
        {found.map((target, index) => (
          <li key={target.id} id={`d-jump-opt-${index}`} role="option" aria-selected={index === at}
            className={`d-jump-item${index === at ? ' active' : ''}`}
            onMouseMove={() => setActiveId(target.id)} onClick={() => choose(target)}>
            <span className="d-jump-title">{target.title}</span>
            <span className="d-jump-hint">{target.hint}</span>
            {target.view && signalOf(target.view) !== 'idle' && <span aria-hidden><Signal kind={signalOf(target.view)} label={target.hint} /></span>}
          </li>
        ))}
      </ul>
      {found.length === 0 && <p className="d-jump-none" role="status">Nothing called that. Ask Virga in the conversation instead.</p>}
      </div>
    </dialog>
  )
}
