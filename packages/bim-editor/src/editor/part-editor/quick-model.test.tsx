import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { partTypeImportReport, partTypeIssues, resolveConnectors } from '@permitzip/bim-kernel'
import { addStarterBox, blankDraft, MM_PER_IN, setTypeValue, sizedDefinition, type Draft } from './draft'
import { connectAt, services, starterCylinder, type SurfaceHit } from './quick-model'
import { useState } from 'react'
import { DrawingUnits, QuickModel } from './QuickModel'

const hit: SurfaceHit = { point: [18 * MM_PER_IN, 0, 12 * MM_PER_IN], normal: [1, 0, 0] }

test('a port dropped on a box follows the face when the body is resized', () => {
  const box = addStarterBox(blankDraft()).draft
  const connected = connectAt(box, services[0], hit).draft
  const tall = setTypeValue(connected, connected.typeName, 'height', 800)
  const wide = setTypeValue(tall, tall.typeName, 'length', 1200)
  expect(resolveConnectors(sizedDefinition(wide))[0]).toMatchObject({
    systemKind: 'supply_air', shape: 'rect', position: [600, 0, 400], direction: [1, 0, 0],
  })
  expect(partTypeIssues(wide.definition)).toEqual([])
  expect(box.definition.connectors).toHaveLength(0)
})

test('a cylinder carries its connections as the diameter changes', () => {
  const cylinder = starterCylinder(blankDraft())
  const point: SurfaceHit = { point: [0, -12 * MM_PER_IN, 0], normal: [0, -1, 0] }
  for (const service of services) {
    const next = connectAt(cylinder, service, point).draft
    const bigger = setTypeValue(next, next.typeName, 'width', 1000)
    expect(resolveConnectors(sizedDefinition(bigger))[0]).toMatchObject({ position: [0, -500, 0], systemKind: service.systemKind })
    expect(partTypeIssues(bigger.definition)).toEqual([])
  }
})

test('quick controls give click and drag paths to the same service and respect read-only access', () => {
  const draft = addStarterBox(blankDraft()).draft
  const edit = jest.fn((change: (d: Draft) => Draft) => change(draft))
  const choose = jest.fn()
  function Workspace({ canEdit }: { canEdit: boolean }) {
    const [unit, setUnit] = useState<'in' | 'mm'>('in')
    return <>
      <DrawingUnits unit={unit} onChange={setUnit} />
      <QuickModel unit={unit} draft={draft} canEdit={canEdit} edit={edit} service={null} choose={choose} onConnectors={() => {}} hasBody />
    </>
  }
  const view = render(<Workspace canEdit />)
  const service = screen.getByTestId('pe-service-power')
  fireEvent.click(service)
  expect(choose).toHaveBeenLastCalledWith(services[3])
  const transfer = { setData: jest.fn() }
  fireEvent.dragStart(service, { dataTransfer: transfer })
  expect(transfer.setData).toHaveBeenCalledWith('application/x-mutiny-service', 'power')
  fireEvent.dragEnd(service)
  expect(choose).toHaveBeenLastCalledWith(null)
  fireEvent.click(screen.getByRole('button', { name: 'mm' }))
  const size = screen.getByLabelText('Height')
  fireEvent.change(size, { target: { value: '550' } })
  fireEvent.blur(size)
  expect(sizedDefinition(edit.mock.results[0]!.value).typeValues.height).toBe(550)
  view.rerender(<Workspace canEdit={false} />)
  expect(service).toBeDisabled()
  expect(service).toHaveAttribute('draggable', 'false')
  expect(screen.getByLabelText('Height')).toBeDisabled()
})

test('oblique drops stay on the real cylinder after resizing and use available end types', () => {
  let d = starterCylinder(blankDraft())
  d = setTypeValue(d, d.typeName, 'height', 36 * MM_PER_IN)
  d = setTypeValue(d, d.typeName, 'width', 25 * MM_PER_IN)
  for (const [index, service] of [services[0], services[3], services[4]].entries()) {
    d = connectAt(d, service!, { point: [224, -224, 240 + index * 200], normal: [0.7, -0.71, 0] }).draft
  }
  d = setTypeValue(d, d.typeName, 'width', 26 * MM_PER_IN)
  const def = sizedDefinition(d)
  const ports = resolveConnectors(def)
  for (const c of ports) {
    expect(Math.hypot(c.position[0], c.position[1])).toBeCloseTo(13 * MM_PER_IN, 3)
    expect(c.direction[0]).toBeCloseTo(Math.SQRT1_2)
  }
  expect(ports[0]?.endType).toBe('mechanical.flanged')
  expect(ports[1]?.endType).toBeUndefined()
  expect(ports[2]?.endType).toBe('plumbing_gas.threaded')
  expect(partTypeImportReport(def).problems).toEqual([])
  const port = def.connectors[0]!
  const check = (position: [number, number, number], direction = port.direction) =>
    partTypeImportReport({ ...def, connectors: [{ ...port, position, direction }] }).problems[0]?.message
  expect(check([200, -200, 300])).toMatch(/inside/)
  expect(check([300, -300, 300])).toMatch(/off the part/)
  expect(check([233.5, -233.5, 300], [-1, 1, 0])).toMatch(/faces into/)
  expect(check([0, 0, 36 * MM_PER_IN], [0, 0, 1])).toBeUndefined()
  expect(check([0, 0, 0], [0, 0, 1])).toMatch(/faces into/)
})
