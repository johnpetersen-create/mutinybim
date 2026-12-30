// SPDX-License-Identifier: Apache-2.0
'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { pdfjs } from 'react-pdf'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { NativeSelect } from '@permitzip/bim-ui'
import { contentDigestOf, pdfMarkupOf, type PdfMarkup } from '@permitzip/bim-kernel'
import { PDF_DOCUMENT_OPTIONS, PDF_WORKER_SRC } from '@permitzip/bim-editor/assets/pdf-worker'
import { Button } from '../../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Field, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { selectElementsOfKinds, shallowArrayEqual } from '../model-store'
import { useModelSelector } from '../use-model-selector'
import type { CutsheetProps } from './PdfCutsheetAction'
import { checkCutsheet } from './pdf-cutsheet'
import { CutsheetPage } from './CutsheetPage'
import { selectionLabel } from './question-rows'

type Drawing = { id: string; name: string; audience?: 'all' | 'editors' }
type Source = Drawing & { pin?: string; page: number }

type FileReviewProps = Omit<CutsheetProps, 'ids'> & { fileId: string; branchName: string; close: () => void }

/** The address names one upload. Never use its id to disclose a note, file name or page before checking access and bytes. */
export function PdfFileReview({ fileId, branchName, close, ...props }: FileReviewProps) {
  const { files, projectId, store } = props
  const [source, setSource] = useState<Source | null>()
  const [questions] = useState(() => selectElementsOfKinds(new Set(['question'])))
  const rows = useModelSelector(store, questions, shallowArrayEqual)
  const linked = useMemo(() => rows.flatMap(row => {
    const mark = pdfMarkupOf(row)
    return mark?.evidence.assetRef === fileId ? [mark] : []
  }), [rows, fileId])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function lookup() {
      const file = await files.lookupPdf?.(projectId, fileId, signal)
      if (!signal.aborted) setSource(file ? { ...file, id: fileId, page: 1 } : null)
    }
    void lookup().catch(() => { if (!signal.aborted) setSource(null) })
    return () => controller.abort()
  }, [files, projectId, fileId])
  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent className="max-h-[94dvh] max-w-[96vw] overflow-auto" onKeyDown={event => event.stopPropagation()}>
      <DialogHeader>
        <DialogTitle>PDF review</DialogTitle>
        <DialogDescription>{branchName} · Files are shared across branches. Markups are review questions on this branch.{!props.canEdit && ' View only.'}</DialogDescription>
      </DialogHeader>
      {source === undefined ? <p role="status">Opening PDF…</p> : !source || source.id !== fileId
        ? <p role="alert">This PDF is unavailable. Check your access in Files.</p>
        : <CutsheetDocument key={fileId} source={source} linked={linked} ids={[]} {...props} />}
    </DialogContent>
  </Dialog>
}

export function PdfCutsheets({ close, ...props }: CutsheetProps & { close: () => void }) {
  const { files, projectId, canEdit, ids, store } = props
  const [questions] = useState(() => selectElementsOfKinds(new Set(['question'])))
  const rows = useModelSelector(store, questions, shallowArrayEqual)
  const linked = useMemo(() => {
    const selected = new Set(ids)
    return rows.flatMap(row => {
      const mark = pdfMarkupOf(row)
      return mark?.elementIds.some(id => selected.has(id)) ? [mark] : []
    })
  }, [rows, ids])
  const [drawings, setDrawings] = useState<readonly Drawing[]>()
  const byId = useMemo(() => new Map(drawings?.map(file => [file.id, file])), [drawings])
  // A peer can link a new upload while this dialog is open. Only a changed
  // set of references needs another authorized listing, never a note edit.
  const assets = JSON.stringify([...new Set(linked.map(mark => mark.evidence.assetRef))].sort())
  const request = useRef(0)
  const [source, setSource] = useState<Source & { request: number }>()
  function openSource(next: Source) {
    setSource({ ...next, request: ++request.current })
  }
  const [error, setError] = useState('')
  const [uploading, setUploading] = useState(false)
  const upload = useRef<AbortController | null>(null)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void files.list(projectId, controller.signal).then(list => {
      if (!controller.signal.aborted) setDrawings(list.filter(file => /\.pdf$/i.test(file.name)))
    }, () => {
      if (!controller.signal.aborted) setError('Could not list model files. Refresh to try again.')
    })
    return () => controller.abort()
  }, [files, projectId, reload, assets])

  useEffect(() => () => upload.current?.abort(), [])

  async function add(file: File) {
    if (!files.uploadPdf || !canEdit || uploading) return
    const controller = new AbortController()
    upload.current = controller
    setError('')
    setUploading(true)
    try {
      if (!/\.pdf$/i.test(file.name)) throw new Error('Choose a file ending in .pdf.')
      const { digest } = await checkCutsheet(file)
      controller.signal.throwIfAborted()
      const id = await files.uploadPdf(projectId, file, controller.signal)
      controller.signal.throwIfAborted()
      const row = { id, name: file.name }
      setDrawings(list => [row, ...(list ?? [])])
      // Reopen the committed asset through the host. Never annotate the local copy.
      openSource({ ...row, page: 1, pin: digest })
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not upload this PDF.')
    } finally {
      if (!controller.signal.aborted) setUploading(false)
    }
  }

  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent className="max-h-[94dvh] max-w-[96vw] overflow-auto" onKeyDown={event => event.stopPropagation()}>
      <DialogHeader>
        <DialogTitle>PDF cutsheets</DialogTitle>
        <DialogDescription>{selectionLabel(store.getSnapshot().model, ids)} · Files are shared across all branches. Markups link the selection to a page on this branch.</DialogDescription>
      </DialogHeader>
      <div className="grid min-w-0 gap-4 md:grid-cols-[16rem_minmax(0,1fr)]">
        <aside className="flex max-h-[75dvh] min-w-0 flex-col gap-2 overflow-auto text-sm">
          <h3 className="font-medium">Linked to selection</h3>
          {!linked.length && <p className="text-muted-foreground">Choose a model PDF and save a markup to link it.</p>}
          {linked.map(({ id, evidence, note }) => {
            const file = byId.get(evidence.assetRef)
            return <Button key={id} variant="outline" disabled={!file || uploading}
              className="h-auto flex-col items-start py-2 text-left whitespace-normal"
              onClick={() => file && openSource({ ...file, pin: evidence.digest, page: evidence.locator.page })}>
              <span className="w-full truncate">{file?.name ?? (drawings ? 'File unavailable' : 'Looking up file…')}</span>
              <span className="line-clamp-2 w-full text-xs wrap-anywhere text-muted-foreground">Page {evidence.locator.page} · {note}</span>
            </Button>
          })}
          <div className="mt-2 flex items-center justify-between border-t pt-2">
            <h3 className="font-medium">Model PDFs</h3>
            <Button variant="ghost" size="sm" disabled={uploading} onClick={() => {
              setError('')
              setSource(undefined)
              setDrawings(undefined)
              setReload(n => n + 1)
            }}>Refresh</Button>
          </div>
          {files.uploadPdf && canEdit && <Field>
            <FieldLabel htmlFor="cutsheet-upload">Upload to all branches · 32 MiB max</FieldLabel>
            <Input id="cutsheet-upload" type="file" accept=".pdf,application/pdf" disabled={!drawings || uploading} onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void add(file)
            }} />
          </Field>}
          {uploading && <p role="status">Uploading PDF…</p>}
          {error && <p role="alert" className="text-destructive">{error}</p>}
          {drawings?.length === 0 && <p className="text-muted-foreground">No model PDFs yet.</p>}
          {drawings?.map(file => <Button key={file.id} variant="ghost" className="justify-start" disabled={uploading}
            onClick={() => openSource({ ...file, page: 1 })}><span className="truncate">{file.audience === 'editors' ? `${file.name} (Owner & editors only)` : file.name}</span></Button>)}
        </aside>
        {source
          ? <CutsheetDocument key={source.request} source={source} linked={linked} {...props} />
          : <p className="flex min-h-48 items-center justify-center rounded-lg border bg-muted text-sm text-muted-foreground">Select a PDF to preview its pages.</p>}
      </div>
    </DialogContent>
  </Dialog>
}

function CutsheetDocument({ source, linked, ...props }: CutsheetProps & { source: Source; linked: PdfMarkup[] }) {
  const { files, projectId } = props
  const [doc, setDoc] = useState<{ pdf: PDFDocumentProxy; digest: string; pins: Set<string> }>()
  // A script may have pinned this PDF before the current default algorithm. Check once per algorithm, never per mark.
  const fromFiles = !props.ids.length
  const [error, setError] = useState('')
  const [page, setPage] = useState(source.page)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let task: ReturnType<typeof pdfjs.getDocument> | undefined
    async function open() {
      const file = await files.read(projectId, source.id, signal)
      signal.throwIfAborted()
      const { data, digest } = await checkCutsheet(file, source.pin)
      signal.throwIfAborted()
      const pins = new Set([digest])
      if (fromFiles) pins.add(await contentDigestOf(data, 'sha256'))
      if (fromFiles) pins.add(await contentDigestOf(data, 'sha384'))
      signal.throwIfAborted()
      pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_SRC
      task = pdfjs.getDocument({ ...PDF_DOCUMENT_OPTIONS, data })
      const pdf = await task.promise
      if (source.page > pdf.numPages) throw new Error('This PDF does not contain the linked page.')
      if (!signal.aborted) setDoc({ pdf, digest, pins })
    }
    void open().catch(e => {
      if (!signal.aborted) setError(e instanceof Error ? e.message : 'Could not open this PDF.')
    })
    return () => {
      controller.abort()
      void task?.destroy()
    }
  }, [projectId, files, source, fromFiles])
  if (error) return <p role="alert" className="text-sm text-destructive">{error}</p>
  if (!doc) return <p role="status">Checking PDF…</p>
  const pages = doc.pdf.numPages
  const matching = linked.filter(({ evidence }) => evidence.assetRef === source.id && doc.pins.has(evidence.digest) && evidence.locator.page <= pages)
  const marks = matching.filter(({ evidence }) => evidence.locator.page === page)
  const markedPages = [...new Set(matching.map(mark => mark.evidence.locator.page))].sort((a, b) => a - b)
  return <section className="min-w-0">
    <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
      <h3 className="mr-auto min-w-0 truncate font-medium">{source.name}</h3>
      {fromFiles && markedPages.length > 0 && <label className="flex items-center gap-2 whitespace-nowrap">
        Marked pages
        <NativeSelect value={markedPages.includes(page) ? String(page) : ''} onChange={event => setPage(Number(event.target.value))}>
          <option value="" disabled>Go to…</option>
          {markedPages.map(n => <option key={n} value={n}>Page {n}</option>)}
        </NativeSelect>
      </label>}
      <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
      <span>Page {page} of {pages}</span>
      <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
    </div>
    {source.audience === 'editors' && <p className="mb-2 text-xs text-muted-foreground">This PDF is restricted to owner and editors only. Copying text from it into a shared markup note reveals that text to all model readers.</p>}
    <CutsheetPage key={page} {...props} pdf={doc.pdf} page={page} digest={doc.digest} assetRef={source.id} marks={marks} />
  </section>
}
