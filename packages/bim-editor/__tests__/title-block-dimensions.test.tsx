/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { TooltipProvider } from '@permitzip/bim-ui'
import { createStarterGraphicTitleBlock, TitleBlockGraphicDialog } from '../src/editor/views-sheets/TitleBlockGraphicDialog'

function inspector(edge: 'right' | 'bottom') {
  const apply = jest.fn()
  render(<TooltipProvider>
    <TitleBlockGraphicDialog open initialName="Sheet layout" initialDefinition={createStarterGraphicTitleBlock(edge)}
      canPublish={false} onApplyToSheet={apply} onClose={() => undefined} />
  </TooltipProvider>)
  fireEvent.click(screen.getByText('Layout & ink'))
  return apply
}

function typeSize(label: string, digits: string) {
  const field = screen.getByLabelText(label) as HTMLInputElement
  fireEvent.focus(field)
  fireEvent.change(field, { target: { value: '' } })
  for (const digit of digits) fireEvent.change(field, { target: { value: field.value + digit } })
  expect(field.value).toBe(digits)
  fireEvent.blur(field)
}

test.each(['right', 'bottom'] as const)('typing the paper and %s strip sizes keeps every digit', edge => {
  const apply = inspector(edge)
  typeSize('Paper width (mm)', '840')
  typeSize('Paper height (mm)', '550')
  typeSize(edge === 'right' ? 'Strip width (mm)' : 'Strip height (mm)', '82')
  fireEvent.click(screen.getByRole('button', { name: 'Use on this sheet' }))
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ definition: expect.objectContaining({
    paperMm: { x: 840, y: 550 }, [edge === 'right' ? 'stripWidthMm' : 'stripHeightMm']: 82,
  }) }))
})

test('leaving a required size empty restores it, and a finished strip size keeps its limits', () => {
  inspector('right')
  const strip = screen.getByLabelText('Strip width (mm)')
  typeSize('Strip width (mm)', '')
  expect(strip).toHaveValue(92)
  typeSize('Strip width (mm)', '8')
  expect(strip).toHaveValue(10)
  typeSize('Strip width (mm)', '410')
  expect(strip).toHaveValue(400)
})

test('editing a preset shows Custom and lets the original preset restore the paper', () => {
  inspector('right')
  const preset = screen.getByLabelText('Paper preset')
  const width = screen.getByLabelText('Paper width (mm)')
  expect(preset).toHaveValue('arch_d')
  fireEvent.change(width, { target: { value: '840' } })
  fireEvent.blur(width)
  expect(preset).toHaveValue('')
  fireEvent.change(preset, { target: { value: 'arch_d' } })
  expect(width).toHaveValue(914.4)
  expect(preset).toHaveValue('arch_d')
})
