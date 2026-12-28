import { z } from 'zod'
import { avatarOf, meshFileBodies, meshFileDigestsIn, partTypeDefinitionSchema, type AvatarHands, type PartTypeDefinition } from '@permitzip/bim-kernel'
import type { EditorWalkPeoplePort } from '@permitzip/bim-editor-host'
import type { AvatarChoice, OfferedLooks } from '@permitzip/bim-viewer-3d'
import { readAnswer } from '../../contracts/read-answer'
import { frame } from './guest-shapes'

/** The files are held under an id of their own, so none of them makes the building's drawings out of date. */
const FILES = 'walk-people'
/** Anyone in a walk can say they are anybody, so only this many the list doesn't have are asked about. */
const MOST_ASKED = 64
const MOST_BYTES = 32 * 1024 * 1024

const color = z.string().regex(/^#[0-9a-f]{6}$/i)
/** Hands this page can't read are plain gloves, and whose they are can still be walked as. */
const hands = z.looseObject({ hand: color, sleeve: color.optional(), finish: z.string().optional() }).optional().catch(undefined)
const who = z.looseObject({ id: z.string().min(1).max(200), name: z.string(), hands })
const peopleAnswer = z.looseObject({ everyday: z.array(z.string()), figures: z.array(who).max(2000) })
const personAnswer = z.looseObject({ definition: partTypeDefinitionSchema.nullable() })

interface Known {
  /** Null until the host has said, also when it couldn't be asked. */
  offered: boolean | null
  definition?: PartTypeDefinition
  figure: 'unread' | 'reading' | 'ready' | 'failed'
}

/**
 * The people a host offers to whoever walks, for one page. Who there are is
 * read when a walk begins, and a figure when somebody here is seen as them:
 * one at a time, a few milliseconds in each frame, so the walk goes on. One
 * that can't be had is left alone until the next walk, and whoever would be
 * them is drawn plain.
 */
export class WalkPeople implements OfferedLooks {
  private readonly closing = new AbortController()
  private readonly known = new Map<string, Known>()
  private readonly types = new WeakSet<PartTypeDefinition>()
  private readonly listeners = new Set<() => void>()
  private list: z.infer<typeof peopleAnswer> | null = null
  /** Null: not asked, or it failed. */
  private asking: Promise<void> | null = null
  private begun = false
  private unlisted = 0
  private last: Promise<void> = Promise.resolve()
  private release: (() => void) | null = null

  constructor(private readonly port: EditorWalkPeoplePort) {}

  begin(): void {
    if (this.closing.signal.aborted) return
    this.begun = true
    for (const [id, person] of this.known) {
      if (person.figure !== 'failed') continue
      if (person.offered === null) {
        // The host never said whether it has them. Whoever is seen as them again is asked about in place of this time.
        this.known.delete(id)
        this.unlisted--
      } else person.figure = 'unread'
    }
    if (this.list) return
    this.asking ??= this.read(readAnswer(this.port.read({}, { signal: this.closing.signal }), peopleAnswer, 'load the people to walk as'), (list) => {
      this.list = list
      for (const { id } of list.figures) this.known.set(id, { figure: 'unread', ...this.known.get(id), offered: true })
    }, () => { this.asking = null })
  }

  everyday(): readonly string[] | null {
    return this.list?.everyday ?? null
  }

  choices(): readonly AvatarChoice[] {
    return this.list?.figures ?? []
  }

  has(typeId: string): boolean | null {
    const person = this.known.get(typeId)
    if (person) return person.offered ?? (person.figure === 'failed' ? false : null)
    // Whoever is on the list needs no question of their own.
    if (!this.begun || (this.asking && !this.list)) return null
    if (this.unlisted >= MOST_ASKED) return false
    this.unlisted++
    const asked: Known = { offered: null, figure: 'unread' }
    this.known.set(typeId, asked)
    void this.type(typeId, asked)
    return null
  }

  figure(typeId: string): PartTypeDefinition | null {
    if (this.has(typeId) !== true) return null
    const person = this.known.get(typeId)
    if (person?.figure === 'ready') return person.definition ?? null
    if (person?.figure === 'unread') {
      person.figure = 'reading'
      this.last = this.last.then(() => this.load(typeId, person))
    }
    return null
  }

  hands(typeId: string): AvatarHands | null {
    const listed = this.list?.figures.find(({ id }) => id === typeId)?.hands
    if (listed) return listed
    // One the list doesn't have, whom the walk itself names.
    const definition = this.known.get(typeId)?.definition
    return (definition && avatarOf(definition)?.hands) ?? null
  }

  awaits(typeId: string): boolean {
    const person = this.known.get(typeId)
    return person ? person.figure !== 'failed' && (person.offered === null || person.offered && person.figure !== 'ready') : this.asking !== null && !this.list
  }

  filesOf(definition: PartTypeDefinition): string | null {
    return this.types.has(definition) ? FILES : null
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** A picture one of their files brings, null for any other. */
  picture(fileId: string): Uint8Array | null {
    return meshFileBodies.picture(FILES, fileId)
  }

  dispose(): void {
    this.closing.abort()
    this.listeners.clear()
    this.release?.()
    this.release = null
  }

  private async read<T>(answer: Promise<T>, found: (value: T) => void, missing: () => void): Promise<void> {
    try {
      const value = await answer
      if (this.closing.signal.aborted) return
      found(value)
    } catch (err) {
      if (this.closing.signal.aborted) return
      console.warn('[walk] somebody to walk as could not be loaded', err)
      missing()
    }
    for (const listener of this.listeners) listener()
  }

  private type(id: string, person: Known): Promise<void> {
    return this.read(readAnswer(this.port.read({ id }, { signal: this.closing.signal }), personAnswer, 'load somebody to walk as'), ({ definition }) => {
      person.offered = definition !== null
      if (!definition) return void (person.figure = 'failed')
      this.types.add(definition)
      person.definition = definition
    }, () => { person.figure = 'failed' })
  }

  private async load(id: string, person: Known): Promise<void> {
    if (!person.definition) await this.type(id, person)
    const { signal } = this.closing, { definition } = person
    if (!definition || signal.aborted) return
    await this.read(this.files(id, definition), () => { person.figure = 'ready' }, () => { person.figure = 'failed' })
  }

  private async files(id: string, definition: PartTypeDefinition): Promise<void> {
    const { signal } = this.closing
    const [digest, ...more] = meshFileDigestsIn(definition)
    if (!digest || more.length > 0) throw new Error(`${id} isn't drawn from one file`)
    this.release ??= meshFileBodies.open(FILES, { apart: true })
    if (meshFileBodies.has(FILES, digest)) return
    const answer = await this.port.file({ id }, { signal })
    if (!answer.ok) throw new Error(`the server answered ${answer.status} for ${id}`)
    if (Number(answer.headers?.get('content-length') ?? 0) > MOST_BYTES) throw new Error(`the file of ${id} is too large`)
    const why = await meshFileBodies.addInSlices(FILES, digest, new Uint8Array(await answer.arrayBuffer()), { turn: frame, wanted: () => !signal.aborted })
    if (why !== null) throw new Error(`${id}: ${why}`)
  }
}
