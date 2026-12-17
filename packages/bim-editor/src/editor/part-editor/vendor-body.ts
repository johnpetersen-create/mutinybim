import { IMPORT_LIMITS, readBody, type TriangleMesh } from '@permitzip/bim-geometry'
import { addImportedBodyFallback, IMPORTED_BODY_FORMATS, importedBody, type ImportedBodyRef } from '@permitzip/bim-kernel'

export const MAX_FILE_MB = IMPORT_LIMITS.bytes / 1024 / 1024
export interface LocalBody {
  format: string
  digest: string
  name: string
  bytes: Uint8Array
}

export async function readVendorFile(file: File): Promise<LocalBody> {
  const format = file.name.split('.').pop()?.toLowerCase()
  if (!format || !IMPORTED_BODY_FORMATS.some(f => f === format)) throw new Error('Choose an OBJ, GLB or glTF file.')
  if (file.size > IMPORT_LIMITS.bytes) throw new Error('Choose a file of ' + MAX_FILE_MB + ' MB or less.')
  if (!globalThis.crypto?.subtle) throw new Error('File verification requires HTTPS or localhost.')
  const buffer = await file.arrayBuffer()
  if (buffer.byteLength > IMPORT_LIMITS.bytes) throw new Error('The file exceeds the size limit.')
  const hash = await crypto.subtle.digest('SHA-256', buffer)
  const digest = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('')
  return { format, digest, bytes: new Uint8Array(buffer), name: file.name }
}

export function readVendorMesh(file: LocalBody, mmPerUnit: number, upAxis: 'y' | 'z') {
  if (!(mmPerUnit > 0 && mmPerUnit <= 1e6)) throw new Error('Enter a positive scale up to 1,000,000 mm per unit.')
  const mesh = readBody(file.format, file.bytes, { mmPerUnit, upAxis })
  if (!mesh.positions.every(Number.isFinite)) throw new Error('This file has invalid vertex coordinates.')
  return mesh
}

// Never evict an in-use solid to make room for another. Store the sanitized
// mesh only, with every interpretation of the file pinned independently.
const key = (ref: ImportedBodyRef) => JSON.stringify([ref.fileId, ref.contentHash, ref.format, ref.mmPerUnit, ref.upAxis ?? 'z'])
const previews = new Map<string, TriangleMesh>()
let size = 0
let release: (() => void) | null = null
export function keepVendorMesh(ref: ImportedBodyRef, mesh: TriangleMesh) {
  if (importedBody(ref, 'fine')) return
  const bytes = mesh.positions.byteLength + mesh.indices.byteLength
  if (previews.size >= 32 || size + bytes > 64 * 1024 * 1024) throw new Error('This tab can hold 32 vendor bodies or 64 MB. Save your work before opening a new tab.')
  if (!release) release = addImportedBodyFallback({ body: body => previews.get(key(body)) ?? null })
  previews.set(key(ref), mesh)
  size += bytes
}

export function clearVendorMeshes() {
  release?.()
  release = null
  previews.clear()
  size = 0
}
