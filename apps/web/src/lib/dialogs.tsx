import { useEffect, useRef, useState } from 'react'

export interface ConfirmRequest {
  title: string
  message?: string
  confirmLabel?: string
  danger?: boolean
}

interface Pending extends ConfirmRequest {
  resolve: (ok: boolean) => void
}

let show: ((request: Pending) => void) | undefined

/** Ask the person to confirm; resolves `false` on Cancel or Escape. Needs one {@link ConfirmHost} on the page. */
export function confirmDialog(request: ConfirmRequest): Promise<boolean> {
  return new Promise(resolve => {
    if (!show) {
      resolve(false)
      return
    }
    show({ ...request, resolve })
  })
}

/** The modal that {@link confirmDialog} opens, in the Desk's own look. */
export function ConfirmHost() {
  const [pending, setPending] = useState<Pending | undefined>()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    show = setPending
    return () => { show = undefined }
  }, [])
  useEffect(() => {
    const dialog = ref.current
    if (pending && dialog && !dialog.open) dialog.showModal?.()
  }, [pending])
  const close = (ok: boolean) => {
    pending?.resolve(ok)
    ref.current?.close?.()
    setPending(undefined)
  }
  if (!pending) return null
  return (
    <dialog ref={ref} className="desk-dialog d-tokens" aria-labelledby="desk-dialog-title" onCancel={event => { event.preventDefault(); close(false) }}>
      <h2 id="desk-dialog-title">{pending.title}</h2>
      {pending.message && <p>{pending.message}</p>}
      <div className="desk-dialog-actions">
        <button type="button" className="desk-btn" onClick={() => close(false)}>Cancel</button>
        <button type="button" className={pending.danger ? 'desk-btn danger' : 'desk-btn primary'} autoFocus onClick={() => close(true)}>{pending.confirmLabel ?? 'OK'}</button>
      </div>
    </dialog>
  )
}
