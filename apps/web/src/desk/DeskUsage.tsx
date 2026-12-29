import { useEffect, useState } from 'react'
import type { DeskCheck, DeskUsage as Usage } from '@virga/client/desk'
import { api } from '../lib/api'
import type { DeskData } from './DeskApp'
import { deskHash } from './model'

/** `2026-12` → `December 2026`. */
export function monthTitle(month: string): string {
  const [year = '1970', number = '01'] = month.split('-')
  return new Date(Date.UTC(Number(year), Number(number) - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

/** The month before or after `month`, as `YYYY-MM`. */
export function shiftMonth(month: string, by: number): string {
  const [year = '1970', number = '01'] = month.split('-')
  return new Date(Date.UTC(Number(year), Number(number) - 1 + by, 1)).toISOString().slice(0, 7)
}

/** Tokens in plain words: "8,400", "1.2 million", "3 billion". */
export function tokenWords(tokens: number): string {
  if (tokens >= 1_000_000_000) return `${trim(tokens / 1_000_000_000)} billion`
  if (tokens >= 1_000_000) return `${trim(tokens / 1_000_000)} million`
  return Math.round(tokens).toLocaleString('en-US')
}
function trim(value: number): string {
  return value >= 100 ? Math.round(value).toString() : value.toFixed(value >= 10 ? 1 : 2).replace(/\.?0+$/, '')
}

export function costWords(cost: { amount: number; currency: string }): string {
  try {
    return cost.amount.toLocaleString('en-US', { style: 'currency', currency: cost.currency, maximumFractionDigits: 2 })
  } catch {
    return `${cost.amount.toFixed(2)} ${cost.currency}`
  }
}

/** Every day of `month` up to its last (or `through`, for the month under way), with no use as zero. */
export function everyDay(month: string, days: Usage['days'], through?: string): Usage['days'] {
  const [year = '1970', number = '01'] = month.split('-')
  const last = new Date(Date.UTC(Number(year), Number(number), 0)).getUTCDate()
  const upTo = through?.startsWith(month) ? Math.min(last, Number(through.slice(8, 10))) : last
  const byDay = new Map(days.map(day => [day.day, day]))
  return Array.from({ length: upTo }, (_, index) => {
    const day = `${month}-${String(index + 1).padStart(2, '0')}`
    return byDay.get(day) ?? { day, works: { tokens: 0, minutes: 0 }, coordinator: { tokens: 0, minutes: 0 } }
  })
}

function hoursWords(minutes: number): string {
  const whole = Math.round(minutes)
  if (whole < 60) return whole === 1 ? '1 minute' : `${whole} minutes`
  const hours = Math.floor(whole / 60)
  const rest = whole % 60
  return `${hours === 1 ? '1 hour' : `${hours} hours`}${rest ? ` ${rest} min` : ''}`
}

/**
 * Usage (desk.md, "Usage"): what the Desk used this month, against its cap.
 * The owner's page; the cap and the price are set in Rules.
 */
export function DeskUsage({ data, usageAt }: { data: DeskData; usageAt: number }) {
  if (data.snapshot.role === 'member') {
    return <div className="d-page d-usage"><p className="d-meta">What the Desk used is its owner&apos;s to see.</p></div>
  }
  return <OwnerUsage data={data} usageAt={usageAt} />
}

function OwnerUsage({ data, usageAt }: { data: DeskData; usageAt: number }) {
  const today = new Date(data.now).toISOString().slice(0, 10)
  const thisMonth = today.slice(0, 7)
  const [month, setMonth] = useState(thisMonth)
  const [usage, setUsage] = useState<Usage | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [table, setTable] = useState(false)
  // The model account's balance, when the server can read it (health line `balance`).
  const [balance, setBalance] = useState<DeskCheck | undefined>()
  useEffect(() => {
    const abort = new AbortController()
    api.deskHealth(abort.signal).then(result => setBalance(result.checks.find(check => check.id === 'balance')), () => undefined)
    return () => abort.abort()
  }, [usageAt])
  useEffect(() => {
    const abort = new AbortController()
    api.deskUsage(month, abort.signal).then(
      result => { setUsage(result); setError(undefined) },
      caught => { if (!abort.signal.aborted) setError(caught instanceof Error ? caught.message : String(caught)) },
    )
    return () => abort.abort()
  }, [month, usageAt])

  const shown = usage?.month === month ? usage : undefined
  const works = shown ? shown.days.reduce((sum, day) => sum + day.works.tokens, 0) : 0
  const share = shown && shown.tokens > 0 ? Math.round((works / shown.tokens) * 100) : undefined
  const peak = shown ? Math.max(1, ...shown.days.map(day => day.works.tokens + day.coordinator.tokens)) : 1
  const used = shown?.cap ? Math.min(100, Math.round((shown.tokens / shown.cap) * 100)) : undefined
  const current = month === thisMonth
  const bars = shown ? everyDay(month, shown.days, today) : []
  const turn = (by: number) => { setError(undefined); setMonth(shiftMonth(month, by)) }

  return (
    <div className="d-page d-usage">
      <section className="d-part" aria-labelledby="d-usage-month">
        <div className="d-part-head">
          <h2 id="d-usage-month">{monthTitle(month)}</h2>
          <button type="button" className="d-btn quiet small" aria-label={`Earlier: ${monthTitle(shiftMonth(month, -1))}`} onClick={() => turn(-1)}>Earlier</button>
          <button type="button" className="d-btn quiet small" disabled={current} aria-label={`Later: ${monthTitle(shiftMonth(month, 1))}`} onClick={() => turn(1)}>Later</button>
        </div>
        {error && <div className="d-notice err" role="alert"><div className="grow"><span>{error}</span></div></div>}
        {!shown && !error && <p className="d-meta" role="status">Reading usage…</p>}
        {shown && (
          <div className="d-card d-usage-card">
            <p className="d-usage-total">{tokenWords(shown.tokens)} tokens</p>
            {/* The model account's balance, so credit running out is seen before it does (health line `balance`). */}
            {current && balance && <p className={balance.ok ? 'd-meta' : 'd-usage-capped'}>{balance.ok ? balance.detail ?? balance.title : `${balance.title}${balance.detail ? `: ${balance.detail}` : ''}${balance.fix ? `. ${balance.fix}` : ''}`}</p>}
            <p className="d-meta">
              {shown.cost ? <>About {costWords(shown.cost)} · </> : null}
              {hoursWords(shown.minutes)} of work
              {share !== undefined ? <> · {share}% by Works, the rest by Virga&apos;s own conversation</> : null}
            </p>
            {shown.cap !== undefined && used !== undefined && (
              <div className="d-usage-cap">
                <div className={`d-usage-track${shown.capped ? ' full' : ''}`} role="meter" aria-label="This month's cap" aria-valuemin={0} aria-valuemax={100} aria-valuenow={used} aria-valuetext={`${used}% of ${tokenWords(shown.cap)} tokens`}>
                  <span style={{ width: `${used}%` }} />
                </div>
                <p className={shown.capped ? 'd-usage-capped' : 'd-meta'}>
                  {shown.capped
                    ? `The cap of ${tokenWords(shown.cap)} tokens is used up. New Work waits until next month or a higher cap; Work already running finishes.`
                    : `${used}% of the ${tokenWords(shown.cap)} token cap.`}
                </p>
              </div>
            )}
            {current && (
              <div className="d-actions">
                <button type="button" className={`d-btn small${shown.capped ? ' primary' : ''}`} onClick={() => data.go({ page: 'rules' })}>
                  {shown.cap === undefined ? 'Set a monthly cap' : 'Change the cap'}
                </button>
                {!shown.cost && <span className="d-meta">Add the price per million tokens in Rules to see a cost.</span>}
              </div>
            )}
          </div>
        )}
      </section>

      {shown?.works && shown.works.length > 0 && (
        <section className="d-part" aria-labelledby="d-usage-works">
          <div className="d-part-head"><h2 id="d-usage-works">Works that used the most</h2></div>
          <ol className="d-usage-works">
            {shown.works.map(entry => (
              <li key={entry.workId}>
                <a href={deskHash({ page: 'work', workId: entry.workId })}>{entry.title}</a>
                <span className="d-meta">{tokenWords(entry.tokens)} tokens{entry.cost ? ` · about ${costWords(entry.cost)}` : ''} · {hoursWords(entry.minutes)}</span>
              </li>
            ))}
          </ol>
        </section>
      )}

      {shown && shown.days.length > 0 && (
        <section className="d-part" aria-labelledby="d-usage-days">
          <div className="d-part-head">
            <h2 id="d-usage-days">By day</h2>
            <button type="button" className="d-btn quiet small" aria-pressed={table} onClick={() => setTable(value => !value)}>{table ? 'Show as bars' : 'Show as a table'}</button>
          </div>
          {table
            ? (
              <table className="d-usage-table">
                <thead><tr><th scope="col">Day</th><th scope="col">Works</th><th scope="col">Conversation</th><th scope="col">Minutes</th></tr></thead>
                <tbody>
                  {shown.days.map(day => (
                    <tr key={day.day}><th scope="row">{day.day.slice(8)}</th><td>{day.works.tokens.toLocaleString('en-US')}</td><td>{day.coordinator.tokens.toLocaleString('en-US')}</td><td>{Math.round(day.works.minutes + day.coordinator.minutes)}</td></tr>
                  ))}
                </tbody>
              </table>
            )
            : (
              <ol className="d-usage-bars" aria-label="Tokens by day">
                {bars.map(day => {
                  const total = day.works.tokens + day.coordinator.tokens
                  const label = `${monthTitle(month).split(' ')[0]} ${Number(day.day.slice(8))}: ${tokenWords(total)} tokens`
                  return (
                    <li key={day.day} title={label} aria-label={label}>
                      <span className="d-usage-bar" style={{ height: `${Math.max(total > 0 ? 3 : 0, (total / peak) * 100)}%` }} />
                      <span className="d-usage-day" aria-hidden>{Number(day.day.slice(8))}</span>
                    </li>
                  )
                })}
              </ol>
            )}
        </section>
      )}
    </div>
  )
}
