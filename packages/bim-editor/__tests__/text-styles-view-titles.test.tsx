/**
 * @jest-environment jsdom
 *
 * Text styles opens from the Annotate tab, assigns a style to view titles in one edit,
 * and previews every option the way sheets print it.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision, type TextStyleEntry } from '@permitzip/bim-kernel'
import { inchHeight, TextStylesDialog } from '../src/editor/organization/TextStylesDialog'
import { textStylePreviewSvg } from '../src/editor/organization/TextStylePreview'
import { annotateTab } from '../src/editor/ribbon/annotate-tab'
import type { BuildingModelRibbonContext } from '../src/editor/building-model-ribbon'

const model: ModelState = { modelId: 'text-styles', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }
const title: TextStyleEntry = { type: 'text_style', name: 'Title', textSizeMm: 3.5, background: 'transparent', defaultFor: ['view_title'], order: 0 }

const open = (canEdit = true) => {
  const submit = jest.fn().mockReturnValue(null)
  render(<TextStylesDialog model={model} canEdit={canEdit} blockedReason="This model is read only." submit={submit} onClose={jest.fn()} />)
  return { submit, sent: () => submit.mock.calls.map((c) => c[0]) }
}

it('ticking View titles on sheets makes the open style their default', () => {
  const { sent } = open()
  fireEvent.click(screen.getByLabelText('View titles on sheets'))
  expect(sent()).toEqual([{ type: 'update_text_style', styleId: 'txt-annotation-3-32', defaultFor: ['view_title'] }])
})

it('saves a colour once, when it is picked, and shows it before that', () => {
  const { sent } = open()
  const colour = screen.getByLabelText('Colour')
  fireEvent.input(colour, { target: { value: '#1d4ed8' } })
  expect(screen.getByTestId('text-style-preview').innerHTML).toContain('fill="#1d4ed8"')
  expect(sent()).toEqual([])
  act(() => void colour.dispatchEvent(new Event('change', { bubbles: true })))
  expect(sent()).toEqual([{ type: 'update_text_style', styleId: 'txt-annotation-3-32', color: '#1d4ed8' }])
})

it('saves one letter option at a time, and says why a height is refused', () => {
  const { sent } = open()
  fireEvent.click(screen.getByRole('button', { name: 'Italic' }))
  expect(sent()).toEqual([{ type: 'update_text_style', styleId: 'txt-annotation-3-32', italic: true }])
  const height = screen.getByLabelText('Height on paper (mm)')
  fireEvent.change(height, { target: { value: '50' } })
  fireEvent.blur(height)
  expect(screen.getByRole('alert').textContent).toContain('from 1.2 to 20 mm')
  expect(sent()).toHaveLength(1)
})

it('forgets a value typed back to where it was, so a later change from elsewhere shows', () => {
  const at = (textSizeMm: number): ModelState => {
    const out = withUpgradePolicy(() => true, () => executeCommand(model, { type: 'update_text_style', styleId: 'txt-annotation-3-32', textSizeMm }))
    if (!out.ok) throw new Error(out.error.message)
    return out.model
  }
  const dialog = (m: ModelState) => <TextStylesDialog model={m} canEdit blockedReason="" submit={jest.fn().mockReturnValue(null)} onClose={jest.fn()} />
  const { rerender } = render(dialog(at(2.4)))
  const height = screen.getByLabelText('Height on paper (mm)')
  fireEvent.change(height, { target: { value: '5' } })
  fireEvent.change(height, { target: { value: '2.4' } })
  fireEvent.blur(height)
  rerender(dialog(at(12.7)))
  expect(screen.getByText('Capitals about 1/2" tall')).toBeTruthy()
  // Still typing when the next change arrives: the field and the preview both take it.
  fireEvent.change(screen.getByLabelText('Height on paper (mm)'), { target: { value: '5' } })
  rerender(dialog(at(6.4)))
  expect((screen.getByLabelText('Height on paper (mm)') as HTMLInputElement).value).toBe('6.4')
  expect(screen.getByText('Capitals about 1/4" tall')).toBeTruthy()
  rerender(dialog(at(12.7)))
  expect(screen.getByText('Capitals about 1/2" tall')).toBeTruthy()
})

it('leaves a finely set height alone when its field is only visited', () => {
  const fine = withUpgradePolicy(() => true, () => executeCommand(model, { type: 'update_text_style', styleId: 'txt-annotation-3-32', textSizeMm: 3.17512 }))
  if (!fine.ok) throw new Error(fine.error.message)
  const submit = jest.fn().mockReturnValue(null)
  render(<TextStylesDialog model={fine.model} canEdit blockedReason="" submit={submit} onClose={jest.fn()} />)
  const height = screen.getByLabelText('Height on paper (mm)')
  fireEvent.focus(height)
  fireEvent.blur(height)
  expect(submit).not.toHaveBeenCalled()
})

it('says why it cannot be edited', () => {
  open(false)
  expect(screen.getByText('This model is read only.')).toBeTruthy()
  expect((screen.getByLabelText('Colour') as HTMLInputElement).disabled).toBe(true)
})

it('previews a view title in every option of its style', () => {
  expect(textStylePreviewSvg(title)).toContain('>1  Level 1 Plan</text>')
  const styled = textStylePreviewSvg({ ...title, bold: true, italic: true, uppercase: true, fontFamily: 'Courier New', color: '#b91c1c', background: 'opaque' })
  const heading = /<text[^>]*>1 {2}LEVEL 1 PLAN<\/text>/.exec(styled)?.[0]
  for (const part of ['font-weight="bold"', 'font-style="italic"', 'Courier New', 'fill="#b91c1c"']) expect(heading).toContain(part)
})

it('shows more paper for large letters instead of cutting them off', () => {
  const height = (svg: string) => Number(/viewBox="0 0 [\d.]+ ([\d.]+)"/.exec(svg)?.[1])
  const scaleLine = (svg: string) => Number(/<text x="[\d.]+" y="([\d.]+)"[^>]*>SCALE:/.exec(svg)?.[1])
  const large = textStylePreviewSvg({ ...title, textSizeMm: 20 })
  expect(height(large)).toBeGreaterThan(height(textStylePreviewSvg(title)))
  expect(scaleLine(large)).toBeLessThan(height(large))
})

it('names heights in inches', () => {
  expect([2.4, 3.2, 3.5, 12.7, 25.4].map(inchHeight)).toEqual(['3/32"', '1/8"', '9/64"', '1/2"', '1"'])
})

it('the Annotate tab opens Text styles', () => {
  const openTextStyles = jest.fn()
  const ctx = { organization: { openTagStyles: jest.fn(), openTextStyles }, drafting: null } as unknown as BuildingModelRibbonContext
  const command = annotateTab(ctx, { id: 'select', label: 'Select', commands: [] }).groups.flatMap((g) => g.commands).find((c) => c.id === 'text-styles')
  expect(command?.disabledReason).toBeNull()
  command?.run?.()
  expect(openTextStyles).toHaveBeenCalledTimes(1)
})
