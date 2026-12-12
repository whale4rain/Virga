const KEY = 'virga.desk'

/** The shared Desk this browser opened last; `undefined` for the person's own. */
export function chosenDesk(): string | undefined {
  try {
    return localStorage.getItem(KEY) ?? undefined
  } catch {
    return undefined
  }
}

/** Opens a shared Desk, or the person's own with `undefined`. */
export function chooseDesk(deskId: string | undefined): void {
  try {
    if (deskId) localStorage.setItem(KEY, deskId)
    else localStorage.removeItem(KEY)
  } catch {
    // Private mode without storage: the own Desk stays open.
  }
}
