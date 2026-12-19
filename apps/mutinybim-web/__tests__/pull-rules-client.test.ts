import { hostedPullRequests } from '../client/merges'

const result = { viewerId: 'owner', canConfigure: true, pulls: [], candidates: [] }
const answer = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response

test('the hosted review port binds both the model and signed-in person', async () => {
  const send = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => answer(result))
  const port = hostedPullRequests('building', 'owner', send)
  await expect(port.request({ action: 'pullList' })).resolves.toEqual(result)
  const [url, init] = send.mock.calls[0]!
  expect(url).toBe('/api/hosted/merges')
  expect(init?.headers).toMatchObject({ 'X-Merge-User': 'owner' })
  expect(JSON.parse(String(init?.body))).toEqual({ projectId: 'building', request: { action: 'pullList' } })
})

test('refusals and a changed viewer prevent displaying stale results', async () => {
  const port = hostedPullRequests('building', 'editor', async () => answer(result))
  await expect(port.request({ action: 'pullList' })).rejects.toThrow('Reopen this model')
  const refused = hostedPullRequests('building', 'editor', async () => answer({ error: 'Review withdrawn' }, false))
  await expect(refused.request({ action: 'pullList' })).rejects.toThrow('Review withdrawn')
})
