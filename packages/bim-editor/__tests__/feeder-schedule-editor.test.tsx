/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { buildSheetSceneFor, builtinFormTemplate, type Command } from '@permitzip/bim-kernel'
import { necEdition } from '@permitzip/bim-calc'
import { EditCircuitDialog } from '../src/editor/electrical/EditCircuitDialog'
import { CONNECTED_LOAD_ONLY, ElectricalLoadEngine, feederTypeOf, type FeederTypeEntry } from '@permitzip/bim-pack-electrical'
import { Building, referenceDistribution } from '../../bim-kernel/__tests__/fixtures/electrical-building'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { useElectricalWorkflow } from '../src/editor/electrical/use-electrical-workflow'
import { FormScheduleViewer } from '../src/editor/schedules/FormScheduleViewer'

const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
const type: FeederTypeEntry = {
  type: 'feeder_type', mark: 'F225', ratingA: 225, poles: 3,
  conductors: { sets: 1, phaseSize: '4/0', neutralSize: '4/0', groundSize: '4', material: 'cu' },
  insulation: 'THHN', conduit: { type: 'EmT', tradeSize: '2' }, conduitBelowGrade: { type: 'pvc80', tradeSize: '3' },
  description: 'Distribution', basis: { source: 'engineer', text: 'Site choice', cite: [] },
}
const override = { sets: 2, phaseSize: '250', groundSize: '2', material: 'al' } as const

function Schedule({ b, editBlocked }: { b: Building; editBlocked: string | null }) {
  const model = b.head
  const view = b.el('view')
  const submit = (command: Command) => {
    b.ok(command)
    return null
  }
  const workflow = useElectricalWorkflow({
    projectId: model.modelId, actorName: 'Sample', model, selectedIds: [], submit, editBlocked, modelToolsBlocked: null,
    activeTab: '', place: jest.fn(), notify: jest.fn(), select: jest.fn(), pickPartAt: jest.fn(),
  })
  if (view.kind !== 'view' || !view.props?.formSchedule) throw new Error('Missing feeder schedule')
  return (
    <>
      <FormScheduleViewer view={view} model={model} form={view.props.formSchedule} formEditors={workflow.formScheduleEditors} submit={submit} editBlocked={editBlocked} onShowInModel={jest.fn()} />
      {workflow.overlay}
    </>
  )
}

async function open(b: Building, template = builtinFormTemplate('feeder'), editBlocked: string | null = null) {
  b.ok({ type: 'create_view', viewId: 'view', viewType: 'schedule', name: 'Feeders', props: { formSchedule: { kind: 'feeder', template } } })
  const panel = () => <EditorHostProvider host={host}><Schedule b={b} editBlocked={editBlocked} /></EditorHostProvider>
  const { rerender } = render(panel())
  // Flush the local host's async template and design limit reads.
  await act(async () => {})
  return () => rerender(panel())
}

const row = (text: string) => within(screen.getByText(text).closest('tr')!)
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

test('one save edits a shared mark while preserving individual overrides, below grade and sizing basis, and undoes in one step', async () => {
  const b = referenceDistribution()
  b.ok({ type: 'save_catalog_entry', entry: type })
  b.ok({ type: 'edit_service_link', linkId: 'f-t1', electrical: { feederType: 'F225', conductors: override } })
  const refresh = await open(b)
  b.ok({ type: 'create_sheet', sheetId: 'sheet', number: 'E-1', name: 'Distribution' })
  b.ok({ type: 'place_viewport', viewportId: 'viewport', sheetId: 'sheet', viewId: 'view', center: { x: 300, y: 250 } })
  const printed = () => buildSheetSceneFor(b.head, 'sheet', { projectName: 'Sample' }).primitives.flatMap((p) => p.kind === 'text' ? [p.text] : [])
  expect(printed()).toContainEqual(expect.stringContaining('4/0'))
  const revision = b.head.revision
  fireEvent.click(row('F225').getByText('Edit feeder type'))
  expect(screen.getByText(/2 feeders use F225/)).toBeVisible()
  expect(screen.getByLabelText('Conduit')).toHaveTextContent('EMT')
  change('Phase size', '350')
  change('Description / remarks', 'Revised')
  fireEvent.click(screen.getByTestId('ft-save'))
  expect(b.head.revision).toBe(revision + 1)
  expect(feederTypeOf(b.head.elements, 'F225')).toEqual({ ...type, description: 'Revised', conductors: { ...type.conductors, phaseSize: '350' } })
  expect(b.el('f-t1')).toMatchObject({ electrical: { conductors: override } })
  expect(row('F225').getByText(/350/)).toBeVisible()
  expect(printed()).toContainEqual(expect.stringContaining('350'))
  expect(row('F225').getByText('2')).toBeVisible()
  b.ok({ type: 'undo', revision: b.head.revision })
  refresh()
  expect(feederTypeOf(b.head.elements, 'F225')).toEqual(type)
  expect(row('F225').queryByText(/350/)).toBeNull()
  expect(printed()).not.toContainEqual(expect.stringContaining('350'))
})

test('clearing a neutral size leaves it unknown until the user chooses No neutral', async () => {
  const b = referenceDistribution()
  b.ok({ type: 'save_catalog_entry', entry: type })
  const refresh = await open(b)
  const edit = () => fireEvent.click(row('F225').getByText('Edit feeder type'))
  const save = () => { fireEvent.click(screen.getByTestId('ft-save')); refresh() }
  const wires = () => feederTypeOf(b.head.elements, 'F225')?.conductors
  edit()
  expect(screen.getByLabelText('No neutral')).toBeDisabled()
  change('Neutral size', '')
  save()
  expect(wires()).not.toHaveProperty('neutralCount')
  edit()
  fireEvent.click(screen.getByLabelText('No neutral'))
  save()
  expect(wires()?.neutralCount).toBe(0)
  edit()
  expect(screen.getByLabelText('No neutral')).toBeChecked()
  change('Neutral size', '4/0')
  save()
  expect(wires()).toEqual(type.conductors)
})

test('an uncatalogued two-pole feeder prints the same three conductors before and after saving its type', async () => {
  const b = referenceDistribution()
  b.place('p1', 'panel480single', { panel_name: 'P1' })
  b.ok({ type: 'create_service_link', linkId: 'f-p1', sourceId: 'mdp', positions: [7, 9], members: [{ elementId: 'p1' }],
    electrical: { feederType: 'F100S', ratingA: 100, conductors: type.conductors } })
  await open(b)
  b.ok({ type: 'create_sheet', sheetId: 'sheet', number: 'E-1', name: 'Distribution' })
  b.ok({ type: 'place_viewport', viewportId: 'vp', sheetId: 'sheet', viewId: 'view', center: { x: 300, y: 250 } })
  const checkCount = () => {
    expect(row('F100S').getByText(/3#4\/0/)).toBeVisible()
    const printed = buildSheetSceneFor(b.head, 'sheet', { projectName: 'Sample' }).primitives
    expect(printed.some(p => p.kind === 'text' && p.text.includes('3#4/0'))).toBe(true)
  }
  checkCount()
  fireEvent.click(screen.getByText('Create feeder type F100S'))
  expect(screen.getByLabelText('Poles')).toHaveTextContent('2')
  fireEvent.click(screen.getByTestId('ft-save'))
  expect(feederTypeOf(b.head.elements, 'F100S')?.poles).toBe(2)
  checkCount()
})

test('a mark shared by two- and three-pole feeders requires an explicit pole choice', async () => {
  const b = referenceDistribution()
  b.place('p1', 'panel480single', { panel_name: 'P1' })
  const electrical = { feederType: 'TEMP', ratingA: 100, conductors: type.conductors }
  b.ok({ type: 'create_service_link', linkId: 'f-p1', sourceId: 'mdp', positions: [7, 9], members: [{ elementId: 'p1' }], electrical })
  b.ok({ type: 'edit_service_link', linkId: 'f-h1', electrical })
  await open(b)
  expect(row('TEMP').getByText('Check feeder poles')).toBeVisible()
  fireEvent.click(screen.getByText('Create feeder type TEMP'))
  expect(screen.getByText(/missing or conflicting pole counts/)).toBeVisible()
  expect(screen.getByTestId('ft-save')).toBeDisabled()
})

test('a filtered single-feeder row with no mark column opens its own custom raceway', async () => {
  const b = referenceDistribution()
  const entry = { ...type, conduit: { type: 'Custom', tradeSize: '2' } }
  b.ok({ type: 'save_catalog_entry', entry })
  await open(b, { ...builtinFormTemplate('feeder'), body: { layout: 'rows', columns: [{ heading: 'NOTES', value: '{description}' }] } })
  change('Filter schedule rows', 'Distribution')
  fireEvent.click(screen.getByText('Edit feeder type'))
  expect(screen.getByText(/1 feeder uses F225/)).toBeVisible()
  expect(screen.getByLabelText('Conduit')).toHaveTextContent('Custom')
  change('Parallel sets', '2')
  fireEvent.click(screen.getByTestId('ft-save'))
  expect(feederTypeOf(b.head.elements, 'F225')).toEqual({ ...entry, conductors: { ...type.conductors, sets: 2 } })
})

test('creates a missing type from the link and adds the remarks column to this schedule', async () => {
  const b = referenceDistribution()
  b.ok({ type: 'edit_service_link', linkId: 'f-h1', electrical: { conductors: override } })
  await open(b)
  fireEvent.click(screen.getByText('Create feeder type F225'))
  expect(screen.getByLabelText('Breaker (A)')).toHaveValue('225')
  expect(screen.getByLabelText('Phase size')).toHaveValue('250')
  change('Description / remarks', 'New type')
  fireEvent.click(screen.getByTestId('ft-save'))
  expect(feederTypeOf(b.head.elements, 'F225')).toMatchObject({ ratingA: 225, conductors: override })
  fireEvent.click(screen.getByText('Edit template…'))
  fireEvent.click(screen.getByText('Add remarks column'))
  fireEvent.click(screen.getByTestId('ste-save'))
  expect(row('F225').getByText('New type')).toBeVisible()
  expect(row('F100T').queryByText('New type')).toBeNull()
})

test('adds and reopens an unused mark on an empty schedule', async () => {
  await open(new Building())
  fireEvent.click(screen.getByText('Add feeder type'))
  change('Mark', 'F200')
  change('Trade size (in)', '2-1/2')
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = jest.fn()
  fireEvent.keyDown(screen.getByLabelText('Conduit'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('option', { name: 'RMC' }))
  change('Breaker (A)', '200')
  change('Phase size', '4/0')
  fireEvent.click(screen.getByTestId('ft-save'))
  expect(row('F200').getByText('2-1/2 in RMC')).toBeVisible()
  fireEvent.click(row('F200').getByText('Edit feeder type'))
  expect(screen.getByText(/0 feeders use F200/)).toBeVisible()
  expect(screen.getByLabelText('Mark')).toHaveValue('F200')
})

test('add and rename cannot overwrite another mark, even with different case or spacing', async () => {
  const b = new Building()
  const original = { ...type, mark: 'F 225' }
  b.ok({ type: 'save_catalog_entry', entry: original })
  await open(b)
  const revision = b.head.revision
  fireEvent.click(screen.getByText('Add feeder type'))
  change('Breaker (A)', '100')
  change('Phase size', '1')
  change('Mark', '  f   225 ')
  expect(screen.getByRole('alert')).toHaveTextContent('Feeder type F 225 already exists')
  expect(screen.getByTestId('ft-save')).toBeDisabled()
  expect(b.head.revision).toBe(revision)
  change('Mark', 'F100')
  fireEvent.click(screen.getByTestId('ft-save'))
  fireEvent.click(row('F100').getByText('Edit feeder type'))
  change('Mark', 'f 225')
  expect(screen.getByTestId('ft-save')).toBeDisabled()
  change('Mark', ' f100 ')
  change('Description / remarks', 'Updated')
  fireEvent.click(screen.getByTestId('ft-save'))
  expect(feederTypeOf(b.head.elements, 'F100')).toMatchObject({ mark: 'F100', description: 'Updated' })
  expect(feederTypeOf(b.head.elements, 'F 225')).toEqual(original)
})

test('clearing the above-grade trade size leaves the below-grade raceway in its own column', async () => {
  const b = referenceDistribution()
  b.ok({ type: 'save_catalog_entry', entry: type })
  await open(b)
  fireEvent.click(row('F225').getByText('Edit feeder type'))
  change('Trade size (in)', '')
  fireEvent.click(screen.getByTestId('ft-save'))
  expect(feederTypeOf(b.head.elements, 'F225')).toEqual({ ...type, conduit: null })
  expect(row('F225').getAllByText('3 in PVC Sch 80')).toHaveLength(1)
})

test('read-only schedules disable catalog and template edits', async () => {
  const b = referenceDistribution()
  b.ok({ type: 'save_catalog_entry', entry: type })
  await open(b, undefined, 'Read only')
  for (const action of ['Edit feeder type', 'Create feeder type F100T', 'Add feeder type', 'Edit template…']) {
    expect(screen.getByText(action)).toBeDisabled()
  }
})

test('case and spacing variants of the same linked mark share one editable row and count', async () => {
  const b = referenceDistribution()
  b.ok({ type: 'save_catalog_entry', entry: { ...type, mark: 'F 225' } })
  b.ok({ type: 'edit_service_link', linkId: 'f-h1', electrical: { feederType: 'F 225' } })
  b.ok({ type: 'edit_service_link', linkId: 'f-t1', electrical: { feederType: 'f   225', conductors: override } })
  await open(b)
  expect(screen.queryByText(/^Create feeder type/i)).toBeNull()
  expect(row('F 225').getByText('2')).toBeVisible()
  fireEvent.click(row('F 225').getByText('Edit feeder type'))
  expect(screen.getByText(/2 feeders use F 225/)).toBeVisible()
  change('Description / remarks', 'Revised')
  fireEvent.click(screen.getByTestId('ft-save'))
  expect(feederTypeOf(b.head.elements, 'f   225')?.description).toBe('Revised')
  expect(b.el('f-t1')).toMatchObject({ electrical: { conductors: override } })
})

test('a missing type preserves its first linked spelling and shows all equivalent links', async () => {
  const b = referenceDistribution()
  b.ok({ type: 'edit_service_link', linkId: 'f-h1', electrical: { feederType: 'f 225', conductors: override } })
  b.ok({ type: 'edit_service_link', linkId: 'f-t1', electrical: { feederType: 'F   225' } })
  await open(b)
  fireEvent.click(screen.getByText('Create feeder type f 225'))
  expect(screen.getByText(/2 feeders use f 225/)).toBeVisible()
  expect(screen.getByLabelText('Mark')).toHaveValue('f 225')
  expect(screen.getByText(/Some feeders have no conductor sizes/)).toBeVisible()
  expect(screen.getByLabelText('Phase size')).toHaveValue('250')
  fireEvent.click(screen.getByTestId('ft-save'))
  expect(feederTypeOf(b.head.elements, 'F 225')?.mark).toBe('f 225')
  expect(row('f 225').getByText('2')).toBeVisible()
})

test('different explicit sets leave the shared type blank until the designer chooses a set', async () => {
  const b = referenceDistribution()
  b.ok({ type: 'edit_service_link', linkId: 'f-h1', electrical: { feederType: 'TEMP', conductors: override } })
  b.ok({ type: 'edit_service_link', linkId: 'f-t1', electrical: { feederType: 'TEMP', conductors: { ...override, phaseSize: '350' } } })
  await open(b)
  fireEvent.click(screen.getByText('Create feeder type TEMP'))
  expect(screen.getByText(/Linked feeders have different conductors/)).toBeVisible()
  expect(screen.getByLabelText('Phase size')).toHaveValue('')
  expect(screen.getByTestId('ft-save')).toBeDisabled()
})

test('an uncataloged active mark seeds the dialog and counts the same feeders as the grid', async () => {
  const b = referenceDistribution()
  const legacy = b.el('f-h1')
  if (legacy.kind !== 'service_link') throw new Error('Missing feeder')
  const link = { ...legacy, design: { electrical: { feederType: 'F100T', ratingA: 100, conductors: override } } }
  b.head = { ...b.head, elements: { ...b.head.elements, [link.id]: link } }
  await open(b)
  fireEvent.click(screen.getByText('Create feeder type F100T'))
  expect(screen.getByText(/2 feeders use F100T/)).toBeVisible()
  expect(screen.getByLabelText('Breaker (A)')).toHaveValue('100')
  expect(screen.getByLabelText('Phase size')).toHaveValue('250')
})

test('an unrelated catalog edit keeps a bonding jumper separate from the neutral in the printed schedule', async () => {
  const b = referenceDistribution()
  const conductors = { ...type.conductors, sets: 2, neutralSize: '1', groundSize: '2', groundRole: 'ssbj' as const }
  b.ok({ type: 'save_catalog_entry', entry: { ...type, conductors } })
  const refresh = await open(b)
  b.ok({ type: 'create_sheet', sheetId: 'sheet', number: 'E-1', name: 'Distribution' })
  b.ok({ type: 'place_viewport', viewportId: 'viewport', sheetId: 'sheet', viewId: 'view', center: { x: 300, y: 250 } })
  fireEvent.click(row('F225').getByText('Edit feeder type'))
  expect(screen.getByLabelText('Ground role')).toHaveTextContent('SSBJ')
  change('Ground size', '')
  change('Ground size', '3')
  fireEvent.click(screen.getByTestId('ft-save'))
  refresh()
  expect(feederTypeOf(b.head.elements, 'F225')?.conductors).toEqual({ ...conductors, groundSize: '3' })
  const text = buildSheetSceneFor(b.head, 'sheet', { projectName: 'Sample' }).primitives.flatMap(p => p.kind === 'text' ? [p.text] : []).join(' ')
  expect(text).toContain('#3 SSBJ')
  expect(text).toContain('#1 N')
})

test.each(['a catalog', 'an override'])('circuit sizing respects %s supply-side bonding jumper', source => {
  const b = referenceDistribution()
  const jumper = { ...type.conductors, groundRole: 'ssbj' as const }
  b.ok({ type: 'save_catalog_entry', entry: { ...type, conductors: source === 'a catalog' ? jumper : type.conductors } })
  if (source === 'an override') b.ok({ type: 'edit_service_link', linkId: 'f-h1', electrical: { conductors: jumper } })
  const sizing = { edition: necEdition('2023'), engine: new ElectricalLoadEngine(CONNECTED_LOAD_ONLY) }
  const panel = () => <EditCircuitDialog model={b.head} linkId="f-h1" sizing={sizing} submit={() => null} onClose={() => undefined} />
  const { rerender } = render(panel())
  expect(screen.getByTestId('edit-circuit-size-it')).toBeDisabled()
  expect(screen.getByTestId('edit-circuit-sizing')).toHaveTextContent(/supply-side bonding jumper/i)
  b.ok({ type: 'edit_service_link', linkId: 'f-h1', electrical: { conductors: { ...jumper, groundRole: 'egc' } } })
  rerender(panel())
  expect(screen.getByTestId('edit-circuit-size-it')).toBeEnabled()
})
