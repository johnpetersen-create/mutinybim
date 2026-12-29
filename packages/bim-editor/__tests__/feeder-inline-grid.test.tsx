/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { useReducer } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { buildSheetSceneFor, builtinFormTemplate, type Command } from '@permitzip/bim-kernel'
import { feederTypeOf, type FeederTypeEntry } from '@permitzip/bim-pack-electrical'
import { referenceDistribution, type Building } from '../../bim-kernel/__tests__/fixtures/electrical-building'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { useElectricalWorkflow } from '../src/editor/electrical/use-electrical-workflow'
import { FormScheduleViewer } from '../src/editor/schedules/FormScheduleViewer'

const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
const distribution: FeederTypeEntry = {
  type: 'feeder_type', mark: 'F225', ratingA: 225, poles: 3,
  conductors: { sets: 1, phaseSize: '4/0', neutralSize: '2/0', groundSize: '4', material: 'cu' },
  insulation: 'THHN', conduit: { type: 'EMT', tradeSize: '2' }, conduitBelowGrade: { type: 'pvc80', tradeSize: '3' },
  description: 'Distribution', basis: { source: 'engineer', text: 'Site choice', cite: [] },
}
const transformer: FeederTypeEntry = { ...distribution, mark: 'F100T', ratingA: 100, description: 'Transformer' }
const override = { sets: 2, phaseSize: '250', groundSize: '2', material: 'al' } as const

function sharedMark() {
  const b = referenceDistribution()
  b.ok({ type: 'save_catalog_entry', entry: distribution })
  b.ok({ type: 'edit_service_link', linkId: 'f-t1', electrical: { feederType: 'F225', conductors: override } })
  return b
}

function twoMarks() {
  const b = referenceDistribution()
  for (const entry of [distribution, transformer]) b.ok({ type: 'save_catalog_entry', entry })
  return b
}

// Feed each edit through the authority fixture and immediately render its new snapshot.
function Grid({ b, editBlocked }: { b: Building; editBlocked: string | null }) {
  const [, refresh] = useReducer((n: number) => n + 1, 0)
  const model = b.head
  const view = b.el('view')
  const submit = (command: Command) => {
    b.ok(command)
    refresh()
    return null
  }
  const workflow = useElectricalWorkflow({
    projectId: model.modelId, actorName: 'Sample', model, selectedIds: [], submit, editBlocked, modelToolsBlocked: null,
    activeTab: '', place: jest.fn(), notify: jest.fn(), select: jest.fn(), pickPartAt: jest.fn(),
  })
  if (view.kind !== 'view' || !view.props?.formSchedule) throw new Error('Missing feeder schedule')
  return <>
    <FormScheduleViewer view={view} model={model} form={view.props.formSchedule} formEditors={workflow.formScheduleEditors}
      submit={submit} editBlocked={editBlocked} onShowInModel={jest.fn()} />
    {workflow.overlay}
  </>
}

async function openGrid(b: Building, template = builtinFormTemplate('feeder'), editBlocked: string | null = null) {
  b.ok({ type: 'create_view', viewId: 'view', viewType: 'schedule', name: 'Feeders', props: { formSchedule: { kind: 'feeder', template } } })
  const grid = (blocked = editBlocked) => <EditorHostProvider host={host}><Grid b={b} editBlocked={blocked} /></EditorHostProvider>
  const { rerender } = render(grid())
  await act(async () => {})
  return (blocked = editBlocked) => rerender(grid(blocked))
}

function edit(row: number, col: number) {
  const trigger = screen.getByTestId(`form-cell-edit-${row}-${col}`)
  const cell = trigger.closest('td')!
  fireEvent.click(trigger)
  const input = within(cell).getByTestId(`form-cell-input-${row}-${col}`)
  expect(input).toHaveFocus()
  return input
}

const change = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } })

test('editing the phase size warns before changing a shared type, updates the sheet and undoes in one step', async () => {
  const b = sharedMark()
  const refresh = await openGrid(b)
  b.ok({ type: 'create_sheet', sheetId: 'sheet', number: 'E-1', name: 'Distribution' })
  b.ok({ type: 'place_viewport', viewportId: 'vp', sheetId: 'sheet', viewId: 'view', center: { x: 300, y: 250 } })
  refresh()
  const printed = () => buildSheetSceneFor(b.head, 'sheet', { projectName: 'Sample' }).primitives.flatMap(p => p.kind === 'text' ? [p.text] : [])
  expect(printed()).toContainEqual(expect.stringContaining('3#4/0'))
  const revision = b.head.revision
  const input = edit(0, 1)
  expect(screen.getByText(/used by 2 feeders/i)).toBeVisible()
  expect(screen.queryByTestId('ft-save')).toBeNull()
  change(input, '350')
  expect(b.head.revision).toBe(revision)
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(b.head.revision).toBe(revision + 1)
  expect(feederTypeOf(b.head.elements, 'F225')).toEqual({
    ...distribution, conductors: { ...distribution.conductors, phaseSize: '350' },
  })
  expect(b.el('f-t1')).toMatchObject({ electrical: { feederType: 'F225', conductors: override } })
  expect(printed()).toContainEqual(expect.stringContaining('3#350'))
  b.ok({ type: 'undo', revision: b.head.revision })
  refresh()
  expect(feederTypeOf(b.head.elements, 'F225')).toEqual(distribution)
  expect(printed()).toContainEqual(expect.stringContaining('3#4/0'))
  expect(printed()).not.toContainEqual(expect.stringContaining('3#350'))
})

test('Enter moves down, Tab advances across the next row, Escape discards its draft', async () => {
  const b = twoMarks()
  await openGrid(b)
  const revision = b.head.revision
  const first = edit(0, 1)
  change(first, '250')
  fireEvent.keyDown(first, { key: 'Enter' })
  const second = await screen.findByTestId('form-cell-input-1-1')
  expect(second).toHaveFocus()
  expect(feederTypeOf(b.head.elements, 'F100T')?.conductors?.phaseSize).toBe('250')
  expect(feederTypeOf(b.head.elements, 'F225')).toEqual(distribution)
  change(second, '350')
  fireEvent.keyDown(second, { key: 'Tab' })
  const material = await screen.findByTestId('form-cell-input-1-2')
  expect(material).toHaveFocus()
  expect(feederTypeOf(b.head.elements, 'F225')?.conductors?.phaseSize).toBe('350')
  change(material, 'AL')
  fireEvent.keyDown(material, { key: 'Escape' })
  expect(screen.queryByTestId('form-cell-input-1-2')).toBeNull()
  expect(feederTypeOf(b.head.elements, 'F225')?.conductors?.material).toBe('cu')
  expect(b.head.revision).toBe(revision + 2)
})

test('blurring an above-grade RMC edit saves once, preserves below grade and leaves the full dialog available', async () => {
  const b = sharedMark()
  await openGrid(b)
  const revision = b.head.revision
  const input = edit(0, 4)
  change(input, '2-1/2 in RMC')
  fireEvent.blur(input)
  expect(b.head.revision).toBe(revision + 1)
  const saved = feederTypeOf(b.head.elements, 'F225')
  expect(saved?.conduit?.tradeSize).toBe('2-1/2')
  expect(saved?.conduit?.type.toUpperCase()).toBe('RMC')
  expect(saved?.conduitBelowGrade).toEqual(distribution.conduitBelowGrade)
  expect(screen.getByText('2-1/2 in RMC')).toBeVisible()
  expect(screen.getByText('3 in PVC Sch 80')).toBeVisible()
  fireEvent.click(screen.getByText('Edit feeder type'))
  expect(screen.getByLabelText('Conduit')).toHaveTextContent('RMC')
  expect(screen.getByTestId('ft-save')).toBeVisible()
})

test('a filtered row retains its source index even when the template omits the mark', async () => {
  const b = twoMarks()
  await openGrid(b, { ...builtinFormTemplate('feeder'), body: { layout: 'rows', columns: [{ heading: 'NOTES', value: '{description}' }] } })
  change(screen.getByLabelText('Filter schedule rows'), 'Distribution')
  expect(screen.queryByText('Transformer')).toBeNull()
  expect(screen.queryByTestId('form-cell-edit-0-0')).toBeNull()
  const input = edit(1, 0)
  change(input, 'Distribution revised')
  fireEvent.blur(input)
  expect(feederTypeOf(b.head.elements, 'F225')?.description).toBe('Distribution revised')
  expect(feederTypeOf(b.head.elements, 'F100T')).toEqual(transformer)
})

test('the feeder count is computed and cannot open an editor', async () => {
  const b = sharedMark()
  await openGrid(b)
  const revision = b.head.revision
  expect(screen.queryByTestId('form-cell-edit-0-5')).toBeNull()
  fireEvent.click(within(screen.getByTestId('form-schedule-row-0')).getByText('2'))
  expect(screen.queryByTestId(/form-cell-input-/)).toBeNull()
  expect(b.head.revision).toBe(revision)
})

test('a read-only grid permits no inline or dialog changes', async () => {
  const b = sharedMark()
  await openGrid(b, undefined, 'Read only')
  const revision = b.head.revision
  expect(screen.queryByTestId(/form-cell-edit-/)).toBeNull()
  fireEvent.click(screen.getByText(/3#4\/0/))
  expect(screen.queryByTestId(/form-cell-input-/)).toBeNull()
  expect(screen.getByText('Edit feeder type')).toBeDisabled()
  expect(b.head.revision).toBe(revision)
})

test('restoring write access does not reopen or submit a partial draft', async () => {
  const b = sharedMark()
  const refresh = await openGrid(b)
  const revision = b.head.revision
  fireEvent.keyDown(screen.getByTestId('form-cell-edit-0-1'), { key: '1' })
  change(screen.getByTestId('form-cell-input-0-1'), '120')
  refresh('Read only')
  expect(screen.queryByTestId('form-cell-input-0-1')).toBeNull()
  refresh()
  expect(screen.queryByTestId('form-cell-input-0-1')).toBeNull()
  expect(b.head.revision).toBe(revision)
})

test('Tab opens the updated value when the next column shares the source', async () => {
  const b = sharedMark()
  await openGrid(b, { ...builtinFormTemplate('feeder'), body: { layout: 'rows', columns: [
    { heading: 'NOTES', value: '{description}' }, { heading: 'REPEAT', value: '{description}' },
  ] } })
  const input = edit(0, 0)
  change(input, 'First revision')
  fireEvent.keyDown(input, { key: 'Tab' })
  const next = await screen.findByTestId('form-cell-input-0-1')
  expect(next).toHaveValue('First revision')
  change(next, 'Next revision')
  fireEvent.keyDown(next, { key: 'Enter' })
  expect(feederTypeOf(b.head.elements, 'F225')?.description).toBe('Next revision')
})
