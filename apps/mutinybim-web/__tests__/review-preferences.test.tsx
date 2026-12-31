/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { reviewProgressNamespace } from '@permitzip/bim-editor/host'
import type { EditorPreferenceValue } from '@permitzip/bim-editor-host'
import { memoryPreferences } from '@permitzip/bim-editor/host/local'
import { hostedReviewPreferences } from '../client/review-preferences'

const originalFetch = globalThis.fetch
const defaults: { readonly marker: EditorPreferenceValue } = { marker: null }
afterEach(() => { globalThis.fetch = originalFetch })

it('uses the account API for Main, branches, and named copies of this model while keeping other models and accounts in the tab', async () => {
  const mainMarker = { versionId: 'v1', revision: 1 }
  const branchMarker = { versionId: 'b1', revision: 3 }
  const newer = { versionId: 'v2', revision: 2 }
  const reads = jest.fn(async (url: string, init?: RequestInit) => ({
    ok: true,
    json: async () => ({ marker: init?.method === 'POST' ? newer : url.includes('?branch=') ? branchMarker : mainMarker }),
  } as Response))
  globalThis.fetch = reads as typeof fetch
  const input = { userId: 'reviewer', modelId: 'main-model', providerId: 'host' }
  const store = hostedReviewPreferences(memoryPreferences(), input)
  function Scope({ modelId, userId = input.userId, projectId = input.modelId }: { readonly modelId: string; readonly userId?: string; readonly projectId?: string }) {
    const key = reviewProgressNamespace(input.providerId, userId, projectId, modelId)
    const state = store.usePreferences(key, defaults)
    return <>
      <p>{state.loaded ? JSON.stringify(state.values.marker) : 'Loading'}</p>
      <button onClick={() => void state.set('marker', newer)}>Set marker</button>
    </>
  }
  const view = render(<Scope modelId={input.modelId} />)
  expect(await screen.findByText(JSON.stringify(mainMarker))).toBeInTheDocument()
  expect(reads).toHaveBeenNthCalledWith(1, '/api/hosted/models/main-model/review-marker',
    expect.objectContaining({ credentials: 'same-origin', cache: 'no-store', headers: { 'x-expected-user-id': input.userId } }))
  fireEvent.click(screen.getByRole('button', { name: 'Set marker' }))
  expect(await screen.findByText(JSON.stringify(newer))).toBeInTheDocument()
  expect(reads).toHaveBeenNthCalledWith(2, '/api/hosted/models/main-model/review-marker',
    expect.objectContaining({ method: 'POST', body: JSON.stringify(newer), headers: expect.objectContaining({ 'x-expected-user-id': input.userId }) }))

  // A branch or named copy of this model uses the branch-scoped account endpoint.
  view.rerender(<Scope modelId="main-model~branch-a" />)
  expect(await screen.findByText(JSON.stringify(branchMarker))).toBeInTheDocument()
  expect(reads).toHaveBeenNthCalledWith(3, '/api/hosted/models/main-model/review-marker?branch=branch-a',
    expect.objectContaining({ credentials: 'same-origin', cache: 'no-store', headers: { 'x-expected-user-id': input.userId } }))
  fireEvent.click(screen.getByRole('button', { name: 'Set marker' }))
  expect(await screen.findByText(JSON.stringify(newer))).toBeInTheDocument()
  expect(reads).toHaveBeenNthCalledWith(4, '/api/hosted/models/main-model/review-marker?branch=branch-a',
    expect.objectContaining({ method: 'POST', body: JSON.stringify(newer), headers: expect.objectContaining({ 'x-expected-user-id': input.userId }) }))

  // A branch belonging to a different model, a malformed branch, or another account stays in tab memory.
  view.rerender(<Scope modelId="other-model~branch-a" />)
  expect(screen.getByText('null')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Set marker' }))
  await waitFor(() => expect(screen.getByText(JSON.stringify(newer))).toBeInTheDocument())
  view.rerender(<Scope modelId="branch-without-base" />)
  expect(screen.getByText('null')).toBeInTheDocument()
  view.rerender(<Scope modelId={input.modelId} userId="other-reviewer" />)
  expect(screen.getByText('null')).toBeInTheDocument()
  expect(reads).toHaveBeenCalledTimes(4)
})

it('keeps branches in the tab store when the host disables branch account markers', async () => {
  const reads = jest.fn(async () => ({ ok: true, json: async () => ({ marker: null }) } as Response))
  globalThis.fetch = reads as typeof fetch
  const input = { userId: 'reviewer', modelId: 'main-model', providerId: 'host', branches: false }
  const store = hostedReviewPreferences(memoryPreferences(), input)
  function Scope({ modelId }: { readonly modelId: string }) {
    const state = store.usePreferences(reviewProgressNamespace(input.providerId, input.userId, input.modelId, modelId), defaults)
    return <p>{state.loaded ? JSON.stringify(state.values.marker) : 'Loading'}</p>
  }
  render(<Scope modelId="main-model~branch-a" />)
  expect(screen.getByText('null')).toBeInTheDocument()
  expect(reads).not.toHaveBeenCalled()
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

it('loads each signed-in namespace afresh and ignores late reads and saves across account, model, and branch switches', async () => {
  const replies: Array<(response: Response) => void> = []
  const fetches = jest.fn((_url: string, _options?: RequestInit) => new Promise<Response>((resolve) => replies.push(resolve)))
  globalThis.fetch = fetches as typeof fetch
  const reply = (index: number, versionId: string) => act(async () => {
    replies[index]?.({ ok: true, json: async () => ({ marker: { versionId, revision: 2 } }) } as Response)
  })
  const fallback = memoryPreferences()
  function Scope({ userId, projectId, modelId = projectId }: { userId: string; projectId: string; modelId?: string }) {
    const store = hostedReviewPreferences(fallback, { userId, modelId: projectId, providerId: 'host' })
    const state = store.usePreferences(reviewProgressNamespace('host', userId, projectId, modelId), defaults)
    return <>
      <p>{state.loaded ? JSON.stringify(state.values.marker) : 'Loading'}</p>
      <button onClick={() => void state.set('marker', { versionId: 'save', revision: 2 })}>Save</button>
    </>
  }
  const view = render(<Scope userId="a" projectId="model-one" />)
  view.rerender(<Scope userId="b" projectId="model-one" />)
  await reply(1, 'account-b')
  await reply(0, 'account-a')
  expect(screen.getByText(/account-b/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(fetches.mock.calls[2]?.[1]?.headers).toMatchObject({ 'x-expected-user-id': 'b' })
  view.rerender(<Scope userId="b" projectId="model-one" modelId="model-one~branch-a" />)
  expect(screen.getByText('Loading')).toBeVisible()
  expect(fetches.mock.calls[2]?.[1]?.signal?.aborted).toBe(true)
  await reply(3, 'branch-a-marker')
  await reply(2, 'save')
  expect(screen.getByText(/branch-a-marker/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(fetches.mock.calls[4]?.[0]).toContain('/model-one/review-marker?branch=branch-a')
  await reply(4, 'save')
  expect(screen.getByText(/"save"/)).toBeVisible()
})
