'use client'

import { RATED_VOLTAGES_KEY } from '@permitzip/bim-pack-electrical'
import { ValueList } from './AssemblyFields'
import { useState } from 'react'
import { routeServiceChoices, takesIntake, type ParamDef, type PartConnector } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { FACE_FRAMES, type Face } from './draft'
import { parseDim } from './DimField'

type Vec = PartConnector['direction']
type Props = { connector: PartConnector; change: (next: PartConnector) => void; disabled?: boolean; compact?: boolean; params?: readonly ParamDef[] }
const NONE = '__none__'
const input = 'mt-1 h-8 w-full min-w-0 font-normal tabular-nums'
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
  const rolled = (i: 0 | 1 | 2) => clean(w[i]*Math.cos(r) + h[i]*Math.sin(r))
  const widthAxis: Vec = [rolled(0), rolled(1), rolled(2)]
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
    <Input key={value} aria-label={label} className={input} disabled={disabled} maxLength={maxLength}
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

function VectorEditor({ c, apply, disabled }: { c: PartConnector; apply: (f: ReturnType<typeof orient>) => void; disabled?: boolean }) {
  const [explicit, setExplicit] = useState(false)
  const [error, setError] = useState('')
  const [normal, setNormal] = useState(c.direction.map(String))
  const [width, setWidth] = useState((c.widthAxis ?? horizontal(Math.atan2(c.direction[1],c.direction[0]))).map(String))
  const vector = (name: string, values: string[], set: (s: string[]) => void) => <div>
    <p>{name}</p>
    <div className="grid grid-cols-3 gap-1">{['Forward', 'Left', 'Up'].map((axis,i) =>
      <label key={axis} className="text-muted-foreground">{axis}
        <Input aria-label={name + ' ' + axis} className={input} disabled={disabled} value={values[i]} inputMode="decimal"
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
  return <div className="mt-2 flex flex-col gap-2">
    {vector('Direction',normal,setNormal)}
    {c.shape === 'rect' && <label className="flex items-center gap-2">
      <Checkbox disabled={disabled} aria-label="Specify width axis" checked={explicit} onCheckedChange={v => setExplicit(v === true)} />Specify width axis
    </label>}
    {explicit ? vector('Width',width,setWidth) : c.shape === 'rect' && <p className="text-muted-foreground">The width will run horizontally.</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <Button type="button" size="sm" variant="outline" onClick={save}>Apply vectors</Button>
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
    <fieldset disabled={disabled} className="mt-2 min-w-0">
      <div className="flex min-w-0 flex-col gap-3">
      <ValueList connector reserved={c.domain === 'electrical' ? RATED_VOLTAGES_KEY : undefined} values={c.values} change={values => update({ values })} />
      {!compact && <><EditText label="Connector label" maxLength={80} value={c.label} save={label => {
        if (!label) return 'Give this connection a name.'
        return update({ label })
      }} />
      {volume && <label className="flex flex-col gap-1">Connected system
        <Select value={c.systemKind || undefined} disabled={disabled} onValueChange={systemKind => {
          update({ systemKind, intake: takesIntake({ ...c, systemKind }) ? c.intake : undefined })
        }}>
          <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label="Connected system">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {c.systemKind && !services.some(s => s.kind === c.systemKind) && <SelectItem value={c.systemKind}>{c.systemKind.replaceAll('_',' ')}</SelectItem>}
              {services.map(s => <SelectItem value={s.kind} key={s.kind}>{s.label}</SelectItem>)}
            </SelectGroup>
          </SelectContent>
        </Select>
      </label>}</>}
      <div className="flex flex-col gap-1.5">
        <p className="font-medium">Point outward</p>
        <div className="grid grid-cols-3 gap-1">
          {faces.map(f => <Button type="button" size="xs" key={f} variant={f === face ? 'default' : 'outline'}
            aria-pressed={f === face} onClick={() => frame(FACE_FRAMES[f])}>{f.charAt(0).toUpperCase() + f.slice(1)}</Button>)}
        </div>
        <p className="text-muted-foreground">Changes orientation only. Set the opening location above.</p>
        <div className="grid grid-cols-2 gap-2">
          {angle('Heading (°)',heading,n => frame(orient(n,tilt,roll)),360,Math.abs(tilt) === 90)}
          {angle('Tilt (°)',tilt,n => frame(orient(heading,n,roll)),90)}
        </div>
        <div className="grid grid-cols-3 gap-1">
          {[-45,0,45].map(n => <Button type="button" key={n} variant="outline" className="px-1" size="xs" onClick={() => frame(orient(heading,n,roll))}>
            {n === 0 ? 'Level' : n < 0 ? 'Down 45°' : 'Up 45°'}</Button>)}
        </div>
        <p className="text-muted-foreground">{Math.abs(tilt) === 90 ? "Choose a tilt to adjust the heading." : "Heading turns left from front. Positive tilt points up."}</p>
        {rectangular && <div className="flex items-end gap-2">
          {angle('Width rotation (°)',roll,n => frame(orient(heading,tilt,n)))}
          <Button type="button" size="sm" className="h-8" variant="outline" onClick={() => frame(orient(heading,tilt,roll+90))}>Rotate 90°</Button>
        </div>}
      </div>
      <details>
        <summary className="cursor-pointer font-medium">Exact vectors</summary>
        <VectorEditor key={c.direction.join() + '/' + c.widthAxis?.join()} c={c} apply={frame} disabled={disabled} />
      </details>
      {!compact && <><div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1">Flow direction
          <Select value={c.flowDirection ?? NONE} disabled={disabled} onValueChange={v => update({ flowDirection: v === NONE ? undefined : v as PartConnector['flowDirection'] })}>
            <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label="Flow direction">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={NONE}>Not set</SelectItem>
                <SelectItem value="in">Into part</SelectItem>
                <SelectItem value="out">Out of part</SelectItem>
                <SelectItem value="bidirectional">Both ways</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </label>
        <label className="flex flex-col gap-1">Network role
          <Select value={c.role ?? NONE} disabled={disabled} onValueChange={v => update({ role: v === NONE ? undefined : v as PartConnector['role'] })}>
            <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label="Network role">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={NONE}>Automatic</SelectItem>
                <SelectItem value="source">Source</SelectItem>
                <SelectItem value="load">Load</SelectItem>
                <SelectItem value="passthrough">Pass through</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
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
        {!!options.length && <label className="flex min-w-0 flex-1 flex-col gap-1">Link flow
          <Select value={options.some(p => p.name === flowText) ? flowText : ''} disabled={disabled}
            onValueChange={param => update({ flow: { param } })}>
            <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label="Link flow">
              <SelectValue placeholder="Parameter" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {options.map(p => <SelectItem key={p.name} value={p.name}>{p.label}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
        </label>}
      </div>}
      </>}
      {takesIntake(c) && <label className="flex flex-col gap-1">Weather protection
        <Select value={c.intake ?? NONE} disabled={disabled} onValueChange={v => update({ intake: v === NONE ? undefined : v as PartConnector['intake'] })}>
          <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label="Weather protection">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value={NONE}>None</SelectItem>
              <SelectItem value="hood">Hood</SelectItem>
              <SelectItem value="louver">Louver</SelectItem>
              <SelectItem value="screen">Screen</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </label>}
      <label className="flex items-center gap-2">
        <Checkbox disabled={disabled} aria-label="Leave open by design" checked={!!c.openAsDesigned} onCheckedChange={v => update({ openAsDesigned: v === true })} />
        Leave open by design
      </label>
      </div>
    </fieldset>
  </details>
}
