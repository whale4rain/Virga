import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, expect, it } from 'vitest'
import { checkoutRepository, githubCloneBase } from '../src/index.js'

const exec = promisify(execFile)
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** A bare repository at `<root>/acme/widgets.git` with one commit, as a clone base. */
async function upstream(): Promise<{ base: string; root: string }> {
  const root = await mkdtemp(join(tmpdir(), 'virga-checkout-'))
  cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  const work = join(root, 'seed')
  await mkdir(work)
  const git = (cwd: string, ...args: string[]) => exec('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd })
  await git(work, 'init', '--quiet', '--initial-branch=main')
  await writeFile(join(work, 'README.md'), '# widgets\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '--quiet', '-m', 'first')
  await mkdir(join(root, 'acme'))
  await git(root, 'clone', '--quiet', '--bare', work, join(root, 'acme', 'widgets.git'))
  return { base: pathToFileURL(root).href, root }
}

it('clones a repository on a new branch, keeps the token out of the clone, and keeps a clone it finds', async () => {
  const { base, root } = await upstream()
  const dir = join(root, 'desk', 'works', 'w1')
  expect(await checkoutRepository({ repo: 'acme/widgets', dir, branch: 'desk/w1', token: 'ghs_secret', cloneBase: base })).toBe(true)
  expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('# widgets\n')
  const { stdout: branch } = await exec('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir })
  expect(branch.trim()).toBe('desk/w1')
  expect(await readFile(join(dir, '.git', 'config'), 'utf8')).not.toContain('ghs_secret')
  // A retried launch finds the clone and leaves it as it is.
  await writeFile(join(dir, 'notes.txt'), 'kept')
  expect(await checkoutRepository({ repo: 'acme/widgets', dir, branch: 'desk/w1', cloneBase: base })).toBe(false)
  expect(await readFile(join(dir, 'notes.txt'), 'utf8')).toBe('kept')
})

it('replaces a folder left without a clone', async () => {
  const { base, root } = await upstream()
  const dir = join(root, 'works', 'w3')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'stray.txt'), 'left over')
  expect(await checkoutRepository({ repo: 'acme/widgets', dir, branch: 'desk/w3', cloneBase: base })).toBe(true)
  expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('# widgets\n')
})

it('says why a clone failed and leaves nothing half made', async () => {
  const { base, root } = await upstream()
  const dir = join(root, 'works', 'w2')
  await expect(checkoutRepository({ repo: 'acme/missing', dir, branch: 'desk/w2', cloneBase: base })).rejects.toThrow(/could not clone acme\/missing/)
  await expect(readFile(join(dir, '.git', 'config'))).rejects.toThrow()
  await expect(checkoutRepository({ repo: '../etc', dir, branch: 'b', cloneBase: base })).rejects.toThrow(/not owner\/name/)
  await expect(checkoutRepository({ repo: 'acme/widgets', dir, branch: '--upload-pack=x', cloneBase: base })).rejects.toThrow(/not a branch name/)
})

it('clones from github.com for GitHub, and from the host of a GitHub Enterprise API', () => {
  expect(githubCloneBase('https://api.github.com')).toBe('https://github.com')
  expect(githubCloneBase('https://ghe.example/api/v3')).toBe('https://ghe.example')
})
