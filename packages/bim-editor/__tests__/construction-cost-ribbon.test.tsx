/** @jest-environment jsdom */
// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, within } from '@testing-library/react'
import { ConstructionCost } from '../src/editor/cost/ConstructionCost'
import { CostCard } from '../src/editor/cost/CostCard'
import { ModelStore } from '../src/editor/model-store'

jest.mock('@permitzip/bim-editor/host', () => ({ useEditorHost: () => ({ data: {} }) }))

it('keeps the included total on the ribbon and nests the MEP trades without counting them twice', () => {
  render(<ConstructionCost projectId="project" store={new ModelStore()} room={null} />)
  const button = screen.getByRole('button', { name: /Construction cost/ })
  expect(button).toHaveTextContent('Add estimate')
  fireEvent.click(button)
  const edit = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  edit('Mechanical Labor', '12500')
  edit('Mechanical Materials', '22000')
  edit('Electrical Materials', '23000')
  edit('Plumbing Labor', '16000')
  edit('Architectural Other', '125000')
  expect(button.textContent).toBe('$198,500')
  expect(button).toHaveAccessibleName(/Check scope/)
  fireEvent.click(button)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(button.textContent).toBe('$198,500')
  fireEvent.click(button)
  const panel = within(screen.getByRole('dialog'))
  expect(panel.getByText('$198,500')).toBeVisible()
  const mep = panel.getByText('MEP')
  expect(mep).toHaveTextContent('$73,500.00')
  expect(panel.getByText('Mechanical', { selector: 'summary' })).not.toBeVisible()
  fireEvent.click(mep)
  fireEvent.click(panel.getByText('Mechanical', { selector: 'summary' }))
  expect(panel.getByText('$12,500.00')).toBeVisible()
  expect(panel.getByText('$22,000.00')).toBeVisible()
  fireEvent.click(panel.getByText('Edit trade allowances'))
  edit('Mechanical Labor', '12500.25')
  expect(button.textContent).toBe('$198,500.25')
  edit('Mechanical Labor', 'invalid')
  expect(button).toHaveTextContent('Add estimate')
})

it('shows the MEP group for priced systems only when present and preserves the currency', () => {
  const row = { name: 'CSI 03', material: 500, labor: 0, other: 0, unsplit: 0 }
  const estimate = { currency: 'CAD', basis: 'takeoff' as const, missing: 0, warnings: 0, rows: [row] }
  const view = render(<CostCard estimate={estimate} />)
  expect(screen.queryByText('MEP')).toBeNull()
  view.rerender(<CostCard estimate={{ ...estimate, rows: [row, { ...row, name: 'UniFormat D20' }, { ...row, name: 'CSI 26' }] }} />)
  expect(screen.getByText('15 CAD')).toBeVisible()
  expect(screen.getByText('MEP')).toHaveTextContent('10.00 CAD')
  expect(screen.getByText('Concrete')).toBeVisible()
})
