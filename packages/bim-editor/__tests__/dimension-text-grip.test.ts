/** @jest-environment node */
/** Dragging a dimension's text moves only that text, and its pick box is where the kernel prints it. */
import type { DimSpec, DrawingItem, ModelState, Vec2 } from '@permitzip/bim-kernel'
import { annotationBox } from '../src/editor/views-sheets/annotation-tools'
import { annotationGrips, gripCommand } from '../src/editor/views-sheets/draft/grips'

const model = { elements: {} } as unknown as ModelState
const same = (p: Vec2) => p
const item = (dim: DimSpec, points: Vec2[]): DrawingItem => ({ id: 'd', ownerId: 'v', kind: 'drawing_item', shape: 'dimension', points, dim, version: 0, authoredRev: {} }) as unknown as DrawingItem
const textGrips = (it: DrawingItem) => annotationGrips(model, null, it, same).filter((g) => g.kind === 'dim-text')
const drag = (it: DrawingItem, index: number, by: Vec2): DrawingItem => {
  const grip = textGrips(it)[index]!
  const cmd = gripCommand({ model, view: null, item: it, grip, to: { x: grip.at.x + by.x, y: grip.at.y + by.y }, snap: null, toPaper: same, toStored: same })
  if (!cmd || typeof cmd === 'string' || cmd.type !== 'update_drawing_item' || !cmd.dim) throw new Error('no edit')
  return { ...it, dim: cmd.dim }
}

it('drags a text where the pointer goes, from wherever it already is', () => {
  const it0 = item({ kind: 'linear', offsetMm: -10 }, [{ x: 0, y: 0 }, { x: 80, y: 0 }])
  const start = textGrips(it0)[0]!.at
  const once = drag(it0, 0, { x: 12, y: -5 })
  expect(once.dim?.textMoves).toEqual([{ along: 12, off: 5 }])
  const twice = drag(once, 0, { x: -30, y: 2 })
  const end = textGrips(twice)[0]!.at
  expect(end.x - start.x).toBeCloseTo(-18, 6)
  expect(end.y - start.y).toBeCloseTo(-3, 6)
  expect(twice.dim).toMatchObject({ kind: 'linear', offsetMm: -10 })
})

it('moves one measurement of a chain and leaves the others where they print', () => {
  const chain = item({ kind: 'linear', chain: 'continuous', offsetMm: -10 }, [0, 30, 60, 90].map((x) => ({ x, y: 0 })))
  const before = textGrips(chain).map((g) => g.at)
  const moved = drag(chain, 1, { x: 0, y: -6 })
  expect(moved.dim?.textMoves).toEqual([null, { along: 0, off: 6 }, null])
  expect(textGrips(moved).map((g, i) => [g.at.x - before[i]!.x, g.at.y - before[i]!.y])).toEqual([[0, 0], [0, -6], [0, 0]])
})

it('picks a dimension by its line and its text, wherever the text has gone', () => {
  const points = [{ x: 0, y: 0 }, { x: 80, y: 0 }]
  const box = (dim: DimSpec) => annotationBox(model, null, item(dim, points), same)!
  const plain = box({ kind: 'linear', offsetMm: -10 })
  expect(plain.x).toBeCloseTo(-2, 6)
  expect(plain.x + plain.w).toBeCloseTo(82, 6)
  expect(plain.y + plain.h).toBeCloseTo(-8, 6)
  const past = box({ kind: 'linear', offsetMm: -10, textMoves: [{ along: 70 }] })
  expect(past.x + past.w).toBeGreaterThan(110)
  // The whole string of a chain, not only its first length.
  const chain = annotationBox(model, null, item({ kind: 'linear', chain: 'continuous', offsetMm: -10 }, [0, 30, 60, 90].map((x) => ({ x, y: 0 }))), same)!
  expect(chain.x + chain.w).toBeCloseTo(92, 6)
})

it("offers no text grip on a spot, whose text moves with its second point", () => {
  expect(textGrips(item({ kind: 'spot_elevation', offsetMm: 0 }, [{ x: 0, y: 0 }, { x: 10, y: -10 }]))).toEqual([])
})
