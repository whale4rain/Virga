import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { devNull } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false)
}

/**
 * The paths of a clone's submodules whose address is under `prefix` (the
 * repository's owner on the same host) or relative to the repository itself.
 */
async function ownSubmodules(dir: string, prefix: string): Promise<string[]> {
  if (!await exists(join(dir, '.gitmodules'))) return []
  const read = async (pattern: string): Promise<Map<string, string>> => {
    const { stdout } = await exec('git', ['config', '-f', '.gitmodules', '--get-regexp', pattern], { cwd: dir, timeout: 30_000, windowsHide: true }).catch(() => ({ stdout: '' }))
    const found = new Map<string, string>()
    for (const line of stdout.split('\n')) {
      const match = /^submodule\.(.+)\.(?:url|path) (.+)$/u.exec(line.trim())
      if (match?.[1] && match[2]) found.set(match[1], match[2])
    }
    return found
  }
  const [urls, paths] = await Promise.all([read('^submodule\\..*\\.url$'), read('^submodule\\..*\\.path$')])
  const own: string[] = []
  for (const [name, address] of urls) {
    const path = paths.get(name)
    if (!path || path.startsWith('-')) continue
    // `../name` is a sibling under the same owner; anything that climbs further or steps back out is not.
    const sibling = /^\.\.\/[\w.-]+$/u.test(address) && !address.endsWith('/..')
    if (sibling || (address.startsWith(prefix) && !address.slice(prefix.length).split('/').some(part => part === '..' || part === '.'))) own.push(path)
  }
  return own
}

function hasClone(dir: string): Promise<boolean> {
  return exists(join(dir, '.git'))
}

/** How deep a Work's clone goes: enough history to read recent changes, quick to fetch. */
export const CHECKOUT_DEPTH = 50

export interface CheckoutInput {
  /** `owner/name`. */
  repo: string
  /** Where the clone goes; made if missing. A folder that already has a clone is kept as it is. */
  dir: string
  /** The branch the Work starts on. */
  branch: string
  /** The token to read the repository with; it is sent as a header and never written into the clone. */
  token?: string
  /** Where repositories are cloned from: `https://github.com` by default. */
  cloneBase?: string
}

/**
 * Clones a repository for a Work: shallow, on a new branch, with `origin`
 * set to the plain address so the token stays out of `.git/config`. Answers
 * whether it made the clone now (`false`: one was there already).
 */
export async function checkoutRepository(input: CheckoutInput): Promise<boolean> {
  if (!/^(?!\.{1,2}\/)[\w.-]+\/(?!\.{1,2}$)[\w.-]+$/u.test(input.repo)) throw new TypeError(`${input.repo} is not owner/name`)
  if (!/^[\w./-]+$/u.test(input.branch) || input.branch.startsWith('-')) throw new TypeError(`${input.branch} is not a branch name`)
  if (await hasClone(input.dir)) return false
  const base = (input.cloneBase ?? 'https://github.com').replace(/\/+$/u, '')
  const url = `${base}/${input.repo}.git`
  // Only the Source's token may reach the repository: no credential helper, askpass or config of
  // the server's own user (they could clone what the Source's token cannot).
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull }
  delete env.GIT_ASKPASS
  delete env.SSH_ASKPASS
  // Settings the server passes git through its environment (a proxy's CA) are kept; ours go after them.
  const extra: Array<[string, string]> = [['credential.helper', '']]
  // The token reaches git through its environment, never argv (which other users can read) or a file.
  // Scoped to the host, not the repository, so submodules on the same host are cloned with it too.
  const host = new URL(url).origin
  if (input.token) extra.push([`http.${host === 'null' ? url : `${host}/`}.extraHeader`, `Authorization: Basic ${Buffer.from(`x-access-token:${input.token}`).toString('base64')}`])
  const first = Number(process.env.GIT_CONFIG_COUNT) || 0
  for (const [index, [key, value]] of extra.entries()) {
    env[`GIT_CONFIG_KEY_${first + index}`] = key
    env[`GIT_CONFIG_VALUE_${first + index}`] = value
  }
  env.GIT_CONFIG_COUNT = String(first + extra.length)
  // Each attempt clones into its own folder, so two launches of one Work never undo each other.
  const partial = `${input.dir}.partial-${randomUUID().slice(0, 8)}`
  await mkdir(dirname(input.dir), { recursive: true })
  try {
    await exec('git', ['clone', '--quiet', '--depth', String(CHECKOUT_DEPTH), '--no-tags', url, partial], { env, timeout: 120_000, windowsHide: true })
    await exec('git', ['checkout', '--quiet', '-b', input.branch], { cwd: partial, timeout: 30_000, windowsHide: true })
    // Submodules of the same owner, shallow: the Work reads its own code, not whatever else the token
    // reaches. One that cannot be fetched leaves the rest usable.
    const paths = await ownSubmodules(partial, `${base}/${input.repo.split('/')[0] ?? ''}/`)
    if (paths.length) {
      await exec('git', ['submodule', 'update', '--quiet', '--init', '--depth', '1', '--', ...paths], { cwd: partial, env, timeout: 120_000, windowsHide: true }).catch(() => undefined)
    }
    // A folder left without a clone (a clone that was removed) is ours to replace.
    if (!await hasClone(input.dir)) await rm(input.dir, { recursive: true, force: true })
    try {
      await rename(partial, input.dir)
    } catch (error) {
      // Another launch finished first: its clone stands.
      if (await hasClone(input.dir)) {
        await rm(partial, { recursive: true, force: true })
        return false
      }
      throw error
    }
  } catch (error) {
    await rm(partial, { recursive: true, force: true })
    // git prints the URL it failed on, never the header: the message is safe to show.
    throw new Error(`could not clone ${input.repo}: ${error instanceof Error ? error.message.split('\n').slice(0, 3).join(' ') : String(error)}`, { cause: error })
  }
  return true
}
