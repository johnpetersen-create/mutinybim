'use client'

import { useState } from 'react'
import { CircleDashed, Ellipsis, FlipHorizontal2, Link2 } from 'lucide-react'
import {
  allPlanes, isSolidProgramModel, PLANE_AXES, resolveDim, resolvePartModel,
  type Dim, type PartFeature2, type PartModel2, type PartModel3, type PartTypeDefinition, type PlaneAxis,
} from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { parseDim } from './DimField'
import { freshId, MM_PER_IN } from './draft'

type Repeat = Extract<PartFeature2, { kind: 'pattern' | 'mirror' }>
type Program = PartModel2 | PartModel3
interface Props {
  def: PartTypeDefinition
  change: (d: PartTypeDefinition) => void
  tool: Repeat['kind']
  index?: number
  sourceId?: string
  unit?: 'in' | 'mm'
}

const rounded = (n: number) => +n.toFixed(4)
const selectClass = 'h-8 w-full min-w-0 rounded-md border bg-background px-2 text-xs'
const segment = 'flex-1 text-xs aria-pressed:bg-background aria-pressed:shadow-sm'

export function RepeatTools(props: Props) {
  const { def, index, tool, unit = 'in' } = props
  const model = def.model
  if (!model || !isSolidProgramModel(model) || !model.features.length) {
    return <p className="text-xs text-muted-foreground">Add a solid before using this tool.</p>
  }
  const feature = index === undefined ? undefined : model.features[index]
  const saved = feature?.kind === 'pattern' || feature?.kind === 'mirror' ? feature : undefined
  if (index !== undefined && saved?.kind !== tool) return <p role="alert">Select a {tool} to edit.</p>
  return <RepeatPanel {...props} model={model} saved={saved}
    key={JSON.stringify([model.id, tool, unit, saved ?? model.features.length])} />
}

function RepeatPanel({ def, change, model, saved, tool, index, sourceId, unit = 'in' }: Props & {
  model: Program; saved: Repeat | undefined
}) {
  const sources = model.features.slice(0, index)
  const planes = allPlanes(model)
  const pattern = saved?.kind === 'pattern' ? saved.arrangement : undefined
  const circle = pattern?.kind === 'circular' ? pattern : undefined
  const factor = unit === 'in' ? MM_PER_IN : 1
  const params = [...def.typeParams, ...def.instanceParams]
  const defaultName = tool === 'mirror' ? 'Mirror' : 'Pattern'
  const [name, setName] = useState(() => saved?.name ?? (sources.some(f => f.name === defaultName)
    ? freshId(defaultName + ' ', sources.map(f => f.name)) : defaultName))
  const [chosen, setChosen] = useState(() => {
    const first = sources.find(s => s.id === sourceId) ?? sources.at(-1)
    return saved?.features ?? (first ? [first.id] : [])
  })
  const [plane, setPlane] = useState(saved?.kind === 'mirror' ? saved.plane : 'center_lr')
  const [circular, setCircular] = useState(!!circle)
  const [axis, setAxis] = useState<PlaneAxis>(pattern?.axis ?? 'x')
  const [inputs, setInputs] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const bodyFor = (id: string) => model.schema === 3 ? model.bodies.find(b => b.features.includes(id)) : undefined
  const firstBody = chosen.length ? bodyFor(chosen[0]!) : undefined
  const body = saved ? bodyFor(saved.id) : chosen.every(id => bodyFor(id) === firstBody) ? firstBody : undefined
  const mirror = tool === 'mirror'
  const custom = mirror && plane === '+'
  const selectedPlane = planes.find(p => p.id === plane)
  const text = (d: Dim, divisor: number) => {
    if (typeof d === 'number') return String(rounded(d / divisor))
    if ('formula' in d) return d.formula
    return (d.scale != null && d.scale !== 1 ? d.scale + ' * ' : '') + d.param + (d.add ? ' + ' + d.add : '')
  }
  let problem = ''
  const read = (label: string, initial: Dim, kind: 'length' | 'angle' | 'number') => {
    const divisor = kind === 'length' ? factor : 1
    const original = text(initial, divisor)
    const value = inputs[label] ?? original
    let dim = initial
    let numeric = 0
    let invalid = false
    const options = params.filter(p => p.kind === kind)
    try {
      if (value !== original) {
        const parsed = parseDim(value, params, divisor === 1 ? 'deg' : 'in')
        if ('error' in parsed) throw new Error(parsed.error)
        dim = parsed.dim
        if (typeof dim !== 'number' && 'param' in dim && !options.some(p => p.name === value.trim())) {
          throw new Error('Choose a ' + kind + ' parameter.')
        }
      }
      numeric = resolveDim(def, {}, dim)
      if (!Number.isFinite(numeric)) throw new Error('Enter a finite value.')
    } catch (err) {
      invalid = true
      problem ||= label + ' — ' + (err instanceof Error ? err.message : 'Check the value.')
    }
    const set = (next: string) => { setInputs({ ...inputs, [label]: next }); setError('') }
    const unitLabel = kind === 'length' ? unit : kind === 'angle' ? '°' : ''
    const linked = options.find(p => p.name === value)
    const field = <div key={label} className="min-w-0 space-y-1">
      <div className="flex items-center justify-between gap-1">
        <span className="font-medium">{label} {unitLabel}</span>
        {typeof dim !== 'number' && !invalid && <span className="text-muted-foreground">{rounded(numeric / divisor)} {unitLabel}</span>}
      </div>
      <div className="flex min-w-0 items-center gap-1">
        <Input className="h-8 min-w-0 flex-1 px-2 text-xs tabular-nums" value={value} aria-label={label}
          aria-invalid={invalid} maxLength={400} onChange={e => set(e.target.value)} />
        {!!options.length && <span className="relative flex size-8 shrink-0 items-center justify-center rounded-md border hover:bg-muted focus-within:ring-2 focus-within:ring-ring"
          title={linked ? 'Linked to ' + linked.label : 'Link to a parameter'}>
          <Link2 className={'size-4 ' + (linked ? 'text-(--mutiny-selection)' : 'text-muted-foreground')} />
          <select aria-label={'Link ' + label + ' to parameter'} className="absolute inset-0 size-full cursor-pointer opacity-0"
            value={linked?.name ?? ''} onChange={e => set(e.target.value || String(rounded(numeric / divisor)))}>
            <option value="" disabled={!linked}>{linked ? 'Unlink and keep value' : 'Use a parameter'}</option>
            {options.map(p => <option key={p.name} value={p.name}>{p.label}</option>)}
          </select>
        </span>}
      </div>
    </div>
    return { dim, numeric, field }
  }

  const count = !mirror && read('Total items', pattern?.count ?? 4, 'number')
  const step = mirror ? null : circular ? read('Total angle', circle?.angle ?? 360, 'angle') :
    read('Spacing', pattern?.kind === 'linear' ? pattern.spacing : unit === 'in' ? 6 * MM_PER_IN : 150, 'length')
  const center = { x: readCenter('x'), y: readCenter('y'), z: readCenter('z') }
  function readCenter(key: PlaneAxis) {
    return !mirror && circular && key !== axis ? read('Center ' + key.toUpperCase(), circle?.center[key] ?? 0, 'length') : null
  }
  const offset = custom ? read('Plane offset', 0, 'length') : null
  const total = count ? count.numeric : 2
  const amount = step?.numeric ?? 0
  if (!name.trim()) problem ||= 'Give this feature a name.'
  if (!chosen.length || chosen.length > 200) problem ||= 'Select between 1 and 200 earlier features.'
  if (!saved && model.features.length >= 400) problem ||= 'This part already has 400 features.'
  if (custom && model.referencePlanes.length >= 100) problem ||= 'Choose an existing plane. This part already has 100 planes.'
  if (mirror && !custom && !selectedPlane) problem ||= 'Select a reference plane.'
  if (!Number.isInteger(total) || total < 2 || total > 200) problem ||= 'Enter a whole number from 2 to 200, including the original.'
  if (!mirror && !amount) problem ||= circular ? 'Enter a nonzero angle.' : 'Enter a nonzero spacing. Use a negative value to reverse direction.'
  const full = Math.abs(Math.abs(amount) - 360) < 1e-6
  const turn = amount / (full ? total : total - 1)
  const submit = () => {
    if (problem) return
    const used = [...planes, ...model.features, ...model.profiles, ...model.sketches].map(f => f.id)
    const id = saved?.id ?? freshId(tool, used)
    const common = { id, name: name.trim(), features: chosen }
    const ref = offset && { id: freshId('plane', used), name: name.trim().slice(0, 74) + ' plane', axis, offset: offset.dim }
    let next: Repeat
    if (count && step) {
      const coord = (key: PlaneAxis) => center[key]?.dim ?? circle?.center[key] ?? 0
      next = { ...common, kind: 'pattern', arrangement: circular
        ? { kind: 'circular', axis, count: count.dim, angle: step.dim, center: { x: coord('x'), y: coord('y'), z: coord('z') } }
        : { kind: 'linear', axis, count: count.dim, spacing: step.dim } }
    } else next = { ...common, kind: 'mirror', plane: ref?.id ?? plane }
    const features = model.features.slice()
    features[index ?? features.length] = next
    const updated: Program = { ...model, features, referencePlanes: ref ? [...model.referencePlanes, ref] : model.referencePlanes }
    // A new repeat of a moving feature rides on the same body. Never move
    // existing repeats between bodies when editing their sources.
    if (updated.schema === 3 && body && !saved) {
      updated.bodies = updated.bodies.map(b => b === body ? { ...b, features: [...b.features, id] } : b)
    }
    const issue = resolvePartModel(updated, d => resolveDim(def, {}, d)).issues[0]
    if (issue) { setError(issue.message); return }
    change({ ...def, model: updated })
  }
  return <section className="min-w-0 space-y-3 text-xs" onKeyDown={e => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.type === 'text') {
      e.preventDefault()
      e.stopPropagation()
      submit()
    }
  }}>
    <Input aria-label="Feature name" value={name} maxLength={80} onChange={e => { setName(e.target.value); setError('') }} />
    <div className="space-y-1">
      <div className="flex justify-between font-medium"><span>Source features</span><span>{chosen.length} selected</span></div>
      <div className="max-h-32 overflow-y-auto rounded-md border">
        {sources.map(f => <label key={f.id} className="flex cursor-pointer items-center gap-2 px-2 py-2 hover:bg-muted has-checked:bg-(--mutiny-accent-subtle)">
          <input type="checkbox" className="size-4 shrink-0 accent-(--mutiny-selection)" aria-label={f.name} checked={chosen.includes(f.id)}
            onChange={e => {
              // Preserve operation order when a solid and its cuts are selected together.
              setChosen(e.target.checked ? sources.filter(s => s.id === f.id || chosen.includes(s.id)).map(s => s.id)
                : chosen.filter(id => id !== f.id))
              setError('')
            }} />
          <span className="min-w-0 flex-1 truncate" title={f.name}>{f.name}</span>
          <span className="text-muted-foreground">{'operation' in f ? f.operation : f.kind}</span>
        </label>)}
      </div>
      {model.schema === 3 && <p className="text-muted-foreground">Copies stay with {body?.name ?? 'the fixed body'}.</p>}
    </div>
    {mirror ? <label className="block space-y-1 font-medium">
      <span>Mirror plane</span>
      <select aria-label="Mirror plane" value={plane} className={selectClass} onChange={e => { setPlane(e.target.value); setError('') }}>
        {planes.map(p => <option key={p.id} value={p.id}>{p.name} · {p.axis.toUpperCase()} = {text(p.offset, factor)} {unit}</option>)}
        <option value="+">+ New offset plane</option>
      </select>
    </label> : <div className="flex rounded-lg bg-muted p-1">
      {[false, true].map(ring => <Button type="button" key={String(ring)} size="sm" variant="ghost" className={segment} aria-pressed={circular === ring}
        onClick={() => { if (ring !== circular) { setCircular(ring); setAxis(ring ? circle?.axis ?? 'z' : pattern?.axis ?? 'x'); setError('') } }}>
        {ring ? <CircleDashed /> : <Ellipsis />}{ring ? 'Circular' : 'Linear'}
      </Button>)}
    </div>}
    {(!mirror || custom) && <div className="flex items-center justify-between gap-2">
      <span className="font-medium">{mirror ? 'Plane normal' : circular ? 'Rotate around' : 'Repeat along'}</span>
      <div className="flex flex-1 rounded-lg bg-muted p-1">
        {PLANE_AXES.map(a => <Button type="button" size="xs" variant="ghost" key={a} className={segment} aria-pressed={axis === a}
          onClick={() => { setAxis(a); setError('') }}>{a.toUpperCase()}</Button>)}
      </div>
    </div>}
    {offset?.field}
    {count && step && <div className="grid grid-cols-2 gap-2">
      {count.field}{step.field}
      {PLANE_AXES.map(key => center[key]?.field)}
    </div>}
    {!mirror && <p className="text-muted-foreground">Count includes the original. {circular ? '360° makes a full circle.' : 'Negative spacing reverses direction.'}</p>}
    {(!mirror || custom) && <p className="text-muted-foreground">Enter values or formulas. {params.length > 0 && 'Use the link icon to follow a parameter.'}</p>}
    {problem || error ? <p role="alert" className="break-words text-destructive">{problem || error}</p> :
      <div className="flex items-center gap-2 rounded-md bg-muted px-2 py-1.5 tabular-nums" aria-live="polite">
        {mirror ? <FlipHorizontal2 className="size-5" /> : <Diagram count={total} turn={circular ? turn : undefined} backwards={amount < 0} />}
        <div>{total - 1} {total === 2 ? 'copy' : 'copies'} of {chosen.length} {chosen.length === 1 ? 'feature' : 'features'}
          {!mirror && <div className="text-muted-foreground">{circular ? rounded(turn) + '° apart' : rounded(Math.abs(amount) * (total - 1) / factor) + ' ' + unit + ' first to last'}</div>}
        </div>
      </div>}
    <Button type="button" className="w-full" onClick={submit} disabled={!!problem}>
      {saved ? 'Apply changes' : 'Create ' + tool}
    </Button>
  </section>
}

function Diagram({ count, turn, backwards }: { count: number; turn?: number; backwards: boolean }) {
  const n = Math.min(count, 24)
  return <svg aria-hidden="true" width={76} height={48} viewBox="0 0 76 48" className="shrink-0">
    {turn === undefined ? <path d="M6 24H70" stroke="currentColor" opacity={0.4} /> :
      <circle cx={38} cy={24} r={18} stroke="currentColor" opacity={0.4} fill="none" />}
    {Array.from({ length: n }, (_, i) => {
      const t = i / (n - 1)
      const a = (turn ?? 0) * (count - 1) * t * Math.PI / 180
      const x = turn === undefined ? 6 + 64 * (backwards ? 1 - t : t) : 38 + 18 * Math.cos(a)
      const y = turn === undefined ? 24 : 24 - 18 * Math.sin(a)
      return <circle key={i} cx={x} cy={y} r={i ? Math.min(3.5, 30 / n) : 4} fill={i ? 'currentColor' : 'var(--mutiny-selection)'} />
    })}
  </svg>
}
