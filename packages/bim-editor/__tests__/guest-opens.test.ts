/**
 * How a guest's page gets from the building's copy to its first picture: the
 * shapes are worked out while the page still answers, and only of what the view
 * they start in shows.
 */
import { elementsOfKind, type ModelState, type ViewElement } from '@permitzip/bim-kernel'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { GuestSession } from '../src/editor/walk/guest-session'

interface Events { onModel(model: ModelState, startViewId: string | null): void }
const mockLine: { events: Events | null } = { events: null }
const mockSaid: (readonly [string, unknown])[] = []
const mockAhead: { done: (() => void)[]; cancelled?: () => boolean; reject?: () => void; failDraw?: boolean } = { done: [] }

jest.mock('@permitzip/bim-sync/guest-client', () => ({
  GuestClient: class {
    constructor(_send: unknown, events: Events) { mockLine.events = events }
    connected() {}
    disconnected() {}
    dispose() {}
  },
}))
jest.mock('../src/contracts/building-model/add-ons', () => ({ loadAddOns: async () => undefined }))
jest.mock('../src/contracts/bim/part-geometry', () => ({ initPartGeometry: async () => undefined }))
jest.mock('@permitzip/bim-viewer-3d', () => ({
  atmosphereStateFromView: () => ({}),
  kernelToScene: () => [0, 0, 0],
  liveView: (_model: unknown, view: ViewElement) => ({ levels: new Set([view.props?.level]), floorMm: 0 }),
  ModelViewer3D: class {
    constructor() {
      return new Proxy(this, {
        get: (_target, name) => (name === 'then' ? undefined : (...given: unknown[]) => {
          mockSaid.push([String(name), given[0]])
          if (name === 'setAuthored' && mockAhead.failDraw) throw new Error('draw failed')
          if (name !== 'shapesAhead') return undefined
          mockAhead.cancelled = given[1] as () => boolean
          return new Promise<void>((done, reject) => {
            mockAhead.done.push(done)
            mockAhead.reject = () => reject(new Error('preparation failed'))
          })
        }),
      })
    }
  },
}))

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((done) => { setTimeout(done) }) }
const names = () => mockSaid.map(([name]) => name)
const drawn = () => mockSaid.filter(([name]) => name === 'setAuthored').map(([, model]) => model)

/** A building with a 3D view of each level, and an edit to it. */
function building() {
  const m = twoLevels('guest-opens')
  const levels = elementsOfKind(m.head.elements, 'level')
  const view = (id: string, level: string) => ({ id, kind: 'view', version: 1, authoredRev: {}, name: id, viewType: 'three_d', cropMin: { x: 0, y: 0 }, cropMax: { x: 1, y: 1 }, props: { level, cropBox3d: { center: { x: 0, y: 0, z: 0 }, halfSize: { x: 1, y: 1, z: 1 }, rotationDeg: 0 }, camera3d: { eye: { x: 0, y: 0, z: 0 }, target: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 50, orthoHeightMm: 1 } } })
  const views = levels.map(({ name }, i) => view(`start-${i}`, name))
  const model = { ...m.head, elements: { ...m.head.elements, ...Object.fromEntries(views.map((one) => [one.id, one])) } } as unknown as ModelState
  return { model, edited: { ...model, revision: model.revision + 1 } as ModelState, levels: levels.map(({ name }) => name) }
}

let session: GuestSession
beforeEach(async () => {
  mockSaid.length = mockAhead.done.length = 0
  mockAhead.failDraw = false
  Object.assign(globalThis, { WebSocket: Object.assign(class { addEventListener() {} close() {} }, { OPEN: 1 }) })
  session = new GuestSession(document.createElement('div'), { url: 'wss://bim.example', protocols: [], closedCode: 4000 }, () => undefined)
  await settle()
})
afterEach(() => { session.dispose() })

it('works out the shapes of the level they start on before it draws, and then draws the newest there is', async () => {
  const { model, edited, levels } = building()
  mockLine.events?.onModel(model, 'start-1')
  await settle()
  expect(names()).toEqual(['setPaused', 'setAuthoredLevels', 'shapesAhead'])
  expect(mockSaid[1]?.[1]).toEqual(new Set([levels[1]]))
  // Somebody edits the building meanwhile. It is drawn once, with that in it.
  mockLine.events?.onModel(edited, 'start-1')
  await settle()
  expect(drawn()).toEqual([])
  mockAhead.done[0]?.()
  await settle()
  expect(drawn()).toEqual([edited])
  expect(session.snapshot().ready).toBe(true)
  expect(names()).toContain('setCamera3d')
  // From then on an edit is drawn at once, and nobody is moved.
  mockSaid.length = 0
  mockLine.events?.onModel(model, 'start-1')
  expect(names()).toEqual(['setAuthored'])
})

it('puts them in the view the host chose while the shapes were being worked out', async () => {
  const { model, levels } = building()
  mockLine.events?.onModel(model, 'start-0')
  await settle()
  expect(mockAhead.cancelled?.()).toBe(false)
  mockLine.events?.onModel(model, 'start-1')
  expect(mockAhead.cancelled?.()).toBe(true)
  mockAhead.done[0]?.()
  await settle()
  expect(drawn()).toEqual([])
  expect(mockSaid.filter(([name]) => name === 'setAuthoredLevels').at(-1)?.[1]).toEqual(new Set([levels[1]]))
  mockAhead.done[1]?.()
  await settle()
  expect(drawn()).toHaveLength(1)
  expect(names()).toContain('setCamera3d')
  expect(session.snapshot().ready).toBe(true)
})

it('still draws the latest copy without a start view if shape preparation fails', async () => {
  const { model, edited } = building()
  const said = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  try {
    mockLine.events?.onModel(model, null)
    await settle()
    mockAhead.reject?.()
    mockLine.events?.onModel(edited, null)
    await settle()
    expect(drawn()).toEqual([edited])
    expect(session.snapshot()).toMatchObject({ ready: true, problem: null })
  } finally {
    said.mockRestore()
  }
})

it('retries a failed first draw on the next copy even without a start view', async () => {
  const { model, edited } = building()
  const said = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  try {
    mockAhead.failDraw = true
    mockLine.events?.onModel(model, null)
    await settle()
    mockAhead.done[0]?.()
    await settle()
    expect(session.snapshot().ready).toBe(false)
    expect(session.snapshot().problem).toBeTruthy()
    mockAhead.failDraw = false
    mockLine.events?.onModel(edited, null)
    await settle()
    mockAhead.done[1]?.()
    await settle()
    expect(drawn().at(-1)).toBe(edited)
    expect(session.snapshot()).toMatchObject({ ready: true, problem: null })
  } finally {
    said.mockRestore()
  }
})
