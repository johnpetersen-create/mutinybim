/** @jest-environment jsdom */
import { createElement } from 'react'
import { Decision, ReviewChoices, ReviewProgress, type BranchReview } from '../client/Decision'
import { act, fireEvent, render, renderHook } from '@testing-library/react'
import { onReviewRoute, useCurrentReview } from '../client/useCurrentReview'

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

test('the editor explains each wait and gives the comparison its space once verified', () => {
  const progress = (state: 'pending' | 'current' | 'retrying' | 'lost', connecting = false) =>
    createElement(ReviewProgress, { state, connecting })
  const view = render(progress('pending', true))
  expect(view.getByRole('status').textContent).toMatch(/Connecting to the working copy/)
  expect(view.getByRole('link', { name: 'Back to Approvals' }).getAttribute('href')).toBe('/approvals')
  view.rerender(progress('pending'))
  expect(view.getByRole('status').textContent).toMatch(/access and both revisions/)
  expect(view.queryByRole('button')).toBeNull()
  view.rerender(progress('current'))
  expect(view.container.childElementCount).toBe(0)
  view.rerender(progress('retrying'))
  expect(view.getByRole('status').textContent).toMatch(/Decisions paused/)
  view.rerender(progress('lost'))
  expect(view.getByRole('alert').textContent).toMatch(/checked again/)
  expect(view.getByRole('link', { name: 'Reopen from Approvals' }).getAttribute('href')).toBe('/approvals')
  expect(view.queryByRole('button')).toBeNull()
})

test('only the addressed review follows the user between sheet and model', () => {
  const matches = (search: string, pathname = '/m/workshop') =>
    onReviewRoute({ pathname, search }, 'workshop', 'west', 'issued')
  const review = 'branch=west&approval=issued'
  expect(matches(review + '&sheet=M101')).toBe(true)
  expect(matches('?view=3d&' + review, '/m/workshop/')).toBe(true)
  expect(matches(review, '/m/other')).toBe(false)
  expect(matches('branch=west')).toBe(false)
  expect(matches('branch=east&approval=issued')).toBe(false)
  expect(matches('branch=west&approval=replaced')).toBe(false)
  expect(matches(review + '&branch=east')).toBe(false)
  expect(matches(review + '&approval=replaced')).toBe(false)
})

const detail: BranchReview = {
  id: 'request', version: 'issued', model: { id: 'school', name: 'West', revision: 4, branchId: 'west' },
  review: { project: 'Workshop', firm: 'Studio', title: 'Access', reason: 'Service aisle',
    location: 'Roof', effect: 'Review this copy', status: 'Waiting', mainRevision: 2, groups: [] },
  actions: [{ key: 'answer', operationId: 'operation', confirmation: 'form', label: 'Submit decision',
    choices: [{ key: 'yes', label: 'Approve' }, { key: 'no', label: 'Decline' }] }],
}

function Review({ request = detail }: { request?: BranchReview }) {
  const state = useCurrentReview('/drawing', request.version)
  return createElement(ReviewChoices, { detail: state === 'current' || state === 'retrying' ? request : undefined },
    state === 'current' ? createElement(Decision, { detail: request }) : null)
}

test('an unsent choice survives a slow recheck only after the same review qualifies again', async () => {
  globalThis.fetch = jest.fn(slow).mockResolvedValueOnce(answer(true)).mockImplementationOnce(slow)
    .mockResolvedValue(answer(true)) as never
  const view = render(createElement(Review))
  const submitted = jest.fn()
  view.container.addEventListener('submit', submitted)
  await advance(0)
  fireEvent.click(view.getByLabelText('Decline'))
  await advance(18_000)
  expect(view.queryByRole('button')).toBeNull()
  await advance(2000)
  expect((view.getByLabelText('Decline') as HTMLInputElement).checked).toBe(true)
  expect((view.getByLabelText('Approve') as HTMLInputElement).checked).toBe(false)
  expect(submitted).not.toHaveBeenCalled()
  view.rerender(createElement(Review, { request: { ...detail, version: 'replacement' } }))
  expect(view.queryByRole('button')).toBeNull()
  await advance(0)
  expect(view.queryByRole('radio', { checked: true })).toBeNull()
})

test('leaving a copy drops an unsent approval even when the same review is reopened', async () => {
  globalThis.fetch = jest.fn().mockResolvedValue(answer(true))
  const view = render(createElement(Review))
  await advance(0)
  fireEvent.click(view.getByLabelText('Approve'))
  expect((view.getByLabelText('Approve') as HTMLInputElement).checked).toBe(true)
  view.rerender(createElement(Review, { request: { ...detail, version: '' } }))
  expect(view.queryByRole('button')).toBeNull()
  view.rerender(createElement(Review, { request: detail }))
  await advance(0)
  expect(view.queryByRole('radio', { checked: true })).toBeNull()
})
