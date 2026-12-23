'use client'

import { useId, useState } from 'react'
import { resolveViewProps, type ModelState, type Vec2 } from '@permitzip/bim-kernel'
import { bendKey, resolveCircuitGraphics, withCircuitChamferRadius, type CircuitJoinOnPaper } from '@permitzip/bim-pack-electrical'
import { Button } from '../../ui/button'
import { Field, FieldDescription, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import type { ModelEditBridge } from '../view-input/bridge'

export interface WireSelection extends Pick<CircuitJoinOnPaper, 'linkId' | 'a' | 'b' | 'name'> {
  readonly kind: 'wire'
  readonly viewId: string
  readonly at: Vec2
}

export function matchesWire(wire: WireSelection, join: CircuitJoinOnPaper) {
  return join.style === 'chamfered' && join.linkId === wire.linkId &&
    ((join.a === wire.a && join.b === wire.b) || (join.a === wire.b && join.b === wire.a))
}

interface RadiusProps {
  readonly scope: 'view' | 'wire'
  readonly value: number | undefined
  readonly inherited?: number
  readonly disabled: boolean
  readonly onChange: (mm: number | null) => void
}

/** A blank stored value follows the view (or automatic rounding). Reset is explicit. */
export function WireRadiusField({ scope, value, inherited, disabled, onChange }: RadiusProps) {
  const id = useId()
  const [draft, setDraft] = useState<string | null>(null)
  const wire = scope === 'wire'
  const mm = Number(draft)
  const invalid = draft !== null && (!(mm > 0) || !Number.isFinite(mm))
  const reset = wire ? 'Reset to view default' : 'Use automatic radius'
  const source = inherited === undefined ? 'Automatic' : String(inherited)
  function commit() {
    if (disabled || draft === null || invalid) return
    setDraft(null)
    if (mm !== value) onChange(mm)
  }

  return (
    <Field>
      <FieldLabel htmlFor={id}>{wire ? 'Wire radius' : 'Default wire radius'} (mm on paper)</FieldLabel>
      <Input
        id={id}
        inputMode="decimal"
        type="number"
        step="any"
        min="0"
        disabled={disabled}
        aria-invalid={invalid}
        aria-describedby={id + '-help'}
        placeholder={source}
        value={draft ?? value ?? ''}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => {
          if (e.relatedTarget?.id !== id + '-reset') commit()
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== 'Escape') return
          e.preventDefault()
          e.stopPropagation()
          if (e.key === 'Escape') setDraft(null)
          else commit()
        }}
      />
      <FieldDescription id={id + '-help'} className="text-xs">
        {invalid ? <span role="alert" className="text-destructive">Enter a radius greater than zero.</span> :
          wire ? <>View default · {source}{inherited !== undefined && ' mm'}. {value === undefined ? 'This wire follows the view.' : 'This wire has its own radius.'}</> :
          'Applies to chamfered wires and switch legs without an override.'}
      </FieldDescription>
      <Button
        type="button"
        id={id + '-reset'}
        size="sm"
        variant="outline"
        disabled={disabled || (value === undefined && draft === null)}
        onClick={() => {
          setDraft(null)
          if (value !== undefined) onChange(null)
        }}
      >
        {reset}
      </Button>
    </Field>
  )
}

/** Read the latest hint after undo, redo or a peer edit. Never write the whole view captured at pick time. */
export function WireProperties({ model, wire, bridge }: {
  model: ModelState
  wire: WireSelection
  bridge: Pick<ModelEditBridge, 'submit' | 'canEdit' | 'blockedReason'>
}) {
  const [error, setError] = useState<string | null>(null)
  const raw = model.elements[wire.viewId]
  if (raw?.kind !== 'view' || raw.deleted) return null
  const { props } = resolveViewProps(model.elements, raw)
  const settings = resolveCircuitGraphics({ ...raw, props })
  if (settings.style !== 'chamfered') return null
  const value = settings.hints[wire.linkId]?.chamferRadiiMm?.[bendKey(wire.a, wire.b)]
  return (
    <div className="flex flex-col gap-3" data-testid="wire-properties">
      <div>
        <h3 className="text-sm font-semibold">Wire properties</h3>
        <p className="text-xs text-muted-foreground">{wire.name} · Selected wire only</p>
      </div>
      <WireRadiusField
        key={String(value)}
        scope="wire"
        value={value}
        inherited={settings.chamferRadiusMm}
        disabled={!bridge.canEdit}
        onChange={(radius) => {
          const circuitGraphics = withCircuitChamferRadius(raw, wire.linkId, wire.a, wire.b, radius)
          setError(bridge.submit({ type: 'set_view_properties', viewId: raw.id, props: { circuitGraphics } },
            radius === null ? 'reset wire radius' : 'change wire radius'))
        }}
      />
      <FieldDescription className="text-xs">Short runs can limit the printed radius. Drag the wire to give its corners more room.</FieldDescription>
      {!bridge.canEdit && <FieldDescription>{bridge.blockedReason}</FieldDescription>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  )
}
