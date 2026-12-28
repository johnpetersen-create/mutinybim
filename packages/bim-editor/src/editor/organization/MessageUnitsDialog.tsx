'use client'

import { useId, useState } from 'react'
import { unitSystemOf, type ModelState, type UnitSystem } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, Label, NativeSelect } from '@permitzip/bim-ui'
import { usePortalContainer } from '../../ui/overlay-boundary'
import type { SubmitCommand } from '../views-sheets/types'

interface Props {
  readonly model: ModelState
  readonly canEdit: boolean
  readonly blockedReason: string
  readonly submit: SubmitCommand
  readonly onClose: () => void
}

export function MessageUnitsDialog({ model, canEdit, blockedReason, submit, onClose }: Props) {
  const selectId = useId()
  const portal = usePortalContainer()
  const current = unitSystemOf(model)
  const [draft, setDraft] = useState<{ unitSystem: UnitSystem; expected: UnitSystem } | null>(null)
  const [error, setError] = useState<string | null>(null)

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent container={portal}>
        <DialogHeader>
          <DialogTitle>Message units</DialogTitle>
          <DialogDescription>Choose how lengths appear in refusals, findings, Properties and linked measurements in drawing notes. Stored measurements and plain text stay the same.</DialogDescription>
        </DialogHeader>
        {!canEdit && <Alert><AlertDescription>{blockedReason}</AlertDescription></Alert>}
        <Field>
          <Label htmlFor={selectId}>Lengths in messages</Label>
          <NativeSelect id={selectId} value={draft?.unitSystem ?? current} disabled={!canEdit} onChange={(event) => {
            const unitSystem = event.currentTarget.value === 'metric' ? 'metric' : 'imperial'
            setDraft(unitSystem === current ? null : { unitSystem, expected: current })
            setError(null)
          }}>
            <option value="imperial">Feet and inches</option>
            <option value="metric">Millimetres</option>
          </NativeSelect>
        </Field>
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{canEdit ? 'Cancel' : 'Close'}</Button>
          {canEdit && <Button disabled={!draft || draft.unitSystem === current} onClick={() => {
            if (!draft || draft.unitSystem === current) return
            const refusal = submit({ type: 'set_model_unit_system', ...draft }, 'Change message units')
            if (refusal) setError(refusal)
            else onClose()
          }}>Save changes</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
