/**
 * @jest-environment node
 *
 * A panel on an elevation draws a tall cabinet whose insertion is at the floor.
 * Tagging has to catch the pointer anywhere on that cabinet, and the leader
 * has to land on the cabinet, not a foot below it.
 */
import {
  DEFAULT_SETTINGS,
  elementBodyInView,
  planCommit,
  tagLeaderTarget,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type ViewElement,
} from '@permitzip/bim-kernel'
import { SERVER_FEATURES } from '@permitzip/bim-sync'
import { tagTargetAt } from '../src/editor/views-sheets/annotation-tools'
import { tagMoveCommand } from '../src/editor/views-sheets/tag-elbow/tag-elbow-commands'

const FT = 304.8
const IN = 25.4
const HEIGHT = 60 * IN
const WIDTH = 20 * IN
const LIFT = 300
const SCALE = 48

const PANEL: PartTypeDefinition = {
  familyName: 'Panelboard',
  typeName: '225A',
  category: 'electrical_equipment',
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: 'box', center: [0, (6 * IN) / 2, LIFT + HEIGHT / 2], size: [WIDTH, 6 * IN, HEIGHT] }],
  symbol: [{ kind: 'rect', center: [0, 0], size: [WIDTH, 6 * IN] }],
  tagFields: ['mark'],
  source: { kind: 'builtin', libraryVersion: 'test' },
}

let seq = 0
function apply(m: ModelState, command: Command): ModelState {
  seq += 1
  const d = planCommit(
    m,
    [],
    { idempotencyKey: `elev-tag-${seq}`, baseRevision: m.revision, actor: { id: 'avery', name: 'Avery', kind: 'human' }, command },
    () => '2026-12-03T00:00:00.000Z',
  )
  if (!d.ok) throw new Error(`${command.type} refused: ${d.error.message}`)
  return d.model
}

function model(mount?: 'on_side'): { model: ModelState; view: ViewElement; partId: string } {
  let m: ModelState = { modelId: 'elev-tag', revision: 0 as ModelState['revision'], elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  m = apply(m, { type: 'create_level', levelId: 'lvl-1', name: 'Level 1', elevationMm: 0 })
  m = apply(m, {
    type: 'place_part',
    partId: 'panel-1',
    typeId: 'type-panel',
    partType: PANEL,
    levelId: 'lvl-1',
    position: { x: 10 * FT, y: 0 },
    mark: 'MDP',
    ...(mount ? { mount } : {}),
  })
  m = apply(m, {
    type: 'create_view',
    viewId: 'v-elev',
    name: 'North Exterior Service Wall Elevation',
    viewType: 'elevation',
    props: {
      level: 'Level 1',
      scale: SCALE,
      section: { start: { x: 0, y: -5 * FT }, end: { x: 20 * FT, y: -5 * FT }, direction: 1, depthMm: 15 * FT },
    },
  })
  const view = m.elements['v-elev']
  if (view?.kind !== 'view') throw new Error('elevation missing')
  return { model: m, view, partId: 'panel-1' }
}

/** Paper millimetres at the view's scale, origin at the drawing origin. */
const toPaper = (p: { x: number; y: number }) => ({ x: p.x / SCALE, y: p.y / SCALE })

describe('tagging equipment on an elevation', () => {
  const { model: m, view, partId } = model()
  const midZ = LIFT + HEIGHT / 2
  const middle = toPaper({ x: 10 * FT, y: midZ })

  it('highlights a pointer in the middle of the cabinet, not only at the floor', () => {
    const hit = tagTargetAt(m, view, toPaper, middle, 8)
    expect(hit?.elementId).toBe(partId)
    const above = toPaper({ x: 10 * FT, y: LIFT + HEIGHT + 40 * SCALE })
    expect(tagTargetAt(m, view, toPaper, above, 8)).toBeNull()
  })

  it('still catches the bottom of the cabinet', () => {
    const bottom = toPaper({ x: 10 * FT, y: LIFT })
    expect(tagTargetAt(m, view, toPaper, bottom, 8)?.elementId).toBe(partId)
  })

  it('draws the leader to the cabinet edge facing the tag', () => {
    const outline = elementBodyInView(m, view, m.elements[partId] as BimElement)
    expect(outline?.some((p) => p.y > LIFT + HEIGHT - 1)).toBe(true)
    const rim = tagLeaderTarget(m, view, { elementId: partId, template: 'mark', leader: true }, { x: 10 * FT + 3000, y: midZ })
    expect(rim).not.toBeNull()
    expect(rim!.y).toBeGreaterThan(LIFT)
    expect(rim!.x).toBeCloseTo(10 * FT + WIDTH / 2, 0)
  })
})

describe('a part stood on its side', () => {
  const { model: m, view, partId } = model('on_side')
  // on_side swaps the tall axis into the plan, so the elevation body is the short face, left of the insertion.
  const middle = toPaper({ x: 10 * FT - LIFT - HEIGHT / 2, y: 0 })

  it('highlights the stood-up body, and the leader meets that body', () => {
    expect(tagTargetAt(m, view, toPaper, middle, 8)?.elementId).toBe(partId)
    const rim = tagLeaderTarget(m, view, { elementId: partId, template: 'mark', leader: true }, { x: 10 * FT + 3000, y: LIFT + HEIGHT / 2 })
    expect(rim).not.toBeNull()
    expect(rim!.x).toBeCloseTo(10 * FT - LIFT, 0)
    expect(Math.abs(rim!.y)).toBeLessThanOrEqual(WIDTH / 2 + 1)
  })
})

describe('dragging the tag of an upper-level wall on an elevation', () => {
  let m = apply(model().model, { type: 'create_level', levelId: 'lvl-2', name: 'Level 2', elevationMm: 12 * FT })
  // Drawn walls need a model server that takes them.
  m = withUpgradePolicy((f) => (SERVER_FEATURES as readonly string[]).includes(f), () => apply(m, { type: 'create_element', elementId: 'upper', kind: 'wall', levelId: 'lvl-2', placement: { kind: 'line', start: { x: 2 * FT, y: 0 }, end: { x: 18 * FT, y: 0 } }, size: { heightMm: 10 * FT, thicknessMm: 200 } }))
  m = apply(m, { type: 'add_drawing_item', itemId: 'tag', ownerId: 'v-elev', shape: 'tag', points: [{ x: 10 * FT, y: 17 * FT }], tag: { elementId: 'upper', template: 'mark', leader: false } })
  const view = m.elements['v-elev']
  const item = m.elements['tag']
  if (view?.kind !== 'view' || item?.kind !== 'drawing_item') throw new Error('fixture missing')
  const drop = (x: number, y: number) => tagMoveCommand(m, view, item, { x: x * FT, y: y * FT })

  it('only moves while the head stays on the wall', () => {
    expect(drop(5, 20)).toEqual({ command: { type: 'update_drawing_item', itemId: 'tag', points: [{ x: 5 * FT, y: 20 * FT }] }, label: 'move the tag' })
  })

  it('adds a leader when the head leaves the wall, even to project zero under it, where its leader used to end', () => {
    expect(drop(24, 17).command).toMatchObject({ tag: { leader: true, elbow: 'auto' } })
    expect(drop(10, 0).command).toMatchObject({ tag: { leader: true, elbow: 'auto' } })
  })
})
