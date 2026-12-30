import { act, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from '@permitzip/bim-kernel'
import { TooltipProvider } from '../src/ui/tooltip'
import { NewViewOrSheetMenu, ViewsSheetsPanel } from '../src/editor/views-sheets/LazyViewsSheetsPanel'

// jsdom has no layout observer; the menu uses it only to measure its trigger.
const previousObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
beforeAll(() => Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class { observe() {} unobserve() {} disconnect() {} } }))
afterAll(() => { if (previousObserver) Object.defineProperty(globalThis, 'ResizeObserver', previousObserver); else Reflect.deleteProperty(globalThis, 'ResizeObserver') })

function modelWithSheet(): ModelState {
  const model: ModelState = { modelId: 'lazy-browser', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const result = withUpgradePolicy(() => true, () => executeCommand(model, { type: 'create_sheet', sheetId: 'm101', number: 'M1.01', name: 'Cooling plan' }))
  if (!result.ok) throw new Error(result.error.message)
  return result.model
}

test('deferred browser loads real rows, preserves search on parent updates and forwards actions', async () => {
  const model = modelWithSheet(), onOpen = jest.fn(), onRequest = jest.fn()
  const browser = (canEdit: boolean) => <TooltipProvider>
    <NewViewOrSheetMenu onRequest={onRequest} canEdit={canEdit} blockedReason="Read only" />
    <ViewsSheetsPanel headerless model={model} canEdit={canEdit} blockedReason="Read only" open={{ kind: 'model', mode: '3d' }} onOpen={onOpen} onRequest={onRequest} />
  </TooltipProvider>
  const view = render(browser(true))
  expect(screen.getByText('Loading views and sheets…')).toBeInTheDocument()
  expect(screen.getByRole('status', { name: 'Loading view actions…' })).toBeInTheDocument()
  // Await the real chunk and React's Suspense update before querying the panel.
  // A cold module transform on a busy runner can exceed the DOM polling window.
  await act(async () => { await import('../src/editor/views-sheets/ViewsSheetsPanel') })
  const search = screen.getByRole('searchbox', { name: 'Search views and sheets' })
  fireEvent.change(search, { target: { value: 'cooling' } })
  fireEvent.click(within(screen.getByTestId('sheet-row-M1.01')).getByText('M1.01'))
  expect(onOpen).toHaveBeenCalledWith({ kind: 'sheet', id: 'm101' })
  view.rerender(browser(false))
  expect(search).toHaveValue('cooling')
  fireEvent.keyDown(screen.getByRole('button', { name: 'New view or sheet' }), { key: 'Enter' })
  const action = await screen.findByRole('menuitem', { name: 'Floor plan for a level' })
  expect(action).toHaveAttribute('data-disabled')
  fireEvent.click(action)
  expect(onRequest).not.toHaveBeenCalled()
  fireEvent.keyDown(action, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
  view.rerender(browser(true))
  fireEvent.keyDown(screen.getByRole('button', { name: 'New view or sheet' }), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Floor plan for a level' }))
  expect(onRequest).toHaveBeenCalledWith({ kind: 'new_view', viewType: 'floor_plan' })
})

test('a contributed 3D action opens the matching result while the title still opens its plan in read-only mode', async () => {
  const make = (model: ModelState, id: string) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, {
      type: 'create_view', viewId: id, viewType: 'floor_plan', name: 'Sample ' + id,
      props: { level: 'Level 1', scale: 50 }, crop: { min: { x: 0, y: 0 }, max: { x: 4000, y: 4000 } },
    }))
    if (!result.ok) throw new Error(result.error.message)
    return result.model
  }
  const model = make(make(modelWithSheet(), 'alpha'), 'beta')
  const onOpen = jest.fn(), onOpenPlayback = jest.fn(), onRequest = jest.fn()
  render(<TooltipProvider>
    <ViewsSheetsPanel model={model} canEdit={false} blockedReason="Read only" open={{ kind: 'model', mode: 'plan' }}
      playbackForView={v => v.id === 'beta' ? { label: '3D CFD', railId: 'example' } : null}
      onOpen={onOpen} onRequest={onRequest} onOpenPlayback={onOpenPlayback} />
  </TooltipProvider>)
  fireEvent.change(await screen.findByRole('searchbox', { name: 'Search views and sheets' }), { target: { value: 'Sample' } })
  const actions = screen.getAllByRole('button', { name: /Open 3D CFD/ })
  expect(actions).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Open 3D CFD playback for Sample beta' }))
  expect(onOpenPlayback).toHaveBeenCalledWith('example', 'beta')
  expect(onOpen).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Sample beta'))
  expect(onOpen).toHaveBeenCalledWith({ kind: 'view', id: 'beta' })
  expect(onRequest).not.toHaveBeenCalled()
})
