/**
 * @jest-environment jsdom
 *
 * A shaded view's properties say whether surfaces show their materials' colors or gray. A line view has no such choice.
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

test.each(['shaded', 'shaded_edges', 'realistic'] as const)('a %s view shows material colors until gray is picked', (visualStyle) => {
  const sent = show('three_d', { visualStyle })
  expect(screen.getByRole('radio', { name: 'Material' })).toBeChecked()
  fireEvent.click(screen.getByRole('radio', { name: 'Gray' }))
  expect(sent).toEqual([{ surfaceColors: 'gray' }])
  expect(screen.getByRole('radio', { name: 'Gray' })).toBeChecked()
})

test.each(['hidden_line', 'wireframe'] as const)('a %s view has no such control', (visualStyle) => {
  show('three_d', { visualStyle })
  expect(screen.queryByTestId('vp-surface-colors')).not.toBeInTheDocument()
  expect(screen.queryByTestId('view-surface-colors')).not.toBeInTheDocument()
})

test('a view template saved from the view takes it with the visual style group', () => {
  expect(extractTemplatePropsFromView({ visualStyle: 'shaded', surfaceColors: 'gray' }, ['visual_style'])).toMatchObject({ surfaceColors: 'gray' })
})
