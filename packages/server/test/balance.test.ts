import { expect, it } from 'vitest'
import { balanceCheck, balanceFrom, modelBalance, balanceUrl, cachedBalance, formatBalance, type ModelBalance } from '../src/index.js'

it('reads what is left from a DeepSeek-style answer, and nothing from another shape', () => {
  expect(balanceFrom({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '12.40', granted_balance: '0', topped_up_balance: '12.40' }] }))
    .toEqual({ amount: 12.4, currency: 'CNY', available: true })
  expect(balanceFrom({ is_available: false, balance_infos: [{ currency: 'USD', total_balance: '0.00' }, { currency: 'CNY', total_balance: '-0.01' }] }))
    .toEqual({ amount: 0, currency: 'USD', available: false })
  expect(balanceFrom({ data: [] })).toBeUndefined()
  expect(balanceFrom('no')).toBeUndefined()
})

it('asks only a provider that tells its balance, or the URL it is given', () => {
  expect(balanceUrl('https://api.deepseek.com/v1', {})).toBe('https://api.deepseek.com/user/balance')
  expect(balanceUrl('https://api.example.com/v1', {})).toBeUndefined()
  expect(balanceUrl(undefined, { VIRGA_BALANCE_URL: 'http://127.0.0.1:9910/user/balance' })).toBe('http://127.0.0.1:9910/user/balance')
})

it('warns while some is left, and says when it has run out', () => {
  const at = (amount: number, available = true): ModelBalance => ({ amount, currency: 'CNY', available })
  expect(formatBalance(at(12.4))).toBe('¥12.40')
  expect(formatBalance({ amount: 3, currency: 'EUR', available: true })).toBe('3.00 EUR')
  expect(balanceCheck(at(50), 10)).toMatchObject({ id: 'balance', ok: true, detail: '¥50.00 left on the model account' })
  expect(balanceCheck(at(4.2), 10)).toMatchObject({ ok: false, title: 'The model account is running low', detail: '¥4.20 left on the model account' })
  expect(balanceCheck(at(0, false), 10)).toMatchObject({ ok: false, title: 'The model account has run out' })
})

it('asks at most every ten minutes, and keeps the last answer through a failed read', async () => {
  let clock = 0
  let reads = 0
  let fail = false
  const cached = cachedBalance(async () => {
    reads += 1
    if (fail) throw new Error('down')
    return { amount: reads, currency: 'CNY', available: true }
  }, () => clock)
  expect(await cached()).toMatchObject({ amount: 1 })
  clock = 5 * 60_000
  expect(await cached()).toMatchObject({ amount: 1 })
  clock = 11 * 60_000
  fail = true
  expect(await cached()).toMatchObject({ amount: 1 })
  expect(reads).toBe(2)
})

it('keeps the last balance through a refused read', async () => {
  let status = 200
  const fetcher: typeof fetch = async () => status === 200 ? Response.json({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '5' }] }) : new Response('', { status })
  const env = { VIRGA_BALANCE_URL: 'http://127.0.0.1:1/user/balance', TNEGA_API_KEY: 'sk-mock' }
  expect(await modelBalance(env, fetcher)).toMatchObject({ amount: 5 })
  status = 500
  await expect(modelBalance(env, fetcher)).rejects.toThrow(/500/)
})
