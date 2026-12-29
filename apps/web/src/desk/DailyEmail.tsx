import { useEffect, useState } from 'react'
import type { DeskDigest } from '@virga/client/desk'
import { api } from '../lib/api'

/** A UTC hour as the hour it is here ("8:00"), for the picker. */
export function localHour(utcHour: number, offsetMinutes = new Date().getTimezoneOffset()): number {
  return (((utcHour * 60 - offsetMinutes) / 60) % 24 + 24) % 24
}

/** The hour here as the server's UTC hour; half-hour zones round down. */
export function utcHour(local: number, offsetMinutes = new Date().getTimezoneOffset()): number {
  return Math.floor((((local * 60 + offsetMinutes) / 60) % 24 + 24) % 24)
}

/**
 * The owner's daily email (desk.md, "Away from the screen"): what finished, what needs you and
 * what waits, once a day. Only when this server can send mail; otherwise one line says so.
 */
export function DailyEmail() {
  const [digest, setDigest] = useState<DeskDigest | undefined>()
  const [email, setEmail] = useState('')
  const [hour, setHour] = useState(8)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | undefined>()
  useEffect(() => {
    const abort = new AbortController()
    api.deskDigest(abort.signal).then(result => {
      setDigest(result)
      setEmail(result.email ?? '')
      setHour(Math.floor(localHour(result.hour)))
    }, () => undefined)
    return () => abort.abort()
  }, [])
  if (!digest) return null
  const save = async (next: string | null) => {
    setBusy(true)
    setSaid(undefined)
    try {
      const result = await api.deskSetDigest({ email: next, hour: utcHour(hour) })
      setDigest(result)
      setEmail(result.email ?? '')
      setSaid(result.email ? `Each day at ${hour}:00 it writes to ${result.email}.` : 'No daily email.')
    } catch (error) {
      setSaid(error instanceof Error ? error.message : 'It could not be saved.')
    } finally {
      setBusy(false)
    }
  }
  const changed = (digest.email ?? '') !== email.trim() || Math.floor(localHour(digest.hour)) !== hour
  return (
    <section className="d-part" aria-label="A daily email">
      <div className="d-part-head"><h2>A daily email</h2></div>
      {!digest.available
        ? <p className="d-part-note">This server cannot send mail yet. Whoever runs it sets VIRGA_SMTP_URL, and then you can have one email a day with what finished, what needs you and what waits.</p>
        : (
          <form className="d-card d-form" onSubmit={event => { event.preventDefault(); void save(email.trim() || null) }}>
            <p className="d-card-note">Once a day: what finished, what needs you and what waits. Nothing when there is nothing.</p>
            <div className="d-pair">
              <label className="d-label"><span>Send to</span><input className="d-field" type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={event => setEmail(event.target.value)} /></label>
              <label className="d-label"><span>At, your time</span>
                <select className="d-field" value={hour} onChange={event => setHour(Number(event.target.value))}>
                  {Array.from({ length: 24 }, (_, at) => <option key={at} value={at}>{at}:00</option>)}
                </select>
              </label>
            </div>
            <div className="d-actions">
              <button type="submit" className="d-btn primary" disabled={busy || !changed}>Save</button>
              {digest.email && <button type="button" className="d-btn quiet" disabled={busy} onClick={() => void save(null)}>Stop the email</button>}
            </div>
            {said && <p className="d-card-note" role="status">{said}</p>}
          </form>
        )}
    </section>
  )
}
