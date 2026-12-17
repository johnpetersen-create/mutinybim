'use client'

import { useMemo, useState } from 'react'
import { ArrowLeftRight, ChevronLeft, Plus, RotateCw, Trash2 } from 'lucide-react'
import {
  GROUND_BODY, instanceValueIssues, parseLengthText, resolveDim, resolvePartModel,
  type JointKind, type PartJoint, type PartPosition, type PartTypeDefinition as Definition,
} from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import {
  addGroup, drawnBounds, endpoints, mechanism, motionDrivers, motionInputs, motionIssue, parentChoices,
  replaceJoint, replacePosition, setJointKind, unique, valueOf,
} from './motion'

type Values = Record<string, number | string | boolean>
type Props = { def: Definition; change: (d: Definition) => void; preview?: (values: Values) => void }
const field = 'block h-8 w-full min-w-0 rounded-md border bg-background px-2 font-normal text-foreground tabular-nums'
const axis = { x: 'Front to back', y: 'Left to right', z: 'Vertical' }
const axes = ['x','y','z'] as const
const jointNames = { revolute: 'Hinge', prismatic: 'Slide', fixed: 'Fixed' }
const fmt = (v: number) => +v.toFixed(4)

function NumberBox({ label, value, set, mm }: { label: string; value: number; set: (n: number) => void; mm?: boolean }) {
  const shown = String(fmt(value))
  return <label className="min-w-0 space-y-1">
    <span className="text-muted-foreground">{label}</span>
    <input className={field} key={shown} defaultValue={shown} inputMode="decimal" aria-label={label}
      onKeyDown={e => {
        if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.value = shown; e.currentTarget.blur() }
        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
      }} onBlur={e => {
        const text = e.currentTarget.value.trim()
        if (text === shown) return
        e.currentTarget.value = shown
        const n = mm ? parseLengthText(text, 'metric') : Number(text)
        if (text && n !== null && Number.isFinite(n)) set(n)
      }} />
  </label>
}

export function MotionTools({ def, change, preview }: Props) {
  const model = useMemo(() => mechanism(def), [def])
  const [selected, select] = useState('')
  const [members, setMembers] = useState<string[] | null>(null)
  const [name, setName] = useState('')
  const [editing, setEditing] = useState(false)
  const [issue, setIssue] = useState('')
  const [values, setValues] = useState<Values>({})
  const [driverId, setDriver] = useState('')
  const [position, setPosition] = useState('')
  const [poseName, setPoseName] = useState('')
  const body = model?.bodies.find(b => b.id === selected) ?? model?.bodies[0]
  const bounds = useMemo(() => body ? drawnBounds(def, body.id) : null, [def, body])
  if (!model) return <p>Choose a solid program to add motion.</p>
  const joint = model.joints.find(j => j.child === body?.id)
  const moving = joint && joint.kind !== 'fixed' ? joint : null
  const held = model.closures.find(c => joint && c.solve?.joints.includes(joint.id))
  const positions = def.positions ?? []
  const inputs = motionInputs(def)
  const drivers = motionDrivers(def)
  const active = positions.find(p => p.id === position)
  const linked = moving?.value && typeof moving.value === 'object' && 'param' in moving.value ? moving.value.param : undefined
  const driver = drivers.find(p => p.name === driverId) ?? drivers.find(p => p.name === linked) ?? drivers[0]
  const direct = driver && linked === driver.name && moving && typeof moving.value === 'object' && 'param' in moving.value &&
    (moving.value.scale ?? 1) === 1 && !moving.value.add
  const range = positions.find(p => p.sweep?.param === driver?.name)?.sweep
  const unit = driver?.kind === 'angle' ? '°' : driver?.kind === 'length' ? ' mm' : ''
  const min = direct && moving?.limits ? valueOf(def, moving.limits.min) : driver?.min ?? range?.from ?? 0
  const max = direct && moving?.limits ? valueOf(def, moving.limits.max) : driver?.max ?? range?.to ?? (driver?.kind === 'angle' ? 90 : 300)
  const current = driver ? Number(values[driver.name] ?? driver.default ?? 0) : 0
  const show = (next: Values) => {
    const error = instanceValueIssues(def, next).find(i => Object.hasOwn(next, i.field))?.message ??
      resolvePartModel(model, d => resolveDim(def, next, d)).issues[0]?.message
    if (error) { setIssue(error); return }
    setIssue('')
    setValues(next)
    preview?.(next)
  }
  const commit = (next: Definition) => {
    const error = motionIssue(next)
    if (error) { setIssue(error); return false }
    setIssue('')
    setValues({})
    preview?.({})
    change(next)
    return true
  }
  const openGroup = (id: string) => {
    select(id)
    setMembers(null)
    setDriver('')
    setPosition('')
    setPoseName('')
    show({})
  }
  const updateJoint = (j: PartJoint) => commit(replaceJoint(def, j))
  const available = model.features.filter(f => !model.bodies.some(b => (!editing || b !== body) && b.features.includes(f.id)))
  const used = model.bodies.flatMap(b => b.features)
  const choose = (edit: boolean) => {
    setEditing(edit)
    setName(edit && body ? body.name : '')
    setMembers(edit && body ? body.features : [])
    setIssue('')
  }
  const group = (kind: JointKind) => {
    const ids = available.filter(f => members?.includes(f.id)).map(f => f.id)
    const label = name.trim() || available.find(f => ids.includes(f.id))?.name || 'Moving group'
    if (editing && body) {
      if (commit({ ...def, model: { ...model, bodies: model.bodies.map(b => b === body ? { ...b, name: label, features: ids } : b) } })) setMembers(null)
    } else {
      const { next, id } = addGroup(def, label, ids, kind)
      if (commit(next)) openGroup(id)
    }
  }
  const pose = (p: PartPosition) => {
    setPosition(p.id)
    setPoseName(p.name)
    if (p.sweep) setDriver(p.sweep.param)
    show(p.sweep ? { [p.sweep.param]: p.sweep.from } : p.values ?? {})
  }
  const savePose = (travel: boolean) => {
    if (!driver) return
    const id = unique(travel ? 'travel' : 'pose', positions.map(p => p.id))
    const p: PartPosition = {
      id, name: poseName.trim() || (travel ? 'Travel' : 'Position ' + (positions.length + 1)),
      role: travel ? 'travel' : 'open', envelopes: [],
      ...(travel ? { sweep: { param: driver.name, from: min, to: max } } : { values: { ...values, [driver.name]: current } }),
    }
    if (commit(replacePosition(def, p))) pose(p)
  }
  const updatePose = (next: PartPosition) => {
    if (commit(replacePosition(def, next))) pose(next)
  }
  return <div className="space-y-3 text-xs" data-testid="motion-tools">
    {issue && <p role="alert" className="rounded-md border border-destructive/50 p-2 text-destructive">{issue}</p>}
    {members ? <section className="space-y-2">
      <Button size="sm" variant="ghost" onClick={() => { setMembers(null); setIssue('') }}><ChevronLeft />Motion</Button>
      <h3 className="text-sm font-semibold">What moves together?</h3>
      <p className="leading-relaxed text-muted-foreground">Choose the solids and cuts that belong to one rigid group. Unselected shapes stay on the frame.</p>
      <input className={field} aria-label="Group name" maxLength={80} placeholder="Group name, e.g. Access panel" value={name} onChange={e => setName(e.target.value)} />
      <div className="max-h-64 space-y-1 overflow-auto">
        {available.map(f => <label key={f.id} className="flex cursor-pointer items-center gap-2 rounded-md border p-2 has-checked:bg-muted">
          <input type="checkbox" checked={members.includes(f.id)} onChange={e => setMembers(e.target.checked ? [...members, f.id] : members.filter(id => id !== f.id))} />
          <span className="flex-1 truncate">{f.name}</span>
          <span className="text-muted-foreground">{'operation' in f && f.operation !== 'join' ? f.operation : f.kind}</span>
        </label>)}
      </div>
      {editing ? <Button size="sm" disabled={!members.length} onClick={() => group('fixed')}>Update group</Button> :
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" disabled={!members.length} onClick={() => group('revolute')}><RotateCw />Hinge</Button>
          <Button size="sm" disabled={!members.length} onClick={() => group('prismatic')}><ArrowLeftRight />Slide</Button>
          <Button size="sm" variant="outline" disabled={!members.length} onClick={() => group('fixed')}>Fixed</Button>
        </div>}
    </section> : <>
      <div className="flex items-center justify-between gap-1">
        <h3 className="text-sm font-semibold">Moving groups</h3>
        <Button size="sm" variant={body ? 'outline' : 'default'} disabled={used.length >= model.features.length || model.bodies.length >= 100} onClick={() => choose(false)}><Plus />New group</Button>
      </div>
      {!body && <p className="leading-relaxed text-muted-foreground">Group a door, drawer or cover, then choose how it moves. Everything else stays fixed.</p>}
      {body && <section className="space-y-2">
        <div className="flex items-center gap-1">
          <select className={field} aria-label="Moving group" value={body.id} onChange={e => openGroup(e.target.value)}>
            {model.bodies.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <Button size="sm" variant="outline" onClick={() => choose(true)}>Edit group</Button>
        </div>
        <div className="grid grid-cols-3 gap-1">
          {(['revolute','prismatic','fixed'] as const).map(k => <Button key={k} size="sm" disabled={!!held}
            aria-pressed={(joint?.kind ?? 'fixed') === k} variant={(joint?.kind ?? 'fixed') === k ? 'default' : 'outline'}
            onClick={() => { if (k !== joint?.kind && commit(setJointKind(def, body.id, k))) setDriver('') }}>{jointNames[k]}</Button>)}
        </div>
        {held && <p className="text-muted-foreground">{held.name} controls this joint.</p>}
        {joint && <label className="block space-y-1">Attached to
          <select className={field} aria-label="Attached to" value={joint.parent} disabled={!!held}
            onChange={e => updateJoint({ ...joint, parent: e.target.value })}>
            <option value={GROUND_BODY}>Fixed frame</option>
            {parentChoices(model, body.id).map(b => <option value={b.id} key={b.id}>{b.name}</option>)}
          </select>
        </label>}
        {moving && !held && <>
          <label className="block space-y-1">{moving.kind === 'revolute' ? 'Hinge axis' : 'Slide direction'}
            <select className={field} aria-label="Motion axis" value={moving.axis.along}
              onChange={e => updateJoint({ ...moving, axis: { ...moving.axis, along: e.target.value as typeof moving.axis.along } })}>
              {axes.map(k => <option key={k} value={k}>{axis[k]}</option>)}
            </select>
          </label>
          {moving.kind === 'revolute' && <div className="space-y-1">
            <div className="font-medium">Pivot location</div>
            {axes.map((k, i) => {
              if (k === moving.axis.along) return null
              const at = moving.axis.at
              const v = valueOf(def, at[k])
              const set = (n: number) => updateJoint({ ...moving, axis: { ...moving.axis, at: { ...at, [k]: n } } })
              return <div key={k} className="flex items-end gap-1">
                <NumberBox label={['Forward','Left','Up'][i] + ' (mm)'} value={v} set={set} mm />
                {bounds?.[i]?.map((n, j) => <Button key={j} variant="outline" size="xs" aria-pressed={Math.abs(n-v) < 1e-5}
                  className="h-8 px-1.5 aria-pressed:bg-muted" onClick={() => set(n)}>
                  {[['Back','Mid','Front'],['Right','Mid','Left'],['Base','Mid','Top']][i]![j]}</Button>)}
              </div>
            })}
          </div>}
          <details>
            <summary className="cursor-pointer py-1 font-medium">Joint limits and control</summary>
            <div className="mt-1 grid grid-cols-2 gap-2">
              {(['min','max'] as const).map((key,i) => {
                const slide = moving.kind === 'prismatic'
                const limits = moving.limits ?? { min: 0, max: slide ? 300 : 90 }
                return <NumberBox key={key} label={(i ? 'Maximum' : 'Minimum') + (slide ? ' (mm)' : ' (°)')} value={valueOf(def,limits[key])}
                  mm={slide} set={n => updateJoint({ ...moving, limits: { ...limits, [key]: n } })} />
              })}
            </div>
            <label className="mt-2 block space-y-1">Driven by
              <select className={field} aria-label="Driven by" value={linked ?? ''} onChange={e => {
                const param = e.target.value
                if (param && updateJoint({ ...moving, value: { param } })) setDriver(param)
              }}>
                {!linked && <option value="" disabled>Current value</option>}
                {linked && !inputs.some(p => p.name === linked) && <option value={linked}>{linked} · calculated</option>}
                {inputs.filter(p => p.kind === (moving.kind === 'prismatic' ? 'length' : 'angle') || p.kind === 'number')
                  .map(p => <option value={p.name} key={p.name}>{p.label}</option>)}
              </select>
            </label>
          </details>
        </>}
      </section>}
      {driver && <section className="space-y-2 border-t pt-3">
        <div className="flex items-center justify-between gap-1"><h3 className="text-sm font-semibold">Try the motion</h3>
          <Button size="xs" variant="ghost" onClick={() => show({})}>Reset</Button></div>
        {drivers.length > 1 && <select className={field} aria-label="Motion control" value={driver.name} onChange={e => setDriver(e.target.value)}>
          {drivers.map(p => <option key={p.name} value={p.name}>{p.label}</option>)}
        </select>}
        <div className="flex items-end gap-2">
          <input className="mb-2 min-w-0 flex-1 cursor-grab" type="range" min={Math.min(min,max)} max={Math.max(min,max)}
            step="any" aria-label="Preview motion" value={current}
            onChange={e => show({ ...values, [driver.name]: fmt(e.target.valueAsNumber) })} />
          <div className="w-20"><NumberBox label={unit.trim() || 'Value'} value={current} set={n => show({ ...values, [driver.name]: n })} mm={driver.kind === 'length'} /></div>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => show({ ...values, [driver.name]: min })}>Start · {fmt(min)}{unit}</Button>
          <Button size="sm" variant="outline" onClick={() => show({ ...values, [driver.name]: max })}>End · {fmt(max)}{unit}</Button>
        </div>
        <p className="text-muted-foreground">Preview only. Save a position to keep this pose.</p>
      </section>}
      {(driver || !!positions.length) && <section className="space-y-2 border-t pt-3">
        <h3 className="text-sm font-semibold">Positions and travel</h3>
        {!positions.length && driver && <Button size="sm" className="w-full" onClick={() => commit(endpoints(def, driver.name, min, max))}>Create closed, open and travel</Button>}
        {positions.map(p => <div className="flex gap-1" key={p.id}>
          <Button size="sm" variant="outline" className="min-w-0 flex-1 justify-start aria-pressed:bg-muted" aria-pressed={active === p} onClick={() => pose(p)}>
            <span className="truncate">{p.name}</span><span className="ml-auto text-xs text-muted-foreground">{p.role}</span>
          </Button>
          <Button size="icon-sm" aria-label={'Delete ' + p.name} variant="ghost" onClick={() => {
            if (commit({ ...def, positions: positions.filter(other => other !== p) })) { setPosition(''); setPoseName('') }
          }}><Trash2 /></Button>
        </div>)}
        {active && <div className="space-y-2 rounded-md border p-2">
          <input aria-label="Position name" className={field} maxLength={120} value={poseName} onChange={e => setPoseName(e.target.value)} />
          {active.sweep && <div className="grid grid-cols-2 gap-2">
            {(['from','to'] as const).map(key => {
              const sweep = active.sweep!
              return <NumberBox key={key} label={(key === 'from' ? 'From' : 'To') + unit} value={sweep[key]}
                set={n => updatePose({ ...active, sweep: { ...sweep, [key]: n } })} mm={driver?.kind === 'length'} />
            })}
          </div>}
          <Button size="sm" variant="outline" disabled={!poseName.trim()} onClick={() => updatePose({ ...active, name: poseName.trim(),
            ...(active.role === 'travel' ? {} : { values: { ...active.values, ...values } }),
          })}>{active.role === 'travel' ? 'Rename travel' : 'Update position'}</Button>
          <Button size="sm" variant="ghost" onClick={() => { setPosition(''); setPoseName('') }}>Done</Button>
        </div>}
        {!active && driver && positions.length < 8 && <div className="flex flex-wrap gap-2">
          <input aria-label="New position name" className={field} maxLength={120} placeholder="Name this pose" value={poseName} onChange={e => setPoseName(e.target.value)} />
          <Button variant="outline" size="sm" onClick={() => savePose(false)}><Plus />Save pose</Button>
          {!!positions.length && <Button variant="outline" size="sm" onClick={() => savePose(true)}><Plus />Travel</Button>}
        </div>}
      </section>}
    </>}
  </div>
}
