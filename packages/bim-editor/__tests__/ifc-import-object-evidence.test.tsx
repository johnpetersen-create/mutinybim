import { fireEvent, render, screen } from '@testing-library/react'
import { MutinyThemeProvider, useMutinyPortalContainer } from '@permitzip/bim-ui'
import { importReportSchema } from '../src/contracts/building-model/ifc-import/contract'
import { ImportReport, ProposeChangesDialog } from '../src/editor/ifc-import/ProposeChangesDialog'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'
import { PortalContainerProvider } from '../src/ui/overlay-boundary'

const summary = { source: { id: 'ifc-ver-1', label: 'Sample building', disciplines: [] }, converted: 1, stayLinked: 2, levelsAdded: [], classes: [], notes: [], summary: 'Converted one wall.' }
const rows = [
  { outcome: 'converted', sourceId: '000000000000000000001A', entity: 'IfcWall', name: 'West wall', elementId: 'imp.v1.000000000000000000001A', classLabel: 'Walls' },
  { outcome: 'linked', sourceId: '000000000000000000001B', entity: 'IfcBeam', name: 'Roof beam', reason: "its section isn't in the library" },
  { outcome: 'unreadable', sourceId: '000000000000000000001C', entity: 'IfcCurtainWall', name: null, reason: 'it has no shape of its own' },
] as const

it('reports a single linked member and multiple linked members separately', () => {
  const linked = [{ count: 1, reason: "its section isn't a solid rectangle or circle" }, { count: 2, reason: 'of cuts' }]
  const classes = [{ classId: 'struct.beam', label: 'Beams', converted: 0, linked }]
  const report = importReportSchema.parse({ ...summary, stayLinked: 3, classes })
  render(<MutinyThemeProvider><ImportReport report={report} /></MutinyThemeProvider>)
  expect(screen.getByText(/1 stays linked because its section/)).toHaveTextContent('2 stay linked because of cuts')
})

it.each(['light', 'dark'] as const)('keeps section warnings after the fifth import note accessible in %s mode', (colorScheme) => {
  const notes = ['Levels matched', 'Steel A', 'Steel B', 'Steel C', 'Steel D']
  const view = (messages: string[]) => (
    <MutinyThemeProvider colorScheme={colorScheme}>
      <ImportReport report={importReportSchema.parse({ ...summary, notes: messages })} />
    </MutinyThemeProvider>
  )
  const { rerender } = render(view(notes))
  expect(screen.queryByText(/more import notes?/)).toBeNull()
  rerender(view([...notes, 'Beam E was converted as its box']))
  expect(screen.getByText(/Levels matched.*Steel D/)).toBeVisible()
  const toggle = screen.getByText('1 more import note')
  expect(screen.getByText(/Beam E was converted/)).not.toBeVisible()
  fireEvent.click(toggle)
  expect(screen.getByText(/Beam E was converted/)).toBeVisible()
  rerender(view([...notes, 'Beam E was converted as its box', 'Column F was converted as its box']))
  expect(screen.getByText('2 more import notes')).toBeVisible()
  expect(screen.getByText(/Beam E.*Column F/)).toBeVisible()
  fireEvent.click(screen.getByText('2 more import notes'))
  expect(screen.getByText(/Column F/)).not.toBeVisible()
})

it('preserves the full section warning and final note in a long report without doubling punctuation', () => {
  const warning = 'The solid box can overstate material volume.'
  const notes = ['Levels matched.', 'Beam A', 'Beam B', 'Beam C', 'Beam D', warning,
    ...Array.from({ length: 193 }, (_, i) => `Section ${i + 1}`), 'Check the last beam!']
  render(<MutinyThemeProvider><ImportReport report={importReportSchema.parse({ ...summary, notes })} /></MutinyThemeProvider>)
  expect(screen.getByText('Levels matched. Beam A. Beam B. Beam C. Beam D.')).toBeVisible()
  fireEvent.click(screen.getByText('195 more import notes'))
  const rest = screen.getByText(/^The solid box can overstate material volume\. Section 1\./)
  expect(rest).toBeVisible()
  expect(rest).toHaveTextContent(/Section 193\. Check the last beam!$/)
})

it.each(['light', 'dark'] as const)('shows bounded source slope evidence without implying it landed in %s mode', (colorScheme) => {
  const bands = [{ maxNominalIn: 3, inPerFt: 0.125 }]
  const report = importReportSchema.parse({ ...summary, pipeSlopeReview: { total: 4, groups: [
    { sourceGroupId: rows[0].sourceId, name: 'South branch', bands, status: 'not_reviewed' },
    { sourceGroupId: rows[1].sourceId, name: 'North branch', bands, status: 'planned' },
    { sourceGroupId: rows[2].sourceId, name: 'East branch', bands, status: 'not_planned' },
  ] } })
  render(<MutinyThemeProvider colorScheme={colorScheme}><ImportReport report={report} /></MutinyThemeProvider>)
  expect(screen.getByRole('region', { name: 'Source pipe slope criteria' })).toBeVisible()
  expect(screen.getByText('South branch — Not reviewed, destination rules apply')).toBeVisible()
  expect(screen.getByText('North branch — Included in the plan')).toBeVisible()
  expect(screen.getByText('East branch — Not included in the plan')).toBeVisible()
  expect(screen.getAllByText('Through 3 in nominal size: 0.125 in/ft')).toHaveLength(3)
  expect(screen.getByText('Showing 3 of 4 file systems.')).toBeVisible()
  expect(screen.getByText(/does not confirm that it landed/)).toBeVisible()
})

it.each(['light', 'dark'] as const)('shows accessible, selectable outcomes under the %s theme', (colorScheme) => {
  render(<MutinyThemeProvider colorScheme={colorScheme}>
    <ImportReport report={importReportSchema.parse({ ...summary, objectEvidence: { rows, total: 3 } })} />
  </MutinyThemeProvider>)
  const open = screen.getByRole('button', { name: 'Inspect IFC objects' })
  expect(screen.queryByLabelText('Search by IFC GlobalId')).toBeNull()
  fireEvent.click(open)
  expect(open).toHaveAttribute('aria-expanded', 'true')
  expect(open.closest<HTMLElement>('[data-mutiny-root]')?.dataset.mutinyScheme).toBe(colorScheme)

  const converted = screen.getByRole('button', { name: `${rows[0].sourceId} Converted` })
  fireEvent.click(converted)
  expect(converted).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText('Branch element ID')).toBeVisible()
  expect(screen.getByText(rows[0].elementId)).toBeVisible()
  expect(screen.getByText('Walls')).toBeVisible()
  expect(screen.getByText("Field fidelity wasn't checked for this object.")).toBeVisible()

  fireEvent.change(screen.getByLabelText('Search by IFC GlobalId'), { target: { value: rows[1].sourceId } })
  expect(screen.queryByText('Branch element ID')).toBeNull()
  expect(converted).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: `${rows[1].sourceId} Still linked` }))
  expect(screen.getByText(rows[1].reason)).toBeVisible()
  expect(screen.queryByText('Branch element ID')).toBeNull()

  fireEvent.change(screen.getByLabelText('Search by IFC GlobalId'), { target: { value: rows[2].sourceId } })
  fireEvent.click(screen.getByRole('button', { name: `${rows[2].sourceId} Unreadable` }))
  expect(screen.getByText(rows[2].reason)).toBeVisible()
  expect(screen.queryByText('Branch element ID')).toBeNull()
  fireEvent.change(screen.getByLabelText('Search by IFC GlobalId'), { target: { value: '' } })
  fireEvent.change(screen.getByRole('combobox', { name: 'Outcome' }), { target: { value: 'linked' } })
  expect(screen.getAllByRole('button', { name: /Still linked|Converted|Unreadable/ })).toHaveLength(1)
})

it.each(['light', 'dark'] as const)('offers exact native branch selection only for converted records in %s', (colorScheme) => {
  const inspect = jest.fn()
  render(<MutinyThemeProvider colorScheme={colorScheme}>
    <ImportReport report={importReportSchema.parse({ ...summary, objectEvidence: { rows, total: 3,
      landing: { modelId: 'main~converted-copy', revision: 7 } } })} focus={{ branchId: 'converted-copy', inspect }} />
  </MutinyThemeProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Inspect IFC objects' }))
  fireEvent.click(screen.getByRole('button', { name: `${rows[0].sourceId} Converted` }))
  expect(inspect).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Select in proposal' }))
  expect(inspect).toHaveBeenCalledTimes(1)
  expect(inspect).toHaveBeenCalledWith({ branchId: 'converted-copy', modelId: 'main~converted-copy', revision: 7,
    sourceVersion: summary.source.id, elementId: rows[0].elementId, globalId: rows[0].sourceId })
  fireEvent.click(screen.getByRole('button', { name: `${rows[1].sourceId} Still linked` }))
  expect(screen.queryByRole('button', { name: 'Select in proposal' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: `${rows[2].sourceId} Unreadable` }))
  expect(screen.queryByRole('button', { name: 'Select in proposal' })).toBeNull()
})

it.each(['legacy', 'wrong branch', 'duplicate outside the sample', 'duplicate in sample'] as const)('shows evidence but never navigates with a %s report', (kind) => {
  const inspect = jest.fn()
  const landing = kind === 'legacy' ? undefined : { modelId: kind === 'wrong branch' ? 'main~other' : 'main~converted-copy', revision: 7 }
  const row = { ...rows[0], ...(kind === 'duplicate outside the sample' ? { ambiguousSource: true } : {}) }
  const evidence = { landing, total: 3, rows: [row, kind === 'duplicate in sample' ? { ...rows[2], sourceId: row.sourceId } : rows[2]] }
  render(<MutinyThemeProvider><ImportReport report={importReportSchema.parse({ ...summary, objectEvidence: evidence })}
    focus={{ branchId: 'converted-copy', inspect }} /></MutinyThemeProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Inspect IFC objects' }))
  fireEvent.click(screen.getByRole('button', { name: `${row.sourceId} Converted` }))
  expect(screen.getByText('Branch element ID')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Select in proposal' })).toBeNull()
  expect(screen.getByText(kind.startsWith('duplicate') ? /GlobalId describes more than one object/ : /report doesn't pin an exact proposal object/)).toBeVisible()
  expect(inspect).not.toHaveBeenCalled()
})

it('passes the exact authority landing pin through a completed host proposal and never changes route itself', async () => {
  const local = createLocalEditorHost({ authorityUrl: 'ws://localhost:9000' })
  const close = jest.fn()
  const inspect = jest.fn()
  const report = { ...summary, objectEvidence: { rows, total: 3, landing: { modelId: 'live~proposal', revision: 14 } } }
  const progress = jest.fn(async () => jsonAnswer({ status: 'done', total: 1, landed: 1, branchId: 'proposal', report, error: null }))
  const host = { ...local, data: { ...local.data, ifcImport: {
    state: async () => jsonAnswer({ agreement: { version: 'v1', title: 'Reviewed terms', body: 'Test source',
      sha256: 'a'.repeat(64), acceptedAt: '2026-01-02T00:00:00Z' },
    reference: { id: 'ref', label: 'Sample model', disciplines: [], contributor: null }, blocked: null, defaultName: 'Test proposal' }),
    start: async () => jsonAnswer({ jobId: 'job', runId: 'run', modelId: 'live' }),
    progress, stop: async () => jsonAnswer({ ok: true }),
  } } }
  function Subject() {
    const container = useMutinyPortalContainer()
    return <PortalContainerProvider container={container}><EditorHostProvider host={host}>
      <ProposeChangesDialog projectId="p" reference={{ id: 'ref', label: 'Sample model' }} onClose={close} onInspectObject={inspect} />
    </EditorHostProvider></PortalContainerProvider>
  }
  const before = window.location.href
  render(<MutinyThemeProvider><Subject /></MutinyThemeProvider>)
  fireEvent.click(await screen.findByRole('button', { name: 'Open as my branch' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Inspect IFC objects' }, { timeout: 3500 }))
  fireEvent.click(screen.getByRole('button', { name: `${rows[0].sourceId} Converted` }))
  fireEvent.click(screen.getByRole('button', { name: 'Select in proposal' }))
  expect(inspect).toHaveBeenCalledWith({ branchId: 'proposal', modelId: 'live~proposal', revision: 14, sourceVersion: summary.source.id,
    elementId: rows[0].elementId, globalId: rows[0].sourceId })
  expect(close).toHaveBeenCalledTimes(1)
  expect(progress).toHaveBeenCalledWith({ projectId: 'p', referenceId: 'ref', runId: 'run', jobId: 'job' })
  expect(window.location.href).toBe(before)
})

it('pages the bounded receipt, respects case-sensitive GlobalIds, and tells the reader when search is incomplete', () => {
  const sample = Array.from({ length: 10 }, (_, i) => ({ ...rows[2], sourceId: `${rows[2].sourceId.slice(0, -1)}a${i}` }))
  render(<MutinyThemeProvider><ImportReport report={importReportSchema.parse({ ...summary, objectEvidence: { rows: sample, total: 30 } })} /></MutinyThemeProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Inspect IFC objects' }))
  expect(screen.getByText(/Showing 10 of 30 source objects/)).toBeVisible()
  expect(screen.getByText('Page 1 of 2')).toBeVisible()
  expect(screen.getAllByRole('button', { name: /Unreadable/ })).toHaveLength(8)
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(screen.getAllByRole('button', { name: /Unreadable/ })).toHaveLength(2)
  fireEvent.change(screen.getByLabelText('Search by IFC GlobalId'), { target: { value: sample[9]!.sourceId.toUpperCase() } })
  expect(screen.getByText('No objects in this report match your filters.')).toBeVisible()
})

it('keeps older completed reports readable without object details', () => {
  render(<ImportReport report={importReportSchema.parse(summary)} />)
  expect(screen.getByText(summary.summary)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Inspect IFC objects' })).toBeNull()
})

it('shows field-level comparisons without treating conversion as a fidelity claim', () => {
  const fieldChecks = [
    { label: 'Wall thickness', sourceField: "Short side of the IFC wall's rectangular profile", outcome: 'changed', sourceValue: { kind: 'length', unit: 'mm', value: 200.04 }, branchValue: { kind: 'length', unit: 'mm', value: 200 } },
    { label: 'External', sourceField: 'Pset_WallCommon.IsExternal', outcome: 'preserved', sourceValue: { kind: 'boolean', value: false }, branchValue: { kind: 'boolean', value: false } },
    { label: 'Load bearing', sourceField: 'Pset_WallCommon.LoadBearing', outcome: 'unread', sourceValue: null, branchValue: null },
  ]
  render(<MutinyThemeProvider><ImportReport report={importReportSchema.parse({ ...summary, objectEvidence: { rows: [{ ...rows[0], fieldChecks }], total: 1 } })} /></MutinyThemeProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Inspect IFC objects' }))
  fireEvent.click(screen.getByRole('button', { name: `${rows[0].sourceId} Converted` }))
  expect(screen.getByRole('table', { name: 'Fields checked at import' })).toBeVisible()
  expect(screen.getByText(/^200[.,]04 mm$/)).toBeVisible()
  expect(screen.getByText('200 mm')).toBeVisible()
  expect(screen.getByText('Changed')).toBeVisible()
  expect(screen.getAllByText('No')).toHaveLength(2)
  expect(screen.getByText('Preserved')).toBeVisible()
  expect(screen.getByText('Unread')).toBeVisible()
  expect(screen.getByText('Not read')).toBeVisible()
  expect(screen.getByText('Not stored')).toBeVisible()
  expect(screen.getByText(/Only the fields listed here were checked/)).toBeVisible()
})

it.each(['light', 'dark'] as const)('shows separate relationship, coordinates and width angle in %s', (colorScheme) => {
  const guid = { kind: 'global-id', value: rows[1].sourceId }
  const fieldChecks = [
    { label: 'Host wall', sourceField: 'Wall GlobalId from one IFC fill and void relationship', outcome: 'preserved', sourceValue: guid, branchValue: guid },
    { label: 'Plan centre Y', sourceField: 'Centre of the decoded IFC rectangular body bounds in proposal coordinates', outcome: 'changed', sourceValue: { kind: 'length', unit: 'mm', value: 50 }, branchValue: { kind: 'length', unit: 'mm', value: 0 } },
  ]
  const openingGeometryChecks = [
    { label: 'Bottom elevation', sourceField: 'Bottom of the upright IFC rectangular body in proposal coordinates', outcome: 'changed', sourceValue: { kind: 'length', unit: 'mm', value: 75 }, branchValue: { kind: 'length', unit: 'mm', value: 0 } },
    { label: 'Width axis in plan', sourceField: 'Rectangle edge matching IFC OverallWidth, in degrees from +X, modulo 180', outcome: 'changed', sourceValue: { kind: 'angle', unit: 'deg', value: 45 }, branchValue: { kind: 'angle', unit: 'deg', value: 0 } },
  ]
  render(<MutinyThemeProvider colorScheme={colorScheme}><ImportReport report={importReportSchema.parse({ ...summary, objectEvidence: { rows: [{ ...rows[0], entity: 'IfcDoor', fieldChecks, openingGeometryChecks }], total: 1 } })} /></MutinyThemeProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Inspect IFC objects' }))
  fireEvent.click(screen.getByRole('button', { name: `${rows[0].sourceId} Converted` }))
  expect(screen.getAllByText(guid.value)).toHaveLength(2)
  expect(screen.getByRole('row', { name: /Host wall.*Preserved/ })).toBeVisible()
  expect(screen.getByRole('row', { name: /Plan centre Y.*50 mm.*0 mm.*Changed/ })).toBeVisible()
  expect(screen.getByRole('row', { name: /Bottom elevation.*75 mm.*0 mm.*Changed/ })).toBeVisible()
  expect(screen.getByRole('row', { name: /Width axis in plan.*45°.*0°.*Changed/ })).toBeVisible()
})

it.each(['light', 'dark'] as const)('shows object checks before legacy fields and clears selection on a new receipt in %s', (colorScheme) => {
  const row = {
    ...rows[0], entity: 'IfcWallStandardCase',
    objectChecks: [
      { field: 'class', label: 'IFC class', sourceField: 'Written entity', outcome: 'changed',
        sourceValue: { kind: 'ifc-entity', value: 'IfcWallStandardCase' }, branchValue: { kind: 'ifc-entity', value: 'IfcWall' } },
      { field: 'storey', label: 'Building storey', sourceField: 'Explicit containment', outcome: 'not-carried',
        sourceValue: { kind: 'global-id', value: rows[1].sourceId }, branchValue: null },
    ],
    fieldChecks: [{ label: 'Wall thickness', sourceField: 'Profile', outcome: 'preserved',
      sourceValue: { kind: 'length', value: 200, unit: 'mm' }, branchValue: { kind: 'length', value: 200, unit: 'mm' } }],
  }
  const view = (entry: unknown) => <MutinyThemeProvider colorScheme={colorScheme}>
    <ImportReport report={importReportSchema.parse({ ...summary, objectEvidence: { rows: [entry], total: 1 } })} />
  </MutinyThemeProvider>
  const { rerender } = render(view(row))
  fireEvent.click(screen.getByRole('button', { name: 'Inspect IFC objects' }))
  fireEvent.click(screen.getByRole('button', { name: `${row.sourceId} Converted` }))
  expect(screen.getByRole('row', { name: /IFC class.*IfcWallStandardCase.*IfcWall.*Changed/ })).toBeVisible()
  expect(screen.getByRole('row', { name: /Building storey.*Not stored.*Not carried/ })).toBeVisible()
  expect(screen.getAllByRole('rowheader').map((cell) => cell.textContent?.split(' ')[0])).toEqual(['IFC', 'Building', 'Wall'])
  rerender(view(rows[1]))
  expect(screen.queryByRole('table', { name: 'Fields checked at import' })).toBeNull()
})

it.each(['light', 'dark'] as const)('supports storey-name checks and reviewed wall-base / slab-top repair preview, apply, refusal, and stale review in %s mode', async (colorScheme) => {
  const wallRow = {
    ...rows[0],
    objectChecks: [
      { field: 'class', label: 'IFC class', sourceField: 'Entity', outcome: 'preserved',
        sourceValue: { kind: 'ifc-entity', value: 'IfcWall' }, branchValue: { kind: 'ifc-entity', value: 'IfcWall' } },
      { field: 'storey', label: 'Building storey', sourceField: 'Explicit containment', outcome: 'changed',
        sourceValue: { kind: 'global-id', value: rows[1].sourceId }, branchValue: { kind: 'storey-name', value: 'Level 2' } },
    ],
  }
  const slabRow = {
    outcome: 'converted' as const, sourceId: '000000000000000000002A', entity: 'IfcSlab', name: 'Sunken slab',
    elementId: 'imp.v1.000000000000000000002A', classLabel: 'Slabs',
  }
  const preview = jest.fn()
    .mockResolvedValueOnce({
      status: 'proposed',
      field: 'wall_base',
      elementId: wallRow.elementId,
      ifcGlobalId: wallRow.sourceId,
      levelId: 'L1',
      levelName: 'Level 1',
      currentOffsetMm: 200,
      targetOffsetMm: 0,
      currentElevationMm: 200,
      targetElevationMm: 0,
      deltaMm: -200,
      maxDeltaMm: 1000,
      basis: {
        modelId: 'main~converted-copy',
        baseRevision: 7,
        elementId: wallRow.elementId,
        field: 'wall_base',
        levelId: 'L1',
        levelElevationMm: 0,
        elementFingerprint: 'fp-1',
      },
      summary: 'Lower wall imp.v1.000000000000000000001A base by 200 mm (from 200 mm to 0 mm on Level 1).',
    })
    .mockResolvedValueOnce({
      status: 'not_offered',
      field: 'slab_top',
      elementId: slabRow.elementId,
      ifcGlobalId: slabRow.sourceId,
      reason: 'Slab has 1 cut opening; restoring its top automatically is not offered.',
    })
  const apply = jest.fn()
    .mockResolvedValueOnce({ ok: false, reason: 'The branch moved from revision 7 to 8 since this repair was previewed. Preview the repair again.' })
    .mockResolvedValueOnce({ ok: true, revision: 9 })

  const report = importReportSchema.parse({
    ...summary,
    objectEvidence: { rows: [wallRow, slabRow], total: 2, landing: { modelId: 'main~converted-copy', revision: 7 } },
  })
  render(
    <MutinyThemeProvider colorScheme={colorScheme}>
      <ImportReport report={report} focus={{ branchId: 'converted-copy', inspect: jest.fn() }} repair={{ preview, apply }} />
    </MutinyThemeProvider>,
  )

  fireEvent.click(screen.getByRole('button', { name: 'Inspect IFC objects' }))
  fireEvent.click(screen.getByRole('button', { name: `${wallRow.sourceId} Converted` }))
  expect(screen.getByRole('row', { name: /Building storey.*Level 2.*Changed/ })).toBeVisible()

  // Preview wall-base repair -> shows structured preview
  fireEvent.click(screen.getByRole('button', { name: 'Preview restoring wall base' }))
  expect(await screen.findByRole('region', { name: 'Reviewed placement repair preview' })).toBeVisible()
  expect(screen.getByText(/Lower wall imp\.v1\.000000000000000000001A base by 200 mm/)).toBeVisible()
  expect(screen.getByText(/Main and the linked IFC file stay unchanged/)).toBeVisible()

  // First apply fails closed due to stale revision -> prompts fresh review
  fireEvent.click(screen.getByRole('button', { name: 'Apply repair to proposal' }))
  expect(await screen.findByText('Fresh review required')).toBeVisible()
  expect(screen.getByText(/branch moved from revision 7 to 8/)).toBeVisible()

  // Switch to slab row -> preview refusal shows plain-word reason without Apply button
  fireEvent.click(screen.getByRole('button', { name: `${slabRow.sourceId} Converted` }))
  fireEvent.click(screen.getByRole('button', { name: 'Preview restoring slab top' }))
  expect(await screen.findByText('Repair not offered')).toBeVisible()
  expect(screen.getByText(/Slab has 1 cut opening/)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Apply repair to proposal' })).toBeNull()
})
