/** @jest-environment node */
import { createShowcaseDemoModel } from '@permitzip/bim-first-party/seed'
import { asRevision, partDefinition, type Actor, type Command, type ModelState, type ScheduleDefinitionV2 } from '@permitzip/bim-kernel'
import {
  InMemoryCommitStore, LocalScheduleClient, LocalScheduleRunner, Sequencer, SyncScheduleConnection,
  kernelScheduleEvaluator, previewSchedulePlan, schedulePlanChanged, type ScheduleEvent,
} from '@permitzip/bim-sync'
import { commit, levelRecord, modelOf } from '../../bim-kernel/__tests__/q7-fixtures'
import { KernelCellPlanner } from '../src/editor/schedules/schedule-planner'

// G-466: one schedule row for ZM-1, ZM-2 (locked) and ZM-3, and an item list of the same markers.
const ROW_VIEW = 'view-sched-g466-zone-markers'
const ITEM_VIEW = 'view-sched-g466-zone-marker-items'
const ids = ['zm-1', 'zm-2', 'zm-3'] as const
const actor: Actor = { id: 'grouped-editor', name: 'Grouped Editor', kind: 'human' }

const zones = (model: ModelState) => ids.map((id) => {
  const part = model.elements[id]
  return part?.kind === 'part' ? part.values.zone_note : null
})

function rowsOf(model: ModelState, viewId: string) {
  const opened = kernelScheduleEvaluator().open(model, { viewId })
  if (!opened.ok) throw new Error(opened.message)
  return opened.instance.rows()
}

describe('a reviewed schedule edit is pinned to the head it was planned on', () => {
  it('pins a grouped row edit and lists the items it changes', () => {
    const model = createShowcaseDemoModel()
    const rows = rowsOf(model, ROW_VIEW)
    const rowKey = rows.rowKeys[0]!
    const plan = new KernelCellPlanner({ model: () => model }).plan(rows, { source: 'type', edits: [{ rowKey, columnId: 'zone_note', value: 'West' }] })
    expect(plan.groupedRows).toEqual([expect.objectContaining({ itemCount: 2, lockedCount: 1 })])
    expect(plan.command).toMatchObject({ type: 'batch_edits', expectedHeadRevision: model.revision })
    expect(plan.affectedElementIds).toEqual(['zm-1', 'zm-3'])
  })

  it('leaves a one-item edit that asks nothing unpinned, so it still rebases', () => {
    const model = createShowcaseDemoModel()
    const rows = rowsOf(model, ITEM_VIEW)
    const rowKey = rows.rowKeys.find((key) => key.includes('zm-1')) ?? rows.rowKeys[0]!
    const plan = new KernelCellPlanner({ model: () => model }).plan(rows, { source: 'type', edits: [{ rowKey, columnId: 'zone_note', value: 'West' }] })
    expect(plan.typeScope).toEqual([])
    expect(plan.groupedRows).toBeUndefined()
    expect(plan.command).toMatchObject({ type: 'set_parameters', id: 'zm-1' })
    expect(plan.affectedElementIds).toBeUndefined()
  })

  function typeSchedule() {
    const viewId = 'type-review-schedule'
    const typeId = 'reviewed-marker'
    const partType = partDefinition('Synthetic marker', {
      typeName: 'Type-reviewed marker', category: 'generic',
      typeParams: [{ name: 'zone_note', label: 'Zone note', kind: 'text', default: 'North' }],
      typeValues: { zone_note: 'North' },
      instanceParams: [], connectors: [],
      geometry: [{ kind: 'box', center: [0, 0, 100], size: [600, 600, 200] }],
      symbol: [{ kind: 'rect', center: [0, 0], size: [600, 600] }],
      tagFields: ['mark'], source: { kind: 'builtin', libraryVersion: '1.0.0' },
    })
    const definition: ScheduleDefinitionV2 = {
      name: 'Type review', source: { kind: 'classes', classes: ['gen.generic_model'], includeSubclasses: true },
      columns: [{ id: 'zone_note', kind: 'parameter', path: 'zone_note' }],
      filters: [{ path: 'mark', op: 'equals', value: 'SHOWN' }], sort: [], groups: [], grandTotals: false,
      itemize: true, presentation: { kind: 'list' }, display: { textSizeMm: 2.5, emptyText: '' },
    }
    const placed = commit(modelOf([levelRecord()], 'schedule-type-scope'), {
      type: 'place_part', partId: 'representative', typeId, partType,
      levelId: 'lvl-1', position: { x: 0, y: 0 }, mark: 'SHOWN',
    })
    const before = commit(placed, { type: 'create_view', viewId, name: definition.name, viewType: 'schedule', props: { scheduleV2: definition } })
    return { viewId, typeId, partType, before }
  }

  it('refuses a paste when hidden siblings switch the values they would receive', () => {
    const { viewId, typeId, partType, before } = typeSchedule()
    const second = commit(before, {
      type: 'place_part', partId: 'other', typeId: 'other-type', partType: { ...partType, typeName: 'Other marker' },
      levelId: 'lvl-1', position: { x: 2000, y: 0 }, mark: 'SHOWN',
    })
    const siblings = (firstId: string, secondId: string) => {
      const first = commit(second, {
        type: 'place_part', partId: firstId, typeId, levelId: 'lvl-1', position: { x: 1000, y: 0 }, mark: 'HIDDEN',
      })
      return commit(first, {
        type: 'place_part', partId: secondId, typeId: 'other-type', levelId: 'lvl-1', position: { x: 3000, y: 0 }, mark: 'HIDDEN',
      })
    }
    let model = siblings('a', 'b')
    const rows = rowsOf(model, viewId)
    const planner = new KernelCellPlanner({ model: () => model })
    const batch = { source: 'paste', edits: [
      { rowKey: 'representative', columnId: 'zone_note', value: 'West' },
      { rowKey: 'other', columnId: 'zone_note', value: 'East' },
    ] } as const
    const prior = planner.plan(rows, batch)
    expect(prior.affectedElementIds).toEqual(['a', 'b', 'other', 'representative'])
    model = siblings('b', 'a')
    const next = planner.plan(rows, batch)
    expect(next.command).toEqual(prior.command)
    expect(next.typeScope).toEqual(prior.typeScope)
    expect(next.affectedElementIds).toEqual(prior.affectedElementIds)
    expect(schedulePlanChanged({ ...batch, previewKey: previewSchedulePlan(prior).previewKey }, next)).toMatchObject({ ok: false })
  })

  it('keys a type edit by the instances it reaches, even when the command and count stay the same', () => {
    const { viewId, typeId, before } = typeSchedule()
    // A sibling the schedule filters out still takes the type's value.
    const withHiddenSibling = (partId: string) => commit(before, {
      type: 'place_part', partId, typeId, levelId: 'lvl-1', position: { x: 1000, y: 0 }, mark: 'HIDDEN',
    })
    let model = withHiddenSibling('sibling-before')
    const rows = rowsOf(model, viewId)
    expect(rows.rowKeys).toEqual(['representative'])
    const planner = new KernelCellPlanner({ model: () => model })
    const batch = { source: 'type', edits: [{ rowKey: 'representative', columnId: 'zone_note', value: 'West' }] } as const
    const reviewed = planner.plan(rows, batch)
    expect(reviewed.typeScope).toEqual([expect.objectContaining({ instanceCount: 2 })])
    expect(reviewed.affectedElementIds).toEqual(['representative', 'sibling-before'])
    model = withHiddenSibling('sibling-after')
    const replanned = planner.plan(rows, batch)
    expect(replanned.typeScope).toEqual(reviewed.typeScope)
    expect(replanned.command).toEqual(reviewed.command)
    expect(previewSchedulePlan(replanned).previewKey).not.toBe(previewSchedulePlan(reviewed).previewKey)
  })
})

describe('saving a reviewed G-466 row edit through the schedule connection', () => {
  async function setup() {
    let model = createShowcaseDemoModel()
    const sequencer = await Sequencer.start(new InMemoryCommitStore(model, []))
    sequencer.setUpgradePolicy(() => true)
    let client: LocalScheduleClient
    const runner = new LocalScheduleRunner(kernelScheduleEvaluator(), model, (msg) => client.receive(msg))
    let seq = 0
    /** Runs once, after the connection has planned the save and before the server commits it. */
    let beforeCommit: (() => Promise<void>) | null = null
    const request = (command: Command) => ({ idempotencyKey: `schedule-review-${++seq}`, baseRevision: model.revision, actor, command })
    const submit = async (edit: ReturnType<typeof request>) => {
      const before = model.revision
      const outcome = await sequencer.submit(edit)
      if (outcome.status === 'committed') {
        model = await sequencer.head()
        for (const change of await sequencer.changesSince(before)) runner.commit(change, model)
      }
      return outcome
    }
    const advance = async (command: Command) => {
      const outcome = await submit(request(command))
      if (outcome.status !== 'committed') throw new Error(outcome.error.message)
    }
    const sent: Command[] = []
    client = new LocalScheduleClient((msg) => void runner.handle(msg), (command) => {
      sent.push(command)
      const edit = request(command)
      const outcome = (async () => {
        const race = beforeCommit
        beforeCommit = null
        if (race) await race()
        return submit(edit)
      })()
      return { ok: true, request: edit, outcome }
    })
    const grid = new SyncScheduleConnection(client, { id: actor.id, name: actor.name, color: 'blue' }, { planner: new KernelCellPlanner({ model: () => model }) })
    let capture!: (event: Extract<ScheduleEvent, { type: 'rows' }>) => void
    const opened = new Promise<Extract<ScheduleEvent, { type: 'rows' }>>((resolve) => { capture = resolve })
    const sub = grid.open({ viewId: ROW_VIEW }, (event) => { if (event.type === 'rows') capture(event) })
    const rowKey = (await opened).rows.rowKeys[0]!
    const batch = { source: 'type', edits: [{ rowKey, columnId: 'zone_note', value: 'West' }] } as const
    return {
      grid, sub, batch, sent, advance,
      model: () => model,
      head: () => sequencer.head(),
      raceBeforeCommit: (race: () => Promise<void>) => { beforeCommit = race },
    }
  }

  it('refuses the save when the row changes after it was planned, and saves once previewed again', async () => {
    const t = await setup()
    try {
      const reviewed = await t.sub.preview(t.batch)
      expect(reviewed.groupedRows).toEqual([expect.objectContaining({ itemCount: 2, message: expect.stringContaining('1 is locked') })])
      const reviewedAt = t.model().revision

      // Another editor swaps which marker is locked after this save was planned, before it lands.
      t.raceBeforeCommit(() => t.advance({ type: 'batch_edits', label: 'Swap lock', commands: [
        { type: 'set_element_locks', ids: ['zm-2'], locked: false },
        { type: 'set_element_locks', ids: ['zm-3'], locked: true },
      ] }))
      expect(await t.sub.edit({ ...t.batch, previewKey: reviewed.previewKey! })).toMatchObject({ ok: false, message: expect.stringContaining('Preview it again.') })
      expect(t.sent.at(-1)).toMatchObject({ type: 'batch_edits', expectedHeadRevision: reviewedAt })
      expect(zones(await t.head())).toEqual(['North', 'South', 'East'])

      // The same confirmation again now names other items, so it is refused before anything is sent.
      const sentBefore = t.sent.length
      expect(await t.sub.edit({ ...t.batch, previewKey: reviewed.previewKey! })).toMatchObject({ ok: false, message: expect.stringContaining('changed') })
      expect(t.sent).toHaveLength(sentBefore)

      const fresh = await t.sub.preview(t.batch)
      expect(fresh.groupedRows).toEqual(reviewed.groupedRows)
      expect(fresh.previewKey).not.toBe(reviewed.previewKey)
      const saved = await t.sub.edit({ ...t.batch, previewKey: fresh.previewKey! })
      expect(saved).toMatchObject({ ok: true })
      expect(zones(await t.head())).toEqual(['West', 'West', 'East'])
      if (!saved.ok) throw new Error('No edit revision to undo')
      await t.advance({ type: 'undo', revision: asRevision(saved.revision) })
      expect(zones(await t.head())).toEqual(['North', 'South', 'East'])
    } finally {
      t.grid.dispose()
    }
  }, 60_000)

  it('still saves when only something unrelated changed between preview and save', async () => {
    const t = await setup()
    try {
      const reviewed = await t.sub.preview(t.batch)
      await t.advance({ type: 'create_level', levelId: 'g466-unrelated', name: 'Unrelated', elevationMm: 90_000 })
      const saved = await t.sub.edit({ ...t.batch, previewKey: reviewed.previewKey! })
      expect(saved).toMatchObject({ ok: true })
      expect(zones(await t.head())).toEqual(['West', 'South', 'West'])
    } finally {
      t.grid.dispose()
    }
  }, 60_000)
})
