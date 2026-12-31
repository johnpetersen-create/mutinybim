/**
 * @jest-environment jsdom
 *
 * The whole editor, on a 3D view that follows a view template: the Realistic button and the right-click menu. Only the
 * wire and the WebGL viewer are replaced.
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as THREE from 'three'
import { asRevision, DEFAULT_SETTINGS, type ModelState } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { BuildingModelSurface } from '../src/editor/BuildingModelSurface'
import { ModelSession } from '../src/editor/model-session'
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

const mockToasts = jest.fn()
jest.mock('sonner', () => {
  const say = (message: unknown) => void mockToasts(message)
  return { Toaster: () => null, toast: Object.assign(say, { info: say, error: say, success: say, warning: say, dismiss: () => undefined }) }
})

const WHY = 'Controlled by view template "Frame only". Edit template or detach to change here.'
const meta = { version: 0, authoredRev: {} }
const modelWith = (templateProps: object | null): ModelState => ({
  modelId: 'templated-surface', revision: asRevision(1), connections: [], settings: DEFAULT_SETTINGS,
  elements: {
    L1: { ...meta, id: 'L1', kind: 'level', name: 'Level 1', elevationMm: 0 },
    w: { ...meta, id: 'w', kind: 'wall', levelId: 'L1', start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, thicknessMm: 200, heightMm: 2700, partition: { level: 'Level 1', zone: 'Z1', discipline: 'architecture' } },
    ...(templateProps ? { vt: { ...meta, id: 'vt', kind: 'view_template', name: 'Frame only', locks: ['category_overrides', 'visual_style'], props: templateProps, partition: { level: 'project', zone: 'documents', discipline: 'architecture' } } } : {}),
    v: { ...meta, id: 'v', kind: 'view', name: 'Frame', viewType: 'three_d', cropMin: { x: -9000, y: -9000 }, cropMax: { x: 9000, y: 9000 }, props: templateProps ? { viewTemplateId: 'vt' } : {}, partition: { level: 'project', zone: 'documents', discipline: 'architecture' } },
  },
}) as unknown as ModelState

afterEach(() => {
  jest.restoreAllMocks()
  mockToasts.mockClear()
})

async function open(templateProps: object | null) {
  const model = modelWith(templateProps)
  const style = { drawn: 'shaded_edges' }
  const calls: Record<string, unknown> = {
    setVisualStyle: (next: string) => { style.drawn = next },
    getVisualStyle: () => style.drawn,
    scene: new THREE.Scene(),
    colors: {},
    sceneExtentMm: async () => null,
    orientation: () => ({ azimuth: 0, polar: Math.PI / 2 }),
    camera3dState: () => null,
  }
  const viewer = new Proxy(calls, {
    get: (target, name) => {
      if (typeof name !== 'string' || name === 'then') return undefined
      return target[name] ?? (/^on[A-Z]/.test(name) ? () => () => undefined : () => undefined)
    },
  }) as unknown as ModelViewer3D
  type Inside = { viewer: ModelViewer3D | null; accepted: ModelState; view: ModelState; events: { onModel(a: ModelState, b: ModelState, c: null): void; onStatus(s: string): void; onSelection(s: unknown): void } }
  let session: Inside | undefined
  jest.spyOn(ModelSession.prototype, 'open').mockImplementation(async function (this: ModelSession) {
    session = this as unknown as Inside
    Object.assign(session, { viewer, accepted: model, view: model })
    session.events.onStatus('live')
    session.events.onModel(model, model, null)
  })
  const submitted = jest.spyOn(ModelSession.prototype, 'submitCommand').mockReturnValue(null)
  render(
    <MutinyThemeProvider>
      <EditorHostProvider host={createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:1/sync' })}>
        <TooltipProvider>
          <BuildingModelSurface projectId={model.modelId} projectName="Example" userId="u1" userName="Sam" initialView="3d" openViewId="v" />
        </TooltipProvider>
      </EditorHostProvider>
    </MutinyThemeProvider>,
  )
  await waitFor(() => {
    // The toolbar can render while the editor is still loading the viewer.
    expect(session?.viewer).toBe(viewer)
    expect(screen.getAllByTestId('atmosphere-controls-trigger').length).toBeGreaterThan(0)
  }, { timeout: 60_000 })
  return {
    viewerMethods: calls,
    style,
    submitted,
    said: () => mockToasts.mock.calls.map(([message]) => String(message)),
    /** Select the wall and right-click the canvas. */
    async menu() {
      // The light popover gives the focus back as it closes, which would close the menu.
      if (screen.queryByTestId('atmosphere-controls-popover')) fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
      await waitFor(() => expect(screen.queryByTestId('atmosphere-controls-popover')).toBeNull())
      act(() => session?.events.onSelection({ kind: 'authored', element: model.elements['w' as keyof typeof model.elements] }))
      const canvas = screen.getByTestId('building-model-canvas')
      // jsdom has no PointerEvent, so a mouse event carries the button and the place.
      const right = (type: string, buttons: number) => fireEvent(canvas, new MouseEvent(type, { bubbles: true, cancelable: true, button: 2, buttons, clientX: 50, clientY: 50 }))
      right('pointerdown', 2)
      right('pointerup', 0)
      return screen.findByTestId('context-hide-category-in-view', {}, { timeout: 20_000 })
    },
    async pressRealistic() {
      const [trigger] = screen.getAllByTestId('atmosphere-controls-trigger')
      if (!screen.queryByTestId('style-realistic-option')) fireEvent.click(trigger!)
      const option = await screen.findByTestId('style-realistic-option')
      fireEvent.click(option)
      return screen.findByTestId('style-realistic-option')
    },
  }
}

test("under a template: Realistic changes the screen and saves nothing, and Hide category is greyed out with the reason", async () => {
  const { style, submitted, said, menu, pressRealistic } = await open({ visualStyle: 'hidden_line', hiddenCategories: ['grids'] })
  await waitFor(() => expect(style.drawn).toBe('hidden_line'))
  const option = await pressRealistic()
  expect(style.drawn).toBe('realistic')
  expect(option).toHaveAttribute('data-state', 'on')
  expect(said()).toContain(`Showing Frame realistic here only. ${WHY}`)
  expect(submitted).not.toHaveBeenCalled()

  // Saving the light still works here: this template doesn't set it.
  fireEvent.click(screen.getByTestId('atmosphere-save-to-view'))
  expect(submitted).toHaveBeenCalledTimes(1)
  submitted.mockClear()

  const category = await menu()
  expect(category).toHaveAttribute('data-disabled')
  expect(screen.getByTestId('context-visibility-why')).toHaveTextContent(WHY)
  expect(screen.getByTestId('context-hide-element-in-view')).not.toHaveAttribute('data-disabled')
  fireEvent.click(category)
  expect(submitted).not.toHaveBeenCalled()
}, 120_000)

test('a template that sets the light: Save to View says why it saves nothing', async () => {
  const { submitted, said, pressRealistic } = await open({ atmosphere: { darkness: 0.5 } })
  await pressRealistic()
  submitted.mockClear()
  mockToasts.mockClear()
  fireEvent.click(screen.getByTestId('atmosphere-save-to-view'))
  expect(submitted).not.toHaveBeenCalled()
  expect(said()).toEqual([WHY])
}, 120_000)

test('Save to View says why nothing was saved, and says it saved only when it did', async () => {
  const { submitted, said, pressRealistic } = await open(null)
  const save = (refusal: string | null) => {
    submitted.mockReturnValue(refusal)
    mockToasts.mockClear()
    fireEvent.click(screen.getByTestId('atmosphere-save-to-view'))
    return said()
  }
  await pressRealistic()
  expect(save('That image address is too long.')).toEqual(['That image address is too long.'])
  expect(save(null)).toContain('Saved atmosphere to "Frame"')
}, 120_000)

test('with no template both save on the view, as before', async () => {
  const { style, submitted, menu, pressRealistic } = await open(null)
  await pressRealistic()
  expect(style.drawn).toBe('realistic')
  expect(submitted.mock.calls[0]?.[0]).toEqual({ type: 'set_view_properties', viewId: 'v', props: { visualStyle: 'realistic' } })
  submitted.mockClear()
  fireEvent.click(await menu())
  expect(submitted.mock.calls[0]?.[0]).toEqual({ type: 'set_view_properties', viewId: 'v', props: { hiddenCategories: ['walls'] } })
}, 120_000)

test('classic walk releases movement and look when a field consumes keyup', async () => {
  const { viewerMethods } = await open(null)
  const walkKey = jest.fn()
  const lookKey = jest.fn(() => true)
  Object.assign(viewerMethods, { walking: () => true, walkKey, lookKey })
  const field = document.body.appendChild(document.createElement('input'))
  try {
    field.addEventListener('keyup', e => e.stopPropagation())
    fireEvent.keyDown(document.body, { code: 'KeyW', key: 'w' })
    fireEvent.keyDown(document.body, { code: 'ArrowLeft', key: 'ArrowLeft' })
    expect(walkKey).toHaveBeenCalledWith('KeyW', true)
    expect(lookKey).toHaveBeenCalledWith('ArrowLeft', true, false)
    field.focus()
    fireEvent.keyUp(field, { code: 'KeyW', key: 'w' })
    fireEvent.keyUp(field, { code: 'ArrowLeft', key: 'ArrowLeft' })
    expect(walkKey).toHaveBeenCalledWith('KeyW', false)
    expect(lookKey).toHaveBeenCalledWith('ArrowLeft', false)
  } finally {
    field.remove()
  }
}, 120_000)
