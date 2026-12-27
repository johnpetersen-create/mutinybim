/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  asElementId, asRevision, DEFAULT_SETTINGS, dimensionLabels, executeCommand,
  type DimSpec, type DrawingItem, type ModelState, type UnitSystem,
} from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { AnnotationProperties } from '../src/editor/views-sheets/AnnotationProperties'
import { TagStylesDialog } from '../src/editor/organization/TagStylesDialog'

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture ??= () => false
  HTMLElement.prototype.setPointerCapture ??= () => undefined
  HTMLElement.prototype.releasePointerCapture ??= () => undefined
  HTMLElement.prototype.scrollIntoView ??= () => undefined
})

function model(unitSystem: UnitSystem): ModelState {
  return { modelId: 'units', revision: asRevision(1), elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem } }
}

function show(node: React.ReactNode) {
  const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
  return render(<MutinyThemeProvider colorScheme="light"><EditorHostProvider host={host}>{node}</EditorHostProvider></MutinyThemeProvider>)
}

async function choose(label: string, option: RegExp, count: number) {
  const control = screen.getByLabelText(label)
  fireEvent.pointerDown(control, { button: 0, ctrlKey: false, pointerType: 'mouse' })
  fireEvent.pointerUp(control, { button: 0, pointerType: 'mouse' })
  fireEvent.click(control)
  expect(await screen.findAllByRole('option')).toHaveLength(count)
  fireEvent.keyDown(screen.getByRole('option', { name: option }), { key: 'Enter' })
}

it.each([
  { units: 'ft_in' as const, roundTo: 0.25, length: 460.6, option: /Inches/, printed: '18 1/4"' },
  { units: 'mm' as const, roundTo: 1, length: 457.2, option: /Decimal feet/, printed: "1.50'" },
  { units: 'm' as const, roundTo: 100, length: 914.4, option: /Inches/, printed: '36"' },
])('changing a stored $units dimension preserves only compatible rounding steps', async ({ units, roundTo, length, option, printed }) => {
  const m = model('imperial')
  const dim: DimSpec = { kind: 'linear', direction: 'horizontal', offsetMm: 3, style: { units, roundTo, terminator: 'dot' } }
  const item: DrawingItem = {
    kind: 'drawing_item', shape: 'dimension', id: asElementId('dim'), ownerId: asElementId('view'), version: 1, authoredRev: {},
    points: [{ x: 0, y: 0 }, { x: length, y: 0 }], dim,
  }
  const save = jest.fn<void, [DimSpec]>()
  show(<AnnotationProperties item={item} model={m} view={null} canEdit blockedReason="" onDim={save} onTag={jest.fn()} onDelete={jest.fn()} />)
  expect(save).not.toHaveBeenCalled()
  await choose('Units', option, 3)
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  const edited = save.mock.calls[0]![0]
  expect(edited.style?.terminator).toBe('dot')
  expect(dim.style).toEqual({ units, roundTo, terminator: 'dot' })
  expect(dimensionLabels(m, null, { ...item, dim: edited })).toEqual([printed])
})

it('shows the units a dimension keeps, and goes back to the model\'s when one of those is picked', async () => {
  const m = model('imperial')
  const dim: DimSpec = { kind: 'linear', direction: 'horizontal', offsetMm: 3, style: { units: 'mm', roundTo: 0.01, fixedUnits: true } }
  const item: DrawingItem = {
    kind: 'drawing_item', shape: 'dimension', id: asElementId('dim'), ownerId: asElementId('view'), version: 1, authoredRev: {},
    points: [{ x: 0, y: 0 }, { x: 457.2, y: 0 }], dim,
  }
  const save = jest.fn<void, [DimSpec]>()
  show(<AnnotationProperties item={item} model={m} view={null} canEdit blockedReason="" onDim={save} onTag={jest.fn()} onDelete={jest.fn()} />)
  expect(screen.getByLabelText('Units')).toHaveTextContent('Millimetres')
  await choose('Units', /Inches/, 4)
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  const edited = save.mock.calls[0]![0]
  expect(edited.style).toEqual({ units: 'in', roundTo: 0.125 })
  expect(dimensionLabels(m, null, { ...item, dim: edited })).toEqual(['18"'])
})

it('shows a saved feet tag in metres until the user explicitly chooses millimetres', async () => {
  const result = executeCommand(model('metric'), { type: 'create_tag_style', styleId: 'tst-length', name: 'Length', lines: ['{length}'], units: 'ft' })
  if (!result.ok) throw new Error(result.error.message)
  const submit = jest.fn(() => null)
  show(<TagStylesDialog initialStyleId="tst-length" model={result.model} canEdit blockedReason="" onClose={jest.fn()} submit={submit} />)
  expect(screen.getByLabelText('Lengths and heights')).toHaveTextContent('Metres')
  expect(submit).not.toHaveBeenCalled()
  await choose('Lengths and heights', /Millimetres/, 2)
  expect(submit).toHaveBeenCalledWith({ type: 'update_tag_style', styleId: 'tst-length', units: 'mm' }, expect.any(String))
})
