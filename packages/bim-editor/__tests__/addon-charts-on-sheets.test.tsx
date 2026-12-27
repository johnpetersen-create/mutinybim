import { render, screen } from '@testing-library/react'
import { CHART_KIND_POINT, DEFAULT_SETTINGS, asRevision, type ChartKind, type DrawingItem, type ModelState, type Sheet } from '@permitzip/bim-kernel'
import { PackSet, bindModelPacks, contribute, definePack, unbindModelPacks } from '@permitzip/bim-kernel/packs'
import { FigureProperties } from '../src/editor/views-sheets/FigureProperties'
import { SheetFigureDialog } from '../src/editor/views-sheets/SheetFigureDialog'
import type { SheetImages } from '../src/editor/views-sheets/use-sheet-images'

/**
 * An add-on switched on for one model can bring its own sheet chart. The panels read the charts
 * every model has, so that chart printed but was never offered, and its panel showed a raw id.
 */

const axis = { label: 'Sample', min: 0, max: 1, step: 1 }
const CHART: ChartKind = {
  id: 'sample.a_curve',
  label: 'A sample curve',
  evaluate: () => ({ title: 'A sample curve', x: axis, y: axis, series: [], markers: [] }),
}
const sheet = { id: 's-1', kind: 'sheet', number: 'M-501', name: 'Charts', paper: 'arch_d', viewIds: [] } as unknown as Sheet
const item = { id: 'fig-1', kind: 'drawing_item', ownerId: 's-1', shape: 'figure', points: [{ x: 0, y: 0 }, { x: 100, y: 80 }], figure: { kind: 'chart', chart: CHART.id } } as unknown as DrawingItem
const model: ModelState = { modelId: 'addon-charts', revision: asRevision(0), elements: { 's-1': sheet, 'fig-1': item }, connections: [], settings: DEFAULT_SETTINGS }
const images: SheetImages = { url: () => null, errors: new Map(), source: { load: async () => { throw new Error('This test has no pictures.') } }, upload: async () => ({ error: 'none' }) }

beforeAll(() => bindModelPacks(model.modelId, PackSet.create([
  definePack({ id: 'sample', version: '1.0.0', kernel: '^1.0.0', name: 'Sample' }, [contribute(CHART_KIND_POINT, [CHART])]),
])))
afterAll(() => unbindModelPacks(model.modelId))

it("offers a chart from an add-on only this model has", () => {
  render(<SheetFigureDialog mode="chart" sheet={sheet} model={model} images={images} submit={() => null} onClose={jest.fn()} onPlaced={jest.fn()} />)
  // Charts are listed by label, so the add-on's is the one picked first.
  expect(screen.getByTestId('sheet-figure-dialog')).toHaveTextContent('A sample curve')
})

it("names that chart in the panel of a placed one", () => {
  render(<FigureProperties item={item} model={model} canEdit blockedReason="" images={images} send={() => true} onDelete={jest.fn()} />)
  expect(screen.getByText('A sample curve')).toBeVisible()
})

it("says why a placed chart is empty when no add-on here draws it", () => {
  render(<FigureProperties item={item} model={{ ...model, modelId: 'no-addon' }} canEdit blockedReason="" images={images} send={() => true} onDelete={jest.fn()} />)
  expect(screen.getByRole('alert')).toHaveTextContent('No add-on installed here has the "sample.a_curve" chart.')
})
