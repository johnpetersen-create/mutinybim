'use client'

import { useEffect, useRef } from 'react'
import { Square } from 'lucide-react'
import type { FlythroughFrameSample, FlythroughPresentationTheme } from '@permitzip/bim-kernel'
import { drawFlythroughOverlay } from '@permitzip/bim-viewer-3d'
import { Button } from '../../ui/button'

export type FlythroughAspectPreset = 'viewport' | 'landscape_16_9' | 'portrait_9_16'

/** Export dimensions for each aspect ratio preset (undefined = use active viewport size). */
export const FLYTHROUGH_ASPECT_DIMENSIONS: Readonly<
  Record<FlythroughAspectPreset, { readonly width: number; readonly height: number } | undefined>
> = {
  viewport: undefined,
  landscape_16_9: { width: 1280, height: 720 },
  portrait_9_16: { width: 720, height: 1280 },
}

export interface LiveFlythroughOverlayState {
  readonly frame: FlythroughFrameSample
  readonly theme?: FlythroughPresentationTheme
}

interface FrameBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

function fitAspectBox(containerW: number, containerH: number, aspect: FlythroughAspectPreset): FrameBox {
  if (aspect === 'viewport') {
    return { x: 0, y: 0, width: containerW, height: containerH }
  }
  const targetRatio = aspect === 'landscape_16_9' ? 16 / 9 : 9 / 16
  const containerRatio = containerW / Math.max(1, containerH)
  if (containerRatio > targetRatio) {
    const height = containerH
    const width = Math.round(height * targetRatio)
    return { x: Math.round((containerW - width) / 2), y: 0, width, height }
  }
  const width = containerW
  const height = Math.round(width / targetRatio)
  return { x: 0, y: Math.round((containerH - height) / 2), width, height }
}

/**
 * Full-viewport transparent 2D canvas overlay painted on top of the live 3D
 * viewport during storyboard preview using the exact `drawFlythroughOverlay`
 * renderer that exports WebM and PNG frames.
 */
export function FlythroughPreviewOverlay({
  overlay,
  aspect = 'viewport',
  onStop,
}: {
  readonly overlay: LiveFlythroughOverlayState
  readonly aspect?: FlythroughAspectPreset
  readonly onStop?: () => void
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const container = containerRef.current
    const canvas = canvasRef.current
    if (!container || !canvas) return

    const paint = () => {
      const rect = container.getBoundingClientRect()
      const w = Math.max(1, Math.round(rect.width))
      const h = Math.max(1, Math.round(rect.height))
      const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1)
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr)
        canvas.height = Math.round(h * dpr)
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.save()
      ctx.scale(dpr, dpr)
      ctx.clearRect(0, 0, w, h)

      const box = fitAspectBox(w, h, aspect)
      if (aspect !== 'viewport') {
        // Soft framing matte outside the selected 16:9 or 9:16 export frame.
        ctx.fillStyle = 'rgba(0, 0, 0, 0.45)'
        ctx.fillRect(0, 0, w, box.y)
        ctx.fillRect(0, box.y + box.height, w, Math.max(0, h - (box.y + box.height)))
        ctx.fillRect(0, box.y, box.x, box.height)
        ctx.fillRect(box.x + box.width, box.y, Math.max(0, w - (box.x + box.width)), box.height)
      }

      ctx.save()
      ctx.beginPath()
      ctx.rect(box.x, box.y, box.width, box.height)
      ctx.clip()
      ctx.translate(box.x, box.y)
      drawFlythroughOverlay(
        ctx,
        overlay.frame,
        box.width,
        box.height,
        overlay.theme ? { theme: overlay.theme } : undefined,
      )
      ctx.restore()

      if (aspect !== 'viewport') {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)'
        ctx.lineWidth = 1
        ctx.strokeRect(box.x + 0.5, box.y + 0.5, Math.max(0, box.width - 1), Math.max(0, box.height - 1))
      }
      ctx.restore()
    }

    paint()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(paint)
    ro.observe(container)
    return () => ro.disconnect()
  }, [overlay, aspect])

  return (
    <div
      ref={containerRef}
      className="pointer-events-none absolute inset-0 z-20"
      data-testid="flythrough-live-overlay"
      data-aspect={aspect}
      data-theme-preset={overlay.theme?.preset ?? 'classic'}
    >
      <canvas ref={canvasRef} className="size-full" />
      {onStop ? (
        <div className="pointer-events-auto absolute top-3 left-1/2 -translate-x-1/2">
          <Button
            type="button"
            variant="secondary"
            size="xs"
            className="shadow-sm"
            onClick={onStop}
            data-testid="flythrough-live-overlay-stop"
          >
            <Square data-icon="inline-start" />
            Stop Preview
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/**
 * Compact deterministic canvas preview inside `RenderExportDialog` that paints
 * a real sample title card or caption using the exact `drawFlythroughOverlay`
 * renderer at landscape (16:9) or portrait (9:16) proportions.
 */
export function StoryboardOverlayCanvas({
  frame,
  theme,
  aspect,
}: {
  readonly frame: FlythroughFrameSample
  readonly theme?: FlythroughPresentationTheme
  readonly aspect: FlythroughAspectPreset
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const isPortrait = aspect === 'portrait_9_16'
  const renderW = isPortrait ? 360 : 640
  const renderH = isPortrait ? 640 : 360

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, renderW, renderH)
    // Neutral architectural scene backdrop so caption contrast and safe margins read clearly.
    const grad = ctx.createLinearGradient(0, 0, 0, renderH)
    grad.addColorStop(0, '#4E5D6C')
    grad.addColorStop(0.55, '#7E8A94')
    grad.addColorStop(1, '#3D444B')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, renderW, renderH)
    drawFlythroughOverlay(ctx, frame, renderW, renderH, theme ? { theme } : undefined)
  }, [frame, theme, renderW, renderH])

  return (
    <div
      className="flex items-center justify-center rounded-sm border border-border bg-muted/60 p-2"
      data-testid="render-overlay-preview"
      data-aspect={aspect}
      data-theme-preset={theme?.preset ?? 'classic'}
    >
      <canvas
        ref={canvasRef}
        width={renderW}
        height={renderH}
        aria-label={`Storyboard overlay preview (${isPortrait ? '9:16 portrait' : '16:9 landscape'})`}
        className={isPortrait ? 'h-40 w-auto rounded-[2px] shadow-xs' : 'h-28 w-auto max-w-full rounded-[2px] shadow-xs'}
      />
    </div>
  )
}
