import type { Context } from '@tnega/core'
import { leaseKeys } from '@tnega/leases'
import type { SourceRecord } from '@virga/desk'

/**
 * Source listeners: every enabled Source whose kind hears its platform
 * through a held connection (Slack's Socket Mode, Feishu's long connection)
 * gets one, once in the cluster. With `ctx.leases` (a server on Postgres)
 * each runs under the lease `source:<id>`, so two server processes never
 * both listen; without it this process runs them itself. A connection that
 * ends is opened again; one that cannot open is tried again with a growing
 * wait. A Source turned off, removed or switched to webhooks is let go on
 * the next look (every `rescanMs`).
 *
 * A Consumer of `ctx.sources` (it never names a kind) and of `ctx.desk`.
 */

export interface SourceListenersConfig {
  /** How often the Sources are looked at again. Default 30 s. */
  rescanMs?: number
  /** The first wait after a connection fails; it doubles up to a minute. Default 2 s. */
  retryMs?: number
  /** Told why a listener stopped or could not connect; the server logs it. */
  report?(source: SourceRecord, problem: string): void
}

const MAX_RETRY_MS = 60_000

/** One listener's loop, outside a lease: connect, listen until it ends, wait, again. */
async function loop(run: (signal: AbortSignal) => Promise<void>, signal: AbortSignal, retryMs: number, report: (problem: string) => void): Promise<void> {
  let wait = retryMs
  while (!signal.aborted) {
    const started = Date.now()
    try {
      await run(signal)
    } catch (error) {
      if (signal.aborted) return
      report(error instanceof Error ? error.message : String(error))
    }
    if (signal.aborted) return
    // A connection that held a while starts the waits over.
    wait = Date.now() - started > MAX_RETRY_MS ? retryMs : Math.min(wait * 2, MAX_RETRY_MS)
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, wait)
      signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
    })
  }
}

class Listeners {
  private readonly running = new Map<string, { fingerprint: string; stop: () => Promise<void> }>()

  constructor(private readonly ctx: Context, private readonly config: SourceListenersConfig) {}

  /** Starts listeners for Sources that need one and stops those that no longer do. */
  async sync(): Promise<void> {
    const kinds = this.ctx.get('sources')
    const wanted = new Map<string, SourceRecord>()
    for (const source of await this.ctx.get('desk').allSources()) {
      const kind = kinds.kind(source.kind)
      if (source.enabled && kind?.listen && kind.listens?.(source.config) === true) wanted.set(source.id, source)
    }
    for (const [id, entry] of [...this.running]) {
      const source = wanted.get(id)
      if (source && entry.fingerprint === JSON.stringify(source.config)) continue
      this.running.delete(id)
      await entry.stop()
    }
    for (const source of wanted.values()) {
      if (!this.running.has(source.id)) this.running.set(source.id, { fingerprint: JSON.stringify(source.config), stop: this.start(source) })
    }
  }

  private start(source: SourceRecord): () => Promise<void> {
    const report = (problem: string) => this.config.report?.(source, problem)
    const retryMs = this.config.retryMs ?? 2_000
    const run = async (signal: AbortSignal): Promise<void> => {
      const kind = this.ctx.get('sources').kind(source.kind)
      if (!kind?.listen) throw new Error(`no Source kind ${source.kind} that listens is installed`)
      const desk = this.ctx.get('desk')
      await kind.listen(source, async signals => {
        for (const signal of signals) await desk.receive(source.deskId, source.id, signal)
      }, signal)
    }
    const leases = this.ctx.get('leases', false)
    if (leases) {
      // The lease's own loop claims again after a loss or an end; a failure waits like an end.
      return leases.hold(leaseKeys.source(source.id), async signal => {
        try {
          await run(signal)
        } catch (error) {
          if (!signal.aborted) report(error instanceof Error ? error.message : String(error))
        }
      }, { renewMs: Math.max(retryMs, 1) })
    }
    const abort = new AbortController()
    const done = loop(run, abort.signal, retryMs, report)
    return async () => {
      abort.abort()
      await done
    }
  }

  async stopAll(): Promise<void> {
    const all = [...this.running.values()]
    this.running.clear()
    await Promise.all(all.map(entry => entry.stop()))
  }
}

/** Mount after `ctx.desk` and `ctx.sources` (and `ctx.leases` when there is one): `await ctx.plugin(sourceListeners)`. */
export const sourceListeners = {
  name: 'desk-source-listeners',
  inject: ['desk', 'sources'],
  apply(ctx: Context, config: SourceListenersConfig = {}): void {
    const listeners = new Listeners(ctx, config)
    let stopped = false
    let pass: Promise<void> = Promise.resolve()
    const tick = () => {
      pass = pass.then(() => stopped ? undefined : listeners.sync()).catch(() => undefined)
    }
    ctx.fiber.effect(() => {
      tick()
      const timer = setInterval(tick, config.rescanMs ?? 30_000)
      timer.unref()
      return async () => {
        stopped = true
        clearInterval(timer)
        await pass
        await listeners.stopAll()
      }
    }, 'desk source listeners')
  },
}

export const name = '@virga/source-listeners'
