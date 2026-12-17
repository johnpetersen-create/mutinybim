import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { builtinPartTypes, exampleRooftopUnit, resolveConnectors } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import PartLibrary from '../src/editor/parts-list/PartLibrary'
import PartEditorWindow from '../src/editor/part-editor/PartEditorWindow'
import { TooltipProvider } from '../src/ui/tooltip'

jest.mock('../src/contracts/bim/part-geometry', () => ({ initPartGeometry: () => new Promise(() => {}) }))

test('catalog search and source filtering pick the right size and clear empty results', () => {
  const definition = exampleRooftopUnit()
  const first = { typeId: 'first', definition, inModel: true, categoryLabel: 'Mechanical equipment' }
  const second = { ...first, typeId: 'second', inModel: false, definition: { ...definition, typeName: 'Industrial 940' } }
  const onPlace = jest.fn()
  render(
    <MutinyThemeProvider presentation="standalone" initialStudioPreset="mutiny">
      <PartLibrary entries={[first, second]} selectedId={null} title="A-101" canEdit usePlan
        firm={{ state: 'none' }} retry={jest.fn()} onPlace={onPlace} onClose={jest.fn()} onEdit={jest.fn()} onNew={jest.fn()} />
    </MutinyThemeProvider>,
  )
  const input = screen.getByLabelText('Search parts')
  fireEvent.change(input, { target: { value: '940 mechanical' } })
  expect(screen.queryByTestId('library-part-first')).toBeNull()
  expect(screen.getByTestId('library-part-second')).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getAllByTestId('part-preview')).toHaveLength(2)
  fireEvent.click(screen.getAllByText('Place in plan')[0]!)
  expect(onPlace).toHaveBeenCalledWith(second)
  fireEvent.click(screen.getByRole('button', { name: 'Project' }))
  fireEvent.click(screen.getByText('Clear filters'))
  expect(input).toHaveValue('')
  expect(screen.getByTestId('library-part-first')).toBeVisible()
})

test('the full-page part editor keeps an unsaved draft on tab changes and asks before discarding', () => {
  const close = jest.fn()
  render(
    <TooltipProvider>
      <PartEditorWindow initial={null} canEdit onSave={() => null} onClose={close} />
    </TooltipProvider>,
  )
  expect(screen.queryByRole('dialog')).toBeNull()
  const name = screen.getByLabelText('Part name')
  fireEvent.change(name, { target: { value: 'Supply unit' } })
  for (const tab of ['Parameters', 'Connectors', 'Clearances', 'Test sizes', 'Create']) {
    const button = screen.getByRole('tab', { name: tab })
    fireEvent.mouseDown(button, { button: 0 })
    expect(button).toHaveAttribute('aria-selected', 'true')
  }
  expect(name).toHaveValue('Supply unit')
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
  expect(close).not.toHaveBeenCalled()
  expect(name).toHaveValue('Supply unit')
})

test('a product search can inspect, resize and place a separate type without modifying the catalog', () => {
  const onPlace = jest.fn()
  const entries = builtinPartTypes().filter(e => e.definition.typeValues.manufacturer === 'Titus').map(e => ({
    typeId: e.id, definition: e.definition, inModel: false, categoryLabel: 'Air terminals',
  }))
  render(
    <MutinyThemeProvider presentation="standalone" initialStudioPreset="mutiny">
      <PartLibrary entries={entries} selectedId={null} title="A-101" canEdit usePlan
        firm={{ state: 'none' }} retry={jest.fn()} onPlace={onPlace} onClose={jest.fn()} onEdit={jest.fn()} onNew={jest.fn()} />
    </MutinyThemeProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Products' }))
  fireEvent.change(screen.getByLabelText('Search parts'), { target: { value: 'Titus TMS supply air' } })
  fireEvent.keyDown(screen.getByLabelText('Filter by connection'), { key: 'Enter' })
  fireEvent.keyDown(screen.getByRole('option', { name: /Return air/i }), { key: 'Enter' })
  expect(screen.getByText('Clear filters')).toBeVisible()
  fireEvent.keyDown(screen.getByLabelText('Filter by connection'), { key: 'Enter' })
  fireEvent.keyDown(screen.getByRole('option', { name: /Supply air/i }), { key: 'Enter' })
  fireEvent.click(screen.getByLabelText('Show results grid'))
  fireEvent.click(screen.getByLabelText('Enlarge preview'))
  const select = screen.getByRole('combobox', { name: /neck/i })
  fireEvent.keyDown(select, { key: 'Enter' })
  fireEvent.keyDown(screen.getAllByRole('option')[0]!, { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: /^Ports/ }))
  expect(screen.getByText(/Ø 152.4 mm/)).toBeVisible()
  expect(screen.getByRole('link', { name: /Manufacturer literature/ })).toHaveAttribute('href', 'https://www.titus-hvac.com/file/287/TMS.pdf')
  fireEvent.click(screen.getByText('Place in plan'))
  const placed = onPlace.mock.calls[0]![0]
  expect(entries.some(e => e.typeId === placed.typeId)).toBe(false)
  expect(resolveConnectors(placed.definition)[0]?.diameter).toBeCloseTo(152.4)
  expect(resolveConnectors(entries.find(e => e.definition.typeName.includes('TMS'))!.definition)[0]?.diameter).toBeCloseTo(203.2)
})

test('the integrated library keeps a part search while visiting all three original asset sections', () => {
  const props = {
    entries: [{ typeId: 'first', definition: builtinPartTypes().find(e => e.definition.typeValues.manufacturer === 'Carrier')!.definition, inModel: true, categoryLabel: 'Mechanical equipment' }],
    selectedId: null, title: 'A-101', canEdit: true, usePlan: true, placementLabel: 'Level 1 Plan',
    firm: { state: 'none' as const }, retry: jest.fn(), onPlace: jest.fn(), onClose: jest.fn(),
    onEdit: jest.fn(), onNew: jest.fn(), onSectionChange: jest.fn(), onSaveCopy: jest.fn(),
  }
  const library = (section: 'parts' | 'materials' | 'assets' | 'assemblies') => (
    <MutinyThemeProvider presentation="standalone" initialStudioPreset="mutiny">
      <PartLibrary {...props} section={section}><div>Original panel</div></PartLibrary>
    </MutinyThemeProvider>
  )
  const view = render(library('parts'))
  fireEvent.change(screen.getByLabelText('Search parts'), { target: { value: 'Mechanical' } })
  expect(screen.getByText('Level 1 Plan')).toBeVisible()
  for (const tab of ['materials', 'assemblies', 'assets', 'parts'] as const) {
    fireEvent.click(screen.getByTestId('library-section-' + tab))
    expect(props.onSectionChange).toHaveBeenLastCalledWith(tab)
    view.rerender(library(tab))
    if (tab !== 'parts') expect(screen.getByText('Original panel')).toBeVisible()
  }
  expect(screen.getByLabelText('Search parts')).toHaveValue('Mechanical')
  expect(screen.getByText('Edit a copy')).toBeEnabled()
})

test('the part owns history after a canvas click moves focus to the document, then releases it on close', () => {
  const drawing = jest.fn()
  window.addEventListener('keydown', drawing)
  try {
    const editor = render(
      <TooltipProvider><PartEditorWindow initial={null} canEdit onSave={() => null} onClose={jest.fn()} /></TooltipProvider>,
    )
    const name = screen.getByLabelText('Part name')
    const original = (name as HTMLInputElement).value
    name.focus()
    fireEvent.change(name, { target: { value: 'Unit' } })
    fireEvent.change(name, { target: { value: 'Unit 3' } })
    name.blur()
    fireEvent.keyDown(document.body, { metaKey:true, key:'z' })
    expect(name).toHaveValue(original)
    fireEvent.keyDown(document.body, { metaKey:true, shiftKey:true, key:'Z' })
    expect(name).toHaveValue('Unit 3')
    expect(drawing).not.toHaveBeenCalled()
    editor.unmount()
    fireEvent.keyDown(document.body, { metaKey:true, key:'z' })
    expect(drawing).toHaveBeenCalledTimes(1)
  } finally {
    window.removeEventListener('keydown',drawing)
  }
})

test('a new length parameter keeps its physical size across drawing unit changes', () => {
  render(<TooltipProvider><PartEditorWindow initial={null} canEdit onSave={() => null} onClose={jest.fn()} /></TooltipProvider>)
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Parameters' }), { button: 0 })
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Curb height' } })
  fireEvent.change(screen.getByLabelText('Value for every size (inches)'), { target: { value: '12' } })
  fireEvent.click(screen.getByRole('button', { name: 'mm' }))
  expect(screen.getByLabelText('Value for every size (mm)')).toHaveValue('304.8')
  fireEvent.click(screen.getByRole('button', { name: 'Add parameter' }))
  expect(screen.getByTestId('pe-cell-Standard-curb_height')).toHaveValue('304.8')
  fireEvent.click(screen.getByRole('button', { name: 'in' }))
  expect(screen.getByTestId('pe-cell-Standard-curb_height')).toHaveValue('12')
})

test('increasing and decreasing a metric size in inches does not round the underlying size', () => {
  render(<TooltipProvider><PartEditorWindow initial={null} canEdit onSave={() => null} onClose={jest.fn()} /></TooltipProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'mm' }))
  const height = screen.getByLabelText('Height')
  fireEvent.change(height, { target: { value: '550' } })
  fireEvent.blur(height)
  const input = screen.getByLabelText('Length')
  fireEvent.change(input, { target: { value: '250' } })
  fireEvent.blur(input)
  fireEvent.click(screen.getByRole('button', { name: 'in' }))
  expect(screen.getByLabelText('Height')).toHaveValue(21.654)
  fireEvent.click(screen.getByRole('button', { name: 'Increase Length' }))
  fireEvent.click(screen.getByRole('button', { name: 'Decrease Length' }))
  fireEvent.click(screen.getByRole('button', { name: 'mm' }))
  expect(screen.getByLabelText('Length')).toHaveValue(250)
  expect(screen.getByLabelText('Height')).toHaveValue(550)
})

test.each(['light', 'dark'] as const)('losing write access keeps a catalog draft but blocks saving and placement (%s)', scheme => {
  const item = builtinPartTypes().find(t => t.id === 'builtin:supply-diffuser-24@1')!
  const entry = { typeId: item.id, definition: item.definition, inModel: true, categoryLabel: 'Mechanical' }
  const onPlace = jest.fn()
  const onSaveCopy = jest.fn(() => null)
  const library = (canEdit: boolean) => (
    <MutinyThemeProvider presentation="standalone" initialStudioPreset="mutiny" colorScheme={scheme}>
      <PartLibrary entries={[entry]} selectedId={entry.typeId} title="A-101" canEdit={canEdit} usePlan
        firm={{ state: 'none' }} retry={jest.fn()} onPlace={onPlace} onSaveCopy={onSaveCopy}
        onClose={jest.fn()} onEdit={jest.fn()} onNew={jest.fn()} />
    </MutinyThemeProvider>
  )
  const { rerender } = render(library(true))
  fireEvent.click(screen.getAllByRole('button', { name: /^Edit/ })[0]!)
  fireEvent.change(screen.getByLabelText('Type name'), { target: { value: 'Lobby grille' } })
  rerender(library(false))
  expect(screen.getByRole('button', { name: 'Save copy' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Save & place' })).toBeDisabled()
  expect(onSaveCopy).not.toHaveBeenCalled()
  expect(onPlace).not.toHaveBeenCalled()
  rerender(library(true))
  expect(screen.getByLabelText('Type name')).toHaveValue('Lobby grille')
  expect(screen.getByRole('button', { name: 'Save copy' })).toBeEnabled()
})
