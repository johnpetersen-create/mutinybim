/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, planCommit, withUpgradePolicy, canonicalJson, applyChangeset, commandSchema, partToWorld, type BimElement, type ModelState, type Changeset } from '@permitzip/bim-kernel'
import { installFirstPartyAddOns } from '../../bim-first-party/src/index'
import { SHOWCASE_HOLLOW_METAL, showcaseHollowMetalSheet } from '../../bim-first-party/src/seed/showcase-hollow-metal'
import { HOLLOW_METAL_DEFAULT, HOLLOW_METAL_WALL_RULE, hollowMetalDetail, hollowMetalOpeningType, hollowMetalWallChange, readHollowMetal } from '@permitzip/bim-pack-architecture'
import { pinWalkWallPull } from '../src/editor/wall-change-revision'
import { serverProtocol } from '@permitzip/bim-sync'
import { DEFAULT_LINT_CONFIG, LintEngine } from '@permitzip/bim-lint'

test('a wall pull cannot leave a late authority frame stale; one retry undo preserves its placement', () => {
  installFirstPartyAddOns()
  const a = { id: 'qa-a', name: 'A', kind: 'human' as const }
  const b = { id: 'qa-b', name: 'B', kind: 'human' as const }
  const copyGeneration = '79712bc6-647e-480b-806a-2a4aeab5abb1'
  let seq = 0
  const now = () => '2026-12-27T00:00:00Z'
  const decide = (m: ModelState, raw: unknown, actor = a, base = m.revision, since: Changeset[] = [], history: Changeset[] = since) =>
    withUpgradePolicy(() => true, () => planCommit(m, since, { actor, baseRevision: base, idempotencyKey: 'qa-' + ++seq, command: commandSchema.parse(raw) }, now, history, { copyGeneration }))
  const commit = (m: ModelState, raw: unknown) => {
    const r = decide(m, raw)
    if (!r.ok) throw Error(r.error.message)
    expect(canonicalJson(applyChangeset(m, r.changeset))).toBe(canonicalJson(r.model))
    return r.model
  }
  let m: ModelState = { modelId: 'g460-race', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  m = commit(m, { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 })
  const opening = { ...HOLLOW_METAL_DEFAULT, wall: { ...HOLLOW_METAL_DEFAULT.wall, thicknessMm: 124 } }
  for (const c of showcaseHollowMetalSheet(opening)) m = commit(m, c)
  const id = SHOWCASE_HOLLOW_METAL.wall, before = m, existing = before.elements[SHOWCASE_HOLLOW_METAL.opening.partId]
  if (existing?.kind !== 'part') throw Error('Missing original frame')
  const stale = hollowMetalWallChange(before, id, 190)
  if (!stale.ok) throw Error(stale.problems.join(' '))
  expect(stale.frames).toHaveLength(1)
  const detail = hollowMetalDetail({ ...opening, mark: 'HM-2' })
  if (!detail.ok) throw Error(detail.problems.join(' '))
  const late = decide(before, { type: 'place_part', partId: 'second-frame', typeId: 'second-frame-type', partType: hollowMetalOpeningType(detail.detail), levelId: 'L1',
    position: { x: existing.position.x + 1100, y: existing.position.y }, rotationDeg: existing.rotationDeg, mark: 'HM-2' }, b)
  if (!late.ok) throw Error(late.error.message)
  const changed = late.model
  const replay = hollowMetalWallChange(changed, id, 190)
  if (!replay.ok) throw Error(replay.problems.join(' '))
  expect(replay.frames).toHaveLength(2)
  const lint = (model: ModelState) => {
    const engine = new LintEngine()
    engine.build(model)
    return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: [HOLLOW_METAL_WALL_RULE] }).map(x => x.elementIds)
  }
  const width = (model: ModelState) => {
    const el = model.elements[id]
    if (el?.kind !== 'wall') throw Error('Missing wall')
    return el.thickness
  }
  const frame = (model: ModelState, partId: string) => {
    const p = model.elements[partId]
    const t = p?.kind === 'part' ? model.elements[p.typeId] : undefined
    if (p?.kind !== 'part' || t?.kind !== 'part_type') throw Error('Missing frame')
    const read = readHollowMetal(t.definition)
    if (!read.ok) throw Error(read.problems.join(' '))
    return { size: read.detail.opening.wall.thicknessMm, throat: partToWorld(p, { x: 0, y: read.detail.size.wallY }) }
  }
  // Negative control: the old unpinned request is accepted and leaves the new frame stale.
  const exposed = decide(changed, stale.command, a, before.revision, [late.changeset])
  if (!exposed.ok) throw Error('Negative control unexpectedly refused')
  expect(lint(exposed.model)).toContainEqual(expect.arrayContaining(['second-frame', id]))
  const peer = { serverProtocolOf: serverProtocol, confirmedCopyGeneration: () => copyGeneration }
  const bound = pinWalkWallPull(stale, before.revision, peer)
  if (!bound.ok) throw Error(bound.problems.join(' '))
  const fixed = decide(changed, bound.command, a, before.revision, [late.changeset])
  expect(fixed).toMatchObject({ ok: false, error: { message: expect.stringMatching(/previewed at Rev/) } })
  expect(width(changed)).toBe(124)
  const next = pinWalkWallPull(replay, changed.revision, peer)
  if (!next.ok) throw Error(next.problems.join(' '))
  expect(pinWalkWallPull(replay, changed.revision, null).ok).toBe(false)
  const fresh = decide(changed, next.command, a)
  if (!fresh.ok) throw Error(fresh.error.message)
  expect(lint(fresh.model)).toEqual([])
  expect(width(fresh.model)).toBe(190)
  for (const frameId of [existing.id, 'second-frame']) {
    expect(frame(fresh.model, frameId).size).toBe(190)
    expect(frame(fresh.model, frameId).throat).toEqual(frame(changed, frameId).throat)
  }
  const restored = decide(fresh.model, { type: 'undo', revision: fresh.changeset.revision }, a, fresh.model.revision, [], [fresh.changeset])
  if (!restored.ok) throw Error(restored.error.message)
  const stable = ({ version: _version, authoredRev: _authoredRev, ...rest }: BimElement) => rest
  expect(stable(restored.model.elements['second-frame']!)).toEqual(stable(changed.elements['second-frame']!))
  expect(width(restored.model)).toBe(124)
  expect(lint(restored.model)).toEqual([])
})
