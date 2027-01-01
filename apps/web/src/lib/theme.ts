import { useEffect, useState } from 'react'

export type ThemeChoice = 'light' | 'dark' | 'system'

const KEY = 'tnega.theme'
const CHANGED = 'virga-theme'

function storedTheme(): ThemeChoice {
  try {
    const value = localStorage.getItem(KEY)
    return value === 'light' || value === 'dark' ? value : 'system'
  } catch {
    return 'system'
  }
}

/** Keep the choice on this origin, shared with tnega's own app, and apply it now. */
export function chooseTheme(choice: ThemeChoice): void {
  try {
    if (choice === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, choice)
  } catch { /* storage is optional: the choice still applies to this page */ }
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: choice }))
}

/** Follow the light / dark choice tnega's app saved on this origin, else the system's. Returns the choice. */
export function useTheme(): ThemeChoice {
  const [choice, setChoice] = useState<ThemeChoice>(storedTheme)
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    let override: ThemeChoice | undefined
    const apply = () => {
      const preference = override ?? storedTheme()
      override = undefined
      setChoice(preference)
      const dark = preference === 'dark' || (preference === 'system' && media.matches)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    }
    const onChosen = (event: Event) => {
      if (event instanceof CustomEvent && (event.detail === 'light' || event.detail === 'dark' || event.detail === 'system')) override = event.detail
      apply()
    }
    apply()
    media.addEventListener('change', apply)
    window.addEventListener('storage', apply)
    window.addEventListener(CHANGED, onChosen)
    return () => {
      media.removeEventListener('change', apply)
      window.removeEventListener('storage', apply)
      window.removeEventListener(CHANGED, onChosen)
    }
  }, [])
  return choice
}
