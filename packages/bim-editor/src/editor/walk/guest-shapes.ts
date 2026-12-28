import { elementsOfKind, meshFileBodies, PLAY_MODEL_ID, setOpenModel, shapeFileDigestsIn, type ModelState } from '@permitzip/bim-kernel'

/** Asks the server for one mesh file, by its digest. */
export type GuestMeshFile = (digest: string, signal: AbortSignal) => Promise<Response>

/** A file can be refused for a moment: the line just dropped, or an edit is on its way. */
const TRIES = 3
/** Loading many takes a while on a slow line. What has arrived by then is drawn without waiting for the rest. */
const DRAW_AFTER_MS = 10_000

/** Gives the walk a frame. A hidden page draws none, so it doesn't wait long for one. */
export const frame = () => new Promise<void>((resolve) => {
  const late = setTimeout(resolve, 50)
  requestAnimationFrame(() => {
    clearTimeout(late)
    resolve()
  })
})

/**
 * The exact shapes of imported objects in a guest's building. They come after the building is on screen, one at a time,
 * and are read a few milliseconds per frame, so people can walk and talk meanwhile. Drawing them redraws the building,
 * so it is done once for all that arrived together. Until then, or when one can't be had, its part isn't drawn.
 */
export class GuestShapes {
  private readonly closing = new AbortController()
  private readonly release = [meshFileBodies.open(PLAY_MODEL_ID), setOpenModel(PLAY_MODEL_ID)]
  private readonly tries = new Map<string, number>()
  private wanted: ReadonlySet<string> = new Set()
  private begun = false
  private busy = false
  private undrawnSince: number | null = null

  constructor(private readonly ask: GuestMeshFile, private readonly draw: () => void) {}

  /** The building as it is now. It has just been drawn, with every shape that had arrived. */
  building({ elements }: ModelState): void {
    this.undrawnSince = null
    this.wanted = new Set(elementsOfKind(elements, 'part_type').flatMap((el) => shapeFileDigestsIn(el.definition)))
    void this.load()
  }

  /** The building is on screen. */
  begin(): void {
    this.begun = true
    void this.load()
  }

  /** The line is back, so what was refused while it was down is asked for again. */
  again(): void {
    this.tries.clear()
    void this.load()
  }

  /** A part's detailed look. The viewer asks for one at a time, when they come near. */
  async look(digest: string): Promise<Uint8Array | null> {
    const answer = await this.ask(digest, this.closing.signal)
    if (!answer.ok) throw new Error(`the server answered ${answer.status}`)
    return new Uint8Array(await answer.arrayBuffer())
  }

  dispose(): void {
    if (this.closing.signal.aborted) return
    this.closing.abort()
    for (const release of this.release) release()
  }

  private next(): string | undefined {
    return [...this.wanted].find((digest) => !meshFileBodies.has(PLAY_MODEL_ID, digest) && (this.tries.get(digest) ?? 0) < TRIES)
  }

  private async load(): Promise<void> {
    if (!this.begun || this.busy) return
    this.busy = true
    const { signal } = this.closing
    try {
      await frame()
      for (let digest = this.next(); digest !== undefined && !signal.aborted; digest = this.next()) {
        this.tries.set(digest, (this.tries.get(digest) ?? 0) + 1)
        const why = await this.one(digest, signal).catch((err: unknown) => (err instanceof Error ? err.message : String(err)))
        if (signal.aborted) return
        if (why === null) this.undrawnSince ??= performance.now()
        else {
          console.warn('[guest] an imported shape could not be loaded', { digest, why })
          await new Promise((resolve) => setTimeout(resolve, 1000))
        }
        if (this.undrawnSince !== null && performance.now() - this.undrawnSince > DRAW_AFTER_MS) this.show()
      }
    } finally {
      this.busy = false
    }
    if (!signal.aborted && this.undrawnSince !== null) this.show()
  }

  private show(): void {
    this.undrawnSince = null
    this.draw()
  }

  private async one(digest: string, signal: AbortSignal): Promise<string | null> {
    const answer = await this.ask(digest, signal)
    if (!answer.ok) return `the server answered ${answer.status}`
    return meshFileBodies.addInSlices(PLAY_MODEL_ID, digest, new Uint8Array(await answer.arrayBuffer()), { turn: frame, wanted: () => !signal.aborted })
  }
}
