import { z } from 'zod'
import { readAnswer } from '@permitzip/bim-editor/contracts/read-answer'
import type { bookingAsk } from '../src/booking-contract'

export type Request = z.input<typeof bookingAsk>
export function postBooking(body: Request, signal?: AbortSignal) {
  return fetch('/api/booking', {
    method: 'POST',
    credentials: ['pictures', 'scene', 'reserve', 'info', 'slots', 'join'].includes(body.action) ? 'omit' : 'same-origin',
    headers: { 'content-type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(45000),
  })
}
export function ask<T>(body: Request, schema: z.ZodType<T>) {
  return readAnswer(postBooking(body), schema, 'load meeting details')
}
export const ok = z.looseObject({ ok: z.literal(true) })
export const message = (error: unknown) => (error instanceof Error ? error.message : 'Please try again.')
export const team = new URLSearchParams(location.search).get('team') ?? ''
export const key = location.hash.slice(1)
