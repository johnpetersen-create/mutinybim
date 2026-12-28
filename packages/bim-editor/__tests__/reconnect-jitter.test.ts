import { ModelSession, type SessionEvents } from '../src/editor/model-session'

class Socket {
  static readonly OPEN = 1
  readonly at = Date.now()
  readyState = 0
  private readonly listeners = new Map<string, (e: object) => void>()
  constructor(readonly url: string) { sockets.push(this) }
  addEventListener(type: string, listener: (e: object) => void) { this.listeners.set(type, listener) }
  emit(type: string, event: object = {}) {
    if (type === 'open') this.readyState = 1
    if (type === 'close') this.readyState = 3
    this.listeners.get(type)?.(event)
  }
  close() { this.emit('close', { code: 1006 }) }
  send() {}
}

const sockets: Socket[] = []
const realSocket = globalThis.WebSocket
const authority = { url: 'ws://example.test/sync', modelId: 'jitter' }
const client = () => ({ setToken: jest.fn(), closed: jest.fn(), opened: jest.fn(), publishPresence: jest.fn(), dispose: jest.fn() })
type TestSession = {
  scheduleReconnect(): void
  openSocket(): Promise<void>
  closeLine(): void
  bindNetworkEvents(): void
  connect(sync: unknown, authority: { url: string; modelId: string }): void
  client: ReturnType<typeof client> | null
  authority: typeof authority
  deviceOffline: boolean
  halted: boolean
  reconnectMs: number
  reconnectTimer: ReturnType<typeof setTimeout> | null
}
const sessions: ModelSession[] = []
function make(random: () => number = () => 0.5, getToken: () => Promise<string | null> = async () => 'token') {
  const session = new ModelSession(document.createElement('div'), { id: 'p', name: 'Person', kind: 'human' },
    { onProblem: jest.fn(), onStatus: jest.fn() } as unknown as SessionEvents, getToken,
    undefined, undefined, undefined, undefined, random)
  sessions.push(session)
  const line = session as unknown as TestSession
  line.client = client()
  line.authority = authority
  return { session, line }
}

beforeEach(() => {
  jest.useFakeTimers({ now: 0 })
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  Object.assign(globalThis, { WebSocket: Socket })
})
afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose()
  sockets.length = 0
  jest.clearAllTimers()
  jest.useRealTimers()
  jest.restoreAllMocks()
  Object.assign(globalThis, { WebSocket: realSocket })
})

it.each([
  [0, [500, 750, 1500, 3000, 6000, 6000]],
  [0.5, [563, 1000, 2000, 4000, 7000, 7000]],
  [0.999, [625, 1250, 2499, 4998, 7998, 7998]],
] as const)('draw %s spreads every automatic retry and resets on open', async (draw, delays) => {
  const random = jest.fn(() => draw)
  const { line } = make(random)
  line.scheduleReconnect()
  for (const [index, delay] of delays.entries()) {
    const start = Date.now()
    await jest.advanceTimersByTimeAsync(delay - 1)
    expect(sockets).toHaveLength(index)
    await jest.advanceTimersByTimeAsync(1)
    expect(sockets[index]?.at).toBe(start + delay)
    if (index < delays.length - 1) sockets[index]?.close()
  }
  expect(random).toHaveBeenCalledTimes(delays.length)
  const last = sockets[delays.length - 1]
  last?.emit('open')
  expect(line.reconnectMs).toBe(500)
  last?.close()
  await jest.advanceTimersByTimeAsync(delays[0])
  expect(sockets).toHaveLength(delays.length + 1)
  expect(random).toHaveBeenCalledTimes(delays.length + 1)
})

it('spreads a simultaneous 500-client failure across the initial and capped windows', async () => {
  const distribution = () => {
    const counts = new Map<number, number>()
    for (const socket of sockets) counts.set(socket.at, (counts.get(socket.at) ?? 0) + 1)
    return counts
  }
  const cohort = Array.from({ length: 500 }, (_, i) => make(() => i / 500).line)
  for (const line of cohort) line.scheduleReconnect()
  await jest.advanceTimersByTimeAsync(625)
  const initial = distribution()
  expect(sockets).toHaveLength(500)
  expect(initial.size).toBeGreaterThan(100)
  expect(Math.max(...initial.values())).toBeLessThanOrEqual(5)
  expect([...initial.keys()].every(t => t >= 500 && t <= 625)).toBe(true)
  sockets.length = 0
  const start = Date.now()
  for (const line of cohort) {
    line.reconnectMs = 8000
    line.scheduleReconnect()
  }
  await jest.advanceTimersByTimeAsync(8000)
  const capped = distribution()
  expect(sockets).toHaveLength(500)
  expect(capped.size).toBe(500)
  expect([...capped.keys()].every(t => t >= start + 6000 && t <= start + 8000)).toBe(true)
})

it('keeps just one scheduled timer, cancels on dispose and authority close', async () => {
  const { line, session } = make()
  line.scheduleReconnect()
  line.scheduleReconnect()
  expect(jest.getTimerCount()).toBe(1)
  await jest.advanceTimersByTimeAsync(999)
  expect(sockets).toHaveLength(0)
  await jest.advanceTimersByTimeAsync(1)
  expect(sockets).toHaveLength(1)
  line.scheduleReconnect()
  session.dispose()
  expect(jest.getTimerCount()).toBe(0)
  const next = make().line
  next.scheduleReconnect()
  next.closeLine()
  expect(jest.getTimerCount()).toBe(0)
  expect(next.reconnectMs).toBe(500)
  await jest.advanceTimersByTimeAsync(8000)
  expect(sockets).toHaveLength(1)
})

it.each(['retry', 'online'] as const)('%s remains immediate, cancels the pending delay and resets nominal backoff', async action => {
  const { session, line } = make()
  line.reconnectMs = 8000
  line.scheduleReconnect()
  if (action === 'retry') session.retry()
  else {
    line.bindNetworkEvents()
    line.deviceOffline = true
    window.dispatchEvent(new Event('online'))
  }
  await jest.advanceTimersByTimeAsync(0)
  expect(sockets).toHaveLength(1)
  expect(sockets[0]?.at).toBe(0)
  expect(line.reconnectMs).toBe(500)
  expect(line.reconnectTimer).toBeNull()
  await jest.advanceTimersByTimeAsync(8000)
  expect(sockets).toHaveLength(1)
})

it('a refusal cancels automatic retry until the person explicitly retries', async () => {
  const { session, line } = make()
  let denied: ((reason: string) => void) | undefined
  const sync = {
    SyncClient: class {
      constructor(_transport: unknown, _actor: unknown, callbacks: { onDenied(reason: string): void }) {
        denied = callbacks.onDenied
        Object.assign(this, client())
      }
    },
    SessionMeter: class {},
    sessionLabelFromPage: () => '',
  }
  line.connect(sync, authority)
  await jest.advanceTimersByTimeAsync(0)
  line.scheduleReconnect()
  expect(line.reconnectTimer).not.toBeNull()
  denied?.('no_model')
  expect(line.halted).toBe(true)
  expect(line.reconnectTimer).toBeNull()
  line.scheduleReconnect()
  await jest.advanceTimersByTimeAsync(8000)
  expect(sockets).toHaveLength(1)
  session.retry()
  await jest.advanceTimersByTimeAsync(0)
  expect(sockets).toHaveLength(2)
  expect(line.halted).toBe(false)
})

it('ignores a late token from the old authority after switching', async () => {
  const resolve: ((token: string) => void)[] = []
  const { line } = make(() => 0.5, () => new Promise(r => resolve.push(r)))
  void line.openSocket()
  line.closeLine()
  line.authority = { ...authority, url: 'ws://example.test/new' }
  line.client = client()
  void line.openSocket()
  resolve[0]?.('stale')
  resolve[1]?.('fresh')
  await jest.advanceTimersByTimeAsync(0)
  expect(sockets.map(s => s.url)).toEqual(['ws://example.test/new'])
})
