/** The grips at a wall's ends, in the live plan and on a plan drawing: a click changes nothing, a drag still moves the end. */
import { fireEvent, render, screen } from '@testing-library/react'
import { buildViewScene, DEFAULT_SETTINGS, executeCommand, modelToPaperPoint, viewOnPaper, withUpgradePolicy, type Command, type ModelState, type Revision, type Vec2 } from '@permitzip/bim-kernel'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { WallEndGrips, wallEnds } from '../src/editor/architecture/WallEndGrips'
import type { ModelEditBridge } from '../src/editor/view-input/bridge'
import { ModelDrawingLayer } from '../src/editor/view-input/ModelDrawingLayer'

installFirstPartyAddOns()

/** Wall w1 from (0,0) to (5000,0), an end no snap grid point falls on, with w2 joined to it there; w3 stands alone. */
const model = ([
  { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 },
  { type: 'create_element', elementId: 'w1', kind: 'wall', levelId: 'L1', placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } }, size: { widthMm: 200, heightMm: 3000 } },
  { type: 'create_element', elementId: 'w2', kind: 'wall', levelId: 'L1', placement: { kind: 'line', start: { x: 5000, y: 0 }, end: { x: 5000, y: 4000 } }, size: { widthMm: 200, heightMm: 3000 } },
  { type: 'create_element', elementId: 'w3', kind: 'wall', levelId: 'L1', placement: { kind: 'line', start: { x: 0, y: 9000 }, end: { x: 5000, y: 9000 } }, size: { widthMm: 200, heightMm: 3000 } },
  { type: 'create_view', viewId: 'plan', viewType: 'floor_plan', name: 'Plan', props: { level: 'L1' } },
] as unknown as Command[]).reduce<ModelState>((m, command) => {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, command))
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`)
  return { ...r.model, revision: (m.revision + 1) as Revision }
}, { modelId: 'wall-grips', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS })

beforeAll(() => {
  // jsdom has no PointerEvent: without one, button and client position are dropped.
  if (!('PointerEvent' in window)) {
    class PointerEventShim extends MouseEvent {
      readonly pointerId: number
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init)
        this.pointerId = init.pointerId ?? 0
      }
    }
    Object.defineProperty(window, 'PointerEvent', { value: PointerEventShim, configurable: true })
  }
  Object.defineProperty(Element.prototype, 'setPointerCapture', { value: () => undefined, configurable: true })
})

type Submit = (command: Command, label: string) => string | null

/** Each place that draws the grips, and where on the screen a model point is there. */
const PLACES = {
  'the live plan': (submit: Submit, id: string) => {
    const toScreen = (p: Vec2) => ({ x: 100 + p.x / 10, y: 300 + p.y / 10 })
    const wall = wallEnds(model, id, 'L1')
    if (!wall) throw new Error('no wall')
    render(<WallEndGrips model={model} levelId="L1" wall={wall} toScreen={toScreen} pickPlanPointAt={(x, y) => ({ x: (x - 100) * 10, y: (y - 300) * 10 })} submit={submit} notify={() => undefined} />)
    return { testId: 'architecture-wall-end-grip', toScreen }
  },
  'a plan drawing': (submit: Submit, id: string) => {
    const plan = model.elements['plan']
    if (plan?.kind !== 'view') throw new Error('no view')
    const view = viewOnPaper(model, plan, buildViewScene(model, plan.id).frame, null)
    const bridge = { selectedIds: [id], canEdit: true, tool: 'select', hover: () => null, highlighted: () => null, hint: () => undefined, submit } as unknown as ModelEditBridge
    render(<svg><ModelDrawingLayer model={model} view={view} bridge={bridge} paperOf={(e) => ({ x: e.clientX, y: e.clientY })} paperMmPerPx={0.3} /></svg>)
    return { testId: 'drawing-wall-end-grip', toScreen: (p: Vec2) => modelToPaperPoint(view, { x: p.x, y: p.y, z: 0 }) }
  },
}

describe.each(Object.entries(PLACES))('a wall end grip in %s', (_, place) => {
  function setup(id = 'w1') {
    const submit = jest.fn<string | null, [Command, string]>(() => null)
    const { testId, toScreen } = place(submit, id)
    const grip = (end = 'end') => screen.getAllByTestId(testId).find((g) => g.getAttribute('data-end') === end) as Element
    const at = toScreen({ x: 5000, y: id === 'w3' ? 9000 : 0 })
    return { submit, grip, start: toScreen({ x: 0, y: id === 'w3' ? 9000 : 0 }), press: { clientX: at.x + 0.7, clientY: at.y + 0.4 }, to: toScreen({ x: 6100, y: 20 }) }
  }

  it.each([['joined', 'w1', false], ['joined', 'w1', true], ['free', 'w3', false], ['free', 'w3', true]])('changes nothing on a click off the centre of a %s end (%s, Alt %s)', (_end, id, altKey) => {
    const { submit, grip, press } = setup(id)
    fireEvent.pointerDown(grip(), { button: 0, altKey, ...press })
    // A browser reports a move at the same spot after a press.
    fireEvent.pointerMove(grip(), { altKey, ...press })
    fireEvent.pointerUp(grip(), { altKey, ...press })
    expect(submit).not.toHaveBeenCalled()
  })

  it.each([false, true])('moves the end on a drag (Alt %s)', (altKey) => {
    const { submit, grip, press, to } = setup()
    fireEvent.pointerDown(grip(), { button: 0, altKey, ...press })
    fireEvent.pointerMove(grip(), { altKey, clientX: to.x, clientY: to.y })
    fireEvent.pointerUp(grip(), { altKey, clientX: to.x, clientY: to.y })
    expect(submit.mock.calls).toEqual([[{ type: 'move_line_end', elementId: 'w1', end: 'end', to: { x: 6100, y: 0 }, ...(altKey ? { disjoin: true } : {}) }, expect.any(String)]])
  })

  it('changes nothing when dragged away and back to where it was pressed', () => {
    const { submit, grip, press, to } = setup()
    fireEvent.pointerDown(grip(), { button: 0, ...press })
    fireEvent.pointerMove(grip(), { clientX: to.x, clientY: to.y })
    fireEvent.pointerMove(grip(), press)
    fireEvent.pointerUp(grip(), press)
    expect(submit).not.toHaveBeenCalled()
  })

  it('moves the end to where the pointer is let go when no move was drawn first', () => {
    const { submit, grip, press, to } = setup()
    fireEvent.pointerDown(grip(), { button: 0, ...press })
    fireEvent.pointerUp(grip(), { clientX: to.x, clientY: to.y })
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ to: { x: 6100, y: 0 } }), expect.any(String))
  })

  it('leaves the other end alone when a second finger presses it and the first lets go', () => {
    const { submit, grip, start, press, to } = setup('w3')
    fireEvent.pointerDown(grip('start'), { button: 0, pointerId: 1, clientX: start.x, clientY: start.y })
    fireEvent.pointerMove(grip('start'), { pointerId: 1, clientX: to.x, clientY: to.y })
    fireEvent.pointerDown(grip('end'), { button: 0, pointerId: 2, ...press })
    fireEvent.pointerUp(grip('start'), { pointerId: 1, clientX: to.x, clientY: to.y })
    fireEvent.pointerUp(grip('end'), { pointerId: 2, ...press })
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ elementId: 'w3', end: 'start' }), expect.any(String))
  })

  it('ignores a different pointer moving or letting go over a held grip', () => {
    const { submit, grip, press, to } = setup()
    fireEvent.pointerDown(grip(), { button: 0, pointerId: 1, ...press })
    fireEvent.pointerMove(grip(), { pointerId: 2, altKey: true, clientX: to.x, clientY: to.y })
    fireEvent.pointerUp(grip(), { pointerId: 2, clientX: to.x, clientY: to.y })
    expect(submit).not.toHaveBeenCalled()
    fireEvent.pointerUp(grip(), { pointerId: 1, clientX: to.x, clientY: to.y })
    expect(submit.mock.calls).toEqual([[{ type: 'move_line_end', elementId: 'w1', end: 'end', to: { x: 6100, y: 0 } }, expect.any(String)]])
  })

  it.each(['pointerCancel', 'lostPointerCapture'] as const)('honours %s only for the pointer holding the grip', (stop) => {
    const { submit, grip, press, to } = setup()
    const release = { clientX: to.x, clientY: to.y }
    fireEvent.pointerDown(grip(), { button: 0, pointerId: 1, ...press })
    fireEvent.pointerMove(grip(), { pointerId: 1, ...release })
    fireEvent[stop](grip(), { pointerId: 1 })
    fireEvent.pointerUp(grip(), { pointerId: 1, ...release })
    expect(submit).not.toHaveBeenCalled()
    fireEvent.pointerDown(grip(), { button: 0, pointerId: 2, ...press })
    fireEvent[stop](grip(), { pointerId: 1 })
    fireEvent.pointerUp(grip(), { pointerId: 2, ...release })
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('saves what the drag last showed when Alt is let go before the pointer', () => {
    const { submit, grip, press, to } = setup()
    fireEvent.pointerDown(grip(), { button: 0, altKey: true, ...press })
    fireEvent.pointerMove(grip(), { altKey: true, clientX: to.x, clientY: to.y })
    fireEvent.pointerUp(grip(), { clientX: to.x, clientY: to.y })
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ to: { x: 6100, y: 0 }, disjoin: true }), expect.any(String))
  })
})
