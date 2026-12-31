/**
 * @jest-environment jsdom
 *
 * A floor plan with a bottom says how far down it shows, and can show its level's equipment below that.
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ViewElement, ViewPropsPatch } from '@permitzip/bim-kernel'
import { HeightRangeFields } from '../src/editor/views-sheets/ViewPropertyFields'
import { extractTemplatePropsFromView } from '../src/editor/views-sheets/ViewTemplateSection'
import { TooltipProvider } from '../src/ui/tooltip'

const FT = 304.8
const NAME = "Show this level's equipment below the bottom"
function show(viewType: ViewElement['viewType'], props: ViewElement['props'], canEdit = true) {
  const sent: ViewPropsPatch[] = []
  const view = { kind: 'view', id: 'v', revision: 1, name: 'V', viewType, crop: { min: { x: 0, y: 0 }, max: { x: 1, y: 1 } }, props } as unknown as ViewElement
  render(<TooltipProvider><HeightRangeFields view={view} levels={[]} canEdit={canEdit} set={(patch) => sent.push(patch)} /></TooltipProvider>)
  return sent
}

test('a plan with a bottom offers it, and says how far down it shows', () => {
  const sent = show('floor_plan', { viewBottomMm: -1 * FT, viewDepthMm: 2.5 * FT })
  expect(screen.getByText('Seen past the bottom: down to -3.5 ft from the level.')).toBeInTheDocument()
  const box = screen.getByRole('checkbox', { name: NAME })
  expect(box).not.toBeChecked()
  fireEvent.click(box)
  expect(sent).toEqual([{ equipmentBelowBottom: true }])
})

test('it can be turned off again, and not by a reader', () => {
  const sent = show('floor_plan', { viewBottomMm: 0, equipmentBelowBottom: true })
  fireEvent.click(screen.getByRole('checkbox', { name: NAME }))
  expect(sent).toEqual([{ equipmentBelowBottom: false }])
})

test('a reader sees it but cannot change it', () => {
  show('floor_plan', { viewBottomMm: 0 }, false)
  expect(screen.getByRole('checkbox', { name: NAME })).toBeDisabled()
})

test.each([['floor_plan' as const, {}], ['ceiling_plan' as const, { viewBottomMm: 0 }]])('a %s with %j has nothing to offer', (viewType, props) => {
  show(viewType, props)
  expect(screen.queryByRole('checkbox', { name: NAME })).not.toBeInTheDocument()
})

test('a view template takes it with the view range', () => {
  expect(extractTemplatePropsFromView({ viewBottomMm: 0, equipmentBelowBottom: true }, ['view_range'])).toMatchObject({ equipmentBelowBottom: true })
})
