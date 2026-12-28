/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { reviewProgressNamespace } from '@permitzip/bim-editor/host'
import type { EditorPreferenceValue } from '@permitzip/bim-editor-host'
import { memoryPreferences } from '@permitzip/bim-editor/host/local'
import { hostedReviewPreferences } from '../client/review-preferences'

const originalFetch = globalThis.fetch
const defaults: { readonly marker: EditorPreferenceValue } = { marker: null }
afterEach(() => { globalThis.fetch = originalFetch })

it('uses the account API only for Main in this signed-in account and keeps other scopes in the tab', async () => {
  const marker = { versionId: 'v1', revision: 1 }
  const newer = { versionId: 'v2', revision: 2 }
  const reads = jest.fn(async (_url: string, init?: RequestInit) => ({
    ok: true, json: async () => ({ marker: init?.method === 'POST' ? newer : marker }),
  } as Response))
  globalThis.fetch = reads as typeof fetch
  const input = { userId: 'reviewer', modelId: 'main-model', providerId: 'host' }
  const store = hostedReviewPreferences(memoryPreferences(), input)
  function Scope({ modelId, userId = input.userId }: { readonly modelId: string; readonly userId?: string }) {
    const key = reviewProgressNamespace(input.providerId, userId, input.modelId, modelId)
    const state = store.usePreferences(key, defaults)
    return <>
      <p>{state.loaded ? JSON.stringify(state.values.marker) : 'Loading'}</p>
      <button onClick={() => void state.set('marker', newer)}>Set marker</button>
    </>
  }
  const view = render(<Scope modelId={input.modelId} />)
  expect(await screen.findByText(JSON.stringify(marker))).toBeInTheDocument()
  expect(reads).toHaveBeenNthCalledWith(1, '/api/hosted/models/main-model/main-review-marker',
    expect.objectContaining({ credentials: 'same-origin', cache: 'no-store', headers: { 'x-expected-user-id': input.userId } }))
  fireEvent.click(screen.getByRole('button', { name: 'Set marker' }))
  expect(await screen.findByText(JSON.stringify(newer))).toBeInTheDocument()
  expect(reads).toHaveBeenNthCalledWith(2, '/api/hosted/models/main-model/main-review-marker',
    expect.objectContaining({ method: 'POST', body: JSON.stringify(newer), headers: expect.objectContaining({ 'x-expected-user-id': input.userId }) }))
  view.rerender(<Scope modelId="branch" />)
  expect(screen.getByText('null')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Set marker' }))
  await waitFor(() => expect(screen.getByText(JSON.stringify(newer))).toBeInTheDocument())
  view.rerender(<Scope modelId={input.modelId} userId="other-reviewer" />)
  expect(screen.getByText('null')).toBeInTheDocument()
  expect(reads).toHaveBeenCalledTimes(2)
})

it('distinguishes a refused account lookup from an unset marker', async () => {
  globalThis.fetch = jest.fn(async () => ({ ok: false, status: 404 }) as Response)
  const store = hostedReviewPreferences(memoryPreferences(), { userId: 'reviewer', modelId: 'main-model', providerId: 'host' })
  function Scope() {
    const state = store.usePreferences(reviewProgressNamespace('host', 'reviewer', 'main-model', 'main-model'), defaults)
    return <p>{!state.loaded ? 'Loading' : state.readUnavailable ? 'Unavailable' : 'Unset'}</p>
  }
  render(<Scope />)
  expect(await screen.findByText('Unavailable')).toBeInTheDocument()
  expect(screen.queryByText('Unset')).toBeNull()
})

it('loads each signed-in namespace afresh and ignores late reads and saves across account and model switches', async () => {
  const replies: Array<(response: Response) => void> = []
  const fetches = jest.fn((_url: string, _options?: RequestInit) => new Promise<Response>((resolve) => replies.push(resolve)))
  globalThis.fetch = fetches as typeof fetch
  const reply = (index: number, versionId: string) => act(async () => {
    replies[index]?.({ ok: true, json: async () => ({ marker: { versionId, revision: 2 } }) } as Response)
  })
  const fallback = memoryPreferences()
  function Scope({ userId, modelId }: { userId: string; modelId: string }) {
    const store = hostedReviewPreferences(fallback, { userId, modelId, providerId: 'host' })
    const state = store.usePreferences(reviewProgressNamespace('host', userId, modelId, modelId), defaults)
    return <>
      <p>{state.loaded ? JSON.stringify(state.values.marker) : 'Loading'}</p>
      <button onClick={() => void state.set('marker', { versionId: 'save', revision: 2 })}>Save</button>
    </>
  }
  const view = render(<Scope userId="a" modelId="model-one" />)
  view.rerender(<Scope userId="b" modelId="model-one" />)
  await reply(1, 'account-b')
  await reply(0, 'account-a')
  expect(screen.getByText(/account-b/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(fetches.mock.calls[2]?.[1]?.headers).toMatchObject({ 'x-expected-user-id': 'b' })
  view.rerender(<Scope userId="b" modelId="model-two" />)
  expect(screen.getByText('Loading')).toBeVisible()
  expect(fetches.mock.calls[2]?.[1]?.signal?.aborted).toBe(true)
  await reply(3, 'second-model')
  await reply(2, 'save')
  expect(screen.getByText(/second-model/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(fetches.mock.calls[4]?.[0]).toContain('/model-two/')
  await reply(4, 'save')
  expect(screen.getByText(/"save"/)).toBeVisible()
})
