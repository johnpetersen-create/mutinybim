import { elementsOfKind, meshFileBodies, PLAY_MODEL_ID, playDisplayContext, siteOf, viewCropBox3d, type Actor, type ModelState, type ViewElement } from '@permitzip/bim-kernel'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import type { EditorWalkPeoplePort } from '@permitzip/bim-editor-host'
import { GuestClient } from '@permitzip/bim-sync/guest-client'
import { loadAddOns } from '../../contracts/building-model/add-ons'
import { initPartGeometry } from '../../contracts/bim/part-geometry'
import { place3dView } from './show-view-3d'
import { GuestShapes, type GuestMeshFile } from './guest-shapes'
import { WalkPeople } from './walk-people'
import { WalkLine } from './walk-line'

/** How long a dropped guest tries to come back. The server keeps their place about as long. */
const RETURN_MS = 2 * 60_000
/** A line that never opened: nobody can say why, but the link has most likely ended. */
const TRIES = 3
const RETRY_MS = [500, 1000, 2000, 4000, 8000] as const

export interface GuestState {
  readonly me: Actor
  readonly viewer: ModelViewer3D | null
  readonly model: ModelState | null
  /** The view they start in, which says how they walk and what there is to play. */
  readonly view: ViewElement | null
  /** That view, and the others with a game to play. */
  readonly views: readonly ViewElement[]
  /** The building is drawn and they stand in it. */
  readonly ready: boolean
  readonly online: boolean
  /** How much of the building has arrived, 0 to 1. */
  readonly arrived: number
  readonly problem: string | null
  /** When the link ends and everyone on it leaves, in ms. */
  readonly endsAt: number | null
}

export interface GuestLine {
  /** A release has no line back to the meeting or the live model. */
  readonly frozen?: { readonly model: ModelState; readonly startViewId: string | null }
  readonly url: string
  /** The line's fixed name and this guest's session, offered as WebSocket protocols so neither is ever in an address. */
  readonly protocols: readonly string[]
  /** The host's own code for "you are out": coming back won't work. */
  readonly closedCode: number
  /** Fetches an imported object's exact shape, or a part's detailed look. Without it, the first isn't drawn and the second is plain. */
  readonly meshFile?: GuestMeshFile
  /** The people the host offers to whoever walks. Without it, whoever chose nobody is drawn plain. */
  readonly walkPeople?: EditorWalkPeoplePort
}

/**
 * A guest's page: the line their link opened, and the same 3D model everyone walks in.
 * It is what `ModelSession` is to the editor, with nothing to edit, pick or undo.
 */
export class GuestSession {
  readonly walks = new WalkLine({ viewer: () => this.state.viewer, line: () => (this.state.online ? this.client : null), me: () => this.state.me.id, guest: true })
  private readonly client: GuestClient
  private readonly shapes: GuestShapes | null
  private readonly people: WalkPeople | undefined
  private socket: WebSocket | null = null
  private state: GuestState = { me: { id: 'guest', kind: 'human', name: 'Guest' }, viewer: null, model: null, view: null, views: [], ready: false, online: false, arrived: 0, problem: null, endsAt: null }
  private readonly listeners = new Set<() => void>()
  private readonly walkers = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private lostAt: number | null = null
  private tries = 0
  private over = false
  private module: typeof import('@permitzip/bim-viewer-3d') | null = null
  /** What the building was last shown as. Undefined: not shown yet. */
  private showing: { view: ViewElement | null } | undefined
  private placing: Promise<void> = Promise.resolve()
  /** Whether the building stands. Until it does, `show` draws the newest there is. */
  private stands = false

  constructor(private readonly container: HTMLElement, private readonly line: GuestLine, private readonly out: (why: string) => void) {
    this.shapes = line.meshFile ? new GuestShapes(line.meshFile, () => this.redraw()) : null
    this.people = line.walkPeople && new WalkPeople(line.walkPeople)
    this.client = new GuestClient((text) => {
      if (this.socket?.readyState !== WebSocket.OPEN) return false
      this.socket.send(text)
      return true
    }, {
      onWelcome: (me) => {
        this.lostAt = null
        this.tries = 0
        this.change({ me, online: true, problem: null })
        this.shapes?.again()
      },
      onModel: (model, startViewId) => this.receiveModel(model, startViewId),
      onPresence: (id, presence, guest) => {
        if (presence) this.walkers.add(id)
        else this.walkers.delete(id)
        this.walks.heard(id, presence, guest)
      },
      onMeeting: (message) => this.walks.heardMeeting(message),
      onArriving: (arrived) => this.change({ arrived }),
      onLinkEnds: (endsAt) => this.change({ endsAt }),
      onProblem: (problem) => this.change({ problem }),
      onOut: (why) => this.finish(why),
    })
    void this.start()
    if (line.frozen) this.receiveModel(line.frozen.model, line.frozen.startViewId)
    else this.connect()
  }

  get frozen(): boolean { return !!this.line.frozen }

  private receiveModel(model: ModelState, startViewId: string | null) {
    const start = startViewId === null ? undefined : model.elements[startViewId]
    const view = start?.kind === 'view' ? start : null
    this.change({ model, view, views: this.sameViews(elementsOfKind(model.elements, 'view')), arrived: 1, problem: null })
    this.draw()
    this.shapes?.building(model)
  }

  readonly subscribe = (listen: () => void): (() => void) => {
    this.listeners.add(listen)
    return () => { this.listeners.delete(listen) }
  }

  readonly snapshot = (): GuestState => this.state

  private async start(): Promise<void> {
    try {
      const geometry = initPartGeometry().catch((err: unknown) => console.error('[guest] geometry engine failed to load', err))
      const [module] = await Promise.all([import('@permitzip/bim-viewer-3d'), loadAddOns(), geometry])
      if (this.over) return
      this.module = module
      const viewer = new module.ModelViewer3D(this.container, {
        guest: true,
        workerUrl: '/api/building-model/fragments-worker',
        // Only the pictures a character's own file brings. The project's stay in the project.
        pictures: async ({ fileId }) => {
          const picture = meshFileBodies.picture(PLAY_MODEL_ID, fileId) ?? this.people?.picture(fileId)
          if (!picture) throw new Error('a guest has no such picture')
          return picture
        },
        walkPeople: this.people,
        // Nobody asked them whether to go to an address in this building, so their page goes to none. They are only told
        // the digest of a file the model has.
        visualFiles: { keptOnly: true, has: () => true, read: (digest) => this.shapes?.look(digest) ?? Promise.resolve(null) },
      })
      viewer.setPaused(true)
      this.change({ viewer })
      this.draw()
    } catch (err) {
      console.error('[guest] the 3D view could not start', err)
      this.finish("This browser can't show the building in 3D. Try another one, or turn on graphics acceleration.")
    }
  }

  /** The list they had while its views are the same, so an edit elsewhere is no news to whoever reads it. */
  private sameViews(views: readonly ViewElement[]): readonly ViewElement[] {
    const had = this.state.views
    return views.length === had.length && views.every((view, i) => view === had[i]) ? had : views
  }

  private draw(): void {
    const { module, state: { viewer, model, view } } = this
    if (!viewer || !model || !module) return
    // An edit elsewhere never moves anybody.
    if (this.showing?.view === view) return this.redraw()
    const showing = { view }
    this.showing = showing
    const cancelled = () => this.over || this.showing !== showing
    this.placing = this.placing.then(() => this.show(module, viewer, view, cancelled)).catch((err: unknown) => {
      if (cancelled()) return
      // The next copy can retry this view, even when the host has no starting view.
      this.showing = undefined
      this.stands = false
      console.error('[guest] the building could not be shown', err)
      this.change({ problem: "The building couldn't be shown. Reload the page to try again." })
    })
  }

  private redraw(): void {
    const { viewer, model } = this.state
    if (this.stands && viewer && model) viewer.setAuthored(model, model)
  }

  private async show({ atmosphereStateFromView, kernelToScene, liveView }: typeof import('@permitzip/bim-viewer-3d'), viewer: ModelViewer3D, view: ViewElement | null, cancelled: () => boolean): Promise<void> {
    const first = !this.state.ready
    if (cancelled() || !this.state.model) return
    if (first) {
      // Said before the building is drawn, or all of it would be, only to be narrowed.
      viewer.setAuthoredLevels(view ? liveView(this.state.model, view).levels : null)
      try {
        await viewer.shapesAhead(this.state.model, cancelled)
      } catch (err: unknown) {
        if (!cancelled()) console.error('[guest] shapes were not worked out ahead', err)
      }
    }
    const { model } = this.state
    if (cancelled() || !model) return
    const { basePoint } = siteOf(model)
    const origin = kernelToScene(basePoint.x, basePoint.y, basePoint.z)
    viewer.setProjectOrigin(origin)
    viewer.setOriginGizmo(origin, false)
    // Everything a saved view says about how the building looks, as the editor shows it.
    viewer.setDisplayContext(playDisplayContext(view))
    viewer.setCategoryView(view)
    viewer.setVisualStyle(view ? view.props?.visualStyle ?? 'shaded_edges' : 'realistic')
    viewer.setWalkVisualStyle(view?.props?.visualStyle ? null : 'realistic')
    viewer.setProjection(view?.props?.projection ?? 'perspective')
    viewer.setAtmosphere(atmosphereStateFromView(view?.props?.atmosphere))
    viewer.setCropBox(view ? viewCropBox3d(model, view) : null, { crop: view?.props?.cropView !== false, show: false })
    this.stands = true
    viewer.setAuthored(model, model)
    viewer.setPaused(false)
    // Somebody already walking stays where they are.
    if (first && view) {
      if (!await place3dView(viewer, model, view, { levels: liveView(model, view).levels, cancelled })) return
    } else if (first) await viewer.frame(undefined, false)
    if (cancelled()) return
    this.change({ ready: true })
    this.shapes?.begin()
  }

  private connect(): void {
    if (this.over) return
    const socket = new WebSocket(this.line.url, [...this.line.protocols])
    this.socket = socket
    socket.addEventListener('open', () => {
      if (this.socket === socket) this.client.connected()
    })
    socket.addEventListener('message', (e) => {
      if (this.socket === socket) this.client.receive(String(e.data))
    })
    socket.addEventListener('close', (e) => {
      if (this.socket !== socket || this.over) return
      this.socket = null
      this.client.disconnected()
      if (e.code === this.line.closedCode) return this.finish(e.reason || 'The host closed this link.')
      this.dropped()
    })
  }

  private dropped(): void {
    for (const id of this.walkers) this.walks.heard(id, null)
    this.walkers.clear()
    if (this.state.online) this.change({ online: false })
    this.walks.dropped()
    const now = Date.now()
    this.lostAt ??= now
    this.tries += 1
    if (this.tries > TRIES && now - this.lostAt > RETURN_MS || this.tries > TRIES && !this.state.model) {
      return this.finish("Couldn't get in. The link may have ended. Ask the host for a new one.")
    }
    this.timer = setTimeout(() => this.connect(), RETRY_MS[Math.min(this.tries - 1, RETRY_MS.length - 1)])
  }

  private finish(why: string): void {
    if (this.over) return
    this.dispose()
    this.out(why)
  }

  dispose(): void {
    if (this.over) return
    this.over = true
    clearTimeout(this.timer)
    this.client.dispose()
    this.shapes?.dispose()
    this.people?.dispose()
    this.walks.dropped()
    this.socket?.close()
    this.socket = null
    const { viewer } = this.state
    this.change({ viewer: null, online: false, ready: false })
    viewer?.dispose()
  }

  private change(next: Partial<GuestState>): void {
    this.state = { ...this.state, ...next }
    for (const listen of this.listeners) listen()
  }
}
