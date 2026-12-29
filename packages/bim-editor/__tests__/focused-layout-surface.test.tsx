/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { asRevision, DEFAULT_SETTINGS, type ModelState } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { BuildingModelSurface } from '../src/editor/BuildingModelSurface'
import { loadAddOns } from '../src/contracts/building-model/add-ons'
import { ModelSession } from '../src/editor/model-session'
import { writeLastOpenItem, writeOpenTabs } from '../src/editor/views-sheets/last-open-view'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

afterEach(() => jest.restoreAllMocks())

it('the surface filters unused tabs after switching to Focused and reopening, then restores Full', async () => {
  // Replace only the wire and WebGL startup. In particular, do not supply a layout provider around the surface.
  await loadAddOns()
  const model: ModelState = { modelId: 'focus-surface', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const opened = jest.spyOn(ModelSession.prototype, 'open').mockImplementation(async function (this: ModelSession) {
    this['events'].onModel(model, model, null)
  })
  const local = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:1/sync' })
  const host = { ...local, session: { ...local.session, openConfig: async () => ({ references: [], authority: null }) } }
  const open = () => render(
    <MutinyThemeProvider>
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <BuildingModelSurface projectId={model.modelId} projectName="Example" userId="u1" userName="Sam" initialView="3d" />
        </TooltipProvider>
      </EditorHostProvider>
    </MutinyThemeProvider>,
  )
  const choose = async (layout: string) => {
    fireEvent.click(screen.getByTestId('appearance'))
    fireEvent.click(await screen.findByTestId('layout-' + layout))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  }
  const first = open()
  await waitFor(() => expect(opened).toHaveBeenCalled(), { timeout: 8000 })
  expect(screen.getByTestId('ribbon-tab-manage')).toBeInTheDocument()
  await choose('focused')
  await waitFor(() => expect(screen.queryByTestId('ribbon-tab-manage')).toBeNull())
  fireEvent.keyDown(screen.getByTestId('ribbon-disciplines'), { key: 'ArrowDown' })
  expect(await screen.findByTestId('ribbon-more-tab-mechanical')).toBeInTheDocument()
  first.unmount()
  open()
  await waitFor(() => expect(opened).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(screen.queryByTestId('ribbon-tab-manage')).toBeNull())
  await choose('full')
  expect(await screen.findByTestId('ribbon-tab-manage')).toBeInTheDocument()
}, 60000)

it.each([false, true])('a configured 3D opening overrides a saved plan only when requested (%s)', async preferInitial3D => {
  await loadAddOns()
  const model: ModelState = { modelId: 'opening-card-' + preferInitial3D, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const scope = { projectId: model.modelId, userId: 'u1' }
  const plan = { kind: 'model', mode: 'plan' } as const
  writeOpenTabs(scope, [plan])
  writeLastOpenItem(scope, plan)
  jest.spyOn(ModelSession.prototype, 'open').mockImplementation(async function (this: ModelSession) {
    this['events'].onModel(model, model, null)
  })
  const local = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:1/sync' })
  const host = { ...local, session: { ...local.session, openConfig: async () => ({ references: [], authority: null }) } }
  render(
    <MutinyThemeProvider>
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <BuildingModelSurface projectId={model.modelId} projectName="Example" userId="u1" userName="Sam" initialView="3d" preferInitial3D={preferInitial3D} />
        </TooltipProvider>
      </EditorHostProvider>
    </MutinyThemeProvider>,
  )
  const restored = await screen.findByTestId('document-tab-model:plan', {}, { timeout: 8000 })
  expect(restored).toHaveAttribute('data-active', preferInitial3D ? 'false' : 'true')
  if (preferInitial3D) expect(screen.getByTestId('document-tab-model:3d')).toHaveAttribute('data-active', 'true')
}, 60000)
