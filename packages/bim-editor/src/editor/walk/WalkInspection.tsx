'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Save from 'lucide-react/icons/save'
import type { WalkPhotos } from '../views-sheets/project-photos'
import { WalkPhotoMarkers, ProjectPhotos } from './WalkPhotos'
import Camera from 'lucide-react/icons/camera'
import Ruler from 'lucide-react/icons/ruler'
import X from 'lucide-react/icons/x'
import { toast } from 'sonner'
import { walkDistanceMm, measurePoints, lengthText, type Point3, type UnitSystem } from '@permitzip/bim-kernel'
import { WALK_MEASURE_KEY, WALK_PHOTO_KEY, WALK_PROJECT_PHOTO_KEY } from '@permitzip/bim-kernel/walk-keys'
import { to } from '@permitzip/bim-units'
import { Button } from '@permitzip/bim-ui'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { triggerBlobDownload } from '../download'
import { typingInField } from '../input/typing-in-field'
import { walkMeasureLabel, walkPhotoSummary } from './walk-measure-layout'
import { useWalkControlsHidden } from '../walk-controls-hidden'

type Viewer = Pick<ModelViewer3D, 'walkMeasurePoint' | 'canvasPointOf' | 'onWalkFrame' | 'captureWalkPhoto'> & Partial<Pick<ModelViewer3D, 'walkPhotoPose' | 'walkPhotoMarker'>>
type Span = { viewer: Viewer; start: Point3; end?: Point3 }
type Pixel = { x: number; y: number }

/** Use the same projection and annotation for the live frame and the PNG. */
function drawLength(ctx: CanvasRenderingContext2D, start: Pixel | null, end: Pixel | null, label: string, style: CSSStyleDeclaration) {
  const ink = style.getPropertyValue('--mutiny-paper-text')
  const paper = style.getPropertyValue('--mutiny-paper')
  ctx.strokeStyle = ink
  ctx.lineWidth = 4
  if (start && end) {
    ctx.beginPath()
    ctx.moveTo(start.x, start.y)
    ctx.lineTo(end.x, end.y)
    ctx.stroke()
    ctx.strokeStyle = paper
    ctx.lineWidth = 2
    ctx.stroke()
  }
  for (const point of [start, end]) {
    if (!point) continue
    ctx.beginPath()
    ctx.arc(point.x, point.y, 5, 0, Math.PI * 2)
    ctx.strokeStyle = ink
    ctx.lineWidth = 2
    ctx.fillStyle = paper
    ctx.fill()
    ctx.stroke()
  }
  if (!start || !end) return
  ctx.font = `600 14px ${style.fontFamily}`
  const placement = walkMeasureLabel(ctx, start, end, label)
  if (!placement) return
  const { x, top, half } = placement
  ctx.fillStyle = ink
  ctx.beginPath()
  ctx.roundRect(x - half, top, 2 * half, 28, 6)
  ctx.fill()
  ctx.fillStyle = paper
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, x, top + 14)
  return placement
}

/** The first press fixes the start in model space. The walker can move before picking the end. */
export function WalkInspection({ viewer, units, album }: { viewer: Viewer; units: UnitSystem; album?: WalkPhotos | undefined }) {
  const hidden = useWalkControlsHidden()
  const [picked, setSpan] = useState<Span | null>(null)
  // A replacement model can have the same view id but a different coordinate frame.
  const span = picked?.viewer === viewer ? picked : null
  const [saving, setSaving] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const reading = span?.end && measurePoints(span.start, span.end)
  const length = reading && lengthText(to(reading.distance, 'mm'), units)
  const horizontal = reading && lengthText(to(reading.inPlan, 'mm'), units)
  const height = reading && lengthText(to(reading.elevationDifference, 'mm'), units)

  const draw = useCallback((ctx: CanvasRenderingContext2D) => {
    if (!span || !canvas.current) return
    const project = (p: Point3) => viewer.canvasPointOf(p.x, p.y, p.z)
    return drawLength(ctx, project(span.start), span.end ? project(span.end) : null, length ?? '', getComputedStyle(canvas.current))
  }, [span, length, viewer])

  // Include the readings even when the walker has turned away from the first point.
  const annotate = useCallback((ctx: CanvasRenderingContext2D) => {
    if (!canvas.current || !length) return
    const label = draw(ctx)
    const style = getComputedStyle(canvas.current)
    const lines = [`Length  ${length}`, `Horizontal  ${horizontal}`, `Height  ${height}`]
    ctx.font = `600 14px ${style.fontFamily}`
    const width = Math.max(...lines.map(line => ctx.measureText(line).width)) + 24
    const { x, y } = walkPhotoSummary(ctx, width, label)
    ctx.fillStyle = style.getPropertyValue('--mutiny-paper-text')
    ctx.beginPath()
    ctx.roundRect(x, y, width, 80, 6)
    ctx.fill()
    ctx.fillStyle = style.getPropertyValue('--mutiny-paper')
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    lines.forEach((line, i) => ctx.fillText(line, x + 12, y + 18 + i * 22))
  }, [draw, length, horizontal, height])

  useEffect(() => {
    const layer = canvas.current
    const ctx = layer?.getContext('2d')
    if (!layer || !ctx) return
    return viewer.onWalkFrame(() => {
      const scale = window.devicePixelRatio || 1
      const width = Math.round(layer.clientWidth * scale), height = Math.round(layer.clientHeight * scale)
      if (layer.width !== width) layer.width = width
      if (layer.height !== height) layer.height = height
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
      ctx.clearRect(0, 0, width / scale, height / scale)
      draw(ctx)
    })
  }, [viewer, draw])

  const measure = useCallback(() => {
    if (span?.end) return setSpan(null)
    const point = viewer.walkMeasurePoint()
    if (!point) return toast('Aim at a model surface and try again.')
    if (span && walkDistanceMm(span.start, point) < 0.001) return toast('Aim at a different point to finish measuring.')
    setSpan(span ? { ...span, end: point } : { viewer, start: point })
  }, [span, viewer])

  const photo = useCallback(async (share = false) => {
    if (saving) return
    setSaving(true)
    try {
      if (share) {
        if (!album?.save) return
        const pose = viewer.walkPhotoPose?.()
        if (!pose) throw new Error('Wait for the walk to be ready before saving a project photo.')
        await album.save(pose, viewer.captureWalkPhoto(span?.end ? annotate : undefined))
        toast('Saved to Walk photos.')
        return
      }
      const blob = await viewer.captureWalkPhoto(span?.end ? annotate : undefined)
      triggerBlobDownload(blob, `Walk-${new Date().toISOString().replace(/[:.]/g, '-')}.png`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save the walk photo. Try again.')
    } finally {
      setSaving(false)
    }
  }, [album, annotate, saving, span, viewer])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || typingInField(e.target)) return
      const share = e.code === WALK_PROJECT_PHOTO_KEY.code && !!album?.save
      if (!share && e.code !== WALK_PHOTO_KEY.code && e.code !== WALK_MEASURE_KEY.code) return
      // A number may choose a menu item or change a dialog value. This
      // listener runs before the focused control can consume the event.
      if (e.target instanceof Element && e.target.closest('dialog, [role="dialog"], [role="alertdialog"], [role="menu"], [role="combobox"], [role="spinbutton"], [role="listbox"]')) return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (e.repeat) return
      if (share || e.code === WALK_PHOTO_KEY.code) void photo(share)
      else measure()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [album, photo, measure])

  return (
    <>
      {!hidden && album?.views.length && viewer.walkPhotoMarker ? <WalkPhotoMarkers album={album} viewer={viewer} /> : null}
      {span && <canvas ref={canvas} aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 size-full" />}
      {(!hidden || span) && (
        <div role="group" aria-label="Walk inspection" className="pointer-events-auto mb-1 flex max-w-full shrink-0 flex-wrap items-center justify-center gap-1 self-center rounded-lg border bg-background/95 p-1 text-foreground shadow-md">
          <Button type="button" size="sm" variant="ghost" className="pointer-coarse:h-10" disabled={saving}
            title="Download a PNG of this view" onClick={(e) => { e.currentTarget.blur(); void photo() }}>
            <Camera />{saving ? 'Saving…' : 'Photo'} <kbd className="text-xs opacity-70 pointer-coarse:hidden">{WALK_PHOTO_KEY.label}</kbd>
          </Button>
          {album?.save && <Button type="button" size="sm" variant="ghost" className="pointer-coarse:h-10" disabled={saving}
            title="Share the photo and this Walk location with the project team" onClick={(e) => { e.currentTarget.blur(); void photo(true) }}>
            <Save />Save to project <kbd className="text-xs opacity-70 pointer-coarse:hidden">{WALK_PROJECT_PHOTO_KEY.label}</kbd>
          </Button>}
          {album && <ProjectPhotos album={album} />}
          {length && (
            <output className="flex flex-wrap justify-center gap-x-3 px-2 text-xs tabular-nums">
              <span>Length <strong>{length}</strong></span>
              <span>Horizontal <strong>{horizontal}</strong></span>
              <span>Height <strong>{height}</strong></span>
            </output>
          )}
          <Button type="button" size="sm" variant={span && !span.end ? 'default' : 'ghost'} className="pointer-coarse:h-10"
            title={span?.end ? 'Clear measurement' : 'Aim at each end and press 5 to mark it'} onClick={(e) => { e.currentTarget.blur(); measure() }}>
            {span?.end ? <X /> : <Ruler />}{span?.end ? 'Clear' : span ? 'Set end' : 'Measure'} <kbd className="text-xs opacity-70 pointer-coarse:hidden">{WALK_MEASURE_KEY.label}</kbd>
          </Button>
          {span && !span.end && (
            <Button type="button" size="icon-sm" variant="ghost" className="pointer-coarse:size-10" aria-label="Cancel measurement" onClick={() => setSpan(null)}><X /></Button>
          )}
        </div>
      )}
    </>
  )
}
