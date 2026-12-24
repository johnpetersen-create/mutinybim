import { createElement } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { toast } from 'sonner'
import { GuestLink } from '../client/GuestLink'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const originalFetch = globalThis.fetch
const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const writeText = jest.fn()
const active = { revision: 4, expires: Date.now() + 7_200_000 }
const snapshot = { ...active, key: 'g'.repeat(43) }
const link = (modelId: string) => createElement(GuestLink, { modelId })
const copy = () => screen.getByRole('button', { name: /Copy guest link/ })
const end = () => screen.queryByRole('button', { name: 'End link' })
const focus = () => window.dispatchEvent(new Event('focus'))
const reply = (link: typeof active | null) => ({ ok: true, json: async () => ({ active: link }) })

beforeEach(() => {
  jest.clearAllMocks()
  writeText.mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
})
afterEach(() => {
  globalThis.fetch = originalFetch
  if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
})

test('focus during snapshot creation cannot hide End link and coalesces into one later status check', async () => {
  const pending = Promise.withResolvers<ReturnType<typeof reply>>()
  let ready = false
  const request = jest.fn().mockImplementation((path: string) => path.endsWith('/copy') ? pending.promise : Promise.resolve(reply(ready ? active : null)))
  globalThis.fetch = request
  await act(async () => { render(link('hall')) })
  fireEvent.click(copy())
  await act(async () => { focus(); focus() })
  ready = true
  await act(async () => { pending.resolve(reply(snapshot)) })
  expect(end()).toBeEnabled()
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    '/api/models/hall/walk/status', '/api/models/hall/walk/copy', '/api/models/hall/walk/status',
  ])
  expect(writeText).toHaveBeenCalledWith(location.origin + '/walk#' + snapshot.key)
})

test('old status replies cannot hide a newly copied link or restore one that was ended', async () => {
  const beforeCopy = Promise.withResolvers<ReturnType<typeof reply>>()
  const beforeEnd = Promise.withResolvers<ReturnType<typeof reply>>()
  globalThis.fetch = jest.fn().mockReturnValueOnce(beforeCopy.promise).mockResolvedValueOnce(reply(snapshot))
    .mockReturnValueOnce(beforeEnd.promise).mockResolvedValueOnce(reply(null))
  render(link('hall'))
  await act(async () => { fireEvent.click(copy()) })
  await act(async () => { beforeCopy.resolve(reply(null)) })
  expect(end()).toBeEnabled()
  focus()
  await act(async () => { fireEvent.click(screen.getByText('End link')) })
  await act(async () => { beforeEnd.resolve(reply(active)) })
  expect(end()).toBeNull()
})

test('project changes reset controls and discard a pending copy and its deferred focus check', async () => {
  const pending = Promise.withResolvers<ReturnType<typeof reply>>()
  globalThis.fetch = jest.fn().mockResolvedValueOnce(reply(active)).mockReturnValueOnce(pending.promise)
    .mockResolvedValue(reply(null))
  const view = render(link('hall'))
  await screen.findByText('End link')
  fireEvent.click(copy())
  focus()
  view.rerender(link('office'))
  expect(end()).toBeNull()
  expect(copy()).toBeEnabled()
  await act(async () => { pending.resolve(reply(snapshot)) })
  expect(writeText).not.toHaveBeenCalled()
  expect(toast.success).not.toHaveBeenCalled()
  expect(globalThis.fetch).toHaveBeenCalledTimes(3)
  expect(globalThis.fetch).toHaveBeenLastCalledWith('/api/models/office/walk/status', { method: 'POST' })
})

test('pending end excludes copy, coalesces focus and cannot be undone by a pre-end refresh', async () => {
  const pending = Promise.withResolvers<ReturnType<typeof reply>>()
  globalThis.fetch = jest.fn().mockResolvedValueOnce(reply(active)).mockReturnValueOnce(pending.promise)
    .mockResolvedValue(reply(null))
  render(link('hall'))
  fireEvent.click(await screen.findByText('End link'))
  expect(copy()).toBeDisabled()
  fireEvent.click(copy())
  focus()
  expect(globalThis.fetch).toHaveBeenCalledTimes(2)
  await act(async () => { pending.resolve(reply(null)) })
  expect(globalThis.fetch).toHaveBeenCalledTimes(3)
  expect(copy()).toBeEnabled()
  expect(end()).toBeNull()
})

test('a copy excludes End through the clipboard prompt and refreshes after it closes', async () => {
  const clipboardWrite = Promise.withResolvers<void>()
  writeText.mockReturnValueOnce(clipboardWrite.promise)
  globalThis.fetch = jest.fn().mockResolvedValueOnce(reply(active)).mockResolvedValueOnce(reply(snapshot))
    .mockResolvedValue(reply(active))
  render(link('hall'))
  await screen.findByText('End link')
  await act(async () => { fireEvent.click(copy()) })
  expect(writeText).toHaveBeenCalledTimes(1)
  expect(end()).toBeDisabled()
  fireEvent.click(screen.getByText('End link'))
  focus()
  expect(globalThis.fetch).toHaveBeenCalledTimes(2)
  await act(async () => { clipboardWrite.resolve() })
  expect(globalThis.fetch).toHaveBeenCalledTimes(3)
  expect(globalThis.fetch).toHaveBeenLastCalledWith('/api/models/hall/walk/status', { method: 'POST' })
  expect(end()).toBeEnabled()
})
