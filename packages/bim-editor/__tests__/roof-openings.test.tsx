/**
 * Cutting a roof in the editor: two corners in plan cut a roof of any slope, and Properties lists the openings with
 * level sizes to type or close. Fails on the code before it: there was no tool that cut a roof, and Properties called
 * every sloping roof flat.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { asRoof } from '@permitzip/bim-pack-architecture'
import type { Command, Vec2 } from '@permitzip/bim-kernel'
import { twoLevels } from '../../bim-kernel/__tests__/a13a-fixtures'
import { ArchitectureProperties } from '../src/editor/architecture/ArchitectureProperties'
import { toolById } from '../src/editor/architecture/tools/catalog'
import { clickDraft, draftHint, hoverDraft, keyDraft, startDraft, type DraftContext } from '../src/editor/architecture/tools/draft'
import { openingSize, resizeOpening } from '../src/editor/architecture/tools/roof-opening'

const IN = 25.4

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  installFirstPartyAddOns()
})

function roofed(form: string) {
  const m = twoLevels('roof-openings')
  m.ok({ type: 'create_element', kind: 'architecture.roof', elementId: 'roof', levelId: 'L2', size: { thicknessMm: 200 },
    placement: { kind: 'area', outline: [{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 8000 }, { x: 0, y: 8000 }] },
    values: { 'architecture.roof_form': form, ...(form === 'flat' ? {} : { 'architecture.roof_slope_rise': 1 / 12, 'architecture.roof_slope_direction_deg': 90 }) } })
  const roof = () => asRoof(m.head.elements.roof!)
  const ctx = (levelId = 'L2'): DraftContext => ({ elements: m.head.elements, levelId, newId: (p) => p })
  /** Click the tool's two corners; the edit it sends, if any. */
  const cut = (a: Vec2, b: Vec2): Command | null => clickDraft(clickDraft(startDraft(toolById('roof_opening')!), ctx(), a, []).draft, ctx(), b, []).command
  return { m, roof, ctx, cut }
}

it.each(['flat', 'shed', 'gable', 'hip'])('cuts a %s roof between two corners in plan, and keeps its slope and other openings', (form) => {
  const { m, roof, cut } = roofed(form)
  const before = roof()
  // The second one lies across the ridge, its corners clicked from the far one back.
  for (const [a, b] of [[{ x: 1000, y: 1000 }, { x: 2200, y: 1900 }], [{ x: 7000, y: 4500 }, { x: 6000, y: 3500 }]] as const) {
    const command = cut(a, b)
    if (!command) throw new Error('Nothing cut')
    m.ok({ ...command })
  }
  expect(roof()).toEqual({ ...before, holes: [
    [{ x: 1000, y: 1000 }, { x: 2200, y: 1000 }, { x: 2200, y: 1900 }, { x: 1000, y: 1900 }],
    [{ x: 6000, y: 3500 }, { x: 7000, y: 3500 }, { x: 7000, y: 4500 }, { x: 6000, y: 4500 }],
  ] })
})

it('says what to point at off the roof or on another level, how sizes are measured, and drops a started corner on Esc', () => {
  const { ctx } = roofed('gable')
  const tool = startDraft(toolById('roof_opening')!)
  const off = clickDraft(tool, ctx(), { x: 20000, y: 0 }, [])
  expect(off).toMatchObject({ command: null, draft: { chain: { points: [] }, roof: { ok: false } } })
  expect(draftHint(off.draft)).toMatch(/Point at a roof drawn on this level/)
  expect(draftHint(hoverDraft(tool, ctx('L1'), { x: 1000, y: 1000 }, []))).toMatch(/plan of its own level/)
  const started = clickDraft(tool, ctx(), { x: 1000, y: 1000 }, []).draft
  expect(draftHint(started)).toMatch(/level, as a curb is measured, not along the slope/)
  // The same corner again, a typed digit and Enter cut nothing.
  expect(clickDraft(started, ctx(), { x: 1000, y: 1000 }, []).command).toBeNull()
  expect(keyDraft(keyDraft(started, ctx(), '5', null).draft, ctx(), 'Enter', { x: 3000, y: 3000 })).toMatchObject({ command: null, draft: started })
  expect(keyDraft(started, ctx(), 'Escape', null)).toMatchObject({ command: null, finish: true, draft: { chain: { points: [] } } })
})

it('resizes a turned opening about its middle, and leaves other shapes alone', () => {
  const c = Math.SQRT1_2
  const turned = [[-500, -300], [500, -300], [500, 300], [-500, 300]].map(([x = 0, y = 0]) => ({ x: 4000 + x * c - y * c, y: 3000 + x * c + y * c }))
  expect(openingSize(turned)).toEqual({ widthMm: expect.closeTo(1000, 6), depthMm: expect.closeTo(600, 6) })
  const next = resizeOpening(turned, { widthMm: 1200, depthMm: 600 })!
  expect(openingSize(next)).toEqual({ widthMm: expect.closeTo(1200, 1), depthMm: expect.closeTo(600, 1) })
  expect((next[0]!.x + next[2]!.x) / 2).toBeCloseTo(4000, 2)
  expect(openingSize([{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 500, y: 900 }])).toBeNull()
  expect(openingSize([{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1200, y: 500 }, { x: 200, y: 500 }])).toBeNull()
})

it('lists the openings in Properties: a typed level size, a refusal in words, and Close', () => {
  const { m, roof, cut } = roofed('gable')
  const panel = (blocked: string | null = null) => (
    <ArchitectureProperties model={m.head} selectedIds={['roof']} editBlocked={blocked} notify={jest.fn()}
      submit={(command) => { try { m.ok({ ...command }); return null } catch (e) { return (e as Error).message } }} />
  )
  const ui = render(panel())
  expect(screen.getByTestId('architecture-roof-properties')).toHaveTextContent('1 in 12')
  expect(screen.getByTestId('architecture-roof-openings-words')).toHaveTextContent('Roof opening')
  m.ok({ ...cut({ x: 1000, y: 1000 }, { x: 1000 + 48 * IN, y: 1000 + 30 * IN })! })
  ui.rerender(panel())
  const width = () => screen.getByLabelText('Opening 1 width')
  expect(width()).toHaveValue(`4'-0"`)
  expect(screen.getByTestId('architecture-roof-openings-words')).toHaveTextContent('not along the slope')
  fireEvent.change(width(), { target: { value: '47 1/4"' } })
  fireEvent.blur(width())
  ui.rerender(panel())
  expect(openingSize(roof()!.holes![0]!)).toEqual({ widthMm: expect.closeTo(47.25 * IN, 1), depthMm: expect.closeTo(30 * IN, 1) })
  // Wider than the roof: refused, the opening stays.
  const was = roof()
  fireEvent.change(width(), { target: { value: `100'` } })
  fireEvent.blur(width())
  expect(screen.getByTestId('architecture-roof-openings-words')).toHaveTextContent(/strictly inside the outline/)
  expect(roof()).toEqual(was)
  ui.rerender(panel('Read only'))
  expect(screen.getByRole('button', { name: 'Close opening 1' })).toBeDisabled()
  ui.rerender(panel())
  fireEvent.click(screen.getByRole('button', { name: 'Close opening 1' }))
  expect(roof()?.holes ?? []).toEqual([])
})

it('shows the pitch of a roof in a metric model in percent or degrees', () => {
  const { m } = roofed('gable')
  m.ok({ type: 'set_model_unit_system', unitSystem: 'metric', expected: 'imperial' })
  render(<ArchitectureProperties model={m.head} selectedIds={['roof']} editBlocked={null} notify={jest.fn()} submit={() => null} />)
  expect(screen.getByTestId('architecture-roof-properties')).toHaveTextContent('Pitch8.33%')
})
