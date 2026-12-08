import { createContext, useContext } from 'react'
import type { HostInfo } from '@tnega/client/types'

/** What the tnega server this page came from offers the person using it. */
export interface Host {
  /** People sign in to it. */
  signIn: boolean
  /** The signed-in person has a Desk there. */
  desk: boolean
}

export const NO_HOST: Host = { signIn: false, desk: false }

export function hostFromInfo(info: HostInfo): Host {
  return { signIn: info.features.signIn === true, desk: info.features.desk === true }
}

/** Ask the server (`GET /api/info`); a page that cannot reach it has no Desk. */
export async function loadHost(signal?: AbortSignal): Promise<Host> {
  try {
    const response = await fetch('/api/info', { headers: { 'x-tnega-client': '1' }, ...(signal ? { signal } : {}) })
    return response.ok ? hostFromInfo(await response.json() as HostInfo) : NO_HOST
  } catch {
    return NO_HOST
  }
}

export const HostContext = createContext<Host>(NO_HOST)

export function useHost(): Host {
  return useContext(HostContext)
}
