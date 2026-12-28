'use client'

import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, Box, Maximize2, Minimize2, PencilRuler, FlipVertical2, RotateCw, RotateCcw, X } from 'lucide-react'
import {
  localBounds, partMaterial, partGroupName, partTypeIssues, partTypeImportReport, resolveConnectors, resolveGeometry,
  serviceLabel, type ResolvedConnector,
} from '@permitzip/bim-kernel'
import { newId } from '../views-sheets/types'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import type { CatalogEntry } from '../model-session'
import { axes } from './catalog-dimensions'
import { voltageText } from '../part-editor/VoltageField'
import { PartPreview } from './PartPreview'

function size(mm: number) {
  return Math.round(mm * 10) / 10 + ' mm'
}

function portSize(c: ResolvedConnector) {
  if (c.diameter) return 'Ø ' + size(c.diameter)
  if (c.width && c.height) return Math.round(c.width) + ' × ' + size(c.height)
  return [c.voltage && voltageText(c) + ' V', c.poles && c.poles + 'P'].filter(Boolean).join(' · ')
}

function referenceUrl(value: unknown) {
  if (typeof value !== 'string') return null
  const href = value.match(/^\[.*?\]\((https:\/\/[^\s]+)\)$/)?.[1] ?? value
  try {
    const link = new URL(href)
    return link.protocol === 'https:' && !link.username && !link.password ? link.href : null
  } catch { return null }
}

export function ProductInspector({ entry, usePlan, canEdit, onPlace, onClose, stage, onExpand, placementLabel, onEdit }: {
  placementLabel?: string
  onEdit?: (entry: CatalogEntry) => void
  stage: HTMLDivElement | null
  onExpand: () => void
  entry: CatalogEntry
  canEdit: boolean
  usePlan: boolean
  onPlace: (entry: CatalogEntry) => void
  onClose: () => void
}) {
  const initial = entry.definition
  const v = initial.typeValues
  const driver = initial.typeParams.find(p => p.kind === 'length' && p.name === v.size_parameter)
  const sizes = String(v.size_options_mm ?? '').split(',').map(Number).filter(n => n > 0 && Number.isFinite(n))
  const allowance = initial.typeParams.find(p => p.name === 'service_depth' && p.kind === 'length')
  const [depth, setDepth] = useState(String(v.service_depth ?? ''))
  const [nominal, setNominal] = useState(Number(driver && v[driver.name]))
  const [angle, setAngle] = useState(0)
  const [section, setSection] = useState<'Overview' | 'Ports' | 'Specs'>('Overview')
  const [port, setPort] = useState<string>()
  const href = referenceUrl(v.cut_sheet)
  const invalid = allowance && (!Number.isFinite(Number(depth)) || Number(depth) < (allowance.min ?? 25) || Number(depth) > (allowance.max ?? 6000))
  const definition = useMemo(() => {
    const values = { ...initial.typeValues }
    const changes: string[] = []
    if (driver && nominal !== values[driver.name] && Number.isFinite(nominal)) {
      values[driver.name] = nominal
      const selection = String(values.size_options_mm).split(',').map(Number).indexOf(nominal)
      const connection = String(values.connection_types_by_size ?? '').split(',')[selection]
      if (connection) values.default_connection_type = connection
      changes.push(driver.label + ' ' + size(nominal))
    }
    if (allowance && !invalid && Number(depth) !== values.service_depth) {
      values.service_depth = Number(depth)
      changes.push(size(Number(depth)) + ' access')
    }
    if (!changes.length) return initial
    return { ...initial, typeValues: values, typeName: (initial.typeName + ' · ' + changes.join(' · ')).slice(0, 200) }
  }, [initial, driver, nominal, depth, invalid, allowance])
  const preview = useMemo(() => {
    try {
      const geometry = resolveGeometry(definition)
      const { min, max } = localBounds(geometry)
      const extent = axes.map(i => Math.round(max[i] - min[i])).join(' × ') + ' mm'
      const materials = [...new Set(geometry.map(g => g.material ?? String(v.material_id ?? '')))].filter(Boolean)
      const ports = resolveConnectors(definition)
      const warning = definition !== initial ? partTypeIssues(definition)[0]?.message ?? partTypeImportReport(definition).problems[0]?.message : null
      return { extent, materials, ports, warning }
    } catch { return null }
  }, [definition, initial, v])
  function place() {
    if (invalid || !preview || preview.warning) return
    // A configured size pins a distinct type on first placement. Never
    // change an existing project's type or all instances sharing it.
    onPlace(definition === initial ? entry : { typeId: newId('part-type'), definition, inModel: false, categoryLabel: entry.categoryLabel })
  }
  const activePort = port ?? preview?.ports[0]?.id
  return (
    <section className="flex h-full min-h-0 flex-col bg-background text-xs" aria-label="Product details">
      {stage && createPortal(<>
        <div className="flex items-center gap-3 px-5 py-4">
          <h2 className="text-base font-semibold">{initial.typeName}</h2>
          <span className="ml-auto text-muted-foreground tabular-nums">{preview?.extent}</span>
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center [container-type:size]">
          <PartPreview large definition={definition} angle={angle} port={section === 'Ports' ? activePort : undefined} className="aspect-[1.5] w-[min(94%,141cqh)]" />
        </div>
        <div className="px-5 py-4 text-center font-medium">{section === 'Ports' ? preview?.ports.find(c => c.id === activePort)?.label : partGroupName(initial)}</div>
      </>, stage)}
      <div className="flex items-center justify-between gap-1 px-3 pt-2">
        <span className="min-w-0 flex-1 truncate font-semibold">{entry.categoryLabel}</span>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Rotate left" onClick={() => setAngle(a => (a & 4) + ((a+3)%4))}><RotateCcw /></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Rotate right" onClick={() => setAngle(a => (a & 4) + ((a+1)%4))}><RotateCw /></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="View opposite side" aria-pressed={angle >= 4} onClick={() => setAngle(a => a ^ 4)}><FlipVertical2 /></Button>
        <Button type="button" variant="ghost" size="icon-sm" className="hidden lg:inline-flex" aria-label={stage ? 'Show results grid' : 'Enlarge preview'} onClick={onExpand}>{stage ? <Minimize2 /> : <Maximize2 />}</Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Close product details" className="lg:hidden" onClick={onClose}><X /></Button>
      </div>
      <div className="shrink-0 px-3 py-2">
        <PartPreview definition={definition} angle={angle} port={section === 'Ports' ? activePort : undefined} className={'mx-auto aspect-[1.5] w-full max-w-[36vh]' + (stage ? ' lg:hidden' : '')} />
        <h2 className="mt-2 text-sm font-semibold">{partGroupName(initial)}</h2>
        <div className="mt-1 break-words text-muted-foreground">{initial.typeName}</div>
      </div>
      <div className="flex shrink-0 gap-3 border-b px-3">
        {(['Overview','Ports','Specs'] as const).map(t => <Button type="button" variant="ghost" size="sm" key={t} onClick={() => setSection(t)} aria-pressed={section === t} className="h-auto rounded-none border-b-2 border-transparent px-0 py-2 text-xs font-medium text-muted-foreground hover:bg-transparent aria-pressed:border-(--mutiny-selection) aria-pressed:text-foreground">
          {t}{t === 'Ports' && ' (' + initial.connectors.length + ')'}
        </Button>)}
      </div>
      <div key={section} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        {section === 'Overview' && <>
          {preview && <div><div className="mb-1 text-muted-foreground">Model extents · X × Y × Z</div><strong className="tabular-nums">{preview.extent}</strong></div>}
          {driver && sizes.length > 0 && <label className="flex flex-col gap-1">
            <span>{driver.label}</span>
            <Select value={String(nominal)} onValueChange={val => setNominal(Number(val))}>
              <SelectTrigger size="sm" aria-label={driver.label} className="h-8 w-full text-xs tabular-nums">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {sizes.map(mm => <SelectItem key={mm} value={String(mm)}>{size(mm)} · {+(mm / 25.4).toFixed(3)} in</SelectItem>)}
              </SelectContent>
            </Select>
          </label>}
          {allowance && <label className="flex flex-col gap-1">
            <span>{allowance.label} (mm)</span>
            <Input aria-label="Service allowance in mm" type="number" step="any" min={allowance.min} max={allowance.max} aria-invalid={invalid} className="h-8 w-full rounded-md px-2 text-xs md:text-xs tabular-nums aria-invalid:border-destructive" value={depth} onChange={e => setDepth(e.target.value)} />
          </label>}
          <p className="leading-relaxed text-muted-foreground">{String(v.reference_notes ?? initial.description ?? '')}</p>
          {preview?.materials.map(id => {
            const material = partMaterial(definition, id)
            return <div className="flex items-center gap-2" key={id}><span className="size-3 shrink-0 rounded-sm border" style={{ backgroundColor: material?.color }} />{material?.name ?? id}</div>
          })}
        </>}
        {section === 'Ports' && <div className="flex flex-col gap-1">
          {preview?.ports.map(c => <Button key={c.id} type="button" variant="ghost" size="sm" className="flex h-auto w-full flex-col items-stretch justify-start gap-1 rounded-md border border-transparent p-2 text-left text-xs font-normal whitespace-normal hover:bg-muted aria-pressed:border-(--mutiny-selection) aria-pressed:bg-(--mutiny-accent-subtle)" aria-pressed={activePort === c.id} onClick={() => setPort(c.id)}>
            <span className="flex w-full items-baseline justify-between gap-1"><strong>{c.label}</strong><span className="shrink-0 tabular-nums">{portSize(c)}</span></span>
            <span className="text-muted-foreground">{[serviceLabel(c.systemKind), c.flowDirection, c.endType?.split('.').pop()?.replaceAll('_',' '), c.openAsDesigned && 'Open by design'].filter(Boolean).join(' · ')}</span>
            {activePort === c.id && <span className="tabular-nums">X, Y, Z · {c.position.map(n => +n.toFixed(1)).join(', ')} mm</span>}
          </Button>)}
          {!initial.connectors.length && <p>This part has no ports.</p>}
        </div>}
        {section === 'Specs' && <dl className="flex flex-col gap-2">
          {definition.typeParams.filter(p => !['reference_type','cut_sheet','reference_notes','size_options_mm','size_parameter','retain_base','connection_types_by_size'].includes(p.name)).map(p => {
            const val = definition.typeValues[p.name] ?? p.default
            return val == null ? null : <div key={p.name} className="flex justify-between gap-2 border-b pb-2"><dt className="text-muted-foreground">{p.label}</dt><dd className="max-w-[55%] text-right break-words">{typeof val === 'number' ? +val.toFixed(3) : String(val)} {p.unit !== 'none' && p.unit}</dd></div>
          })}
        </dl>}
      </div>
      <div className="flex shrink-0 flex-col gap-2 border-t p-3">
        {href && <a href={href} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 font-medium hover:underline">Manufacturer literature <ArrowUpRight className="size-3.5" /></a>}
        {invalid || !preview || preview.warning ? <div role="alert">{invalid ? 'Choose a service allowance between '+allowance?.min+' and '+allowance?.max+' mm.' : preview?.warning ?? 'Check the part geometry before placing.'}</div> :
          definition !== initial && <p>Placing creates a new size in this project.</p>}
        {placementLabel && <div className="truncate text-muted-foreground" title={placementLabel}>Place in <strong>{placementLabel}</strong></div>}
        <div className="flex flex-wrap gap-1.5">
          {onEdit && <Button type="button" variant="outline" className="flex-1" onClick={() => onEdit({ ...entry, definition })}><PencilRuler />Edit a copy</Button>}
          <Button type="button" className="flex-1" disabled={!canEdit || !!invalid || !preview || !!preview.warning} onClick={place}><Box />{usePlan ? 'Place in plan' : 'Place part'}</Button>
        </div>
      </div>
    </section>
  )
}
