/** A member's building is worked out while the page answers, then drawn once as it stands by then. */
import * as kernel from '@permitzip/bim-kernel'
import { ModelSession } from '../src/editor/model-session'

const at = (revision: number): kernel.ModelState => ({ modelId: 'hall', revision: kernel.asRevision(revision), elements: {}, connections: [], settings: kernel.DEFAULT_SETTINGS })
const turn = () => new Promise((resolve) => { setTimeout(resolve) })

function connected() {
  const ready: (() => void)[] = []
  const viewer = { shapesAhead: jest.fn((_model: kernel.ModelState) => new Promise<void>((resolve) => { ready.push(resolve) })), setAuthored: jest.fn() }
  let hear: { onView(view: kernel.ModelState): void } | null = null
  let latest = at(0)
  class SyncClient {
    constructor(...given: object[]) { hear = given.find((one): one is NonNullable<typeof hear> => 'onView' in one) ?? null }
    confirmedModel() { return latest }
    pendingCount() { return 0 }
    currentInterest() {}
    committed() {}
    dispose() {}
  }
  const sync = { SyncClient, SessionMeter: class {}, sessionLabelFromPage: () => 'test' }
  const events = { onModel: jest.fn(), onPhase: jest.fn(), onUndoState: jest.fn() }
  const session = Object.assign(new ModelSession(document.createElement('div'), { kind: 'human', id: 'p1', name: 'Editor' }, events as unknown as ConstructorParameters<typeof ModelSession>[2], async () => null), {
    kernel, viewer, openSocket: async () => {}, askStarterLevel: jest.fn(),
  }) as unknown as { client: object | null; connect(sync: object, authority: object): void; closeLine(): void; redrawShaped(): Promise<void>; set2dDrawingActive(active: boolean): void }
  session.connect(sync, { url: 'ws://127.0.0.1/sync', modelId: 'hall' })
  return {
    session, viewer, events,
    comes: (revision: number) => { latest = at(revision); hear?.onView(latest) },
    worked: async () => { ready.shift()?.(); await turn() },
    drawn: () => viewer.setAuthored.mock.calls.map(([model]) => Number((model as kernel.ModelState).revision)),
  }
}

let opened: ReturnType<typeof connected>
beforeEach(() => { opened = connected() })
afterEach(() => opened.session.closeLine())

it('draws nothing until the shapes are ready, then once, with the edit that came meanwhile', async () => {
  const { comes, worked, drawn, events, viewer } = opened
  comes(1)
  comes(2)
  await turn()
  expect(drawn()).toEqual([])
  expect(events.onModel).not.toHaveBeenCalled()
  await worked()
  expect(drawn()).toEqual([])
  await worked()
  expect(viewer.shapesAhead.mock.calls.map(([model]) => Number(model.revision))).toEqual([1, 2])
  expect(drawn()).toEqual([2])
  expect(events.onModel).toHaveBeenCalledTimes(1)
})

it('draws every later edit at once', async () => {
  const { comes, worked, drawn, viewer } = opened
  comes(1)
  await worked()
  comes(2)
  expect(drawn()).toEqual([1, 2])
  expect(viewer.shapesAhead).toHaveBeenCalledTimes(1)
})

it('shows a sheet at once, which needs none of these shapes', () => {
  const { session, comes, events, viewer } = opened
  session.set2dDrawingActive(true)
  comes(1)
  expect(events.onModel).toHaveBeenCalledTimes(1)
  expect(viewer.shapesAhead).not.toHaveBeenCalled()
})

it('still draws when the work ahead fails', async () => {
  const { comes, drawn, viewer } = opened
  const said = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  viewer.shapesAhead.mockRejectedValueOnce(new Error('no'))
  comes(1)
  await turn()
  expect(drawn()).toEqual([1])
  expect(said).toHaveBeenCalled()
  said.mockRestore()
})

it('draws nothing for a model left meanwhile', async () => {
  const { session, comes, worked, drawn, events } = opened
  comes(1)
  session.closeLine()
  await worked()
  expect(drawn()).toEqual([])
  expect(events.onModel).not.toHaveBeenCalled()
})

it('stops queued shape work as soon as the client is closed', async () => {
  const { session, comes, worked, drawn, viewer } = opened
  comes(1)
  comes(2)
  session.closeLine()
  await worked()
  expect(viewer.shapesAhead).toHaveBeenCalledTimes(1)
  expect(drawn()).toEqual([])
})

it('shows the latest model immediately if a sheet opens while the shapes are being prepared', async () => {
  const { session, comes, worked, drawn, viewer, events } = opened
  comes(1)
  comes(2)
  session.set2dDrawingActive(true)
  expect(events.onModel).toHaveBeenCalledTimes(1)
  expect(drawn()).toEqual([])
  await worked()
  expect(events.onModel).toHaveBeenCalledTimes(1)
  expect(viewer.shapesAhead).toHaveBeenCalledTimes(1)
  session.set2dDrawingActive(false)
  expect(drawn()).toEqual([2])
})

it('tells a sheet opened meanwhile that shapes have come, without drawing the building under it', async () => {
  const { session, comes, worked, drawn, events } = opened
  comes(1)
  await worked()
  void session.redrawShaped()
  session.set2dDrawingActive(true)
  await worked()
  expect(events.onModel).toHaveBeenCalledTimes(2)
  expect(drawn()).toEqual([1])
})

it('draws once when an edit comes while new shapes are worked out', async () => {
  const { session, comes, worked, drawn } = opened
  comes(1)
  await worked()
  void session.redrawShaped()
  comes(2)
  await worked()
  expect(drawn()).toEqual([1, 2])
})
