import '@testing-library/jest-dom'
import { pickOption } from '../../../__tests__/fixtures/pick-option'
import { fireEvent, render, screen } from '@testing-library/react'
import { partTypeIssues, resolveConnectors, resolveDim, resolvePartModel, type ParamDef } from '@permitzip/bim-kernel'
import {
  addCircle, addExtrude, addRectangle, addSketch, addStarterBox, addType, blankDraft, editorModel,
  setTypeValue, sizedDefinition, type Draft,
} from './draft'
import { DimField } from './DimField'
import { DimensionLink, FeatureLinks } from './FeatureLinks'
import { createDriver, featureLink, featureRows } from './feature-links'
import { connectAt, services, starterCylinder } from './quick-model'
import { resizeHandles, type ResizeHandle } from './resize-handles'

const grip = (d: Draft, id: ResizeHandle['id']) => resizeHandles(d).find(h => h.id === id)!
const bounds = (d: Draft) => {
  const result = resolvePartModel(editorModel(d.definition)!, v => resolveDim(sizedDefinition(d), {}, v))
  expect(result.issues).toEqual([])
  return result.featureBounds[0]!
}
const rectangle = (anchor = false) => {
  const s = addSketch(blankDraft(), 'base', 'Casing')
  const r = addRectangle(s.draft, s.id, { u: anchor ? 0 : 100, v: 50 }, { u: 300, v: 150 }, 1)
  return addExtrude(r, s.id, 'join', 25, 125).draft
}

test('a hand-drawn rectangle can follow a named length per size, then unlink at the size shown', () => {
  const first = rectangle()
  const draft = addType(first, 'Long', 'Standard')
  const edit = jest.fn()
  render(<DimensionLink draft={draft} edit={edit} handle={grip(draft, 'length')} unit="mm" />)
  pickOption('Link Length to parameter', /New parameter/)
  const input = screen.getByLabelText('New parameter for Length')
  const link = screen.getByRole('button', { name: 'Link' })
  fireEvent.change(input, { target: { value: 'Width' } })
  fireEvent.click(link)
  expect(edit).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toHaveTextContent('already in use')
  fireEvent.change(input, { target: { value: 'Case span' } })
  fireEvent.click(link)
  const next: Draft = edit.mock.calls[0]![0]
  expect(grip(next, 'length').param).toBe('case_span')
  const changed = grip(next, 'length').resize(400)
  expect(bounds(changed).min[0]).toBeCloseTo(0)
  expect(bounds(changed).max[0]).toBeCloseTo(400)
  expect(bounds({ ...changed, typeName: 'Standard' }).max[0]).toBeCloseTo(300)
  const detached = featureLink(changed, grip(changed, 'length'))!.apply(changed, null)
  expect(grip(detached, 'length').param).toBeUndefined()
  expect(bounds(setTypeValue(detached, 'Long', 'case_span', 250)).max[0]).toBeCloseTo(400)
  expect(partTypeIssues(detached.definition)).toEqual([])
  expect(editorModel(first.definition)?.referencePlanes).toHaveLength(5)
})

test('binding preserves a pinned edge and nonzero extrusion start', () => {
  const d = rectangle(true)
  const driven = featureLink(d, grip(d, 'length'))!.apply(d, 'width')
  const next = featureLink(driven, grip(driven, 'height'))!.apply(driven, 'width')
  const resized = grip(next, 'height').resize(500)
  expect(bounds(resized).min[0]).toBeCloseTo(0)
  expect(bounds(resized).max[0]).toBeCloseTo(500)
  expect(bounds(resized).min[2]).toBeCloseTo(25)
  expect(bounds(resized).max[2]).toBeCloseTo(525)
  expect(partTypeIssues(resized.definition)).toEqual([])
})

test('a linked diameter uses half the value for radius and stays editable in the inspector', () => {
  const d = starterCylinder(blankDraft())
  const handle = grip(d, 'diameter')
  const next = createDriver(d, handle, 'Collar diameter', featureLink(d, handle)!)
  if (typeof next === 'string') throw new Error(next)
  const widened = grip(next,'diameter').resize(400)
  expect(bounds(widened).min[0]).toBeCloseTo(-200)
  expect(bounds(widened).max[0]).toBeCloseTo(200)
  const edit = jest.fn()
  const props = { draft: widened, selected: handle.featureId, edit }
  const ui = render(<FeatureLinks {...props} canEdit={false} />)
  expect(screen.getByLabelText('Link Diameter to parameter')).toBeDisabled()
  ui.rerender(<FeatureLinks {...props} canEdit />)
  pickOption('Link Diameter to parameter', /^Height/)
  expect(grip(edit.mock.calls[0]![0], 'diameter').param).toBe('height')
})

test('a box reuses its two existing reference planes', () => {
  const d = addStarterBox(blankDraft()).draft
  const next = featureLink(d, grip(d, 'width'))!.apply(d, 'length')
  expect(editorModel(next.definition)?.referencePlanes).toHaveLength(5)
  const wider = grip(next, 'length').resize(800)
  expect(bounds(wider).max[1]).toBeCloseTo(400)
  expect(bounds(wider).min[1]).toBeCloseTo(-400)
})

test('field picker offers compatible links and leaves untouched offsets intact', () => {
  const onChange = jest.fn()
  const params: ParamDef[] = [
    { kind: 'length', name: 'width', label: 'Width' },
    { kind: 'angle', name: 'slope', label: 'Slope' },
  ]
  render(<DimField id="face" label="Forward" value={{ param: 'width', scale: 0.5, add: 100 }} params={params} onChange={onChange} />)
  fireEvent.blur(screen.getByLabelText('Forward'))
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Link Forward to parameter' }), { key: 'Enter' })
  expect(screen.queryByRole('option', { name: 'Slope' })).toBeNull()
  fireEvent.keyDown(screen.getByRole('option', { name: 'Width' }), { key: 'Enter' })
  expect(onChange).toHaveBeenCalledWith({ param: 'width' })
})

test('a multi-profile sketch can be linked before extrusion without changing its other profiles', () => {
  const s = addSketch(blankDraft(), 'base', 'Collars')
  const d = addCircle(addCircle(s.draft, s.id, { u: 0, v: 0 }, 100), s.id, { u: 1200, v: 0 }, 200)
  const rows = featureRows(d, s.id)
  expect(rows.map(r => r.mm)).toEqual([200, 400])
  const next = rows[1]!.apply(d, 'height')
  const adjusted = setTypeValue(next, 'Standard', 'height', 350)
  expect(featureRows(adjusted, s.id).map(r => r.mm)).toEqual([200, 350])
  expect(editorModel(adjusted.definition)?.features).toHaveLength(0)
})

test('both existing and new ports follow a newly named cylinder diameter', () => {
  const hit = { point: [0, 304.8, 0], normal: [0, 1, 0] } as const
  const connect = (d: Draft) => connectAt(d, services[3], { point: [...hit.point], normal: [...hit.normal] }).draft
  const d = connect(starterCylinder(blankDraft()))
  const diam = grip(d, 'diameter')
  const named = createDriver(d, diam, 'Riser size', featureLink(d, diam)!)
  if (typeof named === 'string') throw new Error(named)
  const next = connect(named)
  const changed = grip(next, 'diameter').resize(800)
  expect(resolveConnectors(sizedDefinition(changed)).map(c => c.position)).toEqual([[0,400,0], [0,400,0]])
  const fixed = featureLink(changed, grip(changed, 'diameter'))!.apply(changed, null)
  const wider = setTypeValue(fixed, 'Standard', 'riser_size', 900)
  expect(resolveConnectors(sizedDefinition(wider))[0]?.position[1]).toBe(400)
})

test('creating a new link from an existing dimension preserves all other size rows', () => {
  const d = setTypeValue(addType(starterCylinder(blankDraft()), 'Small', 'Standard'), 'Small', 'width', 350)
  const diameter = grip(d, 'diameter')
  const named = createDriver(d, diameter, 'Neck diameter', featureLink(d, diameter)!)
  if (typeof named === 'string') throw new Error(named)
  expect(grip(named, 'diameter').mm).toBeCloseTo(350)
  expect(grip({ ...named, typeName: 'Standard' }, 'diameter').mm).toBeCloseTo(609.6)
})

test('a connector offset stays in millimetres when the drawing units change', () => {
  const onChange = jest.fn()
  const props = { id: 'up', label: 'Up', inline: true, params: [], onChange }
  const ui = render(<DimField {...props} value={500} unit="mm" />)
  const up = screen.getByLabelText('Up')
  expect(up).toHaveValue('500')
  fireEvent.change(up, { target: { value: '560' } })
  fireEvent.blur(up)
  expect(onChange).toHaveBeenCalledWith(560)
  ui.rerender(<DimField {...props} value={560} unit="in" />)
  expect(up).toHaveValue('22.047')
  fireEvent.blur(up)
  expect(onChange).toHaveBeenCalledTimes(1)
  fireEvent.change(up, { target: { value: '2' } })
  fireEvent.blur(up)
  expect(onChange).toHaveBeenLastCalledWith(50.8)
})

test('a 12-inch connector shows 304.8 mm without changing its stored dimension on blur', () => {
  const onChange = jest.fn()
  const props = { id: 'duct-width', label: 'Width', inline: true, params: [], onChange, unit: 'mm' as const }
  const ui = render(<DimField {...props} value={12 * 25.4} />)
  const width = screen.getByLabelText('Width')
  expect(width).toHaveValue('304.8')
  fireEvent.blur(width)
  ui.rerender(<DimField {...props} value={{ param: 'width', add: 12 * 25.4 }} />)
  expect(width).toHaveValue('width + 304.8')
  fireEvent.blur(width)
  expect(onChange).not.toHaveBeenCalled()
})
