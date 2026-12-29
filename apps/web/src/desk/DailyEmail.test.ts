// @vitest-environment jsdom
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../lib/api'
import { DailyEmail, localHour, utcHour } from './DailyEmail'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('turns the hour here into the server\'s UTC hour and back', () => {
  // Halifax in winter: UTC-4, getTimezoneOffset() = 240.
  expect(localHour(13, 240)).toBe(9)
  expect(utcHour(9, 240)).toBe(13)
  expect(utcHour(22, 240)).toBe(2)
  expect(localHour(1, -60)).toBe(2)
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
