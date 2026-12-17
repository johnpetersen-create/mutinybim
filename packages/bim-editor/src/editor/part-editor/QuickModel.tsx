'use client'

import { useState } from 'react'
import { Cable, Droplet, Flame, Minus, Plus, Wind, Zap } from 'lucide-react'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { MM_PER_IN, removeConnector, setTypeValue, sizedDefinition, type Draft } from './draft'
import { PORT_DRAG_TYPE, services, starterAxes, starterProfile, type QuickService } from './quick-model'

export function DrawingUnits({ unit, onChange }: { unit: 'in' | 'mm'; onChange: (unit: 'in' | 'mm') => void }) {
  return (
    <div role="group" aria-label="Drawing units" className="flex shrink-0 rounded-md bg-muted p-0.5">
      {(['in', 'mm'] as const).map(u => <Button key={u} type="button" variant="ghost" size="xs" aria-pressed={unit === u}
        className="aria-pressed:bg-background aria-pressed:shadow-sm" onClick={() => onChange(u)}>{u}</Button>)}
    </div>
  )
}

interface Props {
  unit?: 'in' | 'mm'
  draft: Draft
  edit: (change: (d: Draft) => Draft) => void
  canEdit: boolean
  service: QuickService | null
  choose: (service: QuickService | null) => void
  onConnectors: () => void
  onSelectPort?: (id: string) => void
  onPortDrag?: (id: string | null) => void
  surfacePlacement?: boolean
  hasBody: boolean
}

export function QuickModel({ unit = 'in', draft, edit, canEdit, service, choose, onConnectors, onSelectPort, onPortDrag, hasBody, surfacePlacement = true }: Props) {
  const [warning, setWarning] = useState('')
  const factor = unit === 'in' ? MM_PER_IN : 1
  const step = unit === 'in' ? 1 : 10
  const profile = starterProfile(draft)
  const drivers = starterAxes(draft)
  const diameter = profile === 'cylinder' ? drivers[0] : null
  const sized = sizedDefinition(draft)
  const dimensions = sized.typeParams.filter(p => p.kind === 'length' && !p.formula &&
    typeof sized.typeValues[p.name] === 'number' && !(profile === 'cylinder' && !drivers.includes(p.name) && ['length','width','height'].includes(p.name)))
  return <>
    {dimensions.length > 0 && <section className="flex flex-col gap-2.5">
      <h3 className="text-sm font-semibold">Dimensions</h3>
      {dimensions.map(p => {
        const label = p.name === diameter ? p.name === 'width' ? 'Diameter' : 'Ø ' + p.label : p.label
        const mm = Number(sized.typeValues[p.name])
        const shown = +(mm / factor).toFixed(3)
        const valid = (next: number) => Number.isFinite(next) && next >= (p.min ?? -Infinity) && next <= (p.max ?? Infinity)
        const commit = (next: number) => {
          if (!valid(next)) {
            setWarning(label + ' is outside the allowed range. The previous value was kept.')
            return
          }
          setWarning('')
          if (next !== mm) edit(d => setTypeValue(d, d.typeName, p.name, next))
        }
        return <div key={p.name} className="grid grid-cols-[1fr_auto_5rem_auto] items-center gap-1.5">
          <label htmlFor={'pe-quick-' + p.name} className="truncate text-xs" title={label}>{label}</label>
          <Button type="button" size="icon-sm" variant="outline" aria-label={'Decrease ' + label} disabled={!canEdit || !valid(mm - step * factor)} onClick={() => commit(mm - step * factor)}><Minus /></Button>
          <Input key={draft.typeName + unit + shown} id={'pe-quick-' + p.name} type="number" defaultValue={shown} step="any" disabled={!canEdit}
            className="h-8 px-1 text-center text-xs tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
            onKeyDown={e => {
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.value = String(shown); e.currentTarget.blur() }
            }}
            onBlur={e => {
              const n = e.target.valueAsNumber
              commit(n === shown ? mm : +(n * factor).toFixed(5))
              e.target.value = String(shown)
            }} />
          <Button type="button" size="icon-sm" variant="outline" aria-label={'Increase ' + label} disabled={!canEdit || !valid(mm + step * factor)} onClick={() => commit(mm + step * factor)}><Plus /></Button>
        </div>
      })}
      {warning && <p role="alert" className="text-xs text-destructive">{warning}</p>}
    </section>}
    {hasBody && <>
      {!!dimensions.length && <hr />}
      {surfacePlacement && <ConnectionShelf canEdit={canEdit} service={service} choose={choose} />}
      <section className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-medium">Connections ({sized.connectors.length})</h3>
          <Button type="button" size="xs" variant="ghost" onClick={onConnectors}>Edit details</Button>
        </div>
        {surfacePlacement && canEdit && !!sized.connectors.length && <p className="text-xs text-muted-foreground">Drag a connection to move it. Click for details.</p>}
        {sized.connectors.map(c => <div key={c.id} className="flex items-center gap-2 text-xs">
          <Button type="button" variant="ghost" size="sm" className="h-auto min-w-0 flex-1 justify-start gap-2 rounded px-1 py-1 text-left text-xs font-normal [&[draggable=true]]:cursor-grab"
            data-testid={'pe-move-' + c.id} draggable={surfacePlacement && canEdit && !!onPortDrag}
            title={canEdit && surfacePlacement ? 'Drag onto the part to move or click to edit' : 'View connection'}
            onClick={() => onSelectPort ? onSelectPort(c.id) : onConnectors()}
            onDragStart={e => {
              if (!canEdit || !onPortDrag) { e.preventDefault(); return }
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData(PORT_DRAG_TYPE, c.id)
              onPortDrag(c.id)
            }}
            onDragEnd={() => onPortDrag?.(null)}>
            <Cable className="shrink-0 text-success-600" />
            <span className="truncate">{c.label}</span>
          </Button>
          <Button type="button" size="icon-sm" variant="ghost" disabled={!canEdit} aria-label={'Remove ' + c.label} onClick={() => edit(d => removeConnector(d, c.id))}><Minus /></Button>
        </div>)}
      </section>
    </>}
  </>
}

export function ConnectionShelf({ canEdit, service, choose }: Pick<Props, 'canEdit' | 'service' | 'choose'>) {
  return <section className="flex flex-col gap-2 border-b pb-3">
    <h3 className="text-sm font-semibold">Add a connection</h3>
    <p className="text-xs leading-relaxed text-muted-foreground">Drag a service onto a surface, or select it and click the part.</p>
    <div className="grid grid-cols-2 gap-1.5">
      {services.map(s => {
        const Icon = s.domain === 'electrical' ? Zap : s.domain === 'duct' ? Wind : s.systemKind === 'natural_gas' ? Flame : Droplet
        return <Button key={s.systemKind} type="button" size="sm" variant="outline" disabled={!canEdit} aria-pressed={s === service}
          data-testid={'pe-service-' + s.systemKind} className="min-w-0 cursor-grab justify-start gap-2 px-2 text-xs aria-pressed:border-primary aria-pressed:bg-(--mutiny-accent-subtle)"
          draggable={canEdit}
          onDragStart={e => { e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('application/x-mutiny-service', s.systemKind); choose(s) }}
          onDragEnd={() => choose(null)}
          onClick={() => choose(s === service ? null : s)}>
          <Icon className="text-muted-foreground" />{s.label}
        </Button>
      })}
    </div>
  </section>
}
