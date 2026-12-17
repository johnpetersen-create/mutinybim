'use client'

import { RATED_VOLTAGES_KEY } from '@permitzip/bim-pack-electrical'
import { ValueList } from './AssemblyFields'
import { useState } from 'react'
import { routeServiceChoices, takesIntake, type ParamDef, type PartConnector } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { FACE_FRAMES, type Face } from './draft'
import { parseDim } from './DimField'

type Vec = PartConnector['direction']
type Props = { connector: PartConnector; change: (next: PartConnector) => void; disabled?: boolean; compact?: boolean; params?: readonly ParamDef[] }
const input = 'mt-1 block h-8 w-full min-w-0 rounded-md border bg-background px-2 font-normal text-foreground tabular-nums'
const faces: Face[] = ['front', 'back', 'top', 'left', 'right', 'bottom']
const deg = Math.PI / 180
const clean = (n: number) => Math.abs(n) < 1e-12 ? 0 : n
const dot = (a: Vec, b: Vec) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2]
const cross = ([x,y,z]: Vec, [a,b,c]: Vec): Vec => [y*c-z*b, z*a-x*c, x*b-y*a]
const horizontal = (a: number): Vec => [clean(-Math.sin(a)), clean(Math.cos(a)), 0]

/** The width stays square to the connector, including at vertical inclinations. */
function orient(heading: number, tilt: number, roll: number) {
  const a = heading*deg, b = tilt*deg, r = roll*deg
  const direction: Vec = [clean(Math.cos(a)*Math.cos(b)), clean(Math.sin(a)*Math.cos(b)), clean(Math.sin(b))]
  const w = horizontal(a), h = cross(direction,w)
  const widthAxis = w.map((v,i) => clean(v*Math.cos(r) + h[i]!*Math.sin(r))) as Vec
  return { direction, widthAxis }
}

function angles(c: PartConnector) {
  const [x,y,z] = c.direction
  const a = Math.atan2(y,x)
  const tilt = Math.atan2(z,Math.hypot(x,y))/deg
  const w = horizontal(a)
  const axis = c.widthAxis ?? w
  const h = cross(orient(a/deg,tilt,0).direction,w)
  return { heading: a/deg, tilt, roll: Math.atan2(dot(h,axis),dot(w,axis))/deg }
}

function EditText({ label, value, save, disabled, maxLength }: {
  label: string; value: string; save: (next: string) => string | void; disabled?: boolean; maxLength?: number
}) {
  const [error, setError] = useState('')
  return <label className="block min-w-0">{label}
    <input key={value} aria-label={label} className={input} disabled={disabled} maxLength={maxLength}
      defaultValue={value} aria-invalid={!!error} onKeyDown={e => {
        if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.value = value; e.currentTarget.blur() }
        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
      }} onBlur={e => {
        const next = e.currentTarget.value.trim()
        const issue = next !== value ? save(next) : undefined
        setError(issue || '')
        if (!issue) e.currentTarget.value = value
      }} />
    {error && <span role="alert" className="text-destructive">{error}</span>}
  </label>
}

function VectorEditor({ c, apply }: { c: PartConnector; apply: (f: ReturnType<typeof orient>) => void }) {
  const [explicit, setExplicit] = useState(false)
  const [error, setError] = useState('')
  const [normal, setNormal] = useState(c.direction.map(String))
  const [width, setWidth] = useState((c.widthAxis ?? horizontal(Math.atan2(c.direction[1],c.direction[0]))).map(String))
  const vector = (name: string, values: string[], set: (s: string[]) => void) => <div>
    <p>{name}</p>
    <div className="grid grid-cols-3 gap-1">{['Forward', 'Left', 'Up'].map((axis,i) =>
      <label key={axis} className="text-muted-foreground">{axis}
        <input aria-label={name + ' ' + axis} className={input} value={values[i]} inputMode="decimal"
          onChange={e => set(values.map((v,k) => k === i ? e.target.value : v))}/>
      </label>)}</div>
  </div>
  const unit = (values: string[]): Vec | null => {
    const magnitude = Math.hypot(...values.map(Number))
    if (!magnitude || !Number.isFinite(magnitude) || values.some(v => !v.trim())) return null
    return values.map(v => Number(v)/magnitude) as Vec
  }
  function save() {
    const direction = unit(normal)
    if (!direction) return setError('Give the direction three numbers with at least one nonzero value.')
    const widthAxis = explicit ? unit(width) : horizontal(Math.atan2(direction[1],direction[0]))
    if (!widthAxis || Math.abs(dot(direction,widthAxis)) > 1e-8) return setError('The width must be perpendicular to the direction.')
    setError('')
    apply({direction,widthAxis})
  }
  return <div className="mt-2 space-y-2">
    {vector('Direction',normal,setNormal)}
    {c.shape === 'rect' && <label className="flex items-center gap-2">
      <input type="checkbox" checked={explicit} onChange={e => setExplicit(e.target.checked)} />Specify width axis
    </label>}
    {explicit ? vector('Width',width,setWidth) : c.shape === 'rect' && <p className="text-muted-foreground">The width will run horizontally.</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <Button size="sm" variant="outline" onClick={save}>Apply vectors</Button>
  </div>
}

export function ConnectionTools({ connector: c, change, disabled, compact, params = [] }: Props) {
  const { heading, tilt, roll } = angles(c)
  const rectangular = c.shape === 'rect'
  const volume = c.domain === 'duct' || c.domain === 'pipe'
  const services = volume ? routeServiceChoices(c.domain) : []
  const face = faces.find(f => dot(c.direction, FACE_FRAMES[f].direction) / Math.hypot(...c.direction) > 1 - 1e-10)
  const update = (patch: Partial<PartConnector>) => { if (!disabled) change({ ...c, ...patch }) }
  const frame = ({direction,widthAxis}: { direction: Vec; widthAxis: Vec }) => update({ direction, widthAxis: rectangular ? widthAxis : undefined })
  const angle = (label: string, value: number, set: (n: number) => void, limit = 360, locked = false) =>
    <EditText label={label} value={String(+value.toFixed(4))} disabled={locked} save={text => {
      const n = Number(text)
      if (!text || !Number.isFinite(n) || Math.abs(n) > limit) return 'Enter −' + limit + '° to ' + limit + '°.'
      return set(n)
    }} />
  const flow = c.flow
  const flowText = flow === undefined ? '' : typeof flow === 'number' ? String(flow) : 'formula' in flow ? flow.formula :
    flow.param + ((flow.scale ?? 1) !== 1 ? ' * ' + flow.scale : '') + (flow.add ? ' + ' + flow.add : '')
  const options = params.filter(p => p.kind === 'number')
  return <details className="w-full min-w-0 border-t pt-2 text-xs">
    <summary className="cursor-pointer py-1 font-medium">{compact ? 'Custom direction and inputs' : 'Direction and flow'} · {face ?? 'angled'}</summary>
    <fieldset disabled={disabled} className="mt-2 min-w-0 space-y-3">
      <ValueList connector reserved={c.domain === 'electrical' ? RATED_VOLTAGES_KEY : undefined} values={c.values} change={values => update({ values })} />
      {!compact && <><EditText label="Connector label" maxLength={80} value={c.label} save={label => {
        if (!label) return 'Give this connection a name.'
        return update({ label })
      }} />
      {volume && <label className="block">Connected system
        <select className={input} value={c.systemKind} onChange={e => {
          const systemKind = e.target.value
          update({ systemKind, intake: takesIntake({ ...c, systemKind }) ? c.intake : undefined })
        }}>
          {!services.some(s => s.kind === c.systemKind) && <option value={c.systemKind}>{c.systemKind.replaceAll('_',' ')}</option>}
          {services.map(s => <option value={s.kind} key={s.kind}>{s.label}</option>)}
        </select>
      </label>}</>}
      <div className="space-y-1.5">
        <p className="font-medium">Point outward</p>
        <div className="grid grid-cols-3 gap-1">
          {faces.map(f => <Button size="xs" key={f} variant={f === face ? 'default' : 'outline'}
            aria-pressed={f === face} onClick={() => frame(FACE_FRAMES[f])}>{f.charAt(0).toUpperCase() + f.slice(1)}</Button>)}
        </div>
        <p className="text-muted-foreground">Changes orientation only. Set the opening location above.</p>
        <div className="grid grid-cols-2 gap-2">
          {angle('Heading (°)',heading,n => frame(orient(n,tilt,roll)),360,Math.abs(tilt) === 90)}
          {angle('Tilt (°)',tilt,n => frame(orient(heading,n,roll)),90)}
        </div>
        <div className="grid grid-cols-3 gap-1">
          {[-45,0,45].map(n => <Button key={n} variant="outline" className="px-1" size="xs" onClick={() => frame(orient(heading,n,roll))}>
            {n === 0 ? 'Level' : n < 0 ? 'Down 45°' : 'Up 45°'}</Button>)}
        </div>
        <p className="text-muted-foreground">{Math.abs(tilt) === 90 ? "Choose a tilt to adjust the heading." : "Heading turns left from front. Positive tilt points up."}</p>
        {rectangular && <div className="flex items-end gap-2">
          {angle('Width rotation (°)',roll,n => frame(orient(heading,tilt,n)))}
          <Button size="sm" className="h-8" variant="outline" onClick={() => frame(orient(heading,tilt,roll+90))}>Rotate 90°</Button>
        </div>}
      </div>
      <details>
        <summary className="cursor-pointer font-medium">Exact vectors</summary>
        <VectorEditor key={c.direction.join() + '/' + c.widthAxis?.join()} c={c} apply={frame}/>
      </details>
      {!compact && <><div className="grid grid-cols-2 gap-2">
        <label>Flow direction
          <select className={input} value={c.flowDirection ?? ''} onChange={e => update({ flowDirection: e.target.value as PartConnector['flowDirection'] || undefined })}>
            <option value="">Not set</option><option value="in">Into part</option><option value="out">Out of part</option><option value="bidirectional">Both ways</option>
          </select>
        </label>
        <label>Network role
          <select className={input} value={c.role ?? ''} onChange={e => update({ role: e.target.value as PartConnector['role'] || undefined })}>
            <option value="">Automatic</option><option value="source">Source</option><option value="load">Load</option><option value="passthrough">Pass through</option>
          </select>
        </label>
      </div>
      {volume && <div className={options.length ? 'grid grid-cols-2 gap-1' : 'block'}>
        <EditText label={'Design flow (' + (c.domain === 'duct' ? 'CFM' : 'GPM') + ')'} value={flowText} save={text => {
          if (!text) { update({flow:undefined}); return }
          const result = parseDim(text,options,'number')
          if ('error' in result) return result.error
          if (typeof result.dim === 'number' && (result.dim < 0 || !Number.isFinite(result.dim))) return 'Use a positive flow.'
          return update({ flow:result.dim })
        }} />
        {!!options.length && <label className="min-w-0 flex-1">Link flow
          <select className={input} value={options.some(p => p.name === flowText) ? flowText : ''}
            onChange={e => update({flow:{param:e.target.value}})}>
            <option value="" disabled>Parameter</option>
            {options.map(p => <option key={p.name} value={p.name}>{p.label}</option>)}
          </select>
        </label>}
      </div>}
      </>}
      {takesIntake(c) && <label className="block">Weather protection
        <select className={input} value={c.intake ?? ''} onChange={e => update({intake:e.target.value as PartConnector['intake'] || undefined})}>
          <option value="">None</option><option value="hood">Hood</option><option value="louver">Louver</option><option value="screen">Screen</option>
        </select>
      </label>}
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={!!c.openAsDesigned} onChange={e => update({openAsDesigned:e.target.checked})} />
        Leave open by design
      </label>
    </fieldset>
  </details>
}
