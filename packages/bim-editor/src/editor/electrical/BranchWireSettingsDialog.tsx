'use client'

import { useId, useMemo, useState } from 'react'
import { parseConductorSize, sizeLabel } from '@permitzip/bim-calc'
import type { ModelState } from '@permitzip/bim-kernel'
import { branchCopperChoices, branchVoltageDropText, branchWireSettingsCommand, DEFAULT_BRANCH_WIRE_SETTINGS, readBranchWireSettings, reviewBranchWires, type BranchWireSettings } from '@permitzip/bim-pack-electrical'
import { Alert, AlertDescription, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, FieldHint, Input, Label, NativeSelect } from '@permitzip/bim-ui'
import { usePortalContainer } from '../../ui/overlay-boundary'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../ui/table'
import { newElementId } from '../placement'
import type { SubmitCommand } from '../views-sheets/types'

const ratings = [15, 20, 30] as const
const pageSize = 8

function wireLabel(raw: string) {
  const size = parseConductorSize(raw)
  return size ? sizeLabel(size) : raw
}

function sameSettings(a: BranchWireSettings, b: BranchWireSettings) {
  return a.dropPct === b.dropPct && ratings.every(aRating => a.copper[aRating] === b.copper[aRating])
}

/** Review the saved project only. Don't recalculate every circuit on each keystroke. */
function CircuitReview({ model, target, onEdit }: { model: ModelState; target: number; onEdit: Props['onEditCircuit'] }) {
  const [page, setPage] = useState(0)
  const rows = useMemo(() => {
    const all = reviewBranchWires(model)
    const flagged = all.filter(row => row.issues.length)
    // Show known deviations before circuits missing a length or load.
    const deviation = (row: typeof all[number]) => row.actual !== row.baseline || row.dropPct !== null
    return [...flagged.filter(deviation), ...flagged.filter(row => !deviation(row)), ...all.filter(row => !row.issues.length)]
  }, [model])
  const last = Math.max(0, Math.ceil(rows.length / pageSize) - 1)
  const start = Math.min(page, last) * pageSize
  return (
    <section className="grid min-w-0 gap-2" aria-label="Branch circuit review">
      <h3 className="text-sm font-semibold">Saved circuits · {target}% voltage drop target</h3>
      {rows.length === 0 ? <FieldHint>No matching copper branch circuits to review.</FieldHint> : (
        <>
          <div className="max-h-[36vh] overflow-auto">
            <Table aria-label="Branch wire review">
              <TableHeader>
                <TableRow>
                  <TableHead>Circuit</TableHead><TableHead>Breaker</TableHead>
                  <TableHead>Minimum</TableHead><TableHead>Wire</TableHead>
                  <TableHead>Drop</TableHead><TableHead>Advisories</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.slice(start, start + pageSize).map(row => (
                  <TableRow key={row.linkId}>
                    <TableCell className="whitespace-nowrap font-medium">
                      {onEdit ? (
                        <Button variant="link" size="sm" className="h-auto p-0 underline" aria-label={`Edit circuit ${row.name}`} onClick={() => onEdit(row.linkId)}>
                          {row.name}
                        </Button>
                      ) : row.name}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{row.ratingA} A</TableCell>
                    <TableCell>{wireLabel(row.baseline)}</TableCell>
                    <TableCell>{wireLabel(row.actual)}</TableCell>
                    <TableCell>{row.dropPct === null ? 'Unknown' : branchVoltageDropText(row.dropPct, target)}</TableCell>
                    <TableCell>{row.issues.length ? row.issues.join(' ') : 'None'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {last > 0 && (
            <div className="flex items-center justify-end gap-2">
              <FieldHint>{start + 1}–{Math.min(rows.length, start + pageSize)} of {rows.length}</FieldHint>
              <Button size="sm" variant="outline" disabled={start === 0} onClick={() => setPage(start / pageSize - 1)}>Previous</Button>
              <Button size="sm" variant="outline" disabled={start === last * pageSize} onClick={() => setPage(start / pageSize + 1)}>Next</Button>
            </div>
          )}
        </>
      )}
    </section>
  )
}

interface Props {
  readonly model: ModelState
  readonly actorName: string
  readonly editBlocked: string | null
  readonly submit: SubmitCommand
  readonly onClose: () => void
  readonly onEditCircuit?: (linkId: string) => void
}

interface Draft {
  readonly original: BranchWireSettings
  readonly copper: BranchWireSettings['copper']
  readonly drop: string
}

export function BranchWireSettingsDialog({ model, actorName, editBlocked, submit, onClose, onEditCircuit }: Props) {
  const id = useId()
  const portal = usePortalContainer()
  const saved = useMemo(() => readBranchWireSettings(model.elements), [model.elements])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState<string | null>(null)
  const copper = draft?.copper ?? saved.copper
  const drop = draft?.drop ?? String(saved.dropPct)
  const settings = { copper, dropPct: Number(drop) }
  const stale = draft && !sameSettings(draft.original, saved)
  const blocked = editBlocked ?? (stale ? 'Project wire sizes changed while you were editing. Close and reopen to use the latest values.' : null)
  const change = (next: Draft['copper'], value: string) => {
    setError(null)
    setDraft(sameSettings({ copper: next, dropPct: Number(value) }, saved) && value === String(saved.dropPct)
      ? null : { original: draft?.original ?? saved, copper: next, drop: value })
  }
  const save = () => {
    if (blocked !== null || !draft || sameSettings(saved, settings)) return
    if (!(settings.dropPct > 0 && settings.dropPct <= 10)) {
      setError('Enter a voltage drop target above 0% and no more than 10%.')
      return
    }
    try {
      const command = branchWireSettingsCommand(model.elements, settings, {
        id: newElementId('branch-wire'), decidedBy: actorName, decidedAt: new Date().toISOString(),
        reasoning: 'Project copper wire minimums and voltage drop target for branch circuits.',
      })
      const refusal = submit(command, 'Set branch wire sizes')
      setError(refusal)
      if (!refusal) setDraft(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Check the copper sizes and voltage drop target.')
    }
  }

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent container={portal} className="max-w-3xl" data-testid="branch-wire-settings">
        <DialogHeader>
          <DialogTitle>Branch wire sizes</DialogTitle>
          <DialogDescription>
            Set the minimum copper size for each breaker across this project. Circuits with a manual wire size keep it.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {ratings.map(rating => (
            <Field key={rating}>
              <Label htmlFor={`${id}-${rating}`}>{rating} A copper</Label>
              <NativeSelect id={`${id}-${rating}`} disabled={blocked !== null} value={copper[rating]}
                onChange={event => change({ ...copper, [rating]: event.currentTarget.value }, drop)}>
                {branchCopperChoices(rating).map(size => <option key={size} value={size}>{wireLabel(size)} AWG</option>)}
              </NativeSelect>
            </Field>
          ))}
          <Field>
            <Label htmlFor={id}>Voltage drop target (%)</Label>
            <Input id={id} type="number" min="0" max="10" step="any" disabled={blocked !== null} value={drop} onChange={event => change(copper, event.currentTarget.value)} />
          </Field>
        </div>
        <FieldHint>Voltage drop assumes the full load at the end of the run. Use Edit circuit to set the one-way length or override a wire size.</FieldHint>
        <CircuitReview model={model} target={saved.dropPct} onEdit={blocked === null && !draft ? onEditCircuit : undefined} />
        {(blocked || error) && <Alert variant={blocked ? 'default' : 'destructive'}><AlertDescription>{blocked ?? error}</AlertDescription></Alert>}
        <DialogFooter>
          {blocked === null && (
            <Button variant="ghost" className="sm:mr-auto" onClick={() => change(DEFAULT_BRANCH_WIRE_SETTINGS.copper, String(DEFAULT_BRANCH_WIRE_SETTINGS.dropPct))}>
              Restore defaults
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>{draft ? 'Cancel' : 'Close'}</Button>
          {blocked === null && <Button disabled={sameSettings(saved, settings)} onClick={save}>Save and review</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
