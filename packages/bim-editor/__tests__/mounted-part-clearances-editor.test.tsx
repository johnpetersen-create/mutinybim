import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { partClearances, partDefinition, withUpgradePolicy, type ClearanceZone, type PartInstance, type PartMount } from '@permitzip/bim-kernel'
import { Model } from '../../bim-lint/__tests__/fixtures'
import { DedicatedSpaceForm } from '../src/editor/electrical/DedicatedSpaceForm'
import { PartSpaceProperties } from '../src/editor/PartSpaceProperties'
import { TooltipProvider } from '../src/ui/tooltip'

const TOP: ClearanceZone = { id: 'wiring', name: 'Wiring space', purpose: 'service_access', face: 'top', depth: 304.8 }

function placed(mount: PartMount | undefined, ...clearances: ClearanceZone[]) {
  const m = new Model()
  m.ok({ type: 'place_part', partId: 'p', typeId: 't', levelId: 'lvl-1', position: { x: 0, y: 0 }, offsetMm: 3000, rotationDeg: 30, mark: 'P-1', ...(mount ? { mount } : {}),
    partType: partDefinition('Sample panel', { typeName: 'A', category: 'generic', geometry: [{ kind: 'box', center: [0, 0, 40], size: [1200, 600, 80] }], typeParams: [], typeValues: {}, instanceParams: [{ name: 'depth', kind: 'length', label: 'Depth', default: 600 }],
      tagFields: ['mark'], connectors: [], source: { kind: 'builtin', libraryVersion: '1' }, symbol: [{ kind: 'rect', center: [0, 0], size: [1200, 600] }], clearances }) })
  const part = () => m.head.elements.p as PartInstance
  return { m, part, zone: () => partClearances(m.head, part())[0] }
}

function properties({ m, part }: ReturnType<typeof placed>) {
  const type = m.head.elements.t
  if (type?.kind !== 'part_type') throw new Error('no type')
  return <TooltipProvider><PartSpaceProperties projectId="demo" model={m.head} part={part()} type={type.definition} canEdit onCommand={(command) => { m.ok(command); return null }} /></TooltipProvider>
}

it.each([['turned_over', 'bottom'], ['on_side', 'back']] as const)('%s: shows the side the zone is on now, and saving the depth leaves it there', (mount, side) => {
  const p = placed(mount, TOP)
  render(properties(p))
  expect(screen.getByTestId('clearance-wiring')).toHaveTextContent(`${side} · 1'-0" deep`)
  fireEvent.click(screen.getByRole('button', { name: 'Change' }))
  expect(screen.getByLabelText('Side')).toHaveTextContent(side)
  fireEvent.change(screen.getByLabelText('Depth (ft)'), { target: { value: '2' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save for this part' }))
  // The override names the face as the type is drawn, so the zone stays on the side it was shown on.
  expect(p.part().clearances?.wiring).toEqual({ depth: 609.6, face: 'top' })
  expect(p.zone()?.face).toBe(side)
})

it('picking a side puts the zone on that side of the part as it is placed', () => {
  const p = placed('turned_over', TOP)
  render(properties(p))
  fireEvent.click(screen.getByRole('button', { name: 'Change' }))
  fireEvent.keyDown(screen.getByLabelText('Side'), { key: 'Enter' })
  fireEvent.keyDown(screen.getByRole('option', { name: 'top' }), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Save for this part' }))
  expect(p.part().clearances?.wiring?.face).toBe('bottom')
  expect(p.zone()).toMatchObject({ face: 'top', bottomMm: 3000, topMm: 3304.8 })
})

it('shifts a front zone the same way in plan whether or not the part is turned over, and offers no shift on its side', () => {
  const front = { ...TOP, face: 'front' as const, width: 1000 }
  const shifted = (mount: PartMount | undefined) => {
    const p = placed(mount, front)
    // The panel reads the part's own depth as the span the zone may slide past.
    p.m.ok({ type: 'set_parameters', id: 'p', scope: 'instance', values: { depth: 600 } })
    const { unmount } = render(properties(p))
    fireEvent.click(screen.getByRole('button', { name: 'right' }))
    unmount()
    render(properties(p)).unmount()
    return p.zone()?.min[1]
  }
  expect(shifted(undefined)).toBe(-300)
  expect(shifted('turned_over')).toBe(-300)
  const side = placed('on_side', { ...TOP, width: 1000 })
  side.m.ok({ type: 'set_parameters', id: 'p', scope: 'instance', values: { depth: 600 } })
  render(properties(side))
  expect(screen.queryByRole('group', { name: 'Shift Wiring space' })).toBeNull()
})

const dedicated = (p: ReturnType<typeof placed>) => <DedicatedSpaceForm model={p.m.head} part={p.part()} canEdit editBlocked={null} submit={(command) => { p.m.ok(command); return null }} />

it.each([['turned_over', 0], ['on_side', 600]] as const)('%s: adding the dedicated space puts it over the part as it stands, from the floor', (mount, top) => {
  const p = placed(mount)
  render(dedicated(p))
  fireEvent.click(screen.getByTestId('dedicated-space-add'))
  expect(p.zone()).toMatchObject({ face: 'top', bottomMm: 0, topMm: 3000 + top + 1828.8, toStructure: true })
})

it('a dedicated space keeps its side, its heights and its words on a part turned over', () => {
  const p = placed('turned_over', { ...TOP, id: 'over', purpose: 'dedicated_space', excludes: 'foreign_systems', toStructure: true, fromFloor: true, depthFromFace: true })
  const form = render(dedicated(p))
  expect(screen.getByTestId('dedicated-space')).toHaveTextContent('Check the footprint of P-1 from the floor to 1 ft above the enclosure')
  form.unmount()
  render(properties(p))
  fireEvent.click(screen.getByRole('button', { name: 'Change' }))
  fireEvent.keyDown(screen.getByLabelText('Side'), { key: 'Enter' })
  // The bottom is where the drawn top went; a dedicated zone stored there would be read as overhead.
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['front', 'back', 'left', 'right', 'top'])
  fireEvent.keyDown(screen.getByRole('option', { name: 'top' }), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Save for this part' }))
  expect(p.part().clearances?.over?.face).toBe('top')
  expect(p.zone()).toMatchObject({ face: 'top', bottomMm: 0, topMm: 3304.8 })
})

describe('a zone that slid clear of a wall', () => {
  /** A wall 150 thick, its near face 20 past the housing on its left: the 900 wide zone slides from -450..450 to -580..320. */
  const beside = () => {
    const p = placed('on_side', { ...TOP, width: 900 })
    const a = Math.PI / 6
    const at = (x: number, y: number) => ({ x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) })
    withUpgradePolicy(() => true, () => p.m.ok({ type: 'create_element', elementId: 'w', kind: 'wall', levelId: 'lvl-1', placement: { kind: 'line', start: at(-3000, 395), end: at(3000, 395) }, size: { heightMm: 6000, thicknessMm: 150 } }))
    const span = () => [p.zone()?.min[1], p.zone()?.max[1]].map((v) => Math.round(v ?? NaN))
    return { p, span }
  }
  const change = (label: string, value: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: 'Save for this part' }))
  }

  it('stays there when only its depth is changed', () => {
    const { p, span } = beside()
    expect(span()).toEqual([-580, 320])
    const view = render(properties(p))
    change('Depth (ft)', '2')
    expect(span()).toEqual([-580, 320])
    expect(p.part().clearances?.wiring).toEqual({ depth: 609.6, face: 'top' })
    // Opened again from what was saved.
    view.unmount()
    render(properties(p))
    change('Depth (ft)', '1')
    expect(span()).toEqual([-580, 320])
  })

  it('is centred once a slide of 0 is typed in', () => {
    const { p, span } = beside()
    const view = render(properties(p))
    change('Slide (ft)', '0.5')
    expect(p.part().clearances?.wiring?.offset).toBe(152.4)
    view.unmount()
    render(properties(p))
    change('Slide (ft)', '0')
    expect(p.part().clearances?.wiring?.offset).toBe(0)
    expect(span()).toEqual([-450, 450])
  })
})

it('a depth edit preserves a side-mounted front zone that now faces up', () => {
  const p = placed('on_side', { ...TOP, face: 'front', height: 150, excludes: 'foreign_systems' })
  expect(p.zone()).toMatchObject({ face: 'top', min: [-150, -300, 600], max: [0, 300, 904.8] })
  render(properties(p))
  fireEvent.click(screen.getByRole('button', { name: 'Change' }))
  fireEvent.change(screen.getByLabelText('Depth (ft)'), { target: { value: '2' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save for this part' }))
  expect(p.zone()).toMatchObject({ face: 'top', min: [-150, -300, 600], max: [0, 300, 1209.6] })
})

it('the slide field and the alignment buttons use the same direction on a turned part', () => {
  const p = placed('turned_over', { ...TOP, face: 'front', width: 1000 })
  p.m.ok({ type: 'set_parameters', id: 'p', scope: 'instance', values: { depth: 600 } })
  const view = render(properties(p))
  fireEvent.click(screen.getByRole('button', { name: 'right' }))
  view.unmount()
  render(properties(p))
  fireEvent.click(screen.getByRole('button', { name: 'Change' }))
  expect(screen.getByLabelText('Slide (ft)')).toHaveValue('0.656')
  fireEvent.change(screen.getByLabelText('Slide (ft)'), { target: { value: '0.5' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save for this part' }))
  expect(p.zone()?.min[1]).toBeCloseTo(-500 + 152.4)
})
