import { fireEvent, render, screen } from '@testing-library/react'
import { exampleFoldingLeaves, type PartInstance } from '@permitzip/bim-kernel'
import { PartPositionControls } from '../src/editor/inspector/PartPositionControls'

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
