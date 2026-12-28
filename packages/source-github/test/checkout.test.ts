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

it('clones its submodules too, shallow, and still clones when one cannot be fetched', async () => {
  const { base, root } = await upstream()
  const git = (cwd: string, ...args: string[]) => exec('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'protocol.file.allow=always', ...args], { cwd })
  const lib = join(root, 'lib-seed')
  await mkdir(lib)
  await git(lib, 'init', '--quiet', '--initial-branch=main')
  await writeFile(join(lib, 'lib.js'), 'export const x = 1\n')
  await git(lib, 'add', '.')
  await git(lib, 'commit', '--quiet', '-m', 'lib')
  await git(root, 'clone', '--quiet', '--bare', lib, join(root, 'acme', 'lib.git'))
  const seed = join(root, 'with-sub')
  await git(root, 'clone', '--quiet', join(root, 'acme', 'widgets.git'), seed)
  await git(seed, 'submodule', 'add', '--quiet', '../lib.git', 'vendor/lib')
  // One from another owner is left out.
  await mkdir(join(root, 'other'))
  await git(root, 'clone', '--quiet', '--bare', lib, join(root, 'other', 'secret.git'))
  await git(seed, 'submodule', 'add', '--quiet', '../../other/secret.git', 'vendor/secret')
  await git(seed, 'commit', '--quiet', '-m', 'add lib')
  await git(seed, 'push', '--quiet', 'origin', 'HEAD:main')
  // The server's own git settings (here: allow file submodules, as a test needs) are kept.
  const saved = { count: process.env.GIT_CONFIG_COUNT, key: process.env.GIT_CONFIG_KEY_0, value: process.env.GIT_CONFIG_VALUE_0 }
  Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always' })
  try {
    const dir = join(root, 'desk', 'works', 'w2')
    expect(await checkoutRepository({ repo: 'acme/widgets', dir, branch: 'desk/w2', cloneBase: base })).toBe(true)
    expect(await readFile(join(dir, 'vendor', 'lib', 'lib.js'), 'utf8')).toBe('export const x = 1\n')
    await expect(readFile(join(dir, 'vendor', 'secret', 'lib.js'), 'utf8')).rejects.toThrow()
  } finally {
    for (const [name, value] of [['GIT_CONFIG_COUNT', saved.count], ['GIT_CONFIG_KEY_0', saved.key], ['GIT_CONFIG_VALUE_0', saved.value]] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
  // Without leave to fetch the submodule, the repository still comes.
  const dir = join(root, 'desk', 'works', 'w3')
  expect(await checkoutRepository({ repo: 'acme/widgets', dir, branch: 'desk/w3', cloneBase: base })).toBe(true)
  expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('# widgets\n')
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
