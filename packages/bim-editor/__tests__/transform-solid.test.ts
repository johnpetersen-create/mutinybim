/** @jest-environment node */
import {
  builtinPartTypes, resolveGeometry, resolveConnectors, partTypeIssues,
  type PartConnector, type PartPrimitive, type PartTypeDefinition as Definition,
} from '@permitzip/bim-kernel'
import { bindDimension, driveDimension, measure } from '../src/editor/parts-list/catalog-dimensions'
import { moveSolid, turnSolid } from '../src/editor/parts-list/transform-solid'

const box: PartPrimitive = { kind: 'box', center: [10, 20, 30], size: [100, 20, 10] }
const port = (position: PartConnector['position'], direction: PartConnector['direction'] = [1, 0, 0]): PartConnector =>
  ({ id: 'p', label: 'Power', shape: 'none', domain: 'electrical', systemKind: 'power', position, direction })
function definition(geometry: PartPrimitive[], connectors: PartConnector[]): Definition {
  return {
    ...builtinPartTypes()[0]!.definition, model: undefined, geometry, connectors,
    typeParams: [{ name: 'length', kind: 'length', label: 'Length', unit: 'mm' }],
    typeValues: { length: 100 },
  }
}

test('a moved box carries only a unique outward port, retaining formula links and the remaining shape', () => {
  const other: PartPrimitive = { kind: 'box', center: [-50, 20, 30], size: [20, 20, 10] }
  const def = definition([box, other], [
    port([{ formula: 'length / 2 + 10' }, 20, 30]), port([-40, 20, 30], [-1, 0, 0]),
    port([60, 20, 30], [-1, 0, 0]), port([10, 20, 30]), port([70, 20, 30]), port([60, 20, 30], [0, 1, 0]),
  ])
  const before = JSON.stringify(def)
  const moved = { ...def, ...moveSolid(def, 0, [20, -30, 4]) }
  expect(moved.geometry[0]).toMatchObject({ center: [30, -10, 34] })
  expect(moved.geometry[1]).toBe(other)
  expect(resolveConnectors(moved)[0]!.position).toEqual([80, -10, 34])
  expect(resolveConnectors(moved, { length: 120 })[0]!.position).toEqual([90, -10, 34])
  expect(moved.connectors.slice(1)).toEqual(def.connectors.slice(1))
  expect(JSON.stringify(def)).toEqual(before)
  expect(moveSolid(def, -1, [1, 2, 3])).toEqual({})
  expect(moveSolid(def, 0, [0, 0, 0])).toEqual({})
})

test('quarter turns preserve a parameterized box and rotate its connector frame around the box centre', () => {
  const def = definition([{
    kind: 'box', center: [{ param: 'length', scale: 0.5 }, 10, 50], size: [{ param: 'length' }, 20, 100],
  }], [{
    ...port([{ param: 'length' }, 10, 50]), shape: 'rect', domain: 'duct', systemKind: 'supply_air',
    widthAxis: [0, 1, 0], width: 10, height: 10,
  }])
  const next = { ...def, ...turnSolid(def, 0, true) }
  expect(next.connectors[0]).toMatchObject({ direction: [0, -1, 0], widthAxis: [1, 0, 0] })
  expect(resolveGeometry(next, { length: 120 })[0]).toMatchObject({ center: [60, 10, 50], size: [20, 120, 100] })
  expect(resolveConnectors(next, { length: 120 })[0]!.position).toEqual([60, -50, 50])
  const back = { ...next, ...turnSolid(next, 0, false) }
  expect(resolveGeometry(back)).toEqual(resolveGeometry(def))
  expect(resolveConnectors(back)).toEqual(resolveConnectors(def))
  expect(back.connectors[0]!.widthAxis).toEqual(def.connectors[0]!.widthAxis)
})

test('cylinder wall and end cap follow rotation, points on the empty bounding box do not', () => {
  const def = definition([{ kind: 'cylinder', center: [10, 20, 0], height: 40, radius: 5, axis: 'x' }], [
    port([30, 20, 0]), port([10, 23, 4], [0, 3, 4]), port([30, 25, 5]),
  ])
  const turned = turnSolid(def, 0, false)
  expect(turned.geometry![0]).toMatchObject({ center: [10, 20, 0], axis: 'y' })
  expect(turned.connectors![0]).toMatchObject({ direction: [0, 1, 0], position: [10, 40, 0] })
  expect(turned.connectors![1]).toMatchObject({ direction: [-3, 0, 4], position: [7, 20, 4] })
  expect(turned.connectors![2]).toBe(def.connectors[2])
})

test('a sloping extrusion wall is distinct from its bounding box during translation and rotation', () => {
  const def = definition([{
    kind: 'extrusion', z: 20, height: 20, profile: [[0, 0], [100, 0], [0, 50]],
  }], [port([50, 25, 30], [1, 2, 0]), port([100, 25, 30]), port([80, 35, 40], [0,0,1])])
  const moved = moveSolid(def, 0, [10, 20, 30])
  expect(moved.geometry![0]).toMatchObject({ z: 50, profile: [[10, 20], [110, 20], [10, 70]] })
  expect(moved.connectors![0]!.position).toEqual([60, 45, 60])
  expect(moved.connectors!.slice(1)).toEqual(def.connectors.slice(1))
  const turned = turnSolid(def, 0, true)
  expect(turned.geometry![0]).toMatchObject({ profile: [[25, 75], [25, -25], [75, 75]] })
  expect(turned.connectors![0]).toMatchObject({ direction: [2, -1, 0], position: [50, 25, 30] })
})

test('a catalog part can be turned and moved without breaking parameter evaluation', () => {
  const def = builtinPartTypes().find(e => e.definition.typeValues.manufacturer === 'Carrier')!.definition
  const changed = { ...def, ...moveSolid(def, 0, [10, -20, 0]) }
  expect(partTypeIssues({ ...changed, ...turnSolid(changed, 0, false) })).toEqual([])
})

test('a quarter turn retains a clickable profile link even when the driven axis reverses', () => {
  const def = definition([{ kind: 'extrusion', z: 0, height: 50, profile: [[0,0],[100,0],[50,25]] }], [])
  const linked = { ...def, ...bindDimension(def, 0, 0, 'length') }
  for (const clockwise of [true, false]) {
    const rotated = { ...linked, ...turnSolid(linked, 0, clockwise) }
    expect(measure(rotated, 0, 1).linked?.name).toBe('length')
    const extended = { ...rotated, ...driveDimension(rotated, 0, 1, 20) }
    expect(measure(extended, 0, 1).mm).toBe(120)
    expect(extended.typeValues.length).toBe(120)
  }
})
