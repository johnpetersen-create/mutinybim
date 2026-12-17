import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import {
  partDefinition, resolveConnectors, type PartConnector, type PartPrimitive, type PartTypeDefinition as Definition,
} from '@permitzip/bim-kernel'
import { FaceOffsets } from '../src/editor/parts-list/FaceOffsets'
import { connectorFace, placeOnSurface, type Point } from '../src/editor/parts-list/catalog-surface'

const port: PartConnector = {
  id: 'supply', label: 'Supply air', domain: 'duct', shape: 'rect', width: 100, height: 50, systemKind: 'supply_air',
  position: [0, 0, 0], direction: [0, 1, 0], widthAxis: [1, 0, 0],
}
const box: PartPrimitive = { kind: 'box', center: [0, 0, 0], size: [500, 400, 200] }
const cylinder: PartPrimitive = { kind: 'cylinder', axis: 'z', center: [53, -10, 120], radius: { param: 'diam', scale: 0.5 }, height: 40 }
const extrusion: PartPrimitive = { kind: 'extrusion', z: 30, height: 100, profile: [[0,0],[400,0],[400,100],[100,100],[100,400],[0,400]] }
function part(...geometry: PartPrimitive[]) {
  return partDefinition('Fixture', {
    typeName: 'Unit', category: 'mechanical_equipment', geometry, connectors: [port],
    typeParams: ['diam', 'height'].map(name => ({ name, kind: 'length', unit: 'mm', label: name })),
    typeValues: { diam: 100, height: 100 }, instanceParams: [], tagFields: ['mark'],
    source: { kind: 'builtin', libraryVersion: 'test' }, symbol: [],
  })
}
const pick = (def: Definition, position: Point, direction: Point, step = 10, index = 0) =>
  placeOnSurface(def, port, { index, position, direction }, step, 5)

test('snap prioritizes the exact center of the hit fitting rather than the overall cabinet', () => {
  const def = part(box, cylinder)
  const result = pick(def, [51,-12,140], [0,0,1], 10, 1)!
  expect(result.label).toBe('Top · Center')
  expect(result.position).toEqual([53,-10,140])
  expect(result.connector.widthAxis).toEqual([0,1,0])
  expect(connectorFace({ ...def, connectors: [result.connector] }, 0)?.index).toBe(1)
  expect(pick(def, [51,-12,140], [0,0,1], 0, 1)?.position).toEqual([51,-12,140])
  expect(port.position).toEqual([0,0,0])
})

test('face axis, edge, interval and bypass maintain the rectangular connector frame', () => {
  const def = part(box)
  expect(pick(def, [250,198,24], [1,0,0])?.position).toEqual([250,200,20])
  expect(pick(def, [250,3,22], [1,0,0])?.position).toEqual([250,0,20])
  expect(pick(def, [250,3,22], [1,0,0], 0)?.position).toEqual([250,3,22])
  expect(pick(def, [250,3,22], [1,0,0])?.connector.widthAxis).toEqual([0,1,0])
  expect(pick(def, [0,-200,0], [0,-1,0])?.connector.widthAxis).toEqual([1,0,0])
  expect(pick(def, [0,0,0], [0,0,0])).toBeNull()
  expect(pick(def, [NaN,0,0], [1,0,0])).toBeNull()
})

test('the exact radius and normal survive changes to both center position and cylinder size', () => {
  const def = part({ ...cylinder, center: [{ param: 'height' }, 0, 120] })
  const result = pick(def, [134,34,129], [0.6,0.8,0], 0)!
  const [x,y] = result.position
  expect(Math.hypot(x - 100,y)).toBeCloseTo(50)
  expect(result.direction[0]).toBeCloseTo(Math.SQRT1_2)
  const [u,v] = result.connector.widthAxis!
  expect(u*result.direction[0] + v*result.direction[1]).toBeCloseTo(0)
  const next = { ...def, typeValues: { height: 200, diam: 160 }, connectors: [result.connector] }
  const moved = resolveConnectors(next)[0]!.position
  expect(Math.hypot(moved[0]-200, moved[1])).toBeCloseTo(80)
  expect(connectorFace(next, 0)?.wrap).toBe(true)
})

test('a horizontal cylinder snaps its wall to a quadrant and stays on the round cap', () => {
  const def = part({ ...cylinder, axis: 'x' })
  expect(pick(def, [52,39,121], [0,1,0])?.position).toEqual([53,40,120])
  const cap = pick(def, [73,20,150], [1,0,0])!
  const face = connectorFace({ ...def, connectors: [cap.connector] }, 0)!
  expect(face.move([0,0])).toBeUndefined()
  expect(face.move(face.center)?.position).toEqual([73,-10,120])
})

test('concave cap and slanted side use actual material and prevent centering in a recess', () => {
  const def = part(extrusion)
  const result = pick(def,[50,200,130],[0,0,1])!
  const cap = connectorFace({ ...def, connectors: [result.connector] },0)!
  expect(cap.move(cap.center)).toBeUndefined()
  expect(cap.move([80,180])?.position).toEqual([80,180,130])
  const triangle = part({ ...extrusion, profile: [[0,0],[100,0],[0,100]] })
  const side = pick(triangle,[52,48,79],[Math.SQRT1_2,Math.SQRT1_2,0])!
  expect(side.position).toEqual([50,50,80])
  expect(side.direction[0]).toBeCloseTo(Math.SQRT1_2)
})

test('inspector accepts inches for an exact offset, rejects out of range, and centers the local fitting', () => {
  const def = part(box, cylinder)
  const result = pick(def, [60,10,140], [0,0,1], 0, 1)!
  const update = jest.fn((_patch: Partial<Definition>) => {})
  render(<FaceOffsets def={{ ...def, connectors: [result.connector] }} index={0} update={update} />)
  const input = screen.getByLabelText('From back (mm)')
  fireEvent.change(input, { target: { value: '150' } })
  fireEvent.blur(input)
  expect(screen.getByRole('alert')).toHaveTextContent('between 0 and 100')
  expect(update).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: '2"' } })
  fireEvent.blur(input)
  const patch = update.mock.calls[0]![0]
  expect(resolveConnectors({ ...def, ...patch })[0]?.position[0]).toBeCloseTo(53.8)
  fireEvent.click(screen.getByRole('button', { name: 'Center on this face' }))
  expect(update.mock.calls[1]![0].connectors?.[0]?.position).toEqual([53,-10,140])
})

test('round and slanted boundaries snap to the actual edge instead of a bounding rectangle', () => {
  const cap = pick(part(cylinder), [87,24,140], [0,0,1])!
  expect(cap.label).toBe('Top · Edge')
  expect(Math.hypot(cap.position[0] - 53, cap.position[1] + 10)).toBeCloseTo(50, 6)
  const triangle = part({ ...extrusion, profile: [[0,0],[100,0],[0,100]] })
  const sloped = pick(triangle,[20,76,130],[0,0,1])!
  expect(sloped.position).toEqual([22,78,130])
  expect(sloped.label).toBe('Top · Edge')
})

test('clockwise outlines orient connector normals outward', () => {
  const triangle = part({ ...extrusion, profile: [[0,0],[0,100],[100,0]] })
  const side = pick(triangle,[52,48,79],[Math.SQRT1_2,Math.SQRT1_2,0])!
  expect(side.direction[0]).toBeCloseTo(Math.SQRT1_2)
  expect(side.direction[1]).toBeCloseTo(Math.SQRT1_2)
  expect(connectorFace({ ...triangle, connectors: [{ ...side.connector, direction: [1,1,0] }] },0)?.name).toBe('Side 2')
})

test('center snaps do not bury a connector under a separate fitting', () => {
  const def = part(box, { ...cylinder, center: [0,0,120] })
  const result = placeOnSurface(def, port, { index: 0, position: [54,0,100], direction: [0,0,1] }, 10, 55)!
  expect(result.position[0]).toBeGreaterThanOrEqual(50)
  expect(result.label).not.toBe('Top · Center')
  const face = connectorFace({ ...def, connectors: [result.connector] },0)!
  expect(face.move(face.center)).toBeUndefined()
})
