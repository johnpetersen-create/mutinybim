'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Diamond,
  GitFork,
  GripVertical,
  Layers,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react'
import {
  addCalendarDays,
  computeGanttSchedule,
  dayIndexToIso,
  isoToDayIndex,
  previewStageCascadeShift,
  type CascadeShiftPreview,
  type ConstructionStageElement,
  type GanttStageAnalysis,
  type ModelState,
  type StageDependency,
  type StageDependencyType,
} from '@permitzip/bim-kernel'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { newId, type SubmitCommand } from '../views-sheets/types'

type ZoomScale = 'week' | 'month' | 'quarter'
type DragMode = 'move' | 'resize-start' | 'resize-end'

interface DragState {
  readonly stageId: string
  readonly mode: DragMode
  readonly startClientX: number
  readonly origStartDay: number
  readonly origFinishDay: number
  readonly currentDeltaDays: number
}

interface Props {
  readonly model: ModelState | null
  readonly stages: readonly ConstructionStageElement[]
  readonly phases: readonly { readonly id: string; readonly name: string }[]
  readonly elementIdsByStage: ReadonlyMap<string, readonly string[]>
  readonly canEdit: boolean
  readonly blockedReason: string
  readonly submit: SubmitCommand
  readonly selectedIds: readonly string[]
  readonly onShowInModel: (ids: readonly string[]) => void
}

const ZOOM_PX_PER_DAY: Record<ZoomScale, number> = {
  week: 14,
  month: 4.6,
  quarter: 2.2,
}

const ROW_HEIGHT = 42
const PHASE_ROW_HEIGHT = 34
const LABEL_COL_W = 290
const NO_PHASE = '__none__'

type DisplayRow =
  | { readonly kind: 'phase'; readonly phaseId: string; readonly phaseName: string; readonly plannedStart?: string; readonly plannedFinish?: string; readonly elementCount: number; readonly percentComplete: number; readonly hasCritical: boolean; readonly childCount: number }
  | { readonly kind: 'stage'; readonly stage: GanttStageAnalysis }

/**
 * The schedule inputs a cascade preview depends on: every stage's dependency links, and the kind and dates of every
 * stage except the root. The root is excluded from dates because the drag itself moves it.
 */
function cascadeInputsKey(stages: readonly ConstructionStageElement[], rootStageId: string): string {
  return JSON.stringify(
    stages.map((s) => {
      const id = String(s.id)
      const deps = s.stage.dependencies ?? []
      return id === rootStageId
        ? [id, deps]
        : [id, deps, s.stage.kind, s.stage.plannedStart ?? null, s.stage.plannedFinish ?? null]
    }),
  )
}

export function InteractiveGantt({
  model,
  stages,
  phases,
  elementIdsByStage,
  canEdit,
  blockedReason,
  submit,
  selectedIds,
  onShowInModel,
}: Props) {
  const [zoom, setZoom] = useState<ZoomScale>('month')
  const [groupByPhase, setGroupByPhase] = useState(true)
  const [showCritical, setShowCritical] = useState(true)
  const [showBaseline, setShowBaseline] = useState(true)
  const [showDeps, setShowDeps] = useState(true)
  const [showFloat, setShowFloat] = useState(true)
  const [collapsedPhases, setCollapsedPhases] = useState<ReadonlySet<string>>(() => new Set())
  const [selectedStageId, setSelectedStageId] = useState<string | null>(null)
  const [drag, setDrag] = useState<DragState | null>(null)
  const [dragRowId, setDragRowId] = useState<string | null>(null)
  const [draggingSelection, setDraggingSelection] = useState(false)
  const [dropTargetRowId, setDropTargetRowId] = useState<string | null>(null)
  const [cascadeBanner, setCascadeBanner] = useState<CascadeShiftPreview | null>(null)
  const [cascadeBlocked, setCascadeBlocked] = useState(false)
  // Schedule inputs the open cascade preview was computed from; a change to any of them makes the preview stale.
  const [cascadeSnapshot, setCascadeSnapshot] = useState<{ readonly rootStageId: string; readonly key: string } | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Quick-add form state
  const [newName, setNewName] = useState('')
  const [newKind, setNewKind] = useState<'task' | 'milestone'>('task')
  const [newDepPred, setNewDepPred] = useState<string>('')
  const [newDepType, setNewDepType] = useState<StageDependencyType>('FS')
  const [newDepLag, setNewDepLag] = useState<string>('0')

  const elementCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const [sid, ids] of elementIdsByStage.entries()) m.set(sid, ids.length)
    return m
  }, [elementIdsByStage])

  const analysis = useMemo(
    () =>
      computeGanttSchedule(stages, {
        dataDate: '2026-08-15',
        elementCounts,
        phases,
      }),
    [elementCounts, phases, stages],
  )

  const rawById = useMemo(() => new Map(stages.map((s) => [String(s.id), s])), [stages])
  const phaseNameById = useMemo(() => new Map(phases.map((p) => [p.id, p.name])), [phases])

  // Compute chart timeline range with generous padding on both ends
  const { minDay, maxDay, totalDays } = useMemo(() => {
    const allDays: number[] = []
    for (const s of analysis.stages) {
      if (s.plannedStart) allDays.push(isoToDayIndex(s.plannedStart))
      if (s.plannedFinish) allDays.push(isoToDayIndex(s.plannedFinish))
      if (s.baselineStart) allDays.push(isoToDayIndex(s.baselineStart))
      if (s.baselineFinish) allDays.push(isoToDayIndex(s.baselineFinish))
      if (s.lateFinish) allDays.push(isoToDayIndex(s.lateFinish))
    }
    if (allDays.length === 0) {
      const today = isoToDayIndex(new Date().toISOString().slice(0, 10))
      return { minDay: today - 14, maxDay: today + 120, totalDays: 134 }
    }
    const min = Math.min(...allDays) - 18
    const max = Math.max(...allDays) + 32
    return { minDay: min, maxDay: max, totalDays: Math.max(60, max - min) }
  }, [analysis.stages])

  const pxPerDay = ZOOM_PX_PER_DAY[zoom]
  const timelineWidth = Math.max(760, Math.round(totalDays * pxPerDay))
  const xOfDay = useCallback((day: number) => (day - minDay) * pxPerDay, [minDay, pxPerDay])
  const xOfIso = useCallback((iso: string) => xOfDay(isoToDayIndex(iso)), [xOfDay])

  // Build visible WBS rows (optional collapsible phase rollup headers + stage rows)
  const rows = useMemo<readonly DisplayRow[]>(() => {
    if (!groupByPhase) {
      return analysis.stages.map((stage) => ({ kind: 'stage', stage }))
    }
    const out: DisplayRow[] = []
    const rollupById = new Map(analysis.phaseRollups.map((r) => [r.phaseId, r]))
    const usedStages = new Set<string>()

    for (const rollup of analysis.phaseRollups) {
      out.push({
        kind: 'phase',
        phaseId: rollup.phaseId,
        phaseName: rollup.phaseName,
        plannedStart: rollup.plannedStart,
        plannedFinish: rollup.plannedFinish,
        elementCount: rollup.elementCount,
        percentComplete: rollup.percentComplete,
        hasCritical: rollup.hasCritical,
        childCount: rollup.stageIds.length,
      })
      if (!collapsedPhases.has(rollup.phaseId)) {
        for (const sid of rollup.stageIds) {
          const st = analysis.stages.find((s) => s.id === sid)
          if (st && rawById.has(sid)) {
            out.push({ kind: 'stage', stage: st })
            usedStages.add(sid)
          }
        }
      } else {
        for (const sid of rollup.stageIds) usedStages.add(sid)
      }
    }

    const unlinked = analysis.stages.filter((s) => !usedStages.has(s.id) && (!s.phaseId || !rollupById.has(s.phaseId)))
    for (const st of unlinked) {
      if (rawById.has(st.id)) out.push({ kind: 'stage', stage: st })
    }
    return out
  }, [analysis.phaseRollups, analysis.stages, collapsedPhases, groupByPhase, rawById])

  // Row vertical center map for SVG dependency arrows
  const rowGeometry = useMemo(() => {
    const map = new Map<string, { readonly top: number; readonly midY: number; readonly height: number }>()
    let y = 0
    for (const r of rows) {
      const h = r.kind === 'phase' ? PHASE_ROW_HEIGHT : ROW_HEIGHT
      if (r.kind === 'stage') {
        map.set(r.stage.id, { top: y, midY: y + h / 2, height: h })
      }
      y += h
    }
    return { map, totalHeight: y }
  }, [rows])

  // Time axis header ticks
  const ticks = useMemo(() => {
    const out: { readonly label: string; readonly x: number; readonly major: boolean }[] = []
    if (zoom === 'week') {
      const fmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
      for (let d = minDay; d <= maxDay; d += 7) {
        out.push({ label: fmt.format(new Date(d * 86_400_000)), x: xOfDay(d), major: true })
      }
    } else {
      const startDate = new Date(minDay * 86_400_000)
      const cursor = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), 1))
      const fmt = new Intl.DateTimeFormat('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' })
      const stepMonths = zoom === 'quarter' ? 3 : 1
      while (isoToDayIndex(cursor.toISOString()) <= maxDay && out.length < 48) {
        const d = isoToDayIndex(cursor.toISOString())
        if (d >= minDay - 31) {
          out.push({ label: fmt.format(cursor), x: xOfDay(d), major: true })
        }
        cursor.setUTCMonth(cursor.getUTCMonth() + stepMonths)
      }
    }
    return out
  }, [maxDay, minDay, xOfDay, zoom])

  // Pointer drag lifecycle for bar move / left-resize / right-resize
  const dragRef = useRef<DragState | null>(null)
  dragRef.current = drag

  const commitDrag = useCallback(
    (final: DragState) => {
      if (final.currentDeltaDays === 0) return
      const raw = rawById.get(final.stageId)
      if (!raw) return
      let nextStartDay = final.origStartDay
      let nextFinishDay = final.origFinishDay
      if (final.mode === 'move') {
        nextStartDay = final.origStartDay + final.currentDeltaDays
        nextFinishDay = final.origFinishDay + final.currentDeltaDays
      } else if (final.mode === 'resize-start') {
        nextStartDay = Math.min(final.origFinishDay, final.origStartDay + final.currentDeltaDays)
      } else if (final.mode === 'resize-end') {
        nextFinishDay = Math.max(final.origStartDay, final.origFinishDay + final.currentDeltaDays)
      }
      const nextStart = dayIndexToIso(nextStartDay)
      const nextFinish = raw.stage.kind === 'milestone' ? nextStart : dayIndexToIso(nextFinishDay)
      const shiftedSegments =
        final.mode === 'move' && raw.stage.segments?.length
          ? raw.stage.segments.map((seg) => ({
              start: addCalendarDays(seg.start, final.currentDeltaDays),
              finish: addCalendarDays(seg.finish, final.currentDeltaDays),
              ...(seg.label ? { label: seg.label } : {}),
            }))
          : undefined

      const err = submit(
        {
          type: 'edit_construction_stage',
          stageId: final.stageId,
          plannedStart: nextStart,
          plannedFinish: nextFinish,
          ...(shiftedSegments ? { segments: shiftedSegments } : {}),
        },
        `reschedule ${raw.stage.name} (${nextStart} → ${nextFinish})`,
      )
      setError(err)

      if (!err && final.mode === 'move' && final.currentDeltaDays !== 0) {
        const cascade = previewStageCascadeShift(stages, final.stageId, final.currentDeltaDays)
        const downstream = cascade.updates.filter((u) => u.stageId !== final.stageId)
        setCascadeBanner(downstream.length > 0 ? cascade : null)
        setCascadeBlocked(cascade.blockedByCycle === true)
        setCascadeSnapshot({ rootStageId: final.stageId, key: cascadeInputsKey(stages, final.stageId) })
      } else {
        setCascadeBanner(null)
        setCascadeBlocked(false)
        setCascadeSnapshot(null)
      }
    },
    [rawById, stages, submit],
  )

  const isDragging = drag !== null

  useEffect(() => {
    if (!isDragging) return
    const onMove = (e: PointerEvent) => {
      const cur = dragRef.current
      if (!cur) return
      const dx = e.clientX - cur.startClientX
      const snap = e.shiftKey ? 7 : 1
      const deltaDays = Math.round(dx / pxPerDay / snap) * snap
      if (deltaDays !== cur.currentDeltaDays) {
        setDrag({ ...cur, currentDeltaDays: deltaDays })
      }
    }
    const onUp = () => {
      const final = dragRef.current
      setDrag(null)
      if (final) commitDrag(final)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [commitDrag, isDragging, pxPerDay])

  const beginBarDrag = (e: React.PointerEvent, stage: GanttStageAnalysis, mode: DragMode) => {
    if (!canEdit || !stage.plannedStart) return
    e.stopPropagation()
    e.preventDefault()
    setSelectedStageId(stage.id)
    setDrag({
      stageId: stage.id,
      mode,
      startClientX: e.clientX,
      origStartDay: isoToDayIndex(stage.plannedStart),
      origFinishDay: isoToDayIndex(stage.plannedFinish ?? stage.plannedStart),
      currentDeltaDays: 0,
    })
  }

  // Vertical row drag-and-drop reordering OR dropping active 3D selection onto a stage to assign 4D scope
  const handleRowDrop = (targetId: string) => {
    if (draggingSelection && selectedIds.length > 0 && canEdit) {
      setDraggingSelection(false)
      setDropTargetRowId(null)
      const target = rawById.get(targetId)
      setError(
        submit(
          { type: 'set_construction_stage', elementIds: [...selectedIds], stageId: targetId },
          `assign ${selectedIds.length} 3D element(s) to ${target?.stage.name ?? targetId}`,
        ),
      )
      setSelectedStageId(targetId)
      return
    }
    const sourceId = dragRowId
    setDragRowId(null)
    setDropTargetRowId(null)
    if (!canEdit || !sourceId || sourceId === targetId) return
    const orderedIds = stages.map((s) => String(s.id))
    const from = orderedIds.indexOf(sourceId)
    const to = orderedIds.indexOf(targetId)
    if (from < 0 || to < 0) return
    const next = [...orderedIds]
    const [moved] = next.splice(from, 1)
    if (!moved) return
    next.splice(to, 0, moved)
    setError(submit({ type: 'reorder_construction_stages', stageIds: next }, 'reorder construction stages'))
  }

  // Drop an open cascade preview as soon as the schedule it was computed from changes (e.g. a dependency is added).
  useEffect(() => {
    if (!cascadeSnapshot) return
    if (cascadeInputsKey(stages, cascadeSnapshot.rootStageId) === cascadeSnapshot.key) return
    setCascadeBanner(null)
    setCascadeBlocked(false)
    setCascadeSnapshot(null)
  }, [cascadeSnapshot, stages])

  const applyCascade = () => {
    if (!cascadeBanner) return
    if (!cascadeSnapshot || cascadeInputsKey(stages, cascadeSnapshot.rootStageId) !== cascadeSnapshot.key) {
      setCascadeBanner(null)
      setCascadeBlocked(false)
      setCascadeSnapshot(null)
      setError('The schedule changed after this cascade was previewed, so no downstream stages were shifted. Drag the stage again to preview.')
      return
    }
    for (const u of cascadeBanner.updates) {
      if (u.stageId === cascadeBanner.rootStageId) continue
      const raw = rawById.get(u.stageId)
      const shiftedSegments = raw?.stage.segments?.map((seg) => ({
        start: addCalendarDays(seg.start, u.deltaDays),
        finish: addCalendarDays(seg.finish, u.deltaDays),
        ...(seg.label ? { label: seg.label } : {}),
      }))
      const err = submit(
        {
          type: 'edit_construction_stage',
          stageId: u.stageId,
          plannedStart: u.afterStart,
          plannedFinish: u.afterFinish,
          ...(shiftedSegments ? { segments: shiftedSegments } : {}),
        },
        `cascade ${u.name}`,
      )
      if (err) {
        setError(err)
        return
      }
    }
    setCascadeBanner(null)
    setCascadeSnapshot(null)
  }

  const previewRangeFor = (stage: GanttStageAnalysis): { readonly startDay: number; readonly finishDay: number; readonly dragging: boolean; readonly delta: number } | null => {
    if (!stage.plannedStart) return null
    const s0 = isoToDayIndex(stage.plannedStart)
    const f0 = isoToDayIndex(stage.plannedFinish ?? stage.plannedStart)
    if (!drag || drag.stageId !== stage.id) return { startDay: s0, finishDay: f0, dragging: false, delta: 0 }
    if (drag.mode === 'move') return { startDay: s0 + drag.currentDeltaDays, finishDay: f0 + drag.currentDeltaDays, dragging: true, delta: drag.currentDeltaDays }
    if (drag.mode === 'resize-start') return { startDay: Math.min(f0, s0 + drag.currentDeltaDays), finishDay: f0, dragging: true, delta: drag.currentDeltaDays }
    return { startDay: s0, finishDay: Math.max(s0, f0 + drag.currentDeltaDays), dragging: true, delta: drag.currentDeltaDays }
  }

  const selectedStage = selectedStageId ? analysis.stages.find((s) => s.id === selectedStageId) ?? null : null
  const selectedRaw = selectedStageId ? rawById.get(selectedStageId) ?? null : null
  const dataDateX = xOfIso(analysis.dataDate)

  return (
    <div className="flex flex-col gap-4" data-testid="interactive-gantt">
      {/* Top toolbar: KPI summary + zoom + overlay toggles */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">{analysis.stages.length} stages &amp; milestones</Badge>
          <Badge variant={analysis.criticalStageIds.length > 0 ? 'destructive' : 'secondary'}>
            {analysis.criticalStageIds.length} critical
          </Badge>
          <Badge variant="outline">{analysis.totalDurationDays}d span</Badge>
          {analysis.unscheduledStageIds.length > 0 && (
            <Badge variant="outline">{analysis.unscheduledStageIds.length} unscheduled</Badge>
          )}
          {analysis.dependencyViolations.length > 0 && (
            <Badge variant="destructive" className="gap-1">
              <AlertTriangle className="size-3" aria-hidden />
              {analysis.dependencyViolations.length} logic conflict{analysis.dependencyViolations.length === 1 ? '' : 's'}
            </Badge>
          )}
          {analysis.cycles.length > 0 && (
            <Badge variant="destructive">Circular dependency detected</Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-md border bg-background p-0.5">
            {(['week', 'month', 'quarter'] as const).map((z) => (
              <Button
                key={z}
                size="sm"
                variant={zoom === z ? 'secondary' : 'ghost'}
                className="h-6 px-2 text-[11px] capitalize"
                onClick={() => setZoom(z)}
              >
                {z}
              </Button>
            ))}
          </div>
          <Button size="sm" variant={groupByPhase ? 'secondary' : 'outline'} className="h-7 px-2 text-[11px]" onClick={() => setGroupByPhase((v) => !v)}>
            <Layers className="size-3" data-icon="inline-start" />
            WBS Phases
          </Button>
          <Button size="sm" variant={showCritical ? 'secondary' : 'outline'} className="h-7 px-2 text-[11px]" onClick={() => setShowCritical((v) => !v)}>
            Critical Path
          </Button>
          <Button size="sm" variant={showDeps ? 'secondary' : 'outline'} className="h-7 px-2 text-[11px]" onClick={() => setShowDeps((v) => !v)}>
            <GitFork className="size-3" data-icon="inline-start" />
            Links
          </Button>
          <Button size="sm" variant={showBaseline ? 'secondary' : 'outline'} className="h-7 px-2 text-[11px]" onClick={() => setShowBaseline((v) => !v)}>
            Baseline
          </Button>
          <Button size="sm" variant={showFloat ? 'secondary' : 'outline'} className="h-7 px-2 text-[11px]" onClick={() => setShowFloat((v) => !v)}>
            Float
          </Button>
        </div>
      </div>

      {error && <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>}
      {!canEdit && <p className="text-xs text-muted-foreground">{blockedReason}</p>}

      {canEdit && selectedIds.length > 0 && (
        <div
          draggable
          onDragStart={(e) => {
            setDraggingSelection(true)
            e.dataTransfer.effectAllowed = 'copy'
          }}
          onDragEnd={() => {
            setDraggingSelection(false)
            setDropTargetRowId(null)
          }}
          className="flex cursor-grab items-center justify-between gap-2 rounded-md border border-dashed border-primary/50 bg-primary/5 px-3 py-1.5 text-xs"
          data-testid="gantt-drag-selection-chip"
        >
          <span className="flex items-center gap-1.5">
            <GripVertical className="size-3.5 text-primary" aria-hidden />
            <strong>{selectedIds.length} 3D element{selectedIds.length === 1 ? '' : 's'} selected</strong> — drag this bar onto any stage row below to assign 4D scope.
          </span>
          <Badge variant="secondary" className="text-[10px]">Drag to assign</Badge>
        </div>
      )}

      {cascadeBlocked && (
        <div className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs" data-testid="gantt-cascade-blocked">
          <AlertTriangle className="size-3.5 text-destructive" aria-hidden />
          <span>
            Downstream cascade blocked: this shift reaches a dependency cycle, so downstream stages were not shifted.
          </span>
        </div>
      )}

      {/* Cascade dependent shift prompt after dragging a predecessor */}
      {cascadeBanner && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/40 bg-primary/10 px-3 py-2 text-xs" data-testid="gantt-cascade-banner">
          <div className="flex items-center gap-2">
            <Sparkles className="size-3.5 text-primary" aria-hidden />
            <span>
              Shifting that stage impacts <strong>{cascadeBanner.updates.length - 1} downstream dependent{cascadeBanner.updates.length - 1 === 1 ? '' : 's'}</strong>:{' '}
              {cascadeBanner.updates
                .filter((u) => u.stageId !== cascadeBanner.rootStageId)
                .map((u) => `${u.name} (${u.deltaDays > 0 ? `+${u.deltaDays}` : u.deltaDays}d)`)
                .join(', ')}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <Button size="sm" className="h-7 text-xs" onClick={applyCascade}>
              Cascade downstream stages
            </Button>
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setCascadeBanner(null)}>
              Keep as-is
            </Button>
          </div>
        </div>
      )}

      {/* Main horizontally scrollable Gantt surface with sticky WBS column */}
      <div className="overflow-x-auto rounded-lg border bg-card">
        <div className="relative" style={{ width: LABEL_COL_W + timelineWidth }}>
          {/* Sticky header row */}
          <div className="flex border-b bg-muted/40 text-[11px] font-medium text-muted-foreground">
            <div className="sticky left-0 z-20 flex shrink-0 items-center justify-between border-r bg-muted/95 px-3 py-2 backdrop-blur" style={{ width: LABEL_COL_W }}>
              <span>WBS / Stage &amp; Drag to Reorder</span>
              <span className="text-[10px]">Drag bars · Hold Shift = 7d</span>
            </div>
            <div className="relative h-8 flex-1">
              {ticks.map((t, i) => (
                <div key={i} className="absolute top-0 bottom-0 border-l border-border/50 px-1.5 py-2 whitespace-nowrap" style={{ left: t.x }}>
                  {t.label}
                </div>
              ))}
              {/* Data Date header flag */}
              <div
                className="absolute top-0.5 z-10 -translate-x-1/2 rounded bg-destructive px-1.5 py-0.5 text-[10px] font-semibold text-destructive-foreground"
                style={{ left: dataDateX }}
                title={`Data date: ${analysis.dataDate}`}
              >
                Data {analysis.dataDate.slice(5)}
              </div>
            </div>
          </div>

          {/* Rows container + SVG Dependency Arrow overlay */}
          <div className="relative" style={{ height: rowGeometry.totalHeight }}>
            {/* Background month/week gridlines */}
            <div className="pointer-events-none absolute top-0 bottom-0" style={{ left: LABEL_COL_W, width: timelineWidth }}>
              {ticks.map((t, i) => (
                <div key={i} className="absolute top-0 bottom-0 border-l border-border/30" style={{ left: t.x }} />
              ))}
              {/* Vertical Data Date / Today line */}
              <div className="absolute top-0 bottom-0 z-10 border-l-2 border-dashed border-destructive/70" style={{ left: dataDateX }} />
            </div>

            {/* SVG Dependency Arrows (FS/SS/FF/SF) */}
            {showDeps && analysis.edges.length > 0 && (
              <svg
                className="pointer-events-none absolute top-0 z-10 overflow-visible"
                style={{ left: LABEL_COL_W, width: timelineWidth, height: rowGeometry.totalHeight }}
              >
                <defs>
                  <marker id="gantt-arrow-normal" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                    <path d="M0,0 L6,3 L0,6 Z" className="fill-muted-foreground/70" />
                  </marker>
                  <marker id="gantt-arrow-crit" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                    <path d="M0,0 L6,3 L0,6 Z" className="fill-destructive" />
                  </marker>
                </defs>
                {analysis.edges.map((edge, idx) => {
                  const predGeom = rowGeometry.map.get(edge.predecessorId)
                  const succGeom = rowGeometry.map.get(edge.successorId)
                  const predStage = analysis.stages.find((s) => s.id === edge.predecessorId)
                  const succStage = analysis.stages.find((s) => s.id === edge.successorId)
                  if (!predGeom || !succGeom || !predStage || !succStage) return null
                  const pr = previewRangeFor(predStage)
                  const sr = previewRangeFor(succStage)
                  if (!pr || !sr) return null

                  const fromX = edge.type === 'SS' || edge.type === 'SF' ? xOfDay(pr.startDay) : xOfDay(pr.finishDay)
                  const toX = edge.type === 'FF' || edge.type === 'SF' ? xOfDay(sr.finishDay) : xOfDay(sr.startDay)
                  const y1 = predGeom.midY
                  const y2 = succGeom.midY
                  const elbowX = fromX + 10
                  const d =
                    toX >= elbowX + 6
                      ? `M ${fromX} ${y1} L ${elbowX} ${y1} L ${elbowX} ${y2} L ${toX - 3} ${y2}`
                      : `M ${fromX} ${y1} L ${elbowX} ${y1} L ${elbowX} ${y1 + (y2 > y1 ? 14 : -14)} L ${toX - 12} ${y1 + (y2 > y1 ? 14 : -14)} L ${toX - 12} ${y2} L ${toX - 3} ${y2}`
                  const isAlert = edge.violated || (showCritical && edge.critical)
                  return (
                    <path
                      key={`${edge.predecessorId}-${edge.successorId}-${idx}`}
                      d={d}
                      fill="none"
                      strokeWidth={isAlert ? 1.7 : 1.15}
                      strokeDasharray={edge.violated ? '4 2' : undefined}
                      className={isAlert ? 'stroke-destructive' : 'stroke-muted-foreground/60'}
                      markerEnd={isAlert ? 'url(#gantt-arrow-crit)' : 'url(#gantt-arrow-normal)'}
                    />
                  )
                })}
              </svg>
            )}

            {/* WBS Phase Rollup & Stage Rows */}
            {rows.map((row) => {
              if (row.kind === 'phase') {
                const collapsed = collapsedPhases.has(row.phaseId)
                const sx = row.plannedStart ? xOfIso(row.plannedStart) : null
                const ex = row.plannedFinish ? xOfIso(row.plannedFinish) : null
                return (
                  <div key={`phase-${row.phaseId}`} className="flex border-b bg-muted/35" style={{ height: PHASE_ROW_HEIGHT }}>
                    <div
                      className="sticky left-0 z-20 flex shrink-0 items-center justify-between gap-2 border-r bg-muted/95 px-2.5 text-xs font-semibold backdrop-blur"
                      style={{ width: LABEL_COL_W }}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-auto min-w-0 justify-start gap-1.5 px-1 py-0.5 text-left text-xs font-semibold"
                        onClick={() =>
                          setCollapsedPhases((prev) => {
                            const next = new Set(prev)
                            if (next.has(row.phaseId)) next.delete(row.phaseId)
                            else next.add(row.phaseId)
                            return next
                          })
                        }
                      >
                        {collapsed ? <ChevronRight className="size-3.5 shrink-0" /> : <ChevronDown className="size-3.5 shrink-0" />}
                        <span className="truncate" title={row.phaseName}>
                          {row.phaseName}
                        </span>
                      </Button>
                      <span className="shrink-0 text-[10px] font-normal text-muted-foreground">
                        {row.childCount} · {row.elementCount} el
                      </span>
                    </div>
                    <div className="relative flex-1">
                      {sx !== null && ex !== null && (
                        <div
                          className="absolute top-3 h-2.5 rounded-t bg-foreground/70"
                          style={{ left: sx, width: Math.max(12, ex - sx) }}
                          title={`${row.phaseName}: ${row.plannedStart} → ${row.plannedFinish} (${row.percentComplete}%)`}
                        >
                          {/* Classic WBS downward end bracket ticks */}
                          <span className="absolute -bottom-1.5 left-0 h-2 w-1 bg-foreground/70" />
                          <span className="absolute -bottom-1.5 right-0 h-2 w-1 bg-foreground/70" />
                        </div>
                      )}
                    </div>
                  </div>
                )
              }

              const st = row.stage
              const range = previewRangeFor(st)
              const ids = elementIdsByStage.get(st.id) ?? []
              const isSelected = selectedStageId === st.id
              const isDropTarget = dropTargetRowId === st.id && dragRowId !== st.id
              const critHighlight = showCritical && st.isCritical

              return (
                <div
                  key={st.id}
                  draggable={canEdit}
                  onDragStart={(e) => {
                    setDragRowId(st.id)
                    e.dataTransfer.effectAllowed = 'move'
                  }}
                  onDragOver={(e) => {
                    if (!draggingSelection && (!dragRowId || dragRowId === st.id)) return
                    e.preventDefault()
                    setDropTargetRowId(st.id)
                  }}
                  onDragLeave={() => setDropTargetRowId((cur) => (cur === st.id ? null : cur))}
                  onDrop={(e) => {
                    e.preventDefault()
                    handleRowDrop(st.id)
                  }}
                  onDragEnd={() => {
                    setDragRowId(null)
                    setDropTargetRowId(null)
                  }}
                  onClick={() => setSelectedStageId(st.id)}
                  className={`flex border-b transition-colors ${isSelected ? 'bg-accent/40' : 'hover:bg-muted/20'} ${isDropTarget ? 'border-t-2 border-t-primary' : ''}`}
                  style={{ height: ROW_HEIGHT }}
                  data-testid={`gantt-row-${st.id}`}
                >
                  {/* Sticky left stage label + grip + 3D jump */}
                  <div
                    className={`sticky left-0 z-20 flex shrink-0 items-center justify-between gap-1.5 border-r px-2 text-xs backdrop-blur ${isSelected ? 'bg-accent/90' : 'bg-card/95'}`}
                    style={{ width: LABEL_COL_W }}
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <GripVertical className="size-3.5 shrink-0 cursor-grab text-muted-foreground/70" aria-hidden />
                      {st.kind === 'milestone' && <Diamond className="size-3 shrink-0 fill-primary text-primary" aria-hidden />}
                      <div className="min-w-0">
                        <div className="truncate font-medium" title={st.name}>
                          {st.name}
                        </div>
                        <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                          {st.kind === 'milestone' ? (
                            <span>Milestone · {st.plannedStart ?? 'Unscheduled'}</span>
                          ) : !st.scheduled ? (
                            <span>Unscheduled</span>
                          ) : (
                            <span>
                              {st.durationDays}d · {st.percentComplete}%
                              {st.totalFloatDays !== null && st.totalFloatDays > 0 ? ` · +${st.totalFloatDays}d float` : ''}
                            </span>
                          )}
                          {st.slipStatus === 'slipped' && (
                            <span className="font-semibold text-destructive">+{st.finishVarianceDays}d slip</span>
                          )}
                          {st.slipStatus === 'ahead' && (
                            <span className="font-semibold text-primary">{st.finishVarianceDays}d ahead</span>
                          )}
                        </div>
                      </div>
                    </div>
                    {ids.length > 0 && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 shrink-0 px-1.5 text-[10px]"
                        onClick={(e) => {
                          e.stopPropagation()
                          onShowInModel(ids)
                        }}
                        title={`Highlight ${ids.length} elements in 3D`}
                      >
                        3D ({ids.length})
                      </Button>
                    )}
                  </div>

                  {/* Timeline lane */}
                  <div className="relative flex-1">
                    {!range ? (
                      <div className="flex h-full items-center gap-2 px-3 text-[11px] text-muted-foreground">
                        <span>No planned dates</span>
                        {canEdit && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-[10px]"
                            onClick={(e) => {
                              e.stopPropagation()
                              const start = analysis.projectFinish ?? '2027-03-10'
                              const finish = addCalendarDays(start, 45)
                              setError(submit({ type: 'edit_construction_stage', stageId: st.id, plannedStart: start, plannedFinish: finish }, `schedule ${st.name}`))
                            }}
                          >
                            <CalendarClock className="size-3" data-icon="inline-start" />
                            Schedule now
                          </Button>
                        )}
                      </div>
                    ) : (
                      <>
                        {/* Baseline ghost bar underneath */}
                        {showBaseline && st.baselineStart && st.baselineFinish && st.kind !== 'milestone' && (
                          <div
                            className="pointer-events-none absolute bottom-1 h-1.5 rounded-full bg-muted-foreground/40"
                            style={{
                              left: xOfIso(st.baselineStart),
                              width: Math.max(8, xOfIso(st.baselineFinish) - xOfIso(st.baselineStart)),
                            }}
                            title={`Baseline: ${st.baselineStart} → ${st.baselineFinish}`}
                          />
                        )}

                        {/* Float whisker on non-critical tasks */}
                        {showFloat && !st.isCritical && st.lateFinish && st.kind !== 'milestone' && xOfIso(st.lateFinish) > xOfDay(range.finishDay) + 4 && (
                          <div
                            className="pointer-events-none absolute top-1/2 h-0.5 -translate-y-1/2 border-t-2 border-dashed border-muted-foreground/50"
                            style={{
                              left: xOfDay(range.finishDay),
                              width: xOfIso(st.lateFinish) - xOfDay(range.finishDay),
                            }}
                            title={`Total float: +${st.totalFloatDays}d (Late finish ${st.lateFinish})`}
                          />
                        )}

                        {/* Milestone Diamond vs. Split / Continuous Task Bar */}
                        {st.kind === 'milestone' ? (
                          <div
                            role="button"
                            tabIndex={0}
                            onPointerDown={(e) => beginBarDrag(e, st, 'move')}
                            className={`absolute top-1/2 z-10 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 ${canEdit ? 'cursor-grab active:cursor-grabbing' : ''}`}
                            style={{ left: xOfDay(range.startDay) }}
                            title={`${st.name} (${dayIndexToIso(range.startDay)})`}
                          >
                            <div
                              className={`size-4 rotate-45 border-2 ${critHighlight ? 'border-destructive bg-destructive' : 'border-primary bg-primary'}`}
                            />
                            <span className="whitespace-nowrap text-[11px] font-medium">
                              {dayIndexToIso(range.startDay)}
                              {range.dragging && range.delta !== 0 ? ` (${range.delta > 0 ? `+${range.delta}` : range.delta}d)` : ''}
                            </span>
                          </div>
                        ) : st.segments.length > 1 ? (
                          <div
                            onPointerDown={(e) => beginBarDrag(e, st, 'move')}
                            className={`absolute top-2 bottom-2.5 z-10 ${canEdit ? 'cursor-grab active:cursor-grabbing' : ''}`}
                            style={{ left: xOfDay(range.startDay), width: Math.max(18, xOfDay(range.finishDay) - xOfDay(range.startDay)) }}
                            title={`${st.name}: Split into ${st.segments.length} work segments (drag to shift)`}
                          >
                            {/* Dotted hold connector across full span */}
                            <div className="pointer-events-none absolute top-1/2 right-1 left-1 -translate-y-1/2 border-t-2 border-dotted border-foreground/60" />
                            {st.segments.map((seg, segIdx) => {
                              const segStart = xOfDay(isoToDayIndex(seg.start) + (range.dragging ? range.delta : 0)) - xOfDay(range.startDay)
                              const segW = Math.max(12, xOfIso(seg.finish) - xOfIso(seg.start))
                              return (
                                <div
                                  key={segIdx}
                                  className={`absolute top-0 bottom-0 flex items-center overflow-hidden rounded px-1.5 text-[10px] font-medium ${
                                    critHighlight ? 'bg-destructive text-destructive-foreground' : 'bg-primary text-primary-foreground'
                                  }`}
                                  style={{ left: Math.max(0, segStart), width: segW }}
                                  title={`${seg.label ?? `Segment ${segIdx + 1}`}: ${seg.start} → ${seg.finish}`}
                                >
                                  <span className="truncate">{seg.label ?? `Seg ${segIdx + 1}`}</span>
                                </div>
                              )
                            })}
                          </div>
                        ) : (
                          <div
                            onPointerDown={(e) => beginBarDrag(e, st, 'move')}
                            className={`group absolute top-2 bottom-2.5 z-10 flex items-center overflow-hidden rounded shadow-xs select-none ${
                              critHighlight
                                ? 'bg-destructive/90 text-destructive-foreground ring-1 ring-destructive'
                                : 'bg-primary/90 text-primary-foreground'
                            } ${canEdit ? 'cursor-grab active:cursor-grabbing' : ''}`}
                            style={{
                              left: xOfDay(range.startDay),
                              width: Math.max(20, xOfDay(range.finishDay) - xOfDay(range.startDay)),
                            }}
                            title={`${st.name}: ${dayIndexToIso(range.startDay)} → ${dayIndexToIso(range.finishDay)} (${st.percentComplete}% complete)`}
                          >
                            {/* Recorded % complete progress fill */}
                            {st.percentComplete > 0 && (
                              <div
                                className="pointer-events-none absolute top-0 bottom-0 left-0 bg-foreground/20"
                                style={{ width: `${Math.min(100, Math.max(0, st.percentComplete))}%` }}
                              />
                            )}
                            {/* Left resize handle */}
                            {canEdit && (
                              <div
                                onPointerDown={(e) => beginBarDrag(e, st, 'resize-start')}
                                className="absolute top-0 bottom-0 left-0 z-20 w-2 cursor-ew-resize hover:bg-foreground/30"
                                title="Drag left edge to adjust start date"
                              />
                            )}
                            <span className="relative z-10 truncate px-2 text-[10px] font-medium">
                              {dayIndexToIso(range.startDay).slice(5)} → {dayIndexToIso(range.finishDay).slice(5)}
                              {range.dragging && range.delta !== 0 ? ` (${range.delta > 0 ? `+${range.delta}` : range.delta}d)` : ''}
                            </span>
                            {/* Right resize handle */}
                            {canEdit && (
                              <div
                                onPointerDown={(e) => beginBarDrag(e, st, 'resize-end')}
                                className="absolute top-0 right-0 bottom-0 z-20 w-2 cursor-ew-resize hover:bg-foreground/30"
                                title="Drag right edge to adjust finish date"
                              />
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>

      {/* Inline Inspector for Selected Stage (edit dates, baseline, % complete, dependencies, 3D assignment) */}
      {selectedStage && selectedRaw && (
        <div className="flex flex-col gap-3 rounded-lg border bg-muted/15 p-4 text-xs" data-testid="gantt-stage-inspector">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold">{selectedStage.name}</span>
              <Badge variant={selectedStage.isCritical ? 'destructive' : 'secondary'}>
                {selectedStage.isCritical ? 'Critical Path' : selectedStage.totalFloatDays !== null ? `+${selectedStage.totalFloatDays}d float` : 'Unscheduled'}
              </Badge>
              {selectedStage.phaseId && <Badge variant="outline">{phaseNameById.get(selectedStage.phaseId) ?? selectedStage.phaseId}</Badge>}
            </div>
            <div className="flex items-center gap-1.5">
              {selectedIds.length > 0 && canEdit && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  onClick={() => setError(submit({ type: 'set_construction_stage', elementIds: [...selectedIds], stageId: selectedStage.id }, `assign selected to ${selectedStage.name}`))}
                >
                  Assign {selectedIds.length} selected in 3D
                </Button>
              )}
              {(elementIdsByStage.get(selectedStage.id)?.length ?? 0) > 0 && (
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onShowInModel(elementIdsByStage.get(selectedStage.id) ?? [])}>
                  Show {elementIdsByStage.get(selectedStage.id)?.length} in 3D
                </Button>
              )}
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-5">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-muted-foreground">Stage Name</span>
              <Input
                key={`${selectedStage.id}:${selectedStage.name}`}
                defaultValue={selectedStage.name}
                disabled={!canEdit}
                className="h-8 text-xs"
                onBlur={(e) => {
                  const n = e.target.value.trim()
                  if (n && n !== selectedStage.name) setError(submit({ type: 'edit_construction_stage', stageId: selectedStage.id, name: n }, `rename ${selectedStage.name}`))
                }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-muted-foreground">Parent Design Phase</span>
              <Select
                value={selectedStage.phaseId ?? NO_PHASE}
                disabled={!canEdit}
                onValueChange={(v) => setError(submit({ type: 'edit_construction_stage', stageId: selectedStage.id, phaseId: v === NO_PHASE ? null : v }, `relink phase`))}
              >
                <SelectTrigger size="sm" className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_PHASE}>No linked phase</SelectItem>
                  {phases.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-muted-foreground">Planned Start</span>
              <Input
                key={`${selectedStage.id}:s:${selectedStage.plannedStart ?? ''}`}
                type="date"
                defaultValue={selectedStage.plannedStart ?? ''}
                disabled={!canEdit}
                className="h-8 text-xs"
                onChange={(e) => {
                  const v = e.target.value || null
                  setError(
                    submit(
                      {
                        type: 'edit_construction_stage',
                        stageId: selectedStage.id,
                        plannedStart: v,
                        ...(selectedStage.kind === 'milestone' ? { plannedFinish: v } : {}),
                      },
                      `set start of ${selectedStage.name}`,
                    ),
                  )
                }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-muted-foreground">Planned Finish</span>
              <Input
                key={`${selectedStage.id}:f:${selectedStage.plannedFinish ?? ''}`}
                type="date"
                defaultValue={selectedStage.plannedFinish ?? ''}
                disabled={!canEdit || selectedStage.kind === 'milestone'}
                className="h-8 text-xs"
                onChange={(e) => setError(submit({ type: 'edit_construction_stage', stageId: selectedStage.id, plannedFinish: e.target.value || null }, `set finish of ${selectedStage.name}`))}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-muted-foreground">Recorded Progress ({selectedStage.percentComplete}%)</span>
              <Input
                key={`${selectedStage.id}:p:${selectedStage.percentComplete}`}
                type="number"
                min={0}
                max={100}
                step={5}
                defaultValue={selectedStage.percentComplete}
                disabled={!canEdit}
                className="h-8 text-xs"
                onBlur={(e) => {
                  const pct = Math.max(0, Math.min(100, Number(e.target.value) || 0))
                  if (pct !== selectedStage.percentComplete) {
                    setError(submit({ type: 'edit_construction_stage', stageId: selectedStage.id, percentComplete: pct }, `set progress ${pct}%`))
                  }
                }}
              />
            </label>
          </div>

          {/* Dependencies editor (FS/SS/FF/SF + lag/lead) */}
          <div className="flex flex-wrap items-center gap-2 border-t pt-2.5">
            <span className="font-medium text-muted-foreground">Predecessors:</span>
            {selectedStage.dependencies.length === 0 && <span className="text-muted-foreground">None</span>}
            {selectedStage.dependencies.map((dep, idx) => {
              const predName = rawById.get(dep.predecessorId)?.stage.name ?? dep.predecessorId
              const lagTxt = dep.lagDays ? ` ${dep.lagDays > 0 ? `+${dep.lagDays}` : dep.lagDays}d` : ''
              return (
                <Badge key={`${dep.predecessorId}-${idx}`} variant="secondary" className="gap-1.5 pr-1">
                  <span>
                    {predName.slice(0, 26)} [{dep.type}
                    {lagTxt}]
                  </span>
                  {canEdit && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-4 p-0 hover:bg-destructive/20"
                      onClick={() => {
                        const next = selectedStage.dependencies.filter((_, i) => i !== idx)
                        setError(submit({ type: 'edit_construction_stage', stageId: selectedStage.id, dependencies: next }, `remove dependency`))
                      }}
                      aria-label="Remove dependency"
                    >
                      <Trash2 className="size-3" />
                    </Button>
                  )}
                </Badge>
              )
            })}
            {canEdit && (
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                <Select value={newDepPred} onValueChange={setNewDepPred}>
                  <SelectTrigger size="sm" className="h-7 w-44 text-[11px]">
                    <SelectValue placeholder="Add predecessor…" />
                  </SelectTrigger>
                  <SelectContent>
                    {stages
                      .filter((s) => String(s.id) !== selectedStage.id)
                      .map((s) => (
                        <SelectItem key={s.id} value={String(s.id)}>
                          {s.stage.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                <Select value={newDepType} onValueChange={(v) => setNewDepType(v as StageDependencyType)}>
                  <SelectTrigger size="sm" className="h-7 w-20 text-[11px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="FS">FS</SelectItem>
                    <SelectItem value="SS">SS</SelectItem>
                    <SelectItem value="FF">FF</SelectItem>
                    <SelectItem value="SF">SF</SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  type="number"
                  value={newDepLag}
                  onChange={(e) => setNewDepLag(e.target.value)}
                  className="h-7 w-16 text-[11px]"
                  title="Lag (+) or lead (-) days"
                  placeholder="Lag d"
                />
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-[11px]"
                  disabled={!newDepPred}
                  onClick={() => {
                    const lag = Number.parseInt(newDepLag, 10) || 0
                    const next: StageDependency[] = [
                      ...selectedStage.dependencies,
                      { predecessorId: newDepPred, type: newDepType, ...(lag ? { lagDays: lag } : {}) },
                    ]
                    setError(submit({ type: 'edit_construction_stage', stageId: selectedStage.id, dependencies: next }, `link predecessor`))
                    setNewDepPred('')
                    setNewDepLag('0')
                  }}
                >
                  Link
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Quick-add Task or Milestone footer */}
      <form
        className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/10 px-3 py-2.5"
        onSubmit={(e) => {
          e.preventDefault()
          const trimmed = newName.trim()
          if (!trimmed || !model) return
          const start = analysis.projectFinish ?? '2027-03-10'
          const finish = newKind === 'milestone' ? start : addCalendarDays(start, 30)
          const err = submit(
            {
              type: 'add_construction_stage',
              stageId: newId(newKind === 'milestone' ? 'ms' : 'stage'),
              name: trimmed,
              kind: newKind,
              plannedStart: start,
              plannedFinish: finish,
            },
            `add ${newKind} ${trimmed}`,
          )
          setError(err)
          if (!err) setNewName('')
        }}
      >
        <Select value={newKind} onValueChange={(v) => setNewKind(v as 'task' | 'milestone')} disabled={!canEdit}>
          <SelectTrigger size="sm" className="h-8 w-32 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="task">4D Stage Bar</SelectItem>
            <SelectItem value="milestone">Milestone ♦</SelectItem>
          </SelectContent>
        </Select>
        <Input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder={newKind === 'milestone' ? 'Add milestone (e.g. Utility Energization)…' : 'Add construction stage (e.g. Phase 3 Commissioning)…'}
          disabled={!canEdit}
          className="max-w-md text-xs"
        />
        <Button type="submit" size="sm" disabled={!canEdit || !newName.trim()}>
          <Plus className="size-3.5" data-icon="inline-start" />
          Add {newKind === 'milestone' ? 'Milestone' : 'Stage'}
        </Button>
      </form>
    </div>
  )
}
