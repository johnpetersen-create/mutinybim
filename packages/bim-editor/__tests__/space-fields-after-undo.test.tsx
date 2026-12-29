/** The space number and name boxes and the insulation thickness box show the saved value unless someone is typing in them. */
import { fireEvent, render, screen } from '@testing-library/react'
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, type BimElement, type Command, type ModelState } from '@permitzip/bim-kernel'
import type { PipeInsulationRow, PlumbingSettingsEntry } from '@permitzip/bim-pack-plumbing'
import { loadAddOns } from '../src/contracts/building-model/add-ons'
import { PipeInsulationSchedule } from '../src/editor/plumbing/PipeInsulationSchedule'
import { SpacesPanel } from '../src/editor/spaces/SpacesPanel'
import { TooltipProvider } from '../src/ui/tooltip'

const L1 = asElementId('L1')
const OFFICE = asElementId('office')
const elements: Record<string, BimElement> = {
  [L1]: { id: L1, kind: 'level', version: 1, authoredRev: {}, name: 'Level 1', elevationMm: 0 },
  [OFFICE]: { id: OFFICE, kind: 'space', version: 1, authoredRev: {}, number: '101', name: 'Office', levelId: L1, bounds: { kind: 'outline', outline: [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 3000 }] }, origin: { kind: 'drawn' } },
}
const before: ModelState = { modelId: 'after-undo', revision: asRevision(1), elements, connections: [], settings: DEFAULT_SETTINGS }
const nothing = () => undefined
const box = (label: string) => screen.getByLabelText<HTMLInputElement>(label)
const type = (label: string, value: string) => {
  fireEvent.change(box(label), { target: { value } })
  fireEvent.blur(box(label))
}

beforeAll(async () => {
  await loadAddOns()
}, 60_000)

it.each([['Space number', '101', '102'], ['Space name', 'Office', 'Lobby']])('%s', (label, was, typed) => {
  let model = before
  const submit = jest.fn((command: Command): string | null => {
    const r = executeCommand(model, command)
    if (!r.ok) throw new Error('refused')
    model = r.model
    return null
  })
  const panel = () => (
    <TooltipProvider>
      <SpacesPanel model={model} levelId={L1} levelName="Level 1" canEdit blockedReason="" submit={submit} drawing={false} onDrawSpace={nothing} onRedrawSpace={nothing} onStopDrawing={nothing} onAddUnderlay={nothing} onCalibrate={nothing} onClose={nothing} />
    </TooltipProvider>
  )
  const { rerender } = render(panel())
  type(label, typed)
  rerender(panel())
  expect(box(label).value).toBe(typed)
  model = before
  rerender(panel())
  expect(box(label).value).toBe(was)
  fireEvent.blur(box(label))
  expect(submit).toHaveBeenCalledTimes(1)
})

it('keeps what is being typed, and focus, when someone else edits; a refused value goes back to the saved one', () => {
  const submit = jest.fn((_command: Command): string | null => '102 is already used on Level 1.')
  const panel = (name: string) => (
    <TooltipProvider>
      <SpacesPanel model={{ ...before, elements: { ...elements, [OFFICE]: { ...elements[OFFICE], name } as BimElement } }} levelId={L1} levelName="Level 1" canEdit blockedReason="" submit={submit} drawing={false} onDrawSpace={nothing} onRedrawSpace={nothing} onStopDrawing={nothing} onAddUnderlay={nothing} onCalibrate={nothing} onClose={nothing} />
    </TooltipProvider>
  )
  const { rerender } = render(panel('Office'))
  const name = box('Space name')
  name.focus()
  rerender(panel('Studio'))
  expect(name.value).toBe('Studio')
  fireEvent.change(name, { target: { value: 'Studio ' } })
  rerender(panel('Shop'))
  expect(name.value).toBe('Studio ')
  expect(document.activeElement).toBe(name)
  fireEvent.blur(name)
  expect(submit).not.toHaveBeenCalled()
  expect(name.value).toBe('Shop')
  type('Space number', '102')
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ number: '102' }), 'Renumber space')
  expect(box('Space number').value).toBe('101')
})

it('Insulation thickness', () => {
  const label = 'Insulation thickness (in.)'
  let rows: readonly PipeInsulationRow[] = [{ systemKinds: ['domestic_hot_water'], belowNominalIn: 1.5, thicknessIn: 1 }]
  const undone = rows
  const save = jest.fn((next: readonly PipeInsulationRow[]) => { rows = next })
  const panel = () => <PipeInsulationSchedule model={before} settings={{ pipeInsulation: rows } as PlumbingSettingsEntry} systems={[]} canEdit send={nothing} saveSchedule={save} />
  const { rerender } = render(panel())
  type(label, '2')
  rerender(panel())
  expect(box(label).value).toBe('2')
  rows = undone
  rerender(panel())
  expect(box(label).value).toBe('1')
  fireEvent.blur(box(label))
  type(label, ' ')
  expect(box(label).value).toBe('1')
  expect(save).toHaveBeenCalledTimes(1)
  rows = [{ systemKinds: ['domestic_hot_water'], belowNominalIn: 1, thicknessIn: 0.5 }, ...undone]
  rerender(panel())
  const [first] = screen.getAllByLabelText<HTMLInputElement>(label)
  if (first) fireEvent.change(first, { target: { value: '3' } })
  rows = undone
  rerender(panel())
  fireEvent.blur(box(label))
  expect(save).toHaveBeenCalledTimes(1)
})
