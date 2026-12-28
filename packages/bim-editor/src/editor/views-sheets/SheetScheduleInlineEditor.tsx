'use client'

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  evaluateScheduleV2,
  layoutScheduleTable,
  schedulePaperCellBoxes,
  scheduleTable,
  unitSystemOf,
  type Command,
  type ModelState,
  type Rect,
  type ScheduleDefinitionV2,
  type ScheduleV2Paper,
  type Vec2,
  type ViewElement,
} from '@permitzip/bim-kernel'
import { withModelPacks } from '@permitzip/bim-kernel/packs'
import {
  SCHEDULE_VARIES_TEXT,
  type CellValue,
  type ColumnValues,
  type RowKey,
  type RowSet,
  type RowSetColumn,
} from '@permitzip/bim-kernel/schedules'
import { openModelSchedule, type GroupedRowImpact, type TypeScopeImpact } from '@permitzip/bim-sync'
import { columnDisplayOf, type ScheduleUnits } from '@permitzip/bim-schedules-ui'
import { Badge, Button, Input, NativeSelect } from '@permitzip/bim-ui'
import { Check, ExternalLink, Lock, X } from 'lucide-react'
import { sanitizeRowSet } from '../schedules/local-schedule-connection'
import { KernelCellPlanner, scheduleGridUnits, viewScheduleDefinition } from '../schedules/schedule-planner'
import type { SubmitCommand } from './types'

/**
 * Inline cell editor for a list schedule placed on a drawing sheet (#838.2).
 *
 * Reuses the kernel's exact paper cell geometry (`schedulePaperCellBoxes` over
 * `evaluateScheduleV2` + `layoutScheduleTable` / `scheduleTable`) for cell hit-testing
 * and `KernelCellPlanner` (`session.planEdit`) for command generation, so sheet inline
 * edits, the full schedule grid, and scripts all share one authoritative writer and
 * one undoable command path.
 */

export interface SheetScheduleCell {
  /** Zero-based index among editable/body item rows in reading order. */
  readonly rowIndex: number
  /** Zero-based index among printed columns in reading order. */
  readonly colIndex: number
  readonly rowKey: RowKey
  readonly columnId: string
  readonly column: RowSetColumn
  readonly heading: string
  /** Current value formatted for editing (bare quantity in display unit, text, or `"true"`/`"false"`). */
  readonly initialText: string
  /** Printed display text shown on the sheet (e.g. for read-only display). */
  readonly displayText: string
  readonly rawValue: CellValue
  readonly varying: boolean
  readonly editable: boolean
  readonly readOnlyReason: string | null
  /** Exact cell bounds on the sheet in paper mm. */
  readonly rect: Rect
}

export interface SheetScheduleGridLayout {
  readonly viewId: string
  readonly viewName: string
  readonly definition: ScheduleDefinitionV2
  readonly rows: RowSet
  readonly units: ScheduleUnits
  readonly cells: readonly SheetScheduleCell[]
  readonly rowCount: number
  readonly colCount: number
}

const POPOVER_DEFAULT_WIDTH = 288
const POPOVER_DEFAULT_HEIGHT = 136
const VIEWPORT_MARGIN_PX = 10

function readCellValue(col: ColumnValues | undefined, idx: number): CellValue {
  if (!col) return null
  if (col.type === 'quantity') {
    const v = col.values[idx] ?? Number.NaN
    return Number.isNaN(v) ? null : v
  }
  if (col.type === 'boolean') {
    const v = col.values[idx] ?? -1
    return v === -1 ? null : v === 1
  }
  return col.values[idx] ?? null
}

function formatEditableText(column: RowSetColumn, value: CellValue, varying: boolean, units: ScheduleUnits): string {
  if (varying || value === null) return ''
  if (column.valueType === 'quantity' && typeof value === 'number') {
    return column.quantityKind ? units.format(column.quantityKind, value, columnDisplayOf(units, column)) : String(value)
  }
  if (column.valueType === 'boolean' && typeof value === 'boolean') {
    return value ? 'true' : 'false'
  }
  return String(value)
}

function formatDisplayText(column: RowSetColumn, value: CellValue, varying: boolean, units: ScheduleUnits): string {
  if (varying) return SCHEDULE_VARIES_TEXT
  if (value === null || value === '') return '—'
  if (column.valueType === 'boolean' && typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (column.valueType === 'quantity' && typeof value === 'number') {
    if (!column.quantityKind) return String(value)
    const display = columnDisplayOf(units, column)
    const num = units.format(column.quantityKind, value, display)
    const unit = units.heading(column.quantityKind, display)
    return unit ? `${num} ${unit}` : num
  }
  return String(value)
}

function parseTypedCellText(
  column: RowSetColumn,
  draftText: string,
  units: ScheduleUnits,
): { readonly ok: true; readonly value: CellValue } | { readonly ok: false; readonly reason: string } {
  const trimmed = draftText.trim()
  if (trimmed === '') return { ok: true, value: null }
  if (column.valueType === 'quantity') {
    if (column.quantityKind) {
      const display = columnDisplayOf(units, column)
      const parsed = units.parse(trimmed, column.quantityKind, display.unit ? { unit: display.unit } : undefined)
      return parsed.ok ? { ok: true, value: parsed.si } : { ok: false, reason: parsed.message }
    }
    const num = Number(trimmed)
    return Number.isFinite(num) ? { ok: true, value: num } : { ok: false, reason: `"${column.heading}" takes a number.` }
  }
  if (column.valueType === 'boolean') {
    const lower = trimmed.toLowerCase()
    if (lower === 'true' || lower === 'yes' || lower === '1') return { ok: true, value: true }
    if (lower === 'false' || lower === 'no' || lower === '0') return { ok: true, value: false }
    return { ok: false, reason: `"${column.heading}" is Yes or No.` }
  }
  if (column.valueType === 'choice' && column.choices && column.choices.length > 0 && !column.choices.includes(trimmed)) {
    return { ok: false, reason: `"${column.heading}" must be one of: ${column.choices.join(', ')}.` }
  }
  return { ok: true, value: draftText }
}

function defaultReadOnlyReason(column: RowSetColumn): string {
  if (column.lockedReason) return column.lockedReason
  if (column.kind === 'formula') return `"${column.heading}" is a formula column and cannot be edited directly.`
  if (column.kind === 'aggregate') return `"${column.heading}" is a computed aggregate column and cannot be edited directly.`
  if (column.kind === 'expand') return `"${column.heading}" lists related items. Open the full schedule to inspect them.`
  return `"${column.heading}" is read-only and cannot be edited directly.`
}

/**
 * Resolve every interactive body cell of a list schedule viewport placed on a sheet,
 * in exact paper-mm coordinates matching `drawScheduleTable`. Returns `null` for
 * form schedules, non-schedule views, or schedules with no rows.
 */
export function resolveSheetScheduleGrid(
  model: ModelState,
  view: ViewElement,
  viewportRect: Rect,
): SheetScheduleGridLayout | null {
  if (view.viewType !== 'schedule') return null
  if (view.props?.formSchedule && !view.props?.schedule && (!view.props?.scheduleV2 || view.props.scheduleV2.presentation.kind === 'form')) {
    return null
  }
  const definition = viewScheduleDefinition(model, view.id)
  if (!definition || definition.presentation.kind === 'form') return null

  return withModelPacks(model.modelId, () => {
    let rows: RowSet
    try {
      const session = openModelSchedule(model, definition, { viewId: view.id, revision: model.revision })
      rows = sanitizeRowSet(session.rows())
    } catch {
      return null
    }
    if (rows.rowCount === 0 || rows.columns.length === 0) return null

    const unitSystem = unitSystemOf(model)
    const units = scheduleGridUnits(definition, unitSystem)

    const paperLayout: ScheduleV2Paper | null = view.props?.scheduleV2
      ? (() => {
          const evaluated = evaluateScheduleV2(rows, definition, model.settings?.unitSystem)
          const table = layoutScheduleTable(evaluated, {
            textSizeMm: definition.display.textSizeMm,
            emptyText: definition.display.emptyText,
            widthsMm: evaluated.widthsMm,
            ...(definition.display.graphics ? { graphics: definition.display.graphics } : {}),
            ...(definition.footerNotes && definition.footerNotes.length > 0 ? { footerNotes: definition.footerNotes } : {}),
          })
          return { kind: 'list', table, columnIds: evaluated.columnIds }
        })()
      : view.props?.schedule
        ? {
            kind: 'list',
            table: scheduleTable(model, view.props.schedule, { phase: view.props }),
            columnIds: definition.columns.map((c): string | null => c.id),
          }
        : null

    if (!paperLayout || paperLayout.kind !== 'list') return null

    const paperBoxes = schedulePaperCellBoxes(paperLayout, { x: viewportRect.min.x, y: viewportRect.min.y })
    if (paperBoxes.length === 0) return null

    const columnById = new Map<string, RowSetColumn>()
    for (const col of rows.columns) columnById.set(col.id, col)

    // Map v1 printed item rows to RowSet item indices by elementId when needed, or use box.rowIndex directly for v2.
    const rowIndexByElementId = new Map<string, number>()
    const v1ItemFirstElementIds: Array<string | undefined> = []
    if (!view.props?.scheduleV2) {
      rows.elementIds.forEach((eid, idx) => {
        if (eid && !rowIndexByElementId.has(eid)) rowIndexByElementId.set(eid, idx)
      })
      for (let r = 0; r < paperLayout.table.evaluated.rows.length; r++) {
        const style = paperLayout.table.evaluated.rowStyles?.[r]
        if (style !== undefined && style !== 'item') continue
        v1ItemFirstElementIds.push(paperLayout.table.evaluated.elementIds[r]?.[0])
      }
    }

    const cells: SheetScheduleCell[] = []
    const seenRows = new Set<number>()
    const seenCols = new Set<number>()

    for (const box of paperBoxes) {
      // Skip nested expand child columns or v1 auto-count columns (null/undefined in columnIds).
      const explicitColumnId = paperLayout.columnIds ? (paperLayout.columnIds[box.colIndex] ?? null) : box.columnId
      if (!explicitColumnId) continue
      const col = columnById.get(box.columnId)
      if (!col) continue

      let sourceRowIdx = box.rowIndex
      if (!view.props?.scheduleV2) {
        const firstElId = v1ItemFirstElementIds[box.rowIndex]
        const mapped = firstElId !== undefined ? rowIndexByElementId.get(firstElId) : undefined
        if (mapped !== undefined) sourceRowIdx = mapped
      }
      if (sourceRowIdx < 0 || sourceRowIdx >= rows.rowCount) continue

      const rowKey = rows.rowKeys[sourceRowIdx]
      if (!rowKey) continue

      const rawValue = readCellValue(rows.values.get(box.columnId), sourceRowIdx)
      const varying = rows.varying?.get(box.columnId)?.has(rowKey) === true
      const editable = col.writer !== null && col.kind !== 'expand'
      const readOnlyReason = editable ? null : defaultReadOnlyReason(col)
      seenRows.add(box.rowIndex)
      seenCols.add(box.colIndex)
      cells.push({
        rowIndex: box.rowIndex,
        colIndex: box.colIndex,
        rowKey,
        columnId: box.columnId,
        column: col,
        heading: col.heading,
        initialText: formatEditableText(col, rawValue, varying, units),
        displayText: formatDisplayText(col, rawValue, varying, units),
        rawValue,
        varying,
        editable,
        readOnlyReason,
        rect: {
          min: { x: box.xMm, y: box.yMm },
          max: { x: box.xMm + box.widthMm, y: box.yMm + box.heightMm },
        },
      })
    }

    if (cells.length === 0) return null
    return {
      viewId: view.id,
      viewName: view.name,
      definition,
      rows,
      units,
      cells,
      rowCount: seenRows.size,
      colCount: seenCols.size,
    }
  })
}

/** Find the body cell under `paperPoint`, or fall back to the first editable cell (or first cell) when clicking the title/header. */
export function hitTestSheetScheduleCell(grid: SheetScheduleGridLayout, paperPoint: Vec2 | null): SheetScheduleCell | null {
  if (grid.cells.length === 0) return null
  if (paperPoint) {
    for (const cell of grid.cells) {
      if (
        paperPoint.x >= cell.rect.min.x &&
        paperPoint.x <= cell.rect.max.x &&
        paperPoint.y >= cell.rect.min.y &&
        paperPoint.y <= cell.rect.max.y
      ) {
        return cell
      }
    }
  }
  return grid.cells.find((c) => c.editable) ?? grid.cells[0] ?? null
}

/**
 * Clamp an overlay card's top-left pixel coordinate strictly inside the canvas viewport
 * so the inline cell editor never clips past edges (including 1440×900 or tight panes).
 */
export function clampSheetOverlayRect(
  anchor: { readonly x: number; readonly y: number; readonly w: number; readonly h: number },
  viewport: { readonly width: number; readonly height: number },
  overlay: { readonly width: number; readonly height: number },
  margin = VIEWPORT_MARGIN_PX,
): { readonly left: number; readonly top: number } {
  const maxLeft = Math.max(margin, viewport.width - overlay.width - margin)
  const maxTop = Math.max(margin, viewport.height - overlay.height - margin)
  const preferredLeft = anchor.x
  // Prefer anchoring directly below the cell when there is room; otherwise flip above or clamp inside viewport.
  const belowTop = anchor.y + anchor.h + 4
  const aboveTop = anchor.y - overlay.height - 4
  const preferredTop =
    belowTop + overlay.height + margin <= viewport.height
      ? belowTop
      : aboveTop >= margin
        ? aboveTop
        : anchor.y
  return {
    left: Math.round(Math.max(margin, Math.min(preferredLeft, maxLeft))),
    top: Math.round(Math.max(margin, Math.min(preferredTop, maxTop))),
  }
}

export interface SheetScheduleInlineEditorProps {
  readonly model: ModelState
  readonly grid: SheetScheduleGridLayout
  readonly activeCell: { readonly rowIndex: number; readonly colIndex: number }
  readonly canEdit: boolean
  readonly blockedReason: string
  /** Paper dimensions in mm, used to project paper-mm cell boxes to canvas-viewport pixels. */
  readonly paper: Vec2
  /** Ref to the paper element (`drawing-paper`) and canvas viewport (`sheet-canvas`). */
  readonly paperElement: HTMLElement | null
  readonly viewportElement: HTMLElement | null
  /** Zoom level (triggers anchor re-measurement when zooming/panning). */
  readonly zoom: number
  readonly onActiveCellChange: (next: { readonly rowIndex: number; readonly colIndex: number }) => void
  readonly onSubmitCommand: SubmitCommand
  readonly onOpenFullSchedule: (viewId: string) => void
  readonly onClose: () => void
}

interface PendingConfirmEdit {
  readonly model: ModelState
  readonly revision: ModelState['revision']
  readonly viewId: string
  readonly rowKey: RowKey
  readonly columnId: string
  readonly command: Command
  readonly label: string
  readonly typeScope: readonly TypeScopeImpact[]
  readonly groupedRows: readonly GroupedRowImpact[]
}

export function SheetScheduleInlineEditor({
  model,
  grid,
  activeCell,
  canEdit,
  blockedReason,
  paper,
  paperElement,
  viewportElement,
  zoom,
  onActiveCellChange,
  onSubmitCommand,
  onOpenFullSchedule,
  onClose,
}: SheetScheduleInlineEditorProps) {
  const cell = useMemo(() => {
    return (
      grid.cells.find((c) => c.rowIndex === activeCell.rowIndex && c.colIndex === activeCell.colIndex) ??
      grid.cells.find((c) => c.editable) ??
      grid.cells[0] ??
      null
    )
  }, [grid.cells, activeCell.rowIndex, activeCell.colIndex])

  const cellKey = cell ? `${cell.rowKey}:${cell.columnId}` : ''
  const [draft, setDraft] = useState(() => cell?.initialText ?? '')
  const [error, setError] = useState<string | null>(null)
  const [confirmation, setPendingConfirm] = useState<PendingConfirmEdit | null>(null)
  // A type can gain instances without changing the displayed value. Only expose
  // the exact impact that was planned for this editable cell and model snapshot.
  const pendingConfirm = confirmation && canEdit && cell?.editable &&
    confirmation.model === model && confirmation.revision === model.revision &&
    confirmation.viewId === grid.viewId && confirmation.rowKey === cell.rowKey &&
    confirmation.columnId === cell.columnId ? confirmation : null
  const cardRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const selectRef = useRef<HTMLSelectElement | null>(null)
  const readOnlyRef = useRef<HTMLDivElement | null>(null)
  const cancelConfirmRef = useRef<HTMLButtonElement | null>(null)
  const skipBlurCommitRef = useRef(false)
  const modelRef = useRef(model)
  modelRef.current = model

  const planner = useMemo(() => new KernelCellPlanner({ model: () => modelRef.current }), [])

  // Reset local draft & focus input whenever the active cell changes.
  useEffect(() => {
    setDraft(cell?.initialText ?? '')
    setError(null)
    setPendingConfirm(null)
    skipBlurCommitRef.current = false
  }, [cellKey, cell?.initialText])

  useEffect(() => {
    if (confirmation && !pendingConfirm) {
      setPendingConfirm(null)
      setDraft(cell?.initialText ?? '')
      skipBlurCommitRef.current = false
    }
  }, [confirmation, pendingConfirm, cell?.initialText])

  useEffect(() => {
    if (pendingConfirm) {
      cancelConfirmRef.current?.focus()
    }
  }, [pendingConfirm])

  useEffect(() => {
    if (!cell) return
    if (canEdit && cell.editable) {
      if (cell.column.valueType === 'boolean' || (cell.column.valueType === 'choice' && cell.column.choices && cell.column.choices.length > 0)) {
        selectRef.current?.focus()
      } else {
        inputRef.current?.focus()
        inputRef.current?.select()
      }
    } else {
      readOnlyRef.current?.focus()
    }
  }, [cellKey, canEdit, cell])

  // Compute clamped pixel coordinates inside the canvas viewport.
  const [position, setPosition] = useState<{ readonly left: number; readonly top: number }>({
    left: VIEWPORT_MARGIN_PX,
    top: VIEWPORT_MARGIN_PX,
  })

  useLayoutEffect(() => {
    if (!cell) return
    const vpRect = viewportElement?.getBoundingClientRect()
    const paperRect = paperElement?.getBoundingClientRect()
    const cardRect = cardRef.current?.getBoundingClientRect()
    const overlayW = cardRect && cardRect.width > 0 ? cardRect.width : POPOVER_DEFAULT_WIDTH
    const overlayH = cardRect && cardRect.height > 0 ? cardRect.height : POPOVER_DEFAULT_HEIGHT

    if (vpRect && paperRect && vpRect.width > 0 && vpRect.height > 0 && paperRect.width > 0 && paperRect.height > 0) {
      const scaleX = paperRect.width / paper.x
      const scaleY = paperRect.height / paper.y
      const anchor = {
        x: paperRect.left - vpRect.left + cell.rect.min.x * scaleX,
        y: paperRect.top - vpRect.top + cell.rect.min.y * scaleY,
        w: (cell.rect.max.x - cell.rect.min.x) * scaleX,
        h: (cell.rect.max.y - cell.rect.min.y) * scaleY,
      }
      setPosition(clampSheetOverlayRect(anchor, { width: vpRect.width, height: vpRect.height }, { width: overlayW, height: overlayH }))
      return
    }

    // Fallback when layout metrics are 0 (e.g. jsdom unit tests): clamp within a nominal 1440×900 viewport.
    const nominalVp = { width: 1440, height: 900 }
    const anchor = {
      x: (cell.rect.min.x / Math.max(paper.x, 1)) * nominalVp.width,
      y: (cell.rect.min.y / Math.max(paper.y, 1)) * nominalVp.height,
      w: ((cell.rect.max.x - cell.rect.min.x) / Math.max(paper.x, 1)) * nominalVp.width,
      h: ((cell.rect.max.y - cell.rect.min.y) / Math.max(paper.y, 1)) * nominalVp.height,
    }
    setPosition(clampSheetOverlayRect(anchor, nominalVp, { width: overlayW, height: overlayH }))
  }, [cell, error, paper.x, paper.y, paperElement, pendingConfirm, viewportElement, zoom])

  const effectiveReadOnly = !canEdit || !cell?.editable
  const readOnlyMessage = !canEdit
    ? blockedReason || 'This model is read-only.'
    : (cell?.readOnlyReason ?? 'This cell is read-only.')

  const unitSuffix = useMemo(() => {
    if (!cell || cell.column.valueType !== 'quantity' || !cell.column.quantityKind) return ''
    return grid.units.heading(cell.column.quantityKind, columnDisplayOf(grid.units, cell.column))
  }, [cell, grid.units])

  const scopeBadge = useMemo(() => {
    if (!cell || effectiveReadOnly) return null
    if (cell.column.writer?.scope === 'type') return 'Type parameter'
    return null
  }, [cell, effectiveReadOnly])

  const commitCurrent = useCallback(
    (valueText: string): boolean => {
      if (!cell || effectiveReadOnly) return true
      if (valueText === cell.initialText) {
        setError(null)
        setPendingConfirm(null)
        return true
      }
      const parsed = parseTypedCellText(cell.column, valueText, grid.units)
      if (!parsed.ok) {
        setError(parsed.reason)
        setPendingConfirm(null)
        return false
      }
      const planned = planner.plan(grid.rows, {
        source: 'type',
        edits: [{ rowKey: cell.rowKey, columnId: cell.columnId, value: parsed.value }],
      })
      if (!planned.command) {
        setError(planned.refusals[0]?.reason ?? 'This cell could not be changed.')
        setPendingConfirm(null)
        return false
      }
      // A grouped row can have just one unlocked item. Still show what stays locked.
      const groupedImpacts = planned.groupedRows ?? []
      if (planned.typeScope.length > 0 || groupedImpacts.length > 0) {
        setError(null)
        setPendingConfirm({
          model,
          revision: model.revision,
          viewId: grid.viewId,
          rowKey: cell.rowKey,
          columnId: cell.columnId,
          command: planned.command,
          label: `Edit ${grid.viewName} (${cell.heading})`,
          typeScope: planned.typeScope,
          groupedRows: groupedImpacts,
        })
        return false
      }
      const refusal = onSubmitCommand(planned.command, `Edit ${grid.viewName} (${cell.heading})`)
      if (refusal) {
        setError(refusal)
        setPendingConfirm(null)
        return false
      }
      setError(null)
      setPendingConfirm(null)
      return true
    },
    [cell, effectiveReadOnly, grid.rows, grid.units, grid.viewId, grid.viewName, model, onSubmitCommand, planner],
  )

  const confirmPending = useCallback(() => {
    if (!pendingConfirm) return
    const refusal = onSubmitCommand(pendingConfirm.command, pendingConfirm.label)
    if (refusal) {
      setError(refusal)
      setPendingConfirm(null)
      skipBlurCommitRef.current = false
      return
    }
    setError(null)
    setPendingConfirm(null)
    skipBlurCommitRef.current = true
    onClose()
  }, [onClose, onSubmitCommand, pendingConfirm])

  const cancelPending = useCallback(() => {
    setPendingConfirm(null)
    setError(null)
    skipBlurCommitRef.current = false
    if (cell) setDraft(cell.initialText)
    if (canEdit && cell?.editable) {
      if (cell.column.valueType === 'boolean' || (cell.column.valueType === 'choice' && cell.column.choices && cell.column.choices.length > 0)) {
        selectRef.current?.focus()
      } else {
        inputRef.current?.focus()
      }
    }
  }, [canEdit, cell])

  const moveCell = useCallback(
    (delta: 1 | -1) => {
      if (!cell || grid.cells.length <= 1) return
      const currentIdx = grid.cells.findIndex((c) => c.rowIndex === cell.rowIndex && c.colIndex === cell.colIndex)
      if (currentIdx < 0) return
      const nextIdx = (currentIdx + delta + grid.cells.length) % grid.cells.length
      const next = grid.cells[nextIdx]
      if (!next) return
      skipBlurCommitRef.current = true
      onActiveCellChange({ rowIndex: next.rowIndex, colIndex: next.colIndex })
    },
    [cell, grid.cells, onActiveCellChange],
  )

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        skipBlurCommitRef.current = true
        setPendingConfirm(null)
        onClose()
        return
      }
      if (pendingConfirm) return
      if (e.key === 'Tab') {
        e.preventDefault()
        e.stopPropagation()
        if (effectiveReadOnly || commitCurrent(draft)) {
          moveCell(e.shiftKey ? -1 : 1)
        }
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        if (effectiveReadOnly) {
          skipBlurCommitRef.current = true
          onClose()
          return
        }
        if (commitCurrent(draft)) {
          skipBlurCommitRef.current = true
          onClose()
        }
      }
    },
    [commitCurrent, draft, effectiveReadOnly, moveCell, onClose, pendingConfirm],
  )

  const handleBlur = useCallback(
    (e: React.FocusEvent<HTMLDivElement>) => {
      if (skipBlurCommitRef.current) return
      const nextTarget = e.relatedTarget as Node | null
      if (nextTarget && cardRef.current?.contains(nextTarget)) return
      if (pendingConfirm) return
      if (effectiveReadOnly) {
        onClose()
        return
      }
      if (commitCurrent(draft)) {
        onClose()
      }
    },
    [commitCurrent, draft, effectiveReadOnly, onClose, pendingConfirm],
  )

  if (!cell) return null

  const isSelectControl =
    !effectiveReadOnly &&
    (cell.column.valueType === 'boolean' ||
      (cell.column.valueType === 'choice' && Boolean(cell.column.choices && cell.column.choices.length > 0)))

  const pendingTypeInstanceCount = pendingConfirm
    ? pendingConfirm.typeScope.reduce((n, impact) => n + impact.instanceCount, 0)
    : 0
  const pendingTypeLabels = pendingConfirm
    ? pendingConfirm.typeScope
        .map((impact) => impact.typeLabel)
        .filter(Boolean)
        .join(', ')
    : ''
  const pendingGroupedCount = pendingConfirm
    ? pendingConfirm.groupedRows.reduce((n, impact) => n + impact.itemCount, 0)
    : 0

  return (
    <div
      ref={cardRef}
      role="dialog"
      aria-label={`Edit ${cell.heading} in ${grid.viewName}`}
      data-testid="sheet-schedule-inline-editor"
      data-cell-row={cell.rowIndex}
      data-cell-col={cell.colIndex}
      data-column-id={cell.columnId}
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
      className="pointer-events-auto absolute z-40 flex w-72 max-w-[calc(100%-20px)] flex-col gap-2 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-panel) p-2.5 text-(--mutiny-text) shadow-lg"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={handleBlur}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-xs font-semibold text-(--mutiny-text)" data-testid="sheet-schedule-cell-heading">
            {cell.heading}
          </span>
          {unitSuffix ? (
            <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
              {unitSuffix}
            </Badge>
          ) : null}
          {scopeBadge ? (
            <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
              {scopeBadge}
            </Badge>
          ) : null}
          {effectiveReadOnly ? (
            <Badge variant="secondary" className="px-1.5 py-0 text-[10px]" data-testid="sheet-schedule-readonly-badge">
              <Lock className="size-2.5" aria-hidden />
              Read-only
            </Badge>
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Close inline cell editor"
          data-testid="sheet-schedule-close"
          onPointerDown={() => {
            skipBlurCommitRef.current = true
          }}
          onClick={() => {
            skipBlurCommitRef.current = true
            setPendingConfirm(null)
            onClose()
          }}
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      </div>

      {effectiveReadOnly ? (
        <div
          ref={readOnlyRef}
          tabIndex={0}
          onKeyDown={handleKeyDown}
          data-testid="sheet-schedule-readonly-feedback"
          className="flex flex-col gap-1 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-subtle) px-2.5 py-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-(--mutiny-focus-ring)"
        >
          <span className="font-mono text-(--mutiny-text)">{cell.displayText}</span>
          <span className="text-[11px] text-(--mutiny-muted)">{readOnlyMessage}</span>
        </div>
      ) : isSelectControl ? (
        <div className="flex items-center gap-1.5">
          <NativeSelect
            ref={selectRef}
            aria-label={cell.heading}
            data-testid="sheet-schedule-cell-input"
            className="h-8 flex-1 text-xs"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
              setError(null)
              if (pendingConfirm) setPendingConfirm(null)
            }}
            onKeyDown={handleKeyDown}
          >
            <option value="">—</option>
            {cell.column.valueType === 'boolean' ? (
              <>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </>
            ) : (
              (cell.column.choices ?? []).map((choice) => (
                <option key={choice} value={choice}>
                  {choice}
                </option>
              ))
            )}
          </NativeSelect>
          <Button
            type="button"
            size="icon-sm"
            aria-label="Save cell"
            data-testid="sheet-schedule-commit"
            onPointerDown={() => {
              skipBlurCommitRef.current = true
            }}
            onClick={() => {
              if (commitCurrent(draft)) {
                onClose()
              } else {
                skipBlurCommitRef.current = false
              }
            }}
          >
            <Check className="size-3.5" aria-hidden />
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-1.5">
          <Input
            ref={inputRef}
            aria-label={cell.heading}
            data-testid="sheet-schedule-cell-input"
            className="h-8 flex-1 text-xs"
            value={draft}
            placeholder={cell.varying ? SCHEDULE_VARIES_TEXT : `Enter ${cell.heading.toLowerCase()}…`}
            aria-invalid={error !== null}
            onChange={(e) => {
              setDraft(e.target.value)
              if (error) setError(null)
              if (pendingConfirm) setPendingConfirm(null)
            }}
            onKeyDown={handleKeyDown}
          />
          <Button
            type="button"
            size="icon-sm"
            aria-label="Save cell"
            data-testid="sheet-schedule-commit"
            onPointerDown={() => {
              skipBlurCommitRef.current = true
            }}
            onClick={() => {
              if (commitCurrent(draft)) {
                onClose()
              } else {
                skipBlurCommitRef.current = false
              }
            }}
          >
            <Check className="size-3.5" aria-hidden />
          </Button>
        </div>
      )}

      {pendingConfirm ? (
        <div
          role="alert"
          data-testid="sheet-schedule-confirm-banner"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              skipBlurCommitRef.current = true
              setPendingConfirm(null)
              onClose()
            }
          }}
          className="flex flex-col gap-2 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-subtle) p-2 text-xs text-(--mutiny-text)"
        >
          <div className="flex flex-col gap-0.5 text-[11px] leading-snug">
            {pendingConfirm.typeScope.length > 0 ? (
              <span>
                This edits the shared type across {pendingTypeInstanceCount} elements
                {pendingTypeLabels ? ` (${pendingTypeLabels})` : ''}. Instance locks do not prevent type changes.
              </span>
            ) : null}
            {pendingConfirm.groupedRows.length > 0 ? (
              pendingConfirm.groupedRows.some((g) => g.lockedCount)
                ? <span>{pendingConfirm.groupedRows.map((g) => g.message).join(' ')}</span>
                : <span>This grouped row updates {pendingGroupedCount} elements.</span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="default"
              size="sm"
              data-testid="sheet-schedule-confirm-apply"
              onPointerDown={() => {
                skipBlurCommitRef.current = true
              }}
              onClick={confirmPending}
            >
              {pendingConfirm.groupedRows.some((g) => g.lockedCount) ? 'Apply changes' : 'Apply to all'}
            </Button>
            <Button
              ref={cancelConfirmRef}
              type="button"
              variant="outline"
              size="sm"
              data-testid="sheet-schedule-confirm-cancel"
              onClick={cancelPending}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto px-1 py-0 text-[11px]"
              data-testid="sheet-schedule-open-full"
              onPointerDown={() => {
                skipBlurCommitRef.current = true
              }}
              onClick={() => {
                skipBlurCommitRef.current = true
                setPendingConfirm(null)
                onClose()
                onOpenFullSchedule(grid.viewId)
              }}
            >
              Open full schedule
              <ExternalLink className="size-3" aria-hidden />
            </Button>
          </div>
        </div>
      ) : null}

      {error ? (
        <p role="alert" data-testid="sheet-schedule-cell-error" className="text-[11px] text-(--mutiny-danger)">
          {error}
        </p>
      ) : null}

      <div className="flex items-center justify-between gap-2 border-t border-(--mutiny-border) pt-1.5 text-[11px] text-(--mutiny-muted)">
        <span className="truncate">
          Row {cell.rowIndex + 1}/{grid.rowCount} · Tab to move
        </span>
        {!pendingConfirm ? (
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto px-0 py-0 text-[11px]"
            data-testid="sheet-schedule-open-full"
            onPointerDown={() => {
              skipBlurCommitRef.current = true
            }}
            onClick={() => {
              skipBlurCommitRef.current = true
              onClose()
              onOpenFullSchedule(grid.viewId)
            }}
          >
            Open full schedule
            <ExternalLink className="size-3" aria-hidden />
          </Button>
        ) : null}
      </div>
    </div>
  )
}
