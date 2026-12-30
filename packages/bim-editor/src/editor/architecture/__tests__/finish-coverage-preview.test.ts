/** @jest-environment node */
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { executeCommand, withUpgradePolicy, type Vec2 } from '@permitzip/bim-kernel'
import { twoLevels } from '../../../../../bim-kernel/__tests__/a13a-fixtures'
import {
  buildFinishCoverageApplyCommand,
  finishCoverageFinishesOnLevel,
  finishCoverageRoomsOnLevel,
  previewFinishCoverageEdit,
} from '../finish-coverage-preview'

const rect = (left: number, right: number, bottom = 0, top = 2000): Vec2[] => [
  { x: left, y: bottom },
  { x: right, y: bottom },
  { x: right, y: top },
  { x: left, y: top },
]

function fixtureModel() {
  installFirstPartyAddOns()
  const m = twoLevels('editor-finish-preview')
  m.ok({
    type: 'add_architecture',
    levelId: 'L1',
    walls: [],
    openings: [],
    casework: [],
    rooms: [{ roomId: 'room-10m2', number: '101', name: 'Studio', outline: rect(0, 5000, 0, 2000) }],
  })
  m.ok({
    type: 'create_element',
    kind: 'slab',
    elementId: 'finish-a',
    levelId: 'L1',
    size: { thicknessMm: 15 },
    placement: { kind: 'area', outline: rect(0, 2500, 0, 2000) },
  })
  m.ok({
    type: 'create_element',
    kind: 'slab',
    elementId: 'finish-b',
    levelId: 'L1',
    size: { thicknessMm: 15 },
    placement: { kind: 'area', outline: rect(2500, 5000, 0, 2000) },
  })
  m.ok({
    type: 'create_element',
    kind: 'slab',
    classId: 'struct.floor_deck',
    elementId: 'deck-l1',
    levelId: 'L1',
    size: { thicknessMm: 200 },
    placement: { kind: 'area', outline: rect(0, 5000, 0, 2000) },
  })
  m.ok({
    type: 'upsert_surface_coverage_target',
    target: {
      id: 'cov-room-10m2',
      label: 'Studio 101 floor finish',
      target: { roomId: 'room-10m2' },
      phaseId: 'phase-new',
      finishIds: ['finish-a', 'finish-b'],
    },
  })
  return m
}

describe('editor finish coverage plan preview', () => {
  it('lists explicit rooms and valid finish pieces while excluding structural decks', () => {
    const m = fixtureModel()
    expect(finishCoverageRoomsOnLevel(m.head, 'L1').map((r) => r.id)).toEqual(['room-10m2'])
    expect(finishCoverageFinishesOnLevel(m.head, 'L1').map((f) => f.id)).toEqual(['finish-a', 'finish-b'])
  })

  it('asks for a confirmed target rather than inferring from fixtures or passing', () => {
    const m = fixtureModel()
    const preview = previewFinishCoverageEdit(m.head, {
      targetId: null,
      roomId: null,
      phaseId: 'phase-new',
      finishIds: ['finish-a', 'finish-b'],
    })
    expect(preview.result.status).toBe('needs_target')
    expect(preview.gaps).toHaveLength(0)
  })

  it('rejects a stale preview and never labels an invalid or incomplete move as covered', () => {
    const { head } = fixtureModel()
    for (const move of [
      { moveFinishIds: ['finish-b'], deltaMm: { x: NaN, y: 2 } },
      { moveFinishIds: ['finish-b', 'other'], deltaMm: { x: 200, y: 0 } },
    ]) {
      const staged = previewFinishCoverageEdit(head, {
        targetId: 'cov-room-10m2', phaseId: 'phase-new', finishIds: ['finish-a', 'finish-b'], ...move,
      })
      expect(staged.result.status).toBe('not_verified')
      expect(staged.moveError).toBeTruthy()
    }
    const command = buildFinishCoverageApplyCommand({
      moveFinishIds: ['finish-b'], deltaMm: { x: 200, y: 0 }, expectedRevision: head.revision + 1,
    })
    expect(executeCommand(head, command)).toMatchObject({ ok: false, error: { code: 'conflict' } })
  })

  it('highlights the 0.40 m² uncovered strip in plan preview without mutating the model and invalidates confirmation on change', () => {
    const m = fixtureModel()
    const before = m.head
    const preview200 = previewFinishCoverageEdit(
      m.head,
      {
        targetId: 'cov-room-10m2',
        phaseId: 'phase-new',
        finishIds: ['finish-a', 'finish-b'],
        moveFinishIds: ['finish-b'],
        deltaMm: { x: 200, y: 0 },
      },
      'metric',
    )
    expect(preview200.result).toMatchObject({
      status: 'fail',
      expectedArea: { kind: 'area', value: expect.closeTo(10, 12) },
      coveredArea: { kind: 'area', value: expect.closeTo(9.6, 12) },
      uncoveredArea: { kind: 'area', value: expect.closeTo(0.4, 12) },
    })
    expect(preview200.gaps).toHaveLength(1)
    expect(preview200.gaps[0]?.areaLabel).toBe('0.40 m² uncovered')
    expect(preview200.targetOutline).toHaveLength(4)
    expect(m.head).toBe(before)

    // Without confirmation, applying the command is blocked!
    const unconfirmed = withUpgradePolicy(
      () => true,
      () => executeCommand(
        m.head,
        buildFinishCoverageApplyCommand({ moveFinishIds: ['finish-b'], deltaMm: { x: 200, y: 0 } }),
      ),
    )
    expect(unconfirmed.ok).toBe(false)

    // Changing the shift changes the digest.
    const preview300 = previewFinishCoverageEdit(
      m.head,
      {
        targetId: 'cov-room-10m2',
        phaseId: 'phase-new',
        finishIds: ['finish-a', 'finish-b'],
        moveFinishIds: ['finish-b'],
        deltaMm: { x: 300, y: 0 },
      },
      'metric',
    )
    if (preview200.result.status !== 'fail' || preview300.result.status !== 'fail') throw new Error('Expected gaps.')
    const digest200 = preview200.result.confirmationDigest
    expect(preview300.result.confirmationDigest).not.toBe(digest200)

    // Applying with matching confirmation succeeds.
    const confirmed = withUpgradePolicy(
      () => true,
      () => executeCommand(
        m.head,
        buildFinishCoverageApplyCommand({
          moveFinishIds: ['finish-b'],
          deltaMm: { x: 200, y: 0 },
          confirmation: {
            targetId: 'cov-room-10m2',
            digest: digest200,
            exclusions: preview200.gaps.map((g) => g.outline),
            reason: 'Mat well strip',
          },
        }),
      ),
    )
    expect(confirmed.ok).toBe(true)
  })
})
