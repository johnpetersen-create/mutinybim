'use client'

import { useMemo, useState } from 'react'
import {
  SCHEDULE_SECTION_MAX_HEIGHT_MM,
  SCHEDULE_SECTION_MIN_HEIGHT_MM,
  documentIndex,
  inSectionOrder,
  paperLengthText,
  parseLengthText,
  scheduleSectionPlan,
  scheduleSectionProblems,
  scheduleSectionSpot,
  scheduleSplitStart,
  unitSystemOf,
  type ModelState,
  type UnitSystem,
  type ViewElement,
  type Viewport,
} from '@permitzip/bim-kernel'
import { Alert, AlertDescription } from '../../ui/alert'
import { Button } from '../../ui/button'
import { Field, FieldDescription, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { CLOSES_AT_ONCE } from '../menu-close'
import { newId, type SubmitCommand } from './types'

/** A typed height on paper, in mm. A bare number is inches in an imperial model, as sheets are measured, and mm in a metric one. */
export function parsePaperHeightMm(text: string, units: UnitSystem): number | null {
  const typed = text.trim()
  return parseLengthText(units === 'imperial' && /^\d*\.?\d+$/.test(typed) ? `${typed}"` : typed, units)
}

/**
 * Splits a placed list schedule that is too tall for its sheet, and shows how its rows
 * fall now. Each section is a viewport of the same schedule, so there is nothing to keep
 * in step: this only says where the sections go and how tall they may be.
 */
export function ScheduleSplitSection({
  model,
  view,
  viewport,
  canEdit,
  blockedReason,
  send,
  onSelect,
  onOpenSheet,
}: {
  readonly model: ModelState
  readonly view: ViewElement
  readonly viewport: Viewport
  readonly canEdit: boolean
  readonly blockedReason: string
  readonly send: (command: Parameters<SubmitCommand>[0], label: string) => boolean
  readonly onSelect: (viewportId: string) => void
  readonly onOpenSheet?: (sheetId: string) => void
}) {
  const units = unitSystemOf(model)
  const plan = useMemo(() => scheduleSectionPlan(model, view), [model, view])
  const problems = useMemo(() => scheduleSectionProblems(model, view), [model, view])
  const index = documentIndex(model)
  const nextColumn = useMemo(() => scheduleSectionSpot(model, view, viewport.sheetId, viewport.id), [model, view, viewport])
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  if (view.props?.formSchedule || view.props?.scheduleV2?.presentation.kind === 'form') {
    return (
      <p className="text-xs text-muted-foreground" data-testid="schedule-split-form">
        A form schedule prints whole, so it can&apos;t be split into sections.
      </p>
    )
  }

  const chain = inSectionOrder(index.placementsByView.get(view.id) ?? [])
  const at = chain.findIndex((vp) => vp.id === viewport.id)
  const sheetNumber = (id: string) => index.sheets.find((s) => s.id === id)?.number ?? 'a sheet'
  const maxHeightMm = viewport.scheduleSection?.maxHeightMm
  const heightText = maxHeightMm === undefined ? '' : paperLengthText(maxHeightMm, units)

  const saveHeight = () => {
    if (draft === null) return
    const cleared = draft.trim() === ''
    const mm = cleared ? null : parsePaperHeightMm(draft, units)
    if (!cleared && (mm === null || mm < SCHEDULE_SECTION_MIN_HEIGHT_MM || mm > SCHEDULE_SECTION_MAX_HEIGHT_MM)) {
      setError(`Type a height from ${paperLengthText(SCHEDULE_SECTION_MIN_HEIGHT_MM, units)} to ${paperLengthText(SCHEDULE_SECTION_MAX_HEIGHT_MM, units)}, or leave it empty.`)
      return
    }
    setError(null)
    setDraft(null)
    if (cleared ? maxHeightMm === undefined : draft === heightText) return
    send({ type: 'set_schedule_section', viewportId: viewport.id, maxHeightMm: mm }, `change how tall ${view.name} prints here`)
  }

  const carryOn = (sheetId: string) => {
    const spot = sheetId === viewport.sheetId ? nextColumn : scheduleSectionSpot(model, view, sheetId)
    if (!spot) {
      setError(`Sheet ${sheetNumber(sheetId)} has no free column wide enough for ${view.name}. Move something on it, or choose another sheet.`)
      return
    }
    setError(null)
    // It takes the rows straight after this section, ahead of any later one.
    const order = viewport.scheduleSection?.order ?? 0
    const later = chain[at + 1]
    const id = newId('viewport')
    const add = { type: 'add_schedule_section' as const, viewportId: id, viewId: view.id, sheetId, ...spot, order: later ? (order + (later.scheduleSection?.order ?? 0)) / 2 : order + 1 }
    // Too tall where it stands: it starts at the top margin, so its first section fills the sheet.
    const start = scheduleSplitStart(model, view)
    const label = `Continue ${view.name.slice(0, 120)}`
    const added = send(
      start ? { type: 'batch_documents', label, commands: [{ type: 'set_schedule_section', ...start }, add] } : add,
      `continue ${view.name} on ${sheetId === viewport.sheetId ? 'this sheet' : sheetNumber(sheetId)}`,
    )
    if (added && sheetId === viewport.sheetId) onSelect(id)
  }

  return (
    <section className="flex flex-col gap-2 border-t pt-3" data-testid="schedule-split">
      <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Split across columns or sheets</span>
      {plan ? (
        <ol className="flex flex-col gap-1">
          {plan.sections.map((s) => {
            const here = s.viewport.id === viewport.id
            const elsewhere = s.viewport.sheetId !== viewport.sheetId
            const open = elsewhere ? (onOpenSheet ? () => onOpenSheet(s.viewport.sheetId) : undefined) : () => onSelect(s.viewport.id)
            return (
              <li key={s.viewport.id}>
                <Button
                  variant={here ? 'secondary' : 'ghost'}
                  size="sm"
                  className="h-auto w-full justify-between gap-2 py-1 text-xs"
                  aria-current={here ? 'true' : undefined}
                  disabled={!open}
                  onClick={open}
                  data-testid={`schedule-section-${s.number}`}
                >
                  <span>
                    {s.number}. Sheet {sheetNumber(s.viewport.sheetId)}
                  </span>
                  <span className="text-muted-foreground">{s.paper ? paperLengthText(s.paper.table.size.y, units) : s.tooShort ? 'Too short' : 'No rows yet'}</span>
                </Button>
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="text-xs text-muted-foreground">This section fills the sheet from its top margin to its bottom margin, and the rows left carry on in the next one. It stays one schedule: edit it anywhere.</p>
      )}
      {problems.map((problem) => (
        <Alert key={problem.viewportId} variant="destructive" data-testid="schedule-split-problem">
          <AlertDescription>{problem.message}</AlertDescription>
        </Alert>
      ))}
      <Field>
        <FieldLabel htmlFor="schedule-section-height">Tallest it may print here</FieldLabel>
        <Input
          id="schedule-section-height"
          value={draft ?? heightText}
          placeholder="To the bottom of the sheet"
          disabled={!canEdit}
          aria-invalid={error !== null}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={saveHeight}
          onKeyDown={(e) => {
            if (e.key === 'Enter') saveHeight()
            if (e.key === 'Escape') {
              setDraft(null)
              setError(null)
            }
          }}
          data-testid="schedule-section-height"
        />
        <FieldDescription>{canEdit ? 'Height on paper, headings included. Empty: down to the title block or margin.' : blockedReason}</FieldDescription>
      </Field>
      <Button variant="outline" size="sm" disabled={!canEdit || !nextColumn} onClick={() => carryOn(viewport.sheetId)} data-testid="schedule-continue-column">
        Continue in the next column
      </Button>
      {!nextColumn && <p className="text-xs text-muted-foreground">This sheet has no free column wide enough. Continue on another sheet.</p>}
      <Select value="" onValueChange={carryOn} disabled={!canEdit}>
        <SelectTrigger size="sm" aria-label="Continue on another sheet" data-testid="schedule-continue-sheet">
          <SelectValue placeholder="Continue on another sheet" />
        </SelectTrigger>
        <SelectContent className={CLOSES_AT_ONCE}>
          <SelectGroup>
            {index.sheets
              .filter((s) => s.id !== viewport.sheetId)
              .map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.number} {s.title}
                </SelectItem>
              ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {error && (
        <p role="alert" className="text-xs text-danger-600" data-testid="schedule-split-error">
          {error}
        </p>
      )}
      {plan && (
        <Button variant="outline" size="sm" disabled={!canEdit} onClick={() => send({ type: 'join_schedule', viewportId: viewport.id }, `join ${view.name} back together`)} data-testid="schedule-join">
          Join into one here
        </Button>
      )}
    </section>
  )
}
