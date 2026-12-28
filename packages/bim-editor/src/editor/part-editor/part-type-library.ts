import { checkPicture, isLibraryPicture, partPictures, partWithoutPictures, readablePartTypeDefinitionSchema, type PartTypeDefinition } from '@permitzip/bim-kernel'
import type { EditorDataAnswer, EditorDataHost, EditorPartPublishRequest } from '@permitzip/bim-editor-host'
import type { ReadPaintedPicture } from '@permitzip/bim-editor/host/project-picture'
import { unavailableWords } from '@permitzip/bim-editor/host/unavailable'
import { confirmedPartPublish, isPartPublishRefusal, type LibraryPartTypeEntry } from '../../contracts/bim/firm-part-versions'

/**
 * The browser's side of the firm library's part types
 * (`/api/bim/library/part-types`): read every part type with its revisions'
 * size hashes, and publish a drawn part as its next revision. Shared by the
 * part editor's Publish… and the placed part's update review.
 */

export type PublishAnswer = { readonly ok: true; readonly revision: number; readonly upToDate: boolean } | { readonly ok: false; readonly message: string }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

async function bodyOf(res: EditorDataAnswer, what: string): Promise<unknown> {
  return res.json().catch((err: unknown) => {
    console.error(`[part-type-library] ${what}: the answer wasn't JSON`, err)
    return null
  })
}

export async function libraryErrorText(res: EditorDataAnswer): Promise<string> {
  const body = await bodyOf(res, 'read library error')
  return isRecord(body) && typeof body.error === 'string' ? body.error : `HTTP ${res.status}`
}

function isEntry(v: unknown): v is LibraryPartTypeEntry {
  return isRecord(v) && typeof v.id === 'string' && typeof v.key === 'string' && typeof v.revision === 'number' && Array.isArray(v.revisions) && readablePartTypeDefinitionSchema.safeParse(v.definition).success
}

/** The firm library refused or failed a read; `status` is its HTTP answer (403: this person may not read the library). */
export class LibraryReadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'LibraryReadError'
  }
}

/** Sent, with no answer that says what became of it. `sent` is the part as it went: sending that again under the same request ID recovers the receipt, and reads no picture again. */
export class PublishUnconfirmed extends Error {
  constructor(
    readonly sent: PartTypeDefinition,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : 'No matching publish receipt was received.', { cause })
    this.name = 'PublishUnconfirmed'
  }
}

type LibraryPort = EditorDataHost['firmLibrary']
const PART_TYPES = "The firm library's part types"

export async function fetchLibraryPartTypesFrom(port: LibraryPort): Promise<{ readonly canPublish: boolean; readonly partTypes: LibraryPartTypeEntry[] }> {
  // 404: there is no firm library here to read, said like any refused read.
  if (!port) throw new LibraryReadError(unavailableWords(PART_TYPES), 404)
  const res = await port.partTypes()
  const body = await bodyOf(res, 'list')
  if (!res.ok) throw new LibraryReadError(isRecord(body) && typeof body.error === 'string' ? body.error : `The firm library answered HTTP ${res.status}`, res.status)
  if (!isRecord(body) || !Array.isArray(body.partTypes)) throw new Error('The firm library answered without its part types')
  const partTypes: LibraryPartTypeEntry[] = []
  for (const p of body.partTypes) {
    if (isEntry(p)) partTypes.push(p)
    else console.error('[part-type-library] a part type did not parse; leaving it out', isRecord(p) ? p.id : p)
  }
  return { canPublish: body.canPublish === true, partTypes }
}

/**
 * The part type as the library may keep it. Every picture on it is read as
 * this person may read it, checked, and copied to a library that keeps
 * pictures. Throws in words when one can't be: a part never loses a picture
 * without anybody being told.
 */
async function partForLibrary(port: NonNullable<LibraryPort>, whole: PartTypeDefinition, read: ReadPaintedPicture | undefined): Promise<PartTypeDefinition> {
  const kept = new Map<string, string>()
  if (port.keepPicture && read) {
    for (const picture of partPictures(whole)) {
      if (kept.has(picture.contentHash)) continue
      if (isLibraryPicture(picture.fileId)) {
        kept.set(picture.contentHash, picture.contentHash)
        continue
      }
      const bytes = await read(picture.fileId)
      const file = await checkPicture(picture, bytes)
      if ('problem' in file) throw new Error(file.problem)
      const res = await port.keepPicture({ bytes })
      if (!res.ok) throw new Error(await libraryErrorText(res))
      const body = await bodyOf(res, 'keep a picture')
      if (!isRecord(body) || typeof body.contentHash !== 'string') throw new Error("The library didn't say that it kept the picture.")
      kept.set(picture.contentHash, body.contentHash)
    }
  }
  return partWithoutPictures(whole, ({ contentHash }) => kept.get(contentHash) ?? null).definition
}

/** `read`: how this person reads the pictures on it, to copy them for a library that keeps pictures. */
export async function publishPartTypeFrom(port: LibraryPort, whole: PartTypeDefinition, baseRevision?: number, requestId?: string, read?: ReadPaintedPicture): Promise<PublishAnswer> {
  if (!port) return { ok: false, message: unavailableWords('Publishing to the firm library') }
  let definition: PartTypeDefinition
  try {
    definition = await partForLibrary(port, whole, read)
  } catch (err) {
    console.error('[part-type-library] copying a picture failed', err)
    return { ok: false, message: `Nothing was published, because a picture on this part couldn't be copied to the library. ${err instanceof Error ? err.message : ''}`.trim() }
  }
  try {
    return await sendPart(port, definition, baseRevision, requestId)
  } catch (err) {
    throw new PublishUnconfirmed(definition, err)
  }
}

async function sendPart(port: NonNullable<LibraryPort>, definition: PartTypeDefinition, baseRevision: number | undefined, requestId: string | undefined): Promise<PublishAnswer> {
  let request: EditorPartPublishRequest | undefined
  let res: EditorDataAnswer
  if (port.publishPartTypeAtRevision) {
    if (baseRevision === undefined || !requestId) return { ok: false, message: 'Open Publish to confirm this edit.' }
    request = { definition, baseRevision, requestId }
    res = await port.publishPartTypeAtRevision(request)
  } else {
    res = await port.publishPartType({ definition })
  }
  const body = await bodyOf(res, 'publish')
  if (request) {
    const confirmed = res.ok && confirmedPartPublish(request, body)
    if (confirmed) return { ok: true, ...confirmed }
    if (!isPartPublishRefusal(res.status)) throw new Error('No matching publish receipt was received.')
  } else {
    if (res.ok && isRecord(body) && body.status === 'saved' && isRecord(body.summary) && typeof body.summary.revision === 'number') return { ok: true, revision: body.summary.revision, upToDate: false }
    if (res.ok && isRecord(body) && body.status === 'up_to_date' && typeof body.revision === 'number') return { ok: true, revision: body.revision, upToDate: true }
  }
  const detail = isRecord(body) && typeof body.message === 'string' ? body.message : isRecord(body) && typeof body.error === 'string' ? body.error : null
  if (res.status === 409) {
    const reason = isRecord(body) && typeof body.currentRevision === 'number' ? `The library is now at revision ${body.currentRevision}.` : detail ?? 'Another editor changed this part.'
    return { ok: false, message: `${reason} Review the current revision before publishing again.` }
  }
  return { ok: false, message: detail ?? (res.ok ? 'The library did not confirm a revision. Reopen Publish to check.' : `The firm library answered HTTP ${res.status}.`) }
}
