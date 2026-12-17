'use client'

import { useEffect, useRef, useState } from 'react'
import { currentPosition, formatParam, parseBranchModelId, paramNamed, paramValue, partTravelContact, positionValuesMatch, type Command, type ModelState, type ParamValue, type PartInstance, type PartTravelContact, type PartSweep, type PartTypeDefinition } from '@permitzip/bim-kernel'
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
  onShowTravel?: (enabled: boolean) => string | null
  getTravelModel?: () => ModelState | null
  onCommand: (command: Command) => string | null
}

/** The Inspector remounts this control when the selected instance or its type changes. */
export function PartPositionControls({ part, type, canEdit, onPreview, onShowTravel, getTravelModel, onCommand }: Props) {
  const [preview, setPreview] = useState<PartPositionPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const showingPreview = useRef(false)
  const [previewOnly, setPreviewOnly] = useState(false)
  const [checking, setChecking] = useState(false)
  const checkedTravel = checking && getTravelModel !== undefined
  const [status, setStatus] = useState('')
  const request = useRef<{ id: string; target: number; revision: number } | null>(null)
  const fullTravel = useRef<{ model: ModelState; sweep: PartSweep; end: number; result: PartTravelContact } | null>(null)
  useEffect(() => () => { onShowTravel?.(false) }, [onShowTravel])
  useEffect(() => () => {
    if (!showingPreview.current) return
    showingPreview.current = false
    onPreview(null)
    // Travel can keep the inspector mounted when the preview moves to another live camera.
    setPreview(null)
    request.current = null
    setPreviewOnly(false)
    setStatus('')
    setError(null)
  }, [onPreview])

  const positions = type.positions ?? []
  const savedValue = (name: string) => paramValue(type, part.values, name)
  const savedPosition = currentPosition(positions, part.positionId, savedValue)
  const values = preview ? { ...part.values, ...preview.values } : part.values
  const shown = currentPosition(positions, preview?.positionId ?? part.positionId, (name) => paramValue(type, values, name))

  const show = (next: PartPositionPreview | null) => {
    request.current = null
    setPreviewOnly(false)
    setStatus('')
    if (next && (!next.positionId || next.positionId === savedPosition?.id) && positionValuesMatch(next.values, savedValue)) next = null
    const refusal = onPreview(next) ?? null
    if (refusal && next) {
      onPreview(null)
      next = null
    }
    showingPreview.current = next !== null
    setPreview(next)
    setError(refusal)
    return !refusal
  }
  const checkedPose = (id: string, target: number, recheck = false) => {
    const model = getTravelModel?.()
    const current = model?.elements[part.id]
    const currentType = current?.kind === 'part' && model?.elements[current.typeId]
    const sweep = currentType && currentType.kind === 'part_type' && currentType.definition.positions?.find(p => p.id === id)?.sweep
    if (!model || current?.kind !== 'part' || !sweep) {
      show(null)
      setStatus(model ? 'Not checked · The part or travel is unavailable.' : 'Not checked · Travel needs the complete, synced model.')
      return null
    }
    const start = paramValue(currentType.definition, current.values, sweep.param)
    let result: PartTravelContact
    if (typeof start !== 'number') {
      result = partTravelContact(model, current, sweep, target)
    } else {
      // One whole-path proof serves all scrubs in this direction on the
      // same immutable model. Inside the bracket, check the shorter move.
      const forward = target >= start
      const end = forward ? Math.max(sweep.from, sweep.to) : Math.min(sweep.from, sweep.to)
      let proof = fullTravel.current
      if (recheck || proof?.model !== model || proof.sweep !== sweep || proof.end !== end) {
        proof = { model, sweep, end, result: partTravelContact(model, current, sweep, end) }
        fullTravel.current = proof
      }
      const whole = proof.result
      if (whole.kind === 'clear' || target === end) result = whole
      else if (whole.kind === 'contact-bracket' && (forward ? target <= whole.clearValue : target >= whole.clearValue)) result = { kind: 'clear' }
      else if (whole.kind === 'contact-bracket' && (forward ? target >= whole.contactValue : target <= whole.contactValue)) result = whole
      else result = partTravelContact(model, current, sweep, target)
    }
    if (result.kind === 'not-checked') {
      show(null)
      setStatus('Not checked · ' + result.reason)
      return null
    }
    const value = result.kind === 'clear' ? target : result.clearValue
    const next = { values: { [sweep.param]: value } }
    if (!show(next)) return null
    // A branch rebase can replace geometry without changing its numeric head.
    // Keep the preview, but never queue a revision-only Set on that branch.
    if (model.modelId && parseBranchModelId(model.modelId)) {
      setPreviewOnly(true)
      setStatus('Preview only · Switch to Main and check travel again before setting a position.')
      return null
    }
    request.current = { id, target, revision: model.revision }
    setStatus(result.kind === 'clear' ? 'Clear over the requested travel' : 'Stopped before contact · ' + result.obstacleId)
    return next
  }
  const save = () => {
    if (!preview || !canEdit || previewOnly) return
    // The obstacle may have changed in another session since the last scrub.
    let verified = preview
    if (request.current) {
      const next = checkedPose(request.current.id, request.current.target, true)
      if (!next) return
      if (Object.keys(next.values).some(name => next.values[name] !== preview.values[name])) {
        setStatus('Travel changed · Review the updated stop before setting it.')
        return
      }
      verified = next
    }
    const step: Extract<Command, { type: 'batch_edits' }>['commands'][number] = verified.positionId
      ? { type: 'set_part_position', ids: [part.id], position: verified.positionId }
      : { type: 'set_parameters', id: part.id, scope: 'instance', values: verified.values }
    // A stop checked for contact holds only on the model it was checked on: the
    // server refuses it if any edit lands first, and the stop is checked again.
    const checkedOn = request.current?.revision
    const refusal = onCommand(checkedOn === undefined ? step : { type: 'batch_edits', label: 'Set position', commands: [step], expectedHeadRevision: checkedOn })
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
            variant={shown?.id === position.id ? 'default' : 'outline'} disabled={!canEdit || checkedTravel}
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
              dir={sweep.from <= sweep.to ? 'ltr' : 'rtl'} step={checkedTravel ? 'any' : Math.abs(sweep.to - sweep.from) / 100 || 'any'}
              value={typeof driver === 'number' ? driver : sweep.from} aria-valuetext={reading} disabled={!canEdit}
              onChange={(event) => {
                const target = event.currentTarget.valueAsNumber
                // A native change event can follow the input event after React
                // has already moved the thumb back to the certified stop.
                if (checkedTravel && request.current?.id === id && target === driver) return
                if (checkedTravel) checkedPose(id, target)
                else show({ values: { ...preview?.values, [sweep.param]: target } })
              }} />
          </Field>
        )
      })}
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" data-testid="part-position-set" disabled={!canEdit || !preview || previewOnly} onClick={save}>Set</Button>
        {onShowTravel && !part.planned && positions.some((p) => p.role === 'travel' && p.sweep) && (
          <Button type="button" size="sm" variant={checking ? 'default' : 'outline'} aria-pressed={checking}
            data-testid="part-show-travel" onClick={() => {
              const refusal = onShowTravel(!checking)
              if (preview) show(null)
              setStatus('')
              setError(refusal)
              setChecking(!checking && !refusal)
            }}>Show travel</Button>
        )}
        {preview && <span role="status" className="text-xs text-(--mutiny-muted)" data-testid="part-position-preview-tell">Preview · Only you</span>}
      </div>
      {status && <output data-testid="part-contact-status">{status}</output>}
      {error && <Alert variant="destructive" data-testid="part-position-error"><AlertDescription>{error}</AlertDescription></Alert>}
    </section>
  )
}
