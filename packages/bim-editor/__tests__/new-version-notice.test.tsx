/**
 * An open tab keeps running the page code it loaded, however many times the app
 * is deployed since. It has to say so, without ever reloading by itself or
 * letting a reload drop an edit.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { EditorPageBuildPort } from '@permitzip/bim-editor-host'
import { setReloadPageHandlerForTest } from '../src/editor/contributions/chunk-error'
import { NewVersionNotice, reloadWaitReason } from '../src/editor/page-build/NewVersionNotice'
import { PAGE_BUILD_CHECK_MS, PAGE_BUILD_RECHECK_MS } from '../src/editor/page-build/useNewPageBuild'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'

const reload = jest.fn()
const sendPaused = jest.fn()

function serving(first: () => ReturnType<typeof jsonAnswer>) {
  const server = { answer: first, asked: 0 }
  const port: EditorPageBuildPort = {
    running: () => 'build-a',
    read: async () => { server.asked++; return server.answer() },
  }
  return { server, port }
}

function open(port: EditorPageBuildPort | undefined, waitReason: () => string | null = () => null) {
  const at = (connected: boolean) => <NewVersionNotice port={port} connected={connected} sendPaused={sendPaused} waitReason={waitReason} />
  const view = render(at(true))
  const line = async (connected: boolean) => { await act(async () => view.rerender(at(connected))) }
  return { reconnect: async () => { await line(false); await line(true) } }
}

const settle = (ms = 0) => act(async () => { await jest.advanceTimersByTimeAsync(ms) })
const notice = () => screen.queryByTestId('new-version-notice')
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

beforeEach(() => {
  jest.useFakeTimers()
  reload.mockReset()
  sendPaused.mockReset()
  setReloadPageHandlerForTest(reload)
})
afterEach(() => {
  cleanup()
  setReloadPageHandlerForTest(null)
  jest.useRealTimers()
})

it('says nothing while the server has the build this tab runs', async () => {
  const { server, port } = serving(() => jsonAnswer({ build: 'build-a' }))
  const tab = open(port)
  await tab.reconnect()
  await settle(PAGE_BUILD_CHECK_MS)
  expect(server.asked).toBeGreaterThanOrEqual(3)
  expect(notice()).toBeNull()
})

it('offers to reload when the server comes back with another build, and never reloads by itself', async () => {
  const { server, port } = serving(() => jsonAnswer({ build: 'build-a' }))
  const tab = open(port)
  await settle()
  server.answer = () => jsonAnswer({ build: 'build-b' })
  await tab.reconnect()
  expect(notice()).toHaveTextContent('A new version of MutinyBIM is ready')
  expect(screen.getByRole('status')).toBeInTheDocument()
  await settle(3 * PAGE_BUILD_CHECK_MS)
  expect(reload).not.toHaveBeenCalled()
  press('Reload')
  expect(sendPaused).toHaveBeenCalledTimes(1)
  expect(reload).toHaveBeenCalledTimes(1)
})

it('notices a deploy that never dropped the connection, on return to the tab or within ten minutes', async () => {
  const { server, port } = serving(() => jsonAnswer({ build: 'build-a' }))
  open(port)
  await settle()
  server.answer = () => jsonAnswer({ build: 'build-b' })
  fireEvent(document, new Event('visibilitychange'))
  await settle()
  expect(server.asked).toBe(1)
  await settle(PAGE_BUILD_RECHECK_MS)
  fireEvent(document, new Event('visibilitychange'))
  await settle()
  expect(notice()).not.toBeNull()
  press('Not now')
  server.answer = () => jsonAnswer({ build: 'build-c' })
  await settle(PAGE_BUILD_CHECK_MS)
  expect(notice()).not.toBeNull()
})

it('stays dismissed for that build and shows once more for the next', async () => {
  const { server, port } = serving(() => jsonAnswer({ build: 'build-b' }))
  const tab = open(port)
  await settle()
  press('Not now')
  expect(notice()).toBeNull()
  await tab.reconnect()
  expect(notice()).toBeNull()
  server.answer = () => jsonAnswer({ build: 'build-c' })
  await tab.reconnect()
  expect(notice()).not.toBeNull()
  press('Not now')
  server.answer = () => jsonAnswer({ build: 'build-b' })
  await tab.reconnect()
  expect(notice()).toBeNull()
  expect(reload).not.toHaveBeenCalled()
})

it.each([
  ['an older server without the address', () => jsonAnswer({ error: 'Not here' }, 404)],
  ['an answer with no build in it', () => jsonAnswer({ version: 2 })],
  ['an empty build', () => jsonAnswer({ build: '' })],
  ['a server error', () => jsonAnswer({ error: 'Down' }, 503)],
  ['no answer', () => { throw new TypeError('Failed to fetch') }],
])('says nothing after %s', async (_name, answer) => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  const { server, port } = serving(answer)
  open(port)
  await settle()
  expect(server.asked).toBe(1)
  expect(notice()).toBeNull()
})

it("doesn't ask when the page doesn't know its own build, or the host has no such port", async () => {
  const { server, port } = serving(() => jsonAnswer({ build: 'build-b' }))
  open({ ...port, running: () => null })
  open(undefined)
  await settle()
  expect(server.asked).toBe(0)
  expect(notice()).toBeNull()
})

it('keeps the tab open while an edit is still saving, then lets the person reload', async () => {
  const { port } = serving(() => jsonAnswer({ build: 'build-b' }))
  let pending = 0
  // A paused nudge becomes an edit on its way only when Reload is pressed.
  sendPaused.mockImplementationOnce(() => { pending = 1 })
  open(port, () => reloadWaitReason({ status: 'live', save: { pending }, midTool: false }))
  await settle()
  press('Reload')
  expect(reload).not.toHaveBeenCalled()
  expect(screen.getByTestId('new-version-detail')).toHaveTextContent('Your latest edits are still saving')
  pending = 0
  await settle(1000)
  expect(screen.getByTestId('new-version-detail')).toHaveTextContent('Reload to use it')
  expect(reload).not.toHaveBeenCalled()
  press('Reload')
  expect(reload).toHaveBeenCalledTimes(1)
})

it('waits for unsaved edits, a tool in use and a lost connection, and only those', () => {
  const idle = { status: 'live', save: { pending: 0 }, midTool: false } as const
  expect(reloadWaitReason(idle)).toBeNull()
  expect(reloadWaitReason({ ...idle, status: 'read_only' })).toBeNull()
  expect(reloadWaitReason({ ...idle, status: 'offline', save: { pending: 2 } })).toMatch(/aren't saved yet.*Keep this tab open/)
  expect(reloadWaitReason({ ...idle, status: 'degraded', save: { pending: 1 } })).toMatch(/still saving/)
  expect(reloadWaitReason({ ...idle, midTool: true })).toMatch(/Finish it, or press Esc/)
  expect(reloadWaitReason({ ...idle, status: 'offline' })).toMatch(/connection is down/)
})

it('is offered by the standalone host only when the app hands it a build to compare', () => {
  const { port } = serving(() => jsonAnswer({ build: 'build-a' }))
  expect(createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' }).data.pageBuild).toBeUndefined()
  expect(createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync', pageBuild: port }).data.pageBuild).toBe(port)
})
