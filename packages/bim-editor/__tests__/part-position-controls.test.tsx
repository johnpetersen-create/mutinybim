import { fireEvent, render, screen } from '@testing-library/react'
import { exampleFoldingLeaves, partTravelContact, type ModelState, type PartInstance } from '@permitzip/bim-kernel'
import { PartPositionControls } from '../src/editor/inspector/PartPositionControls'

jest.mock('@permitzip/bim-kernel', () => ({
  ...jest.requireActual('@permitzip/bim-kernel'),
  partTravelContact: jest.fn(),
}))
const mockedTravelContact = jest.mocked(partTravelContact)

const part = { id: 'fd1', kind: 'part', typeId: 'folding', values: {}, version: 1 } as PartInstance
const folding = exampleFoldingLeaves()
const type = { ...folding, typeValues: { ...folding.typeValues, fold_limit: 70 } }
const slider = () => screen.getByRole('slider')
const button = (name: string) => screen.getByRole('button', { name })
const change = (value: string) => fireEvent.change(slider(), { target: { value } })

function mount(canEdit = true, refusal: string | null = null) {
  const onCommand = jest.fn(() => refusal)
  const onPreview = jest.fn()
  const ui = render(<PartPositionControls part={part} type={type} canEdit={canEdit} onPreview={onPreview} onCommand={onCommand} />)
  return { ui, onCommand, onPreview }
}

it('scrubs a private pose, reads the reported formula and submits only the driver once', () => {
  const { onCommand, onPreview } = mount()
  expect(button('Closed')).toHaveAttribute('aria-pressed', 'true')
  expect(button('Closed')).toHaveAttribute('data-slot', 'button')
  expect(slider()).toHaveAttribute('data-slot', 'input')
  expect(screen.getByTestId('part-travel-slider-travel').closest('[data-slot="field"]')).toBeInTheDocument()
  expect(screen.getByText("First leaf's angle from flat").closest('label')).toHaveAttribute('data-slot', 'label')
  change('0.2')
  change('0.6')
  expect(onPreview).toHaveBeenLastCalledWith({ values: { fold_q: 0.6 } })
  expect(slider()).toHaveAttribute('aria-valuetext', '42°')
  expect(screen.getByTestId('part-position-preview-tell')).toBeVisible()
  expect(button('Open')).toHaveAttribute('aria-pressed', 'false')
  expect(button('Closed')).toHaveAttribute('aria-pressed', 'false')
  expect(onCommand).not.toHaveBeenCalled()
  fireEvent.click(button('Set'))
  expect(onCommand).toHaveBeenCalledTimes(1)
  expect(onCommand).toHaveBeenCalledWith({ type: 'set_parameters', id: part.id, scope: 'instance', values: { fold_q: 0.6 } })
  expect(button('Set')).toBeDisabled()
  expect(onPreview).toHaveBeenLastCalledWith(null)
})

it('previews named positions, returns to the saved default and saves an explicit Open in one command', () => {
  const { onCommand } = mount()
  expect(button('Open')).toHaveAttribute('title', 'Folded at the pivot')
  fireEvent.click(button('Open'))
  expect(slider()).toHaveValue('1')
  fireEvent.click(button('Closed'))
  expect(button('Set')).toBeDisabled()
  expect(screen.queryByTestId('part-position-preview-tell')).toBeNull()
  fireEvent.click(button('Open'))
  expect(onCommand).not.toHaveBeenCalled()
  fireEvent.click(button('Set'))
  expect(onCommand.mock.calls).toEqual([[{ type: 'set_part_position', ids: [part.id], position: 'folded' }]])
})

it('keeps a refused edit in preview and clears the local pose when the inspector closes', () => {
  const { ui, onPreview } = mount(true, 'Travel is limited on this part.')
  change('0.8')
  fireEvent.click(button('Set'))
  expect(screen.getByRole('alert')).toHaveTextContent('Travel is limited on this part.')
  expect(screen.getByTestId('part-position-error')).toHaveAttribute('data-slot', 'alert')
  expect(slider()).toHaveValue('0.8')
  ui.unmount()
  expect(onPreview).toHaveBeenLastCalledWith(null)
})

it('clears a scrub back to the saved default without a write', () => {
  const { onCommand } = mount()
  change('0.6')
  change('0')
  expect(button('Set')).toBeDisabled()
  expect(onCommand).not.toHaveBeenCalled()
})

it('cancels a local preview with Escape without saving', () => {
  const { onCommand, onPreview } = mount()
  change('0.6')
  fireEvent.keyDown(slider(), { key: 'Escape' })
  expect(slider()).toHaveValue('0')
  expect(screen.getByTestId('part-travel-value-travel')).toHaveTextContent('0°')
  expect(button('Set')).toBeDisabled()
  expect(screen.queryByTestId('part-position-preview-tell')).toBeNull()
  expect(onCommand).not.toHaveBeenCalled()
  expect(onPreview).toHaveBeenLastCalledWith(null)
})

it('respects a view-only session', () => {
  mount(false)
  expect(button('Open')).toBeDisabled()
  expect(slider()).toBeDisabled()
  expect(button('Set')).toBeDisabled()
})

it('shows and clears travel privately, even for a viewer, independently of Set', () => {
  const onShowTravel = jest.fn(() => null)
  const onCommand = jest.fn()
  const onPreview = jest.fn()
  const ui = render(<PartPositionControls part={part} type={type} canEdit={false} onPreview={onPreview} onShowTravel={onShowTravel} onCommand={onCommand} />)
  const toggle = button('Show travel')
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-pressed', 'true')
  expect(button('Set')).toBeDisabled()
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(toggle)
  ui.unmount()
  expect(onShowTravel.mock.calls).toEqual([[true], [false], [true], [false]])
  expect(onCommand).not.toHaveBeenCalled()
  expect(onPreview).not.toHaveBeenCalled()
})

it('keeps Show travel off when the viewer cannot draw the sweep', () => {
  render(<PartPositionControls part={part} type={type} canEdit onPreview={jest.fn()} onCommand={jest.fn()} onShowTravel={() => 'Travel is unavailable.'} />)
  fireEvent.click(button('Show travel'))
  expect(button('Show travel')).toHaveAttribute('aria-pressed', 'false')
  expect(screen.getByRole('alert')).toHaveTextContent('Travel is unavailable.')
})

it('discards the private scrub when the live view changes while keeping full travel visible', () => {
  const onShowTravel = jest.fn(() => null)
  const onCommand = jest.fn()
  const in3d = jest.fn()
  const inPlan = jest.fn()
  const props = { part, type, canEdit: true, onShowTravel, onCommand }
  const ui = render(<PartPositionControls {...props} onPreview={in3d} />)
  fireEvent.click(button('Show travel'))
  change('0.6')
  expect(button('Set')).toBeEnabled()

  ui.rerender(<PartPositionControls {...props} onPreview={inPlan} />)
  expect(in3d).toHaveBeenLastCalledWith(null)
  expect(slider()).toHaveValue('0')
  expect(button('Set')).toBeDisabled()
  expect(button('Show travel')).toHaveAttribute('aria-pressed', 'true')
  expect(onShowTravel.mock.calls).toEqual([[true]])
  expect(onCommand).not.toHaveBeenCalled()
})

it('clamps a travel scrub to the proved clear side and saves that value only after Set', () => {
  const model = { revision: 7, elements: { fd1: part, folding: { kind: 'part_type', definition: type } } } as unknown as ModelState
  mockedTravelContact.mockReturnValue({ kind: 'contact-bracket', clearValue: 0.4, contactValue: 0.5, obstacleId: 'bollard' })
  const onCommand = jest.fn()
  const onPreview = jest.fn()
  render(<PartPositionControls part={part} type={type} canEdit onPreview={onPreview} onCommand={onCommand}
    onShowTravel={() => null} getTravelModel={() => model} />)
  fireEvent.click(button('Show travel'))
  change('0.8')
  expect(mockedTravelContact).toHaveBeenCalled()
  expect(onPreview).toHaveBeenLastCalledWith({ values: { fold_q: 0.4 } })
  expect(screen.getByTestId('part-contact-status')).toHaveTextContent('Stopped before contact')
  expect(onCommand).not.toHaveBeenCalled()
  fireEvent.click(button('Set'))
  // The checked stop holds only on Rev 7: the server refuses it if anything lands first.
  expect(onCommand).toHaveBeenCalledWith({ type: 'batch_edits', label: 'Set position', expectedHeadRevision: 7,
    commands: [{ type: 'set_parameters', id: part.id, scope: 'instance', values: { fold_q: 0.4 } }] })
})

it('keeps checked travel preview-only on a branch where rebase can reuse a revision', () => {
  const model = { modelId: 'project~option', revision: 7, elements: { fd1: part, folding: { kind: 'part_type', definition: type } } } as unknown as ModelState
  mockedTravelContact.mockReturnValue({ kind: 'clear' })
  const onCommand = jest.fn()
  const onPreview = jest.fn()
  render(<PartPositionControls part={part} type={type} canEdit onPreview={onPreview} onCommand={onCommand}
    onShowTravel={() => null} getTravelModel={() => model} />)
  fireEvent.click(button('Show travel'))
  change('0.8')
  expect(onPreview).toHaveBeenLastCalledWith({ values: { fold_q: 0.8 } })
  expect(button('Set')).toBeDisabled()
  expect(screen.getByTestId('part-contact-status')).toHaveTextContent('Preview only')
  expect(onCommand).not.toHaveBeenCalled()
})

it('rechecks at Set and requires a second Set after the current model moves an obstacle', () => {
  const model = { revision: 7, elements: { fd1: part, folding: { kind: 'part_type', definition: type } } } as unknown as ModelState
  const bollard = { ...part, id: 'bollard' as PartInstance['id'], position: { x: 250, y: 0 } }
  const updated: ModelState = { ...model, revision: 8 as ModelState['revision'], elements: { ...model.elements, bollard } }
  let live = model
  const getTravelModel = jest.fn(() => live)
  mockedTravelContact.mockImplementation(snapshot => snapshot === updated
    ? { kind: 'contact-bracket', clearValue: 0.2, contactValue: 0.3, obstacleId: 'bollard' }
    : { kind: 'contact-bracket', clearValue: 0.4, contactValue: 0.5, obstacleId: 'bollard' })
  const onCommand = jest.fn()
  render(<PartPositionControls part={part} type={type} canEdit onPreview={() => null} onCommand={onCommand}
    onShowTravel={() => null} getTravelModel={getTravelModel} />)
  fireEvent.click(button('Show travel'))
  change('0.8')
  live = updated
  fireEvent.click(button('Set'))
  expect(getTravelModel).toHaveBeenCalledTimes(2)
  expect(onCommand).not.toHaveBeenCalled()
  expect(screen.getByTestId('part-contact-status')).toHaveTextContent('Review the updated stop')
  fireEvent.click(button('Set'))
  expect(onCommand).toHaveBeenCalledWith({ type: 'batch_edits', label: 'Set position', expectedHeadRevision: 8,
    commands: [{ type: 'set_parameters', id: part.id, scope: 'instance', values: { fold_q: 0.2 } }] })
})

it('does not preview or save unsupported travel', () => {
  const model = { revision: 7, elements: { fd1: part, folding: { kind: 'part_type', definition: type } } } as unknown as ModelState
  mockedTravelContact.mockReturnValue({ kind: 'not-checked', reason: 'hinge geometry unsupported' })
  const onCommand = jest.fn()
  const onPreview = jest.fn()
  render(<PartPositionControls part={part} type={type} canEdit onPreview={onPreview} onCommand={onCommand}
    onShowTravel={() => null} getTravelModel={() => model} />)
  fireEvent.click(button('Show travel'))
  change('0.8')
  expect(onPreview).toHaveBeenLastCalledWith(null)
  expect(screen.getByTestId('part-contact-status')).toHaveTextContent('Not checked')
  expect(onCommand).not.toHaveBeenCalled()
  expect(button('Set')).toBeDisabled()
})
