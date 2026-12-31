/** @jest-environment jsdom */
import { ModelViewer3D } from '../src/viewer'

/**
 * Lightweight ModelViewer3D harness testing `isDrawing()` / `onDrawingChange()`
 * without allocating a WebGL context in jsdom.
 */
function makeViewerHarness(overrides: Record<string, unknown> = {}) {
  const viewer = Object.create(ModelViewer3D.prototype) as ModelViewer3D
  Object.assign(viewer, {
    disposed: false,
    paused: false,
    contextLost: false,
    authoredDraw: 0,
    authoredShown: 0,
    waiting: { size: 0 },
    bareDraws: [],
    palette: { edge: { visible: true } },
    shadersAhead: { waiting: false },
    referenceMaterialFrames: 0,
    renderDirty: false,
    redrawAsked: false,
    drawingListeners: new Set<(drawing: boolean) => void>(),
    lastDrawingReported: false,
    walk: { stop: jest.fn(), releaseAll: jest.fn() },
    renderer: { setAnimationLoop: jest.fn() },
    pace: { wake: jest.fn() },
    releaseCameraMode: jest.fn(),
    syncAnimationLoop: jest.fn(),
    ...overrides,
  })
  return viewer
}

describe('ModelViewer3D 3D settling readiness (isDrawing / onDrawingChange)', () => {
  it('reports false when all scene work is settled and true for each pending 3D readiness signal', () => {
    const viewer = makeViewerHarness()
    expect(viewer.isDrawing()).toBe(false)

    // Unrendered authored model revision (setAuthored ran, tick not yet rendered).
    Object.assign(viewer, { authoredDraw: 2, authoredShown: 1 })
    expect(viewer.isDrawing()).toBe(true)
    Object.assign(viewer, { authoredShown: 2 })
    expect(viewer.isDrawing()).toBe(false)

    // Deferred mesh draws still streaming in.
    Object.assign(viewer, { waiting: { size: 4 } })
    expect(viewer.isDrawing()).toBe(true)
    Object.assign(viewer, { waiting: { size: 0 } })
    expect(viewer.isDrawing()).toBe(false)

    // Deferred feature-edge outlines still generating (only when edges are visible).
    Object.assign(viewer, { bareDraws: [{}], palette: { edge: { visible: true } } })
    expect(viewer.isDrawing()).toBe(true)
    Object.assign(viewer, { palette: { edge: { visible: false } } })
    expect(viewer.isDrawing()).toBe(false)
    Object.assign(viewer, { bareDraws: [], palette: { edge: { visible: true } } })

    // Shaders compiling ahead of first frame.
    Object.assign(viewer, { shadersAhead: { waiting: true } })
    expect(viewer.isDrawing()).toBe(true)
    Object.assign(viewer, { shadersAhead: { waiting: false } })
    expect(viewer.isDrawing()).toBe(false)

    // Newly loaded linked reference materials still toning over frames.
    Object.assign(viewer, { referenceMaterialFrames: 3 })
    expect(viewer.isDrawing()).toBe(true)
    Object.assign(viewer, { referenceMaterialFrames: 0 })
    expect(viewer.isDrawing()).toBe(false)

    // Dirty frame waiting for next WebGL render pass.
    Object.assign(viewer, { renderDirty: true })
    expect(viewer.isDrawing()).toBe(true)
    Object.assign(viewer, { renderDirty: false })
    expect(viewer.isDrawing()).toBe(false)
  })

  it('notifies onDrawingChange listeners only on boolean transitions and respects unsubscribe', () => {
    const viewer = makeViewerHarness({ renderDirty: true })
    const events: boolean[] = []
    const unsub = viewer.onDrawingChange((drawing) => events.push(drawing))

    expect(viewer.isDrawing()).toBe(true)
    // Repeated sync while still true emits nothing.
    viewer['syncDrawingState']()
    expect(events).toEqual([])

    // Settled -> emits false once.
    Object.assign(viewer, { renderDirty: false })
    viewer['syncDrawingState']()
    viewer['syncDrawingState']()
    expect(events).toEqual([false])

    // New scene work -> emits true once.
    Object.assign(viewer, { authoredDraw: 1, authoredShown: 0 })
    viewer['syncDrawingState']()
    expect(events).toEqual([false, true])

    // Unsubscribe stops further notifications.
    unsub()
    Object.assign(viewer, { authoredShown: 1 })
    viewer['syncDrawingState']()
    expect(events).toEqual([false, true])
  })

  it('clears drawing state when paused or context-lost so covered surfaces never hang', () => {
    const viewer = makeViewerHarness({ renderDirty: true })
    const events: boolean[] = []
    viewer.onDrawingChange((drawing) => events.push(drawing))
    expect(viewer.isDrawing()).toBe(true)

    viewer.setPaused(true)
    expect(viewer.isDrawing()).toBe(false)
    expect(events).toEqual([false])

    // Resuming while still dirty restores drawing=true.
    viewer.setPaused(false)
    expect(viewer.isDrawing()).toBe(true)
    expect(events).toEqual([false, true])

    // WebGL context loss clears drawing=false.
    Object.assign(viewer, { contextLost: true })
    viewer['syncDrawingState']()
    expect(viewer.isDrawing()).toBe(false)
    expect(events).toEqual([false, true, false])
  })

  it('is read-only and never triggers requestRedraw via announceCalls', () => {
    const viewer = makeViewerHarness({ renderDirty: false, redrawAsked: false })
    const spy = jest.spyOn(viewer, 'requestRedraw')

    expect(viewer.isDrawing()).toBe(false)
    const off = viewer.onDrawingChange(() => {})
    off()

    expect(spy).not.toHaveBeenCalled()
    expect(viewer['redrawAsked']).toBe(false)
  })
})
