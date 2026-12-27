/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { asElementId, asRevision, DEFAULT_SETTINGS, quantityHandoff, type HandoffAllowanceInput, type ModelState, type Opening, type Wall } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { QuantityAllowancePreview } from '../src/editor/schedules/QuantityAllowancePreview'

const wall: Wall = { kind: 'wall', id: asElementId('wall'), version: 1, authoredRev: {}, start: { x: 0, y: 0 }, end: { x: 5000, y: 0 }, thickness: 200, height: 3000, wallType: 'Test' }
const door: Opening = { kind: 'opening', id: asElementId('door'), version: 1, authoredRev: {}, openingType: 'door', mark: 'D-1', hostId: wall.id, offset: 2000, width: 1000, height: 2000, position: { x: 2000, y: 0 } }
const model: ModelState = { modelId: 'allowance-demo', revision: asRevision(0), elements: { wall, door }, connections: [], settings: DEFAULT_SETTINGS }
function Subject() {
  const [allowance, setAllowance] = useState<HandoffAllowanceInput>()
  return <QuantityAllowancePreview report={quantityHandoff(model, { allowance })} disabled={false} onPlan={setAllowance} />
}

it.each(['light', 'dark'] as const)('previews distinct gross, deductions, waste and packaging in %s', (colorScheme) => {
  render(<MutinyThemeProvider colorScheme={colorScheme} data-testid="allowance-theme"><Subject /></MutinyThemeProvider>)
  expect(screen.getByTestId('allowance-theme')).toHaveAttribute('data-mutiny-scheme', colorScheme)
  expect(screen.getByRole('button', { name: 'Preview allowance' })).toBeDisabled()
  const select = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Allowance model row' })
  fireEvent.change(select, { target: { value: select.options[1]?.value } })
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Waste allowance (%)' }), { target: { value: '10' } })
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Area per package (m²)' }), { target: { value: '5' } })
  expect(screen.getByRole('button', { name: 'Preview allowance' })).not.toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Preview allowance' }))
  const plan = within(screen.getByTestId('quantity-allowance'))
  expect(plan.getByText('Contributing elements').nextElementSibling).toHaveTextContent('1')
  expect(plan.getByText('Gross face area').nextElementSibling).toHaveTextContent('15 m²')
  expect(plan.getByText('Openings deducted').nextElementSibling).toHaveTextContent('2 m²')
  expect(plan.getByText('Net face area').nextElementSibling).toHaveTextContent('13 m²')
  expect(plan.getByText('Required after waste').nextElementSibling).toHaveTextContent(`${new Intl.NumberFormat().format(14.3)} m²`)
  expect(plan.getByText('Full packages').nextElementSibling).toHaveTextContent('3')
  expect(plan.getByText('Area in full packages').nextElementSibling).toHaveTextContent('15 m²')
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Waste allowance (%)' }), { target: { value: '12' } })
  expect(screen.queryByTestId('quantity-allowance')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Preview allowance' }))
  expect(screen.getByText('Required after waste').nextElementSibling).toHaveTextContent(`${new Intl.NumberFormat().format(14.56)} m²`)
  expect(screen.getByText('Net face area').nextElementSibling).toHaveTextContent('13 m²')
})
