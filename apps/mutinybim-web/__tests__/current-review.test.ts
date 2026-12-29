/** @jest-environment jsdom */
import { act, renderHook } from '@testing-library/react'
import { useCurrentReview } from '../client/useCurrentReview'

const original = globalThis.fetch
const answer = (current: boolean, status = 200) =>
  ({ status, ok: status === 200, json: async () => ({ current }) }) as Response
const slow = (_url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
  init.signal?.addEventListener('abort', () => reject(new DOMException('Timed out', 'AbortError')))
})
const advance = async (ms: number) => { await act(async () => { await jest.advanceTimersByTimeAsync(ms) }) }

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => {
  globalThis.fetch = original
  jest.useRealTimers()
})

test('a slow poll removes an existing decision until the same revision qualifies again', async () => {
  const get = jest.fn(slow).mockResolvedValueOnce(answer(true)).mockImplementationOnce(slow).mockResolvedValueOnce(answer(true))
  globalThis.fetch = get as never
  const { result } = renderHook(() => useCurrentReview('/drawing', 'issued'))
  await advance(0)
  expect(result.current).toBe('current')
  await advance(18_000)
  expect(result.current).toBe('retrying')
  await advance(1999)
  expect(get).toHaveBeenCalledTimes(2)
  await advance(1)
  expect(get).toHaveBeenLastCalledWith('/drawing', expect.objectContaining({
    headers: { 'x-approval-version': 'issued' }, cache: 'no-store', credentials: 'same-origin',
  }))
  expect(result.current).toBe('current')
})

test.each([['stale', answer(false)], ['revoked', answer(false, 403)], ['slow again', null]] as const)(
  '%s on retry leaves decisions unavailable without further polling', async (_, reply) => {
    const get = jest.fn(slow).mockImplementationOnce(slow)
    if (reply) get.mockResolvedValueOnce(reply)
    globalThis.fetch = get as never
    const { result } = renderHook(() => useCurrentReview('/drawing', 'issued'))
    await advance(60_000)
    expect(result.current).toBe('lost')
    expect(get).toHaveBeenCalledTimes(2)
  },
)

test('leaving the copy cancels recovery and an explicit refusal never retries', async () => {
  const get = jest.fn(slow).mockImplementationOnce(slow).mockResolvedValueOnce(answer(false, 403))
  globalThis.fetch = get as never
  const { result, rerender } = renderHook((enabled: boolean) => useCurrentReview('/drawing', enabled ? 'issued' : undefined),
    { initialProps: true })
  await advance(8000)
  expect(result.current).toBe('retrying')
  rerender(false)
  await advance(30_000)
  expect(result.current).toBe('pending')
  expect(get).toHaveBeenCalledTimes(1)
  rerender(true)
  await advance(30_000)
  expect(result.current).toBe('lost')
  expect(get).toHaveBeenCalledTimes(2)
})

test.each([['/other', 'issued'], ['/drawing', 'revised']])(
  'a different copy or version waits for its own check (%s, %s)', async (url, version) => {
    const get = jest.fn(slow).mockResolvedValueOnce(answer(true))
    globalThis.fetch = get as never
    const { result, rerender } = renderHook(
      ([path, id]: [string, string]) => useCurrentReview(path, id), { initialProps: ['/drawing', 'issued'] },
    )
    await advance(0)
    expect(result.current).toBe('current')
    rerender([url, version])
    expect(result.current).toBe('pending')
    rerender(['/drawing', 'issued'])
    expect(result.current).toBe('pending')
    expect(get).toHaveBeenCalledTimes(3)
  },
)
