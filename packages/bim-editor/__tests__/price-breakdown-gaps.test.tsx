import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { BreakdownGapsNotice } from '../src/editor/schedules/PriceWith'

/** #780: Price with shows which rates' breakdowns don't reach their unit rate, and by how much. */

const gap = (code: string, gapMinor: number, message: string) => ({
  system: 'firm:test_codes',
  code,
  measure: 'qto.count',
  per: 'ea',
  unitRate: { minor: 12_000, currency: 'USD' },
  builtUp: { minor: 12_000 - gapMinor, currency: 'USD' },
  gapMinor,
  message,
})

describe('Price with: rate breakdown gaps', () => {
  it('shows nothing when every breakdown adds up', () => {
    const { container } = render(<BreakdownGapsNotice gaps={undefined} />)
    expect(container).toBeEmptyDOMElement()
    render(<BreakdownGapsNotice gaps={[]} />)
    expect(screen.queryByTestId('price-with-breakdown-gaps')).toBeNull()
  })

  it('names each rate whose breakdown is off, in its own words', () => {
    render(
      <BreakdownGapsNotice
        gaps={[
          gap('E-1', -474, 'The E-1 rate (count) is $120.00 per ea, but its breakdown adds up to $124.74: the unit rate is $4.74 less than its parts.'),
          gap('E-2', 3_000, 'The E-2 rate (count) is $120.00 per ea, but its breakdown adds up to $90.00: the unit rate is $30.00 more than its parts.'),
        ]}
      />,
    )
    expect(screen.getByTestId('price-with-breakdown-gaps')).toHaveTextContent("2 rates' breakdowns don't add up to their unit rates")
    const rows = screen.getAllByTestId('price-with-breakdown-gap')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('$4.74 less than its parts')
    expect(rows[1]).toHaveTextContent('$30.00 more than its parts')
  })
})
