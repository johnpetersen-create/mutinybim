import { useState, type PointerEvent } from 'react'
import { localBounds, resolveGeometry, type PartTypeDefinition as Definition } from '@permitzip/bim-kernel'
import { axes, measure, type Axis } from './catalog-dimensions'
import { snapCatalogAxis } from './catalog-snap'
import { resizeCatalog } from './catalog-resize'

type Point = [number, number, number]
type Side = -1 | 1
export type Projection = (point: Point) => [number, number]
type Drag = { axis: Axis; side: Side; x: number; y: number; growth: number; snap: string; id: number }
interface Props {
  def: Definition
  index: number
  width?: number
  height?: number
  project: Projection
  snapMm: number
  update: (patch: Partial<Definition>) => void
  onDimension: (axis: Axis) => void
}

export function CatalogGrips({ def, index, project, snapMm, update, onDimension, width = 1080, height = 720 }: Props) {
  const [drag, setDrag] = useState<Drag | null>(null)
  const body = resolveGeometry(def)
  if (!body[index]) return null
  const { min, max } = localBounds([body[index]])
  const center = axes.map(i => (min[i]+max[i])/2) as Point
  const [cx, cy] = project(center)
  const vector = (axis: Axis, side: Side) => {
    const p: Point = [...center]
    p[axis] += side
    const [x,y] = project(p)
    return { dx: x-cx, dy: y-cy }
  }
  function move(e: PointerEvent<SVGSVGElement>, d: Drag) {
    const { axis, side } = d
    const { dx,dy } = vector(axis, side)
    const px = e.currentTarget.getBoundingClientRect().width / width
    const len = Math.hypot(dx,dy)
    const distance = ((e.clientX-d.x)*dx + (e.clientY-d.y)*dy) / len / px
    if (Math.hypot(e.clientX-d.x, e.clientY-d.y) < 3) return { ...d, growth: 0, snap: '' }
    const span = max[axis]-min[axis]
    let growth = distance/len
    let snap = ''
    if (snapMm && !e.altKey) {
      const result = snapCatalogAxis({solids:body.map(b => localBounds([b])),ports:[]},
        {kind:'solid',index}, axis, side, side*growth, len*px, snapMm)
      growth = side * result.by
      snap = result.guide?.label ?? ''
    }
    return { ...d, growth: Math.max(0.1-span, +growth.toFixed(3)), snap }
  }
  const preview = drag && drag.growth ? { ...def, ...resizeCatalog(def, index, drag.axis, drag.side, drag.growth) } : def
  const current = drag ? measure(preview, index, drag.axis) : null
  const bounds = current ?? { min, max }
  const corners = Array.from({ length: 8 }, (_,n) => project(axes.map(i => (n & (1<<i)) ? bounds.max[i] : bounds.min[i]) as Point))
  return <svg viewBox={"0 0 "+width+" "+height} className="pointer-events-none absolute inset-0 z-10 size-full overflow-visible select-none"
    onPointerMove={e => { if (drag?.id === e.pointerId) setDrag(move(e, drag)) }}
    onPointerCancel={() => setDrag(null)}
    onPointerUp={e => {
      if (drag?.id !== e.pointerId) return
      const next = move(e, drag)
      setDrag(null)
      if (Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<3) onDimension(drag.axis)
      else if (next.growth) update(resizeCatalog(def,index,drag.axis,drag.side,next.growth))
    }}>
    {corners.map(([x,y],n) => axes.map(i => {
      if (n & (1<<i)) return null
      const far = corners[n | (1<<i)]
      if (!far) return null
      const [x2,y2] = far
      return <line key={n+'-'+i} x1={x} y1={y} x2={x2} y2={y2} stroke={drag ? '#0d9488' : '#2463c8'} strokeDasharray={drag ? undefined : '5 4'} strokeWidth={drag ? 2.5 : 1.5} />
    }))}
    {axes.map(axis => ([-1,1] as const).map(side => {
      const { dx,dy } = vector(axis,side)
      const face = axes.map(i => i === axis ? side === 1 ? bounds.max[i] : bounds.min[i] : (bounds.min[i]+bounds.max[i])/2) as Point
      const [x,y] = project(face)
      if (Math.hypot(dx,dy) < 0.06*Math.max(...axes.map(i => { const v = vector(i,side); return Math.hypot(v.dx,v.dy) }))) return null
      const extra = Math.max(0, 44 - Math.hypot(x-cx,y-cy)) / Math.hypot(dx,dy)
      const gx = x+extra*dx, gy = y+extra*dy
      const active = drag?.axis === axis && side === drag.side
      const label = measure(def,index,axis).label
      const name = label+' · '+(side === 1 ? 'positive ' : 'negative ')+'XYZ'[axis]
      return <g key={name}>
        <line x1={x} y1={y} x2={gx} y2={gy} stroke="#2563eb" strokeWidth={2} />
        <g role="button" aria-label={'Resize '+name} tabIndex={0} data-testid={'grip-'+axis+'-'+side}
          className="pointer-events-auto cursor-grab touch-none outline-none active:cursor-grabbing [&:focus-visible_rect]:fill-teal-500 [&:hover_rect]:fill-teal-500"
          transform={'translate('+gx+','+gy+') rotate('+Math.atan2(dy,dx)*180/Math.PI+')'}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onDimension(axis) } }}
          onPointerDown={e => {
            if (e.button !== 0 || drag) return
            e.preventDefault()
            e.currentTarget.ownerSVGElement?.setPointerCapture(e.pointerId)
            setDrag({ axis, side, x:e.clientX, y:e.clientY, growth:0, snap:'', id:e.pointerId })
          }}>
          <title>Drag to stretch or click to edit {label.toLowerCase()}</title>
          <circle r={21} fill="transparent" />
          <rect x={-13} y={-11} width={26} height={22} rx={7} fill={active ? '#0d9488' : '#1558c5'} stroke="white" strokeWidth={2.5} />
          <path d="M-3 -4 L-7 0 L-3 4 M3 -4 L7 0 L3 4" fill="none" stroke="white" strokeWidth={2} />
        </g>
      </g>
    }))}
    {current && <g transform={'translate('+Math.max(140,Math.min(cx,width-140))+','+Math.max(24,Math.min(cy,height-30))+')'}>
      <rect x={-138} y={-22} width={276} height={44} rx={10} fill="#102739" />
      <text textAnchor="middle" y={7} fontSize={20} fill="white">{current.label} {+current.mm.toFixed(2)} mm · {drag?.snap || 'Free'}</text>
    </g>}
  </svg>
}
