import { useState } from 'react'
import { Plus } from 'lucide-react'
import { type SchematicCondition, type SchematicPrimitive } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Entry, PickField, Point } from './AssemblyFields'

const defaults: Record<SchematicPrimitive['kind'], SchematicPrimitive> = {
  line: { kind: 'line', from: [-5, 0], to: [5, 0] },
  rect: { kind: 'rect', center: [0, 0], size: [10, 5] },
  circle: { kind: 'circle', center: [0, 0], radius: 5 },
  arc: { kind: 'arc', center: [0, 0], radius: 5, startDeg: 0, sweepDeg: 90 },
  polyline: { kind: 'polyline', points: [[-5,0],[0,5],[5,0]] },
  text: { kind: 'text', at: [0, 0], text: 'Label' },
}

export function DiagramShapes({shapes, limit, change}: {
  shapes: SchematicPrimitive[]; limit: number; change: (shapes?: SchematicPrimitive[]) => void
}) {
  const [selected, select] = useState(0)
  const [kind, setKind] = useState<SchematicPrimitive['kind']>('line')
  const index = Math.min(selected, shapes.length - 1)
  const s = shapes[index]
  const update = (next: SchematicPrimitive) => change(shapes.map((old, i) => i === index ? next : old))
  return <div className="space-y-2 border-t pt-2">
    <div className="flex items-end gap-1">
      <div className="min-w-0 flex-1"><PickField label="Diagram shape" value={kind} options={Object.keys(defaults) as (typeof kind)[]}
        change={setKind} names={{ rect:'Rectangle', line:'Line', circle:'Circle', arc:'Arc', polyline:'Polyline', text:'Text' }}/></div>
      <Button size="sm" variant="outline" disabled={shapes.length >= limit} onClick={() => { select(shapes.length); change([...shapes, defaults[kind]]) }}><Plus/>Add shape</Button>
    </div>
    {s && <div className="space-y-2 rounded-md border p-2" key={index}>
      <PickField label="Editing" value={String(index)} options={shapes.map((_,i) => String(i))}
        names={Object.fromEntries(shapes.map((v,i) => [i, (i+1) + ' · ' + (v.kind === 'text' ? v.text : v.kind)]))}
        change={v => select(Number(v))}/>
      {s.kind === 'line' && <>
        <Point label="Start" value={s.from} change={from => update({...s,from})}/>
        <Point label="End" value={s.to} change={to => update({...s,to})}/>
      </>}
      {'center' in s && <Point label="Center" value={s.center} change={center => update({...s,center})}/>}
      {s.kind === 'rect' && <div className="grid grid-cols-2 gap-2">
        <Entry label="Width" required value={s.size[0]} numeric={[0.001,2000]} save={v => update({...s,size:[Number(v),s.size[1]]})}/>
        <Entry label="Height" required value={s.size[1]} numeric={[0.001,2000]} save={v => update({...s,size:[s.size[0],Number(v)]})}/>
      </div>}
      {'radius' in s && <Entry label="Radius" required value={s.radius} numeric={[0.001,1000]} save={v => update({...s,radius:Number(v)})}/>}
      {s.kind === 'arc' && <div className="grid grid-cols-2 gap-2">
        <Entry label="Start (°)" required value={s.startDeg} numeric={[-720,720]} save={v => update({...s,startDeg:Number(v)})}/>
        <Entry label="Sweep (°)" required value={s.sweepDeg} numeric={[-360,360]} save={v => update({...s,sweepDeg:Number(v)})}/>
      </div>}
      {s.kind === 'polyline' && <>
        {s.points.map((p,i) => <Point key={i} label={'Point ' + (i+1)} value={p} change={v => update({...s,points:s.points.map((q,n) => i === n ? v : q)})}/>)}
        <Button size="xs" variant="outline" disabled={s.points.length >= 64} onClick={() => update({...s, points:[...s.points,[0,0]]})}>Add point</Button>
        <Button size="xs" variant="ghost" disabled={s.points.length <= 2} onClick={() => update({...s,points:s.points.slice(0,-1)})}>Remove last</Button>
        <label className="flex items-center gap-1"><input type="checkbox" checked={!!s.closed} onChange={e => update({...s,closed:e.target.checked})}/>Closed</label>
      </>}
      {s.kind === 'text' && <>
        <Entry label="Text" max={60} required value={s.text} save={text => update({...s,text})}/>
        <Point label="Position" value={s.at} change={at => update({...s,at})}/>
        <Entry label="Text height" value={s.heightMm} numeric={[0.001,100]} save={v => update({...s,heightMm:v ? Number(v) : undefined})}/>
        <PickField label="Align" value={s.anchor ?? ''} options={['','start','middle','end'] as const} change={v => update({...s,anchor:v || undefined})}/>
        <label className="flex items-center gap-1"><input type="checkbox" checked={!!s.mask} onChange={e => update({...s,mask:e.target.checked})}/>Mask background</label>
      </>}
      {(s.kind === 'rect' || s.kind === 'circle' || s.kind === 'polyline') && <PickField label="Fill" value={s.fill ?? ''}
        options={['','solid','mask'] as const} names={{'':'None'}} change={v => update({...s,fill:v || undefined})}/>}
      <PickField label="Stroke" value={s.pen ?? ''} options={['','hair','thin','medium','heavy','wide'] as const} change={v => update({...s,pen:v || undefined})}/>
      <label className="flex items-center gap-1"><input type="checkbox" checked={!!s.dashed} onChange={e => update({...s,dashed:e.target.checked})}/>Dashed</label>
      <Conditions when={s.when} change={when => update({...s,when})}/>
      <Button size="xs" variant="ghost" onClick={() => change(shapes.length > 1 ? shapes.filter((_,i) => i !== index) : undefined)}>Remove shape</Button>
    </div>}
  </div>
}

type Value = NonNullable<SchematicCondition['equals']>
function Predicate({label, value, change}: { label: string; value: Value; change: (v: Value) => void }) {
  return <div className="grid grid-cols-2 gap-1">
    <PickField label={label + ' type'} options={['string','number','boolean']} value={typeof value}
      names={{string:'Text', number:'Number', boolean:'Yes / No'}} change={v => change(v === 'string' ? '' : v === 'number' ? 0 : true)}/>
    {typeof value === 'boolean' ? <PickField label={label} options={['Yes','No']} value={value ? 'Yes' : 'No'} change={v => change(v === 'Yes')}/>
      : <Entry label={label} value={value} required={typeof value === 'number'} numeric={typeof value === 'number' ? [-Number.MAX_VALUE, Number.MAX_VALUE] : undefined}
          save={v => change(typeof value === 'string' ? v : Number(v))}/>}
  </div>
}

function Conditions({when, change}: {when?: SchematicCondition; change: (v?: SchematicCondition) => void}) {
  return <details className="space-y-2">
    <summary className="cursor-pointer">Visibility · {when ? when.param : 'Always'}</summary>
    <Entry label="Parameter name" max={64} value={when?.param} save={param => change(param ? {...when,param} : undefined)}/>
    {when && <>
      <PickField label="Parameter enabled" options={['Either','Yes','No']} value={when.truthy === undefined ? 'Either' : when.truthy ? 'Yes' : 'No'}
        change={v => change({...when,truthy:v === 'Either' ? undefined : v === 'Yes'})}/>
      {(['equals','notEquals','in'] as const).map((k,i) => {
        const name = ['Equals','Does not equal','One of'][i]!
        const v = when[k]
        return <div key={k} className="space-y-1">
          <label className="flex items-center gap-1"><input type="checkbox" checked={v !== undefined}
            onChange={e => change({...when,[k]:e.target.checked ? k === 'in' ? [''] : '' : undefined})}/>{name}</label>
          {v !== undefined && (Array.isArray(v) ? <>
            {v.map((val,n) => <Predicate key={n} label={'Option ' + (n+1)} value={val} change={next => change({...when,in:v.map((p,j) => j === n ? next : p)})}/>)}
            <Button size="xs" variant="outline" disabled={v.length >= 32} onClick={() => change({...when,in:[...v,'']})}>Add option</Button>
            <Button size="xs" variant="ghost" disabled={v.length < 2} onClick={() => change({...when,in:v.slice(0,-1)})}>Remove last</Button>
          </> : <Predicate label={name} value={v} change={next => change({...when,[k]:next})}/>)}
        </div>
      })}
      <Button variant="ghost" size="xs" onClick={() => change(undefined)}>Always show</Button>
    </>}
  </details>
}
