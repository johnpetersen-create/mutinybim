/**
 * @jest-environment jsdom
 *
 * A plan's properties choose how its rooms print their names and numbers (#426).
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { AnnotationsFields } from '../src/editor/views-sheets/ViewPropertyFields'
import { extractTemplatePropsFromView } from '../src/editor/views-sheets/ViewTemplateSection'

beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn()
})

test('a plan shows the default and sends the format picked', () => {
  const setQuick = jest.fn()
  render(<AnnotationsFields showDeviceMarks props={{}} canEdit setQuick={setQuick} />)
  const pick = screen.getByRole('combobox', { name: 'Room labels' })
  expect(pick).toHaveTextContent('Name, number below')
  fireEvent.keyDown(pick, { key: 'Enter' })
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Name, number below', 'Name and number on one line', 'Name only', 'Number only'])
  fireEvent.keyDown(screen.getByRole('option', { name: 'Name and number on one line' }), { key: 'Enter' })
  expect(setQuick).toHaveBeenCalledWith({ roomLabelFormat: 'one_line' }, 'set room labels to name and number on one line')
})

test('a section has no such setting', () => {
  render(<AnnotationsFields showDeviceMarks={false} props={{}} canEdit setQuick={jest.fn()} />)
  expect(screen.queryByTestId('vp-room-labels')).not.toBeInTheDocument()
})

test('a view template takes it with annotations', () => {
  expect(extractTemplatePropsFromView({ roomLabelFormat: 'number_only' }, ['annotations'])).toEqual({ roomLabelFormat: 'number_only' })
})
