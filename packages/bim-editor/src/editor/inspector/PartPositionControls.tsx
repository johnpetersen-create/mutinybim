'use client'

import { useEffect, useRef, useState } from 'react'
import { currentPosition, formatParam, paramNamed, paramValue, positionValuesMatch, type Command, type ParamValue, type PartInstance, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, Button, Field, Input, Label } from '@permitzip/bim-ui'

export interface PartPositionPreview {
  values: Record<string, ParamValue>
  positionId?: string
}

interface Props {
  part: PartInstance
  type: PartTypeDefinition
  canEdit: boolean
  onPreview: (preview: PartPositionPreview | null) => string | null
  onCommand: (command: Command) => string | null
}

/** The Inspector remounts this control when the selected instance or its type changes. */
export function PartPositionControls({ part, type, canEdit, onPreview, onCommand }: Props) {
  const [preview, setPreview] = useState<PartPositionPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const showingPreview = useRef(false)
  useEffect(() => () => {
    if (showingPreview.current) onPreview(null)
  }, [onPreview])

  const positions = type.positions ?? []
  const savedValue = (name: string) => paramValue(type, part.values, name)
  const savedPosition = currentPosition(positions, part.positionId, savedValue)
  const values = preview ? { ...part.values, ...preview.values } : part.values
  const shown = currentPosition(positions, preview?.positionId ?? part.positionId, (name) => paramValue(type, values, name))

  const show = (next: PartPositionPreview | null) => {
    if (next && (!next.positionId || next.positionId === savedPosition?.id) && positionValuesMatch(next.values, savedValue)) next = null
    showingPreview.current = next !== null
    setPreview(next)
    setError(onPreview(next) ?? null)
  }
  const save = () => {
    if (!preview || !canEdit) return
    const refusal = onCommand(preview.positionId
      ? { type: 'set_part_position', ids: [part.id], position: preview.positionId }
      : { type: 'set_parameters', id: part.id, scope: 'instance', values: preview.values })
    if (refusal) setError(refusal)
    else show(null)
  }

  return (
    <section className="flex flex-col gap-2" aria-label="Position" data-testid="part-position-controls"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !preview) return
        event.preventDefault()
        event.stopPropagation()
        show(null)
      }}>
      <span className="text-sm font-medium">Position</span>
      <div className="flex flex-wrap gap-2">
        {positions.filter((position) => position.role !== 'travel').map((position) => (
          <Button key={position.id} type="button" size="sm" title={position.name}
            data-testid={`part-position-${position.id}`} aria-pressed={shown?.id === position.id}
            variant={shown?.id === position.id ? 'default' : 'outline'} disabled={!canEdit}
            onClick={() => show({ values: position.values ?? {}, positionId: position.id })}>
            {position.role === 'open' ? 'Open' : position.role === 'closed' ? 'Closed' : position.name}
          </Button>
        ))}
      </div>
      {positions.map(({ id, name, sweep }) => {
        if (!sweep) return null
        const report = sweep.reportAs ?? sweep.param
        const def = paramNamed(type, report)
        const driver = paramValue(type, values, sweep.param)
        const value = paramValue(type, values, report)
        const reading = value === undefined ? '—' : formatParam(def, value)
        const inputId = `part-travel-${part.id}-${id}`
        return (
          <Field key={id}>
            <div className="flex items-baseline justify-between gap-2">
              <Label htmlFor={inputId}>{def?.label ?? name}</Label>
              <output htmlFor={inputId} data-testid={`part-travel-value-${id}`}>{reading}</output>
            </div>
            <Input id={inputId} type="range" data-testid={`part-travel-slider-${id}`}
              min={Math.min(sweep.from, sweep.to)} max={Math.max(sweep.from, sweep.to)}
              dir={sweep.from <= sweep.to ? 'ltr' : 'rtl'} step={Math.abs(sweep.to - sweep.from) / 100 || 'any'}
              value={typeof driver === 'number' ? driver : sweep.from} aria-valuetext={reading} disabled={!canEdit}
              onChange={(event) => show({ values: { ...preview?.values, [sweep.param]: event.currentTarget.valueAsNumber } })} />
          </Field>
        )
      })}
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" data-testid="part-position-set" disabled={!canEdit || !preview} onClick={save}>Set</Button>
        {preview && <span role="status" className="text-xs text-(--mutiny-muted)" data-testid="part-position-preview-tell">Preview · Only you</span>}
      </div>
      {error && <Alert variant="destructive" data-testid="part-position-error"><AlertDescription>{error}</AlertDescription></Alert>}
    </section>
  )
}
