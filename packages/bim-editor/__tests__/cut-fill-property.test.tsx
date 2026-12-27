/**
 * @jest-environment jsdom
 *
 * A section's properties say how cut walls, slabs and roofs are filled, and why "By material" prints one grey when it does.
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import type { ViewElement, ViewPropsPatch } from '@permitzip/bim-kernel'
import { LinesFields } from '../src/editor/views-sheets/ViewPropertyFields'
import { TooltipProvider } from '../src/ui/tooltip'
import { extractTemplatePropsFromView } from '../src/editor/views-sheets/ViewTemplateSection'

function show(viewType: ViewElement['viewType'], initial: ViewElement['props']) {
  const sent: ViewPropsPatch[] = []
  function Harness() {
    const [props, setProps] = useState(initial)
    const view = { kind: 'view', id: 'v', revision: 1, name: 'V', viewType, crop: { min: { x: 0, y: 0 }, max: { x: 1, y: 1 } }, props } as unknown as ViewElement
    return (
      <TooltipProvider>
        <LinesFields view={view} canEditDetail canEditVisual setQuick={jest.fn()} set={(patch) => { sent.push(patch); setProps((p) => ({ ...p, ...patch }) as ViewElement['props']) }} />
      </TooltipProvider>
    )
  }
  render(<Harness />)
  return sent
}

test('a section fills by material on request, and says when its detail or scale keeps one grey', () => {
  const sent = show('section', { scale: 8, detailLevel: 'fine' })
  expect(screen.getByRole('radio', { name: 'By material' })).not.toBeChecked()
  fireEvent.click(screen.getByRole('radio', { name: 'By material' }))
  expect(sent).toEqual([{ cutFill: 'material' }])
  expect(screen.queryByText(/This view prints one grey/)).not.toBeInTheDocument()
})

test.each([[{ scale: 8, detailLevel: 'medium' as const }], [{ scale: 96, detailLevel: 'fine' as const }]])('%j keeps one grey, and says so', (props) => {
  show('section', { ...props, cutFill: 'material' })
  expect(screen.getByText(/This view prints one grey/)).toBeInTheDocument()
})

test('a plan has no such control', () => {
  show('floor_plan', { scale: 48 })
  expect(screen.queryByTestId('vp-cut-fill')).not.toBeInTheDocument()
})

test('a view template saved from the view takes it with the detail group', () => {
  expect(extractTemplatePropsFromView({ detailLevel: 'fine', cutFill: 'material' }, ['detail_level'])).toMatchObject({ cutFill: 'material' })
})
