import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'

/** The real demo server, bundled as `npm run demo` starts it, on a port the computer picks. */
export async function startEphemeralServer(model: string) {
  const child = spawn(process.execPath, ['packages/bim-devserver/scripts/start.mjs'], {
    cwd: path.resolve(__dirname, '../../..'),
    env: {
      ...process.env,
      BIM_DEV_AUTHORITY_URL: '',
      BIM_DEV_BIND_HOST: '127.0.0.1',
      BIM_DEV_EDITOR: 'lazy',
      BIM_DEV_MODEL: model,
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
