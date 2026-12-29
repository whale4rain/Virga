import { existsSync } from 'node:fs'
import { effectiveApiKey, effectiveLlmConfig, readSystemConfig, systemConfigPath } from '@tnega/config'
import { createLlmAdapter, OpenAICompatibleError } from '@tnega/llm'

/**
 * One tiny request to the server's model (a word in, at most one token out), to see whether
 * a provider that refused the account answers again. `undefined` when it answers; else the
 * error, in the form a turn records it.
 */
export async function probeModel(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const config = existsSync(systemConfigPath()) ? await readSystemConfig() : {}
  const effective = effectiveLlmConfig(config, env)
  const apiKey = effectiveApiKey(config, env, effective.modelId)
  if (!apiKey) return 'no model key'
  const llm = createLlmAdapter({
    apiKey, baseUrl: effective.baseUrl, model: effective.model, maxTokens: 1, timeoutMs: 20_000,
    ...(effective.protocol ? { protocol: effective.protocol } : {}),
    ...(effective.apiKeyHeader ? { apiKeyHeader: effective.apiKeyHeader } : {}),
  })
  try {
    await llm.complete([{ role: 'user', content: 'ping' }], [], { maxTokens: 1, reasoning: 'off' })
    return undefined
  } catch (error) {
    if (error instanceof OpenAICompatibleError) return `${error.message}${error.detail ? `: ${error.detail.slice(0, 300)}` : ''}`
    return error instanceof Error ? error.message : String(error)
  }
}
