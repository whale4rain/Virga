import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { DeskWorkView } from '@virga/client/desk'
import { deskDock } from '@virga/client/desk'
import { Signal } from '../ui/Signal'
import type { DeskRoute } from './model'
import { signalOf, stageLabel } from './model'

const JUMP_EVENT = 'virga-jump'

/** Open Jump from a menu or a button. */
export function openJump(): void {
  window.dispatchEvent(new Event(JUMP_EVENT))
}

/** The shortcut as this computer writes it. */
export function jumpKeys(): string {
  return /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'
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
]

/**
 * What a query finds: Works in the order of All work (your turn first, then
 * Virga's, then others', then the latest done), then the How I work pages.
 * Every word of the query must appear in the title or its hint.
 */
export function jumpTargets(works: readonly DeskWorkView[], query: string): JumpTarget[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const all: JumpTarget[] = [
    ...deskDock(works, { doneLimit: 20 }).flatMap(group => group.works.map((view): JumpTarget => ({
      id: view.work.id, title: view.work.title, hint: stageLabel(view), route: { page: 'work', workId: view.work.id }, view,
    }))),
    ...PAGES,
  ]
  if (words.length === 0) return all.slice(0, 12)
  return all.filter(target => {
    const text = `${target.title} ${target.hint}`.toLowerCase()
    return words.every(word => text.includes(word))
  }).slice(0, 12)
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
  const [at, setAt] = useState(0)
  const found = useMemo(() => jumpTargets(works, query), [works, query])

  useEffect(() => {
    const toggle = () => {
      const node = dialog.current
      if (!node) return
      if (node.open) { node.close(); return }
      setQuery('')
      setAt(0)
      node.showModal?.()
      field.current?.focus()
    }
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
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

  const active = found[at]
  return (
    <dialog ref={dialog} className="d-jump d-tokens" aria-label="Jump to a work or page"
      onClick={event => { if (event.target === dialog.current) dialog.current.close() }}>
      <input ref={field} className="d-jump-field" role="combobox" aria-expanded="true" aria-controls="d-jump-list" aria-autocomplete="list"
        aria-activedescendant={active ? `d-jump-${active.id}` : undefined} aria-label="Jump to"
        placeholder="Jump to a work or page" value={query}
        onChange={event => { setQuery(event.target.value); setAt(0) }} onKeyDown={onKey} />
      <ul id="d-jump-list" className="d-jump-list" role="listbox" aria-label="Matches">
        {found.map((target, index) => (
          <li key={target.id} id={`d-jump-${target.id}`} role="option" aria-selected={index === at}
            className={`d-jump-item${index === at ? ' active' : ''}`}
            onMouseMove={() => setAt(index)} onClick={() => choose(target)}>
            <span className="d-jump-title">{target.title}</span>
            <span className="d-jump-hint">{target.hint}</span>
            {target.view && signalOf(target.view) !== 'idle' && <span aria-hidden><Signal kind={signalOf(target.view)} label={target.hint} /></span>}
          </li>
        ))}
        {found.length === 0 && <li className="d-jump-none" role="presentation">Nothing called that. Ask Virga in the conversation instead.</li>}
      </ul>
    </dialog>
  )
}
