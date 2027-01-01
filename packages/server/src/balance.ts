import { existsSync } from 'node:fs'
import { effectiveApiKey, effectiveLlmConfig, readSystemConfig, systemConfigPath } from '@tnega/config'
import { knownPrice, type ModelPrice } from '@virga/desk'

/** What is left on the model provider's account, as the provider says. */
export interface ModelBalance {
  amount: number
  currency: string
  /** The provider's own word that calls can be made. */
  available: boolean
}

/** Below this much left (in the account's currency), the owner is warned: `VIRGA_BALANCE_WARN`. */
export const DEFAULT_BALANCE_WARN = 10

/**
 * Reads a DeepSeek-style balance (`GET <origin>/user/balance`): `{ is_available, balance_infos: [{ currency, total_balance }] }`.
 * The first currency with money counts. `undefined` when the answer is not that shape.
 */
export function balanceFrom(body: unknown): ModelBalance | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const infos: unknown = Reflect.get(body, 'balance_infos')
  if (!Array.isArray(infos)) return undefined
  const entries = infos.flatMap((info: unknown) => {
    if (typeof info !== 'object' || info === null) return []
    const currency: unknown = Reflect.get(info, 'currency')
    const total = Number(Reflect.get(info, 'total_balance'))
    return typeof currency === 'string' && Number.isFinite(total) ? [{ currency, amount: total }] : []
  })
  const chosen = entries.find(entry => entry.amount > 0) ?? entries[0]
  if (!chosen) return undefined
  return { ...chosen, available: Reflect.get(body, 'is_available') !== false }
}

/** Where the configured model's provider tells its balance, if it is one that does (DeepSeek), or `VIRGA_BALANCE_URL`. */
export function balanceUrl(baseUrl: string | undefined, env: NodeJS.ProcessEnv): string | undefined {
  const given = env.VIRGA_BALANCE_URL?.trim()
  if (given) return given
  try {
    const url = new URL(baseUrl ?? '')
    return url.hostname === 'api.deepseek.com' ? `${url.origin}/user/balance` : undefined
  } catch {
    return undefined
  }
}

/** Asks the model provider what is left; `undefined` when it does not say (another provider, an error). */
export async function modelBalance(env: NodeJS.ProcessEnv = process.env, fetcher: typeof fetch = fetch): Promise<ModelBalance | undefined> {
  const config = existsSync(systemConfigPath()) ? await readSystemConfig() : {}
  const effective = effectiveLlmConfig(config, env)
  const url = balanceUrl(effective.baseUrl, env)
  const apiKey = effectiveApiKey(config, env, effective.modelId)
  if (!url || !apiKey) return undefined
  const response = await fetcher(url, { headers: { accept: 'application/json', authorization: `Bearer ${apiKey}` }, redirect: 'error', signal: AbortSignal.timeout(10_000) })
  // A refusal is a failed read (the last answer stays), not "this provider tells none".
  if (!response.ok) throw new Error(`the balance answered ${response.status}`)
  return balanceFrom(await response.json())
}

/** The configured model's own price, when the Desk knows it (DeepSeek's API). */
export async function configuredModelPrice(env: NodeJS.ProcessEnv = process.env): Promise<ModelPrice | undefined> {
  const config = existsSync(systemConfigPath()) ? await readSystemConfig() : {}
  const effective = effectiveLlmConfig(config, env)
  return knownPrice(effective.baseUrl, effective.model)
}

/** `12.40 CNY` as an owner reads it: `¥12.40`. */
export function formatBalance(balance: ModelBalance): string {
  const sign = balance.currency === 'CNY' ? '¥' : balance.currency === 'USD' ? '$' : undefined
  const amount = balance.amount.toFixed(2)
  return sign ? `${sign}${amount}` : `${amount} ${balance.currency}`
}

/** Reads at most once per `everyMs` (default 10 minutes), keeping the last answer. */
export function cachedBalance(read: () => Promise<ModelBalance | undefined>, now: () => number = Date.now, everyMs = 10 * 60_000): () => Promise<ModelBalance | undefined> {
  let last: { at: number; value: ModelBalance | undefined } | undefined
  return async () => {
    if (last && now() - last.at < everyMs) return last.value
    const value = await read().catch(() => last?.value)
    last = { at: now(), value }
    return value
  }
}
