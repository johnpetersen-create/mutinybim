'use client'

import { memo, useEffect, useId, useMemo, useState } from 'react'
import Layers from 'lucide-react/icons/layers'
import LocateFixed from 'lucide-react/icons/locate-fixed'
import Minus from 'lucide-react/icons/minus'
import Plus from 'lucide-react/icons/plus'
import Scan from 'lucide-react/icons/scan'
import type { Vec2, WalkMapFloor } from '@permitzip/bim-kernel'
import type { ModelViewer3D, WalkMapFrame } from '@permitzip/bim-viewer-3d'
import { Button } from '@permitzip/bim-ui'
import { mapIndex, mapWindow, type MapZoom } from './map-window'

const INK = 'var(--mutiny-paper-text)', LIGHT = 'var(--mutiny-paper)', ACCENT = 'var(--mutiny-accent)'
const path = (points: readonly Vec2[]) => 'M' + points.map(({ x, y }) => x + ' ' + y).join('L')
const outlines = (loops: WalkMapFloor['rooms']) => loops.map(p => path(p) + 'Z').join('')

// Only the transform, occupied room and markers change during a walk.
const Plan = memo(function Plan({ plan }: { plan: WalkMapFloor }) {
  const walls = plan.walls.map(path).join('')
  return (
    <g strokeLinejoin="round" stroke={LIGHT} fill={LIGHT}>
      <path d={outlines(plan.floors)} vectorEffect="non-scaling-stroke" strokeOpacity=".4" fillOpacity=".08" />
      <path d={outlines(plan.rooms)} vectorEffect="non-scaling-stroke" strokeOpacity=".45" fillOpacity=".1" />
      <path d={walls} vectorEffect="non-scaling-stroke" strokeWidth="4" stroke={INK} />
      <path d={walls} vectorEffect="non-scaling-stroke" strokeWidth="2" strokeLinecap="round" />
    </g>
  )
})

function initials(name: string) {
  const words = name.trim().split(/\s+/)
  const first = (s = '') => Array.from(s)[0] ?? ''
  return (first(words[0]) + (words.length > 1 ? first(words.at(-1)) : '')).toUpperCase() || '?'
}

/** Keep nearby names apart, drawing a leader back to the actual position. */
function labelAt(pin: Vec2, taken: Vec2[]) {
  // Start inside the free band so that exhausting the offsets cannot put
  // the initials back under the compass or the floor badge.
  const originY = Math.hypot(pin.x, pin.y + 109) < 30 ? -79 : Math.min(pin.y, 65)
  for (let i = 0; i < 25; i++) {
    const angle = i * Math.PI / 4
    const distance = 28 * Math.ceil(i / 8)
    const x = pin.x + distance * Math.cos(angle), y = originY + distance * Math.sin(angle)
    // Keep the initials and off-map pointer clear of the north marker
    // and the floor pill, including on the smallest map.
    if (Math.hypot(x, y) > 94 || Math.hypot(x, y + 109) < 30 || y > 65) continue
    if (taken.every(p => Math.hypot(p.x - x, p.y - y) >= 26)) return { x, y }
  }
  return { x: pin.x, y: originY }
}

const Bezel = memo(function Bezel() {
  return (
    <g aria-hidden="true" stroke={LIGHT} fill="none">
      <circle r="114" stroke={INK} strokeWidth="11" />
      <circle r="118" strokeOpacity=".55" strokeWidth="1.5" />
      <circle r="109" strokeOpacity=".35" />
      {Array.from({ length: 36 }, (_, i) => (
        <path key={i} d={i % 9 ? 'M0 -115v3' : 'M0 -117v8'} transform={`rotate(${i * 10})`} strokeWidth={i % 9 ? 1 : 2} opacity={i % 9 ? .45 : 1} />
      ))}
      <path d="M-32 -111A116 116 0 0 1 32 -111" stroke={ACCENT} strokeWidth="3" />
      {/* A fitted corner can put the walker 90 units out, with a 15-unit position ring. */}
      <circle cy="-112.5" r="7" fill={INK} stroke="none" />
      <text y="-108" textAnchor="middle" fill={LIGHT} fontWeight="800" fontSize="12" stroke="none">N</text>
    </g>
  )
})

function MapDrawing({ frame, view, room }: {
  frame: WalkMapFrame
  view: ReturnType<typeof mapWindow>
  room: readonly Vec2[] | undefined
}) {
  const id = useId()
  const { at, plan, others, heading } = frame
  const { x, y, scale, project } = view
  const self = project(at)
  const taken = [self]
  const facing = `translate(${self.x} ${self.y}) rotate(${heading})`
  return (
    <svg viewBox="-120 -120 240 240" className="block w-full rounded-full shadow-lg" role="img" aria-label={`Walk map, ${plan?.name ?? 'no floor plan'}. Project north up. Arrow shows your position. ${others.map(p => p.name + (p.floor ? ' on ' + p.floor.name : '')).join(', ')}`}>
      <defs>
        <pattern id={id + 'grid'} width="18" height="18" patternUnits="userSpaceOnUse">
          <path d="M18 0H0V18" fill="none" stroke={LIGHT} strokeOpacity=".13" />
        </pattern>
        <radialGradient id={id + 'look'}>
          <stop stopColor={ACCENT} stopOpacity=".85" />
          <stop offset="1" stopColor={ACCENT} stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle r="115" fill={INK} fillOpacity=".94" />
      <circle r="110" fill={`url(#${id}grid)`} />
      {plan && <g data-testid="walk-map-plan" transform={`translate(${x} ${y}) scale(${scale} ${-scale})`}>
        {room && <path d={path(room) + 'Z'} fill={ACCENT} fillOpacity=".22" />}
        <Plan plan={plan} />
      </g>}
      <g transform={facing}>
        <circle r="60" fill={`url(#${id}look)`} clipPath={`url(#${id}cone)`} />
        <clipPath id={id + 'cone'}><path d="M0 0L-52 -60H52Z" /></clipPath>
      </g>
      {others.map(({ at: point, connection, name, floor, guest }) => {
        // WalkLine appends this qualifier. Keep it in the title and screen reader text.
        const labelName = guest ? name.replace(/ \(guest\)$/, '') : name
        const p = project(point)
        const factor = Math.max(1, Math.hypot(p.x, p.y) / 91)
        const pin = { x: p.x / factor, y: p.y / factor }
        const label = labelAt(pin, taken)
        taken.push(label)
        const level = plan && floor && plan.elevationMm !== floor.elevationMm ? (floor.elevationMm > plan.elevationMm ? '↑' : '↓') : ''
        return (
          <g key={connection} data-testid="walk-map-peer">
            <title>{name}{floor && ' · ' + floor.name}</title>
            <line x1={pin.x} y1={pin.y} x2={label.x} y2={label.y} stroke={LIGHT} strokeWidth="1.5" />
            <circle cx={pin.x} cy={pin.y} r="3" fill={LIGHT} stroke={INK} />
            <g transform={`translate(${label.x} ${label.y})`}>
              {factor > 1 && <path d="M-6 -10L0 -18L6 -10Z" fill={LIGHT} transform={`rotate(${Math.atan2(p.x, -p.y) * 180 / Math.PI})`} />}
              <circle r="12.5" fill={LIGHT} stroke={INK} strokeWidth="2" strokeDasharray={guest ? "4 3" : undefined} />
              <text y="3.5" textAnchor="middle" fontWeight="800" fontSize={level ? 9 : 11} fill={INK}>{initials(labelName)}{level}</text>
            </g>
          </g>
        )
      })}
      <g data-testid="walk-map-you" transform={facing}>
        <title>You</title>
        <circle r="15" fill={INK} fillOpacity=".6" stroke={ACCENT} strokeOpacity=".65" />
        <path d="M0 -12L9 9L0 5L-9 9Z" strokeLinejoin="round" strokeWidth="2" stroke="var(--mutiny-accent-foreground)" fill={ACCENT} />
      </g>
      <Bezel />
    </svg>
  )
}

export function WalkMap({ viewer }: { viewer: ModelViewer3D }) {
  const [zoom, setZoom] = useState<MapZoom>('nearby')
  const [sample, setSample] = useState<{ viewer: ModelViewer3D; frame: WalkMapFrame } | null>(null)
  useEffect(() => viewer.onWalkMap?.(frame => setSample({ viewer, frame })), [viewer])
  // The next viewer may still be loading or have no Walk stream.
  const frame = sample?.viewer === viewer ? sample.frame : null
  const plan = frame?.plan ?? null
  const locate = useMemo(() => mapIndex(plan), [plan])
  if (!frame) return null
  const { room, building } = locate(frame.at)
  const view = mapWindow(frame.at, building, plan?.bounds, zoom)
  const control = (label: string, next: MapZoom | null, Icon: typeof Plus) => (
    <Button variant="ghost" size="icon" title={label} aria-label={label} disabled={next === null}
      className="pointer-events-auto rounded-full border-(--mutiny-paper)/35 bg-(--mutiny-paper-text) text-(--mutiny-paper) shadow-md hover:bg-(--mutiny-accent) hover:text-(--mutiny-accent-foreground) pointer-coarse:size-9"
      onClick={e => { if (next !== null) setZoom(next); if (e.detail > 0) e.currentTarget.blur() }}>
      <Icon strokeWidth={2.4} />
    </Button>
  )
  return (
    <div className="relative h-0 shrink-0 @max-[36rem]/walk:mb-1 @max-[36rem]/walk:h-auto">
      <div data-testid="walk-map" className="absolute bottom-2 right-3 flex items-center gap-1.5 @max-[36rem]/walk:static @max-[36rem]/walk:mr-3 @max-[36rem]/walk:justify-end">
        <figure className="w-[clamp(9rem,26dvh,15rem)] @max-[36rem]/walk:w-[min(46cqw,11rem)]">
          <MapDrawing frame={frame} view={view} room={room} />
          {/* Keep the caption in flow so the south edge stays visible when fitting a long floor. */}
          <figcaption className="relative mx-auto -mt-1 flex w-fit max-w-full items-center gap-1.5 rounded-full border border-(--mutiny-paper)/30 bg-(--mutiny-paper-text) px-2.5 py-1 text-xs font-semibold text-(--mutiny-paper) shadow-sm">
            <Layers className="size-3.5 shrink-0 text-(--mutiny-accent)" />
            <span className="truncate">{plan?.name ?? 'Nearby'}</span>
          </figcaption>
        </figure>
        <div role="group" aria-label="Map zoom" className="flex flex-col gap-1.5">
          {control('Zoom in', view.closer, Plus)}
          {control('Zoom out', view.wider, Minus)}
          {plan && (view.following ? control('Fit building', 'building', Scan) : control('Follow my position', 'nearby', LocateFixed))}
        </div>
      </div>
    </div>
  )
}
