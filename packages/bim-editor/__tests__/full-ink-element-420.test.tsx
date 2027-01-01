/**
 * @jest-environment jsdom
 *
 * Right-click offers full ink for a greyed element and its normal look again; View properties lists the ones a view inks.
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, type BimElement, type Command, type ModelState, type ViewElement, type ViewProps } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { drawingMenuItems, fullInkInViewPatch, type DrawingMenuContext } from '../src/editor/views-sheets/context-menu/drawing-menu-items'
import { ViewPropertiesPanel } from '../src/editor/views-sheets/ViewPropertiesPanel'
import { TooltipProvider } from '../src/ui/tooltip'

const wall = { kind: 'wall', id: 'w1', revision: 1, levelId: 'L1', start: { x: 0, y: 0 }, end: { x: 3000, y: 0 }, thicknessMm: 150, heightMm: 2700, mark: 'W-1', partition: { discipline: 'architecture', level: 'Level 1' } } as unknown as BimElement
function scene(props: ViewProps) {
  const view = { kind: 'view', id: 'v', revision: 1, name: 'M-101', viewType: 'floor_plan', cropMin: { x: -1, y: -1 }, cropMax: { x: 5000, y: 5000 }, props } as unknown as ViewElement
  const model = { modelId: 'm', revision: 1, elements: { w1: wall, v: view }, connections: [], settings: DEFAULT_SETTINGS } as unknown as ModelState
  const ctx: DrawingMenuContext = { model, view, onSheet: false, canEdit: true, blockedReason: 'Read-only', canSelect: true, canCreateSimilar: true, canAddView: false }
  const item = (more: Partial<DrawingMenuContext> = {}) => drawingMenuItems({ kind: 'element', elementId: 'w1' }, { ...ctx, ...more }).items.find((i) => i.id === 'full_ink_in_view')
  return { view, model, item }
}

test('a greyed element can go to full ink, one already in ink says why not, and a reader is refused', () => {
  const grey = scene({ discipline: 'mechanical' })
  expect(grey.item()).toMatchObject({ label: 'Full ink in view' })
  expect(grey.item()).not.toHaveProperty('disabledReason')
  expect(grey.item({ canEdit: false })).toMatchObject({ disabledReason: 'Read-only' })
  expect(scene({ discipline: 'architecture' }).item()).toMatchObject({ disabledReason: "W-1 isn't greyed in this view." })
})

test('an inked element is offered its normal look again', () => {
  const inked = scene({ discipline: 'mechanical', fullInkElementIds: ['w0', 'w1'] })
  expect(inked.item()).toMatchObject({ label: 'Use normal ink in view' })
  expect(fullInkInViewPatch(inked.view, wall)).toEqual({ fullInkElementIds: ['w0'] })
  expect(fullInkInViewPatch(scene({}).view, wall)).toEqual({ fullInkElementIds: ['w1'] })
})

test('View properties lists them and resets one or all', async () => {
  jest.useFakeTimers()
  const { view, model } = scene({ discipline: 'mechanical', fullInkElementIds: ['w0', 'w1'] })
  const sent: Command[] = []
  render(
    <EditorHostProvider host={createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })}><TooltipProvider>
      <ViewPropertiesPanel view={view} canEdit blockedReason="Read-only" submit={(c) => { sent.push(c); return null }} references={[]} display="drawing" onDisplay={jest.fn()} onRename={jest.fn()} elements={model.elements} />
    </TooltipProvider></EditorHostProvider>,
  )
  if (!screen.queryByRole('button', { name: /Reset ink for w0/ })) fireEvent.click(screen.getByRole('button', { name: /Full ink elements/ }))
  fireEvent.click(screen.getByRole('button', { name: /Reset ink for w0/ }))
  jest.runOnlyPendingTimers()
  expect(sent).toEqual([{ type: 'set_view_properties', viewId: 'v', props: { fullInkElementIds: ['w1'] } }])
  jest.useRealTimers()
})
