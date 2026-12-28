'use client'

import { useState } from 'react'
import { ArrowDown, ArrowUp, CalendarRange, Layers3, Plus, Trash2 } from 'lucide-react'
import { constructionStages, organizationOf, stageMembersOf, type ConstructionStageElement, type ModelState } from '@permitzip/bim-kernel'
import { Alert, AlertDescription } from '../../ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../../ui/alert-dialog'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../../ui/empty'
import { Field, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup } from '../../ui/item'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { newId, type SubmitCommand } from '../views-sheets/types'

interface Props {
  readonly model: ModelState
  readonly canEdit: boolean
  readonly blockedReason: string
  readonly submit: SubmitCommand
  readonly onClose: () => void
  /** What is selected in the model when the dialog opened: each stage offers to put it in that stage. */
  readonly selectedIds?: readonly string[]
}

const NO_PHASE = '__none__'

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? '' : 's'}`
}

function dates(s: ConstructionStageElement): string | null {
  const { plannedStart, plannedFinish } = s.stage
  if (plannedStart && plannedFinish) return `Planned ${plannedStart.slice(0, 10)} to ${plannedFinish.slice(0, 10)}`
  if (plannedStart) return `Starts ${plannedStart.slice(0, 10)}`
  if (plannedFinish) return `Finishes ${plannedFinish.slice(0, 10)}`
  return null
}

function dayMs(iso: string): number {
  return Date.parse(`${iso.slice(0, 10)}T00:00:00Z`)
}

/** The planned dates of a stage in milliseconds, or null until it has both. */
function plannedSpan({ stage: { plannedStart, plannedFinish } }: ConstructionStageElement): { readonly startMs: number; readonly finishMs: number } | null {
  return plannedStart && plannedFinish ? { startMs: dayMs(plannedStart), finishMs: dayMs(plannedFinish) } : null
}

/** Interactive visual 4D Gantt timeline bar chart derived directly from the model's construction stages. */
function StageGanttChart({
  stages,
  members,
  phaseNames,
}: {
  readonly stages: readonly ConstructionStageElement[]
  readonly members: ReturnType<typeof stageMembersOf>
  readonly phaseNames: ReadonlyMap<string, string>
}) {
  const dated = stages.flatMap((s) => plannedSpan(s) ?? [])
  if (dated.length === 0) return null
  const minMs = Math.min(...dated.map((s) => s.startMs))
  const maxMs = Math.max(...dated.map((s) => s.finishMs))
  const spanMs = Math.max(86_400_000, maxMs - minMs)

  // Generate month tick labels across the timeline span
  const startDate = new Date(minMs)
  const ticks: { label: string; pct: number }[] = []
  const cursor = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), 1))
  const fmtMonth = new Intl.DateTimeFormat('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' })
  while (cursor.getTime() <= maxMs && ticks.length < 14) {
    const pct = Math.max(0, Math.min(100, ((cursor.getTime() - minMs) / spanMs) * 100))
    ticks.push({ label: fmtMonth.format(cursor), pct })
    cursor.setUTCMonth(cursor.getUTCMonth() + 1)
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border bg-muted/20 p-3" data-testid="construction-stages-gantt">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="flex items-center gap-1.5 font-medium">
          <CalendarRange className="size-3.5 text-muted-foreground" aria-hidden />
          4D Construction Gantt Timeline
        </span>
        <span className="text-muted-foreground">
          {new Date(minMs).toISOString().slice(0, 10)} → {new Date(maxMs).toISOString().slice(0, 10)}
        </span>
      </div>
      <div className="relative h-5 border-b text-[10px] text-muted-foreground">
        {ticks.map((t, i) => (
          <span key={i} className="absolute top-0 -translate-x-1/2 whitespace-nowrap" style={{ left: `${Math.min(96, Math.max(4, t.pct))}%` }}>
            {t.label}
          </span>
        ))}
      </div>
      <div className="flex flex-col gap-1.5">
        {stages.map((s) => {
          const count = members.byStage.get(s.id)?.size ?? 0
          const phaseLabel = s.stage.phaseId ? phaseNames.get(s.stage.phaseId) : null
          const span = plannedSpan(s)
          const leftPct = span ? ((span.startMs - minMs) / spanMs) * 100 : 0
          const widthPct = span ? Math.max(4, ((span.finishMs - span.startMs) / spanMs) * 100) : 0
          const days = span ? Math.max(1, Math.round((span.finishMs - span.startMs) / 86_400_000)) : null
          return (
            <div key={s.id} className="grid grid-cols-[180px_1fr] items-center gap-2 text-xs">
              <div className="truncate">
                <div className="truncate font-medium" title={s.stage.name}>
                  {s.stage.name}
                </div>
                <div className="truncate text-[10px] text-muted-foreground">
                  {phaseLabel ?? 'Unlinked phase'} · {plural(count, 'el')}
                </div>
              </div>
              <div className="relative h-6 rounded bg-muted/50">
                {span ? (
                  <div
                    className="absolute top-1 bottom-1 flex items-center overflow-hidden rounded bg-primary px-1.5 text-[10px] font-medium text-primary-foreground"
                    style={{ left: `${leftPct}%`, width: `${Math.min(100 - leftPct, widthPct)}%` }}
                    title={`${s.stage.name}: ${s.stage.plannedStart} to ${s.stage.plannedFinish} (${days}d, ${plural(count, 'element')})`}
                  >
                    <span className="truncate">{days}d</span>
                  </div>
                ) : (
                  <span className="flex h-full items-center px-2 text-[10px] text-muted-foreground">No planned dates set</span>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/**
 * Building Model › Manage › Construction stages: interactive 4D Gantt timeline,
 * design-phase linkage (`phaseId`), and build-order editor.
 */
export function ConstructionStagesDialog({ model, canEdit, blockedReason, submit, onClose, selectedIds = [] }: Props) {
  const selected = selectedIds.length
  const putReason = !canEdit ? blockedReason : selected === 0 ? 'Select elements in the model first, then open Construction stages again.' : null
  const stages = constructionStages(model.elements)
  const members = stageMembersOf(model.elements)
  const org = organizationOf(model)
  const phaseNames = new Map(org.phases.map((p) => [p.id, p.entry.name]))
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [deleting, setDeleting] = useState<{ readonly id: string; readonly name: string; readonly count: number } | null>(null)
  const run = (refusal: string | null) => {
    setError(refusal)
    return refusal
  }
  const move = (from: number, to: number) => {
    const ids = stages.map((s) => s.id)
    const [moved] = ids.splice(from, 1)
    if (moved === undefined) return
    ids.splice(to, 0, moved)
    const name = stages[from]?.stage.name ?? 'the stage'
    run(submit({ type: 'reorder_construction_stages', stageIds: ids }, `move ${name} ${to < from ? 'earlier' : 'later'}`))
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl" data-testid="construction-stages-dialog">
        <DialogHeader>
          <DialogTitle>4D Construction stages &amp; Gantt timeline</DialogTitle>
          <DialogDescription>
            Sequence how the building goes up, link each stage to its Design Phase, and set planned start/finish dates. Stages drive 4D timelines and staged 5D takeoffs without altering design geometry.
          </DialogDescription>
        </DialogHeader>
        {!canEdit && (
          <Alert>
            <AlertDescription>{blockedReason}</AlertDescription>
          </Alert>
        )}
        {stages.length > 0 && <StageGanttChart stages={stages} members={members} phaseNames={phaseNames} />}
        {stages.length === 0 ? (
          <Empty data-testid="construction-stages-empty">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Layers3 />
              </EmptyMedia>
              <EmptyTitle>No construction stages yet</EmptyTitle>
              <EmptyDescription>Add the first stage below, for example &quot;Foundations&quot; or &quot;Level 2 fit-out&quot;. Then select elements in the model, open this list again and press Put selected here on their stage.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ItemGroup>
            {stages.map((s, i) => {
              const count = members.byStage.get(s.id)?.size ?? 0
              const when = dates(s)
              return (
                <Item key={s.id} variant="outline" size="sm" data-testid={`construction-stage-${s.id}`}>
                  <span className="w-5 text-center text-xs text-muted-foreground">{i + 1}</span>
                  <ItemContent>
                    <Input
                      key={`${s.id}:${s.stage.name}`}
                      aria-label={`Name of stage ${i + 1}`}
                      defaultValue={s.stage.name}
                      disabled={!canEdit}
                      className="h-8"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur()
                        if (e.key === 'Escape') {
                          e.currentTarget.value = s.stage.name
                          e.currentTarget.blur()
                        }
                      }}
                      onBlur={(e) => {
                        const name = e.target.value.trim()
                        if (name && name !== s.stage.name) run(submit({ type: 'edit_construction_stage', stageId: s.id, name }, `rename ${s.stage.name} to ${name}`))
                        else if (!name) e.target.value = s.stage.name
                      }}
                    />
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <Select
                        value={s.stage.phaseId ?? NO_PHASE}
                        disabled={!canEdit}
                        onValueChange={(v) =>
                          run(
                            submit(
                              { type: 'edit_construction_stage', stageId: s.id, phaseId: v === NO_PHASE ? null : v },
                              `link ${s.stage.name} to ${v === NO_PHASE ? 'no phase' : (phaseNames.get(v) ?? v)}`,
                            ),
                          )
                        }
                      >
                        <SelectTrigger size="sm" className="h-7 w-56 text-xs" aria-label={`Phase for ${s.stage.name}`}>
                          <SelectValue placeholder="Link to phase" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NO_PHASE}>No linked phase</SelectItem>
                          {org.phases.map((p) => (
                            <SelectItem key={p.id} value={p.id}>
                              {p.entry.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {when && <ItemDescription>{when}</ItemDescription>}
                    </div>
                  </ItemContent>
                  <ItemActions>
                    <Badge variant="secondary">{plural(count, 'element')}</Badge>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={putReason !== null}
                      title={putReason ?? `Put the ${plural(selected, 'selected element')} in ${s.stage.name}`}
                      onClick={() => run(submit({ type: 'set_construction_stage', elementIds: [...selectedIds], stageId: s.id }, `put ${plural(selected, 'element')} in ${s.stage.name}`))}
                      data-testid={`construction-stage-put-${s.id}`}
                    >
                      Put selected here
                    </Button>
                    <Button size="icon-sm" variant="ghost" aria-label={`Move ${s.stage.name} earlier`} disabled={!canEdit || i === 0} onClick={() => move(i, i - 1)}>
                      <ArrowUp />
                    </Button>
                    <Button size="icon-sm" variant="ghost" aria-label={`Move ${s.stage.name} later`} disabled={!canEdit || i === stages.length - 1} onClick={() => move(i, i + 1)}>
                      <ArrowDown />
                    </Button>
                    <Button size="icon-sm" variant="ghost" aria-label={`Delete ${s.stage.name}`} disabled={!canEdit} onClick={() => setDeleting({ id: s.id, name: s.stage.name, count })}>
                      <Trash2 />
                    </Button>
                  </ItemActions>
                </Item>
              )
            })}
          </ItemGroup>
        )}
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            const name = draft.trim()
            if (name && !run(submit({ type: 'add_construction_stage', stageId: newId('stage'), name }, `add stage ${name}`))) setDraft('')
          }}
        >
          <Field className="flex-1">
            <FieldLabel htmlFor="new-construction-stage">Add a stage</FieldLabel>
            <Input id="new-construction-stage" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="e.g. Level 2 fit-out" disabled={!canEdit} />
          </Field>
          <Button type="submit" disabled={!canEdit || !draft.trim()}>
            <Plus /> Add
          </Button>
        </form>
        {error && (
          <Alert variant="destructive" data-testid="construction-stages-error">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleting && deleting.count > 0
                ? `${plural(deleting.count, 'element')} will have no construction stage. Their geometry and design properties stay as they are.`
                : 'No elements are in this stage.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!deleting) return
                run(submit({ type: 'delete_construction_stage', stageId: deleting.id }, `delete stage ${deleting.name}`))
                setDeleting(null)
              }}
            >
              Delete stage
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  )
}
