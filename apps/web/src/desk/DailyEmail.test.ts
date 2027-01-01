// @vitest-environment jsdom
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../lib/api'
import { DailyEmail, hoursHere, localTime } from './DailyEmail'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('shows each UTC hour as the time here, half-hour zones too, from local midnight', () => {
  // Halifax in winter: UTC-4, getTimezoneOffset() = 240.
  expect(localTime(13, 240)).toBe('9:00')
  expect(localTime(2, 240)).toBe('22:00')
  // India: UTC+5:30.
  expect(localTime(7, -330)).toBe('12:30')
  expect(hoursHere(240)[0]).toBe(4)
  expect(localTime(hoursHere(-330)[0], -330)).toBe('0:30')
  expect(new Set(hoursHere(-330)).size).toBe(24)
})

it('saves the daily email, and stops it', async () => {
  vi.spyOn(api, 'deskDigest').mockResolvedValue({ email: null, hour: 8, available: true })
  const set = vi.spyOn(api, 'deskSetDigest').mockImplementation(async digest => ({ email: digest.email, hour: digest.hour ?? 8, available: true }))
  render(createElement(DailyEmail))
  fireEvent.change(await screen.findByLabelText('Send to'), { target: { value: 'me@example.com' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(set).toHaveBeenCalledWith(expect.objectContaining({ email: 'me@example.com' })))
  expect(await screen.findByText(/writes to me@example.com/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Stop the email' }))
  await waitFor(() => expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ email: null })))
})

it('says the server cannot send mail yet', async () => {
  vi.spyOn(api, 'deskDigest').mockResolvedValue({ email: null, hour: 8, available: false })
  render(createElement(DailyEmail))
  expect(await screen.findByText(/cannot send mail yet/)).toBeTruthy()
  expect(screen.queryByLabelText('Send to')).toBeNull()
})
