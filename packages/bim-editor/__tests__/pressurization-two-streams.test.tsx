/**
 * @jest-environment jsdom
 *
 * The Pressurization section with a heat-recovery unit: outdoor air in and
 * exhaust out on one part, each on its own line.
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { KITCHEN_EXHAUST_FAN, PressurizationBuilding } from '../../bim-kernel/__tests__/m1-fixtures'
import { PressurizationSection } from '../src/editor/balance/PressurizationSection'

const HEAT_RECOVERY_UNIT = {
  ...KITCHEN_EXHAUST_FAN,
  familyName: 'Heat-recovery unit',
  typeName: '910 cfm',
  instanceParams: [...KITCHEN_EXHAUST_FAN.instanceParams, { name: 'outdoor_air_cfm', label: 'Outdoor airflow', kind: 'number' as const, unit: 'cfm' as const }],
}

function openBuilding(values: Record<string, number>) {
  const b = new PressurizationBuilding()
  b.place('hru', 'hru-type', HEAT_RECOVERY_UNIT, 'HRU-1', values)
  render(<PressurizationSection model={b.head} scope={{ kind: 'model' }} />)
  fireEvent.click(screen.getByTestId('pressurization-row-building'))
}

describe('Pressurization section: a unit with two air streams', () => {
  let errors: jest.SpyInstance
  beforeEach(() => {
    errors = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => errors.mockRestore())

  it('lists both streams, nets them, and names the unit once among those in no zone', () => {
    openBuilding({ outdoor_air_cfm: 730, exhaust_cfm: 910 })
    const lines = screen.getAllByRole('listitem').map((li) => li.textContent)
    expect(lines).toEqual(['HRU-1Outdoor air+730', 'HRU-1Exhaust−910'])
    expect(within(screen.getByTestId('pressurization-row-building')).getByText('−180 cfm')).toBeTruthy()
    expect(screen.getByText(/In no zone/).textContent).toContain('only): HRU-1. Name')
    // Two lines for one part must not share a React key.
    expect(errors).not.toHaveBeenCalled()
  })

  it('says what is missing for each blank stream', () => {
    openBuilding({})
    expect(screen.getAllByText(/^HRU-1 has no (outdoor|exhaust) airflow \(\w+\)\. Type it in Properties\.$/)).toHaveLength(2)
    expect(errors).not.toHaveBeenCalled()
  })
})
