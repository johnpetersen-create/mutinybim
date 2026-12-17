import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { builtinPartTypes, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import PartEditorWindow from '../src/editor/part-editor/PartEditorWindow'
import { catalogSketchCopy } from '../src/editor/parts-list/catalog-sketch'
import { TooltipProvider } from '../src/ui/tooltip'
import PartLibrary from '../src/editor/parts-list/PartLibrary'

jest.mock('../src/contracts/bim/part-geometry', () => ({ initPartGeometry: () => new Promise(() => {}) }))

test.each([
  ['Sketch & cut', undefined],
  ['Cut', 'cut'],
  ['Revolve', 'revolve'],
] as const)('%s hands off the unsaved copy and reopens the converted product without mutating the source', (button, action) => {
  const source = builtinPartTypes().find(e => e.definition.typeValues.manufacturer === 'Carrier')!
  const entry = { typeId: source.id, definition: source.definition, categoryLabel: 'Mechanical equipment', inModel: false }
  const onOpenSketch = jest.fn((_def: PartTypeDefinition, _action?: string) => {})
  const onEdit = jest.fn()
  const onSaveCopy = jest.fn()
  const library = (definition: PartTypeDefinition, canEdit = true) => (
    <MutinyThemeProvider presentation="standalone" initialStudioPreset="mutiny">
      <PartLibrary entries={[{ ...entry, definition }]} selectedId={null} title="A-101" canEdit={canEdit} usePlan
        firm={{ state: 'none' }} retry={jest.fn()} onPlace={jest.fn()} onClose={jest.fn()} onEdit={onEdit} onNew={jest.fn()}
        onOpenSketch={onOpenSketch} onSaveCopy={onSaveCopy} />
    </MutinyThemeProvider>
  )
  const view = render(library(source.definition))
  fireEvent.click(screen.getByText('Edit a copy'))
  fireEvent.change(screen.getByLabelText('Type name'), { target: { value: 'New rooftop' } })
  fireEvent.click(screen.getByText(button))
  expect(onOpenSketch.mock.calls[0]![1]).toBe(action)
  const copy = onOpenSketch.mock.calls[0]![0]
  expect(copy.typeName).toBe('New rooftop')
  expect(source.definition.typeName).not.toBe(copy.typeName)
  expect(screen.queryByRole('region', { name: 'Edit catalog part' })).toBeNull()
  expect(onSaveCopy).not.toHaveBeenCalled()
  view.rerender(library(copy, false))
  expect(screen.getByText('Edit part')).toBeDisabled()
  view.rerender(library(copy))
  fireEvent.click(screen.getByText('Edit part'))
  expect(onEdit).toHaveBeenCalledWith({ ...entry, definition: copy })
})

test.each([
  ['cut', 'plan', 'Void', /cut through/],
  ['extrude', 'plan', 'Solid', /height handle/],
  ['revolve', 'front', 'Solid', /one side of the axis/],
] as const)('%s opens directly on the correct plane with an active profile tool', (action, view, mode, hint) => {
  const source = builtinPartTypes().find(e => e.id === 'builtin:supply-diffuser-24@1')!
  const initial = catalogSketchCopy(source.definition)
  if (typeof initial === 'string') throw new Error(initial)
  const save = jest.fn()
  render(<TooltipProvider><PartEditorWindow initial={initial} canEdit freshCopy sketchAction={action}
    onSave={save} onClose={jest.fn()} /></TooltipProvider>)
  expect(screen.getByTestId('pe-view-' + view)).toHaveAttribute('data-state', 'on')
  expect(screen.getByText(mode)).toHaveAttribute('data-state', 'on')
  expect(screen.getByTestId('pe-tool-rectangle')).toHaveAttribute('data-state', 'on')
  expect(screen.getByTestId('pe-action-hint')).toHaveTextContent(hint)
  expect(screen.getByTestId('pe-extrude')).toBeDisabled()
  expect(save).not.toHaveBeenCalled()
})
