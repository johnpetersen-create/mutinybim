/** @jest-environment node */
import { startEphemeralServer } from './start-ephemeral-server'

/** `npm run demo:blank`: nothing to delete before linking your own IFC file. */
it('starts on an empty model with one level when BIM_DEV_MODEL=blank', async () => {
  const server = await startEphemeralServer('blank')
  try {
    const head = await fetch(`${server.origin}/debug/head`)
    expect(head.ok).toBe(true)
    // One element: the starter model's Level 1.
    expect(await head.json()).toMatchObject({ modelId: 'blank-demo', revision: 0, elements: 1 })
  } finally {
    await server.stop()
  }
})
