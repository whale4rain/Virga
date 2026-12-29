import { tmpdir } from 'node:os'
import { Context } from '@tnega/core'
import { LocalSandboxService } from '@tnega/sandbox-local'
import type { CommandsStatus } from './health.js'

/** How long an answer about the sandbox is kept: the machine rarely changes under a running server. */
const COMMANDS_CACHE_MS = 10 * 60_000
/** A failure is asked again sooner, so health turns green soon after the machine is fixed. */
const COMMANDS_FAILURE_CACHE_MS = 60_000

/**
 * Whether a Work's thread can run commands on this server. With boxes
 * (`TNEGA_MACHINE=gvisor|e2b`) every thread gets one. Without them commands
 * run in this machine's sandbox, which fails closed where no mechanism works
 * (bubblewrap in a container that forbids user namespaces): then a Work can
 * read and answer but not change code.
 */
export function commandsStatus(setting: (name: string) => string | undefined, probe: () => Promise<CommandsStatus> = probeSandbox): () => Promise<CommandsStatus> {
  let cached: { at: number; status: Promise<CommandsStatus>; ok?: boolean } | undefined
  return async () => {
    const machine = setting('TNEGA_MACHINE')?.trim().toLowerCase()
    if (machine === 'gvisor' || machine === 'e2b') return { ok: true, detail: `in a box per thread (${machine})` }
    const age = cached ? Date.now() - cached.at : Infinity
    if (!cached || age > (cached.ok === false ? COMMANDS_FAILURE_CACHE_MS : COMMANDS_CACHE_MS)) {
      const entry: { at: number; status: Promise<CommandsStatus>; ok?: boolean } = { at: Date.now(), status: probe() }
      void entry.status.then(status => { entry.ok = status.ok })
      cached = entry
    }
    return await cached.status
  }
}

async function probeSandbox(): Promise<CommandsStatus> {
  const ctx = new Context()
  try {
    const status = await new LocalSandboxService(ctx, { workspaceRoot: tmpdir() }).status()
    return status.available
      ? { ok: true, detail: `in this machine's ${status.runner ?? 'local'} sandbox` }
      : { ok: false, detail: shortDetail(status.detail) }
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) }
  } finally {
    await ctx.fiber.dispose()
  }
}

/** The sandbox's own message is for operators: the owner gets its gist. */
function shortDetail(detail: string | undefined): string {
  if (!detail || /no sandbox backend is usable/iu.test(detail)) return 'no sandbox works on this machine (bubblewrap or Landlock is missing), and boxes are off'
  return detail.split(/(?<=\.)\s/u)[0] ?? detail
}
