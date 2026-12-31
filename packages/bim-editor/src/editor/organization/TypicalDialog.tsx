'use client'

import { useState } from 'react'
import { MAX_TYPICAL_COPIES, arrayCopies, sameCanonicalJson, typicalCopyMark, type GroupEntry, type Resolved, type TypicalCapStatus, type TypicalCopy } from '@permitzip/bim-kernel'
import { Alert, AlertDescription } from '../../ui/alert'
import { Button } from '../../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Switch } from '../../ui/switch'
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group'
import { parseLength } from '../views-sheets/draft/draft-input'
import type { SubmitCommand } from '../views-sheets/types'

const FT = 304.8

interface Props {
  readonly group: Resolved<GroupEntry>
  readonly elementCount: number
  /** How many typical types the project has against the contract's cap. */
  readonly capStatus?: TypicalCapStatus
  readonly canEdit: boolean
  readonly blockedReason: string
  readonly submit: SubmitCommand
  readonly onClose: () => void
}

function feet(mm: number): string {
  return `${Math.round((mm / FT) * 100) / 100}'`
}

/**
 * Make a group a typical unit or bay: how many there are in all, laid out in
 * rows, and how far apart. The copies draw on plans and their loads count on
 * whatever serves the group from outside it (24 units: 24 times the load on
 * the house panel). Editing the original edits every copy.
 */
export function TypicalDialog({ group, elementCount, capStatus, canEdit, blockedReason, submit, onClose }: Props) {
  const spec = group.entry.typical
  // Making a new typical adds a type; changing an existing one's copies does not.
  const wouldBe = capStatus ? capStatus.count + (spec ? 0 : 1) : 0
  const overCap = capStatus !== undefined && wouldBe > capStatus.cap
  const first = spec?.copies[0]
  const across = spec ? Math.max(1, spec.copies.findIndex((c) => Math.abs(c.offset.y) > 1e-6) + 1 || spec.copies.length + 1) : 6
  const down = spec?.copies.find((c) => Math.abs(c.offset.y) > 1e-6)
  const [label, setLabel] = useState(spec?.label ?? 'Unit')
  const [mark, setMark] = useState(spec?.mark ?? '001')
  const [count, setCount] = useState(String(spec ? spec.copies.length + 1 : 24))
  const [columns, setColumns] = useState(String(across))
  const [dx, setDx] = useState(first ? feet(first.offset.x) : "40'")
  const [dy, setDy] = useState(down ? feet(down.offset.y) : "-30'")
  const [error, setError] = useState<string | null>(null)
  // Undefined: nobody chose, so what feeds a copy decides (`rotatesPhases`) and saving leaves it that way.
  const [spread, setSpread] = useState(spec ? spec.phaseRotation && spec.phaseRotation === 'rotate' : true)
  // Mirror every other copy (the unit next door handed the other way); the per-copy checks then run on the mirrored layout.
  const mirrored = spec?.copies.find((c) => c.mirror)
  const [mirror, setMirror] = useState(mirrored !== undefined)
  const [mirrorAxis, setMirrorAxis] = useState<'x' | 'y'>(mirrored?.mirror?.axis ?? 'x')

  const n = Number(count)
  const cols = Number(columns)
  // The boxes round to 0.01 ft, so a spacing nobody retyped is read from the copies.
  const sx = first && dx === feet(first.offset.x) ? first.offset.x : parseLength(dx)
  const sy = parseLength(dy.trim().startsWith('-') ? dy.trim().slice(1) : dy)
  const spacingY = down && dy === feet(down.offset.y) ? down.offset.y : sy === null ? null : dy.trim().startsWith('-') ? -sy : sy
  // Using the mirror switch asks for every other one, which the stored copies may not be though the switch was already on.
  const [mirrorSet, setMirrorSet] = useState(false)
  const setMirroring = (on: boolean, axis: 'x' | 'y') => { setMirrorSet(true); setMirror(on); setMirrorAxis(axis) }
  const everyOther = spec?.copies.every((c, i) => c.mirror?.axis === (i % 2 === 0 ? mirrorAxis : undefined))
  const layout = JSON.stringify([n, cols, sx, spacingY, mirror && mirrorAxis, mirrorSet && mirror && !everyOther])
  // What the dialog opened with: anything still the same is left out of the save, so it keeps its stored value.
  const [opened] = useState({ layout, label, mark: mark.trim(), spread, spec })
  const stale = !sameCanonicalJson(spec, opened.spec)
  const sameLayout = spec !== undefined && layout === opened.layout
  const newMark = mark.trim() !== opened.mark
  const places = (copies: readonly TypicalCopy[]) => JSON.stringify(copies.map((c) => [c.offset.x, c.offset.y, c.rotationDeg, c.mirror]))
  // Copies still on the plain grid can be renumbered by laying the same grid out again.
  const onGrid = newMark && sameLayout && sx !== null && spacingY !== null && cols <= 100 && places(arrayCopies(group.id, '1', spec.copies.length + 1, cols, { x: sx, y: spacingY })) === places(spec.copies)
  const kept = sameLayout && !(newMark && onGrid) ? spec.copies : null
  // Copy marks only grow as the count increases. Check the last one before building a grid.
  const lastMark = Number.isInteger(n) && n > 1 && n <= MAX_TYPICAL_COPIES ? typicalCopyMark(mark.trim(), n - 1) : mark.trim()
  const reason = stale ? 'This typical was changed while this was open. Close this and open it again.' : !canEdit
    ? blockedReason
    : elementCount === 0
      ? `"${group.entry.name}" has nothing in it. Put one unit’s panel and devices in it first.`
      : !Number.isInteger(n) || n < 1 || n > MAX_TYPICAL_COPIES
        ? `How many must be a whole number from 1 to ${MAX_TYPICAL_COPIES}.`
        : !kept && (!Number.isInteger(cols) || cols < 1 || cols > 100)
          ? 'Across must be a whole number from 1 to 100.'
          : !kept && (sx === null || spacingY === null)
            ? 'Type the spacing as a length, like 40\' or 12.5\'.'
            : mark.trim() === ''
              ? 'Give this unit a mark, like 001.'
              : (kept ? newMark : mirror) && lastMark.length > 20
                ? `Shorten the mark. The copies count on from it, and ${lastMark} is over 20 characters.`
                : null

  const finish = (refusal: string | null) => {
    setError(refusal)
    if (!refusal) onClose()
  }
  const apply = () => {
    if (reason) return
    const base = {
      type: 'set_group_typical' as const,
      groupId: group.id,
      ...(!spec || label !== opened.label ? { label: label.trim() || 'Unit' } : {}),
      ...(!kept || newMark ? { mark: mark.trim() } : {}),
      ...(spread !== undefined && (!spec || spread !== opened.spread) ? { phaseRotation: spread ? ('rotate' as const) : ('same' as const) } : {}),
    }
    if (kept) {
      // A new mark renumbers the copies; each stays where it is, turned and mirrored as it was.
      const copies = newMark ? kept.map(({ offset, rotationDeg, mirror: flip }, i) => ({ mark: typicalCopyMark(mark.trim(), i + 1), offset, rotationDeg, ...(flip ? { mirror: flip } : {}) })) : undefined
      return finish(submit({ ...base, ...(copies ? { copies } : {}) }, `update the typical ${group.entry.name}`))
    }
    if (sx === null || spacingY === null) return
    const laidOut = mirror
      ? { copies: arrayCopies(group.id, mark.trim(), n, cols, { x: sx, y: spacingY }).map((c, i) => ({ mark: c.mark, offset: c.offset, rotationDeg: c.rotationDeg, ...(i % 2 === 0 ? { mirror: { axis: mirrorAxis } } : {}) })) }
      : { array: { count: n, columns: cols, spacingMm: { x: sx, y: spacingY } } }
    finish(submit({ ...base, ...laidOut }, mirror ? `make ${group.entry.name} a typical of ${n}, every other one mirrored` : `make ${group.entry.name} a typical of ${n}`))
  }

  // A reason turns the button off, so it comes before an earlier refusal.
  const message = reason ?? error

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="typical-dialog">
        <DialogHeader>
          <DialogTitle>{group.entry.name}: typical</DialogTitle>
          <DialogDescription>Draw this group once and repeat it. Copies show on plans, and every trade’s loads (power, water, drainage, gas, air) count once per copy wherever they are added up from outside it: a house panel, the building drain, the project totals.</DialogDescription>
        </DialogHeader>
        <FieldGroup className="grid grid-cols-2 gap-3">
          <Field>
            <FieldLabel htmlFor="typical-label">Each one is a</FieldLabel>
            <Input id="typical-label" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="typical-mark">This one’s mark</FieldLabel>
            <Input id="typical-mark" value={mark} maxLength={20} onChange={(e) => setMark(e.target.value)} data-testid="typical-mark" />
          </Field>
          <Field>
            <FieldLabel htmlFor="typical-count">How many in all</FieldLabel>
            <Input id="typical-count" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} data-testid="typical-count" />
          </Field>
          <Field>
            <FieldLabel htmlFor="typical-columns">Across</FieldLabel>
            <Input id="typical-columns" inputMode="numeric" value={columns} onChange={(e) => setColumns(e.target.value)} data-testid="typical-columns" />
          </Field>
          <Field>
            <FieldLabel htmlFor="typical-dx">Spacing across</FieldLabel>
            <Input id="typical-dx" value={dx} onChange={(e) => setDx(e.target.value)} data-testid="typical-dx" />
          </Field>
          <Field>
            <FieldLabel htmlFor="typical-dy">Spacing between rows</FieldLabel>
            <Input id="typical-dy" value={dy} onChange={(e) => setDy(e.target.value)} data-testid="typical-dy" />
            <FieldDescription>Negative goes down the plan.</FieldDescription>
          </Field>
          <Field orientation="horizontal" className="col-span-2">
            <Switch id="typical-spread" checked={spread ?? true} onCheckedChange={setSpread} data-testid="typical-spread" />
            <FieldLabel htmlFor="typical-spread">Spread copies over the phases (A-B, B-C, C-A)</FieldLabel>
            <FieldDescription>On a 3-phase house panel each unit panel gets its own breaker; off puts every copy on this one&apos;s phases.{spread === undefined && ' Not chosen yet: copies fed through a feeder with an assigned breaker spread, and all others stay on this one’s phases. Switch it to choose.'}</FieldDescription>
          </Field>
          <Field orientation="horizontal" className="col-span-2">
            <Switch id="typical-mirror" checked={mirror} onCheckedChange={(on) => setMirroring(on, mirrorAxis)} data-testid="typical-mirror" />
            <FieldLabel htmlFor="typical-mirror">Mirror every other one</FieldLabel>
            {mirror && (
              <ToggleGroup type="single" variant="outline" size="sm" value={mirrorAxis} onValueChange={(v) => (v === 'x' || v === 'y') && setMirroring(mirror, v)} aria-label="How copies are mirrored" data-testid="typical-mirror-axis">
                <ToggleGroupItem value="x">Left for right</ToggleGroupItem>
                <ToggleGroupItem value="y">Front for back</ToggleGroupItem>
              </ToggleGroup>
            )}
          </Field>
        </FieldGroup>
        {Number.isInteger(n) && n > 1 && !reason && (
          <p className="text-sm text-muted-foreground" data-testid="typical-summary">
            {n} {label.trim().toLowerCase() || 'unit'}s: {mark.trim()} and {n - 1} copies, {sameLayout ? (newMark ? 'where they are now, with marks that count on from it' : spread === opened.spread ? 'as they are now' : 'where they are now') : `${cols} across`}{!sameLayout && mirror ? `; every other copy mirrored ${mirrorAxis === 'x' ? 'left for right' : 'front for back'} (${arrayCopies(group.id, mark.trim(), Math.min(n, 6), cols, { x: 1, y: 1 }).filter((_, i) => i % 2 === 0).map((c) => c.mark).join(', ')}${n > 6 ? '…' : ''}), and the intake and exhaust checks run on the mirrored layout` : ''}. Their loads count {n}× at the house panel, the building drain and in the project totals, once inside {mark.trim()} itself.
          </p>
        )}
        {overCap && capStatus && (
          <Alert className="border-warning-300 bg-warning-50" data-testid="typical-over-cap">
            <AlertDescription>
              {spec ? `This project has ${wouldBe} typicals; the contract covers ${capStatus.cap}.` : `Making this a typical gives the project ${wouldBe} typicals; the contract covers ${capStatus.cap}.`} You can still go ahead; agree the extra ones with the client.
            </AlertDescription>
          </Alert>
        )}
        {message && (
          <Alert variant={reason ? 'default' : 'destructive'} data-testid="typical-reason">
            <AlertDescription>{message}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          {spec && (
            <Button
              variant="outline"
              disabled={!canEdit || stale}
              onClick={() => {
                const refusal = submit({ type: 'clear_group_typical', groupId: group.id }, `stop repeating ${group.entry.name}`)
                setError(refusal)
                if (!refusal) onClose()
              }}
              data-testid="typical-clear"
            >
              Stop repeating
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={reason !== null} onClick={apply} data-testid="typical-apply">
            {spec ? 'Update copies' : 'Make typical'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
