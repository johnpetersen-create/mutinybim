import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { Matrix4, PerspectiveCamera } from 'three'
import { partTypeIssues, resolveConnectors } from '@permitzip/bim-kernel'
import { parts, units } from '@permitzip/bim-script'
import { draftFromDefinition, scriptSketchCopy, addCircle, addExtrude, addPolyline, addRectangle, addSketch, addStarterBox, addType, blankDraft,
  editorModel, MM_PER_IN, sizedDefinition, updateFeature, type Draft } from './draft'
import { connectAt, services, starterCylinder } from './quick-model'
import { resizeHandles, resizeValue } from './resize-handles'
import { OrbitHandles, orbitGrips } from './OrbitHandles'

const camera = new PerspectiveCamera(35, 1.5, 0.01, 1000)
camera.position.set(1.4, 1.3, 1.7)
camera.lookAt(0, 0.3, 0)
camera.updateMatrixWorld()
const projection = { width: 900, height: 600, matrix: new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse) }
const sizes = (d: Draft, id?: string) => resizeHandles(d, id).map(h => +h.mm.toFixed(3))
const box = () => addStarterBox(blankDraft()).draft

test('one drag edits one size once, showing snapped and free previews before release', () => {
  const draft = box()
  const edit = jest.fn()
  const preview = jest.fn((_next: Draft | null) => true)
  render(<OrbitHandles draft={draft} projection={projection} edit={edit} preview={preview} unit="in" snapMm={MM_PER_IN} />)
  const height = screen.getByTestId('pe-3d-grip-height')
  const pointer = (name: string, dy: number, altKey = false) =>
    fireEvent(height, new MouseEvent(name, { bubbles: true, clientX: 450, clientY: 230 + dy, altKey }))
  pointer('pointerdown', 0)
  pointer('pointermove', -37)
  const snapped = preview.mock.calls[0]![0]!
  const n = Number(sizedDefinition(snapped).typeValues.height) / MM_PER_IN
  expect(n).toBeGreaterThan(24)
  expect(n).toBeCloseTo(Math.round(n))
  pointer('pointermove', -37, true)
  expect(edit).not.toHaveBeenCalled()
  expect(screen.getByRole('status')).toHaveTextContent('Free drag')
  pointer('pointerup', -37, true)
  expect(edit).toHaveBeenCalledTimes(1)
  const free = Number(sizedDefinition(edit.mock.calls[0]![0]).typeValues.height) / MM_PER_IN
  expect(free).not.toBeCloseTo(n, 4)
  expect(preview).toHaveBeenLastCalledWith(null)
  expect(sizes(draft)).toEqual([914.4, 609.6, 609.6])
})

test('Escape and rejected solids leave the starting draft intact, arrow keys resize', () => {
  const draft = box()
  const edit = jest.fn()
  const preview = jest.fn(() => false)
  render(<OrbitHandles draft={draft} projection={projection} edit={edit} preview={preview} unit="mm" snapMm={10} />)
  const length = screen.getByTestId('pe-3d-grip-length')
  const pointer = (name: string, x: number) => fireEvent(length, new MouseEvent(name, { bubbles: true, clientX: x, clientY: 230 }))
  pointer('pointerdown', 460)
  pointer('pointermove', 520)
  expect(screen.getByRole('status')).toHaveTextContent('cannot be built')
  pointer('pointerup', 520)
  preview.mockReturnValue(true)
  pointer('pointerdown', 460)
  pointer('pointermove', 520)
  fireEvent.keyDown(length, { key: 'Escape' })
  pointer('pointerup', 520)
  expect(edit).not.toHaveBeenCalled()
  fireEvent.keyDown(length, { key: 'ArrowRight' })
  expect(sizes(edit.mock.calls[0]![0])).toEqual([924.4, 609.6, 609.6])
})

test('both sides of a cylinder resize, advance only the displayed row, and carry ports', () => {
  const body = starterCylinder(blankDraft())
  const d = addType(connectAt(body, services[0], { point: [0, -304.8, 100], normal: [0, -1, 0] }).draft, 'New', 'Standard')
  const [diameter] = resizeHandles(d)
  expect(diameter).toMatchObject({ id: 'diameter', axis: 0, radialAxis: 1, moving: 'both', param: 'width' })
  const bigger = diameter!.resize(800)
  expect(sizes(bigger)).toEqual([800, 609.6])
  expect(sizes({ ...bigger, typeName: 'Standard' })).toEqual([609.6, 609.6])
  expect(resolveConnectors(sizedDefinition(bigger))[0]?.position[1]).toBe(-400)
  expect(resizeValue(diameter!, -50, 0)).toBe(1)
  expect(resizeValue(diameter!, 306, 10)).toBe(310)
  expect(partTypeIssues(bigger.definition)).toEqual([])
})

test('selected custom sketch stretches only its free edge and preserves a nonzero start', () => {
  const body = box()
  const s = addSketch(body, 'base', 'Service hatch')
  const r = addRectangle(s.draft, s.id, { u: -200, v: -100 }, { u: 0, v: 80 }, 0.5)
  const hatch = addExtrude(r, s.id, 'join', 500, 700)
  const [length] = resizeHandles(hatch.draft, hatch.id)
  expect(length).toMatchObject({ moving: 'min', featureId: hatch.id, id: 'length' })
  const stretched = length!.resize(250)
  const handles = resizeHandles(stretched, s.id)
  expect(handles[0]!.min[0]).toBeCloseTo(-250)
  expect(handles[0]!.max[0]).toBeCloseTo(0)
  const tall = handles[2]!.resize(350)
  expect(sizes(tall)).toEqual(sizes(body))
  expect(sizes(tall, hatch.id)).toEqual([250, 180, 350])
  expect(editorModel(tall.definition)!.features[1]).toMatchObject({ start: 500, end: 850 })
})

test('a vertical free profile extrudes toward negative Y and a formula stays locked', () => {
  const s = addSketch(blankDraft(), 'center_fb', 'Side')
  const outline = addPolyline(s.draft, s.id, [{ u: 0, v: 0 }, { u: 500, v: 0 }, { u: 50, v: 300 }])
  const part = addExtrude(outline, s.id, 'join', 0, { param: 'width', scale: 0.5, add: 1 })
  const handles = resizeHandles(part.draft)
  const depth = handles.find(h => h.id === 'depth')!
  expect(depth).toMatchObject({ axis: 1, moving: 'min', param: 'width' })
  expect(sizedDefinition(depth.resize(350)).typeValues.width).toBe(698)
  expect(sizes(handles[1]!.resize(800))).toEqual([500, 800, 305.8])
  const fixed = updateFeature(part.draft, part.id, f => f.kind === 'extrude' ? { ...f, end: { formula: 'width / 2' } } : f)
  expect(resizeHandles(fixed).some(h => h.id === 'depth')).toBe(false)
})

test('centered boxes and side circles keep distinct projected dimensions', () => {
  const g = orbitGrips(resizeHandles(box()), projection)
  expect(g).toHaveLength(3)
  expect(g[0]!.x).toBeGreaterThan(450)
  expect(g[1]!.x).toBeLessThan(450)
  expect(g[2]!.y).toBeLessThan(g[2]!.grip.y)
  const sketch = addSketch(blankDraft(), 'center_lr', 'Sleeve')
  const circle = addCircle(sketch.draft, sketch.id, { u: 80, v: 35 }, 75)
  const part = addExtrude(circle, sketch.id, 'join', 0, 250)
  const next = resizeHandles(part.draft)[0]!.resize(220)
  expect(sizes(next)).toEqual([220, 250])
  expect(resizeHandles(next)[0]?.min[1]).toBeCloseTo(-30)
})

test('a long drag tracks a real face in perspective and keeps script constraints intact', () => {
  const builder = parts.part('Housing', { type: 'Size', category: 'generic' })
  const span = builder.param('span', { label: 'Span', value: units.mm(200) })
  builder.extrude(parts.rect(span, units.mm(90)), { id: 'case', to: units.mm(90) })
  const d = draftFromDefinition(scriptSketchCopy(builder.build()))
  const g = orbitGrips(resizeHandles(d), projection)[0]!
  expect(g.handle).toMatchObject({ id: 'length', param: 'span', moving: 'both' })
  const enlarged = g.handle.resize(1050)
  const after = orbitGrips(resizeHandles(enlarged), projection)[0]!
  const moved = (after.grip.x - g.grip.x) * g.ux + (after.grip.y - g.grip.y) * g.uy
  expect(g.mmFromPixels(moved)).toBeCloseTo(850)
  expect(sizedDefinition(enlarged).typeValues.span).toBe(1050)
  expect(editorModel(enlarged.definition)?.sketches).toEqual(editorModel(d.definition)?.sketches)
})
