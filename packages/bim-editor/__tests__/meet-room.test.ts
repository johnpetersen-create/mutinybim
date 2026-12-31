import type { MeetingAct, MeetingEvent, MeetingPerson } from '@permitzip/bim-sync/meetings'
import type { MeshCallbacks, VoiceFailure } from '@permitzip/bim-meetings/mesh'

const mockTalk: { report?: (talking: boolean) => void; stopped: number } = { stopped: 0 }
jest.mock('@permitzip/bim-meetings/talking', () => ({
  watchTalking: (_: unknown, report: (talking: boolean) => void) => {
    mockTalk.report = report
    return () => { mockTalk.stopped++ }
  },
}))

const meshes: MockMesh[] = []
class MockMesh {
  people: string[] = []
  relayed: string[] = []
  silenced = new Map<string, boolean>()
  mic: object | null = null
  closed = false
  failed: string[] = []
  constructor(readonly self: string, readonly callbacks: MeshCallbacks, readonly certificate: unknown, readonly media: unknown, public ice: unknown) { meshes.push(this) }
  update = (people: readonly { id: string; relayOnly?: boolean }[]) => { this.people = people.map((p) => p.id); this.relayed = people.filter((p) => p.relayOnly).map((p) => p.id) }
  silence = (id: string, on: boolean) => { this.silenced.set(id, on) }
  setIceServers = (next: unknown) => { this.ice = next }
  retry = jest.fn(() => 1)
  failure = jest.fn((): VoiceFailure | null => null)
  receive = jest.fn(() => Promise.resolve())
  microphone = () => this.mic
  muted = () => this.mic === null
  state = (id: string) => (this.failed.includes(id) ? 'failed' : this.people.includes(id) ? 'connected' : undefined)
  toggleMic = () => {
    this.mic = this.mic ? null : {}
    this.callbacks.state()
    return Promise.resolve()
  }
  places: ((id: string) => unknown) | null = null
  placeVoices = (of: ((id: string) => unknown) | null) => { this.places = of }
  close = () => { this.closed = true }
}
jest.mock('@permitzip/bim-meetings/mesh', () => ({
  hasTurn: jest.requireActual<typeof import('@permitzip/bim-meetings/mesh')>('@permitzip/bim-meetings/mesh').hasTurn,
  connections: (...args: ConstructorParameters<typeof MockMesh>) => new MockMesh(...args),
}))

jest.mock('@permitzip/bim-meetings/certificate', () => ({ voiceCertificate: () => Promise.resolve('strong') }))

const mockLock = { supported: true, made: [] as { worker: unknown; id: string; keys: unknown[] }[] }
jest.mock('@permitzip/bim-meetings/voice-lock', () => ({
  canLockVoice: () => mockLock.supported,
  voiceLock: (worker: unknown, id: string) => {
    const made = { worker, id, keys: [] as unknown[] }
    mockLock.made.push(made)
    return { ...made, setKey: (epoch: number, key: string) => made.keys.push([epoch, key]), protect: () => undefined, close: () => undefined }
  },
}))

import { MeetRoom } from '../src/editor/meet/room'

const person = (id: string, more: Partial<MeetingPerson> = {}): MeetingPerson => ({ id, actorId: id, name: id, muted: true, talking: false, voice: `voice-${id}`, ...more })
const entered = (you: string, people = [person('a'), person('b')], host = 'a', startedAt = 1): MeetingEvent => ({ kind: 'state', you, host, startedAt, people, canEnd: false, voiceKey: { epoch: 1, key: 'first' } })

function setup(online = true, voiceWorker: (() => Worker) | null = () => new EventTarget() as Worker) {
  const sent: MeetingAct[] = []
  const gather = jest.fn()
  const over = jest.fn()
  const line = { online }
  const hear = jest.fn((id: string) => (id === 'a' ? { volume: 0.4, balance: -0.5 } : null))
  const room = new MeetRoom({ send: (act) => { if (line.online) sent.push(act); return line.online }, hear, gather, over, ...(voiceWorker ? { voiceWorker } : {}), relay: () => Promise.resolve({ iceServers: [{ urls: 'turn:x' }], expiresAt: Date.now() + 7_200_000 }) })
  return { room, sent, hear, gather, over, line, mesh: () => meshes.at(-1)! }
}

/** Joined, so voice is ready, with nothing said yet. */
async function joined() {
  const one = setup()
  await one.room.join(true)
  one.sent.length = 0
  return one
}

beforeEach(() => { meshes.length = 0; mockLock.supported = true; mockLock.made.length = 0; mockTalk.stopped = 0; jest.useFakeTimers() })
afterEach(() => jest.useRealTimers())

test('joins with relay access, connects to everyone else, and starts muted without asking for a microphone', async () => {
  const { room, sent, mesh } = setup()
  await room.join(true)
  expect(sent).toEqual([{ kind: 'join', start: true }])
  expect(room.snapshot()).toBeNull()
  room.receive(entered('b'))
  expect(mesh().ice).toEqual([{ urls: 'turn:x' }])
  expect(mesh().certificate).toBe('strong')
  expect(mesh().people).toEqual(['a'])
  expect(mesh().mic).toBeNull()
  expect(room.snapshot()).toMatchObject({ you: 'b', host: 'a', muted: true })
  room.receive({ kind: 'person', person: person('c') })
  room.receive({ kind: 'gone', id: 'a' })
  expect(mesh().people).toEqual(['c'])
})

test('says who came or went for a few seconds, and nothing when someone only changes or moves to another tab', async () => {
  const { room } = await joined()
  const passing = () => room.snapshot()?.passing
  room.receive(entered('b'))
  expect(passing()).toBeNull()
  room.receive({ kind: 'person', person: person('a', { muted: false }) })
  room.receive({ kind: 'person', person: person('a-phone'), was: 'a' })
  room.receive({ kind: 'gone', id: 'a' })
  expect(passing()).toBeNull()
  expect(room.snapshot()?.people.map((p) => p.id)).toEqual(['a-phone', 'b'])
  room.receive({ kind: 'muted' })
  const { name } = person('c')
  room.receive({ kind: 'person', person: person('c') })
  expect(passing()).toBe(`${name} joined.`)
  jest.advanceTimersByTime(4000)
  room.receive({ kind: 'gone', id: 'c' })
  expect(passing()).toBe(`${name} left.`)
  jest.advanceTimersByTime(4000)
  expect(passing()).toBe(`${name} left.`)
  jest.advanceTimersByTime(1500)
  expect(room.snapshot()).toMatchObject({ passing: null, notice: expect.stringContaining('host muted you') })
})

test('tells the others about the microphone and talking once per change, and mutes when the host says so', async () => {
  const { room, sent, mesh } = await joined()
  room.receive(entered('b'))
  await room.toggleMic()
  mockTalk.report?.(true)
  mockTalk.report?.(true)
  mockTalk.report?.(false)
  expect(sent).toEqual([
    { kind: 'flags', muted: false, talking: false },
    { kind: 'flags', muted: false, talking: true },
    { kind: 'flags', muted: false, talking: false },
  ])
  room.receive({ kind: 'muted' })
  expect(mesh().mic).toBeNull()
  expect(mockTalk.stopped).toBe(1)
  expect(room.snapshot()).toMatchObject({ muted: true, notice: expect.stringContaining('host muted you') })
})

test('does not play someone the meeting shows as muted, whatever their browser sends', async () => {
  const { room, mesh } = await joined()
  room.receive(entered('b', [person('a', { muted: false }), person('b')]))
  expect(mesh().silenced.get('a')).toBe(false)
  room.receive({ kind: 'person', person: person('a', { muted: true }) })
  expect(mesh().silenced.get('a')).toBe(true)
})

test('after a dropped line everything reconnects under the new id, the chat stays and the microphone comes back', async () => {
  const { room, sent, line, mesh } = await joined()
  room.receive(entered('b'))
  room.receive({ kind: 'chat', from: 'a', text: 'Look at the stairs' })
  await room.toggleMic()
  const before = mesh()
  line.online = false
  room.dropped()
  expect(before.closed).toBe(true)
  expect(room.snapshot()).toMatchObject({ muted: true, notice: expect.stringContaining('Coming back') })
  expect(room.alone()).toBe(false)
  line.online = true
  sent.length = 0
  await room.join(room.alone())
  expect(sent).toEqual([{ kind: 'join', start: false }])
  room.receive(entered('b2', [person('a'), person('b2')]))
  expect(mesh()).not.toBe(before)
  expect(mesh().mic).not.toBeNull()
  expect(room.snapshot()).toMatchObject({ you: 'b2', chat: [{ name: 'a', text: 'Look at the stairs' }] })
})

test('a different meeting on reconnect starts muted with full playback volume and no previous chat', async () => {
  const { room, sent, line, mesh } = await joined()
  room.receive(entered('b'))
  room.receive({ kind: 'chat', from: 'a', text: 'First meeting' })
  room.fadeVoices(true)
  expect(mesh().places).not.toBeNull()
  await room.toggleMic()
  line.online = false
  room.dropped()

  // The meeting ended while this person was offline. The same host started another one.
  line.online = true
  sent.length = 0
  await room.join(room.alone())
  room.receive(entered('b2', [person('a'), person('b2')], 'a', 2))
  expect(mesh().mic).toBeNull()
  expect(room.snapshot()).toMatchObject({ you: 'b2', startedAt: 2, muted: true, fading: false, chat: [] })
  expect(mesh().places).toBeNull()
  expect(sent).toEqual([{ kind: 'join', start: false }])
  await room.toggleMic()
  expect(mesh().mic).not.toBeNull()
})

test('leaving, being taken out and a full meeting each end it once, with words only when it was not their choice', async () => {
  const left = await joined()
  left.room.receive(entered('b'))
  left.room.leave()
  left.room.receive({ kind: 'over', reason: 'left' })
  expect(left.sent).toEqual([{ kind: 'leave' }])
  expect(left.over.mock.calls).toEqual([[null]])
  expect(left.mesh().closed).toBe(true)
  const removed = await joined()
  removed.room.receive(entered('b'))
  removed.room.receive({ kind: 'over', reason: 'removed' })
  removed.room.receive(entered('b'))
  expect(removed.over.mock.calls).toEqual([['The host took you out of the meeting.']])
  expect(removed.room.snapshot()).toBeNull()
  const full = setup()
  full.room.receive({ kind: 'refused', act: 'join', message: 'This meeting is full. It holds 8 people.' })
  expect(full.over).toHaveBeenCalledWith('This meeting is full. It holds 8 people.')
})

test('passes on a call to gather', () => {
  const { room, gather } = setup()
  room.receive(entered('b'))
  room.receive({ kind: 'gather', to: 'a' })
  expect(gather).toHaveBeenCalledWith('a')
})

test('locks voice under the id and key the server gave, takes each new key, and starts a new lock after a rejoin', async () => {
  const { room } = await joined()
  room.receive(entered('b'))
  room.receive({ kind: 'key', voiceKey: { epoch: 2, key: 'second' } })
  expect(mockLock.made).toMatchObject([{ id: 'voice-b', keys: [[1, 'first'], [2, 'second']] }])
  expect(meshes[0]?.media).not.toBe('open')
  room.receive(entered('b', [person('a'), person('b', { voice: 'voice-b-again' })]))
  expect(mockLock.made[1]).toMatchObject({ id: 'voice-b-again' })
  expect(meshes[0]?.closed).toBe(true)
})

test('says so when the voice worker cannot load, and closes every connection', async () => {
  const { room, mesh } = await joined()
  room.receive(entered('b'))
  const before = mesh()
  ;(mockLock.made[0]?.worker as EventTarget).dispatchEvent(new Event('error'))
  expect(before.closed).toBe(true)
  expect(room.snapshot()).toMatchObject({ muted: true, noVoice: expect.stringContaining("Voice couldn't start") })
  await room.toggleMic()
  expect(room.snapshot()?.muted).toBe(true)
})

test('without the encryption, a key or the worker there is no voice, and everything else works', async () => {
  const noKey = (you: string): MeetingEvent => {
    const { voiceKey: _, ...event } = entered(you) as Extract<MeetingEvent, { kind: 'state' }>
    return event
  }
  for (const [why, event, worker] of [
    ['newer browser', entered('b'), () => new EventTarget() as Worker],
    ['no voice', noKey('b'), () => new EventTarget() as Worker],
    ['no voice', entered('b'), null],
  ] as const) {
    mockLock.supported = why !== 'newer browser'
    const { room, sent, gather } = setup(true, worker)
    await room.join(true)
    room.receive(event)
    expect(room.snapshot()?.noVoice).toContain(why)
    await room.toggleMic()
    expect(room.snapshot()?.muted).toBe(true)
    room.receive({ kind: 'gather', to: 'a' })
    expect(gather).toHaveBeenCalledWith('a')
    expect(room.say('Can you read this?')).toBe(true)
    expect(sent.map((act) => act.kind)).toEqual(['join', 'chat'])
    room.leave()
  }
  expect(meshes).toHaveLength(0)
})

test('voice with a guest goes through the relay, both ways, and starts only once the relay is known', async () => {
  const relay = Promise.withResolvers<{ iceServers: RTCIceServer[]; expiresAt: number }>()
  const asked = jest.fn(() => relay.promise)
  const sent: MeetingAct[] = []
  const room = new MeetRoom({ send: (act) => { sent.push(act); return true }, gather: jest.fn(), hear: () => null, over: jest.fn(), voiceWorker: () => new EventTarget() as Worker, relay: asked, relayInside: true })
  await room.join(false)
  // Someone who isn't in yet would only be refused.
  expect(asked).not.toHaveBeenCalled()
  room.receive(entered('g', [person('a'), person('g', { guest: true })]))
  expect(asked).toHaveBeenCalledTimes(1)
  const mesh = meshes.at(-1)!
  expect(mesh.people).toEqual([])
  const offer = { type: 'offer', sdp: 'v=0' } as const
  room.receive({ kind: 'signal', from: 'a', data: offer })
  expect(mesh.receive).not.toHaveBeenCalled()
  relay.resolve({ iceServers: [{ urls: 'turn:x' }], expiresAt: Date.now() + 1_800_000 })
  await jest.advanceTimersByTimeAsync(0)
  expect(mesh.ice).toEqual([{ urls: 'turn:x' }])
  expect([mesh.people, mesh.relayed]).toEqual([['a'], ['a']])
  expect(mesh.receive).toHaveBeenCalledWith({ sender: 'a', payload: offer })
  expect(room.snapshot()?.direct).toBe(false)
})

test('a member keeps direct voice with the team and the relay for a guest, and everyone is told when there is no relay', async () => {
  const { room, mesh } = await joined()
  room.receive(entered('b', [person('a'), person('b'), person('g', { guest: true })]))
  expect([mesh().people, mesh().relayed]).toEqual([['a', 'g'], ['g']])
  const none = new MeetRoom({ send: () => true, gather: jest.fn(), hear: () => null, over: jest.fn(), voiceWorker: () => new EventTarget() as Worker, relay: () => Promise.resolve({ iceServers: [], expiresAt: Date.now() + 7_200_000 }) })
  await none.join(false)
  none.receive(entered('b', [person('a'), person('b')]))
  expect(none.snapshot()?.direct).toBe(false)
  none.receive({ kind: 'person', person: person('g', { guest: true, name: 'Sam' }) })
  expect(none.snapshot()).toMatchObject({ direct: true, passing: 'Sam (guest) joined.' })
  expect([mesh().people, mesh().relayed]).toEqual([['a', 'g'], []])
})

test('a warning about voice goes once everyone is reached, however late, and takes no other notice with it', async () => {
  const { room, mesh } = await joined()
  room.receive(entered('a'))
  const { callbacks } = mesh()
  mesh().failed = ['b']
  callbacks.warn('Voice could not connect to b.')
  callbacks.state()
  expect(room.snapshot()).toMatchObject({ failed: ['b'], notice: 'Voice could not connect to b.' })
  mesh().failed = []
  callbacks.state()
  expect(room.snapshot()).toMatchObject({ failed: [], notice: null })
  room.receive({ kind: 'muted' })
  callbacks.state()
  expect(room.snapshot()?.notice).toMatch(/muted you/)
})

test('plays everyone at full volume until this person chooses otherwise, and keeps the choice when the line comes back', async () => {
  const { room, hear, mesh } = await joined()
  room.receive(entered('b', [person('a'), person('b'), person('c')]))
  expect(room.snapshot()?.fading).toBe(false)
  expect(mesh().places).toBeNull()
  room.fadeVoices(true)
  expect(room.snapshot()?.fading).toBe(true)
  expect(mesh().places?.('a')).toEqual({ volume: 0.4, balance: -0.5 })
  // Not walking, or not known where.
  expect(mesh().places?.('c')).toEqual({ volume: 1, balance: 0 })
  expect(hear).toHaveBeenCalledTimes(2)
  room.dropped()
  room.receive(entered('b2', [person('a'), person('b2')]))
  expect(meshes).toHaveLength(2)
  expect(mesh().places?.('a')).toEqual({ volume: 0.4, balance: -0.5 })
  room.fadeVoices(false)
  expect(mesh().places).toBeNull()
})

const turn = { iceServers: [{ urls: ['stun:discovery.test', 'turns:relay.test'] }], expiresAt: Date.now() + 7_200_000 }
const noTurn = { iceServers: [{ urls: 'stun:discovery.test' }], expiresAt: turn.expiresAt }
const relayRoom = (relay: () => Promise<{ iceServers: RTCIceServer[]; expiresAt: number }>) =>
  new MeetRoom({ send: () => true, gather: jest.fn(), hear: () => null, over: jest.fn(), voiceWorker: () => new EventTarget() as Worker, relay })

test('discovery alone never starts a guest connection, and retry recovers queued offers on a real relay', async () => {
  const relay = jest.fn().mockResolvedValueOnce(noTurn).mockResolvedValueOnce(turn)
  const room = relayRoom(relay)
  await room.join(false)
  room.receive(entered('a', [person('a'), person('b'), person('g', { guest: true })]))
  const mesh = meshes.at(-1)!
  expect(mesh.people).toEqual(['b'])
  expect(room.snapshot()).toMatchObject({ direct: false, failed: ['g'], voiceHint: expect.stringMatching(/relay/) })
  const offer = { type: 'offer', sdp: 'v=0' } as const
  room.receive({ kind: 'signal', from: 'g', data: offer })
  expect(mesh.receive).not.toHaveBeenCalled()
  await room.retry()
  expect(mesh.ice).toEqual(turn.iceServers)
  expect(mesh.relayed).toEqual(['g'])
  expect(mesh.receive).toHaveBeenCalledWith({ sender: 'g', payload: offer })
  expect(room.snapshot()).toMatchObject({ direct: false, failed: [], voiceHint: null })
})

test('retry refreshes access once, before retrying a failed peer, and a late response cannot revive a dropped connection', async () => {
  const fresh = Promise.withResolvers<typeof turn>()
  const late = Promise.withResolvers<typeof turn>()
  const relay = jest.fn().mockResolvedValueOnce(noTurn).mockReturnValueOnce(fresh.promise).mockReturnValueOnce(late.promise)
  const room = relayRoom(relay)
  await room.join(false)
  room.receive(entered('a'))
  const mesh = meshes.at(-1)!
  mesh.failed = ['b']
  mesh.callbacks.state()
  const retry = room.retry()
  void room.retry()
  expect(room.snapshot()).toMatchObject({ retrying: true })
  expect(relay).toHaveBeenCalledTimes(2)
  expect(mesh.retry).not.toHaveBeenCalled()
  fresh.resolve(turn)
  await retry
  expect(mesh.ice).toEqual(turn.iceServers)
  expect(mesh.retry).toHaveBeenCalledTimes(1)
  const again = room.retry()
  room.dropped()
  late.resolve(turn)
  await again
  expect(mesh.retry).toHaveBeenCalledTimes(1)
  expect(room.snapshot()).toMatchObject({ retrying: false, failed: [] })
})

test('guest relay outage offers retry and never silently switches to direct', async () => {
  const relay = jest.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(noTurn).mockResolvedValueOnce(turn)
  const room = relayRoom(relay)
  await room.join(false)
  room.receive(entered('g', [person('a'), person('g', { guest: true })]))
  const mesh = meshes.at(-1)!
  expect(room.snapshot()).toMatchObject({ direct: false, failed: ['a'] })
  await room.retry()
  expect(mesh.people).toEqual([])
  expect(room.snapshot()).toMatchObject({ direct: false, failed: ['a'] })
  await room.retry()
  expect(mesh.relayed).toEqual(['a'])
})

test('an empty or discovery-only refresh never downgrades an existing guest relay', async () => {
  const relay = jest.fn().mockResolvedValueOnce(turn).mockResolvedValueOnce({ ...turn, iceServers: [] }).mockResolvedValueOnce(noTurn)
  const room = relayRoom(relay)
  await room.join(false)
  room.receive(entered('a', [person('a'), person('g', { guest: true })]))
  const mesh = meshes.at(-1)!
  mesh.failed = ['g']
  mesh.callbacks.state()
  await room.retry()
  await jest.advanceTimersByTimeAsync(60_000)
  expect(relay).toHaveBeenCalledTimes(2)
  await room.retry()
  expect(mesh.ice).toEqual(turn.iceServers)
  expect(mesh.relayed).toEqual(['g'])
  expect(room.snapshot()?.direct).toBe(false)
})

test.each([
  ['signaling', /No voice setup message/],
  ['relay', /no relay address/],
  ['encryption', /encrypted voice/],
  ['negotiation', /update both browsers/],
  ['network', /Wi-Fi/],
] as const)('voice guidance reports the observed %s stage even when someone is muted', async (cause, expected) => {
  const { room, mesh } = await joined()
  room.receive(entered('a', [person('a', { muted: false }), person('b')]))
  mesh().failed = ['b']
  mesh().failure.mockReturnValue(cause)
  mesh().callbacks.state()
  expect(room.snapshot()?.voiceHint).toMatch(expected)
  room.receive({ kind: 'gone', id: 'b' })
  expect(room.snapshot()?.voiceHint).toBeNull()
})

test('rejoining as a member does not reuse direct guest voice when the relay check fails', async () => {
  const relay = jest.fn().mockResolvedValueOnce({ ...turn, iceServers: [] }).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(turn)
  const room = relayRoom(relay)
  const guest = person('g', { guest: true })
  await room.join(false)
  room.receive(entered('b', [person('a'), person('b'), guest]))
  expect(room.snapshot()?.direct).toBe(true)
  room.dropped()
  await room.join(false)
  room.receive(entered('b2', [person('a'), person('b2'), guest]))
  const mesh = meshes.at(-1)!
  expect(mesh.people).toEqual(['a'])
  expect(room.snapshot()).toMatchObject({ direct: false, failed: ['g'] })
  expect(room.say('Still here')).toBe(true)
  await room.retry()
  expect(mesh.relayed).toEqual(['g'])
  expect(room.snapshot()).toMatchObject({ direct: false, failed: [] })
})

test('rejoining as a guest waits for permission again, even after direct voice', async () => {
  const fresh = Promise.withResolvers<typeof turn>()
  const relay = jest.fn().mockResolvedValueOnce({ ...turn, iceServers: [] }).mockReturnValueOnce(fresh.promise)
  const room = new MeetRoom({ send: () => true, gather: jest.fn(), hear: () => null, over: jest.fn(), voiceWorker: () => new EventTarget() as Worker, relay, relayInside: true })
  await room.join(false)
  room.receive(entered('g', [person('a'), person('g', { guest: true })]))
  await jest.advanceTimersByTimeAsync(0)
  expect(room.snapshot()?.direct).toBe(true)
  room.dropped()
  await room.join(false)
  expect(relay).toHaveBeenCalledTimes(1)
  room.receive(entered('g2', [person('a'), person('g2', { guest: true })]))
  const mesh = meshes.at(-1)!
  expect(mesh.people).toEqual([])
  const offer = { type: 'offer', sdp: 'v=0' } as const
  room.receive({ kind: 'signal', from: 'a', data: offer })
  expect(mesh.receive).not.toHaveBeenCalled()
  fresh.resolve(turn)
  await jest.advanceTimersByTimeAsync(0)
  expect(mesh.relayed).toEqual(['a'])
  expect(mesh.receive).toHaveBeenCalledWith({ sender: 'a', payload: offer })
})

test('rejoining never coalesces a relay check with the dropped session', async () => {
  const old = Promise.withResolvers<{ iceServers: RTCIceServer[]; expiresAt: number }>()
  const relay = jest.fn().mockReturnValueOnce(old.promise).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(turn)
  const room = new MeetRoom({ send: () => true, gather: jest.fn(), hear: () => null, over: jest.fn(), voiceWorker: () => new EventTarget() as Worker, relay, relayInside: true })
  await room.join(false)
  room.receive(entered('g', [person('a'), person('g', { guest: true })]))
  room.dropped()
  await room.join(false)
  room.receive(entered('g2', [person('a'), person('g2', { guest: true })]))
  old.resolve({ ...turn, iceServers: [] })
  await jest.advanceTimersByTimeAsync(0)
  const mesh = meshes.at(-1)!
  expect(mesh.people).toEqual([])
  expect(room.snapshot()).toMatchObject({ direct: false, failed: ['a'] })
  await room.retry()
  expect(mesh.relayed).toEqual(['a'])
})

test('rejoining after a drop before admission ignores the abandoned join and its relay result', async () => {
  const pending = Promise.withResolvers<{ iceServers: RTCIceServer[]; expiresAt: number }>()
  const relay = jest.fn().mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('offline'))
  const sent: MeetingAct[] = []
  const room = new MeetRoom({ send: (act) => { sent.push(act); return true }, gather: jest.fn(), hear: () => null, over: jest.fn(), voiceWorker: () => new EventTarget() as Worker, relay })
  const abandoned = room.join(true)
  room.dropped()
  const fresh = room.join(false)
  pending.resolve({ ...turn, iceServers: [] })
  await Promise.all([abandoned, fresh])
  expect(sent).toEqual([{ kind: 'join', start: false }])
  expect(relay).toHaveBeenCalledTimes(2)
  room.receive(entered('a', [person('a'), person('g', { guest: true })]))
  expect(meshes.at(-1)?.people).toEqual([])
  expect(room.snapshot()).toMatchObject({ direct: false, failed: ['g'] })
})

test('refresh loss keeps an established call but grants no new direct guest connections', async () => {
  const relay = jest.fn().mockResolvedValueOnce({ iceServers: [], expiresAt: Date.now() + 360_000 })
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(turn)
  const sent: MeetingAct[] = []
  const room = new MeetRoom({ send: (act) => { sent.push(act); return true }, gather: jest.fn(), hear: () => null, over: jest.fn(), voiceWorker: () => new EventTarget() as Worker, relay })
  await room.join(false)
  room.receive(entered('a', [person('a'), person('b'), person('g', { guest: true })]))
  const mesh = meshes.at(-1)!
  await jest.advanceTimersByTimeAsync(60_000)
  expect(relay).toHaveBeenCalledTimes(2)
  room.receive({ kind: 'person', person: person('h', { guest: true }) })
  expect(mesh.people).toEqual(['b', 'g'])
  expect(room.snapshot()).toMatchObject({ direct: true, failed: ['h'] })
  const retry = { type: 'retry', generation: 0 } as const
  room.receive({ kind: 'signal', from: 'g', data: retry })
  mesh.callbacks.signal({ to: 'g', data: retry })
  mesh.callbacks.signal({ to: 'b', data: retry })
  expect(mesh.receive).not.toHaveBeenCalled()
  expect(sent.filter((a) => a.kind === 'signal')).toEqual([{ kind: 'signal', to: 'b', data: retry }])
  room.receive({ kind: 'person', person: person('g', { guest: true, voice: 'replacement' }) })
  expect(mesh.people).toEqual(['b'])
  expect(room.snapshot()).toMatchObject({ direct: false, failed: ['g', 'h'] })
  expect(room.say('Still here')).toBe(true)
  await room.retry()
  expect(mesh.relayed).toEqual(['g', 'h'])
  expect(room.snapshot()).toMatchObject({ direct: false, failed: [] })
})

test.each(['a', 'b'])('when the other member retries, %s refreshes missing TURN before negotiating', async (you) => {
  const fresh = Promise.withResolvers<typeof turn>()
  const relay = jest.fn().mockResolvedValueOnce({ ...turn, iceServers: [] }).mockReturnValueOnce(fresh.promise)
  const room = relayRoom(relay)
  await room.join(false)
  room.receive(entered(you))
  const mesh = meshes.at(-1)!
  const from = you === 'a' ? 'b' : 'a'
  const data = you === 'a' ? { type: 'retry', generation: 1 } as const : { type: 'offer', generation: 2, sdp: 'v=0' } as const
  const ice = { type: 'ice', generation: 2, candidate: { candidate: 'test' } } as const
  mesh.failed = [from]
  mesh.callbacks.state()
  room.receive({ kind: 'signal', from, data })
  room.receive({ kind: 'signal', from, data: ice })
  expect(relay).toHaveBeenCalledTimes(2)
  expect(mesh.receive).not.toHaveBeenCalled()
  fresh.resolve(turn)
  await jest.advanceTimersByTimeAsync(0)
  expect(mesh.ice).toEqual(turn.iceServers)
  expect(mesh.receive.mock.calls).toEqual([[{ sender: from, payload: data }], [{ sender: from, payload: ice }]])
})

test('remote retries cannot spend the relay budget on healthy calls, guests or repeated requests', async () => {
  const relay = jest.fn().mockResolvedValue({ ...turn, iceServers: [] })
  const room = relayRoom(relay)
  await room.join(false)
  room.receive(entered('a', [person('a'), person('b'), person('g', { guest: true })]))
  const mesh = meshes.at(-1)!
  const retry = (from: string) => room.receive({ kind: 'signal', from, data: { type: 'retry', generation: 1 } })
  retry('b')
  mesh.failed = ['g', 'b']
  mesh.callbacks.state()
  retry('g')
  expect(relay).toHaveBeenCalledTimes(1)
  retry('b')
  await jest.advanceTimersByTimeAsync(0)
  retry('b')
  expect(relay).toHaveBeenCalledTimes(2)
})

test('a remote retry still passes through after a relay outage but never after a dropped session', async () => {
  const late = Promise.withResolvers<typeof turn>()
  const relay = jest.fn().mockResolvedValueOnce(noTurn).mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(late.promise)
  const room = relayRoom(relay)
  await room.join(false)
  room.receive(entered('a'))
  const mesh = meshes.at(-1)!
  mesh.failed = ['b']
  mesh.callbacks.state()
  const retry = () => room.receive({ kind: 'signal', from: 'b', data: { type: 'retry', generation: 1 } })
  retry()
  await jest.advanceTimersByTimeAsync(60_000)
  expect(mesh.receive).toHaveBeenCalledTimes(1)
  retry()
  expect(relay).toHaveBeenCalledTimes(3)
  room.dropped()
  late.resolve(turn)
  await jest.advanceTimersByTimeAsync(0)
  expect(mesh.receive).toHaveBeenCalledTimes(1)
})

test('the displayed construction estimate clears on stop, handoff and reconnect', async () => {
  const { room } = await joined()
  room.receive(entered('b'))
  const estimate = { basis: 'allowances' as const, currency: 'USD', missing: 1, warnings: 0,
    rows: [{name:'Site',labor:100,material:200,other:0,unsplit:0}] }
  room.receive({kind:'estimate',estimate})
  expect(room.snapshot()?.estimate).toEqual(estimate)
  room.receive({kind:'estimate',estimate:null})
  expect(room.snapshot()?.estimate).toBeNull()
  room.receive({kind:'estimate',estimate})
  room.receive({kind:'host',id:'b'})
  expect(room.snapshot()?.estimate).toBeNull()
  room.receive({kind:'estimate',estimate})
  room.receive(entered('b'))
  expect(room.snapshot()?.estimate).toBeFalsy()
  room.receive({kind:'over',reason:'ended'})
})
