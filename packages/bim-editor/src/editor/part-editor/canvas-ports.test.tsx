import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import type { TriangleMesh } from '@permitzip/bim-geometry'
import { resolveConnectors } from '@permitzip/bim-kernel'
import { CanvasPorts } from './CanvasPorts'
import { portPositions, slidePort, touchesFace } from './canvas-ports'
import { addStarterBox, blankDraft, setTypeValue, sizedDefinition, type Draft } from './draft'
import { connectAt, moveConnectorAt, services, starterCylinder } from './quick-model'
import { resizeHandles } from './resize-handles'

const box = addStarterBox(blankDraft()).draft
const d = connectAt(box, services[0], { point: [457.2, 0, 304.8], normal: [1, 0, 0] }).draft
const port = resolveConnectors(sizedDefinition(d))[0]!
const [body] = resizeHandles(d)
const bounds = [{ min: body!.min, max: body!.max, id: body!.featureId }]
const center = { u: 0, v: 0 }
const viewport = { width: 1000, height: 800 }

test('in plan an end-face connector stays at its depth on the same face and remains linked to later sizes', () => {
  const { hit } = slidePort(port, 'plan', { u: -33, v: 98 }, [], 25, 7, bounds, false)
  expect(hit.point).toEqual([457.2, 100, port.position[2]])
  expect(hit.normal).toEqual([1, 0, 0])
  const moved = moveConnectorAt(d, port.id, hit)
  const wider = setTypeValue(moved, moved.typeName, 'width', 1219.2)
  expect(resolveConnectors(sizedDefinition(wider))[0]!.position[1]).toBeCloseTo(200, 2)
  expect(moved.definition.connectors[0]!.widthAxis).toEqual(d.definition.connectors[0]!.widthAxis)
})

test('front view can use two axes, stops at the edge and the free mode bypasses both snap types', () => {
  const targets = [{ coordinate: 'u' as const, value: 61, name: 'Power', id: 'p' }]
  const { hit, guides } = slidePort(port, 'front', { u: 58, v: 800 }, targets, 10, 7, bounds, false)
  expect(hit.point[0]).toBe(457.2)
  expect(hit.point[2]).toBeCloseTo(609.6)
  expect(hit.point[1]).toBe(61)
  expect(guides).toEqual(targets)
  const snap = slidePort(port, 'front', { u: 58, v: 32 }, targets, 10, 7, bounds, false)
  expect(snap.hit.point).toEqual([457.2, 61, 340])
  expect(snap.guides).toEqual(targets)
  const free = slidePort(port, 'front', { u: 58, v: 32 }, targets, 0, 7, bounds, false)
  expect(free.hit.point).toEqual([457.2, 58, port.position[2] + 32])
})

test('a cylinder follows the rim in plan and retains depth in side view', () => {
  const draft = connectAt(starterCylinder(blankDraft()), services[3], { point: [304.8, 0, 200], normal: [1, 0, 0] }).draft
  const existing = resolveConnectors(sizedDefinition(draft))[0]!
  const { hit } = slidePort(existing, 'plan', { u: -304.8, v: 180 }, [], 0, 7, [], true)
  expect(hit.point[0]).toBeCloseTo(0)
  expect(hit.point[1]).toBeCloseTo(304.8)
  expect(hit.point[2]).toBe(existing.position[2])
  expect(hit.normal[0]).toBeCloseTo(0)
  expect(hit.normal[1]).toBeCloseTo(1)
  const elevated = slidePort(existing, 'side', { u: 35, v: 82 }, [], 0, 7, [], true)
  expect(elevated.hit.point).toEqual([existing.position[0], 0, existing.position[2] + 82])
})

test('custom mesh drops require a real, correctly oriented face even inside the part bounds', () => {
  const mesh: TriangleMesh = {
    positions: Float32Array.of(0, 0, 0, 100, 0, 0, 0, 100, 0),
    indices: Uint32Array.of(0, 1, 2), triangleCount: 1,
    bounds: { min: [0, 0, 0], max: [100, 100, 0] },
  }
  expect(touchesFace(mesh, { point: [25, 25, 0], normal: [0, 0, 1] })).toBe(true)
  expect(touchesFace(mesh, { point: [80, 80, 0], normal: [0, 0, 1] })).toBe(false)
  expect(touchesFace(mesh, { point: [25, 25, 0], normal: [0, 0, -1] })).toBe(false)
})

test('stacked connectors leave the stretch grip exposed and provide independent hit targets', () => {
  const markers = portPositions([port, { ...port, id: 'second' }], resizeHandles(d), 'plan', center, 0.5, viewport)
  expect(markers[0]!.anchor).toEqual(markers[1]!.anchor)
  expect(markers[0]!.spot).not.toEqual(markers[1]!.spot)
  expect(markers[0]!.spot).not.toEqual(markers[0]!.anchor)
})

function pointer(target: Element, event: string, x: number, y: number) {
  fireEvent(target, new MouseEvent(event, { clientX: x, clientY: y, bubbles: true }))
}

test('click opens the inspector, cancel and read-only keep the draft unchanged, and one drag creates one edit', () => {
  const select = jest.fn(), edit = jest.fn()
  const ui = (write?: (draft: Draft) => void) => <CanvasPorts ports={[port]} handles={resizeHandles(d)} draft={d}
    scale={1} unit="mm" resolved={null} viewport={viewport} labels view="plan" center={center}
    edit={write} targets={[]} snapMm={10} onSelectPort={select} />
  const display = render(ui(edit))
  const target = screen.getByRole('button', { name: 'Connection Supply air' })
  pointer(target, 'pointerdown', 0, 0)
  pointer(target, 'pointerup', 0, 0)
  expect(select).toHaveBeenCalledWith(port.id)
  pointer(target, 'pointerdown', 0, 0)
  pointer(target, 'pointermove', 0, -28)
  pointer(target, 'pointercancel', 0, -28)
  pointer(target, 'pointerup', 0, -28)
  expect(edit).not.toHaveBeenCalled()
  pointer(target, 'pointerdown', 0, 0)
  pointer(target, 'pointermove', 0, -28)
  pointer(target, 'pointerup', 0, -28)
  expect(edit).toHaveBeenCalledTimes(1)
  expect(resolveConnectors(sizedDefinition(edit.mock.calls[0]![0]))[0]!.position[1]).toBeCloseTo(30, 2)
  display.rerender(ui())
  pointer(target, 'pointerdown', 0, 0)
  pointer(target, 'pointerup', 0, 32)
  expect(edit).toHaveBeenCalledTimes(1)
})
