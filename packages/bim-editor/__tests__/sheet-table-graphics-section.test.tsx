// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import type { FormScheduleDefinition, SheetTableGraphics } from '@permitzip/bim-kernel'
import { SheetTableGraphicsSection } from '../src/editor/views-sheets/SheetTableGraphicsSection'
import { withRules } from '../src/editor/electrical/schedules/schedule-plan'

beforeAll(() => {
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false
  }
  if (!Element.prototype.setPointerCapture) {
    Element.prototype.setPointerCapture = () => {}
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = () => {}
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = jest.fn()
  }
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
})

async function chooseSelectOption(testId: string, optionLabel: string) {
  const trigger = screen.getByTestId(testId)
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  const option = await screen.findByRole('option', { name: optionLabel })
  fireEvent.click(option)
}

describe('SheetTableGraphicsSection', () => {
  test('renders all shared controls and hides optional columns/keynote controls by default', () => {
    const onChange = jest.fn()
    render(<SheetTableGraphicsSection graphics={undefined} onChange={onChange} canEdit />)

    expect(screen.getByTestId('sheet-table-graphics-section')).toBeInTheDocument()
    expect(screen.getByTestId('table-graphics-border')).toBeInTheDocument()
    expect(screen.getByTestId('table-graphics-row-divider')).toBeInTheDocument()
    expect(screen.getByTestId('table-graphics-col-divider')).toBeInTheDocument()
    expect(screen.getByTestId('table-graphics-header-fill')).toBeInTheDocument()
    expect(screen.getByTestId('table-graphics-title-align')).toBeInTheDocument()
    expect(screen.getByTestId('table-graphics-zebra')).toBeInTheDocument()
    expect(screen.getByTestId('table-graphics-text-size')).toBeInTheDocument()
    expect(screen.getByTestId('table-graphics-max-width')).toBeInTheDocument()
    expect(screen.getByTestId('table-graphics-cell-padding')).toBeInTheDocument()

    expect(screen.queryByTestId('table-graphics-columns')).not.toBeInTheDocument()
    expect(screen.queryByTestId('table-graphics-key-badge')).not.toBeInTheDocument()
    expect(screen.queryByTestId('table-graphics-show-column-headers')).not.toBeInTheDocument()
    expect(screen.queryByTestId('table-graphics-show-groups')).not.toBeInTheDocument()
  })

  test('invokes onChange for select controls, zebra checkbox, and numeric inputs (with clamping and clearing)', async () => {
    const onChange = jest.fn()
    const initial: SheetTableGraphics = { border: 'box', maxWidthMm: 220 }
    render(<SheetTableGraphicsSection graphics={initial} onChange={onChange} canEdit />)

    // Select border -> Header only
    await chooseSelectOption('table-graphics-border', 'Header only')
    expect(onChange).toHaveBeenLastCalledWith(
      { border: 'header_only', maxWidthMm: 220 },
      'set table border',
    )

    // Select header fill -> Solid
    await chooseSelectOption('table-graphics-header-fill', 'Solid')
    expect(onChange).toHaveBeenLastCalledWith(
      { border: 'box', maxWidthMm: 220, headerFill: 'solid' },
      'set table header fill',
    )

    // Select title align -> Center
    await chooseSelectOption('table-graphics-title-align', 'Center')
    expect(onChange).toHaveBeenLastCalledWith(
      { border: 'box', maxWidthMm: 220, titleAlign: 'center' },
      'set table title alignment',
    )

    // Toggle zebra stripe
    fireEvent.click(screen.getByTestId('table-graphics-zebra'))
    expect(onChange).toHaveBeenLastCalledWith(
      { border: 'box', maxWidthMm: 220, zebraStripe: true },
      'toggle table zebra striping',
    )

    // Numeric text size within bounds
    const textSizeInput = screen.getByTestId('table-graphics-text-size')
    fireEvent.change(textSizeInput, { target: { value: '2.4' } })
    fireEvent.blur(textSizeInput)
    expect(onChange).toHaveBeenLastCalledWith(
      { border: 'box', maxWidthMm: 220, textSizeMm: 2.4 },
      'set table text size',
    )

    // Numeric cell padding clamped to kernel max (6)
    const padInput = screen.getByTestId('table-graphics-cell-padding')
    fireEvent.change(padInput, { target: { value: '12' } })
    fireEvent.blur(padInput)
    expect(onChange).toHaveBeenLastCalledWith(
      { border: 'box', maxWidthMm: 220, cellPaddingMm: 6 },
      'set table cell padding',
    )

    // Clearing max width removes maxWidthMm while preserving other fields
    const maxWInput = screen.getByTestId('table-graphics-max-width')
    fireEvent.change(maxWInput, { target: { value: '' } })
    fireEvent.blur(maxWInput)
    expect(onChange).toHaveBeenLastCalledWith({ border: 'box' }, 'set table max width')
  })

  test('renders columns and keynote controls when enabled and invokes their callbacks', async () => {
    const onChange = jest.fn()
    const onKeynoteChange = jest.fn()
    render(
      <SheetTableGraphicsSection
        graphics={{ columns: 1 }}
        onChange={onChange}
        canEdit
        showColumns
        keynoteOptions={{
          keyBadge: 'box',
          showGroups: true,
          showColumnHeaders: true,
          onChange: onKeynoteChange,
        }}
      />,
    )

    expect(screen.getByTestId('table-graphics-columns')).toBeInTheDocument()
    expect(screen.getByTestId('table-graphics-key-badge')).toBeInTheDocument()
    expect(screen.getByTestId('table-graphics-show-column-headers')).toBeInTheDocument()
    expect(screen.getByTestId('table-graphics-show-groups')).toBeInTheDocument()

    await chooseSelectOption('table-graphics-columns', '2 columns')
    expect(onChange).toHaveBeenLastCalledWith({ columns: 2 }, 'set table columns')

    await chooseSelectOption('table-graphics-key-badge', 'Hexagon')
    expect(onKeynoteChange).toHaveBeenLastCalledWith({ keyBadge: 'hex' }, 'set keynote badge shape')

    fireEvent.click(screen.getByTestId('table-graphics-show-column-headers'))
    expect(onKeynoteChange).toHaveBeenLastCalledWith(
      { showColumnHeaders: false },
      'toggle keynote column headers',
    )

    await chooseSelectOption('table-graphics-key-scope', 'All keys in this list')
    expect(onKeynoteChange).toHaveBeenLastCalledWith({ keyScope: 'all_defined' }, 'set keynote list scope')

    fireEvent.click(screen.getByTestId('table-graphics-show-groups'))
    expect(onKeynoteChange).toHaveBeenLastCalledWith({ showGroups: false }, 'toggle keynote group headers')
  })

  test('disables controls when canEdit is false', () => {
    render(
      <SheetTableGraphicsSection
        graphics={undefined}
        onChange={jest.fn()}
        canEdit={false}
        showColumns
        keynoteOptions={{ onChange: jest.fn() }}
      />,
    )

    expect(screen.getByTestId('table-graphics-border')).toBeDisabled()
    expect(screen.getByTestId('table-graphics-zebra')).toBeDisabled()
    expect(screen.getByTestId('table-graphics-text-size')).toBeDisabled()
    expect(screen.getByTestId('table-graphics-columns')).toBeDisabled()
    expect(screen.getByTestId('table-graphics-key-badge')).toBeDisabled()
    expect(screen.getByTestId('table-graphics-show-column-headers')).toBeDisabled()
    expect(screen.getByTestId('table-graphics-show-groups')).toBeDisabled()
  })

  test('schedule-plan withRules preserves graphics on FormScheduleDefinition', () => {
    const def: FormScheduleDefinition = {
      kind: 'panel',
      elementId: 'panel-1',
      template: {
        name: 'Default Panel',
        title: 'PANEL {name}',
        header: { fields: [], columns: 2 },
        body: { layout: 'slots', columns: [], phaseLoads: true },
        notes: [],
      },
      graphics: { border: 'header_only', headerFill: 'light', zebraStripe: true },
    }
    const withNec = withRules(def, 'nec-2023')
    expect(withNec.rules).toBe('nec-2023')
    expect(withNec.graphics).toEqual(def.graphics)

    const cleared = withRules(withNec, 'none')
    expect(cleared.rules).toBeUndefined()
    expect(cleared.graphics).toEqual(def.graphics)
  })
})
