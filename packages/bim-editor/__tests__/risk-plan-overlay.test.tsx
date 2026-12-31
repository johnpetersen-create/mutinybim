/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react'
import {
  DEFAULT_SETTINGS,
  asElementId,
  viewOnPaper,
  type BimElement,
  type ModelState,
  type Revision,
  type ViewElement,
} from '@permitzip/bim-kernel'
import { evaluateRiskReport, openQuestionsOf, type Finding } from '@permitzip/bim-lint'
import { computeRiskPlanOverlay, riskOverlayTierOf } from '../src/editor/coordination/risk-plan-overlay'
import { RiskBucketsPlanLayer } from '../src/editor/coordination/RiskBucketsPlanLayer'
import { RiskBucketsLegend } from '../src/editor/coordination/RiskBucketsLegend'

const FT = 304.8
const square = (xFt: number, yFt: number) => [
  { x: xFt * FT, y: yFt * FT },
  { x: (xFt + 20) * FT, y: yFt * FT },
  { x: (xFt + 20) * FT, y: (yFt + 20) * FT },
  { x: xFt * FT, y: (yFt + 20) * FT },
]

function buildFixture() {
  const level: BimElement = {
    id: asElementId('L1'),
    kind: 'level',
    version: 1,
    authoredRev: {},
    name: 'Level 1',
    elevationMm: 0,
  } as unknown as BimElement

  const hiddenGroup: BimElement = {
    id: asElementId('group-hidden'),
    kind: 'organization',
    partition: { level: 'global', zone: 'organization', discipline: 'architecture' },
    version: 1,
    authoredRev: {},
    entry: { type: 'group', name: 'Hidden sample', color: '#64748b', description: 'Hidden', locked: false, defaultVisibility: 'hide', order: 10 },
  } as unknown as BimElement

  const rooms: BimElement[] = [
    { id: asElementId('r-plant'), kind: 'room', version: 1, authoredRev: {}, levelId: asElementId('L1'), number: '101', name: 'Plant', outline: square(0, 0) } as unknown as BimElement,
    { id: asElementId('r-store'), kind: 'room', version: 1, authoredRev: {}, levelId: asElementId('L1'), number: '102', name: 'Store', outline: square(20, 0) } as unknown as BimElement,
    { id: asElementId('r-hidden'), kind: 'room', version: 1, authoredRev: {}, levelId: asElementId('L1'), groupId: asElementId('group-hidden'), number: '999', name: 'Hidden', outline: square(60, 0) } as unknown as BimElement,
  ]

  const questions: BimElement[] = [
    {
      id: asElementId('q-plant'),
      kind: 'question',
      version: 1,
      authoredRev: {},
      number: 'Q-1',
      type: 'question',
      status: 'open',
      text: 'Drop supply duct?',
      askOf: 'Mechanical',
      anchor: { elementIds: [], point: { levelId: asElementId('L1'), position: { x: 5 * FT, y: 5 * FT } } },
    } as unknown as BimElement,
    {
      id: asElementId('q-store'),
      kind: 'question',
      version: 1,
      authoredRev: {},
      number: 'Q-2',
      type: 'question',
      status: 'open',
      text: 'Ceiling height?',
      askOf: 'Architect',
      anchor: { elementIds: [], point: { levelId: asElementId('L1'), position: { x: 25 * FT, y: 5 * FT } } },
    } as unknown as BimElement,
    {
      id: asElementId('q-hidden'),
      kind: 'question',
      version: 1,
      authoredRev: {},
      groupId: asElementId('group-hidden'),
      number: 'Q-9',
      type: 'question',
      status: 'open',
      text: 'Hidden question',
      askOf: 'Architect',
      anchor: { elementIds: [], point: { levelId: asElementId('L1'), position: { x: 65 * FT, y: 5 * FT } } },
    } as unknown as BimElement,
  ]

  const view: ViewElement = {
    id: asElementId('view-l1'),
    kind: 'view',
    version: 1,
    authoredRev: {},
    name: 'Level 1 Plan',
    viewType: 'floor_plan',
    crop: { min: { x: -2000, y: -2000 }, max: { x: 20000, y: 10000 } },
    props: { level: 'L1', scale: 96 },
  } as unknown as ViewElement

  const elements = [level, hiddenGroup, ...rooms, ...questions, view]
  const model: ModelState = {
    modelId: 'overlay-test',
    revision: 1 as Revision,
    elements: Object.fromEntries(elements.map((e) => [e.id, e])),
    connections: [],
    settings: DEFAULT_SETTINGS,
  }

  const findings: Finding[] = [
    { id: 'c1', rule: 'clash-hard', severity: 'error', elementIds: [], at: { level: 'L1', x_ft: 8, y_ft: 8, z_ft: 9, hasPoint: true }, message: 'Clash 1' },
    { id: 'c2', rule: 'clash-hard', severity: 'error', elementIds: [], at: { level: 'L1', x_ft: 12, y_ft: 12, z_ft: 9, hasPoint: true }, message: 'Clash 2' },
    { id: 'c-level', rule: 'clash-hard', severity: 'error', elementIds: [], at: { level: 'L1', x_ft: 5, y_ft: 30, z_ft: 9, hasPoint: true }, message: 'Outside room' },
  ]

  return { model, view, findings }
}

describe('interactive editor plan overlay of risk buckets (#2282)', () => {
  it('assigns low/medium/high density tiers without a composite risk score', () => {
    expect(riskOverlayTierOf(7.5, 7.5, 3, 3)).toBe('high')
    expect(riskOverlayTierOf(4.0, 7.5, 2, 3)).toBe('medium')
    expect(riskOverlayTierOf(2.5, 7.5, 1, 3)).toBe('low')
    expect(riskOverlayTierOf(null, 0, 3, 3)).toBe('high')
  })

  it('reuses evaluateRiskReport counts & density and excludes groups hidden on the active plan view', () => {
    const { model, view, findings } = buildFixture()
    const overlay = computeRiskPlanOverlay(model, 'L1', { findings, view })

    // Matches evaluateRiskReport for visible elements.
    const visibleQuestions = openQuestionsOf(model).filter((q) => q.id !== 'q-hidden')
    const direct = evaluateRiskReport(model, [{ source: 'clashes', findings }], visibleQuestions, { levels: ['L1'], bucket: 'room' })
    expect(overlay.report.totals).toEqual(direct.totals)

    expect(overlay.rooms.map((r) => [r.roomId, r.bucket.total, r.densityValue, r.tier])).toEqual([
      ['r-plant', 3, 7.5, 'high'],
      ['r-store', 1, 2.5, 'low'],
    ])
    // Hidden group room is excluded when the view hides it.
    expect(overlay.rooms.some((r) => r.roomId === 'r-hidden')).toBe(false)
    // Level-only finding (outside any room) is tracked separately for the legend.
    expect(overlay.levelOnlyBucket).toMatchObject({ key: 'level:L1', total: 1 })
  })

  it('renders shaded room polygons and shows per-source finding counts & density in the interactive tooltip on click', () => {
    const { model, view, findings } = buildFixture()
    const data = computeRiskPlanOverlay(model, 'L1', { findings, view })
    const paperView = viewOnPaper(model, view, { center: { x: 150, y: 120 }, size: { x: 260, y: 180 }, modelCenter: { x: 6000, y: 3000 }, scale: 96 })
    const onSelect = jest.fn()
    const onClose = jest.fn()

    render(
      <div>
        <svg viewBox="0 0 300 240">
          <RiskBucketsPlanLayer
            data={data}
            view={paperView}
            elevationMm={0}
            activeRoomId="r-plant"
            pinnedRoomId="r-plant"
            onHoverRoom={() => {}}
            onSelectRoom={onSelect}
          />
        </svg>
        <RiskBucketsLegend
          data={data}
          activeRoom={data.rooms[0] ?? null}
          pinnedRoomId="r-plant"
          onSelectRoom={onSelect}
          onClearRoom={() => {}}
          onClose={onClose}
        />
      </div>,
    )

    const roomNodes = screen.getAllByTestId('risk-overlay-room')
    expect(roomNodes).toHaveLength(2)
    expect(roomNodes[0]?.getAttribute('data-tier')).toBe('high')

    fireEvent.click(roomNodes[0]!)
    expect(onSelect).toHaveBeenCalledWith('r-plant')

    const legend = screen.getByTestId('risk-overlay-legend')
    expect(legend.textContent).toContain('Risk buckets · Level 1')
    expect(legend.textContent).toContain('no score')
    expect(screen.getByTestId('risk-overlay-level-only').textContent).toContain('On Level 1 (no room): 1')

    const tooltip = screen.getByTestId('risk-overlay-tooltip')
    expect(screen.getByTestId('risk-overlay-tooltip-title').textContent).toBe('101 Plant')
    expect(tooltip.textContent).toContain('7.5 per 1,000 sf')
    expect(tooltip.textContent).toContain('Clashes')
    expect(tooltip.textContent).toContain('Open questions')

    fireEvent.click(screen.getByTestId('risk-overlay-close'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
