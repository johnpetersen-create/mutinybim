/** The editor stays quiet when a wheel zoom carries the eye through a wall, and the wheel still brings it back. */
import '@testing-library/jest-dom'
import { act, render, waitFor } from '@testing-library/react'
import * as THREE from 'three'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { makeCameraControls, type ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { BuildingModelSurface } from '../src/editor/BuildingModelSurface'
import { ModelSession } from '../src/editor/model-session'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'

const W = 800
const H = 600

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

/** The real wheel zoom, aimed at a wall on the plane z = 0. jsdom has no WebGL, so nothing is drawn and the viewer's other calls do nothing. */
function viewerFacingWall(container: HTMLElement) {
  const canvas = document.createElement('canvas')
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, W, H)
  container.appendChild(canvas)
  const camera = new THREE.PerspectiveCamera(45, W / H, 0.1, 5000)
  const controls = makeCameraControls(camera, canvas)
  const wall = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0)
  controls.zoomAnchor = ({ ray }) => ray.intersectPlane(wall, new THREE.Vector3())
  void controls.setLookAt(0, 2, 20, 0, 2, 0, false)
  controls.update(0)
  const passed = new Set<(through: boolean) => void>()
  const wentThrough = jest.fn()
  controls.onPassThrough = () => {
    wentThrough()
    for (const listener of passed) listener(true)
  }
  const calls: Record<string, unknown> = {
    onPassThroughChange: (listener: (through: boolean) => void) => {
      passed.add(listener)
      return () => passed.delete(listener)
    },
    scene: new THREE.Scene(),
    colors: {},
    sceneExtentMm: async () => null,
    orientation: () => ({ azimuth: 0, polar: Math.PI / 2 }),
    dispose: () => controls.dispose(),
  }
  const viewer = new Proxy(calls, {
    get: (target, name) => {
      if (typeof name !== 'string' || name === 'then') return undefined
      return target[name] ?? (/^on[A-Z]/.test(name) ? () => () => undefined : () => undefined)
    },
  }) as unknown as ModelViewer3D
  const wheel = (deltaY: number, notches: number) => act(() => {
    for (let i = 0; i < notches; i++) canvas.dispatchEvent(new WheelEvent('wheel', { deltaY, clientX: W / 2, clientY: H / 2, bubbles: true, cancelable: true }))
    for (let i = 0; i < 300; i++) controls.update(1 / 30)
  })
  return { viewer, camera, wheel, wentThrough }
}

afterEach(() => jest.restoreAllMocks())

test('zooming through a wall shows nothing over the 3D view, and zooming out comes back', async () => {
  let rig: ReturnType<typeof viewerFacingWall> | undefined
  jest.spyOn(ModelSession.prototype as unknown as { createViewer(): ModelViewer3D }, 'createViewer').mockImplementation(function (this: unknown) {
    rig = viewerFacingWall((this as { container: HTMLElement }).container)
    return rig.viewer
  })
  const local = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:1/sync' })
  const host = { ...local, session: { ...local.session, openConfig: async () => ({ references: [], authority: null }) } }
  const view = render(
    <MutinyThemeProvider>
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <BuildingModelSurface projectId="demo-site" projectName="Sample Warehouse" userId="u1" userName="Sam" initialView="3d" />
        </TooltipProvider>
      </EditorHostProvider>
    </MutinyThemeProvider>,
  )
  // The 3D view's own controls are up, so whatever the editor lays over the view is too.
  await waitFor(() => expect(view.getByTestId('orientation-controls')).toBeInTheDocument(), { timeout: 60_000 })
  const { camera, wheel, wentThrough } = rig!
  const before = view.container.textContent

  wheel(-120, 60)
  expect(camera.position.z).toBeLessThan(0)
  expect(wentThrough).toHaveBeenCalledTimes(1)
  expect(view.queryByText(/zoomed through/i)).toBeNull()
  expect(view.container.textContent).toBe(before)

  wheel(120, 60)
  expect(camera.position.z).toBeGreaterThan(0)
}, 120_000)
