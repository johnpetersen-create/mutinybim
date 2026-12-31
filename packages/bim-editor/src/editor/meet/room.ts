import { voiceCertificate } from '@permitzip/bim-meetings/certificate'
import { connections, hasTurn, type Mesh, type VoiceFailure } from '@permitzip/bim-meetings/mesh'
import { watchTalking } from '@permitzip/bim-meetings/talking'
import { canLockVoice, voiceLock, type VoiceLock } from '@permitzip/bim-meetings/voice-lock'
import { IN_FULL, type VoicePlace } from '@permitzip/bim-meetings/voice-stage'
import type { AskChange, AskPlace, MeetingAct, MeetingAsk, MeetingEvent, MeetingEstimate, MeetingPerson } from '@permitzip/bim-sync/meetings'

/** Chat kept in the panel. Nothing is saved anywhere. */
const CHAT_KEPT = 100
/** Ask for new relay access this long before it runs out. */
const RELAY_EARLY_MS = 5 * 60_000
/** An assistant that listens takes a request at once. Between two of its calls there can be a few seconds. */
const NOBODY_LISTENS_MS = 20_000
/** Leave room for manual retries in a guest link's 24 requests per ten minutes, shared by up to eight people. */
const RELAY_AGAIN_MS = 5 * 60_000
/** Several connections' worth of notes, for the second it takes the relay to answer. */
const EARLY_NOTES = 200
/** Leave at least half the member's 20 requests per ten minutes for joining and manual retries. */
const PEER_REFRESH_MS = 60_000
type Note = Extract<MeetingEvent, { kind: 'signal' }>

const VOICE_HINTS: Partial<Record<VoiceFailure, string>> = {
  encryption: "This browser couldn't start encrypted voice. Update the browser and rejoin.",
  signaling: 'No voice setup message arrived from the other browser. Ask that person to retry voice or rejoin.',
  negotiation: "This browser couldn't set up the voice connection. Retry voice or update both browsers.",
  relay: 'This browser found no relay address. Try another network or ask the host to check TURN access.',
}

export interface Relay {
  readonly iceServers: RTCIceServer[]
  readonly expiresAt: number
}

export interface RoomPort {
  /** False when the line is down. */
  send(act: MeetingAct): boolean
  relay?: (signal: AbortSignal) => Promise<Relay>
  /** The relay answers only people who are already in, as it does guests. */
  relayInside?: boolean
  /** A fresh worker for the meeting's own encryption on voice. Absent: no voice here. */
  voiceWorker?: () => Worker
  /** How loud someone is from where this person stands, and from which side. Null when either isn't walking. */
  hear(id: string): VoicePlace | null
  /** The host asked everyone over. */
  gather(to: string): void
  /** Out of the meeting, with words to show when the person didn't do it. */
  over(message: string | null): void
}

export interface ChatLine {
  readonly id: number
  readonly from: string
  readonly name: string
  readonly text: string
}

export interface RoomState {
  readonly estimate?: MeetingEstimate | null
  readonly you: string
  readonly host: string
  readonly startedAt: number
  readonly people: readonly MeetingPerson[]
  readonly canEnd: boolean
  readonly muted: boolean
  /** Why nobody can be heard here, or null when voice works. The rest of the meeting works either way. */
  readonly noVoice: string | null
  /** A guest is in, and voice connects browsers directly because this server has no relay, so people should know before they speak. */
  readonly direct: boolean
  /** Voices fade with distance. Off until this person chooses it: nobody should miss a word without knowing why. */
  readonly fading: boolean
  readonly chat: readonly ChatLine[]
  /** What people here asked their own assistants for, one each. */
  readonly asks: readonly MeetingAsk[]
  /** This person's own request that no assistant took in time. */
  readonly unheard: string | null
  /** What the ready ones would change, for whoever may see it. */
  readonly changes: readonly AskChange[]
  /** The browser wants a click before it plays sound. */
  readonly soundBlocked: boolean
  /** People whose voice couldn't connect, for the retry button. */
  readonly failed: readonly string[]
  readonly voiceHint: string | null
  readonly retrying: boolean
  readonly notice: string | null
  /** Who just came or went. Gone after a few seconds. */
  readonly passing: string | null
}

const PASSING_MS = 5000

const OVER: Readonly<Record<string, string>> = {
  ended: 'The meeting ended.',
  removed: 'The host took you out of the meeting.',
  moved: 'You joined this meeting from another tab.',
  access: 'You no longer have access to this project.',
}

/** Nobody checked a guest's name, so it never stands alone. */
export const shownName = (p: MeetingPerson): string => (p.guest ? `${p.name} (guest)` : p.name)

/** One person's side of the meeting: voice and chat, driven by what the model server says. No React and no 3D. */
export class MeetRoom {
  private mesh: Mesh | null = null
  private lock: VoiceLock | null = null
  private state: RoomState | null = null
  private relay: RTCIceServer[] = []
  private relayProblem = false
  private relaySession = new AbortController()
  private fetching: Promise<void> | null = null
  /** The server said it has no relay. Until it has answered, nothing with a guest in it may connect directly. */
  private direct: boolean
  /** Connection notes with a guest that came before this browser knew how it may reach them. */
  private early: Note[] = []
  private readonly restarting = new Map<string, Note[]>()
  private nextPeerRefresh = 0
  private certificate: RTCCertificate | null = null
  private readonly listeners = new Set<() => void>()
  private readonly stopped = new AbortController()
  /** What was last said about a voice connection that failed. */
  private warned: string | null = null
  private relayTimer: ReturnType<typeof setTimeout> | undefined
  private stopTalkingWatch: (() => void) | undefined
  private watchedMic: MediaStreamTrack | null = null
  private talking = false
  private sentFlags = ''
  private lines = 0
  private passingTimer: ReturnType<typeof setTimeout> | undefined
  /** This person's own request that waits to be taken, and when to say that nobody listens. */
  private waiting: { readonly id: string; readonly timer: ReturnType<typeof setTimeout> } | null = null
  /** The microphone was on when the line dropped. */
  private speakAgain = false

  constructor(private readonly port: RoomPort) {
    this.direct = !port.relay
  }

  readonly subscribe = (listen: () => void): (() => void) => {
    this.listeners.add(listen)
    return () => { this.listeners.delete(listen) }
  }

  /** Null until the server lets this person in. */
  readonly snapshot = (): RoomState | null => this.state

  async join(start: boolean): Promise<void> {
    const { signal } = this.relaySession
    if (this.port.voiceWorker && canLockVoice()) await this.readyVoice(signal)
    if (signal.aborted || this.stopped.signal.aborted) return
    if (!this.port.send({ kind: 'join', start })) this.finish("This project isn't connected yet. Try again in a moment.")
  }

  private async readyVoice(session: AbortSignal): Promise<void> {
    // A meeting without a relay still works on most networks, so never wait long or give up for it.
    const relay = this.port.relayInside ? undefined : Promise.race([this.renewRelay(), new Promise((resolve) => setTimeout(resolve, 3000))])
    const certificate = await voiceCertificate()
    await relay
    if (!session.aborted) this.certificate = certificate
  }

  private renewRelay(): Promise<void> {
    const { signal } = this.relaySession
    return this.fetching ??= this.fetchRelay(signal).finally(() => {
      if (!signal.aborted) this.fetching = null
    })
  }

  private async fetchRelay(session: AbortSignal): Promise<void> {
    if (!this.port.relay || this.stopped.signal.aborted) return
    clearTimeout(this.relayTimer)
    const request = new AbortController()
    const cancel = () => request.abort()
    const deadline = setTimeout(cancel, 8000)
    session.addEventListener('abort', cancel, { once: true })
    try {
      const { iceServers, expiresAt } = await this.port.relay(request.signal)
      if (session.aborted) return
      // Never downgrade an existing relay policy on a partial refresh. Keep the last settings.
      if (!hasTurn(iceServers) && (hasTurn(this.relay) || (!iceServers.length && this.relay.length))) throw new Error('Relay unavailable')
      this.relay = iceServers
      this.direct = iceServers.length === 0
      this.relayProblem = !this.direct && !hasTurn(iceServers)
      this.mesh?.setIceServers(iceServers)
      if (this.state) this.setPeople(this.state.people)
      if (!this.relayProblem) for (const note of this.early.splice(0)) this.takeNote(note)
      const next = this.relayProblem ? RELAY_AGAIN_MS : Math.max(60_000, expiresAt - Date.now() - RELAY_EARLY_MS)
      this.relayTimer = setTimeout(() => { void this.renewRelay() }, next)
    } catch {
      if (session.aborted) return
      this.relayProblem = true
      if (this.state) this.setPeople(this.state.people)
      this.relayTimer = setTimeout(() => { void this.renewRelay() }, RELAY_AGAIN_MS)
    } finally {
      clearTimeout(deadline)
      session.removeEventListener('abort', cancel)
    }
  }

  receive(event: MeetingEvent): void {
    if (this.stopped.signal.aborted) return
    const { state } = this
    switch (event.kind) {
      case 'state':
        return this.enter(event)
      case 'refused':
        // Turned away at the door, or told something about the last thing they did.
        if (event.act === 'join') return this.finish(event.message)
        if (event.act === 'signal') return
        return this.change({ notice: event.message })
      case 'over':
        return this.finish(event.reason === 'left' ? null : OVER[event.reason] ?? 'You left the meeting.')
      default:
    }
    if (!state) return
    switch (event.kind) {
      case 'person': {
        // Someone who moved to another tab takes their own place over: nobody came or went.
        const place = state.people.findIndex((p) => p.id === event.person.id || p.id === event.was)
        if (place < 0) this.pass(`${shownName(event.person)} joined.`)
        return this.setPeople(place < 0 ? [...state.people, event.person] : state.people.with(place, event.person))
      }
      case 'gone': {
        const gone = state.people.find((p) => p.id === event.id)
        if (!gone) return
        this.pass(`${shownName(gone)} left.`)
        return this.setPeople(state.people.filter((p) => p !== gone))
      }
      case 'estimate':
        return this.change({ estimate: event.estimate })
      case 'host':
        return this.change({ estimate: null, host: event.id, notice: event.id === state.you ? 'You are the host now.' : null })
      case 'key':
        return this.lock?.setKey(event.voiceKey.epoch, event.voiceKey.key)
      case 'signal':
        // Never renegotiate an existing direct call on a stale exception.
        if (this.holdDirect(event.from)) return
        if (this.waits(state.people.find((p) => p.id === event.from))) {
          if (this.early.length < EARLY_NOTES) this.early.push(event)
          return
        }
        return this.peerNote(event)
      case 'chat': {
        const from = state.people.find((p) => p.id === event.from)
        const name = from ? shownName(from) : 'Someone who left'
        return this.change({ chat: [...state.chat, { id: ++this.lines, from: event.from, name, text: event.text }].slice(-CHAT_KEPT) })
      }
      case 'asks':
        this.waitForAssistant(event.asks.find((ask) => ask.from === state.you && ask.state === 'waiting')?.id)
        return this.change({ asks: event.asks, changes: state.changes.filter((c) => event.asks.some((ask) => ask.id === c.id && ask.state === 'ready')) })
      case 'ask_change':
        return this.change({ changes: [...state.changes.filter((c) => c.id !== event.id), { id: event.id, count: event.count, drawn: event.drawn }] })
      case 'muted':
        if (this.mesh && !this.mesh.muted()) void this.mesh.toggleMic()
        return this.change({ notice: 'The host muted you. You can turn your microphone back on.' })
      case 'gather':
        this.change({ notice: `${state.people.find((p) => p.id === event.to)?.name ?? 'The host'} brought everyone together.` })
        return this.port.gather(event.to)
    }
  }

  /** The time a request has belongs to the request, whatever is on screen meanwhile and through a dropped line. */
  private waitForAssistant(id: string | undefined): void {
    if (this.waiting?.id === id) return
    clearTimeout(this.waiting?.timer)
    this.waiting = id === undefined ? null : { id, timer: setTimeout(() => this.change({ unheard: id }), NOBODY_LISTENS_MS) }
    this.change({ unheard: null })
  }

  private enter(event: Extract<MeetingEvent, { kind: 'state' }>): void {
    // Reconnecting can land in a new meeting on the same project, even with the same host.
    // Only restore the microphone, chat and listening choice for the original meeting.
    const previous = this.state?.startedAt === event.startedAt ? this.state : null
    const resumeMic = previous !== null && this.speakAgain
    this.speakAgain = false
    this.closeMesh()
    this.state = {
      you: event.you, host: event.host, startedAt: event.startedAt, people: event.people, canEnd: event.canEnd,
      muted: true, noVoice: null, direct: false, fading: previous?.fading ?? false, chat: previous?.chat ?? [], asks: [], unheard: previous?.unheard ?? null, changes: [], soundBlocked: false, failed: [], voiceHint: null, retrying: false, notice: null, passing: null,
    }
    this.sentFlags = JSON.stringify([true, false])
    const noVoice = this.startVoice(event)
    if (noVoice) this.state = { ...this.state, noVoice }
    this.setPeople(event.people)
    if (this.port.relayInside) void this.renewRelay()
    if (resumeMic) void this.toggleMic()
  }

  /** Voice needs our own encryption on it and a strong certificate. Without either there is none, and this says why. */
  private startVoice(event: Extract<MeetingEvent, { kind: 'state' }>): string | null {
    const me = event.people.find((p) => p.id === event.you)
    if (!event.voiceKey || !me || !this.port.voiceWorker) return 'Meetings on this server have no voice.'
    if (!canLockVoice() || !this.certificate) return 'Voice needs a newer browser. Everything else in the meeting works.'
    const worker = this.port.voiceWorker()
    const lock = voiceLock(worker, me.voice)
    // Without its worker nothing is sealed or opened, so there is only silence. Say so.
    worker.addEventListener('error', () => {
      if (this.lock !== lock) return
      this.closeMesh()
      this.change({ muted: true, failed: [], voiceHint: null, retrying: false, noVoice: "Voice couldn't start. Reload the page to try again. Everything else in the meeting works." })
    })
    lock.setKey(event.voiceKey.epoch, event.voiceKey.key)
    this.lock = lock
    this.mesh = connections(event.you, {
      signal: ({ to, data }) => { if (!this.holdDirect(to)) this.port.send({ kind: 'signal', to, data }) },
      state: () => this.meshChanged(),
      warn: (message) => {
        this.warned = message
        this.change({ notice: message })
      },
      blocked: () => this.change({ soundBlocked: true }),
    }, this.certificate, lock, this.relay)
    this.placeVoices()
    return null
  }

  /** If the other member retries first, both ends need fresh settings before they rebuild the connection. */
  private peerNote(note: Note): void {
    const { from, data } = note
    const { state } = this
    if (!state) return
    const peer = state.people.find((p) => p.id === from)
    if (!peer || this.withGuest(peer)) return this.takeNote(note)
    const queued = this.restarting.get(from)
    if (queued) {
      if (queued.length < EARLY_NOTES) queued.push(note)
      return
    }
    const retry = from < state.you ? data.type === 'offer' && (data.generation ?? 0) > 0 : data.type === 'retry'
    if (!retry || !this.port.relay || hasTurn(this.relay) || this.mesh?.state(from) !== 'failed'
      || (!this.fetching && Date.now() < this.nextPeerRefresh)) return this.takeNote(note)

    // Keep the offer ahead of its candidates. A dropped session discards the whole queue.
    const notes = [note]
    this.restarting.set(from, notes)
    this.nextPeerRefresh = Date.now() + PEER_REFRESH_MS
    void this.renewRelay().then(() => {
      if (this.restarting.get(from) !== notes) return
      this.restarting.delete(from)
      const current = this.state?.people.find((p) => p.id === from)
      if (current?.voice === peer.voice && !this.withGuest(current)) for (const message of notes) this.takeNote(message)
    })
  }

  private takeNote({ from, data }: Note): void {
    this.mesh?.receive({ sender: from, payload: data }).catch(() => {
      // The connection times out and retries by itself. Browser errors can contain private addresses.
      console.warn('[meeting] a connection note could not be used.')
    })
  }

  private withGuest(p: MeetingPerson | undefined): boolean {
    return p?.guest === true || this.state?.people.some((me) => me.id === this.state?.you && me.guest) === true
  }

  /** Nothing with a guest in it starts until the server has said whether it has a relay. */
  private waits(p: MeetingPerson | undefined): boolean {
    if (!this.withGuest(p) || hasTurn(this.relay)) return false
    if (!this.direct) return true
    // A failed refresh cannot authorize another guest or a replacement voice.
    if (!this.relayProblem) return false
    return !p || this.mesh?.state(p.id) !== 'connected' || !this.state?.people.some((peer) => peer.id === p.id && peer.voice === p.voice)
  }

  private holdDirect(id: string): boolean {
    return this.direct && this.relayProblem && this.withGuest(this.state?.people.find((p) => p.id === id))
  }

  /** Everyone at full volume, or each voice from where that person stands while people walk. */
  fadeVoices(on: boolean): void {
    this.change({ fading: on })
    this.placeVoices()
  }

  private placeVoices(): void {
    this.mesh?.placeVoices(this.state?.fading ? (id) => this.port.hear(id) ?? IN_FULL : null)
  }

  private pass(passing: string): void {
    clearTimeout(this.passingTimer)
    this.passingTimer = setTimeout(() => this.change({ passing: null }), PASSING_MS)
    this.change({ passing })
  }

  private setPeople(people: readonly MeetingPerson[]): void {
    if (!this.state) return
    const { you } = this.state
    const others = people.filter((p) => p.id !== you)
    // Muted means muted here too, whatever that person's browser still sends.
    for (const p of others) this.mesh?.silence(p.id, p.muted)
    // Both ends of a connection with a guest in it keep to the relay, or one of them would still give the other's address away.
    this.mesh?.update(others.filter((p) => !this.waits(p)).map((p) => ({ ...p, relayOnly: !this.direct && this.withGuest(p) })))
    this.change({ people, ...this.failures(people), direct: this.directWarning(people) })
  }

  private directWarning(people: readonly MeetingPerson[]): boolean {
    if (!this.direct) return false
    if (!this.relayProblem) return people.some((p) => p.guest)
    return people.some((p) => p.id !== this.state?.you && this.withGuest(p) && !this.waits(p))
  }

  /** The connections or this person's own microphone changed. */
  private meshChanged(): void {
    const { mesh, state } = this
    if (!mesh || !state) return
    const mic = mesh.microphone()
    if (mic !== this.watchedMic) {
      this.stopTalkingWatch?.()
      this.watchedMic = mic
      this.talking = false
      this.stopTalkingWatch = mic ? watchTalking(mic, (talking) => { this.talking = talking; this.sendFlags() }) : undefined
    }
    this.change({ muted: mesh.muted(), ...this.failures(state.people), direct: this.directWarning(state.people) })
    this.sendFlags()
  }

  private failures(people: readonly MeetingPerson[]): Partial<RoomState> {
    const { mesh, state } = this
    if (!mesh || !state) return {}
    const failed = people.filter((p) => p.id !== state.you && (mesh.state(p.id) === 'failed' || (this.relayProblem && this.waits(p)))).map((p) => p.id)
    const [first] = failed
    if (first === undefined) return { failed, voiceHint: null, ...(state.notice === this.warned ? { notice: null } : {}) }
    const cause = mesh.failure(first)
    const guidance = cause && VOICE_HINTS[cause]
    if (guidance) return { failed, voiceHint: guidance }
    const voiceHint = this.relayProblem
      ? 'Voice relay settings are unavailable. Retry voice or use chat.'
      : hasTurn(this.relay)
        ? 'Try switching between Wi-Fi and mobile data, then retry voice.'
        : 'This server provided no voice relay. Try another network or ask the host to check the relay.'
    return { failed, voiceHint }
  }

  private sendFlags(): void {
    if (!this.mesh) return
    const muted = this.mesh.muted()
    const flags = { muted, talking: this.talking && !muted }
    const next = JSON.stringify([flags.muted, flags.talking])
    if (next === this.sentFlags) return
    if (this.port.send({ kind: 'flags', ...flags })) this.sentFlags = next
  }

  /** Asks the browser for the microphone the first time it is turned on. */
  async toggleMic(): Promise<void> {
    if (!this.mesh) return
    try {
      await this.mesh.toggleMic()
      this.change({ notice: null })
    } catch (err) {
      this.change({ notice: err instanceof DOMException && err.name === 'NotAllowedError'
        ? "Your browser didn't allow the microphone. Allow it for this site, then try again."
        : 'No microphone could be used. Check that one is connected.' })
    }
  }

  say(text: string): boolean {
    const line = text.trim()
    return line !== '' && this.act({ kind: 'chat', text: line })
  }

  /** Ask this person's own assistant for a change. A second request replaces the first. */
  ask(text: string, place: AskPlace | undefined): boolean {
    const words = text.trim()
    return words !== '' && this.act({ kind: 'ask', text: words, ...(place ? { place } : {}) })
  }

  act(act: MeetingAct): boolean {
    const sent = this.port.send(act)
    if (!sent) this.change({ notice: 'The connection dropped. Coming back…' })
    return sent
  }

  listen(): void {
    this.change({ soundBlocked: false })
    this.mesh?.listen()
  }

  async retry(): Promise<void> {
    const mesh = this.mesh
    if (!mesh || !this.state?.failed.length || this.state.retrying) return
    this.change({ retrying: true })
    try {
      await this.renewRelay()
      if (this.mesh === mesh) mesh.retry()
    } finally {
      if (this.mesh === mesh) this.change({ retrying: false })
    }
  }

  /** The line to the model dropped. The server has let go of this person, so voice stops until they are back in. */
  dropped(): void {
    if (this.stopped.signal.aborted) return
    // A new admission needs its own relay check. Keep TURN, never a previous direct exception.
    clearTimeout(this.relayTimer)
    this.relaySession.abort()
    this.relaySession = new AbortController()
    this.fetching = null
    this.direct = !this.port.relay
    if (!this.state) return
    this.speakAgain = this.mesh !== null && !this.mesh.muted()
    this.closeMesh()
    this.change({ muted: true, direct: false, failed: [], voiceHint: null, retrying: false, notice: 'The connection dropped. Coming back…' })
  }

  /** Whether to start the meeting again after a dropped line: only when nobody else was in it to keep it going. */
  alone(): boolean {
    return this.state !== null && this.state.people.length <= 1
  }

  leave(): void {
    if (this.stopped.signal.aborted) return
    this.port.send({ kind: 'leave' })
    this.finish(null)
  }

  private finish(message: string | null): void {
    if (this.stopped.signal.aborted) return
    this.stopped.abort()
    this.relaySession.abort()
    clearTimeout(this.relayTimer)
    clearTimeout(this.passingTimer)
    clearTimeout(this.waiting?.timer)
    this.closeMesh()
    this.state = null
    this.port.over(message)
    for (const listen of this.listeners) listen()
  }

  private closeMesh(): void {
    this.stopTalkingWatch?.()
    this.stopTalkingWatch = undefined
    this.watchedMic = null
    this.talking = false
    this.early = []
    this.restarting.clear()
    this.nextPeerRefresh = 0
    const { mesh } = this
    this.mesh = null
    this.lock = null
    mesh?.close()
  }

  private change(next: Partial<RoomState>): void {
    if (!this.state) return
    this.state = { ...this.state, ...next }
    for (const listen of this.listeners) listen()
  }
}
