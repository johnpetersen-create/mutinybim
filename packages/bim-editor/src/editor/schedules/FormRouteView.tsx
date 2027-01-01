'use client'

import { memo, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { lengthText, type FormRoute } from '@permitzip/bim-kernel'
import { UNITS } from '@permitzip/bim-units'
import { layoutRoute, placeLabels, valueText, VIEW, type DrawnMark, type DrawnRoute } from './form-route-layout'

export interface FormRouteViewOptions {
  /** A quantity id of the route. */
  readonly quantity: string
  readonly profile: boolean
  /** Profile: the outlet to end at; null: the first that governs. */
  readonly to: string | null
}

interface Props extends FormRouteViewOptions {
  readonly route: FormRoute
  readonly selected: string | null
  /** A pipe or symbol was picked. `target`: the outlet a profile was showing. */
  readonly onPick: (id: string, target: string | null) => void
}

interface Item {
  readonly key: string
  readonly id: string
  readonly title: string
  readonly shape: ReactNode
  readonly halo: ReactNode
}

function markShape({ mark }: DrawnMark): ReactNode {
  const line = 'fill-background stroke-foreground'
  switch (mark.kind) {
    case 'outlet':
      return (
        <>
          {mark.governs && <circle r={12} className="fill-background stroke-foreground" strokeWidth={2} />}
          <circle r={8} className={line} strokeWidth={2} />
          <path d="M-5 0H5M0 -5V5" className="stroke-foreground" strokeWidth={2} />
        </>
      )
    case 'entry':
      return (
        <>
          <rect x={-9} y={-9} width={18} height={18} rx={3} className="fill-foreground" />
          <path d="M-4 -5L5 0L-4 5Z" className="fill-background" />
        </>
      )
    case 'device':
      return <path d="M0 -8L8 0L0 8L-8 0Z" className={line} strokeWidth={2} />
    case 'junction':
      return <circle r={4.5} className={line} strokeWidth={2} />
  }
}

function itemsOf(drawn: DrawnRoute, quantity: string): readonly Item[] {
  const { route } = drawn
  const q = route.quantities.find((x) => x.id === quantity)
  const amount = (values: Readonly<Record<string, number>>) => (q ? `${q.label} ${valueText(values[q.id] ?? 0, q.places)} ${UNITS[q.unit].symbol}` : '')
  const runs = drawn.edges.map(({ index, section, a, b, vertical, ring }): Item => {
    const title = `${section.id}, ${lengthText(section.lengthMm, route.units)}${vertical ? ', vertical' : ''}: ${amount(section.values)}${section.governs ? ', governing path' : ''}`
    const width = section.governs ? 5 : 2.5
    const tone = section.governs ? 'stroke-foreground' : 'stroke-muted-foreground'
    const r = 13 + 5 * ring
    const d = `M${a.x} ${a.y}L${b.x} ${b.y}`
    const long = Math.hypot(b.x - a.x, b.y - a.y) > 70
    return {
      key: `run-${index}`,
      id: section.id,
      title,
      halo: vertical ? <circle cx={a.x} cy={a.y} r={r} fill="none" strokeWidth={9} /> : <path d={d} fill="none" strokeLinecap="round" strokeWidth={16} />,
      shape: vertical ? (
        // A riser: seen end on, so a dashed ring with its way up or down.
        <g transform={`translate(${a.x} ${a.y})`}>
          <circle r={r} fill="none" className={tone} strokeWidth={width / 1.5} strokeDasharray="5 3" />
          <path d={section.to.z > section.from.z ? `M${r - 4} 3L${r} -4L${r + 4} 3Z` : `M${r - 4} -3L${r} 4L${r + 4} -3Z`} className="fill-foreground" />
        </g>
      ) : (
        <>
          <path d={d} fill="none" stroke="transparent" strokeWidth={16} />
          <path d={d} fill="none" className={tone} strokeLinecap="round" strokeWidth={width} />
          {long && <path transform={`translate(${a.x + (b.x - a.x) * 0.5} ${a.y + (b.y - a.y) * 0.5}) rotate(${(Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI})`} d="M-5 -6L6 0L-5 6Z" className="fill-foreground stroke-background" strokeWidth={1} />}
        </>
      ),
    }
  })
  const marks = drawn.marks.map((drawnMark, i): Item => {
    const { mark, at } = drawnMark
    const name = mark.kind === 'outlet' ? `Outlet ${mark.label}` : mark.label
    const place = `translate(${at.x} ${at.y})`
    return {
      key: `mark-${i}`,
      id: mark.id,
      title: `${name}${mark.note ? `, ${mark.note}` : ''}${mark.governs ? ', governs' : ''}`,
      halo: <circle transform={place} r={15} fill="none" strokeWidth={5} />,
      shape: <g transform={place}>{markShape(drawnMark)}</g>,
    }
  })
  return [...runs, ...marks]
}

/** Moves within a list of `count` from `at`; null for a key that isn't a move. */
function moved(key: string, at: number, count: number): number | null {
  if (key === 'ArrowRight' || key === 'ArrowDown') return Math.min(count - 1, at + 1)
  if (key === 'ArrowLeft' || key === 'ArrowUp') return Math.max(0, at - 1)
  return key === 'Home' ? 0 : key === 'End' ? count - 1 : null
}

/** One solved route in plan or profile. Read only: picking a pipe or symbol selects it. */
export const FormRouteView = memo(function FormRouteView({ route, quantity, profile, to, selected, onPick }: Props) {
  const drawn = useMemo(() => layoutRoute(route, { profile, to }), [route, profile, to])
  const items = useMemo(() => (drawn ? itemsOf(drawn, quantity) : []), [drawn, quantity])
  const labels = useMemo(() => (drawn ? placeLabels(drawn, quantity) : []), [drawn, quantity])
  const [stop, setStop] = useState(0)
  const [focused, setFocused] = useState<string | null>(null)
  const svg = useRef<SVGSVGElement>(null)
  if (!drawn) return <p role="status">This route has no outlet to draw a profile to.</p>

  const q = route.quantities.find((x) => x.id === quantity)
  const values = drawn.edges.map((e) => e.section.values[quantity] ?? 0)
  const target = drawn.target?.id ?? null
  const current = Math.min(stop, items.length - 1)
  const reading = items.find((i) => i.key === focused) ?? null
  const picked = items.filter((i) => i.id === selected)
  const outlets = route.marks.filter((m) => m.governs)
  const names = outlets.map((m) => m.label)
  const hidden = drawn.edges.length + drawn.marks.length - labels.length
  const keyDown = (e: KeyboardEvent, index: number, id: string) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onPick(id, target)
      return
    }
    const next = moved(e.key, index, items.length)
    if (next === null) return
    e.preventDefault()
    setStop(next)
    svg.current?.querySelectorAll<SVGGElement>('[role="button"]')[next]?.focus()
  }

  return (
    <div className="flex flex-col gap-2">
      <svg ref={svg} viewBox={`0 0 ${VIEW.width} ${drawn.height}`} role="group" className="block w-full rounded-md border bg-background" aria-label={profile && drawn.target ? `Profile, ${q?.label ?? ''} from the entry to ${drawn.target.label}` : `Plan, ${q?.label ?? ''}`}>
        {items.map((item, i) => (
          <g
            key={item.key}
            role="button"
            tabIndex={i === current ? 0 : -1}
            aria-label={item.title}
            aria-pressed={item.id === selected}
            className="cursor-pointer outline-none"
            onClick={() => {
              setStop(i)
              onPick(item.id, target)
            }}
            onFocus={() => {
              setStop(i)
              setFocused(item.key)
            }}
            onBlur={() => setFocused(null)}
            onKeyDown={(e) => keyDown(e, i, item.id)}
          >
            <title>{item.title}</title>
            {item.id === selected && <g className="stroke-primary/40">{item.halo}</g>}
            {item.key === focused && <g className="stroke-ring" strokeDasharray="3 3">{item.halo}</g>}
            {item.shape}
          </g>
        ))}
        <g aria-hidden="true">
          {labels.map((l) => (
            <g key={l.key} className="cursor-pointer" onClick={() => onPick(l.id, target)}>
              {l.leader && <path d={`M${l.leader.x} ${l.leader.y}L${l.x} ${l.y}`} className="stroke-muted-foreground" strokeWidth={1} />}
              <rect x={l.x - l.w / 2} y={l.y - l.h / 2} width={l.w} height={l.h} rx={4} className="fill-background stroke-border" strokeWidth={l.key.startsWith('mark') ? 0 : 1} />
              <text x={l.x} y={l.y + 4} textAnchor="middle" fontSize={12} fontWeight={l.strong ? 700 : 500} className="fill-foreground font-mono">
                {l.text}
              </text>
            </g>
          ))}
        </g>
      </svg>
      <p className="min-h-4 font-medium" data-testid="form-route-reading">
        {reading?.title ?? (picked.length > 0 ? picked.map((i) => i.title).join(' · ') : 'Pick a pipe or symbol, or use the arrow keys, to read it.')}
      </p>
      <p className="text-muted-foreground">
        {q && `${q.label}, ${UNITS[q.unit].symbol}: ${valueText(Math.min(...values), q.places)} to ${valueText(Math.max(...values), q.places)}. `}
        Entry: {route.marks.find((m) => m.kind === 'entry')?.note}. {names.length > 1 ? `Governing outlets: ${names.slice(0, 6).join(' and ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''} (tied). ` : names.length === 1 ? `Governing outlet: ${names[0]}. ` : ''}
        Thick pipes are on a governing path.
        {drawn.target && drawn.edges[0] && ` Entry to ${drawn.target.label}: ${lengthText(drawn.distanceMm, route.units)} along the pipe, elevation ${lengthText(drawn.edges[0].section.from.z, route.units)} to ${lengthText(drawn.edges.at(-1)?.section.to.z ?? 0, route.units)}.`}
        {profile && Math.abs(drawn.heightScale - 1) > 0.05 && ` Heights are drawn at ${drawn.heightScale.toFixed(1)} times the scale of lengths.`}
        {drawn.edges.some((e) => e.vertical) && ' A dashed ring is a vertical pipe; its arrow points the way the water goes.'}
        {hidden > 0 && ` ${hidden} label${hidden === 1 ? '' : 's'} left out for room: pick the pipe or symbol to read it.`}
      </p>
    </div>
  )
})
