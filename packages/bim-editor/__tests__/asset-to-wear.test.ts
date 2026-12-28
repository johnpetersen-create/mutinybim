/** @jest-environment node */
import { createHash } from 'node:crypto'
import { assetToWear } from '../src/contracts/bim/library/definitions-client'

const bytes = Uint8Array.of(1, 2, 3), uri = `/api/library/blobs/${'1'.repeat(64)}.glb`
let ask: jest.SpyInstance
beforeEach(() => { ask = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(bytes)) })
afterEach(() => { ask.mockRestore() })

test('a file of the library is named by its digest too, and keeps its address for pages that only know that', async () => {
  expect(await assetToWear('/api/library', { uri })).toEqual({ format: 'glb', uri, digest: `sha384:${createHash('sha384').update(bytes).digest('hex')}` })
  expect(ask.mock.calls).toEqual([[uri]])
})

test.each(['https://example.com/api/library/blobs/a.glb', '/files/a.glb', 'data:model/gltf-binary;base64,AA=='])('%s is attached as it always was, and not fetched', async (other) => {
  expect(await assetToWear('/api/library', { uri: other })).toEqual({ format: 'glb', uri: other })
  expect(ask).not.toHaveBeenCalled()
})

test("one this person can't open is attached as it always was; a server that can't answer now says so", async () => {
  ask.mockResolvedValueOnce(new Response(null, { status: 404 }))
  expect(await assetToWear('/api/library', { uri })).toEqual({ format: 'glb', uri })
  ask.mockResolvedValueOnce(new Response(null, { status: 503 }))
  await expect(assetToWear('/api/library', { uri })).rejects.toThrow(/Check your connection/)
  ask.mockRejectedValueOnce(new Error('offline'))
  await expect(assetToWear('/api/library', { uri })).rejects.toThrow(/Check your connection/)
})
