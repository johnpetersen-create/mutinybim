import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ProjectParameterDef } from '@permitzip/bim-kernel'
import { ParameterInput } from '../src/editor/views-sheets/ParameterInput'

const def: ProjectParameterDef = { key: 'issue_date', label: 'Issue date', valueType: 'date', group: 'issue' }

beforeEach(() => jest.useFakeTimers({ now: new Date(2026, 11, 31, 12) }))
afterEach(() => jest.useRealTimers())

function openPicker(value: string) {
  const onChange = jest.fn()
  render(<ParameterInput def={def} id="issue-date" value={value} onChange={onChange} />)
  fireEvent.click(screen.getByRole('button', { name: /^Issue date/ }))
  return onChange
}

it('goes from December to next January and picks a day there', () => {
  const onChange = openPicker('')
  fireEvent.click(screen.getByRole('button', { name: /next month/i }))
  fireEvent.click(screen.getByRole('button', { name: /January 15th, 2027/ }))
  expect(onChange).toHaveBeenCalledWith('2027-01-15')
})

it.each([
  ['2028-03-10', /March 10th, 2028/],
  ['2150-03-10', /March 10th, 2150/],
  ['1900-03-10', /March 10th, 1900/],
])('opens on the saved date %s', (value, day) => {
  openPicker(value)
  expect(screen.getByRole('button', { name: day })).toBeInTheDocument()
})

it('picks a day beside a saved early date', () => {
  const onChange = openPicker('0202-03-10')
  fireEvent.click(screen.getByRole('button', { name: /March 15th/ }))
  expect(onChange).toHaveBeenCalledWith('0202-03-15')
})

it('still offers earlier years', () => {
  const onChange = openPicker('')
  fireEvent.change(screen.getByRole('combobox', { name: /year/i }), { target: { value: '1926' } })
  fireEvent.click(screen.getByRole('button', { name: /December 15th, 1926/ }))
  expect(onChange).toHaveBeenCalledWith('1926-12-15')
})
