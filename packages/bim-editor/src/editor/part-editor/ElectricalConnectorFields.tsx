'use client'

import type { ParamDef, PartConnector } from '@permitzip/bim-kernel'
import { LoadClassField, continuousDefault } from './LoadClassField'
import { Checkbox } from '../../ui/checkbox'
import { Field, FieldLabel } from '../../ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { VoltageField, type VoltageValidity } from './VoltageField'
import { DimField } from './DimField'

/**
 * A power connector's electrical fields: voltage, poles, design load, load
 * class, continuous and motor horsepower. These are what circuiting checks
 * (voltage and poles against the panel) and what the load totals count
 * (load, class, continuous at 125%, a motor through the code's tables).
 * Numbers or the part's own parameters, like every other connector field.
 */
export function ElectricalConnectorFields({ connector, params, disabled, onChange, report }: { report?: VoltageValidity; connector: PartConnector; params: readonly ParamDef[]; disabled: boolean; onChange: (patch: Partial<PartConnector>) => void }) {
  const id = connector.id
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid={`pe-c-${id}-electrical`}>
      <VoltageField id={`pe-c-${id}-voltage`} connector={connector} params={params} disabled={disabled} onChange={onChange} report={report} />
      <Field>
        <FieldLabel htmlFor={`pe-c-${id}-poles`}>Poles</FieldLabel>
        <Select value={String(connector.poles ?? 1)} onValueChange={(v) => onChange({ poles: Number(v) })} disabled={disabled}>
          <SelectTrigger id={`pe-c-${id}-poles`} size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="1">1 pole (line to neutral)</SelectItem>
              <SelectItem value="2">2 poles (line to line)</SelectItem>
              <SelectItem value="3">3 poles (3-phase)</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      <DimField inline id={`pe-c-${id}-load`} label="Load (VA)" unit="number" value={connector.flow ?? 0} params={params} disabled={disabled} onChange={(dim) => onChange({ flow: dim })} />
      <LoadClassField id={`pe-c-${id}-class`} value={connector.loadClass} disabled={disabled} change={loadClass => onChange({ loadClass })} />
      <DimField inline id={`pe-c-${id}-hp`} label="Motor (hp)" unit="number" value={connector.motorHp ?? 0} params={params} disabled={disabled} onChange={(dim) => onChange({ motorHp: dim === 0 ? undefined : dim })} />
      <Field orientation="horizontal" className="items-center self-end pb-1">
        <Checkbox id={`pe-c-${id}-continuous`} checked={connector.continuous ?? continuousDefault(connector.loadClass)} disabled={disabled} onCheckedChange={(v) => onChange({ continuous: v === true })} aria-label="Runs 3 hours or more (continuous, sized at 125%)" />
        <FieldLabel htmlFor={`pe-c-${id}-continuous`} className="text-xs font-normal">
          Continuous (3 h or more)
        </FieldLabel>
      </Field>
    </div>
  )
}
