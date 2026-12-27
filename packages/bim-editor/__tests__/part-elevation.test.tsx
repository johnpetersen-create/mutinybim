import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { localBounds, partDefinition, resolveConnectors, resolveGeometry, type PartPrimitive, type PartTypeDefinition as Definition } from '@permitzip/bim-kernel'
import { PartElevation } from '../src/editor/parts-list/PartElevation'
import { resizeCatalog, shifted } from '../src/editor/parts-list/catalog-resize'
import { snapCatalogAxis } from '../src/editor/parts-list/catalog-snap'

const box: PartPrimitive = { kind: 'box', center: [0, 0, 0], size: [100, 100, 100] }
const cylinder: PartPrimitive = { kind: 'cylinder', center: [0, 0, 0], axis: 'z', radius: 50, height: 100 }
const extrusion: PartPrimitive = { kind: 'extrusion', profile: [[0, 0], [100, 0], [100, 100], [30, 90]], z: 0, height: 100 }
function part(...geometry: PartPrimitive[]) {
  return partDefinition('Test', {
    typeName: 'Fixture', category: 'mechanical_equipment', geometry,
    typeParams: [{ kind: 'length', unit: 'mm', label: 'Span', name: 'span', min: 20, max: 140 }],
    typeValues: { span: 100 }, instanceParams: [], tagFields: ['mark'], connectors: [],
    source: { kind: 'builtin', libraryVersion: '1' }, symbol: [],
  })
}

test.each([box, cylinder, extrusion])('$kind face growth holds the opposite face on every axis', shape => {
  const def = part(shape)
  const before = localBounds(resolveGeometry(def))
  for (const axis of [0, 1, 2] as const) {
    for (const side of [-1, 1] as const) {
      const grown = { ...def, ...resizeCatalog(def, 0, axis, side, 30) }
      const bounds = localBounds(resolveGeometry(grown))
      expect(bounds.min[axis]).toBe(before.min[axis] - (side < 0 ? 30 : 0))
      expect(bounds.max[axis]).toBe(before.max[axis] + (side > 0 ? 30 : 0))
      const tiny = { ...def, ...resizeCatalog(def, 0, axis, side, -200) }
      const limited = localBounds(resolveGeometry(tiny))
      expect(limited.max[axis] - limited.min[axis]).toBeCloseTo(0.1)
    }
  }
  expect(localBounds(resolveGeometry(def))).toEqual(before)
})

test('stretching a profile preserves recess proportions and formula offsets stay editable', () => {
  const def = part(extrusion)
  const changed = { ...def, ...resizeCatalog(def, 0, 0, -1, 20) }
  expect(changed.geometry[0]).toMatchObject({ profile: [[-20, 0], [100, 0], [100, 100], [16, 90]] })
  expect(shifted(shifted({ formula: 'span / 2' }, 1), -3)).toEqual({ formula: '(span / 2) - 2' })
  expect(shifted({ param: 'span', scale: 0.5, add: 10 }, 3)).toEqual({ param: 'span', scale: 0.5, add: 13 })
})

test('a resize on a directly linked length drives all consumers and respects the limits', () => {
  const def = part({ ...box, size: [{ param: 'span' }, 100, 100] }, { ...cylinder, radius: { param: 'span', scale: 0.5 } })
  const grown = { ...def, ...resizeCatalog(def, 1, 0, 1, 22) }
  expect(grown.geometry).toBe(def.geometry)
  expect(grown.typeValues.span).toBe(122)
  expect(resolveGeometry(grown)).toMatchObject([{ size: [122, 100, 100] }, { radius: 61 }])
  expect(resizeCatalog(grown, 0, 0, -1, 30).typeValues?.span).toBe(140)
  expect(def.typeValues.span).toBe(100)
})

test('object edges and centers take priority within six pixels, while disabled snap is free', () => {
  const scene: Parameters<typeof snapCatalogAxis>[0] = { solids: [{ min: [-50, -50, 0], max: [50, 50, 100] }, { min: [113, 0, 0], max: [153, 0, 50] }], ports: [] }
  const target = { kind: 'solid' as const, index: 0 }
  expect(snapCatalogAxis(scene, target, 0, 1, 65, 2, 10)).toEqual({ by: 63, guide: { at: 113, label: 'Edge' } })
  expect(snapCatalogAxis(scene, target, 0, 0, 131, 2, 10)).toEqual({ by: 133, guide: { at: 133, label: 'Center' } })
  expect(snapCatalogAxis(scene, target, 0, 1, 65, 4, 10)).toEqual({ by: 70, guide: { at: 120, label: 'Grid' } })
  expect(snapCatalogAxis(scene, target, 0, 1, 65.4, 2, 0)).toEqual({ by: 65.4 })
  expect(snapCatalogAxis(scene, null, 0, 0, 52, 2, 10).by).toBe(50)
})

function draw(def: Definition, view: 'plan' | 'front' | 'side' = 'plan') {
  const update = jest.fn((_patch: Partial<Definition>) => {})
  const dimension = jest.fn()
  render(<PartElevation def={def} view={view} selection={{ kind: 'solid', index: 0 }}
    onDimension={dimension} onSelect={jest.fn()} onAdd={jest.fn()} update={update} snapMm={10} />)
  return { update, dimension }
}

// Mouse events with pointer names also exercise browsers without PointerEvent in the test environment.
function point(id: string, type: string, x: number, y: number, altKey = false, shiftKey = false) {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, altKey, shiftKey })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  fireEvent(screen.getByTestId(id), event)
}

test.each([['plan', 'x', 'y', 0, 1], ['front', 'y', 'z', 1, 2], ['side', 'x', 'z', 0, 2]] as const)(
  '%s labels edit the corresponding dimensions and dragging previews one undo step', (view, u, v, i, j) => {
    const def = part(extrusion)
    const { update, dimension } = draw(def, view)
    expect(screen.getAllByTestId(/^resize-solid/)).toHaveLength(8)
    fireEvent.click(screen.getByTestId('dimension-' + u))
    fireEvent.click(screen.getByTestId('dimension-' + v))
    expect(dimension.mock.calls).toEqual([[i], [j]])
    point('resize-solid-left', 'pointerdown', 100, 100)
    point('part-elevation', 'pointermove', 66, 140)
    expect(screen.getByTestId('snap-' + u)).toBeInTheDocument()
    expect(screen.queryByTestId('snap-' + v)).toBeNull()
    expect(update).not.toHaveBeenCalled()
    point('part-elevation', 'pointerup', 66, 140)
    expect(update).toHaveBeenCalledTimes(1)
    const bounds = localBounds(resolveGeometry({ ...def, ...update.mock.calls[0]![0] }))
    expect(bounds.min[i]).toBe(-10)
    expect(bounds.min[j]).toBe(0)
    point('resize-solid-bottom-left', 'pointerdown', 100, 100)
    point('part-elevation', 'pointermove', 66, 140, true)
    expect(screen.queryByTestId(/^snap-/)).toBeNull()
    point('part-elevation', 'pointercancel', 66, 140)
    expect(update).toHaveBeenCalledTimes(1)
  },
)

test.each([cylinder, { ...box, size: [{ param: 'span' }, { param: 'span' }, 30] } as PartPrimitive])(
  'a shared $kind dimension grows only once from a corner drag', shape => {
    const def = part(shape)
    const { update } = draw(def)
    point('resize-solid', 'pointerdown', 100, 100)
    point('part-elevation', 'pointerup', 131, 69)
    const bounds = localBounds(resolveGeometry({ ...def, ...update.mock.calls[0]![0] }))
    expect(bounds.max[0] - bounds.min[0]).toBe(110)
    expect(bounds.max[1] - bounds.min[1]).toBe(110)
    if (shape.kind === 'cylinder') expect(bounds.min).toEqual([-50, -50, -50])
  },
)

test('a grid step measures the overall size even with a fractional origin', () => {
  const scene: Parameters<typeof snapCatalogAxis>[0] = { solids: [{ min: [2.3, 0, 0], max: [104, 100, 100] }], ports: [] }
  const target = { kind: 'solid' as const, index: 0 }
  expect(snapCatalogAxis(scene, target, 0, -1, -10, 2, 5).by).toBeCloseTo(-8.3)
  expect(snapCatalogAxis(scene, target, 0, 1, 10, 2, 5).by).toBeCloseTo(8.3)
})

test('holding Alt during a gesture bypasses the grid and commits the free displacement', () => {
  const def = part(box)
  const { update } = draw(def)
  point('resize-solid-right', 'pointerdown', 100, 100)
  point('part-elevation', 'pointermove', 141, 100, true)
  expect(screen.queryByTestId('snap-x')).toBeNull()
  expect(screen.getByText(/Free/)).toBeInTheDocument()
  point('part-elevation', 'pointerup', 141, 100, true)
  const bounds = localBounds(resolveGeometry({ ...def, ...update.mock.calls[0]![0] }))
  expect(bounds.max[0] - bounds.min[0]).toBeCloseTo(100 + 41 / 3.08, 2)
})

test('the side grips open precise entry from the mouse or keyboard without touching history', () => {
  const { dimension, update } = draw(part(box), 'front')
  point('resize-solid-left', 'pointerdown', 80, 110)
  point('part-elevation', 'pointerup', 80, 110)
  fireEvent.keyDown(screen.getByRole('button', { name: 'Resize top edge' }), { key: 'Enter' })
  expect(dimension.mock.calls).toEqual([[1], [2]])
  expect(update).not.toHaveBeenCalled()
})

function portFixture(): Definition {
  return {
    ...part(box), connectors: [{
      id: 'inlet', label: 'Air inlet', domain: 'duct', systemKind: 'supply_air', shape: 'round', diameter: 20,
      direction: [0, 0, 1], position: [{ param: 'span', scale: 0.2 }, 0, { param: 'span', scale: 0.5 }],
    }, {
      id: 'outlet', label: 'Air outlet', domain: 'duct', systemKind: 'return_air', shape: 'round', diameter: 20,
      direction: [0, 0, -1], position: [20, 0, -50],
    }],
  }
}

function drawPort(view: 'plan' | 'front' | 'side' = 'plan') {
  const def = portFixture()
  const update = jest.fn((_patch: Partial<Definition>) => {})
  render(<PartElevation def={def} view={view} selection={{ kind: 'port', index: 0 }}
    onSelect={jest.fn()} onAdd={jest.fn()} update={update} snapMm={10} />)
  return { update, def, port: screen.getByTestId('port-0') }
}

test('projected ports at the same point have distinct targets, hover labels and precise keyed moves', () => {
  const { update, def, port } = drawPort()
  const outlet = screen.getByTestId('port-1')
  expect(outlet.getAttribute('transform')).not.toBe(port.getAttribute('transform'))
  expect(screen.getByText('Air inlet')).toBeInTheDocument()
  fireEvent.pointerOver(outlet)
  expect(screen.getByText('Air outlet')).toBeInTheDocument()
  fireEvent.keyDown(port, { key: 'ArrowRight', altKey: true })
  const result = { ...def, ...update.mock.calls[0]![0] }
  expect(result.connectors[0]!.position[0]).toEqual({ param: 'span', scale: 0.2, add: 0.1 })
  expect(resolveConnectors(result)[0]!.position).toEqual([20.1, 0, 50])
  expect(result.connectors[1]).toBe(def.connectors[1])
})

test.each([['plan', 0], ['front', 1], ['side', 0]] as const)('precise %s port offsets preserve the hidden coordinate and other links', (view, leftAxis) => {
  const { update, def } = drawPort(view)
  fireEvent.click(screen.getByRole('button', { name: /Distance from left edge/ }))
  const input = screen.getByRole('spinbutton', { name: 'Distance in millimetres' })
  fireEvent.change(input, { target: { value: '65.25' } })
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
  expect(update).toHaveBeenCalledTimes(1)
  const result = { ...def, ...update.mock.calls[0]![0] }
  expect(resolveConnectors(result)[0]!.position).toEqual(leftAxis === 0 ? [15.25, 0, 50] : [20, 15.25, 50])
  expect(result.connectors[0]!.position[2]).toEqual({ param: 'span', scale: 0.5 })
  fireEvent.click(screen.getByRole('button', { name: /Distance from bottom edge/ }))
  fireEvent.keyDown(screen.getByRole('spinbutton'), { key: 'Escape' })
  expect(screen.queryByRole('spinbutton')).toBeNull()
  expect(update).toHaveBeenCalledTimes(1)
})

test('Shift drag locks a port to one axis, displaying a guide before saving a single edit', () => {
  const { update, def } = drawPort()
  point('port-0', 'pointerdown', 100, 100)
  point('part-elevation', 'pointermove', 39, 89, false, true)
  expect(screen.getByTestId('snap-x')).toBeInTheDocument()
  expect(screen.queryByTestId('snap-y')).toBeNull()
  expect(screen.getByRole('button', { name: 'Distance from left edge, 50 mm' })).toBeInTheDocument()
  expect(update).not.toHaveBeenCalled()
  point('part-elevation', 'pointerup', 39, 89, false, true)
  expect(update).toHaveBeenCalledTimes(1)
  expect(resolveConnectors({ ...def, ...update.mock.calls[0]![0] })[0]!.position).toEqual([0, 0, 50])
})

test('moving the shape previews both clearly attached ports and commits them with its geometry', () => {
  const def = portFixture()
  const { update } = draw(def)
  const marker = screen.getByTestId('port-0')
  const before = marker.getAttribute('transform')
  point('solid-0', 'pointerdown', 100, 100)
  point('part-elevation', 'pointermove', 131, 100)
  expect(marker.getAttribute('transform')).not.toBe(before)
  expect(update).not.toHaveBeenCalled()
  point('part-elevation', 'pointerup', 131, 100)
  const result = { ...def, ...update.mock.calls[0]![0] }
  expect(result.geometry[0]).toMatchObject({ center: [10, 0, 0] })
  expect(resolveConnectors(result).map(c => c.position)).toEqual([[30, 0, 50], [30, 0, -50]])
})
