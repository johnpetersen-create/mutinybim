/**
 * @jest-environment jsdom
 *
 * Settings a view template holds, changed from outside the properties panel. The live model follows the template, so a value
 * saved on the view under it would show nowhere: the Realistic button switches what is on screen and saves nothing, and
 * Hide category and Save to View say what the panel says.
 */
import '@testing-library/jest-dom'
import { act, render, renderHook, screen } from '@testing-library/react'
import type { ModelState, ViewElement } from '@permitzip/bim-kernel'
import { useVisualStyle } from '../src/editor/use-visual-style'
import { SelectionContextMenu } from '../src/editor/views-sheets/SelectionContextMenu'
import { templateHolds } from '../src/editor/views-sheets/template-lock'

const WHY = 'Controlled by view template "Frame only". Edit template or detach to change here.'
const view = (props: object, id = 'v', name = 'Frame') => ({ id, kind: 'view', name, viewType: 'three_d', props }) as unknown as ViewElement
const elements = (locks: readonly string[], props: object) => ({ vt: { id: 'vt', kind: 'view_template', name: 'Frame only', locks, props } }) as unknown as ModelState['elements']
const BOUND = { viewTemplateId: 'vt' }

describe('which settings a template holds', () => {
  it('holds only what it locks and sets', () => {
    const locked = elements(['category_overrides'], { hiddenCategories: ['walls'], atmosphere: { darkness: 0.5 } })
    expect(templateHolds(locked, view(BOUND), 'hiddenCategories')).toBe(WHY)
    // In the locked group, but the template leaves it unset: the view's own value counts, live and in print.
    expect(templateHolds(locked, view(BOUND), 'categoryOverrides')).toBeNull()
    // Set, but its group isn't locked.
    expect(templateHolds(locked, view(BOUND), 'atmosphere')).toBeNull()
    expect(templateHolds(locked, view({}), 'hiddenCategories')).toBeNull()
    expect(templateHolds({}, view(BOUND), 'hiddenCategories')).toBeNull()
  })

  it('Hide category is greyed out with the reason, and Hide in this view still works', () => {
    render(
      <SelectionContextMenu
        at={{ x: 10, y: 10 }}
        onClose={jest.fn()}
        selectionLabel="Wall"
        visibility={{
          hideElement: { label: 'Hide in this view', blocked: null, run: jest.fn() },
          hideCategory: { label: 'Hide category (Walls) in this view', blocked: templateHolds(elements(['category_overrides'], { hiddenCategories: ['grids'] }), view(BOUND), 'hiddenCategories'), run: jest.fn() },
        }}
      />,
    )
    expect(screen.getByTestId('context-hide-category-in-view')).toHaveAttribute('data-disabled')
    expect(screen.getByTestId('context-hide-element-in-view')).not.toHaveAttribute('data-disabled')
    expect(screen.getByText(WHY)).toBeInTheDocument()
  })
})

describe('the Realistic button', () => {
  const open = (first: { view: ViewElement | null; elements: ModelState['elements'] }) => {
    let drawn = 'shaded_edges'
    const viewer = { setVisualStyle: jest.fn((style: string) => { drawn = style }), setWalkVisualStyle: jest.fn(), getVisualStyle: () => drawn as 'realistic' }
    const submit = jest.fn(() => null)
    const say = jest.fn()
    const hook = renderHook((shown: typeof first) => useVisualStyle({ viewer, walking: false, ...shown }), { initialProps: first })
    return { ...hook, viewer, submit, say, drawn: () => drawn, press: () => act(() => hook.result.current.toggle(submit, say)) }
  }
  const STYLED = elements(['visual_style'], { visualStyle: 'hidden_line' })

  it("draws the template's style, not the one saved under it", () => {
    const { drawn, viewer } = open({ view: view({ ...BOUND, visualStyle: 'realistic' }), elements: STYLED })
    expect(drawn()).toBe('hidden_line')
    // The template chose a style, so a walk keeps it.
    expect(viewer.setWalkVisualStyle).toHaveBeenLastCalledWith(null)
  })

  it("switches a templated view here only: nothing is saved, the button shows what is on screen, and off goes back to the template's style", () => {
    const { result, press, drawn, submit, say } = open({ view: view(BOUND), elements: STYLED })
    press()
    expect([drawn(), result.current.realistic]).toEqual(['realistic', true])
    expect(say).toHaveBeenCalledWith(`Showing Frame realistic here only. ${WHY}`)
    press()
    expect([drawn(), result.current.realistic]).toEqual(['hidden_line', false])
    expect(submit).not.toHaveBeenCalled()
    expect(say).toHaveBeenCalledTimes(1)
  })

  it('switches a view its template draws realistic to shaded, here only', () => {
    const { result, press, drawn, submit, say } = open({ view: view(BOUND), elements: elements(['visual_style'], { visualStyle: 'realistic' }) })
    expect(result.current.realistic).toBe(true)
    press()
    expect([drawn(), result.current.realistic]).toEqual(['shaded_edges', false])
    expect(say).toHaveBeenCalledWith(`Showing Frame shaded here only. ${WHY}`)
    press()
    expect([drawn(), result.current.realistic]).toEqual(['realistic', true])
    expect(submit).not.toHaveBeenCalled()
  })

  it('keeps the choice through an edit elsewhere in the model', () => {
    const { press, drawn, rerender } = open({ view: view(BOUND), elements: STYLED })
    press()
    rerender({ view: view(BOUND), elements: { ...STYLED } })
    expect(drawn()).toBe('realistic')
  })

  it.each([
    ['another view opens', { view: view(BOUND, 'other'), elements: STYLED }, 'hidden_line'],
    ['a drawing or the free model takes its place', { view: null, elements: STYLED }, 'shaded_edges'],
    ['the template is detached', { view: view({ visualStyle: 'hidden_line' }), elements: STYLED }, 'hidden_line'],
    ["the template's style changes", { view: view(BOUND), elements: elements(['visual_style'], { visualStyle: 'shaded' }) }, 'shaded'],
  ])('drops the choice when %s, and it stays dropped', (_when, next, style) => {
    const first = { view: view(BOUND), elements: STYLED }
    const { press, drawn, rerender } = open(first)
    press()
    rerender(next)
    expect(drawn()).toBe(style)
    rerender(first)
    expect(drawn()).toBe('hidden_line')
  })

  it("saves on a view whose template doesn't hold the style, and not for someone who can't edit", () => {
    const { press, submit, say, result, drawn } = open({ view: view(BOUND), elements: elements(['discipline'], { discipline: 'structure', visualStyle: 'hidden_line' }) })
    press()
    expect(submit).toHaveBeenCalledWith({ type: 'set_view_properties', viewId: 'v', props: { visualStyle: 'realistic' } }, 'set Frame visual style to realistic')
    expect([say.mock.calls.length, drawn()]).toEqual([0, 'realistic'])
    submit.mockClear()
    act(() => result.current.toggle(null, say))
    expect(submit).not.toHaveBeenCalled()
  })
})
