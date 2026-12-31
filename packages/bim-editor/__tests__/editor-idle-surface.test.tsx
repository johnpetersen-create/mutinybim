/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import type { ReactElement } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { asElementId, asRevision, DEFAULT_SETTINGS, DOCUMENT_ZONE, type ModelState, type Sheet, type ViewElement, type Viewport } from '@permitzip/bim-kernel'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { clientOnly, ClientOnlyScope, usePendingClientOnly } from '../src/client-only'
import { BuildingModelSurface } from '../src/editor/BuildingModelSurface'
import { useFontsReady } from '../src/editor/use-fonts-ready'
import { loadAddOns } from '../src/contracts/building-model/add-ons'
import { ModelSession } from '../src/editor/model-session'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

type Deferred<T> = {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
  readonly reject: (reason?: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function modelWithSheet(modelId: string): ModelState {
  const levelId = asElementId('level-1')
  const viewId = asElementId('view-plan-1')
  const sheetId = asElementId('sheet-a101')
  const viewportId = asElementId('vp-a101-1')
  const docPartition = { level: 'project', zone: DOCUMENT_ZONE, discipline: 'architecture' as const }
  const view: ViewElement = {
    id: viewId,
    kind: 'view',
    version: 1,
    authoredRev: {},
    partition: docPartition,
    name: 'Level 1 Plan',
    viewType: 'floor_plan',
    cropMin: { x: 0, y: 0 },
    cropMax: { x: 10_000, y: 8_000 },
    props: { level: 'Level 1', scale: 48 },
  }
  const sheet: Sheet = {
    id: sheetId,
    kind: 'sheet',
    version: 1,
    authoredRev: {},
    partition: docPartition,
    number: 'A-101',
    title: 'Floor Plan',
    viewIds: [viewId],
  }
  const viewport: Viewport = {
    id: viewportId,
    kind: 'viewport',
    version: 1,
    authoredRev: {},
    partition: docPartition,
    sheetId,
    viewId,
    center: { x: 300, y: 250 },
    size: { x: 250, y: 180 },
    scale: 48,
  }
  return {
    modelId,
    revision: asRevision(1),
    elements: {
      [levelId]: { id: levelId, kind: 'level', version: 1, authoredRev: {}, name: 'Level 1', elevationMm: 0 },
      [viewId]: view,
      [sheetId]: sheet,
      [viewportId]: viewport,
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  }
}

afterEach(() => {
  jest.restoreAllMocks()
})

describe('BuildingModelSurface data-mutiny-idle readiness attribute', () => {
  it('turns false with loading-sheet while a sheet loads its linked background and turns true after', async () => {
    await loadAddOns()
    const model = modelWithSheet('idle-sheet-test')
    const cutGate = deferred<ReturnType<typeof jsonAnswer>>()
    let capturedSession: ModelSession | null = null

    jest.spyOn(ModelSession.prototype, 'open').mockImplementation(async function (this: ModelSession) {
      capturedSession = this
      this['events'].onStatus('live')
      this['events'].onModel(model, model, null)
      this['events'].onPhase('')
    })

    const local = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:1/sync' })
    const host = {
      ...local,
      session: {
        ...local.session,
        openConfig: async () => ({
          references: [{ id: 'ref-arch', label: 'Architecture', url: '/ref.frag', format: 'fragments' as const, discipline: 'architecture' as const, bytes: 0, ifcPlacement: null }],
          authority: { url: 'ws://127.0.0.1:1/sync', modelId: model.modelId },
        }),
      },
      data: {
        ...local.data,
        viewBackgrounds: {
          cut: jest.fn(() => cutGate.promise),
        },
      },
    }

    render(
      <MutinyThemeProvider>
        <EditorHostProvider host={host}>
          <TooltipProvider>
            <BuildingModelSurface projectId={model.modelId} projectName="Idle Test" userId="u1" userName="Sam" initialView="3d" />
          </TooltipProvider>
        </EditorHostProvider>
      </MutinyThemeProvider>,
    )

    const root = screen.getByTestId('building-model-root')
    // Starts busy while config/session open.
    expect(root).toHaveAttribute('data-mutiny-idle', 'false')
    expect(root).toHaveAttribute('data-mutiny-busy', 'connecting')

    // Once session reports live + model + cleared phase and lazy chunks resolve, the root settles to idle.
    await waitFor(() => {
      expect(root).toHaveAttribute('data-mutiny-idle', 'true')
      expect(root).not.toHaveAttribute('data-mutiny-busy')
    }, { timeout: 30_000 })
    expect(capturedSession).not.toBeNull()

    // Open sheet A-101 via the views & sheets search bar; its viewport background cut is pending.
    const search = screen.getByLabelText('Search views and sheets')
    fireEvent.change(search, { target: { value: 'A-101' } })
    const sheetRow = await screen.findByTestId('sheet-row-A-101', {}, { timeout: 10_000 })
    const sheetButton = sheetRow.querySelector<HTMLButtonElement>('[data-sheet-link]')
    expect(sheetButton).not.toBeNull()
    fireEvent.click(sheetButton!)

    await waitFor(() => {
      expect(root).toHaveAttribute('data-mutiny-idle', 'false')
      expect(root).toHaveAttribute('data-mutiny-busy', 'loading-sheet')
    }, { timeout: 10_000 })

    // Resolve the linked background cut; once settled, the editor returns to idle.
    await act(async () => {
      cutGate.resolve(jsonAnswer({ backgrounds: [], skipped: [] }))
    })

    await waitFor(() => {
      expect(root).toHaveAttribute('data-mutiny-idle', 'true')
      expect(root).not.toHaveAttribute('data-mutiny-busy')
    }, { timeout: 10_000 })
  }, 60_000)

  it('reports saving while edits are pending and drawing while the 3D camera moves, then returns to idle', async () => {
    await loadAddOns()
    const model: ModelState = { modelId: 'idle-save-draw', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
    let capturedSession: ModelSession | null = null
    const cameraChangeListeners = new Set<() => void>()
    const cameraSettledListeners = new Set<() => void>()
    const viewerOverrides: Record<string, unknown> = {
      onCameraChange: (fn: () => void) => {
        cameraChangeListeners.add(fn)
        return () => cameraChangeListeners.delete(fn)
      },
      onCameraSettled: (fn: () => void) => {
        cameraSettledListeners.add(fn)
        return () => cameraSettledListeners.delete(fn)
      },
      scene: { add: () => {}, remove: () => {} },
      colors: { edges: 0x182126, selection: 0x5c6b00, background: 0xf2f3f4 },
      walking: () => false,
      gameWalking: () => false,
      camera3dState: () => null,
      hasTravelGhost: () => false,
      getRenderQuality: () => 'standard' as const,
      sampleCameraPose: () => null,
      levelElevationMm: async () => null,
      workRectMm: async () => null,
      sceneExtentMm: async () => null,
    }
    const fakeViewer = new Proxy(viewerOverrides, {
      get(target, prop) {
        if (typeof prop === 'string' && prop in target) return target[prop]
        if (typeof prop === 'string' && prop.startsWith('on')) return () => () => {}
        if (typeof prop === 'string' && (prop.startsWith('setVertical') || prop.startsWith('isolate') || prop.startsWith('frame') || prop.startsWith('setCamera') || prop.startsWith('preview'))) {
          return async () => {}
        }
        return () => {}
      },
    }) as unknown as ModelViewer3D

    jest.spyOn(ModelSession.prototype, 'open').mockImplementation(async function (this: ModelSession) {
      capturedSession = this
      this.viewer = fakeViewer
      this['events'].onStatus('live')
      this['events'].onModel(model, model, null)
      this['events'].onPhase('')
    })

    const local = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:1/sync' })
    const host = {
      ...local,
      session: {
        ...local.session,
        openConfig: async () => ({
          references: [],
          authority: { url: 'ws://127.0.0.1:1/sync', modelId: model.modelId },
        }),
      },
    }

    render(
      <MutinyThemeProvider>
        <EditorHostProvider host={host}>
          <TooltipProvider>
            <BuildingModelSurface projectId={model.modelId} projectName="Save & Draw Test" userId="u1" userName="Sam" initialView="3d" />
          </TooltipProvider>
        </EditorHostProvider>
      </MutinyThemeProvider>,
    )

    const root = screen.getByTestId('building-model-root')
    await waitFor(() => {
      expect(capturedSession).not.toBeNull()
      expect(root).toHaveAttribute('data-mutiny-idle', 'true')
      expect(root).not.toHaveAttribute('data-mutiny-busy')
    }, { timeout: 30_000 })

    // Pending save -> data-mutiny-idle="false" data-mutiny-busy="saving"
    act(() => {
      capturedSession!['events'].onSaveState({ pending: 2, retrying: 0, message: null })
    })
    await waitFor(() => {
      expect(root).toHaveAttribute('data-mutiny-idle', 'false')
      expect(root).toHaveAttribute('data-mutiny-busy', 'saving')
    })

    // All saved -> idle again
    act(() => {
      capturedSession!['events'].onSaveState({ pending: 0, retrying: 0, message: null })
    })
    await waitFor(() => {
      expect(root).toHaveAttribute('data-mutiny-idle', 'true')
      expect(root).not.toHaveAttribute('data-mutiny-busy')
    })

    // Camera moving -> data-mutiny-idle="false" data-mutiny-busy="drawing"
    act(() => {
      for (const fn of cameraChangeListeners) fn()
    })
    await waitFor(() => {
      expect(root).toHaveAttribute('data-mutiny-idle', 'false')
      expect(root).toHaveAttribute('data-mutiny-busy', 'drawing')
    })

    // Camera settled -> idle again
    act(() => {
      for (const fn of cameraSettledListeners) fn()
    })
    await waitFor(() => {
      expect(root).toHaveAttribute('data-mutiny-idle', 'true')
      expect(root).not.toHaveAttribute('data-mutiny-busy')
    })
  }, 60_000)

  it('reports drawing while the 3D viewer scene is settling and returns to idle once rendered', async () => {
    await loadAddOns()
    const model = modelWithSheet('idle-3d-settling')
    let viewerDrawingState = true
    const drawingListeners = new Set<(drawing: boolean) => void>()

    const viewerOverrides: Record<string, unknown> = {
      isDrawing: () => viewerDrawingState,
      onDrawingChange: (fn: (drawing: boolean) => void) => {
        drawingListeners.add(fn)
        return () => drawingListeners.delete(fn)
      },
      onCameraChange: () => () => {},
      onCameraSettled: () => () => {},
      scene: { add: () => {}, remove: () => {} },
      colors: { edges: 0x182126, selection: 0x5c6b00, background: 0xf2f3f4 },
      walking: () => false,
      gameWalking: () => false,
      camera3dState: () => null,
      hasTravelGhost: () => false,
      getRenderQuality: () => 'standard' as const,
      sampleCameraPose: () => null,
      levelElevationMm: async () => null,
      workRectMm: async () => null,
      sceneExtentMm: async () => null,
    }
    const fakeViewer = new Proxy(viewerOverrides, {
      get(target, prop) {
        if (typeof prop === 'string' && prop in target) return target[prop]
        if (typeof prop === 'string' && prop.startsWith('on')) return () => () => {}
        if (typeof prop === 'string' && (prop.startsWith('setVertical') || prop.startsWith('isolate') || prop.startsWith('frame') || prop.startsWith('setCamera') || prop.startsWith('preview'))) {
          return async () => {}
        }
        return () => {}
      },
    }) as unknown as ModelViewer3D

    jest.spyOn(ModelSession.prototype, 'open').mockImplementation(async function (this: ModelSession) {
      this.viewer = fakeViewer
      this['events'].onStatus('live')
      this['events'].onModel(model, model, null)
      this['events'].onPhase('')
    })

    const local = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:1/sync' })
    const host = {
      ...local,
      session: {
        ...local.session,
        openConfig: async () => ({
          references: [],
          authority: { url: 'ws://127.0.0.1:1/sync', modelId: model.modelId },
        }),
      },
    }

    render(
      <MutinyThemeProvider>
        <EditorHostProvider host={host}>
          <TooltipProvider>
            <BuildingModelSurface projectId={model.modelId} projectName="3D Settling Test" userId="u1" userName="Sam" initialView="3d" />
          </TooltipProvider>
        </EditorHostProvider>
      </MutinyThemeProvider>,
    )

    const root = screen.getByTestId('building-model-root')
    // While the 3D viewer reports pending mesh/shader/frame work, the editor reports drawing.
    await waitFor(() => {
      expect(root).toHaveAttribute('data-mutiny-idle', 'false')
      expect(root).toHaveAttribute('data-mutiny-busy', 'drawing')
    }, { timeout: 30_000 })

    // Once the 3D viewer finishes drawing its frame, the editor settles to idle.
    act(() => {
      viewerDrawingState = false
      for (const fn of drawingListeners) fn(false)
    })
    await waitFor(() => {
      expect(root).toHaveAttribute('data-mutiny-idle', 'true')
      expect(root).not.toHaveAttribute('data-mutiny-busy')
    })

    // Triggering a fresh 3D rebuild flips back to drawing, then settles to idle.
    act(() => {
      viewerDrawingState = true
      for (const fn of drawingListeners) fn(true)
    })
    await waitFor(() => {
      expect(root).toHaveAttribute('data-mutiny-idle', 'false')
      expect(root).toHaveAttribute('data-mutiny-busy', 'drawing')
    })

    act(() => {
      viewerDrawingState = false
      for (const fn of drawingListeners) fn(false)
    })
    await waitFor(() => {
      expect(root).toHaveAttribute('data-mutiny-idle', 'true')
      expect(root).not.toHaveAttribute('data-mutiny-busy')
    })
  }, 60_000)
})

describe('useFontsReady', () => {
  const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')

  afterEach(() => {
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
    else Reflect.deleteProperty(document, 'fonts')
  })

  function FontsProbe() {
    const ready = useFontsReady()
    return <span data-testid="fonts-ready">{String(ready)}</span>
  }

  it('falls back to true when document.fonts is unavailable (jsdom)', () => {
    Reflect.deleteProperty(document, 'fonts')
    render(<FontsProbe />)
    expect(screen.getByTestId('fonts-ready')).toHaveTextContent('true')
  })

  it('reports false while document.fonts is loading and turns true once loaded', async () => {
    const readyGate = deferred<unknown>()
    const listeners = new Map<string, Set<() => void>>()
    const fakeFonts = {
      status: 'loading' as 'loading' | 'loaded',
      ready: readyGate.promise,
      addEventListener(type: string, fn: () => void) {
        const set = listeners.get(type) ?? new Set()
        set.add(fn)
        listeners.set(type, set)
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn)
      },
    }
    Object.defineProperty(document, 'fonts', { configurable: true, value: fakeFonts })

    render(<FontsProbe />)
    expect(screen.getByTestId('fonts-ready')).toHaveTextContent('false')

    await act(async () => {
      fakeFonts.status = 'loaded'
      readyGate.resolve(fakeFonts)
      for (const fn of listeners.get('loadingdone') ?? []) fn()
    })
    expect(screen.getByTestId('fonts-ready')).toHaveTextContent('true')
  })
})

describe('usePendingClientOnly', () => {
  function PendingProbe() {
    const counts = usePendingClientOnly()
    return <span data-testid="pending-counts">{`${counts.panel}:${counts.sheet}`}</span>
  }

  it('isolates pending work across two simultaneous editor surfaces', async () => {
    const gate = deferred<{ default: () => ReactElement }>()
    const Panel = clientOnly(() => gate.promise, { ssr: false })
    render(
      <>
        <ClientOnlyScope><PendingProbe /><Panel /></ClientOnlyScope>
        <ClientOnlyScope><PendingProbe /></ClientOnlyScope>
      </>,
    )
    const counts = () => screen.getAllByTestId('pending-counts').map(node => node.textContent)
    await waitFor(() => expect(counts()).toEqual(['1:0', '0:0']))
    await act(async () => {
      gate.resolve({ default: () => <div /> })
      await gate.promise
    })
    await waitFor(() => expect(counts()).toEqual(['0:0', '0:0']))
  })

  it('tracks suspended panel and sheet chunks and clears once resolved', async () => {
    const panelGate = deferred<{ default: () => ReactElement }>()
    const sheetGate = deferred<{ default: () => ReactElement }>()
    const LazyPanel = clientOnly(() => panelGate.promise, { ssr: false })
    const LazySheet = clientOnly(() => sheetGate.promise, { ssr: false, idleKind: 'sheet' })

    render(
      <>
        <PendingProbe />
        <LazyPanel />
        <LazySheet />
      </>,
    )

    await waitFor(() => expect(screen.getByTestId('pending-counts')).toHaveTextContent('1:1'))

    await act(async () => {
      panelGate.resolve({ default: () => <span>Panel loaded</span> })
    })
    expect(await screen.findByText('Panel loaded')).toBeVisible()
    await waitFor(() => expect(screen.getByTestId('pending-counts')).toHaveTextContent('0:1'))

    await act(async () => {
      sheetGate.resolve({ default: () => <span>Sheet loaded</span> })
    })
    expect(await screen.findByText('Sheet loaded')).toBeVisible()
    await waitFor(() => expect(screen.getByTestId('pending-counts')).toHaveTextContent('0:0'))
  })
})
