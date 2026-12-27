'use client'

import { useState } from 'react'
import {
  OCCUPANTS_APPROVAL_LABELS,
  OCCUPANTS_APPROVAL_STATUSES,
  OCCUPANTS_BASIS_SOURCE_LABELS,
  OCCUPANTS_BASIS_SOURCES,
  occupancyOf,
  type Command,
  type ElementId,
  type ModelState,
  type SpaceOccupancy,
} from '@permitzip/bim-kernel'
import { requireAddOns } from '../../contracts/building-model/add-ons'
import { Alert, AlertDescription } from '../../ui/alert'
import { Button } from '../../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Textarea } from '../../ui/textarea'
import { occupancyCommand, occupancyDraft, sameApproval, type OccupancyDraft } from './occupancy-draft'

interface Props {
  /** The space whose people are open; null when closed. */
  readonly spaceId: ElementId | null
  readonly model: ModelState
  /** Why it can't be edited; null when it can. */
  readonly editReason: string | null
  readonly submit: (command: Command, undoLabel: string) => string | null
  readonly onClose: () => void
}

/** The table's count beside the design count, and why they differ: count, source, justification and approval, saved as one edit. */
export function OccupancyDialog({ spaceId, model, editReason, submit, onClose }: Props) {
  // The citation comes from the add-ons this model pins.
  const occupancy = spaceId ? requireAddOns().host.withPinnedPacks(model, () => occupancyOf(model.elements, spaceId)) : null
  return (
    <Dialog open={occupancy !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg" data-testid="occupancy-dialog">
        {occupancy ? <OccupancyForm key={occupancy.spaceId} occupancy={occupancy} editReason={editReason} submit={submit} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function OccupancyForm({ occupancy: o, editReason, submit, onClose }: Pick<Props, 'editReason' | 'submit' | 'onClose'> & { readonly occupancy: SpaceOccupancy }) {
  const [draft, setDraft] = useState<OccupancyDraft>(() => occupancyDraft(o))
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<OccupancyDraft>) => setDraft((d) => ({ ...d, ...patch }))
  const setPeople = (people: string) => {
    const nextCount = Number(people)
    if (people.trim() && draft.people.trim() && nextCount === Number(draft.people)) {
      set({ people })
      return
    }
    // The justification and approval apply only to the count they were given for.
    const approval = o.tablePeople !== null && nextCount < o.tablePeople ? 'required' : 'not_required'
    set({ people, justification: '', reference: '', approval, by: '', date: '' })
  }
  const disabled = editReason !== null
  const save = (command: Command | string, label: string) => {
    const refused = typeof command === 'string' ? command : submit(command, label)
    setError(refused)
    if (refused === null) onClose()
  }
  const count = Number(draft.people)
  const lapsed = o.approvalLapse !== null && sameApproval(o, draft)
  const below = o.tablePeople !== null && draft.people.trim() !== '' && count < o.tablePeople

  return (
    <form
      className="flex min-h-0 flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        save(occupancyCommand(o.spaceId, draft), 'Set occupants')
      }}
    >
      <DialogHeader>
        <DialogTitle>{`People in ${o.label}`}</DialogTitle>
        <DialogDescription data-testid="occupancy-statement">{o.statement}</DialogDescription>
      </DialogHeader>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Category</dt>
        <dd>{o.category?.name ?? 'No use set'}</dd>
        <dt className="text-muted-foreground">Table density</dt>
        <dd>
          {o.density ? `${o.density.per1000Ft2.toLocaleString('en-US')} per 1,000 sq ft` : 'None'}
          {o.density?.cite ? <span className="block text-xs text-muted-foreground">{o.density.cite.text}</span> : null}
          {o.density?.note ? <span className="block text-xs text-muted-foreground">{o.density.note}</span> : null}
        </dd>
        <dt className="text-muted-foreground">Table count</dt>
        <dd className="tabular-nums" data-testid="occupancy-table-count">{o.tablePeople === null ? (o.unknownReason ?? '—') : o.tablePeople.toLocaleString('en-US')}</dd>
      </dl>
      <FieldGroup className="gap-3">
        <div className="grid grid-cols-2 gap-3">
          <Field>
            <FieldLabel htmlFor="occupancy-people">Design count</FieldLabel>
            <Input id="occupancy-people" inputMode="numeric" className="tabular-nums" value={draft.people} disabled={disabled} onChange={(e) => setPeople(e.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="occupancy-source">Source</FieldLabel>
            <Select value={draft.source} disabled={disabled} onValueChange={(v) => set({ source: OCCUPANTS_BASIS_SOURCES.find((s) => s === v) ?? draft.source })}>
              <SelectTrigger id="occupancy-source">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {OCCUPANTS_BASIS_SOURCES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {OCCUPANTS_BASIS_SOURCE_LABELS[s]}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
        </div>
        <Field>
          <FieldLabel htmlFor="occupancy-justification">Justification</FieldLabel>
          <Textarea id="occupancy-justification" rows={2} maxLength={600} value={draft.justification} disabled={disabled} onChange={(e) => set({ justification: e.target.value })} />
          <FieldDescription>Prints under the ventilation table.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="occupancy-reference">Reference</FieldLabel>
          <Input id="occupancy-reference" maxLength={300} placeholder="Letter, seating plan or study" value={draft.reference} disabled={disabled} onChange={(e) => set({ reference: e.target.value })} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field className="col-span-2">
            <FieldLabel htmlFor="occupancy-approval">Approval</FieldLabel>
            <Select value={draft.approval} disabled={disabled} onValueChange={(v) => set({ approval: OCCUPANTS_APPROVAL_STATUSES.find((s) => s === v) ?? draft.approval })}>
              <SelectTrigger id="occupancy-approval">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {OCCUPANTS_APPROVAL_STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {OCCUPANTS_APPROVAL_LABELS[s]}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="occupancy-by">By</FieldLabel>
            <Input id="occupancy-by" maxLength={120} value={draft.by} disabled={disabled} onChange={(e) => set({ by: e.target.value })} />
          </Field>
          <Field>
            <FieldLabel htmlFor="occupancy-date">Date</FieldLabel>
            <Input id="occupancy-date" type="date" value={draft.date} disabled={disabled} onChange={(e) => set({ date: e.target.value })} />
          </Field>
        </div>
      </FieldGroup>
      {below && (draft.approval !== 'approved' || lapsed) ? (
        <Alert data-testid="occupancy-approval-note">
          <AlertDescription>{lapsed ? `${o.approvalLapse === 'outgrown' ? 'This approval was for a lower table count.' : 'This approval has no table count recorded.'} Once the count is approved, enter the new approval's date.` : 'Fewer people than the table needs approval.'}</AlertDescription>
        </Alert>
      ) : null}
      {error ? (
        <Alert variant="destructive" data-testid="occupancy-error">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <DialogFooter>
        {o.typed ? (
          <Button type="button" variant="outline" disabled={disabled} title={editReason ?? undefined} onClick={() => save({ type: 'edit_space', spaceId: o.spaceId, occupants: null }, 'Occupants from the use')}>
            {o.tablePeople === null ? 'Clear the count' : 'Use the table count'}
          </Button>
        ) : null}
        <Button type="submit" disabled={disabled} title={editReason ?? undefined}>
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}
