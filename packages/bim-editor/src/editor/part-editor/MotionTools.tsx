'use client'

import { useMemo, useState } from 'react'
import { ArrowLeftRight, ChevronLeft, Plus, RotateCw, Trash2 } from 'lucide-react'
import {
  GROUND_BODY, instanceValueIssues, parseLengthText, resolveDim, resolvePartModel,
  type JointKind, type PartJoint, type PartPosition, type PartTypeDefinition as Definition,
} from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import {
  addGroup, drawnBounds, endpoints, mechanism, motionDrivers, motionInputs, motionIssue, parentChoices,
  replaceJoint, replacePosition, setJointKind, unique, valueOf,
} from './motion'

type Values = Record<string, number | string | boolean>
type Props = { def: Definition; change: (d: Definition) => void; preview?: (values: Values) => void }
const field = 'h-8 w-full min-w-0 font-normal tabular-nums'
const axis = { x: 'Front to back', y: 'Left to right', z: 'Vertical' }
const axes = ['x','y','z'] as const
const stops = { x: ['Back','Mid','Front'], y: ['Right','Mid','Left'], z: ['Base','Mid','Top'] } as const
const jointNames = { revolute: 'Hinge', prismatic: 'Slide', fixed: 'Fixed' }
const fmt = (v: number) => +v.toFixed(4)

function NumberBox({ label, value, set, mm }: { label: string; value: number; set: (n: number) => void; mm?: boolean }) {
  const shown = String(fmt(value))
  return <label className="flex min-w-0 flex-col gap-1">
    <span className="text-muted-foreground">{label}</span>
    <Input className={field} key={shown} defaultValue={shown} inputMode="decimal" aria-label={label}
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
  const sweep = active?.sweep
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
  return <div className="flex flex-col gap-3 text-xs" data-testid="motion-tools">
    {issue && <p role="alert" className="rounded-md border border-destructive/50 p-2 text-destructive">{issue}</p>}
    {members ? <section className="flex flex-col gap-2">
      <Button type="button" size="sm" variant="ghost" className="self-start" onClick={() => { setMembers(null); setIssue('') }}><ChevronLeft data-icon="inline-start" />Motion</Button>
      <h3 className="text-sm font-semibold">What moves together?</h3>
      <p className="leading-relaxed text-muted-foreground">Choose the solids and cuts that belong to one rigid group. Unselected shapes stay on the frame.</p>
      <Input className={field} aria-label="Group name" maxLength={80} placeholder="Group name, e.g. Access panel" value={name} onChange={e => setName(e.target.value)} />
      <div className="flex max-h-64 flex-col gap-1 overflow-auto">
        {available.map(f => <label key={f.id} className={'flex cursor-pointer items-center gap-2 rounded-md border p-2 ' + (members.includes(f.id) ? 'bg-muted' : '')}>
          <Checkbox aria-label={f.name} checked={members.includes(f.id)} onCheckedChange={v => setMembers(v === true ? [...members, f.id] : members.filter(id => id !== f.id))} />
          <span className="flex-1 truncate">{f.name}</span>
          <span className="text-muted-foreground">{'operation' in f && f.operation !== 'join' ? f.operation : f.kind}</span>
        </label>)}
      </div>
      {editing ? <Button type="button" size="sm" className="self-start" disabled={!members.length && body?.features.length !== 0} onClick={() => group('fixed')}>Update group</Button> :
        <div className="flex flex-wrap gap-1.5">
          <Button type="button" size="sm" disabled={!members.length} onClick={() => group('revolute')}><RotateCw data-icon="inline-start" />Hinge</Button>
          <Button type="button" size="sm" disabled={!members.length} onClick={() => group('prismatic')}><ArrowLeftRight data-icon="inline-start" />Slide</Button>
          <Button type="button" size="sm" variant="outline" disabled={!members.length} onClick={() => group('fixed')}>Fixed</Button>
        </div>}
    </section> : <>
      <div className="flex items-center justify-between gap-1">
        <h3 className="text-sm font-semibold">Moving groups</h3>
        <Button type="button" size="sm" variant={body ? 'outline' : 'default'} disabled={used.length >= model.features.length || model.bodies.length >= 100} onClick={() => choose(false)}><Plus data-icon="inline-start" />New group</Button>
      </div>
      {!body && <p className="leading-relaxed text-muted-foreground">Group a door, drawer or cover, then choose how it moves. Everything else stays fixed.</p>}
      {body && <section className="flex flex-col gap-2">
        <div className="flex items-center gap-1">
          <Select value={body.id} onValueChange={openGroup}>
            <SelectTrigger size="sm" className="h-8 min-w-0 flex-1 text-xs" aria-label="Moving group">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {model.bodies.map(b => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Button type="button" size="sm" variant="outline" onClick={() => choose(true)}>Edit group</Button>
        </div>
        <div className="grid grid-cols-3 gap-1">
          {(['revolute','prismatic','fixed'] as const).map(k => <Button type="button" key={k} size="sm" disabled={!!held}
            aria-pressed={(joint?.kind ?? 'fixed') === k} variant={(joint?.kind ?? 'fixed') === k ? 'default' : 'outline'}
            onClick={() => { if (k !== joint?.kind && commit(setJointKind(def, body.id, k))) setDriver('') }}>{jointNames[k]}</Button>)}
        </div>
        {held && <p className="text-muted-foreground">{held.name} controls this joint.</p>}
        {joint && <label className="flex flex-col gap-1">Attached to
          <Select value={joint.parent} disabled={!!held} onValueChange={parent => updateJoint({ ...joint, parent })}>
            <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label="Attached to">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={GROUND_BODY}>Fixed frame</SelectItem>
                {parentChoices(model, body.id).map(b => <SelectItem value={b.id} key={b.id}>{b.name}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
        </label>}
        {moving && !held && <>
          <label className="flex flex-col gap-1">{moving.kind === 'revolute' ? 'Hinge axis' : 'Slide direction'}
            <Select value={moving.axis.along} onValueChange={along => updateJoint({ ...moving, axis: { ...moving.axis, along: along as typeof moving.axis.along } })}>
              <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label="Motion axis">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {axes.map(k => <SelectItem key={k} value={k}>{axis[k]}</SelectItem>)}
                </SelectGroup>
              </SelectContent>
            </Select>
          </label>
          {moving.kind === 'revolute' && <div className="flex flex-col gap-1">
            <div className="font-medium">Pivot location</div>
            {axes.map((k, i) => {
              if (k === moving.axis.along) return null
              const at = moving.axis.at
              const v = valueOf(def, at[k])
              const set = (n: number) => updateJoint({ ...moving, axis: { ...moving.axis, at: { ...at, [k]: n } } })
              return <div key={k} className="flex items-end gap-1">
                <NumberBox label={['Forward','Left','Up'][i] + ' (mm)'} value={v} set={set} mm />
                {bounds?.[i]?.map((n, j) => <Button type="button" key={j} variant="outline" size="xs" aria-pressed={Math.abs(n-v) < 1e-5}
                  className="h-8 px-1.5 aria-pressed:bg-muted" onClick={() => set(n)}>
                  {stops[k][j]}</Button>)}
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
            <label className="mt-2 flex flex-col gap-1">Driven by
              <Select value={linked ?? ''} onValueChange={param => {
                if (param && updateJoint({ ...moving, value: { param } })) setDriver(param)
              }}>
                <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label="Driven by">
                  <SelectValue placeholder="Current value" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {linked && !inputs.some(p => p.name === linked) && <SelectItem value={linked}>{linked} · calculated</SelectItem>}
                    {inputs.filter(p => p.kind === (moving.kind === 'prismatic' ? 'length' : 'angle') || p.kind === 'number')
                      .map(p => <SelectItem value={p.name} key={p.name}>{p.label}</SelectItem>)}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </label>
          </details>
        </>}
      </section>}
      {driver && <section className="flex flex-col gap-2 border-t pt-3">
        <div className="flex items-center justify-between gap-1"><h3 className="text-sm font-semibold">Try the motion</h3>
          <Button type="button" size="xs" variant="ghost" onClick={() => show({})}>Reset</Button></div>
        {drivers.length > 1 && <Select value={driver.name} onValueChange={setDriver}>
          <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label="Motion control">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {drivers.map(p => <SelectItem key={p.name} value={p.name}>{p.label}</SelectItem>)}
            </SelectGroup>
          </SelectContent>
        </Select>}
        <div className="flex items-end gap-2">
          <Input className="mb-2 h-auto min-w-0 flex-1 cursor-grab border-0 p-0 shadow-none focus-visible:ring-0" type="range" min={Math.min(min,max)} max={Math.max(min,max)}
            step="any" aria-label="Preview motion" value={current}
            onChange={e => show({ ...values, [driver.name]: fmt(e.target.valueAsNumber) })} />
          <div className="w-20"><NumberBox label={unit.trim() || 'Value'} value={current} set={n => show({ ...values, [driver.name]: n })} mm={driver.kind === 'length'} /></div>
        </div>
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => show({ ...values, [driver.name]: min })}>Start · {fmt(min)}{unit}</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => show({ ...values, [driver.name]: max })}>End · {fmt(max)}{unit}</Button>
        </div>
        <p className="text-muted-foreground">Preview only. Save a position to keep this pose.</p>
      </section>}
      {(driver || !!positions.length) && <section className="flex flex-col gap-2 border-t pt-3">
        <h3 className="text-sm font-semibold">Positions and travel</h3>
        {!positions.length && driver && <Button type="button" size="sm" className="w-full" onClick={() => commit(endpoints(def, driver.name, min, max))}>Create closed, open and travel</Button>}
        {positions.map(p => <div className="flex gap-1" key={p.id}>
          <Button type="button" size="sm" variant="outline" className="min-w-0 flex-1 justify-start aria-pressed:bg-muted" aria-pressed={active === p} onClick={() => pose(p)}>
            <span className="truncate">{p.name}</span><span className="ml-auto text-xs text-muted-foreground">{p.role}</span>
          </Button>
          <Button type="button" size="icon-sm" aria-label={'Delete ' + p.name} variant="ghost" onClick={() => {
            if (commit({ ...def, positions: positions.filter(other => other !== p) })) { setPosition(''); setPoseName('') }
          }}><Trash2 /></Button>
        </div>)}
        {active && <div className="flex flex-col gap-2 rounded-md border p-2">
          <Input aria-label="Position name" className={field} maxLength={120} value={poseName} onChange={e => setPoseName(e.target.value)} />
          {sweep && <div className="grid grid-cols-2 gap-2">
            {(['from','to'] as const).map(key => {
              return <NumberBox key={key} label={(key === 'from' ? 'From' : 'To') + unit} value={sweep[key]}
                set={n => updatePose({ ...active, sweep: { ...sweep, [key]: n } })} mm={driver?.kind === 'length'} />
            })}
          </div>}
          <div className="flex gap-1">
            <Button type="button" size="sm" variant="outline" disabled={!poseName.trim()} onClick={() => updatePose({ ...active, name: poseName.trim(),
              ...(active.role === 'travel' ? {} : { values: { ...active.values, ...values } }),
            })}>{active.role === 'travel' ? 'Rename travel' : 'Update position'}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setPosition(''); setPoseName('') }}>Done</Button>
          </div>
        </div>}
        {!active && driver && positions.length < 8 && <div className="flex flex-wrap gap-2">
          <Input aria-label="New position name" className={field} maxLength={120} placeholder="Name this pose" value={poseName} onChange={e => setPoseName(e.target.value)} />
          <Button type="button" variant="outline" size="sm" onClick={() => savePose(false)}><Plus data-icon="inline-start" />Save pose</Button>
          {!!positions.length && <Button type="button" variant="outline" size="sm" onClick={() => savePose(true)}><Plus data-icon="inline-start" />Travel</Button>}
        </div>}
      </section>}
    </>}
  </div>
}
