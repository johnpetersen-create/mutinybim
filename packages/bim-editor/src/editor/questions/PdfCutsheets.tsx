// SPDX-License-Identifier: Apache-2.0
'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { pdfjs } from 'react-pdf'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { FileText, X } from 'lucide-react'
import { Button } from '@permitzip/bim-ui'
import { contentDigestOf, pdfMarkupOf, type PdfMarkup } from '@permitzip/bim-kernel'
import { PDF_DOCUMENT_OPTIONS, PDF_WORKER_SRC } from '@permitzip/bim-editor/assets/pdf-worker'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Field, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { selectElementsOfKinds, shallowArrayEqual } from '../model-store'
import { useModelSelector } from '../use-model-selector'
import type { CutsheetProps } from './PdfCutsheetAction'
import { checkCutsheet } from './pdf-cutsheet'
import { CutsheetPage, type PdfTabMemory } from './CutsheetPage'
import { selectionLabel } from './question-rows'

type Drawing = { id: string; name: string; audience?: 'all' | 'editors' }
type Source = Drawing & { pin?: string; page: number }

type FileReviewProps = Omit<CutsheetProps, 'ids'> & {
  fileId: string
  pin?: string
  branchName: string
  close: () => void
  ids?: readonly string[]
  onName?: (name: string) => void
  memory?: PdfTabMemory
}

/** The address names one upload. Never use its id to disclose a note, file name or page before checking access and bytes. */
export function PdfFileReview({ fileId, pin, branchName, close, ids = [], onName, memory, ...props }: FileReviewProps) {
  const { files, projectId, store } = props
  const [lookup, setLookup] = useState<{ projectId: string; files: typeof files; source: Source | null }>()
  useEffect(() => {
    if (memory && !props.canEdit) delete memory.drafts
  }, [memory, props.canEdit])
  const source = lookup?.projectId === projectId && lookup.files === files ? lookup.source : undefined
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
      if (signal.aborted) return
      if (!file && memory) delete memory.drafts
      setLookup({ projectId, files, source: file ? { ...file, id: fileId, page: memory?.page ?? 1, pin } : null })
    }
    void lookup().catch(() => {
      if (signal.aborted) return
      if (memory) delete memory.drafts
      setLookup({ projectId, files, source: null })
    })
    return () => controller.abort()
  }, [files, projectId, fileId, memory, pin])
  return <section aria-label="PDF review" className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-auto bg-(--mutiny-panel) text-(--mutiny-text)"
    onKeyDown={event => event.stopPropagation()}>
    <header className="flex shrink-0 items-center gap-2 border-b border-(--mutiny-border) px-3 py-1.5">
      <FileText className="size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 text-sm">
        <p className="truncate text-xs text-(--mutiny-muted)">{branchName} · Files are shared across branches. Markups are review questions on this branch.{!props.canEdit && ' View only.'}</p>
      </div>
      <Button variant="ghost" size="icon-sm" aria-label="Close PDF review" title="Close PDF review" onClick={close}><X /></Button>
    </header>
    {source === undefined ? <p className="p-4" role="status">Opening PDF…</p> : !source || source.id !== fileId
      ? <p className="p-4" role="alert">This PDF is unavailable. Check your access in Files.</p>
      : <CutsheetDocument key={fileId} source={source} branchName={branchName} linked={linked} ids={ids} {...props} fromFiles memory={memory} onName={onName} />}
  </section>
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
    if (props.onOpenFile) {
      props.onOpenFile(next.id, next.page, next.pin)
      close()
      return
    }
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
    <DialogContent className={props.onOpenFile ? 'max-h-[86dvh] overflow-auto' : 'max-h-[94dvh] max-w-[96vw] overflow-auto'} onKeyDown={event => event.stopPropagation()}>
      <DialogHeader>
        <DialogTitle>PDF cutsheets</DialogTitle>
        <DialogDescription>{selectionLabel(store.getSnapshot().model, ids)} · Files are shared across all branches. Markups link the selection to a page on this branch.</DialogDescription>
      </DialogHeader>
      <div className={props.onOpenFile ? 'min-w-0' : 'grid min-w-0 gap-4 md:grid-cols-[16rem_minmax(0,1fr)]'}>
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
        {!props.onOpenFile && (source
          ? <CutsheetDocument key={source.request} source={source} linked={linked} {...props} />
          : <p className="flex min-h-48 items-center justify-center rounded-lg border bg-muted text-sm text-muted-foreground">Select a PDF to preview its pages.</p>)}
      </div>
    </DialogContent>
  </Dialog>
}

function CutsheetDocument({ source, branchName, linked, fromFiles = false, memory, onName, ...props }: CutsheetProps & {
  source: Source
  branchName?: string
  linked: PdfMarkup[]
  fromFiles?: boolean
  memory?: FileReviewProps['memory']
  onName?: FileReviewProps['onName']
}) {
  const { files, projectId } = props
  const [doc, setDoc] = useState<{ pdf: PDFDocumentProxy; digest: string; pins: Set<string> }>()
  // Announce a title only after both discovery and the authorized read succeed.
  const notifyName = useRef(onName)
  useEffect(() => { notifyName.current = onName }, [onName])
  const [error, setError] = useState('')
  const [focusPage, setFocusPage] = useState(false)
  const [selectedPage, setPage] = useState(() => memory?.page ?? source.page)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let task: ReturnType<typeof pdfjs.getDocument> | undefined
    async function open() {
      const file = await files.read(projectId, source.id, signal)
      signal.throwIfAborted()
      const { data, digest } = await checkCutsheet(file, source.pin)
      signal.throwIfAborted()
      // A script may have pinned this PDF before the current default algorithm. Check once per algorithm, never per mark.
      const pins = new Set([digest])
      if (fromFiles) {
        for (const algorithm of ['sha256', 'sha384', 'sha512'] as const) {
          if (!digest.startsWith(algorithm)) pins.add(await contentDigestOf(data, algorithm))
        }
      }
      signal.throwIfAborted()
      pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_SRC
      task = pdfjs.getDocument({ ...PDF_DOCUMENT_OPTIONS, data })
      const pdf = await task.promise
      if (source.page > pdf.numPages) throw new Error('This PDF does not contain the linked page.')
      if (!signal.aborted) setDoc({ pdf, digest, pins })
    }
    void open().catch(e => {
      if (signal.aborted) return
      if (memory) delete memory.drafts
      setError(e instanceof Error ? e.message : 'Could not open this PDF.')
    })
    return () => {
      controller.abort()
      void task?.destroy()
    }
  }, [projectId, files, source, fromFiles, memory])
  useEffect(() => {
    if (doc) notifyName.current?.(source.name)
  }, [doc, source.name])
  if (error) return <p role="alert" className="text-sm text-destructive">{error}</p>
  if (!doc) return <p role="status">Checking PDF…</p>
  const draftScope = JSON.stringify([projectId, branchName, source.id, source.audience, doc.digest, props.ids])
  const pages = doc.pdf.numPages
  const page = Number.isSafeInteger(selectedPage) && selectedPage >= 1 && selectedPage <= pages ? selectedPage : source.page
  const matching = linked.filter(({ evidence }) => evidence.assetRef === source.id && doc.pins.has(evidence.digest) && evidence.locator.page <= pages)
  const marks = matching.filter(({ evidence }) => evidence.locator.page === page)
  const markedPages = [...new Set(matching.map(mark => mark.evidence.locator.page))].sort((a, b) => a - b)
  return <section className={'@container flex min-w-0 flex-col ' + (fromFiles ? 'min-h-80 flex-1' : 'h-[70dvh] min-h-80')}>
    <div className="flex shrink-0 items-center gap-2 px-3 py-1.5">
      <h3 className="min-w-0 flex-1 truncate text-sm font-medium" title={source.name}>{source.name}</h3>
    </div>
    {source.audience === 'editors' && <p className="px-3 py-1.5 text-xs text-(--mutiny-muted)">This PDF is restricted to owner and editors only. Copying text from it into a shared markup note reveals that text to all model readers.</p>}
    <CutsheetPage key={JSON.stringify([draftScope, page, props.canEdit])} draftScope={draftScope} {...props} pdf={doc.pdf} page={page} digest={doc.digest} assetRef={source.id} marks={marks}
      focusPage={focusPage} fromFiles={fromFiles} markedPages={markedPages} memory={memory} onPage={n => {
        setFocusPage(true)
        if (memory) memory.page = n
        setPage(n)
      }} />
  </section>
}
