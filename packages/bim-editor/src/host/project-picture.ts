import { z } from 'zod'
import { isLibraryPicture, PICTURE_LIMITS } from '@permitzip/bim-kernel'
import type { EditorDataHost, EditorFileAnswer } from '@permitzip/bim-editor-host'
import { readAnswer } from '../contracts/read-answer'
import { EditorServiceUnavailableError } from './unavailable'

/** Pictures kept as files of a project: on its sheets, and painted on its parts. The host decides who may read each one, every time it is asked. */
export type ProjectPicturesPort = EditorDataHost['sheetImages']

const linkReply = z.looseObject({ download_url: z.string().trim().min(1).nullish(), download_error: z.string().nullish() })

/** A picture's short-lived download link, read through the workspace file route (the person's own access decides). */
export async function pictureLink(port: ProjectPicturesPort, projectId: string, fileId: string, signal?: AbortSignal): Promise<string> {
  if (!port) throw new EditorServiceUnavailableError('Pictures in this project')
  const res = await port.link({ projectId, fileId, signal })
  if (res.status === 404) throw new Error('The picture is no longer in the workspace')
  const body = await readAnswer(res, linkReply, 'load the picture')
  if (!body.download_url) throw new Error(body.download_error ?? 'The picture has no file to show')
  return body.download_url
}

/** The file, or a refusal as soon as it is known to be over `limit` bytes: by what the server says, or by what has come. */
async function bytesWithin(res: EditorFileAnswer, limit: number): Promise<Uint8Array> {
  const tooBig = () => new Error(`The picture is over ${limit / 1024 / 1024} MB, the most a painted one may be`)
  if (Number(res.headers?.get('content-length') ?? 0) > limit) {
    await res.body?.cancel()
    throw tooBig()
  }
  if (!res.body) {
    const whole = new Uint8Array(await res.arrayBuffer())
    if (whole.length > limit) throw tooBig()
    return whole
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.length
    if (size > limit) {
      await reader.cancel()
      throw tooBig()
    }
    chunks.push(next.value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

/** A picture's file. With `limit`, one over that many bytes is refused without reading it all. */
export async function pictureBytes(port: NonNullable<ProjectPicturesPort>, url: string, limit?: number, signal?: AbortSignal): Promise<Uint8Array> {
  const res = await port.bytes({ url, signal })
  if (res.status === 404) throw new Error("The picture isn't in this project, or you can't open it")
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return limit === undefined ? new Uint8Array(await res.arrayBuffer()) : bytesWithin(res, limit)
}

/** Reads a picture painted on something by the file its mark names. */
export type ReadPaintedPicture = (fileId: string, signal?: AbortSignal) => Promise<Uint8Array>

/** From the project that keeps it, or from the library whose copy it is: each asks its own host whether this person may read it. */
export function paintedPictures(data: Pick<EditorDataHost, 'sheetImages' | 'firmLibrary'>, projectId: string): ReadPaintedPicture {
  return async (fileId, signal) => {
    if (!isLibraryPicture(fileId)) return readProjectPicture(data.sheetImages, projectId, fileId, signal)
    const res = await data.firmLibrary?.picture?.({ contentHash: fileId.slice(fileId.indexOf(':') + 1), signal })
    if (!res) throw new EditorServiceUnavailableError("The library's pictures")
    if (res.status === 404) throw new Error("The picture isn't in the library, or you can't open it")
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return bytesWithin(res, PICTURE_LIMITS.bytes)
  }
}

/** A picture painted on something, no larger than a painted one may be: a mark can name any file the project keeps. */
export async function readProjectPicture(port: ProjectPicturesPort, projectId: string, fileId: string, signal?: AbortSignal): Promise<Uint8Array> {
  const url = await pictureLink(port, projectId, fileId, signal)
  if (!port) throw new EditorServiceUnavailableError('Pictures in this project')
  return pictureBytes(port, url, PICTURE_LIMITS.bytes, signal)
}
