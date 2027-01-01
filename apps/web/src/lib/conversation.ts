import { useCallback, useEffect, useRef, useState } from 'react'
import { reduceConversation, withKnownSteps, type ConversationMessage, type ConversationState } from '@virga/client/conversation'
import { api } from './api'

export interface Conversation {
  state: ConversationState | undefined
  error: string | undefined
  /** The stream was connected and dropped; it is reconnecting. */
  dropped: boolean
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
  const [dropped, setDropped] = useState(false)
  // Bumped by reload when the first read failed, so the read and the stream start again.
  const [generation, setGeneration] = useState(0)
  const following = useRef(false)

  const reload = useCallback(async () => {
    if (!following.current) {
      setGeneration(value => value + 1)
      return
    }
    try {
      const fresh = await api.deskConversation(workspace, deskId)
      setState(current => withKnownSteps(fresh, current))
      setError(undefined)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [workspace, deskId])

  useEffect(() => {
    if (!enabled) return
    let alive = true
    let stop: (() => void) | undefined
    let wasDown = false
    const reading = new AbortController()
    void api.deskConversation(workspace, deskId, reading.signal).then(first => {
      if (!alive) return
      setState(first)
      setError(undefined)
      following.current = true
      stop = api.followDeskConversation(workspace, deskId, first.cursor, frame => {
        if (alive) setState(current => current ? reduceConversation(current, frame) : current)
      }, connected => {
        if (!alive) return
        setDropped(!connected)
        if (!connected) { wasDown = true; return }
        // Frames sent while it was down (status, chunks, decisions) are not replayed: read it all again.
        if (wasDown) {
          wasDown = false
          void api.deskConversation(workspace, deskId).then(fresh => { if (alive) setState(current => withKnownSteps(fresh, current)) }, () => undefined)
        }
      })
    }, (caught: unknown) => {
      if (alive && !reading.signal.aborted) setError(caught instanceof Error ? caught.message : String(caught))
    })
    return () => {
      alive = false
      following.current = false
      reading.abort()
      stop?.()
    }
  }, [workspace, deskId, enabled, generation])

  const sent = useCallback((text: string, messageId: string, at: number) => {
    setState(current => {
      if (!current || current.messages.some(message => message.messageId === messageId)) return current
      const message: ConversationMessage = { messageId, sender: { kind: 'user', id: 'user' }, recipients: [{ kind: 'agent', id: current.coordinatorId }], placement: 'main', kind: 'user-message', text, createdAt: at }
      return { ...current, messages: [...current.messages, message] }
    })
  }, [])

  return { state, error, dropped, sent, reload }
}
