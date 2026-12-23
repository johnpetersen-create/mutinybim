/** @jest-environment node */
import WebSocket from 'ws'
import { startEphemeralServer } from './start-ephemeral-server'

async function openWs(url: string): Promise<WebSocket> {
  const ws = new WebSocket(url)
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  })
  return ws
}

it('returns the OS-assigned listener port in authority.url when BIM_DEV_PORT=0', async () => {
  let server: Awaited<ReturnType<typeof startEphemeralServer>> | undefined
  const sockets: WebSocket[] = []
  try {
    server = await startEphemeralServer('firm-parts-b')
    const listenerPort = new URL(server.origin).port
    expect(Number(listenerPort)).toBeGreaterThan(0)

    const res = await fetch(`${server.origin}/api/projects/firm-parts-b/building-model`)
    expect(res.ok).toBe(true)
    const body = (await res.json()) as { authority?: { url?: string } }
    expect(body.authority?.url).toBe(`ws://127.0.0.1:${listenerPort}/sync`)

    // Exercise the bundled ESM preview path without executing user code.
    const endpoint = server.origin + '/api/part-preview'
    const post = (origin: string) => fetch(endpoint, {
      method: 'POST', headers: { origin, 'x-part-user': 'local', 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'import fs from "node:fs";' }),
    })
    expect((await post('https://foreign.example')).status).toBe(403)
    const refused = await post(server.origin)
    expect(refused.status).toBe(400)
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining('node:fs') })

    const ws1 = await openWs(body.authority!.url!)
    const ws2 = await openWs(body.authority!.url!)
    sockets.push(ws1, ws2)
    expect(ws1.readyState).toBe(WebSocket.OPEN)
    expect(ws2.readyState).toBe(WebSocket.OPEN)
  } finally {
    for (const ws of sockets) ws.close()
    await server?.stop()
  }
})
