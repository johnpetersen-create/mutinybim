import { fireEvent, render, screen } from '@testing-library/react'
import { NewViewDialog } from '../src/editor/views-sheets/ViewsSheetsDialogs'

/** New floor plan suggested "Level 1 Mechanical plan" for a plan of every trade. */
it('a new floor plan of every trade is not called Mechanical, and one of a trade still names it', () => {
  render(<NewViewDialog viewType="floor_plan" levels={['Level 1', 'Level 2']} onCancel={jest.fn()} onCreate={jest.fn(() => null)} />)
  expect(screen.getByLabelText('Name')).toHaveValue('Level 1 plan')
  // The menu's own form control, which carries every choice.
  const trade = [...document.querySelectorAll('select')].find((menu) => [...menu.options].some((o) => o.value === 'plumbing'))
  if (!trade) throw new Error('no discipline menu')
  fireEvent.change(trade, { target: { value: 'plumbing' } })
  expect(screen.getByLabelText('Name')).toHaveValue('Level 1 Plumbing plan')
  fireEvent.change(trade, { target: { value: 'mechanical' } })
  expect(screen.getByLabelText('Name')).toHaveValue('Level 1 Mechanical plan')
})
