import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import type { Presence } from '@permitzip/bim-sync'
import type { MeetingAct, MeetingServerMessage } from '@permitzip/bim-sync/meetings'

/** The open line to the model's server, as far as a walk needs it. */
export interface WalkSender {
  publishPresence: (activity: Presence['activity']) => void
  /** False when the line is down or the server has no meetings. */
  meet: (act: MeetingAct) => boolean
  servesMeetings: () => boolean
}

interface WalkLinePort {
  readonly viewer: () => ModelViewer3D | null
  readonly line: () => WalkSender | null
  /** Who is here, so another page of theirs isn't drawn as somebody else. */
  readonly me: () => string
  /** This page came in by a guest link. */
  readonly guest?: true
}

/**
 * What passes between people in one model besides edits: where they walk, what they use and what they say.
 * A signed-in person's connection and a guest's both have one, so the two hear and send the same things.
 */
export class WalkLine {
  private sharing: { readonly counts: Set<(n: number) => void>; others: number; stop: () => void } | null = null
  private people = 0
  private readonly listeners = new Set<(message: MeetingServerMessage) => void>()

  constructor(private readonly port: WalkLinePort) {}

  /** Somebody walks: straight to the animation, never through React. True when that is all this was. */
  heard(connectionId: string, presence: Presence | null, guest = false): boolean {
    const viewer = this.port.viewer()
    const pose = presence?.activity.kind === 'idle' ? presence.activity.walk : undefined
    if (!presence || !pose) {
      viewer?.updateWalker(connectionId, null)
      return false
    }
    const { actor } = presence
    if (actor.id !== this.port.me() && actor.kind === 'human') {
      // Nobody checked a guest's name, so it always says so: over their head, where they point, on what they drive.
      viewer?.updateWalker(connectionId, { ...actor, name: guest ? `${actor.name} (guest)` : actor.name, pose, guest })
    }
    return true
  }

  heardMeeting(message: MeetingServerMessage): void {
    if (message.type === 'meeting_status') this.people = message.people
    for (const listen of this.listeners) listen(message)
  }

  /** The line dropped, or goes to another model now. */
  dropped(): void {
    // A share publishes to the line it was opened on. Retire it before
    // a new meeting can subscribe, even if the old controls are still up.
    const previous = this.sharing
    this.sharing = null
    previous?.counts.clear()
    previous?.stop()
    this.heardMeeting({ type: 'meeting_status', people: 0 })
  }

  /** Walking together and a meeting can both want this. The first starts it and the last one to stop ends it. */
  readonly shareWalk = (count: (n: number) => void): (() => void) | undefined => {
    const line = this.port.line()
    if (!line) return
    let share = this.sharing
    if (share) count(share.others)
    else {
      const counts = new Set<(n: number) => void>()
      const next = { counts, others: 0, stop: () => undefined as void }
      const stop = this.port.viewer()?.shareWalk((walk) => {
        if (line === this.port.line()) line.publishPresence(walk ? { kind: 'idle', walk } : { kind: 'idle' })
      }, (n) => {
        next.others = n
        for (const tell of counts) tell(n)
      }, this.port.guest)
      if (!stop) return
      next.stop = stop
      share = this.sharing = next
    }
    const current = share
    current.counts.add(count)
    return () => {
      if (!current.counts.delete(count) || current.counts.size > 0) return
      if (this.sharing === current) this.sharing = null
      current.stop()
    }
  }

  /** Hear this model's meeting: how many are in (told at once), and while in it, what happens there. */
  readonly watchMeeting = (listen: (message: MeetingServerMessage) => void): (() => void) => {
    this.listeners.add(listen)
    listen({ type: 'meeting_status', people: this.people })
    return () => { this.listeners.delete(listen) }
  }

  readonly meet = (act: MeetingAct): boolean => this.port.line()?.meet(act) ?? false

  readonly servesMeetings = (): boolean => this.port.line()?.servesMeetings() ?? false

  readonly followWalker = (connectionId: string, ended: Parameters<ModelViewer3D['followWalker']>[1]): (() => void) | null =>
    this.port.viewer()?.followWalker(connectionId, ended) ?? null

  readonly comeToWalker = (connectionId: string, place: number): void => this.port.viewer()?.comeToWalker(connectionId, place)

  readonly hearWalker = (connectionId: string): ReturnType<ModelViewer3D['hearWalker']> => this.port.viewer()?.hearWalker(connectionId) ?? null
}
