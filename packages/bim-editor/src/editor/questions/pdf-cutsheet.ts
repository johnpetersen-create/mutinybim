// SPDX-License-Identifier: Apache-2.0
import {
  canonicalJson, contentDigestOf, matchesContentDigest, pdfMarkupCommands, pdfMarkupOf, questionAt,
  type EditBatchCommand, type ModelState, type PdfMarkup, type PdfMarkupSpec,
} from '@permitzip/bim-kernel'

export type Region = PdfMarkup['evidence']['locator']['region']
export type Point = { x: number; y: number }

export function regionOf(a: Point, b: Point): Region | null {
  if (a.x === b.x || a.y === b.y) return null
  return { left: Math.min(a.x, b.x), right: Math.max(a.x, b.x), top: Math.min(a.y, b.y), bottom: Math.max(a.y, b.y) }
}

/** Same 32 MiB ceiling as document evidence. Check before copying bytes into the PDF worker. */
export async function checkCutsheet(file: Blob, pin?: string) {
  if (!file.size || file.size > 32 * 1024 ** 2) throw new Error('Choose a PDF up to 32 MiB.')
  const data = new Uint8Array(await file.arrayBuffer())
  if (pin && !await matchesContentDigest(data, pin)) throw new Error('The file changed. This markup belongs to a different PDF.')
  if (!new TextDecoder().decode(data.subarray(0, 1024)).includes('%PDF-')) throw new Error('Choose a PDF document.')
  return { data, digest: pin ?? await contentDigestOf(data) }
}

/** Optimistic local edits can change the mark before the server stamps a new version. */
export function sameMarkup(a: PdfMarkup, b: PdfMarkup | null) {
  return b !== null && a.id === b.id && a.version === b.version && canonicalJson(a) === canonicalJson(b)
}

/** The form keeps the version it started on. Check the live store again at save,
 * then keep the checked head through the session's atomic commit. */
export function cutsheetEdit(model: ModelState | null, id: string, spec: PdfMarkupSpec | null, previous?: PdfMarkup): EditBatchCommand | null {
  if (!model) throw new Error('Reconnect to the model first.')
  const current = questionAt(model.elements, id)
  if (previous ? previous.id !== id || !sameMarkup(previous, pdfMarkupOf(current)) : current || !spec)
    throw new Error('This markup changed. Choose it again to see the latest revision.')
  const commands: EditBatchCommand['commands'] = spec
    ? pdfMarkupCommands(id, spec, current)
    : [{ type: 'delete_questions', questionIds: [id] }]
  if (!commands.length) return null
  const label = !spec ? 'Delete PDF markup' : current ? 'Edit PDF markup' : 'Link PDF markup'
  return { type: 'batch_edits', label, expectedHeadRevision: model.revision, commands }
}
