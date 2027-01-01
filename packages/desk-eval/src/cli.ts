import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLlmAdapter } from '@tnega/llm'
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici'
import { report } from './report.js'
import { runEval } from './run.js'
import { OWNER_ASKS, SCENARIOS } from './scenarios.js'

/**
 * `pnpm desk-eval [--model m] [--only id,id] [--out dir] [--no-tools]`: runs the Desk's
 * agent on the scenarios against DeepSeek (`DEEPSEEK_API_KEY`; behind a
 * proxy that adds the key, any value works) and writes `run.json` and
 * `report.md` to the out folder.
 */
export async function main(argv: readonly string[]): Promise<number> {
  const flag = (name: string): string | undefined => {
    const at = argv.indexOf(`--${name}`)
    return at >= 0 ? argv[at + 1] : undefined
  }
  const model = flag('model') ?? 'deepseek-v4-flash'
  const only = flag('only')?.split(',').map(entry => entry.trim()).filter(Boolean)
  const out = flag('out') ?? join(process.cwd(), '.virga-eval', new Date().toISOString().replace(/[:.]/g, '-'))
  const scenarios = only ? SCENARIOS.filter(scenario => only.includes(scenario.id)) : SCENARIOS
  // --only may name owner asks too; naming none of them keeps them all.
  const asks = only && OWNER_ASKS.some(ask => only.includes(ask.id)) ? OWNER_ASKS.filter(ask => only.includes(ask.id)) : OWNER_ASKS
  const permission = flag('permission') === 'workspace-write' ? 'workspace-write' : 'bypass'
  // Node's fetch ignores HTTPS_PROXY: route it through the proxy when one is set (NO_PROXY still holds).
  if (process.env.HTTPS_PROXY ?? process.env.https_proxy) setGlobalDispatcher(new EnvHttpProxyAgent())
  const llm = createLlmAdapter({ apiKey: process.env.DEEPSEEK_API_KEY ?? 'sk-proxy', baseUrl: 'https://api.deepseek.com', model, protocol: 'openai' })
  // The adapter holds the key now; the Works' shells must not find it.
  for (const key of Object.keys(process.env)) if (/(_API_KEY|_TOKEN|_SECRET|PASSWORD)$/u.test(key)) delete process.env[key]
  // The Works' shells run in this process's environment, unsandboxed: keep this machine's
  // credentials and home out of their reach, and give them a gh that talks to the stand-in GitHub.
  for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete process.env[key]
  const sandboxHome = await mkdtemp(join(tmpdir(), 'virga-eval-home-'))
  const bin = join(sandboxHome, 'bin')
  await mkdir(bin)
  const fakeGh = fileURLToPath(new URL('./fake-gh.ts', import.meta.url))
  await writeFile(join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" --experimental-strip-types --disable-warning=ExperimentalWarning "${fakeGh}" "$@"\n`)
  await chmod(join(bin, 'gh'), 0o755)
  process.env.HOME = sandboxHome
  process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ''}`
  // Works commit in their clones: give git a name when the machine has none.
  for (const [key, value] of [['GIT_AUTHOR_NAME', 'Virga eval'], ['GIT_AUTHOR_EMAIL', 'eval@virga.invalid'], ['GIT_COMMITTER_NAME', 'Virga eval'], ['GIT_COMMITTER_EMAIL', 'eval@virga.invalid']] as const) process.env[key] ??= value
  let run: Awaited<ReturnType<typeof runEval>>
  try {
    run = await runEval({ llm, model, scenarios, ownerAsks: asks, permission, tools: !argv.includes('--no-tools'), timeoutMs: Number(flag('minutes') ?? 10) * 60_000, onGithub: apiBase => { process.env.VIRGA_EVAL_GITHUB = apiBase }, log: line => console.log(`[eval] ${line}`) })
  } finally {
    await rm(sandboxHome, { recursive: true, force: true })
  }
  await mkdir(out, { recursive: true })
  await writeFile(join(out, 'run.json'), JSON.stringify(run, null, 2))
  const text = report(run)
  await writeFile(join(out, 'report.md'), text)
  console.log(text)
  console.log(`[eval] wrote ${out}`)
  return 0
}
