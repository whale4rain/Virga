import { useEffect } from 'react'

function storedTheme(): string | null {
  try {
    return localStorage.getItem('tnega.theme')
  } catch {
    return null
  }
}

/** Follow the light / dark choice tnega's app saved on this origin, else the system's. */
export function useTheme(): void {
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const preference = storedTheme()
      const dark = preference === 'dark' || (preference !== 'light' && media.matches)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    }
    apply()
    media.addEventListener('change', apply)
    window.addEventListener('storage', apply)
    return () => {
      media.removeEventListener('change', apply)
      window.removeEventListener('storage', apply)
    }
  }, [])
}
