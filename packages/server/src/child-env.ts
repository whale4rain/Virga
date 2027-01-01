import { spawn } from 'node:child_process'
import type { BackgroundProcessRequest } from '@tnega/process'
import { configureProcessLauncher, type ExecutionChild } from '@tnega/process-local'
import { configureTerminalEnvironment } from '@tnega/terminal-local'

/** A name that holds a key: ending in KEY, TOKEN, SECRET, PASSWORD or PAT, or a database URL. */
const SECRET_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|_PAT)$|DATABASE_URL/iu
/** A URL that carries a password (`smtps://user:password@host`), whatever its name. */
const URL_WITH_PASSWORD = /^[a-z][a-z0-9+.-]*:\/\/[^\s/@:]*:[^\s/@]+@/iu

/**
 * The server's environment as a command sees it: without the server's own
 * keys (the model key, GH_TOKEN, the master key, the database URL), and
 * without any value that holds one of `secrets`. What the command's own
 * request sets (a person's saved keys) is kept as given.
 */
export function childEnvironment(
  base: NodeJS.ProcessEnv,
  own: Readonly<Record<string, string>> | undefined,
  secrets: readonly string[] = [],
): Record<string, string> {
  const held = secrets.filter(value => value.length >= 8)
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined || SECRET_NAME.test(name) || URL_WITH_PASSWORD.test(value)) continue
    if (held.some(secret => value.includes(secret))) continue
    out[name] = value
  }
  return { ...out, ...own }
}

/**
 * Every command the server runs on this machine (a Work's shell, its
 * background jobs, git) starts without the server's own keys. A command in
 * a box never saw them; this covers the server's own machine. Returns the
 * undo.
 */
export function withoutServerKeys(secrets: () => readonly string[]): () => void {
  return configureProcessLauncher((request: BackgroundProcessRequest): ExecutionChild => {
    const [command, ...args] = request.argv
    if (!command) throw new Error('process argv must name an executable')
    // As the local Provider spawns, with only the environment changed.
    return spawn(command, args, {
      cwd: request.cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(process.platform === 'win32' ? {} : { detached: true }),
      shell: false,
      env: childEnvironment(process.env, request.env, secrets()),
    })
  })
}

/**
 * Workbench terminals on this machine start without the server's own keys
 * too: the same rule as for commands. Returns the undo.
 */
export function terminalsWithoutServerKeys(secrets: () => readonly string[]): () => void {
  return configureTerminalEnvironment(env => childEnvironment(env, undefined, secrets()))
}
