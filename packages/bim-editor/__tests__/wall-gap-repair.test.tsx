import { fireEvent, render, screen } from '@testing-library/react'
import { asElementId, asRevision, DEFAULT_SETTINGS, type BimElement, type Level, type ModelState, type ViewOnPaper, type Wall } from '@permitzip/bim-kernel'
import { WallsRoomTool } from '../src/editor/spaces/walls-room-tool'

const make = (id: string) => ({ id: asElementId(id), version: 1, authoredRev: {} })
const level: Level = { ...make('L1'), kind: 'level', name: 'Level 1', elevationMm: 0 }
const wall = (id: string, x1: number, y1: number, x2: number, y2: number): Wall => ({
  ...make(id), kind: 'wall', start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 200, height: 3000,
  wallType: 'Partition', partition: { level: level.name, zone: 'A', discipline: 'architecture' },
})
const modelWith = (ambiguous = false): ModelState => {
  const walls: BimElement[] = [
    level,
    wall('south', 0, 0, 6000, 0),
    wall('east', 6000, 0, 6000, ambiguous ? 4000 : 3750),
    wall('west', 0, 4000, 0, 0),
    wall('north', 6000, 4000, ambiguous ? 3125 : 0, 4000),
  ]
  if (ambiguous) walls.push(wall('north-west', 2875, 4000, 0, 4000))
  return { modelId: 'wall-gap-review-test', elements: Object.fromEntries(walls.map((el) => [el.id, el])), revision: asRevision(0), connections: [], settings: DEFAULT_SETTINGS }
}

const paper = { min: { x: 0, y: 0 }, max: { x: 600, y: 400 } }
const view = {
  paperRect: paper,
  frame: { center: { x: 300, y: 200 }, size: { x: 600, y: 400 }, modelCenter: { x: 3000, y: 2000 }, scale: 10 },
  mapping: { toModel: () => ({ x: 3500, y: 2100, z: 0 }) },
} as unknown as ViewOnPaper
const pick = () => fireEvent(screen.getByTestId('walls-room-hit'), new MouseEvent('pointerdown', { bubbles: true, button: 0 }))

function open(model: ModelState) {
  const submit = jest.fn(() => null)
  const hint = jest.fn()
  const onDrawn = jest.fn()
  const onCancel = jest.fn()
  const tool = (head: ModelState) => (
    <svg><WallsRoomTool model={head} levelId={level.id} view={view} z={0} paperPerPixel={1}
      toPaper={(p) => ({ x: p.x / 10, y: p.y / 10 })} paperOf={() => ({ x: 350, y: 210 })}
      submit={submit} hint={hint} onDrawn={onDrawn} onCancel={onCancel} /></svg>
  )
  const mounted = render(tool(model))
  return { ...mounted, tool, submit, hint, onDrawn }
}

it('highlights both wall ends and confirms a separate reversible move without placing a space', () => {
  const { submit, onDrawn } = open(modelWith())
  pick()
  expect(submit).not.toHaveBeenCalled()
  expect(screen.getByTestId('wall-gap-repair-geometry').getAttribute('data-moving-wall')).toBe('east')
  expect(screen.getByTestId('wall-gap-repair-geometry').getAttribute('data-target-wall')).toBe('north')
  expect(screen.getByText('Changes wall east.')).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: 'Apply wall extension' }))
  expect(submit).toHaveBeenCalledWith({ type: 'move_line_end', elementId: 'east', end: 'end', to: { x: 6000, y: 4000 } }, 'Extend wall to close room gap')
  expect(onDrawn).not.toHaveBeenCalled()
})

it('cancels without writing and disables an already reviewed extension when the model changes', () => {
  const model = modelWith()
  const { submit, rerender, tool } = open(model)
  pick()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.queryByTestId('wall-gap-repair-review')).toBeNull()
  pick()
  rerender(tool({ ...model, revision: asRevision(1) }))
  expect(screen.queryByTestId('wall-gap-repair-geometry')).toBeNull()
  const apply = screen.getByRole('button', { name: 'Apply wall extension' }) as HTMLButtonElement
  expect(apply.disabled).toBe(true)
  fireEvent.click(apply)
  expect(submit).not.toHaveBeenCalled()
})

it('does not present an Apply action for a gap with two valid directions', () => {
  const { submit, hint } = open(modelWith(true))
  pick()
  expect(screen.queryByTestId('wall-gap-repair-review')).toBeNull()
  expect(hint).toHaveBeenLastCalledWith(expect.stringMatching(/More than one/))
  expect(submit).not.toHaveBeenCalled()
})

it('a click inside a wall says so and places nothing', () => {
  const model = modelWith()
  const closed = [level, wall('south', 0, 0, 6000, 0), wall('east', 6000, 0, 6000, 4000), wall('north', 6000, 4000, 0, 4000), wall('west', 0, 4000, 0, 0)]
  const across = wall('across', 3500, 0, 3500, 4000)
  const elements = (walls: readonly BimElement[]) => Object.fromEntries(walls.map((el) => [el.id, el]))
  const { submit, hint, rerender, tool } = open({ ...model, elements: elements([...closed, across]) })
  pick()
  expect(hint).toHaveBeenLastCalledWith('That point is inside wall across. Click inside the room, clear of its walls')
  expect(screen.queryByTestId('wall-gap-repair-review')).toBeNull()
  expect(submit).not.toHaveBeenCalled()
  rerender(tool({ ...model, elements: elements(closed) }))
  pick()
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type: 'place_space_in_walls' }), 'Room from walls')
})
