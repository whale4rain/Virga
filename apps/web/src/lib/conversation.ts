import { useCallback, useEffect, useRef, useState } from 'react'
import { reduceConversation, type ConversationMessage, type ConversationState } from '@virga/client/conversation'
import { api } from './api'

export interface Conversation {
  state: ConversationState | undefined
  error: string | undefined
  /** The stream is connected (false while it reconnects). */
  live: boolean
  /** Show your words at once, before the server echoes them. */
  sent: (text: string, messageId: string, at: number) => void
  reload: () => Promise<void>
}

/**
 * The Desk's conversation, read once and then followed live from its
 * Project's stream. `enabled` is false for a shared Desk: its owner's
 * conversation is theirs alone.
 */
export function useConversation(workspace: string, deskId: string, enabled: boolean): Conversation {
  const [state, setState] = useState<ConversationState | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [live, setLive] = useState(false)
  const stop = useRef<(() => void) | undefined>(undefined)

  const reload = useCallback(async () => {
    try {
      setState(await api.deskConversation(workspace, deskId))
      setError(undefined)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [workspace, deskId])

  useEffect(() => {
    if (!enabled) return
    let alive = true
    const reading = new AbortController()
    void api.deskConversation(workspace, deskId, reading.signal).then(first => {
      if (!alive) return
      setState(first)
      setError(undefined)
      stop.current = api.followDeskConversation(workspace, deskId, first.cursor, frame => {
        if (alive) setState(current => current ? reduceConversation(current, frame) : current)
      }, connected => { if (alive) setLive(connected) })
    }, (caught: unknown) => {
      if (alive && !reading.signal.aborted) setError(caught instanceof Error ? caught.message : String(caught))
    })
    return () => {
      alive = false
      reading.abort()
      stop.current?.()
      stop.current = undefined
    }
  }, [workspace, deskId, enabled])

  const sent = useCallback((text: string, messageId: string, at: number) => {
    setState(current => {
      if (!current || current.messages.some(message => message.messageId === messageId)) return current
      const message: ConversationMessage = { messageId, sender: { kind: 'user', id: 'user' }, recipients: [{ kind: 'agent', id: current.coordinatorId }], placement: 'main', kind: 'user-message', text, createdAt: at }
      return { ...current, messages: [...current.messages, message] }
    })
  }, [])

  return { state, error, live, sent, reload }
}
