/** @jest-environment node */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import WebSocket from 'ws'

async function startEphemeralServer() {
  const child = spawn(process.execPath, ['packages/bim-devserver/scripts/start.mjs'], {
    cwd: path.resolve(__dirname, '../../..'),
    env: {
      ...process.env,
      BIM_DEV_AUTHORITY_URL: '',
      BIM_DEV_BIND_HOST: '127.0.0.1',
      BIM_DEV_EDITOR: 'lazy',
      BIM_DEV_MODEL: 'firm-parts-b',
      BIM_DEV_PORT: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const exit = once(child, 'exit')
  const stop = async () => {
    child.kill('SIGKILL')
    await exit
  }
  let log = ''
  const ready = new Promise<string>((resolve, reject) => {
    child.stderr.on('data', chunk => { log += chunk })
    child.stdout.on('data', chunk => {
      log += chunk
      const match = log.match(/editor at (http:\/\/127\.0\.0\.1:\d+)\/m\//)
      if (match) resolve(match[1]!)
    })
    child.once('error', reject)
    child.once('exit', code => reject(new Error(`Demo exited (${code}). ${log}`)))
  })
  const timeout = setTimeout(() => child.kill('SIGKILL'), 30000)
  try {
    return { origin: await ready, stop }
  } finally {
    clearTimeout(timeout)
  }
}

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
    server = await startEphemeralServer()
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
