/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ViewElement } from '@permitzip/bim-kernel'
import { ComponentFootprintFields } from '../src/editor/views-sheets/ComponentFootprintFields'

const view = (componentFootprints?: { furniture?: boolean; casework?: boolean }) =>
  ({ id: 'v', kind: 'view', name: 'Plan', viewType: 'floor_plan', props: { level: 'Level 1', ...(componentFootprints ? { componentFootprints } : {}) } }) as unknown as ViewElement

describe('furniture and casework in view properties', () => {
  it('shows both off on a plan made before the setting, and sets only the one that is clicked', () => {
    const set = jest.fn()
    render(<ComponentFootprintFields view={view()} canEdit disabledHint={undefined} set={set} />)
    expect(screen.getByLabelText('Furniture')).not.toBeChecked()
    fireEvent.click(screen.getByLabelText('Casework'))
    expect(set).toHaveBeenCalledWith({ componentFootprints: { casework: true } }, 'show casework on this plan')
  })

  it.each([
    [{ casework: true }, 'Casework', { casework: false }],
    [{ casework: true }, 'Furniture', { furniture: true, casework: true }],
    [{ furniture: false, casework: true }, 'Casework', { furniture: false, casework: false }],
  ])('on a plan that has %j, clicking %s stores %j', (stored, label, next) => {
    const set = jest.fn()
    render(<ComponentFootprintFields view={view(stored)} canEdit disabledHint={undefined} set={set} />)
    fireEvent.click(screen.getByLabelText(label))
    expect(set).toHaveBeenCalledWith({ componentFootprints: next }, expect.any(String))
  })

  it.each([
    [{ furniture: 'yes', casework: false }, { casework: true }],
    [{ furniture: true, other: 1 }, { furniture: true, casework: true }],
    ['on', { casework: true }],
    [[true], { casework: true }],
    [null, { casework: true }],
  ])('on a plan with the damaged setting %j, turning casework on stores %j', (stored, next) => {
    const set = jest.fn()
    render(<ComponentFootprintFields view={view(stored as never)} canEdit disabledHint={undefined} set={set} />)
    fireEvent.click(screen.getByLabelText('Casework'))
    expect(set.mock.calls[0][0]).toStrictEqual({ componentFootprints: next })
  })

  it('shows what the plan has, and is locked when a view template sets it', () => {
    render(<ComponentFootprintFields view={view({ furniture: true, casework: true })} canEdit={false} disabledHint="Set by the view template" set={jest.fn()} />)
    expect(screen.getByLabelText('Furniture')).toBeChecked()
    expect(screen.getByLabelText('Furniture')).toBeDisabled()
  })
})
