// SPDX-License-Identifier: Apache-2.0
'use client'

import { useEffect, useId, useRef, useState, type PointerEvent } from 'react'
import { pdfjs } from 'react-pdf'
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { NativeSelect } from '@permitzip/bim-ui'
import type { PdfMarkup, PdfMarkupStyle } from '@permitzip/bim-kernel'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '../../ui/alert-dialog'
import { Button } from '../../ui/button'
import { Field, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { selectElementsOfKinds, shallowArrayEqual } from '../model-store'
import { useModelSelector } from '../use-model-selector'
import { selectionLabel } from './question-rows'
import { Textarea } from '../../ui/textarea'
import { newId } from '../views-sheets/types'
import type { CutsheetProps } from './PdfCutsheetAction'
import { cutsheetEdit, regionOf, sameMarkup, type Point, type Region } from './pdf-cutsheet'

interface Props extends CutsheetProps {
  pdf: PDFDocumentProxy
  page: number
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

export function CutsheetPage({ pdf, page, assetRef, digest, marks, canEdit, submit, store, ids }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [ready, setReady] = useState(false)
  const [problem, setProblem] = useState('')
  const [zoom, setZoom] = useState(1)
  const [subject, setSubject] = useState('')
  const [editing, setEditing] = useState<PdfMarkup>()
  const [note, setNote] = useState('')
  const [style, setStyle] = useState<PdfMarkupStyle>('highlight')
  const [region, setRegion] = useState<Region | null>(null)
  const drag = useRef<{ id: number; start: Point } | null>(null)
  const [preview, setPreview] = useState<Region | null>(null)
  const [error, setError] = useState('')
  const stale = editing && !marks.some(m => sameMarkup(m, editing))
  const subjects = editing?.elementIds ?? (ids.length ? ids : subject.trim() ? [subject.trim()] : [])
  const editable = canEdit && ready && !stale
  const draft = preview ?? region

  useEffect(() => {
    const target = canvas.current
    if (!target) return
    let current = true
    let render: RenderTask | undefined
    void pdf.getPage(page).then(async selected => {
      if (!current) return
      const full = selected.getViewport({ scale: 1 })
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
    setSubject('')
    setNote(mark?.note ?? '')
    setStyle(mark?.style ?? 'highlight')
    setRegion(mark?.evidence.locator.region ?? null)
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
      else select()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save this markup.')
    }
  }

  return <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_16rem]">
    <div className="min-w-0">
      {problem && <p role="alert">{problem}</p>}
      {!ready && !problem && <p role="status">Rendering page…</p>}
      <div className="max-h-[62dvh] overflow-auto rounded-md border bg-muted">
        <div className="relative" style={{ width: String(zoom * 100) + '%' }}>
          <canvas className="block h-auto w-full" ref={canvas} aria-label={'PDF page ' + page} />
          {ready && <svg className={'absolute inset-0 h-full w-full ' + (editable ? 'cursor-crosshair touch-none' : '')}
            aria-label="PDF markup regions" onPointerDown={e => {
              if (!editable || e.button !== 0 || drag.current) return
              e.currentTarget.setPointerCapture(e.pointerId)
              drag.current = { id: e.pointerId, start: locationOnPage(e) }
            }} onPointerMove={e => {
              if (drag.current?.id === e.pointerId) setPreview(regionOf(drag.current.start, locationOnPage(e)))
            }} onPointerUp={e => {
              if (drag.current?.id !== e.pointerId || !editable) return
              const next = regionOf(drag.current.start, locationOnPage(e))
              if (next) setRegion(next)
            }} onLostPointerCapture={() => { drag.current = null; setPreview(null) }}>
            {marks.map(m => editing?.id === m.id && editable ? null : <Shape key={m.id} style={m.style} region={m.evidence.locator.region} note={m.note} />)}
            {editable && draft && <Shape style={style} region={draft} note={note} />}
          </svg>}
        </div>
      </div>
      <div className="mt-2 flex items-center gap-2 text-xs">
        <Button size="sm" variant="outline" disabled={zoom <= 1} onClick={() => setZoom(zoom - 0.5)}>Zoom out</Button>
        {zoom * 100}%
        <Button size="sm" variant="outline" disabled={zoom >= 3} onClick={() => setZoom(zoom + 0.5)}>Zoom in</Button>
      </div>
    </div>
    <aside className="flex max-h-[68dvh] flex-col gap-2 overflow-auto text-sm">
      {canEdit && ready && <>
        {!ids.length && (editing
          ? <p className="wrap-anywhere">Linked to {selectionLabel(store.getSnapshot().model, editing.elementIds) || 'unavailable elements'}</p>
          : <MarkupSubject store={store} value={subject} onChange={setSubject} />)}
        <Field>
          <FieldLabel htmlFor="cutsheet-note">{editing ? 'Edit markup' : 'New markup'}</FieldLabel>
          <Textarea id="cutsheet-note" value={note} disabled={stale} onChange={event => setNote(event.target.value)} />
        </Field>
        <div className="flex flex-wrap gap-1">
          {(['highlight', 'rect', 'arrow'] as const).map(tool => <Button key={tool} size="sm" aria-pressed={tool === style}
            variant={tool === style ? 'secondary' : 'outline'} onClick={() => setStyle(tool)}>
            {tool === 'highlight' ? 'Highlight' : tool === 'rect' ? 'Box' : 'Arrow'}
          </Button>)}
        </div>
        <Button variant="outline" size="sm" disabled={!editable}
          onClick={() => { setStyle('rect'); setRegion({ left: 0, top: 0, right: 1, bottom: 1 }) }}>Mark whole page</Button>
        <p className="text-xs text-muted-foreground">Drag to mark a region or mark the whole page. Saving creates or updates a linked review question.</p>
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
      {marks.map(m => <Button key={m.id} variant={editing?.id === m.id ? 'secondary' : 'outline'}
        className="h-auto flex-col items-start py-2 text-left whitespace-normal" disabled={!canEdit}
        onClick={() => select(m)}>
        <span className="text-xs text-muted-foreground">{m.style} · {m.status} · {m.elementIds.length} linked</span>
        <span className="w-full wrap-anywhere">{m.note}</span>
      </Button>)}
    </aside>
  </div>
}

/** Let a file reviewer choose a floor, or supply the exact id of another subject without scanning the model. */
function MarkupSubject({ store, value, onChange }: Pick<CutsheetProps, 'store'> & { value: string; onChange: (id: string) => void }) {
  const [selectLevels] = useState(() => selectElementsOfKinds(new Set(['level'])))
  const levels = useModelSelector(store, selectLevels, shallowArrayEqual)
  const [byId, setById] = useState(false)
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
