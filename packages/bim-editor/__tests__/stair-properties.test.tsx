import { render, screen } from '@testing-library/react'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { reviewBuildingCode, STAIR_WIDTH_RULE } from '@permitzip/bim-pack-architecture'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { ArchitectureProperties } from '../src/editor/architecture/ArchitectureProperties'

it("doesn't call a stair code-compliant: this one is too narrow (#1933)", () => {
  installFirstPartyAddOns()
  const m = twoLevels('narrow-stair')
  m.ok({ type: 'create_element', kind: 'architecture.stair', elementId: 'st', levelId: 'L1', size: { widthMm: 600 },
    placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } }, values: { 'architecture.top_level': 'L2' } })
  expect(reviewBuildingCode(m.head, { params: () => ({}), rules: [STAIR_WIDTH_RULE] })).toEqual([expect.objectContaining({ status: 'fail' })])
  render(<ArchitectureProperties model={m.head} selectedIds={['st']} editBlocked={null} submit={() => null} notify={jest.fn()} />)
  const panel = screen.getByTestId('architecture-stair-properties')
  expect(panel).toHaveTextContent('Clear width')
  expect(panel).not.toHaveTextContent(/compliant|IBC|IRC|min 11/i)
})

it.each([
  ['given a 10 in. tread', { 'architecture.tread_depth_mm': 254 }, `0'-10"`, '6.7 ft', 'Drawn at the sizes it was given'],
  ['with no tread given', {}, `0'-11"`, '7.3 ft', 'Drawn with default treads'],
])('a U stair %s shows its drawn tread and first flight', (_, values, tread, span, words) => {
  installFirstPartyAddOns()
  const m = twoLevels('stair-panel')
  m.ok({ type: 'create_element', kind: 'architecture.stair', elementId: 's', levelId: 'L1', size: { widthMm: 1200 },
    placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 1500, y: 0 } },
    values: { 'architecture.stair_form': 'u_shape', 'architecture.risers': 24, 'architecture.flight1_risers': 9, ...values } })
  render(<ArchitectureProperties model={m.head} selectedIds={['s']} editBlocked={null} submit={() => null} notify={jest.fn()} />)
  const panel = screen.getByTestId('architecture-stair-properties')
  expect(panel).toHaveTextContent(`Tread depth${tread}`)
  expect(panel).toHaveTextContent(`Flight span${span}`)
  expect(panel).toHaveTextContent('Landing depth')
  expect(panel).toHaveTextContent(words)
  expect(panel).not.toHaveTextContent('code-compliant')
})

it("shows the actual short landing on a measured U stair (#1933)", () => {
  installFirstPartyAddOns()
  const m = twoLevels('short-landing')
  m.ok({ type: 'create_element', kind: 'architecture.stair', elementId: 'u', levelId: 'L1', size: { widthMm: 1524 },
    placement: { kind: 'line', start: { x: 0, y: 0 }, end: { x: 3048, y: 0 } },
    values: { 'architecture.stair_form': 'u_shape', 'architecture.risers': 22, 'architecture.landing_depth_mm': 609.6 } })
  render(<ArchitectureProperties model={m.head} selectedIds={['u']} editBlocked={null} submit={() => null} notify={jest.fn()} />)
  const panel = screen.getByTestId('architecture-stair-properties')
  expect(panel).toHaveTextContent(/Landing depth2'/)
  expect(panel).toHaveTextContent('Clear width5.0 ft')
})
