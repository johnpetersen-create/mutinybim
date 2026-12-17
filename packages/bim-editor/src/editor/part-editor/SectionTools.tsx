'use client'

import { useState } from 'react'
import { Link2, Plus, X } from 'lucide-react'
import { allMaterials, isSolidProgramModel, resolveDim, type Dim, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { MM_PER_IN } from './draft'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { applySections, outlineEdges, profilePlane, sectionDraft, sweepSketch, type SectionDraft, type SectionTool, type Segment } from './section-model'

interface Props {
  def: PartTypeDefinition
  change: (def: PartTypeDefinition) => void
  tool: SectionTool
  index?: number
  unit?: 'in' | 'mm'
}
const pick = 'h-8 min-w-0 w-full rounded-md border bg-background px-1 text-xs'
const input = 'h-8 min-w-0 px-2 text-xs tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none'

function Size({ def, label, value, edit, factor }: { factor: number, def: PartTypeDefinition, label: string, value: Dim, edit: (d: Dim) => void }) {
  const options = [...def.typeParams, ...def.instanceParams].filter(p => p.kind === 'length')
  const linked = typeof value !== 'number'
  const param = linked && 'param' in value ? value.param : ''
  const mm = resolveDim(def, {}, value)
  return <div className="min-w-0 space-y-1">
    <span className="block truncate text-muted-foreground">{label}</span>
    <div className="flex items-center gap-1">
      <Input type="number" step="any" className={input} aria-label={label} value={Number.isFinite(mm) ? +(mm / factor).toFixed(4) : ''}
        onChange={e => edit(e.currentTarget.valueAsNumber * factor)} />
      {(options.length > 0 || linked) && <span title={linked ? 'Linked to ' + (param || 'formula') : 'Link to parameter'}
        className={'relative grid size-8 shrink-0 place-items-center rounded-md border focus-within:ring-2 ' + (linked ? 'bg-primary text-primary-foreground' : '')}>
        <Link2 className="size-3.5" />
        <select aria-label={'Link ' + label} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" value={param}
          onChange={e => edit(e.target.value ? { param: e.target.value } : mm)}>
          <option value="">Fixed size</option>
          {options.map(p => <option key={p.name} value={p.name}>{p.label}</option>)}
        </select>
      </span>}
    </div>
    {linked && <span className="block truncate">{options.find(p => p.name === param)?.label ?? 'Formula'}</span>}
  </div>
}

// Draw the very same path the feature will use. Sample arc points to fit
// the whole turn, including the outermost point of a half-circle.
function RoutePreview({ d, def }: { d: SectionDraft, def: PartTypeDefinition }) {
  if (!d.segments.some(s => s.turn !== 'straight')) return null
  const shape = d.sections[0]!.shape
  const axis = shape.startsWith('profile:') ? profilePlane(def, shape.slice(8))?.axis ?? d.axis : d.axis
  let route
  try { route = sweepSketch('preview', 'Preview', d.segments, axis, 0) }
  catch { return null }
  const points = new Map(route.points.map(p => [p.id, p]))
  const samples = [points.get('p0')!]
  for (const [i, s] of d.segments.entries()) {
    if (s.turn !== 'straight') {
      const a = points.get('p' + i)!, c = points.get('c' + i)!
      const angle = Math.atan2(a.v - c.v, a.u - c.u)
      for (let n = 1; n < 24; n++) {
        const theta = angle + (s.turn === 'left' ? 1 : -1) * s.angle * Math.PI / 180 * n / 24
        samples.push({ id: '', u: c.u + s.length * Math.cos(theta), v: c.v + s.length * Math.sin(theta) })
      }
    }
    samples.push(points.get('p' + (i + 1))!)
  }
  const xs = samples.map(p => p.u), ys = samples.map(p => p.v)
  const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys)
  const scale = Math.min(212 / w, 58 / h)
  if (!Number.isFinite(scale)) return null
  const cx = Math.min(...xs) + w / 2, cy = Math.min(...ys) + h / 2
  const xy = samples.map(p => ({ id: p.id, x: 120 + (p.u - cx) * scale, y: 38 - (p.v - cy) * scale }))
  return <svg viewBox="0 0 240 76" role="img" aria-label="Sweep path from solid dot to open circle" className="h-20 w-full rounded-md bg-muted">
    <polyline points={xy.map(p => p.x + ',' + p.y).join(' ')} stroke="currentColor" fill="none" strokeLinejoin="round" strokeWidth="2" />
    {xy.filter(p => p.id).map((p, i) => <circle key={p.id} cx={p.x} cy={p.y} r={i === 0 || i === d.segments.length ? 4 : 2}
      stroke="currentColor" strokeWidth="2" fill={i === d.segments.length ? 'var(--mutiny-panel,Canvas)' : 'currentColor'} />)}
  </svg>
}

export function SectionTools(props: Props) {
  const { def, index, tool } = props
  if (!def.model || !isSolidProgramModel(def.model)) return null
  if (index !== undefined && def.model.features[index]?.kind !== (tool === 'sweep' ? 'sweep' : 'loft')) {
    return <p role="alert">Select a {tool} to edit.</p>
  }
  return <SectionPanel key={tool + '-' + index} {...props} />
}

function SectionPanel({ def, change, tool, index, unit = 'mm' }: Props) {
  const factor = unit === 'in' ? MM_PER_IN : 1
  const [d, set] = useState(() => sectionDraft(def, tool, index))
  const [error, warn] = useState('')
  const m = def.model
  if (!m || !isSolidProgramModel(m)) return null
  const materials = allMaterials()
  const sweep = tool === 'sweep'
  const patch = (partial: Partial<SectionDraft>) => { warn(''); set({ ...d, ...partial }) }
  const submit = () => {
    try { change(applySections(def, d, index)) }
    catch (e) { warn(e instanceof Error ? e.message : 'Check your sections.') }
  }
  const addSegment = (turn: Segment['turn']) => patch({ segments: [...d.segments, { turn, length: turn === 'straight' ? 300 : 200, angle: 90 }] })
  const outlines = m.sketches.filter(s => !m.profiles.some(p => p.sketch === s.id) && !m.symbols.some(v => v.sketch === s.id) && outlineEdges(s).length)
  const paths = m.sketches.filter(s => s.id === d.path || s.entities.some(e => e.kind === 'arc' || (e.kind === 'line' && !e.construction)))
  return <section className="min-w-0 space-y-3 text-xs">
    <div className="flex items-center justify-between">
      <h3 className="text-sm font-semibold">{index == null ? 'New' : 'Edit'} {tool}</h3>
      <span className="text-muted-foreground">Sizes in {unit}</span>
    </div>
    <p className="leading-relaxed text-muted-foreground">{sweep
      ? 'Carry one shape along a path. Add bends to turn the path.'
      : 'Connect shapes in order. Offset measures from the part origin along the selected axis.'}</p>
    <div className="grid grid-cols-2 gap-2">
      <label>Feature name<Input className={input + ' mt-1'} value={d.name} maxLength={80} onChange={e => patch({ name: e.target.value })} /></label>
      <label>Direction<select disabled={d.sections.every(s => s.shape.includes(':'))} className={pick + ' mt-1'} value={d.axis} onChange={e => patch({ axis: e.target.value as SectionDraft['axis'] })}>
        <option value="x">Right (X)</option><option value="y">Back (Y)</option><option value="z">Up (Z)</option>
      </select></label>
    </div>
    {d.sections.map((s, i) => {
      const label = sweep ? 'Shape' : 'Section ' + (i + 1)
      const update = (partial: Partial<typeof s>) => patch({ sections: d.sections.map((x, j) => j === i ? { ...s, ...partial } : x) })
      const size = (key: 'width' | 'height' | 'at', name: string) =>
        <Size factor={factor} def={def} label={name} value={s[key]} edit={v => update({ [key]: v })} />
      return <fieldset key={i} aria-label={label} className="min-w-0 space-y-2 rounded-lg border p-2">
        <div className="flex items-center gap-2">
          <span className="shrink-0 font-semibold">{label}</span>
          <select aria-label={label + ' profile'} className={pick} value={s.shape} onChange={e => update({ shape: e.target.value })}>
            <option value="rect">Rectangle</option><option value="round">Round</option>
            {!!outlines.length && <optgroup label="Sketch outlines">
              {outlines.map(sketch => <option key={sketch.id} value={'sketch:' + sketch.id}>{sketch.name}</option>)}
            </optgroup>}
            {!!m.profiles.length && <optgroup label="Existing profiles">
              {m.profiles.filter(p => sweep || !p.holes?.length).map(p => <option key={p.id} value={'profile:' + p.id}>{p.name}</option>)}
            </optgroup>}
          </select>
          {d.sections.length > 2 && <Button variant="ghost" size="icon-xs" aria-label={'Remove section ' + (i + 1)} onClick={() => patch({ sections: d.sections.filter((_, j) => i !== j) })}><X /></Button>}
        </div>
        {s.shape.includes(':') ? <p className="text-muted-foreground">Uses the sketch’s shape and plane.</p>
          : <div className="grid grid-cols-2 gap-2">
            {size('width', s.shape === 'round' ? 'Diameter' : 'Width')}
            {s.shape === 'rect' && size('height', 'Height')}
            {!sweep && size('at', 'Offset')}
          </div>}
      </fieldset>
    })}
    {!sweep && <Button size="sm" variant="outline" className="w-full" disabled={d.sections.length >= 20}
      onClick={() => {
        const last = d.sections[d.sections.length - 1]!
        patch({ sections: [...d.sections, { ...last, shape: last.shape === 'round' ? 'round' : 'rect', at: resolveDim(def, {}, last.at) + 300 }] })
      }}><Plus />Add section</Button>}
    {sweep && <div className="space-y-2">
      <div className="flex items-center gap-2"><h4 className="font-semibold">Path</h4>
        {!!paths.length && <select className={pick} aria-label="Sweep path" value={d.path} onChange={e => patch({ path: e.target.value })}>
          <option value="">Build a path</option>
          {paths.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>}
      </div>
      {d.path ? <p className="text-muted-foreground">The path must start perpendicular to the section.</p> : <>
        <RoutePreview d={d} def={def} />
        {d.segments.map((s, i) => {
          const update = (partial: Partial<Segment>) => patch({ segments: d.segments.map((x, j) => j === i ? { ...s, ...partial } : x) })
          return <div key={i} className="flex min-w-0 items-end gap-1.5">
            <label className="w-24 shrink-0">Step {i + 1}
              <select className={pick + ' mt-1'} value={s.turn} onChange={e => update({ turn: e.target.value as Segment['turn'] })}>
                <option value="straight">Straight</option><option value="left">Bend left</option><option value="right">Bend right</option>
              </select>
            </label>
            <label className="min-w-0 flex-1">{s.turn === 'straight' ? 'Length' : 'Radius'}
              <Input className={input + ' mt-1'} type="number" step="any" value={Number.isFinite(s.length) ? +(s.length / factor).toFixed(4) : ''} onChange={e => update({ length: e.currentTarget.valueAsNumber * factor })} /></label>
            {s.turn !== 'straight' && <label className="min-w-0 flex-1">Angle °
              <Input className={input + ' mt-1'} type="number" step="any" value={Number.isFinite(s.angle) ? s.angle : ''} onChange={e => update({ angle: e.currentTarget.valueAsNumber })} /></label>}
            {d.segments.length > 1 && <Button size="icon-sm" variant="ghost" aria-label={'Remove step ' + (i + 1)} onClick={() => patch({ segments: d.segments.filter((_, j) => j !== i) })}><X /></Button>}
          </div>
        })}
        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" size="sm" onClick={() => addSegment('straight')}><Plus />Straight</Button>
          <Button variant="outline" size="sm" onClick={() => addSegment('left')}><Plus />Bend</Button>
        </div>
      </>}
    </div>}
    <div className="grid grid-cols-2 gap-2">
      <label>Operation<select className={pick + ' mt-1'} value={d.operation} onChange={e => patch({ operation: e.target.value as SectionDraft['operation'] })}>
        <option value="join">Add solid</option><option value="cut">Cut void</option><option value="intersect">Intersect</option>
      </select></label>
      <label>Material<select className={pick + ' mt-1'} value={d.material} onChange={e => patch({ material: e.target.value })}>
        <option value="">Default</option>
        {d.material && !materials.some(v => v.id === d.material) && <option value={d.material}>{d.material}</option>}
        {materials.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
      </select></label>
    </div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <Button className="w-full" onClick={submit}>{index == null ? 'Add ' + tool : 'Apply changes'}</Button>
  </section>
}
