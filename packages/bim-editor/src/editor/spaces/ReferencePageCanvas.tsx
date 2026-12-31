'use client'

import type { MouseEvent, ReactNode } from 'react'
import {
  referenceRegionScaleText,
  type ReferenceRegion,
  type UnderlayVectorData,
  type Vec2,
} from '@permitzip/bim-kernel'
import { normalizedToSource } from '../../contracts/bim/underlays/formats'

interface Props {
  readonly src?: string
  readonly vectors?: UnderlayVectorData
  readonly alt: string
  readonly width: number
  readonly height: number
  readonly testId?: string
  readonly onPick?: (point: Vec2) => void
  readonly children: ReactNode
}

/** The overlay follows the entire image (or embedded vector PDF page) even when only a portion is visible. */
export function ReferencePageCanvas({ src, vectors, alt, width, height, testId, onPick, children }: Props) {
  function pick(event: MouseEvent<Element>) {
    const box = event.currentTarget.getBoundingClientRect()
    if (!onPick || !(box.width > 0 && box.height > 0)) return
    onPick(normalizedToSource({ x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height }, width, height))
  }

  if (!src && vectors) {
    return (
      <div className="relative bg-white">
        <svg
          role="img"
          aria-label={alt}
          data-testid={testId}
          onClick={pick}
          className={`block h-auto w-full select-none ${onPick ? 'cursor-crosshair' : ''}`}
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="xMidYMid meet"
        >
          <rect x={0} y={0} width={width} height={height} fill="#ffffff" />
          <g stroke="#1f2937" strokeWidth={0.9} strokeLinecap="round" vectorEffect="non-scaling-stroke">
            {vectors.segments.map((seg, i) => (
              <line key={i} x1={seg[0]} y1={height - seg[1]} x2={seg[2]} y2={height - seg[3]} />
            ))}
          </g>
          {vectors.texts?.length ? (
            <g fill="#111827" className="select-none">
              {vectors.texts.map((t, i) => (
                <text
                  key={i}
                  x={t.x}
                  y={height - t.y}
                  fontSize={Math.max(2.5, t.height)}
                  fontFamily="ui-sans-serif, system-ui, sans-serif"
                  transform={t.rotationDeg ? `rotate(${-t.rotationDeg} ${t.x} ${height - t.y})` : undefined}
                >
                  {t.text}
                </text>
              ))}
            </g>
          ) : null}
          {children}
        </svg>
      </div>
    )
  }

  return (
    <div className="relative">
      {/* eslint-disable-next-line @next/next/no-img-element -- the verified page and its markers share one coordinate frame */}
      <img className={`block w-full select-none ${onPick ? 'cursor-crosshair' : ''}`} src={src} alt={alt} onClick={pick} draggable={false} data-testid={testId} />
      <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        {children}
      </svg>
    </div>
  )
}

/** Named mixed-scale region overlays with readable labels in both Light and Dark themes. */
export function ReferenceRegionsSvgOverlay({
  regions,
  pageWidth,
  pageHeight,
  activeRegionId,
}: {
  readonly regions: readonly ReferenceRegion[]
  readonly pageWidth: number
  readonly pageHeight: number
  readonly activeRegionId?: string | null
}) {
  const unit = Math.max(pageWidth, pageHeight)
  const fontSize = Math.max(3.5, unit / 52)
  const padX = fontSize * 0.45
  const padY = fontSize * 0.35
  const pillH = fontSize + padY * 2

  return (
    <>
      {regions.map((r) => {
        const active = activeRegionId === r.id
        const x = r.rect.min.x
        const y = pageHeight - r.rect.max.y
        const w = r.rect.max.x - r.rect.min.x
        const h = r.rect.max.y - r.rect.min.y
        const label = `${r.name} · ${referenceRegionScaleText(r.mmPerUnit, r.mmPerUnitY)}`
        const estW = Math.min(Math.max(w, fontSize * 6), label.length * fontSize * 0.58 + padX * 2)
        const labelY = y - pillH - fontSize * 0.2 >= 0 ? y - pillH - fontSize * 0.2 : y + fontSize * 0.2
        return (
          <g key={r.id} data-region-id={r.id}>
            <rect
              x={x}
              y={y}
              width={w}
              height={h}
              className={
                active
                  ? 'fill-amber-500/15 stroke-amber-600 dark:fill-amber-400/20 dark:stroke-amber-400'
                  : 'fill-amber-500/5 stroke-amber-600/80 dark:fill-amber-400/10 dark:stroke-amber-400/85'
              }
              strokeDasharray={active ? undefined : '6 4'}
              strokeWidth={active ? 2.5 : 1.75}
              vectorEffect="non-scaling-stroke"
            />
            <rect
              x={x}
              y={labelY}
              width={estW}
              height={pillH}
              rx={fontSize * 0.25}
              className={
                active
                  ? 'fill-amber-600 dark:fill-amber-400'
                  : 'fill-slate-900/85 dark:fill-slate-100/90'
              }
            />
            <text
              x={x + padX}
              y={labelY + padY + fontSize * 0.82}
              fontSize={fontSize}
              fontWeight={600}
              fontFamily="ui-sans-serif, system-ui, sans-serif"
              className={
                active
                  ? 'fill-white dark:fill-slate-950'
                  : 'fill-white dark:fill-slate-950'
              }
            >
              {label}
            </text>
          </g>
        )
      })}
    </>
  )
}

/** Live draft overlay while defining or recalibrating a named scale region on the canvas. */
export function ReferenceRegionDraftSvgOverlay({
  pageWidth,
  pageHeight,
  rectCorners,
  rect,
  xPoints,
  yPoints,
  diagPoints,
}: {
  readonly pageWidth: number
  readonly pageHeight: number
  readonly rectCorners?: readonly Vec2[]
  readonly rect?: { readonly min: Vec2; readonly max: Vec2 } | null
  readonly xPoints: readonly Vec2[]
  readonly yPoints?: readonly Vec2[]
  readonly diagPoints?: readonly Vec2[]
}) {
  const r = Math.max(pageWidth, pageHeight) / 180
  return (
    <g>
      {rect && rect.max.x > rect.min.x && rect.max.y > rect.min.y ? (
        <rect
          x={rect.min.x}
          y={pageHeight - rect.max.y}
          width={rect.max.x - rect.min.x}
          height={rect.max.y - rect.min.y}
          className="fill-sky-500/12 stroke-sky-600 dark:fill-sky-400/18 dark:stroke-sky-400"
          strokeDasharray="4 3"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
      ) : null}
      {rectCorners?.map((p, i) => (
        <circle key={`rc-${i}`} cx={p.x} cy={pageHeight - p.y} r={r} className="fill-sky-600 dark:fill-sky-400" />
      ))}
      {xPoints[0] && xPoints[1] ? (
        <line
          x1={xPoints[0].x}
          y1={pageHeight - xPoints[0].y}
          x2={xPoints[1].x}
          y2={pageHeight - xPoints[1].y}
          stroke="var(--mutiny-selection)"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
      ) : null}
      {xPoints.map((p, i) => (
        <circle key={`rx-${i}`} cx={p.x} cy={pageHeight - p.y} r={r} fill="var(--mutiny-selection)" />
      ))}
      {yPoints && yPoints[0] && yPoints[1] ? (
        <line
          x1={yPoints[0].x}
          y1={pageHeight - yPoints[0].y}
          x2={yPoints[1].x}
          y2={pageHeight - yPoints[1].y}
          className="stroke-emerald-600 dark:stroke-emerald-400"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
      ) : null}
      {yPoints?.map((p, i) => (
        <circle key={`ry-${i}`} cx={p.x} cy={pageHeight - p.y} r={r} className="fill-emerald-600 dark:fill-emerald-400" />
      ))}
      {diagPoints && diagPoints[0] && diagPoints[1] ? (
        <line
          x1={diagPoints[0].x}
          y1={pageHeight - diagPoints[0].y}
          x2={diagPoints[1].x}
          y2={pageHeight - diagPoints[1].y}
          className="stroke-amber-600 dark:stroke-amber-400"
          strokeDasharray="5 3"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
      ) : null}
      {diagPoints?.map((p, i) => (
        <circle key={`rd-${i}`} cx={p.x} cy={pageHeight - p.y} r={r} className="fill-amber-600 dark:fill-amber-400" />
      ))}
    </g>
  )
}
