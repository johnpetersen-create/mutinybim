import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { BoxGeometry, Matrix4, Mesh, PerspectiveCamera, Vector2, Vector3 } from 'three'
import { partTypeImportReport, resolveConnectors } from '@permitzip/bim-kernel'
import { addStarterBox, blankDraft, setTypeValue, sizedDefinition, updateConnector, type Draft } from './draft'
import { connectAt, moveConnectorAt, PORT_DRAG_TYPE, services, starterCylinder, type SurfaceHit } from './quick-model'
import { OrbitPorts, pickSurface } from './OrbitPorts'
import { QuickModel } from './QuickModel'

const side: SurfaceHit = { point: [457.2, 0, 304.8], normal: [1, 0, 0] }
const left: SurfaceHit = { point: [0, -304.8, 152.4], normal: [0, -1, 0] }
const box = () => connectAt(addStarterBox(blankDraft()).draft, services[0], side)
const resolve = (draft: Draft) => resolveConnectors(sizedDefinition(draft))
const projection = { width: 800, height: 600, matrix: new Matrix4() }
const pointer = (el: HTMLElement, name: string, x: number, altKey = false) =>
  fireEvent(el, new MouseEvent(name, { bubbles: true, clientX: x, clientY: 200, altKey }))

test('raycast snaps only in the face and refuses a step beyond its edge or an overlay', () => {
  const camera = new PerspectiveCamera(45, 1, 0.01, 10)
  camera.position.set(0, 0, 2)
  camera.updateMatrixWorld()
  const body = new Mesh(new BoxGeometry(1, 1, 1))
  body.add(new Mesh(new BoxGeometry(2, 2, 2)))
  body.updateMatrixWorld()
  const pick = (x: number, step: number) => {
    const p = new Vector3(x, 0.225, 0.5).project(camera)
    return pickSurface(body, camera, new Vector2(p.x, p.y), step)
  }
  expect(pick(0.18, 100)?.point).toEqual([200, expect.closeTo(-500, 6), 200])
  expect(pick(0.18, 0)?.point[0]).toBeCloseTo(180)
  expect(pick(0.485, 300)?.point[0]).toBeCloseTo(485)
  expect(pick(0.7, 300)).toBeNull()
  body.geometry.dispose()
})

test('drag previews a valid hit without editing and commits the original connector once on release', () => {
  const { draft, id } = box()
  const pick = jest.fn(() => left)
  const edit = jest.fn()
  const select = jest.fn()
  render(<OrbitPorts draft={draft} projection={projection} ports={resolve(draft)} labels unit="mm" snapMm={10}
    edit={edit} onSelectPort={select} pick={pick} />)
  const grip = screen.getByTestId('pe-port-' + id)
  pointer(grip, 'pointerdown', 450)
  pointer(grip, 'pointermove', 420)
  expect(pick).toHaveBeenLastCalledWith(420, 200, 10)
  expect(screen.getByRole('status')).toHaveTextContent('Release to move')
  pointer(grip, 'pointermove', 350, true)
  expect(pick).toHaveBeenLastCalledWith(350, 200, 0)
  expect(edit).not.toHaveBeenCalled()
  pointer(grip, 'pointerup', 350, true)
  fireEvent.click(grip, { detail: 1 })
  expect(select).not.toHaveBeenCalled()
  expect(edit).toHaveBeenCalledTimes(1)
  const moved: Draft = edit.mock.calls[0]![0]
  expect(moved.definition.connectors).toHaveLength(1)
  expect(moved.definition.connectors[0]).toMatchObject({
    id, shape: 'rect', widthAxis: [1, 0, 0], direction: left.normal, endType: 'mechanical.flanged', systemKind: 'supply_air',
  })
  const taller = setTypeValue(moved, moved.typeName, 'height', 1200)
  const wider = setTypeValue(taller, taller.typeName, 'width', 900)
  expect(resolve(wider)[0]?.position).toEqual([0, -450, 300])
  expect(partTypeImportReport(sizedDefinition(wider)).problems).toEqual([])
  expect(resolve(draft)[0]?.position[0]).toBeCloseTo(457.2)
})

test('Escape, capture loss, off-body release and read-only do not move a connector. Click selects it', () => {
  const { draft, id } = box()
  const pick = jest.fn((): SurfaceHit | null => left)
  const edit = jest.fn()
  const select = jest.fn()
  const props = { draft, projection, ports: resolve(draft), labels: true, unit: 'mm' as const, snapMm: 10, onSelectPort: select, pick }
  const view = render(<OrbitPorts {...props} edit={edit} />)
  const grip = screen.getByTestId('pe-port-' + id)
  const drag = () => {
    pointer(grip, 'pointerdown', 450)
    pointer(grip, 'pointermove', 400)
  }
  drag()
  fireEvent.keyDown(grip, { key: 'Escape' })
  pointer(grip, 'pointerup', 400)
  drag()
  pointer(grip, 'lostpointercapture', 400)
  pointer(grip, 'pointerup', 400)
  pick.mockReturnValue(null)
  drag()
  expect(screen.getByRole('status')).toHaveTextContent('Release here to cancel')
  pointer(grip, 'pointerup', 400)
  view.rerender(<OrbitPorts {...props} />)
  pick.mockReturnValue(left)
  drag()
  pointer(grip, 'pointerup', 400)
  expect(edit).not.toHaveBeenCalled()
  fireEvent.click(grip, { detail: 1 })
  expect(select).toHaveBeenCalledWith(id)
})

test('moving power from a cylinder cap to a wall keeps the electrical specs and follows its radius', () => {
  const { draft, id } = connectAt(starterCylinder(blankDraft()), services[3], { point: [0, 0, 609.6], normal: [0, 0, 1] })
  const changed = updateConnector(draft, id, { flow: 1250, voltage: 480, label: 'Panel feed', continuous: true })
  const moved = moveConnectorAt(changed, id, { point: [214, -214, 350], normal: [0.72, -0.69, 0] })
  const wide = setTypeValue(moved, moved.typeName, 'width', 1200)
  const c = resolve(wide)[0]!
  expect(c).toMatchObject({ id, voltage: 480, continuous: true, shape: 'none', label: 'Panel feed', flow: 1250 })
  expect(Math.hypot(c.position[0], c.position[1])).toBeCloseTo(600, 2)
  expect(c.direction[0]).toBeCloseTo(Math.SQRT1_2)
  expect(partTypeImportReport(sizedDefinition(wide)).problems).toEqual([])
})

test('same-face movement preserves custom roll and original formula and parameter drivers', () => {
  const { draft, id } = box()
  const custom = updateConnector(draft, id, { widthAxis: [0, 0, 1],
    position: [{ param: 'length', scale: 0.5 }, { formula: 'width / 4' }, { param: 'height', add: -50 }] })
  const moved = moveConnectorAt(custom, id, { ...side, point: [457.2, 170, 550] })
  expect(moved.definition.connectors[0]?.widthAxis).toEqual([0, 0, 1])
  expect(resolve(moved)[0]?.position).toEqual([457.2, expect.closeTo(170, 3), expect.closeTo(550, 3)])
  const resized = setTypeValue(setTypeValue(moved, moved.typeName, 'width', 1000), moved.typeName, 'height', 1000)
  expect(resolve(resized)[0]?.position).toEqual([457.2, expect.closeTo(267.6, 3), expect.closeTo(940.4, 3)])
})

test('existing connector row drags its own ID and opens details when clicked', () => {
  const { draft, id } = box()
  const drag = jest.fn()
  const inspect = jest.fn()
  const props = { draft, service: null, edit: jest.fn(), choose: jest.fn(), onConnectors: jest.fn(), onSelectPort: inspect, onPortDrag: drag, hasBody: true }
  const view = render(<QuickModel {...props} canEdit />)
  const row = screen.getByTestId('pe-move-' + id)
  const dataTransfer = { setData: jest.fn() }
  fireEvent.dragStart(row, { dataTransfer })
  expect(dataTransfer.setData).toHaveBeenCalledWith(PORT_DRAG_TYPE, id)
  expect(drag).toHaveBeenLastCalledWith(id)
  fireEvent.dragEnd(row)
  expect(drag).toHaveBeenLastCalledWith(null)
  fireEvent.click(row)
  expect(inspect).toHaveBeenCalledWith(id)
  view.rerender(<QuickModel {...props} canEdit={false} />)
  expect(row).toHaveAttribute('draggable', 'false')
})

test('coincident ports can each be reached even at the face resize grip', () => {
  const { draft } = box()
  const p = { label: 'Power', position: [0, 0, 0] as const }
  render(<OrbitPorts draft={draft} projection={projection} ports={[{ id: 'a', ...p }, { id: 'b', ...p }]}
    avoid={[{ x: 400, y: 300, halfWidth: 13 }]} labels unit="mm" snapMm={10} edit={jest.fn()} pick={() => null} />)
  const buttons = screen.getAllByRole('button')
  const positions = buttons.map(el => [el.style.left, el.style.top].join())
  expect(new Set(positions).size).toBe(2)
  expect(positions).not.toContain('400px,300px')
})
