'use client'

import type { PageViewport } from 'pdfjs-dist'
import { FileCheck2 } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import type { SheetScene } from '@permitzip/bim-kernel'
import type { SheetImageSource } from '@permitzip/bim-sheets/pdf-core'
import { getDeviceBudgets } from '@permitzip/bim-viewer-3d/light'
import { Button } from '../../ui/button'
import { Spinner } from '../../ui/spinner'
import { scenePdfBytes } from './print-sheet'

/** Longest side of a rendered bitmap, device pixels (browsers cap canvas size). */
export const MAX_RENDER_PX = 8192
/**
 * Pixel-area budget before switching from whole-page raster to a viewport-cropped tile (~48 MB RGBA).
 * Keeps zooming into 36x24 sheets from allocating 180+ MB whole-sheet bitmaps.
 */
export const MAX_WHOLE_PAGE_PIXELS = 12_000_000
/** Absolute pixel-area ceiling for any single rendered canvas (~112 MB RGBA, still full 3x HiDPI on 1440x900). */
export const MAX_RENDER_PIXELS = 28_000_000
/** Wait for edits, zoom and pan to settle before rendering a new PDF. */
const SETTLE_MS = 150
/** Offer a retry after this long without progress. A slow render can still finish. */
export const RENDER_TIMEOUT_MS = 20_000
/** Extra page drawn round the visible window, as a share of its size, so a short pan stays sharp. */
const WINDOW_MARGIN = 0.25

/** The last finished render: which scene and zoomed paper width the canvas was rendered for, or why it failed. */
type Source = Pick<CachedPdfDoc, 'scene' | 'title' | 'images'>
type Rendered =
  | { readonly kind: 'ready'; readonly source: Source; readonly widthPx: number }
  | { readonly kind: 'failed' | 'slow'; readonly source: Source; readonly message: string }

/** Where on the paper the bitmap sits, as shares of the paper, so a zoom keeps it in place until the next render. */
interface Placement {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export interface PrintedWindow {
  /** pdf.js scale: device pixels per PDF point. Never capped, so text is as sharp as the screen. */
  readonly scale: number
  /** Bitmap size in device pixels (at most MAX_RENDER_PX a side and MAX_RENDER_PIXELS area). */
  readonly canvasW: number
  readonly canvasH: number
  /** pdf.js viewport offset, device pixels: the page shifted so the window's corner is at the bitmap's. */
  readonly offsetX: number
  readonly offsetY: number
  readonly placement: Placement
}

/**
 * What to render for a page `pageW` x `pageH` points shown `widthPx` CSS px
 * wide. The whole page when it fits under both the side and area budgets at
 * full sharpness; past that, only the part on screen (`visible`, paper CSS px)
 * plus a margin, still at full sharpness. Zoomed in on a 36 x 24 sheet, the
 * whole page would need ~25,000 px (or hundreds of MB of RGBA), so switching
 * to viewport-cropped tiles early keeps memory flat and tags razor sharp.
 */
export interface PrintedWindowBudgets {
  readonly wholePagePixels?: number
  readonly maxPixels?: number
}

export function printedWindow(
  pageW: number,
  pageH: number,
  widthPx: number,
  ratio: number,
  visible: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number } | null,
  budgets?: PrintedWindowBudgets,
): PrintedWindow {
  const wholePagePixels = budgets?.wholePagePixels ?? MAX_WHOLE_PAGE_PIXELS
  const maxPixels = budgets?.maxPixels ?? MAX_RENDER_PIXELS
  const scale = (widthPx * ratio) / pageW
  const fullW = pageW * scale
  const fullH = pageH * scale
  const fitsWhole = Math.max(fullW, fullH) <= MAX_RENDER_PX && fullW * fullH <= wholePagePixels
  if (fitsWhole || !visible) {
    // No window known: the whole page, capped by both side length and whole-page pixel area.
    const areaFit = Math.sqrt(wholePagePixels / Math.max(1, pageW * pageH))
    const fit = Math.min(scale, MAX_RENDER_PX / Math.max(pageW, pageH), areaFit)
    return {
      scale: fit,
      canvasW: Math.max(1, Math.floor(pageW * fit)),
      canvasH: Math.max(1, Math.floor(pageH * fit)),
      offsetX: 0,
      offsetY: 0,
      placement: { left: 0, top: 0, width: 1, height: 1 },
    }
  }
  const heightPx = (widthPx * pageH) / pageW
  const visW = visible.x1 - visible.x0
  const visH = visible.y1 - visible.y0
  const mx = visW * WINDOW_MARGIN
  const my = visH * WINDOW_MARGIN
  const maxCss = MAX_RENDER_PX / ratio
  let x0 = Math.max(0, visible.x0 - mx)
  let x1 = Math.min(widthPx, visible.x1 + mx)
  if (x1 - x0 > maxCss) {
    // Center the clamped tile on the visible viewport rather than clipping its right/bottom edge.
    const cx = (visible.x0 + visible.x1) / 2
    x0 = Math.max(0, Math.min(widthPx - maxCss, cx - maxCss / 2))
    x1 = Math.min(widthPx, x0 + maxCss)
  }
  let y0 = Math.max(0, visible.y0 - my)
  let y1 = Math.min(heightPx, visible.y1 + my)
  if (y1 - y0 > maxCss) {
    const cy = (visible.y0 + visible.y1) / 2
    y0 = Math.max(0, Math.min(heightPx - maxCss, cy - maxCss / 2))
    y1 = Math.min(heightPx, y0 + maxCss)
  }
  x0 = Math.floor(x0)
  y0 = Math.floor(y0)
  const w = Math.max(1, Math.ceil(x1) - x0)
  const h = Math.max(1, Math.ceil(y1) - y0)
  // Keep scale, offsets, and canvas dimensions strictly consistent if clamping hit MAX_RENDER_PX or maxPixels.
  const areaRatio = Math.sqrt(maxPixels / Math.max(1, w * h))
  const effRatio = Math.min(ratio, MAX_RENDER_PX / Math.max(w, h), areaRatio)
  const effScale = (widthPx * effRatio) / pageW
  return {
    scale: effScale,
    canvasW: Math.min(MAX_RENDER_PX, Math.max(1, Math.floor(w * effRatio))),
    canvasH: Math.min(MAX_RENDER_PX, Math.max(1, Math.floor(h * effRatio))),
    offsetX: -x0 * effRatio,
    offsetY: -y0 * effRatio,
    placement: { left: x0 / widthPx, top: y0 / heightPx, width: w / widthPx, height: h / heightPx },
  }
}

/** The part of `paper` inside `viewport`, in paper CSS px; null when either is missing or nothing is on screen. */
function visibleOnPaper(paper: HTMLElement | null, viewport: HTMLElement | null): { x0: number; y0: number; x1: number; y1: number } | null {
  if (!paper || !viewport) return null
  const p = paper.getBoundingClientRect()
  const v = viewport.getBoundingClientRect()
  const x0 = Math.max(p.left, v.left) - p.left
  const y0 = Math.max(p.top, v.top) - p.top
  const x1 = Math.min(p.right, v.right) - p.left
  const y1 = Math.min(p.bottom, v.bottom) - p.top
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null
}

/** Release a canvas's GPU/Skia backing store immediately instead of waiting for GC. */
function releaseCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return
  canvas.width = 0
  canvas.height = 0
}

interface PdfPageLike {
  getViewport(params: { scale: number; offsetX?: number; offsetY?: number }): PageViewport
  render(params: { canvas: HTMLCanvasElement; canvasContext: CanvasRenderingContext2D; viewport: PageViewport; intent: 'print' }): {
    readonly promise: Promise<void>
    cancel(): void
  }
}

interface PdfDocLike {
  getPage(pageNumber: number): Promise<PdfPageLike>
  destroy?: () => Promise<void>
}

interface PdfLoadingTaskLike {
  readonly promise: Promise<PdfDocLike>
  destroy?: () => Promise<void>
}

interface CachedPdfDoc {
  readonly scene: SheetScene
  readonly title: string
  readonly images: SheetImageSource | null
  readonly promise: Promise<{ readonly page: PdfPageLike; readonly base: { readonly width: number; readonly height: number } }>
  destroy(): void
}

function destroyPdfHandle(loadingTask: PdfLoadingTaskLike | null, doc: PdfDocLike | null): void {
  // pdfjs-dist v6 removed PDFDocumentProxy.destroy() in favor of loadingTask.destroy().
  if (loadingTask && typeof loadingTask.destroy === 'function') {
    void Promise.resolve(loadingTask.destroy()).catch(() => undefined)
    return
  }
  if (doc && typeof doc.destroy === 'function') {
    void Promise.resolve(doc.destroy()).catch(() => undefined)
  }
}

/**
 * The printed drawing as the PDF itself: the scene goes through the same
 * vector PDF writer as Print PDF and pdf.js draws page one over the paper.
 * The built PDF and pdf.js document are cached per `(scene, title, images)` so
 * zooming and panning only re-rasterize page 1 into a pixel-budgeted tile
 * without rebuilding the PDF or leaking offscreen canvases.
 */
export function PrintedPdfLayer({
  statusContainer,
  scene,
  title,
  widthPx,
  images = null,
  viewportRef,
  paperRef,
  frame,
  onBusyChange,
}: {
  statusContainer?: HTMLElement | null
  scene: SheetScene
  title: string
  widthPx: number
  images?: SheetImageSource | null
  /** The scrolling window the paper is seen through; without it the whole page renders, capped. */
  viewportRef?: RefObject<HTMLElement | null>
  /** The laid-out paper element whose bounding box matches the sheet (preferred over parentElement). */
  paperRef?: RefObject<HTMLElement | null>
  /** Changes whenever the paper moves under the window (pan, zoom). */
  frame?: string
  /** Reports whether this layer is actively preparing or rasterizing the printed PDF. */
  onBusyChange?: (busy: boolean) => void
}) {
  const source = useMemo(() => ({ scene, title, images }), [scene, title, images])
  const [attempt, setAttempt] = useState(0)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const docCacheRef = useRef<CachedPdfDoc | null>(null)
  const lastWholeRef = useRef<{ readonly source: Source; readonly widthPx: number } | null>(null)
  const [rendered, setRendered] = useState<Rendered | null>(null)
  const [placement, setPlacement] = useState<Placement>({ left: 0, top: 0, width: 1, height: 1 })
  const [pageVisible, setPageVisible] = useState<boolean>(() => (typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'))

  // Never rebuild PDFs or allocate pdf.js bitmaps in background tabs during multi-user/agent commit storms.
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onVisibility = () => setPageVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  // Destroy the cached pdf.js document whenever the scene/title/images change or on unmount.
  useEffect(() => {
    return () => {
      docCacheRef.current?.destroy()
      docCacheRef.current = null
    }
  }, [source, attempt])

  // Release the live canvas backing store immediately when this layer unmounts.
  useEffect(() => {
    const canvas = canvasRef.current
    return () => {
      releaseCanvas(canvas)
    }
  }, [])

  useEffect(() => {
    if (!pageVisible || widthPx <= 0) return
    // When the previous render already drew the entire page in one full-resolution bitmap and only pan position (`frame`)
    // changed, skip re-rendering completely so panning never causes a flicker or wasted pdf.js work.
    if (lastWholeRef.current && lastWholeRef.current.source === source && Math.abs(lastWholeRef.current.widthPx - widthPx) < 0.5) {
      return
    }
    // Starting a replacement render invalidates the previous whole-page cache so a subsequent failure
    // cannot leave a stale cache entry that bypasses recovery when zooming back to the prior width.
    lastWholeRef.current = null
    let cancelled = false
    let finished = false
    let deadline: ReturnType<typeof setTimeout> | undefined
    let task: { cancel(): void } | null = null
    // Track progress separately for document preparation and rasterization.
    // Cold font/worker fetches should not consume the page drawing budget.
    const watch = (message: string) => {
      clearTimeout(deadline)
      deadline = setTimeout(() => {
        if (cancelled || finished) return
        setRendered({ kind: 'slow', source, message })
      }, RENDER_TIMEOUT_MS)
    }
    const timer = setTimeout(() => {
      watch('Still preparing the PDF.')
      void (async () => {
        const target = document.createElement('canvas')
        try {
          let cached = docCacheRef.current
          if (!cached || cached.scene !== scene || cached.title !== title || cached.images !== images) {
            cached?.destroy()
            let destroyed = false
            let loadingTask: PdfLoadingTaskLike | null = null
            let loadedDoc: PdfDocLike | null = null
            const destroy = () => {
              if (destroyed) return
              destroyed = true
              destroyPdfHandle(loadingTask, loadedDoc)
              loadingTask = null
              loadedDoc = null
            }
            const promise = (async () => {
              // Load the viewer alongside the writer and fonts on a cold page.
              const [bytes, { PDF_WORKER_SRC }, { pdfjs }] = await Promise.all([
                scenePdfBytes(scene, title, undefined, images),
                import('@permitzip/bim-editor/assets/pdf-worker'),
                import('react-pdf'),
              ])
              if (destroyed) throw new Error('Cancelled')
              pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_SRC
              const nextTask: PdfLoadingTaskLike = pdfjs.getDocument({ data: bytes })
              loadingTask = nextTask
              if (destroyed) {
                destroyPdfHandle(nextTask, null)
                throw new Error('Cancelled')
              }
              const doc = await nextTask.promise
              loadedDoc = doc
              if (destroyed) {
                destroyPdfHandle(nextTask, doc)
                throw new Error('Cancelled')
              }
              const page = await doc.getPage(1)
              if (destroyed) {
                destroyPdfHandle(nextTask, doc)
                throw new Error('Cancelled')
              }
              const base = page.getViewport({ scale: 1 })
              return { page, base }
            })()
            // Evict failed loads so a retry or next zoom can try again cleanly.
            promise.catch(() => {
              if (docCacheRef.current?.promise === promise) docCacheRef.current = null
              destroy()
            })
            cached = { scene, title, images, promise, destroy }
            docCacheRef.current = cached
          }

          const { page, base } = await cached.promise
          if (cancelled) return
          watch('Still drawing the PDF.')
          setRendered(prev => prev?.kind === 'slow' ? null : prev)
          const budgets = getDeviceBudgets()
          const rawRatio = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1
          const ratio = Math.min(rawRatio, budgets.printedPdfMaxDpr)
          const shown = canvasRef.current
          if (!shown || cancelled) return
          const paperEl = paperRef?.current ?? (shown.offsetParent as HTMLElement | null) ?? shown.parentElement
          const win = printedWindow(base.width, base.height, widthPx, ratio, visibleOnPaper(paperEl, viewportRef?.current ?? null), {
            wholePagePixels: budgets.printedPdfWholePagePixels,
            maxPixels: budgets.printedPdfMaxPixels,
          })
          const viewport = page.getViewport({ scale: win.scale, offsetX: win.offsetX, offsetY: win.offsetY })
          const whole = win.placement.width === 1 && win.placement.height === 1
          // Always double-buffer offscreen before swapping onto `shown`: resizing the live canvas directly
          // wipes it transparent while pdf.js renders, which caused a visible blink after every pan/zoom.
          target.width = win.canvasW
          target.height = win.canvasH
          const context = target.getContext('2d')
          if (!context) throw new Error('This browser has no 2D drawing surface.')
          // Print intent: display intent paces drawing on animation frames, which never come while the
          // browser pane is off screen, so a render started there hung until the timeout. Sheet PDFs
          // carry no annotations or optional layers, so the two intents draw the same page.
          const rendering = page.render({ canvas: target, canvasContext: context, viewport, intent: 'print' })
          task = rendering
          await rendering.promise
          task = null
          if (cancelled) return
          shown.width = win.canvasW
          shown.height = win.canvasH
          const onScreen = shown.getContext('2d')
          if (!onScreen) throw new Error('This browser has no 2D drawing surface.')
          if (typeof onScreen.drawImage === 'function') onScreen.drawImage(target, 0, 0)
          lastWholeRef.current = whole ? { source, widthPx } : null
          finished = true
          setPlacement(win.placement)
          setRendered({ kind: 'ready', source, widthPx })
        } catch (err) {
          if (cancelled) return
          finished = true
          console.error('[PrintedPdfLayer] rendering the printed PDF failed', { revision: scene.revision, err })
          setRendered({ kind: 'failed', source, message: err instanceof Error ? err.message : 'The PDF could not be drawn.' })
        } finally {
          clearTimeout(deadline)
          // Immediately free the offscreen scratch bitmap so rapid zooms cannot pile up GPU memory.
          releaseCanvas(target)
        }
      })()
    }, SETTLE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
      clearTimeout(deadline)
      // A superseded render keeps the canvas busy; the next one on it would throw "same canvas during multiple render() operations".
      task?.cancel()
    }
  }, [scene, title, widthPx, images, viewportRef, paperRef, frame, pageVisible, source, attempt])

  // Hide a stale bitmap that would be upscaled >15% while a higher-zoom tile renders so the crisp vector SVG underneath shows immediately.
  const current = rendered?.kind === 'ready' && rendered.source === source && widthPx <= rendered.widthPx * 1.15
  const notice = rendered && rendered.kind !== 'ready' && rendered.source === source ? rendered : null
  const busy = pageVisible && widthPx > 0 && !current && notice?.kind !== 'failed'
  useEffect(() => {
    onBusyChange?.(busy)
    return () => onBusyChange?.(false)
  }, [busy, onBusyChange])
  const box: CSSProperties = { left: `${placement.left * 100}%`, top: `${placement.top * 100}%`, width: `${placement.width * 100}%`, height: `${placement.height * 100}%` }
  const status = (
    <div className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status" data-testid="printed-pdf-status">
      {current && (
        <span className="flex items-center gap-1.5" title={`Printed PDF, Rev ${scene.revision}`}>
          <FileCheck2 className="size-4" aria-hidden />
          <span className="@max-[1280px]/tray:sr-only">{`Printed PDF, Rev ${scene.revision}`}</span>
        </span>
      )}
      {notice && (
        <>
          {notice.kind === 'slow' && <Spinner />}
          <span className={notice.kind === 'failed' ? 'text-danger-600' : undefined}>{notice.message} Showing the drawing.</span>
          <Button type="button" variant="link" size="xs" className="pointer-events-auto h-auto shrink-0 p-0 text-xs text-current underline underline-offset-2" onClick={() => {
            setRendered(null)
            setAttempt(n => n + 1)
          }}>Retry preview</Button>
        </>
      )}
      {!current && !notice && (
        <>
          <Spinner />
          Updating the printed PDF…
        </>
      )}
    </div>
  )
  return (
    <>
      <canvas
        ref={canvasRef}
        className={`pointer-events-none absolute ${current ? 'opacity-100' : 'opacity-0'}`}
        style={box}
        data-testid="printed-pdf"
        data-revision={current ? scene.revision : undefined}
        aria-hidden
      />
      {statusContainer ? createPortal(status, statusContainer) : (
        <div className="pointer-events-none absolute top-2 right-2 rounded-md border bg-background px-2 py-1">{status}</div>
      )}
    </>
  )
}
