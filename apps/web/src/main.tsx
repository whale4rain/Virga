import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { DeskApp } from './desk/DeskApp'
import { deskRouteFromHash, type DeskRoute } from './desk/model'
import { ConfirmHost } from './lib/dialogs'
import { HostContext, loadHost, type Host } from './lib/host'
import { registerWorker } from './lib/notify'
// The super-agent designs' own look: Geist for words, Fraunces for the greeting, JetBrains Mono for code.
import '@fontsource-variable/geist/wght.css'
import '@fontsource-variable/noto-sans-sc/wght.css'
import '@fontsource-variable/jetbrains-mono/wght.css'
import '@fontsource-variable/fraunces/opsz.css'
import './styles/tokens.css'
import './styles/frame.css'
import './styles/chat.css'
import './styles/work.css'
import './styles/how.css'

/** The page the URL names (`#desk…`); Today for anything else. */
export function routeOf(hash: string): DeskRoute {
  return deskRouteFromHash(hash) ?? { page: 'today' }
}

registerWorker()

function Root() {
  const [hash, setHash] = useState(location.hash)
  const [host, setHost] = useState<Host | undefined>()
  useEffect(() => {
    const onHash = () => setHash(location.hash)
    window.addEventListener('hashchange', onHash)
    const reading = new AbortController()
    void loadHost(reading.signal).then(setHost)
    return () => {
      window.removeEventListener('hashchange', onHash)
      reading.abort()
    }
  }, [])
  if (!host) return null
  return (
    <HostContext.Provider value={host}>
      <DeskApp route={routeOf(hash)} />
      <ConfirmHost />
    </HostContext.Provider>
  )
}

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  )
}
