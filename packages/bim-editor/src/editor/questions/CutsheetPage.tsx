// SPDX-License-Identifier: Apache-2.0
'use client'

import { useEffect, useId, useRef, useState, type PointerEvent } from 'react'
import { pdfjs } from 'react-pdf'
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { Button, Input, NativeSelect, Textarea } from '@permitzip/bim-ui'
import { FIT_PAD_PX, useDrawingZoom } from '../views-sheets/drawing-zoom'
import { PdfPageTools, type PdfNavigation } from './PdfPageTools'
import type { PdfMarkup, PdfMarkupStyle } from '@permitzip/bim-kernel'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '../../ui/alert-dialog'
import { Field, FieldLabel } from '../../ui/field'
import { selectElementsOfKinds, shallowArrayEqual } from '../model-store'
import { useModelSelector } from '../use-model-selector'
import { selectionLabel } from './question-rows'
import { newId } from '../views-sheets/types'
import type { CutsheetProps } from './PdfCutsheetAction'
import { cutsheetEdit, regionOf, sameMarkup, type Point, type Region } from './pdf-cutsheet'

type NewMarkup = {
  subject: string
  byId: boolean
  note: string
  style: PdfMarkupStyle
  region: Region | null
}

/** Held only by the authorized open tab. Never serialize notes with the tab ID. */
export interface PdfTabMemory {
  page?: number
  zoom?: number
  drafts?: { scope: string; pages: Map<number, NewMarkup> }
}

interface Props extends CutsheetProps, PdfNavigation {
  pdf: PDFDocumentProxy
  focusPage: boolean
  fromFiles: boolean
  memory?: PdfTabMemory
  draftScope: string
  assetRef: string
  digest: string
  marks: PdfMarkup[]
}

function locationOnPage(event: PointerEvent<SVGSVGElement>): Point {
  const box = event.currentTarget.getBoundingClientRect()
  const clamp = (value: number) => Math.min(1, Math.max(0, value))
  return { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) }
}

function Shape({ region: { left, top, right, bottom }, style, note }: { region: Region; style: PdfMarkupStyle; note: string }) {
  const id = useId()
  const percent = (value: number) => String(100 * value) + '%'
  return <g className={style === 'highlight' ? 'text-chart-1' : 'text-destructive'} stroke="currentColor" strokeWidth="2">
    <title>{note}</title>
    {style === 'arrow' ? <>
      <defs><marker id={id} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
        <path d="M0 0 L6 3 L0 6 Z" fill="currentColor" stroke="none" />
      </marker></defs>
      <line x1={percent(left)} y1={percent(top)} x2={percent(right)} y2={percent(bottom)} markerEnd={'url(#' + id + ')'} />
    </> : <rect x={percent(left)} y={percent(top)} width={percent(right - left)} height={percent(bottom - top)}
      fill="currentColor" fillOpacity={style === 'highlight' ? 0.32 : 0} />}
  </g>
}

export function CutsheetPage({ pdf, page, assetRef, digest, marks, canEdit, submit, store, ids, focusPage, fromFiles, memory, draftScope, markedPages, onPage }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [ready, setReady] = useState(false)
  const [problem, setProblem] = useState('')
  const viewer = useRef<HTMLDivElement>(null)
  const paper = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ x: 1, y: 1 })
  const camera = useDrawingZoom(viewer, paper, size, undefined, 'element')
  const [pan, setPan] = useState(fromFiles)
  const [showRail, setShowRail] = useState(true)
  // Keep Page Up/Down working when the new page replaces the focused canvas.
  useEffect(() => {
    if (focusPage) viewer.current?.focus({ preventScroll: true })
  }, [focusPage])
  const [initialZoom] = useState(() => memory?.zoom)
  const { zoom, setZoom, fitWidthPx } = camera
  const restored = useRef(false)
  useEffect(() => {
    if (!ready || !fitWidthPx) return
    if (!restored.current) {
      restored.current = true
      if (initialZoom && initialZoom !== 1) {
        setZoom(initialZoom)
        return
      }
    }
    if (memory) memory.zoom = zoom
  }, [ready, fitWidthPx, setZoom, initialZoom, memory, zoom])

  function fitWidth() {
    const box = viewer.current?.getBoundingClientRect()
    if (!box || !fitWidthPx) return
    camera.fit()
    setZoom((box.width - 2 * FIT_PAD_PX) / fitWidthPx, { clientX: box.left + box.width / 2, clientY: box.top + FIT_PAD_PX })
  }
  // Only a new mark can resume. Existing questions always reopen from the
  // current model with a fresh version, never a saved edit or deletion.
  const parked = canEdit && memory?.drafts?.scope === draftScope ? memory.drafts.pages.get(page) : undefined
  const [subject, setSubject] = useState(parked?.subject ?? '')
  const [byId, setById] = useState(parked?.byId ?? false)
  const [editing, setEditing] = useState<PdfMarkup>()
  const [note, setNote] = useState(parked?.note ?? '')
  const [style, setStyle] = useState<PdfMarkupStyle>(parked?.style ?? 'highlight')
  const [region, setRegion] = useState<Region | null>(parked?.region ?? null)
  useEffect(() => {
    if (!memory || !canEdit || editing) return
    if (memory.drafts?.scope !== draftScope) delete memory.drafts
    if (!subject && !note && !region) {
      memory.drafts?.pages.delete(page)
      if (!memory.drafts?.pages.size) delete memory.drafts
      return
    }
    memory.drafts ??= { scope: draftScope, pages: new Map() }
    memory.drafts.pages.set(page, { subject, byId, note, style, region })
  }, [memory, draftScope, page, canEdit, editing, subject, byId, note, style, region])
  const drag = useRef<{ id: number; start: Point } | null>(null)
  const [preview, setPreview] = useState<Region | null>(null)
  const [error, setError] = useState('')
  const stale = editing && !marks.some(m => sameMarkup(m, editing))
  const subjects = editing?.elementIds ?? (ids.length ? ids : subject.trim() ? [subject.trim()] : [])
  const editable = canEdit && ready && !stale
  const draft = preview ?? region
  const drawing = editable && !pan

  useEffect(() => {
    const target = canvas.current
    if (!target) return
    let current = true
    let render: RenderTask | undefined
    void pdf.getPage(page).then(async selected => {
      if (!current) return
      const full = selected.getViewport({ scale: 1 })
      // PDF.js accounts for page rotation and user units. Sheet zoom expects millimetres.
      setSize({ x: full.width * 25.4 / 72, y: full.height * 25.4 / 72 })
      const viewport = selected.getViewport({ scale: 2400 / Math.max(full.width, full.height) })
      target.width = Math.max(1, Math.round(viewport.width))
      target.height = Math.max(1, Math.round(viewport.height))
      render = selected.render({ canvas: target, viewport, annotationMode: pdfjs.AnnotationMode.DISABLE })
      await render.promise
      if (current) setReady(true)
    }).catch(() => {
      if (current) setProblem('This page could not be rendered.')
    })
    return () => {
      current = false
      render?.cancel()
    }
  }, [pdf, page])

  function select(mark?: PdfMarkup) {
    setEditing(mark)
    setPan(!mark && fromFiles)
    if (mark) {
      const { left, top, right, bottom } = mark.evidence.locator.region
      camera.zoomToPaperBox({ min: { x: left * size.x, y: top * size.y }, max: { x: right * size.x, y: bottom * size.y } })
    }
    const resume = editing && !mark ? parked : undefined
    setSubject(resume?.subject ?? '')
    setById(resume?.byId ?? false)
    setNote(mark?.note ?? resume?.note ?? '')
    setStyle(mark?.style ?? resume?.style ?? 'highlight')
    setRegion(mark?.evidence.locator.region ?? resume?.region ?? null)
    setError('')
  }

  function save(remove: boolean) {
    if (!editable || !region || (remove && !editing)) return
    try {
      const command = cutsheetEdit(store.getSnapshot().model, editing?.id ?? newId('pdf-mark'), remove ? null : {
        note, style, elementIds: subjects,
        evidence: { assetRef, digest: editing?.evidence.digest ?? digest, reading: editing?.evidence.reading ?? 'direct', locator: { kind: 'pdf_page', page, region } },
      }, editing)
      const refusal = command && submit(command, command.label)
      if (refusal) setError(refusal)
      else {
        if (!editing) memory?.drafts?.pages.delete(page)
        select()
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save this markup.')
    }
  }

  return <>
    <PdfPageTools page={page} pages={pdf.numPages} onPage={onPage} markedPages={markedPages} camera={camera}
      fitWidth={fitWidth} tool={drawing ? style : 'pan'} editable={editable} canEdit={canEdit}
      choose={tool => {
        setPan(tool === 'pan')
        if (tool !== 'pan') { setStyle(tool); setShowRail(true) }
        viewer.current?.focus()
      }} count={marks.length} showRail={showRail} toggleRail={() => setShowRail(!showRail)} />
    <div className="flex min-h-0 flex-1 flex-col @[680px]:flex-row">
      <div ref={viewer} tabIndex={0} role="region" aria-label="PDF canvas"
        aria-description="Drag to pan or draw with a markup tool. Hold Space to pan. Use plus or minus to zoom, F to fit, W for width and Page Up or Page Down to turn pages."
        className="relative min-h-0 min-w-0 flex-1 cursor-grab touch-none overflow-hidden overscroll-contain bg-(--mutiny-subtle) outline-offset-[-2px] select-none focus-visible:outline-2 focus-visible:outline-(--mutiny-focus-ring) data-[panning]:cursor-grabbing"
        onPointerDown={event => {
          event.currentTarget.focus({ preventScroll: true })
          if (!drag.current) camera.navigator?.pressEmpty(event.nativeEvent)
        }}
        onKeyDown={event => {
          if (event.ctrlKey || event.metaKey || event.altKey) return
          if (event.key === 'PageDown' || event.key === 'PageUp') {
            event.preventDefault()
            const n = page + (event.key === 'PageDown' ? 1 : -1)
            if (n >= 1 && n <= pdf.numPages) onPage(n)
          } else if (event.key.toLowerCase() === 'w') {
            event.preventDefault()
            fitWidth()
          } else if (event.key === 'Escape') {
            drag.current = null
            setPreview(null)
            setPan(true)
          }
        }}>
        {problem && <p className="p-4" role="alert">{problem}</p>}
        {!ready && !problem && <p className="p-4" role="status">Rendering page…</p>}
        <div ref={paper} style={camera.paperStyle} className="shadow-lg ring-1 ring-(--mutiny-border)" hidden={!ready}>
          <canvas className="absolute inset-0 h-full w-full" ref={canvas} aria-label={'PDF page ' + page} />
          {ready && <svg className={'absolute inset-0 h-full w-full ' + (drawing ? 'cursor-crosshair' : '')}
            aria-label="PDF markup regions" onPointerDown={e => {
              if (!drawing || e.button !== 0 || drag.current) return
              e.currentTarget.setPointerCapture(e.pointerId)
              drag.current = { id: e.pointerId, start: locationOnPage(e) }
            }} onPointerMove={e => {
              if (drag.current?.id === e.pointerId) setPreview(regionOf(drag.current.start, locationOnPage(e)))
            }} onPointerUp={e => {
              if (drag.current?.id !== e.pointerId || !editable) return
              const next = regionOf(drag.current.start, locationOnPage(e))
              if (next) setRegion(next)
            }} onPointerCancel={() => { drag.current = null; setPreview(null) }} onLostPointerCapture={() => { drag.current = null; setPreview(null) }}>
            {marks.map(m => editing?.id === m.id && editable ? null : <Shape key={m.id} style={m.style} region={m.evidence.locator.region} note={m.note} />)}
            {editable && draft && <Shape style={style} region={draft} note={note} />}
          </svg>}
        </div>
      </div>
      {showRail && <aside aria-label="PDF markups" className="flex max-h-[48%] w-full shrink-0 flex-col gap-2 overflow-auto border-t border-(--mutiny-border) bg-(--mutiny-panel) p-3 text-sm @[680px]:max-h-none @[680px]:w-64 @[680px]:border-t-0 @[680px]:border-l @[1050px]:w-72">
        {canEdit && ready && <>
          {editing || ids.length
            ? <p className="wrap-anywhere text-xs text-(--mutiny-muted)">Linked to {selectionLabel(store.getSnapshot().model, editing?.elementIds ?? ids) || 'unavailable elements'}</p>
            : <MarkupSubject store={store} value={subject} onChange={setSubject} byId={byId} setById={setById} />}
          <Field>
            <FieldLabel htmlFor="cutsheet-note">{editing ? 'Edit markup' : 'New markup'}</FieldLabel>
            <Textarea id="cutsheet-note" value={note} disabled={stale} onChange={event => setNote(event.target.value)} />
          </Field>
          <Button variant="outline" size="sm" disabled={!editable}
            onClick={() => { setPan(false); setStyle('rect'); setRegion({ left: 0, top: 0, right: 1, bottom: 1 }) }}>Mark whole page</Button>
          <p className="text-xs text-muted-foreground">{pan ? 'Choose Highlight, Box or Arrow, then drag on the PDF.' : 'Drag on the PDF to mark a region. Hold Space to pan.'} Saving links a review question.</p>
          {stale && <p role="alert">This markup changed. Select it again to review the latest version.</p>}
          {error && <p role="alert" className="text-destructive">{error}</p>}
          <div className="flex flex-wrap gap-1">
            <Button size="sm" disabled={!editable || !region || !note.trim() || !subjects.length} onClick={() => save(false)}>{editing ? 'Save changes' : 'Link markup'}</Button>
            <Button size="sm" variant="outline" onClick={() => select()}>Clear</Button>
            {editing && <AlertDialog>
              <AlertDialogTrigger asChild><Button variant="destructive" size="sm" disabled={!editable}>Delete</Button></AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete markup and review thread?</AlertDialogTitle>
                  <AlertDialogDescription>This removes the markup from all {editing.elementIds.length} linked elements on this branch. The shared PDF stays in model files.</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction disabled={!editable} onClick={() => save(true)}>Delete markup</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>}
          </div>
        </>}
        <h3 className="border-t pt-2 font-medium">Markups on page · {marks.length}</h3>
        {!marks.length && <p className="text-xs text-(--mutiny-muted)">No markups on this page.</p>}
        {marks.map(m => <Button key={m.id} variant={editing?.id === m.id ? 'default' : 'outline'}
          className="h-auto flex-col items-start py-2 text-left whitespace-normal" disabled={!ready}
          onClick={() => select(m)}>
          <span className="text-xs text-muted-foreground">{m.style} · {m.status} · {m.elementIds.length} linked</span>
          <span className="w-full wrap-anywhere">{m.note}</span>
        </Button>)}
      </aside>}
    </div>
  </>
}

/** Let a file reviewer choose a floor, or supply the exact id of another subject without scanning the model. */
function MarkupSubject({ store, value, onChange, byId, setById }: Pick<CutsheetProps, 'store'> & {
  value: string; onChange: (id: string) => void; byId: boolean; setById: (byId: boolean) => void
}) {
  const [selectLevels] = useState(() => selectElementsOfKinds(new Set(['level'])))
  const levels = useModelSelector(store, selectLevels, shallowArrayEqual)
  const exact = byId || !levels.length
  return <Field>
    <FieldLabel htmlFor="markup-subject">Link to {exact ? 'element ID' : 'level'}</FieldLabel>
    {exact
      ? <Input id="markup-subject" value={value} onChange={event => onChange(event.target.value)} />
      : <NativeSelect id="markup-subject" value={value} onChange={event => onChange(event.target.value)}>
        <option value="">Choose a level</option>
        {levels.map(level => level.kind === 'level' && <option key={level.id} value={level.id}>{level.name}</option>)}
      </NativeSelect>}
    {levels.length > 0 && <Button variant="outline" size="sm" onClick={() => { onChange(''); setById(!byId) }}>
      {byId ? 'Choose a level' : 'Use element ID'}
    </Button>}
  </Field>
}
