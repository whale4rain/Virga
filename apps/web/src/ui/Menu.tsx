import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

export type MenuEntry =
  | { kind: 'item'; label: string; onSelect: () => void; hint?: string; danger?: boolean }
  | { kind: 'radio'; label: string; checked: boolean; onSelect: () => void }
  | { kind: 'head'; label: string }
  | { kind: 'separator' }

/**
 * A button that opens a floating menu (raised, soft shadow, no outline).
 * Arrow keys move, Enter or Space picks, Escape and a click outside close it
 * and give focus back to the button.
 */
export function Menu({ label, button, entries, align = 'end', className = 'd-btn quiet' }: {
  /** The button's accessible name. */
  label: string
  /** What the button shows. */
  button: ReactNode
  entries: readonly MenuEntry[]
  align?: 'start' | 'end'
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const items = (): HTMLElement[] => [...(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])]

  useEffect(() => {
    if (!open) return
    items()[0]?.focus()
    const onDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && !menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open])

  const close = () => {
    setOpen(false)
    buttonRef.current?.focus()
  }

  const onKey = (event: KeyboardEvent) => {
    const list = items()
    const at = list.findIndex(item => item === document.activeElement)
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
    else if (event.key === 'ArrowDown') { event.preventDefault(); list[(at + 1) % list.length]?.focus() }
    else if (event.key === 'ArrowUp') { event.preventDefault(); list[(at - 1 + list.length) % list.length]?.focus() }
    else if (event.key === 'Home') { event.preventDefault(); list[0]?.focus() }
    else if (event.key === 'End') { event.preventDefault(); list[list.length - 1]?.focus() }
    else if (event.key === 'Tab') setOpen(false)
  }

  return (
    <div className="d-menu-wrap">
      <button ref={buttonRef} type="button" className={className} aria-label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(value => !value)}>
        {button}
      </button>
      {open && (
        <div ref={menuRef} id={id} role="menu" aria-label={label} className={`d-menu ${align}`} onKeyDown={onKey}>
          {entries.map((entry, index) => {
            if (entry.kind === 'separator') return <div key={index} role="separator" className="d-menu-sep" />
            if (entry.kind === 'head') return <div key={index} className="d-menu-head" role="presentation">{entry.label}</div>
            const pick = () => { entry.onSelect(); close() }
            if (entry.kind === 'radio') {
              return (
                <button key={index} type="button" role="menuitemradio" aria-checked={entry.checked} tabIndex={-1} className="d-menu-item" onClick={pick}>
                  <span className="grow">{entry.label}</span>
                  {entry.checked && <span className="d-menu-check" aria-hidden />}
                </button>
              )
            }
            return (
              <button key={index} type="button" role="menuitem" tabIndex={-1} className={`d-menu-item${entry.danger ? ' danger' : ''}`} onClick={pick}>
                <span className="grow">{entry.label}</span>
                {entry.hint && <span className="d-menu-hint">{entry.hint}</span>}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
