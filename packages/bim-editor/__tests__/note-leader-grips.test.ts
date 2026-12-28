/** @jest-environment node */
import { leadersOf, type Vec2 } from '@permitzip/bim-kernel'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { annotationGrips, gripCommand } from '../src/editor/views-sheets/draft/grips'

const point = (x: number, y = 0) => ({ x, y })
const identity = (p: Vec2) => p

function movedTarget() {
  const log = twoLevels('moving leader')
  log.ok({ type: 'create_view', viewId: 'det', name: 'Detail', viewType: 'detail', props: { scale: 8 } })
  log.ok({ type: 'add_drawing_item', itemId: 'line', ownerId: 'det', shape: 'line', points: [point(0), point(1200)] })
  log.ok({ type: 'create_text_note', itemId: 'note', ownerId: 'det', at: point(1500, 600), width: 28, paragraphs: [{ runs: [{ text: 'DUCT' }] }],
    leaders: [{ to: point(1200), ref: { elementId: 'line', anchor: 'end' }, route: 'auto' }] })
  log.ok({ type: 'update_drawing_item', itemId: 'line', points: [point(0, 300), point(1200, 300)] })
  const model = log.head
  const view = model.elements['det']
  const item = model.elements['note']
  if (item?.kind !== 'drawing_item' || view?.kind !== 'view') throw new Error('missing note or detail')
  const grips = annotationGrips(model, view, item, identity)
  const tip = grips.find(g => g.kind === 'leader-tip')
  const bend = grips.find(g => g.kind === 'leader-elbow')
  if (!tip || !bend) throw new Error('missing note grips')
  return { log, input: { model, view, item, toPaper: identity, toStored: identity }, tip, bend }
}

it('shows the moved endpoint and retargets the leader only on an explicit snap', () => {
  const { log, input, tip } = movedTarget()
  expect(tip.at).toEqual(point(1200, 300))
  expect(tip.follows).toBe(true)
  const drag = { ...input, grip: tip, to: point(0, 300) }
  expect(gripCommand({ ...drag, snap: null })).toMatch(/snap point/)
  const ref = { elementId: 'line', anchor: 'start' } as const
  const cmd = gripCommand({ ...drag, snap: { at: drag.to, ref, label: 'start' } })
  if (!cmd || typeof cmd === 'string' || cmd.type !== 'move_text_note') throw new Error('expected a leader move')
  log.ok({ ...cmd })
  const item = log.head.elements['note']
  if (item?.kind !== 'drawing_item') throw new Error('missing note')
  expect(leadersOf(item.note)[0]).toMatchObject({ ref, route: 'auto', to: drag.to })
})

it('dragging a bend disables automatic routing but keeps the moving target', () => {
  const { log, input, bend } = movedTarget()
  const to = point(1400, 450)
  const cmd = gripCommand({ ...input, grip: bend, to, snap: null })
  if (!cmd || typeof cmd === 'string' || cmd.type !== 'move_text_note') throw new Error('expected a leader move')
  log.ok({ ...cmd })
  const item = log.head.elements['note']
  if (item?.kind !== 'drawing_item') throw new Error('missing note')
  const leader = leadersOf(item.note)[0]
  expect(leader?.route).toBeUndefined()
  expect(leader).toMatchObject({ elbow: to, ref: { elementId: 'line', anchor: 'end' }, to: point(1200, 300) })
})
