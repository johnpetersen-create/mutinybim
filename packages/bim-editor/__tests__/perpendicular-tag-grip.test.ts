/** @jest-environment node */
import {
  asRevision,
  DEFAULT_SETTINGS,
  drawTag,
  paperMapping,
  planCommit,
  perpendicularTagMove,
  snapPointToPartRim,
  withUpgradePolicy,
  type Changeset,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type Primitive,
  type Vec2,
} from '@permitzip/bim-kernel'
import { annotationGrips } from '../src/editor/views-sheets/draft/grips'
import { tagMoveCommand } from '../src/editor/views-sheets/tag-elbow/tag-elbow-commands'

const type: PartTypeDefinition = {
  familyName: 'Cabinet', typeName: '600 × 400', category: 'electrical_equipment',
  typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: 'box', center: [0, 200, 400], size: [600, 400, 800] }],
  symbol: [{ kind: 'rect', center: [0, 200], size: [600, 400] }, { kind: 'line', from: [-300, 0], to: [300, 400] }],
  tagFields: ['mark'], source: { kind: 'builtin', libraryVersion: 'test' },
}

function fixture(rotationDeg = 0, anchorPoint?: Vec2, partType = type, mark = 'A') {
  let model: ModelState = { modelId: 'tag', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const history: Changeset[] = []
  function commit(command: Command) {
    const result = withUpgradePolicy(() => true, () => planCommit(model, history, {
      idempotencyKey: `grip-${history.length}`, baseRevision: model.revision,
      actor: { id: 'tester', name: 'Tester', kind: 'human' }, command,
    }, () => '2026-12-03T00:00:00.000Z'))
    if (!result.ok) throw new Error(result.error.message)
    model = result.model
    history.push(result.changeset)
    return result.changeset.revision
  }
  commit({ type: 'create_level', levelId: 'level', name: 'Level 1', elevationMm: 0 })
  commit({ type: 'create_view', viewId: 'plan', name: 'Plan', viewType: 'floor_plan', props: { level: 'Level 1', scale: 50 } })
  commit({ type: 'place_part', partId: 'part', typeId: 'cabinet', partType, levelId: 'level', position: { x: 0, y: 0 }, rotationDeg, mark })
  commit({
    type: 'add_drawing_item', itemId: 'tag', ownerId: 'plan', shape: 'tag', points: [{ x: 800, y: 700 }],
    tag: { elementId: 'part', template: 'mark', mask: true, leader: true, elbow: anchorPoint ? { x: 500, y: 700 } : 'auto', anchorPoint },
  })
  function read() {
    const { plan, tag } = model.elements
    if (plan?.kind !== 'view' || tag?.kind !== 'drawing_item') throw new Error('missing tag or plan')
    return { model, view: plan, item: tag }
  }
  function drag(to: Vec2, shift: boolean) {
    const { view, item } = read()
    return commit(tagMoveCommand(model, view, item, to, shift).command)
  }
  function lines() {
    const { view, item } = read()
    const prims: Primitive[] = []
    drawTag({ model, view, prims, ...paperMapping(view) }, item)
    return prims.filter(p => p.kind === 'line')
  }
  return { read, commit, drag, lines }
}

test('Shift on the tag head removes the elbow and the last 0.12 paper mm of slope in one undo', () => {
  const { read, drag, lines, commit } = fixture()
  const { model, view, item } = read()
  const revision = drag({ x: 1200, y: 206 }, true)
  expect(read().item.points).toEqual([{ x: 1200, y: 200 }])
  expect(read().item.tag).toEqual({ elementId: 'part', template: 'mark', mask: true, leader: true })
  expect(lines()).toEqual([expect.objectContaining({ a: expect.objectContaining({ y: -4 }), b: { x: 6, y: -4 } })])
  expect(annotationGrips(model, view, item, paperMapping(view).toPaper).find(g => g.kind === 'tag-head')?.label).toMatch(/Shift.*perpendicular/)
  commit({ type: 'undo', revision })
  expect(read().item.points).toEqual(item.points)
  expect(read().item.tag).toEqual(item.tag)
})

test('Shift leaves a normal drag when uppercase text crowds out the printed leader', () => {
  const { read, commit, drag, lines } = fixture(0, undefined, type, 'aaaaaa')
  commit({ type: 'set_print_capitals', capitals: false })
  const to = { x: 775, y: 206 }
  drag(to, true)
  expect(read().item.points).toEqual([{ x: 775, y: 200 }])
  expect(lines()).toHaveLength(1)
  commit({ type: 'create_text_style', styleId: 'caps', name: 'All capitals', textSizeMm: 2.4, uppercase: true, defaultFor: ['tag'] })
  // At 1:50 the wider text leaves less than 1.5 paper mm, so even the previous snap has no line.
  expect(lines()).toHaveLength(0)
  drag(to, true)
  expect(read().item.points).toEqual([to])
  drag({ x: 1200, y: 206 }, true)
  expect(read().item.points).toEqual([{ x: 1200, y: 200 }])
  expect(lines()).toHaveLength(1)
})

test('a free drag keeps the off-axis position and automatic bend', () => {
  const { read, drag } = fixture()
  const to = { x: 1200, y: 206 }
  drag(to, false)
  expect(read().item.points).toEqual([to])
  expect(read().item.tag?.elbow).toBe('auto')
})

test('the printed segment follows a turned face normal through the pinned dot', () => {
  const c = Math.cos(Math.PI / 6)
  const rotate = (x: number, y: number) => ({ x: c * x - 0.5 * y, y: 0.5 * x + c * y })
  const dot = rotate(300, 110)
  const { read, drag, lines } = fixture(30, dot)
  drag(rotate(1200, 140), true)
  expect(read().item.tag?.anchorPoint).toEqual(dot)
  expect(lines()).toHaveLength(1)
  const { a, b } = lines()[0]!
  expect(b.x).toBeCloseTo(dot.x / 50, 8)
  expect(b.y).toBeCloseTo(-dot.y / 50, 8)
  // Dot product with the face tangent on paper, where y grows down.
  // The drawing item stores its head to 0.001 model mm.
  expect(Math.abs((a.x - b.x) * -0.5 - (a.y - b.y) * c)).toBeLessThan(0.001 / 50)
})

test('a round symbol has no face, so Shift leaves the usual drag alone', () => {
  const { read, drag } = fixture(0, undefined, { ...type, symbol: [{ kind: 'circle', center: [0, 200], radius: 200 }] })
  const to = { x: 1200, y: 206 }
  drag(to, true)
  expect(read().item.points).toEqual([to])
  expect(read().item.tag?.elbow).toBe('auto')
})

test('Shift leaves a text-only symbol on the ordinary drag path', () => {
  const { read, drag } = fixture(0, undefined, { ...type, symbol: [{ kind: 'text', at: [0, 4], text: 'X', units: 'paper', heightMm: 2 }] })
  const to = { x: 1200, y: 206 }
  drag(to, true)
  expect(read().item.points).toEqual([to])
  expect(read().item.tag?.elbow).toBe('auto')
})

test('the category detail override controls the face, printed tip and attachment grip', () => {
  const { read, commit, drag, lines } = fixture(0, undefined, { ...type, symbol: [
    { kind: 'circle', center: [0, 200], radius: 200, detailLevels: ['medium'] },
    { kind: 'rect', center: [0, 200], size: [600, 400], detailLevels: ['fine'] },
  ] })
  commit({ type: 'set_view_properties', viewId: 'plan', props: { categoryOverrides: { electrical_equipment: { detailLevel: 'fine' } } } })
  drag({ x: 1200, y: 206 }, true)
  const { item, model, view } = read()
  expect(item.points).toEqual([{ x: 1200, y: 200 }])
  expect(lines()).toEqual([expect.objectContaining({ b: { x: 6, y: -4 } })])
  const part = model.elements.part
  if (part?.kind !== 'part') throw new Error('missing part')
  expect(snapPointToPartRim(model, view, part, { x: 1200, y: 200 })).toEqual({ x: 300, y: 200 })
})

test('a perpendicular drop overrides a disabled leader only on the moved tag', () => {
  const { read, drag, commit, lines } = fixture()
  commit({ type: 'create_tag_style', styleId: 'quiet', name: 'Quiet', lines: ['{mark}'], leader: false })
  commit({ type: 'update_drawing_item', itemId: 'tag', tag: { elementId: 'part', template: 'mark', styleId: 'quiet', leader: false } })
  const style = read().model.elements.quiet
  expect(lines()).toHaveLength(0)
  drag({ x: 6, y: -1200 }, true)
  expect(read().item.tag).toMatchObject({ styleId: 'quiet', leaderOverride: true })
  expect(read().model.elements.quiet).toEqual(style)
  expect(lines()).toEqual([expect.objectContaining({ a: expect.objectContaining({ x: 0 }), b: { x: 0, y: -0 } })])
})

test('do not promise a leader inside the part or when the text would hide it', () => {
  const { model, item } = fixture().read()
  expect(perpendicularTagMove(model, item, { x: 250, y: 200 })).toBeNull()
  expect(perpendicularTagMove(model, item, { x: 320, y: 200 })).toBeNull()
})
