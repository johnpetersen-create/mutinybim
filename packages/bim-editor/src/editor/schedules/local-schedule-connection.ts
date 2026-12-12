import type { Command, ModelState, ScheduleDefinitionV2 } from '@permitzip/bim-kernel'
import { ScheduleDefinitionError, type RowSet, type RowSetColumn } from '@permitzip/bim-kernel/schedules'
import {
  openModelSchedule,
  type ActorRef,
  type CellCommandPlanner,
  type CellEditBatch,
  type CellRef,
  type EditOutcome,
  type EditPreview,
} from '@permitzip/bim-sync'
import type {
  ScheduleConnection as GridScheduleConnection,
  ScheduleEvent as GridScheduleEvent,
  ScheduleSubscription as GridScheduleSubscription,
  ScheduleTarget as GridScheduleTarget,
  ScheduleWindow,
} from '@permitzip/bim-schedules-ui'
import type { SubmitCommand } from '../views-sheets/types'
import { viewScheduleDefinition } from './schedule-planner'

/**
 * Deduplicates `RowSet.columns` by column ID (keeping the last entry, which
 * matches `RowSet.values`'s map-overwrite semantics when the engine appends a
 * synthetic `count` column for `itemize: false` schedules that already have a
 * column with `id: "count"`). Prevents duplicate React keys and column-index
 * collisions in `<DataGrid>`.
 */
export function sanitizeRowSet<T extends { readonly columns: readonly RowSetColumn[] }>(rows: T): T {
  const seen = new Set<string>()
  let hasDup = false
  for (const col of rows.columns) {
    if (seen.has(col.id)) {
      hasDup = true
      break
    }
    seen.add(col.id)
  }
  if (!hasDup) return rows

  const lastIndexById = new Map<string, number>()
  rows.columns.forEach((col, i) => lastIndexById.set(col.id, i))
  const columns: RowSetColumn[] = []
  rows.columns.forEach((col, i) => {
    if (lastIndexById.get(col.id) === i) columns.push(col)
  })
  return { ...rows, columns }
}

export interface LocalScheduleConnectionOptions {
  readonly actor: ActorRef
  readonly getModel: () => ModelState | null
  readonly planner: CellCommandPlanner
  readonly submit: SubmitCommand
  readonly onUndo: () => void
  readonly onRedo: () => void
}

export interface LocalScheduleConnection extends GridScheduleConnection {
  /** Re-evaluate every open local subscription against the latest `ModelState`. */
  refresh(): void
  /** Tear down all open local subscriptions. */
  dispose(): void
}

interface LocalSub {
  readonly target: GridScheduleTarget
  readonly listener: (event: GridScheduleEvent) => void
  window: ScheduleWindow
  rows: RowSet | null
  cached: {
    readonly model: ModelState
    readonly viewId: string
    readonly definition: ScheduleDefinitionV2
    readonly session: ReturnType<typeof openModelSchedule>
  } | null
  closed: boolean
}

function resolveLocalDefinition(
  model: ModelState,
  target: GridScheduleTarget,
): { readonly viewId: string; readonly definition: ScheduleDefinitionV2 } | { readonly reason: 'deleted' | 'closed'; readonly message: string } {
  if ('viewId' in target) {
    const el = model.elements[target.viewId]
    if (!el || el.kind !== 'view' || el.deleted) {
      return { reason: 'deleted', message: 'This schedule was deleted.' }
    }
    const def = viewScheduleDefinition(model, target.viewId)
    if (!def) {
      return { reason: 'closed', message: 'This view has no schedule yet. Choose what it lists in the schedule builder first.' }
    }
    if (def.presentation.kind === 'form') {
      return { reason: 'closed', message: 'Form schedules open on their sheet for now. The grid shows list schedules.' }
    }
    return { viewId: target.viewId, definition: def }
  }
  return { viewId: `adhoc:${target.definition.name}`, definition: target.definition as unknown as ScheduleDefinitionV2 }
}

function evaluateSub(sub: LocalSub, getModel: () => ModelState | null): void {
  if (sub.closed) return
  const model = getModel()
  if (!model) return
  const resolved = resolveLocalDefinition(model, sub.target)
  if ('reason' in resolved) {
    sub.rows = null
    sub.cached = null
    sub.listener({ type: 'closed', reason: resolved.reason, message: resolved.message })
    return
  }
  try {
    const session =
      sub.cached &&
      sub.cached.model === model &&
      sub.cached.viewId === resolved.viewId &&
      sub.cached.definition === resolved.definition
        ? sub.cached.session
        : openModelSchedule(model, resolved.definition, {
            viewId: resolved.viewId,
            revision: model.revision,
          })
    sub.cached = { model, viewId: resolved.viewId, definition: resolved.definition, session }
    const sliced = sanitizeRowSet(session.window(sub.window.offset, sub.window.limit))
    sub.rows = sliced
    sub.listener({ type: 'rows', rows: sliced })
  } catch (err) {
    sub.rows = null
    sub.cached = null
    const message =
      err instanceof ScheduleDefinitionError
        ? `This schedule can't be shown: ${err.problems.map((p) => p.message).join(' ')}`
        : err instanceof Error
          ? err.message
          : 'This schedule could not be evaluated.'
    sub.listener({ type: 'closed', reason: 'closed', message })
  }
}

/**
 * Local in-browser `ScheduleConnection` evaluated directly against the loaded
 * `ModelState` through the kernel's `openModelSchedule`. Used when no live
 * sync socket is connected yet, or as a fallback when a live-sync evaluator
 * closes a list schedule with an evaluation error.
 */
export function createLocalScheduleConnection(options: LocalScheduleConnectionOptions): LocalScheduleConnection {
  const subs = new Set<LocalSub>()

  const preview = (sub: LocalSub, batch: CellEditBatch): EditPreview => {
    if (!sub.rows) {
      return {
        typeScope: [],
        refusals: batch.edits.map((e) => ({ rowKey: e.rowKey, columnId: e.columnId, ...(e.parent ? { parent: e.parent } : {}), reason: 'The schedule rows have not loaded yet.' })),
      }
    }
    const planned = options.planner.plan(sub.rows, batch)
    return {
      typeScope: planned.typeScope,
      ...(planned.groupedRows && planned.groupedRows.length > 0 ? { groupedRows: planned.groupedRows } : {}),
      refusals: planned.refusals,
    }
  }

  const edit = (sub: LocalSub, batch: CellEditBatch): EditOutcome => {
    if (!sub.rows) return { ok: false, message: 'The schedule rows have not loaded yet.' }
    const planned = options.planner.plan(sub.rows, batch)
    if (!planned.command) {
      const first = planned.refusals[0]?.reason ?? 'This cell could not be changed.'
      return { ok: false, message: first }
    }
    const label = batch.edits.length === 1 ? 'Schedule cell edit' : `Schedule edit (${batch.edits.length} cells)`
    const refused = options.submit(planned.command as Command, label)
    if (refused) return { ok: false, message: refused }
    const revision = options.getModel()?.revision ?? sub.rows.revision
    evaluateSub(sub, options.getModel)
    return { ok: true, revision, refusals: planned.refusals }
  }

  return {
    actor: options.actor,
    open(target, listener): GridScheduleSubscription {
      const sub: LocalSub = {
        target,
        listener,
        window: { offset: 0, limit: 200 },
        rows: null,
        cached: null,
        closed: false,
      }
      subs.add(sub)
      evaluateSub(sub, options.getModel)
      return {
        close: () => {
          sub.closed = true
          subs.delete(sub)
        },
        requestWindow: (window) => {
          sub.window = window
          evaluateSub(sub, options.getModel)
        },
        preview: (batch) => Promise.resolve(preview(sub, batch)),
        edit: (batch) => Promise.resolve(edit(sub, batch)),
        setEditingCell: () => {},
        explain: (cell: CellRef) =>
          Promise.resolve(sub.rows && options.planner.explain ? options.planner.explain(sub.rows, cell) : null),
        undo: () => options.onUndo(),
        redo: () => options.onRedo(),
      }
    },
    refresh() {
      for (const sub of [...subs]) evaluateSub(sub, options.getModel)
    },
    dispose() {
      for (const sub of [...subs]) sub.closed = true
      subs.clear()
    },
  }
}

/**
 * Wraps a live-sync grid connection so every received `RowSet` is sanitized
 * against duplicate column IDs, and a server-side evaluation close
 * (`reason: "closed"`, not `"deleted"` or `"denied"`) falls back seamlessly to
 * local kernel evaluation over the loaded model.
 */
export function wrapGridConnectionWithFallback(
  live: GridScheduleConnection,
  local: GridScheduleConnection,
): GridScheduleConnection {
  return {
    actor: live.actor,
    open(target, listener): GridScheduleSubscription {
      let fallbackSub: GridScheduleSubscription | null = null
      let closedByCaller = false

      const liveSub = live.open(target, (event) => {
        if (closedByCaller || fallbackSub) return
        if (event.type === 'rows') {
          listener({ ...event, rows: sanitizeRowSet(event.rows) })
          return
        }
        if (event.type === 'closed' && event.reason === 'closed') {
          fallbackSub = local.open(target, listener)
          return
        }
        listener(event)
      })

      const active = () => fallbackSub ?? liveSub

      return {
        close: () => {
          closedByCaller = true
          liveSub.close()
          fallbackSub?.close()
          fallbackSub = null
        },
        requestWindow: (window) => active().requestWindow(window),
        preview: (batch) => active().preview(batch),
        edit: (batch) => active().edit(batch),
        setEditingCell: (cell) => active().setEditingCell(cell),
        explain: (cell) => active().explain(cell),
        undo: () => active().undo(),
        redo: () => active().redo(),
      }
    },
  }
}
