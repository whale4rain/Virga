import { execFile } from 'node:child_process'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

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
  if (await stat(join(input.dir, '.git')).then(() => true, () => false)) return false
  const url = `${(input.cloneBase ?? 'https://github.com').replace(/\/+$/u, '')}/${input.repo}.git`
  // The token reaches git through its environment, never argv (which other users can read) or a file.
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  if (input.token) {
    env.GIT_CONFIG_COUNT = '1'
    env.GIT_CONFIG_KEY_0 = `http.${url}.extraHeader`
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${Buffer.from(`x-access-token:${input.token}`).toString('base64')}`
  }
  const partial = `${input.dir}.partial`
  await mkdir(dirname(input.dir), { recursive: true })
  await rm(partial, { recursive: true, force: true })
  try {
    await exec('git', ['clone', '--quiet', '--depth', String(CHECKOUT_DEPTH), '--no-tags', url, partial], { env, timeout: 180_000, windowsHide: true })
    await exec('git', ['checkout', '--quiet', '-b', input.branch], { cwd: partial, timeout: 60_000, windowsHide: true })
    await rename(partial, input.dir)
  } catch (error) {
    await rm(partial, { recursive: true, force: true })
    // git prints the URL it failed on, never the header: the message is safe to show.
    throw new Error(`could not clone ${input.repo}: ${error instanceof Error ? error.message.split('\n').slice(0, 3).join(' ') : String(error)}`, { cause: error })
  }
  return true
}
