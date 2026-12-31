'use client'

import type { MouseEvent, ReactNode } from 'react'
import type { Vec2 } from '@permitzip/bim-kernel'
import { normalizedToSource } from '../../contracts/bim/underlays/formats'

interface Props {
  readonly src: string
  readonly alt: string
  readonly width: number
  readonly height: number
  readonly testId?: string
  readonly onPick?: (point: Vec2) => void
  readonly children: ReactNode
}

/** The overlay follows the entire image even when only a portion of the page is visible. */
export function ReferencePageCanvas({ src, alt, width, height, testId, onPick, children }: Props) {
  function pick(event: MouseEvent<HTMLImageElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    if (!onPick || !(box.width > 0 && box.height > 0)) return
    onPick(normalizedToSource({ x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height }, width, height))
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
