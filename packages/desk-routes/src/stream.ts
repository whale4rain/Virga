import type { DeskChange, DeskService } from '@virga/desk'

/** How often a stream asks the store for its Desk's revision, to hear writes made on another server. */
export const STREAM_POLL_MS = 3_000
/** A comment line this often keeps proxies from closing a quiet stream. */
export const STREAM_HEARTBEAT_MS = 20_000

/** The part of a `StreamClient` a stream writes to. */
export interface StreamClient {
  writeHead(status: number, headers: Record<string, string>): unknown
  write(chunk: string): unknown
  end(): unknown
  on(event: 'close', listener: () => void): unknown
}

interface Watched {
  clients: Set<StreamClient>
  /** The newest revision sent to this Desk's streams. */
  sent: number
  timer: ReturnType<typeof setInterval>
}

function frame(res: StreamClient, change: Omit<DeskChange, 'deskId'>): void {
  res.write(`event: desk\ndata: ${JSON.stringify(change)}\n\n`)
}

/**
 * `GET /api/desk/stream`: one Server-Sent Events stream per open Desk screen.
 * Each committed write on this server sends `{ revision, areas }` at once;
 * writes on other servers are found by asking for the revision every
 * {@link STREAM_POLL_MS} (one question per Desk, however many screens) and
 * sent without `areas`. The first frame is the revision now. A frame says
 * only what to fetch again, never data, so it carries nothing a member's
 * own `GET` would not show.
 */
export class DeskStreams {
  private readonly desks = new Map<string, Watched>()
  private readonly stopWatching: () => void
  private readonly heartbeat: ReturnType<typeof setInterval>

  constructor(private readonly desk: Pick<DeskService, 'revision' | 'watch'>, private readonly pollMs = STREAM_POLL_MS, heartbeatMs = STREAM_HEARTBEAT_MS) {
    this.stopWatching = desk.watch(change => this.send(change))
    this.heartbeat = setInterval(() => {
      for (const watched of this.desks.values()) for (const res of watched.clients) res.write(': ping\n\n')
    }, heartbeatMs)
    this.heartbeat.unref()
  }

  /** Opens a stream on `res`; it ends when the client goes or {@link close} runs. */
  async open(deskId: string, res: StreamClient): Promise<void> {
    const revision = await this.desk.revision(deskId)
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    // A dropped stream comes back in 2 s (the browser's EventSource reconnects by itself).
    res.write('retry: 2000\n\n')
    frame(res, { revision })
    let watched = this.desks.get(deskId)
    if (!watched) {
      const timer = setInterval(() => { void this.poll(deskId) }, this.pollMs)
      timer.unref()
      watched = { clients: new Set(), sent: revision, timer }
      this.desks.set(deskId, watched)
    }
    watched.sent = Math.max(watched.sent, revision)
    watched.clients.add(res)
    res.on('close', () => this.leave(deskId, res))
  }

  private leave(deskId: string, res: StreamClient): void {
    const watched = this.desks.get(deskId)
    if (!watched) return
    watched.clients.delete(res)
    if (watched.clients.size > 0) return
    clearInterval(watched.timer)
    this.desks.delete(deskId)
  }

  private send(change: DeskChange): void {
    const watched = this.desks.get(change.deskId)
    if (!watched || change.revision <= watched.sent) return
    watched.sent = change.revision
    for (const res of watched.clients) frame(res, { revision: change.revision, ...(change.areas ? { areas: change.areas } : {}) })
  }

  private async poll(deskId: string): Promise<void> {
    let revision: number
    try {
      revision = await this.desk.revision(deskId)
    } catch {
      return // The database is away for a moment; the next poll tries again.
    }
    this.send({ deskId, revision })
  }

  /** How many streams are open: for tests and the server's own view. */
  get size(): number {
    let count = 0
    for (const watched of this.desks.values()) count += watched.clients.size
    return count
  }

  /** Ends every stream (the server is stopping): a client reconnects to whichever server is up. */
  close(): void {
    this.stopWatching()
    clearInterval(this.heartbeat)
    for (const [deskId, watched] of [...this.desks]) {
      clearInterval(watched.timer)
      for (const res of [...watched.clients]) res.end()
      this.desks.delete(deskId)
    }
  }
}
