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
