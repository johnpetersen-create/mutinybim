'use client'

import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { dedicatedSpaceZone } from '@permitzip/bim-pack-electrical'
import {
  CLEARANCE_FACES, clearancePurposeLabel, clearancePurposeTable, localBounds, resolveClearances, resolveDim, resolveGeometry,
  type ClearanceZone as Zone, type Dim, type PartTypeDefinition as Definition,
} from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { DimField } from './DimField'

interface Props {
  def: Definition
  unit: 'in' | 'mm'
  canEdit: boolean
  change: (zones: Zone[] | undefined) => void
}

const select = 'h-8 w-full min-w-0 rounded-md border bg-background px-1.5 text-xs text-foreground'
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

function newZone(purpose: string, zones: Zone[], unit: Props['unit']): Zone {
  const stem = purpose === 'service_access' ? 'service' : purpose.replace(/[^a-z0-9_-]/g, '_').slice(0, 35)
  let id = stem
  for (let n = 2; zones.some(z => z.id === id); ++n) id = stem + '_' + n
  if (purpose === 'dedicated_space') return dedicatedSpaceZone(null, { id })
  return { id, name: clearancePurposeLabel(purpose).slice(0, 120), purpose, face: 'front', depth: unit === 'mm' ? 900 : 914.4,
    ...(purpose === 'working_space' ? { fromFloor: true } : {}) }
}

// Show the actual zone and its mounting face using the kernel's part-local bounds.
// A draft can have unfinished geometry or a formula that is still being typed.
function preview(def: Definition, zone: Zone) {
  try {
    const geometry = resolveGeometry(def)
    if (!geometry.length) return
    const body = localBounds(geometry)
    const space = resolveClearances([zone], undefined, body, d => resolveDim(def, {}, d))[0]
    if (!space) return
    const projection = (a: 0 | 1, b: 1 | 2, name: string) => {
      const left = Math.min(body.min[a], space.min[a]), right = Math.max(body.max[a], space.max[a])
      const bottom = Math.min(body.min[b], space.min[b]), top = Math.max(body.max[b], space.max[b])
      const k = Math.min(108 / Math.max(right - left, 1), 68 / Math.max(top - bottom, 1))
      const rect = (box: typeof body, color: string, dashed = false) => <rect
        x={62 + k * (box.min[a] - (left + right) / 2)} y={40 - k * (box.max[b] - (bottom + top) / 2)}
        width={Math.max(0, (box.max[a] - box.min[a]) * k)} height={Math.max(0, (box.max[b] - box.min[b]) * k)}
        fill={color} fillOpacity={0.18} stroke={color} strokeDasharray={dashed ? '4 2' : undefined} strokeWidth={1.5} />
      return <figure className="min-w-0 flex-1 text-center">
        <svg viewBox="0 0 124 80" role="img" aria-label={name + ' clearance preview'} className="w-full">
          {rect(body, 'currentColor')}
          {rect(space, 'var(--mutiny-selection)', true)}
        </svg>
        <figcaption>{name}</figcaption>
      </figure>
    }
    const alongY = zone.face === 'left' || zone.face === 'right'
    return <div className="flex divide-x rounded-md border bg-muted/30 py-1.5 text-[11px] text-muted-foreground">
      {projection(0, 1, 'Plan')}
      {projection(alongY ? 1 : 0, 2, alongY ? 'Front' : 'Side')}
    </div>
  } catch { return null }
}

export function ClearancesPanel({ def, unit, canEdit, change }: Props) {
  const [purpose, setPurpose] = useState('service_access')
  const [active, setActive] = useState('')
  const zones = def.clearances ?? []
  const zone = zones.find(z => z.id === active) ?? zones[0]
  const params = [...def.typeParams, ...def.instanceParams]
  const update = (patch: Partial<Zone>) => {
    if (!zone || !canEdit) return
    change(zones.map(z => z === zone ? { ...z, ...patch } : z))
  }
  const overhead = zone?.face === 'top'
  const upperOrLower = overhead || zone?.face === 'bottom'
  const fixed = !!zone?.basis
  const check = (d: Dim, positive: boolean) => {
    try {
      const n = resolveDim(def, {}, d)
      if (!Number.isFinite(n) || positive && n <= 0) return 'Choose a size greater than zero.'
      return undefined
    } catch { return 'This value cannot be calculated for this size.' }
  }
  const dimension = (key: 'width' | 'height' | 'depth' | 'offset', label: string) => {
    if (!zone) return
    const optional = key === 'width' || key === 'height'
    return <div className="space-y-1.5" key={key}>
      <DimField id={'pe-zone-' + zone.id + '-' + key} label={label + ' (' + unit + ')'} params={params}
        value={zone[key] ?? 0} unit={unit} disabled={!canEdit || fixed && key !== 'offset'}
        validate={d => check(d, key !== 'offset')} onChange={v => update({ [key]: v })} />
      {optional && <Button type="button" size="xs" variant="outline" disabled={fixed}
        onClick={() => update({ [key]: undefined })}>Match part {label.toLowerCase()}</Button>}
    </div>
  }
  const size = (key: 'width' | 'height', label: string) => {
    if (!zone) return
    if (zone[key] !== undefined) return dimension(key, label)
    return <Button type="button" variant="outline" size="sm" disabled={fixed} className="w-full justify-between"
      onClick={() => {
        let value = 0
        try {
          const box = localBounds(resolveGeometry(def))
          const axis = key === 'height' ? upperOrLower ? 0 : 2 : zone.face === 'left' || zone.face === 'right' ? 0 : 1
          value = box.max[axis] - box.min[axis]
        } catch { /* An empty draft has no face to measure yet. */ }
        update({ [key]: Number.isFinite(value) && value > 0 ? value : 100 })
      }}>{label} matches part <span className="text-muted-foreground">Customize</span></Button>
  }
  return <fieldset disabled={!canEdit} className="min-w-0 space-y-3 text-xs" data-testid="part-editor-clearances">
    <div className="flex justify-between"><h3 className="text-sm font-semibold">Clearances</h3><span>{zones.length} / 12</span></div>
    <p className="leading-relaxed text-muted-foreground">Reserve space around the part. Dashed outlines show which area to keep clear.</p>
    <div className="flex items-center gap-1">
      <select value={purpose} id="pe-zone-purpose" className={select} aria-label="New clearance purpose" onChange={e => setPurpose(e.target.value)}>
        {Array.from(clearancePurposeTable().values()).map(p => <option value={p.id} key={p.id}>{p.label}</option>)}
      </select>
      <Button type="button" size="sm" variant="outline" aria-label="Add clearance" disabled={zones.length >= 12}
        data-testid="part-editor-add-clearance" onClick={() => {
          const next = newZone(purpose, zones, unit)
          change([...zones, next])
          setActive(next.id)
        }}><Plus />Add</Button>
    </div>
    {zone && <div key={zone.id} className="space-y-3 border-t pt-3">
      <div className="flex items-center gap-1">
        <select aria-label="Selected clearance" className={select} value={zone.id} onChange={e => setActive(e.target.value)}>
          {zones.map((z,i) => <option value={z.id} key={z.id}>{i + 1}. {z.name} · {capitalize(z.face)}</option>)}
        </select>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={'Remove ' + zone.name} onClick={() => {
          const remaining = zones.filter(z => z !== zone)
          change(remaining.length ? remaining : undefined)
        }}><Trash2 /></Button>
      </div>
      {preview(def, zone)}
      <div className="grid grid-cols-[1fr_5rem] gap-2">
        <label className="min-w-0 space-y-1"><span>Zone name</span>
          <Input key={zone.name} maxLength={120} defaultValue={zone.name} onBlur={e => {
            const name = e.target.value.trim()
            if (name && name !== zone.name) update({ name })
            else e.target.value = zone.name
          }} />
        </label>
        <label className="min-w-0 space-y-1"><span>Face</span>
          <select className={select} value={zone.face} disabled={zone.purpose === 'dedicated_space' || fixed} id="pe-zone-face" onChange={e => {
            const face = e.target.value as Zone['face']
            update({ face, ...(face !== 'top' ? { toStructure: undefined, endsAtSuspendedCeiling: undefined } : {}) })
          }}>
            {CLEARANCE_FACES.map(face => <option key={face} value={face}>{capitalize(face)}</option>)}
          </select>
        </label>
      </div>
      {fixed && <p className="text-muted-foreground">NEC {zone.basis?.edition} · {zone.basis?.voltageToGround} V to ground. Recalculate working space in the placed part’s properties.</p>}
      {dimension('depth', 'Depth')}
      <details className="space-y-3">
        <summary className="cursor-pointer font-medium">Width, height and offset</summary>
        {size('width', 'Width')}
        {size('height', upperOrLower ? 'Length' : 'Height')}
        {dimension('offset', 'Offset')}
        <p className="text-muted-foreground">Positive offsets shift toward the part’s {zone.face === 'front' || zone.face === 'back' ? 'left' : 'front'}.</p>
        {!upperOrLower && <label className="flex gap-2"><input type="checkbox" disabled={fixed}
          checked={!!zone.fromFloor} onChange={e => update({ fromFloor: e.target.checked })} />Measure from the floor</label>}
      </details>
      <details className="space-y-2.5">
        <summary className="cursor-pointer font-medium">Coordination rules and source</summary>
        <p>{clearancePurposeLabel(zone.purpose)}</p>
        <label className="block space-y-1"><span>Keep out</span>
          <select className={select} value={zone.excludes ?? 'solid'} onChange={e => update({ excludes: e.target.value as Zone['excludes'] })}>
            <option value="solid">All solid objects</option><option value="foreign_systems">Other systems only</option>
          </select>
        </label>
        {overhead && <>
          <label className="flex gap-2"><input type="checkbox" checked={!!zone.toStructure} onChange={e => update({ toStructure: e.target.checked })} />Stop at structure above</label>
          <label className="flex gap-2"><input type="checkbox" checked={!!zone.endsAtSuspendedCeiling} onChange={e => update({ endsAtSuspendedCeiling: e.target.checked })} />Stop at a suspended ceiling</label>
        </>}
        <label className="block space-y-1"><span>Code or installation reference</span>
          <Input key={zone.cite} defaultValue={zone.cite} maxLength={80} placeholder="e.g. Installation guide, page 4"
            onBlur={e => { const cite = e.target.value.trim() || undefined; if (cite !== zone.cite) update({ cite }) }} />
        </label>
      </details>
    </div>}
  </fieldset>
}
