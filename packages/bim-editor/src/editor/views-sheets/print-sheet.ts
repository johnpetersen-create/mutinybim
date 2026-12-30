'use client'

import type { CategoryRegistry, ModelState, Sheet, SheetScene, ViewBackgrounds } from '@permitzip/bim-kernel'
import type { PdfPrintOptions, SheetImageSource } from '@permitzip/bim-sheets/pdf-core'
import type { SheetTitle } from '../../contracts/building-model/sheet-title'

// Only the editor opts into loading linked aerials with the browser's own permissions.
async function browserPicture(uri: string): Promise<Uint8Array> {
  const response = await window.fetch(uri)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

/**
 * The vector PDF of a drawing scene: the one writer Print PDF and the printed
 * preview both use, so the preview is the printed file.
 */
export async function scenePdfBytes(scene: SheetScene, title: string, snapshotSha256: string | undefined, images: SheetImageSource | null = null, print: PdfPrintOptions = {}): Promise<Uint8Array> {
  const pdfCore = await import('@permitzip/bim-sheets/pdf-core')
  const pdf = await pdfCore.renderSheetPdfWith(scene, { title, modelRevision: scene.revision, ...(snapshotSha256 === undefined ? {} : { snapshotSha256 }), renderer: 'mutinybim-browser' }, null, pdfCore.fetchNoteFonts(), images, {
    ...print, fetchImage: print.fetchImage ?? browserPicture,
  })
  return pdf.bytes
}

export type PrintBackgrounds = (model: ModelState, sheet: Sheet) => Promise<ViewBackgrounds>

async function sheetPage(
  model: ModelState,
  sheetId: string,
  title: SheetTitle,
  source: ViewBackgrounds | PrintBackgrounds = {},
  images: SheetImageSource | null = null,
  categories?: CategoryRegistry,
  opts?: { readonly includeMarkups?: boolean; readonly includeResolvedMarkups?: boolean },
): Promise<{ sheet: Sheet; bytes: Uint8Array }> {
  const kernel = await import('@permitzip/bim-kernel')
  const sheet = model.elements[sheetId]
  if (!sheet || sheet.kind !== 'sheet' || sheet.deleted) throw new Error('That sheet no longer exists.')
  const backgrounds = typeof source === 'function' ? await source(model, sheet) : source
  const includeMarkups = opts?.includeMarkups === true
  const build = () =>
    kernel.buildSheetSceneFor(model, sheetId, {
      ...title,
      backgrounds,
      includeMarkups,
      includeResolvedMarkups: opts?.includeResolvedMarkups === true,
    })
  const scene = categories ? kernel.withCategoryRegistry(categories, build) : build()
  // The client has a model projection, not verified archived snapshot bytes.
  // Do not label a selection hash (or an optimistic/local model) as a saved snapshot.
  // Permit prints hide markups by default; check sets opt in and keep colour ink vivid over monochrome sheets.
  const { modelPrintOptions } = await import('@permitzip/bim-sheets/pdf-core')
  const scope = kernel.sheetNumberingScopeOf(sheet)
  const pdfTitle = scope ? `${sheet.number} [${scope}] ${sheet.title}` : `${sheet.number} ${sheet.title}`
  const bytes = await scenePdfBytes(scene, pdfTitle, undefined, images, modelPrintOptions(model))
  return { sheet, bytes }
}

function downloadPdf(bytes: Uint8Array, fileName: string) {
  const blob = new Blob([bytes.slice().buffer], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/**
 * Print one sheet in the browser from an exact model revision: the same scene
 * graph (with its views' linked-model backgrounds) and vector PDF writer the
 * server issues with, at true paper size. `categories` (the firm library's
 * classes) lets Visibility/Graphics on a firm class print; absent, the
 * built-in categories, which every other sheet prints identically under.
 */
export async function printSheetPdf(
  model: ModelState,
  sheetId: string,
  title: SheetTitle,
  source: ViewBackgrounds | PrintBackgrounds = {},
  images: SheetImageSource | null = null,
  categories?: CategoryRegistry,
  opts?: { readonly includeMarkups?: boolean; readonly includeResolvedMarkups?: boolean },
): Promise<{ fileName: string; revision: number; sha256: string }> {
  const kernel = await import('@permitzip/bim-kernel')
  const { sheet, bytes } = await sheetPage(model, sheetId, title, source, images, categories, opts)
  const includeMarkups = opts?.includeMarkups === true
  const sha256 = await sha256Hex(bytes)
  const suffix = includeMarkups ? `-markups-rev${model.revision}` : `-rev${model.revision}`
  const fileStem = kernel.sheetExportFileStem(sheet, model, (s) => s.replace(/[^\w.-]/g, '_'))
  const fileName = `${fileStem}${suffix}.pdf`
  downloadPdf(bytes, fileName)
  return { fileName, revision: model.revision, sha256 }
}

export interface BrowserSetSource {
  readonly title: SheetTitle
  readonly backgrounds: PrintBackgrounds
  readonly images: SheetImageSource | null
  readonly readSaved: () => ModelState | null
}

/** An unissued download. Never register a check print or invent an archived snapshot hash. */
export async function printBrowserSetPdf(source: BrowserSetSource, ids: readonly string[]) {
  const model = source.readSaved()
  if (!model) throw new Error('Open the full model and wait for it to finish loading before printing the set.')
  const kernel = await import('@permitzip/bim-kernel')
  const sheets = ids.map((id) => {
    const sheet = model.elements[id]
    if (sheet?.kind !== 'sheet' || sheet.deleted) throw new Error('A selected sheet is no longer available. Reopen Print set.')
    return sheet
  })
  if (!sheets.length) throw new Error('Choose at least one sheet.')
  const duplicate = kernel.duplicatePrintedSheetNumberMessage(sheets)
  if (duplicate) throw new Error(duplicate)
  const { mergeSheetPdfs } = await import('@permitzip/bim-sheets/set-pdf')
  const pages = []
  // Bound concurrent cuts, font loads and image requests to one sheet at a time.
  for (const sheet of kernel.setOrder(sheets)) {
    const { bytes } = await sheetPage(model, sheet.id, source.title, source.backgrounds, source.images)
    pages.push({ number: sheet.number, title: sheet.title, bytes })
  }
  const pdf = await mergeSheetPdfs(pages, {
    title: source.title.projectName || 'Drawing set', modelRevision: model.revision, renderer: 'mutinybim-browser',
  })
  if (source.readSaved() !== model) throw new Error('The saved model changed while printing. Reopen Print set and try again.')
  const fileName = `drawing-set-rev${model.revision}.pdf`
  downloadPdf(pdf.bytes, fileName)
  return { fileName, revision: model.revision, pages: pdf.pages }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
