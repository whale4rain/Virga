import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createLlmAdapter } from '@tnega/llm'
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici'
import { report } from './report.js'
import { runEval } from './run.js'
import { SCENARIOS } from './scenarios.js'

/**
 * `pnpm desk-eval [--model m] [--only id,id] [--out dir]`: runs the Desk's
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
  // Node's fetch ignores HTTPS_PROXY: route it through the proxy when one is set (NO_PROXY still holds).
  if (process.env.HTTPS_PROXY ?? process.env.https_proxy) setGlobalDispatcher(new EnvHttpProxyAgent())
  const llm = createLlmAdapter({ apiKey: process.env.DEEPSEEK_API_KEY ?? 'sk-proxy', baseUrl: 'https://api.deepseek.com', model, protocol: 'openai' })
  const run = await runEval({ llm, model, scenarios, log: line => console.log(`[eval] ${line}`) })
  await mkdir(out, { recursive: true })
  await writeFile(join(out, 'run.json'), JSON.stringify(run, null, 2))
  const text = report(run)
  await writeFile(join(out, 'report.md'), text)
  console.log(text)
  console.log(`[eval] wrote ${out}`)
  return 0
}
