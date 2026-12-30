/** @jest-environment jsdom */
import { createElement, type ReactNode } from 'react'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { useSpacesTool } from '../src/editor/spaces/use-spaces-tool'
import { act, renderHook, waitFor } from '@testing-library/react'
import { asElementId, asRevision, DEFAULT_SETTINGS, underlayVectorsRecord, type DrawingUnderlay, type ModelState } from '@permitzip/bim-kernel'
import { drawingLineworkFrom, useUnderlayPageFrom } from '../src/editor/spaces/use-underlays'
import { lineworkSnapSegments, traceHitRect, traceSourceCorners, traceableUnderlays } from '../src/editor/spaces/trace-geometry'
import { proposeRooms } from '../src/editor/spaces/propose-rooms'

const levelId = asElementId('L1')
const plan: DrawingUnderlay = {
  kind: 'drawing_underlay', id: asElementId('plan'), version: 1, authoredRev: {}, levelId,
  source: { format: 'dwg', provider: 'local.cad', ref: 'plan.dwg', name: 'plan.dwg' },
  calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 }, mmPerUnit: 1000, rotationDeg: 0, method: 'cad_units' },
  hiddenLayers: ['grid'],
  vectors: {
    bounds: { minX: 0, minY: 0, maxX: 4, maxY: 4 },
    layers: [{ name: 'Walls' }, { name: 'Grid' }, { name: 'Off', visible: false }],
    segments: [[0, 0, 4, 0, 0], [4, 0, 4, 4, 0], [4, 4, 0, 4, 0], [2, 0, 2, 4, 1], [0, 2, 4, 2, 2]],
    segments3d: [[0, 4, 0, 0, 0, 0, 0]],
  },
}
const model: ModelState = { modelId: 'test', revision: asRevision(0), elements: { plan }, connections: [], settings: DEFAULT_SETTINGS }

test.each(['dwg', 'dxf', 'pdf'] as const)('embedded %s supplies visible lines for snaps and room proposals without a host request', async (format) => {
  const drawing = { ...plan, source: { ...plan.source, format } }
  const port = { candidates: jest.fn(), pageInfo: jest.fn(), linework: jest.fn() }
  const { result } = renderHook(() => useUnderlayPageFrom(port, 'test', drawing))
  expect(result.current.page).toBeNull()
  expect(traceSourceCorners(drawing)).toEqual([{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }])
  const lines = result.current.linework
  expect(lines).toHaveLength(4)
  expect(lineworkSnapSegments(plan.calibration!, lines)[0]?.b).toEqual({ x: 4000, y: 0 })
  expect(await drawingLineworkFrom(port, 'test', drawing)).toEqual(lines)
  expect(proposeRooms(model, levelId, drawing, lines)).toMatchObject({ kind: 'review', proposals: [expect.anything()] })
  expect(port.pageInfo).not.toHaveBeenCalled()
  expect(port.linework).not.toHaveBeenCalled()
})

test('record-backed vectors resolve for snapping/tracing and missing vector records report an error instead of falling back', async () => {
  if (!plan.vectors) throw new Error('Expected plan vectors')
  const vecRecord = underlayVectorsRecord(plan.vectors)
  const { vectors: _inline, ...rest } = plan
  const recordDrawing: DrawingUnderlay = { ...rest, vectorsDigest: vecRecord.digest }
  const elements = { [recordDrawing.id]: recordDrawing, [vecRecord.id]: vecRecord }
  const port = { candidates: jest.fn(), pageInfo: jest.fn(), linework: jest.fn() }

  const { result } = renderHook(() => useUnderlayPageFrom(port, 'test', recordDrawing, elements))
  expect(result.current.page).toBeNull()
  expect(result.current.linework).toHaveLength(4)
  expect(traceSourceCorners(recordDrawing, undefined, elements)).toEqual([
    { x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 },
  ])
  expect(await drawingLineworkFrom(port, 'test', recordDrawing, elements)).toHaveLength(4)
  expect(port.pageInfo).not.toHaveBeenCalled()

  // Missing vector record reports an error in words and never calls the raster host API
  const missingElements = { [recordDrawing.id]: recordDrawing }
  const { result: missing } = renderHook(() => useUnderlayPageFrom(port, 'test', recordDrawing, missingElements))
  expect(missing.current.page?.state).toBe('error')
  await expect(drawingLineworkFrom(port, 'test', recordDrawing, missingElements)).rejects.toThrow(/missing vector linework/i)
  expect(port.pageInfo).not.toHaveBeenCalled()
})

test('Draw space reaches signed, rotated vector bounds past the print crop without a host page', () => {
  const drawing: DrawingUnderlay = {
    ...plan,
    calibration: { ...plan.calibration!, sourceOrigin: { x: 1, y: 0 }, modelOrigin: { x: 1500, y: 500 }, rotationDeg: 45 },
    vectors: { ...plan.vectors!, bounds: { minX: -3, minY: -2, maxX: 5, maxY: 4 } },
  }
  const crop = { min: { x: -1, y: -1 }, max: { x: 1, y: 1 } }
  const corners = traceSourceCorners(drawing).map(p => ({ x: p.x / 100, y: p.y / 100 }))
  const hit = traceHitRect(crop, corners, 10)
  expect(hit.min.x).toBeCloseTo(15 - 80 / Math.SQRT2 - 10)
  expect(hit.max.x).toBeCloseTo(15 + 60 / Math.SQRT2 + 10)
  expect(hit.min.y).toBeCloseTo(5 - 60 / Math.SQRT2 - 10)
  expect(hit.max.y).toBeCloseTo(5 + 80 / Math.SQRT2 + 10)
  expect(crop).toEqual({ min: { x: -1, y: -1 }, max: { x: 1, y: 1 } })
})

test('an explicit level placement overrides the original underlay level for tracing', () => {
  const otherLevel = asElementId('L2')
  const placed: ModelState = { ...model, elements: { plan: { ...plan, placement: { kind: 'level', levelId: otherLevel } } } }
  expect(traceableUnderlays(placed, levelId)).toHaveLength(0)
  expect(traceableUnderlays(placed, otherLevel).map(u => u.id)).toEqual(['plan'])
})

test('a vertical section and view-specific plan cannot become the trace source on another floor plan', () => {
  const viewId = asElementId('view')
  const scoped: ModelState = { ...model, elements: {
    plan: { ...plan, viewOnlyId: viewId },
    section: { ...plan, id: asElementId('section'), placement: { kind: 'view_plane', viewId } },
  } }
  expect(traceableUnderlays(scoped, levelId, asElementId('other'))).toHaveLength(0)
  expect(traceableUnderlays(scoped, levelId, viewId).map(u => u.id)).toEqual(['plan'])
})

test.each(['image', 'pdf'] as const)('host-backed %s retains its image and optional linework', async (format) => {
  const page = format === 'pdf' ? 3 : 1
  const source = { format, provider: 'workspace', ref: format, name: format, ...(format === 'pdf' ? { page } : {}) }
  const info = { fileId: format, name: format, format, page, pageCount: page, width: 100, height: 90, imageUrl: '/picture', lineworkUrl: format === 'pdf' ? '/lines' : null }
  const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) })
  const port = { candidates: jest.fn(), pageInfo: jest.fn(async () => reply(info)), linework: jest.fn(async () => reply({ segments: [[1, 2, 3, 4]] })) }
  const drawing = { ...plan, vectors: undefined, source }
  const { result } = renderHook(() => useUnderlayPageFrom(port, 'test', drawing))
  expect(traceSourceCorners(drawing)).toEqual([])
  await waitFor(() => expect(result.current.page).toEqual({ state: 'ready', value: info }))
  expect(traceSourceCorners(drawing, info)).toEqual([{ x: 0, y: 0 }, { x: 100000, y: 0 }, { x: 100000, y: 90000 }, { x: 0, y: 90000 }])
  expect(port.pageInfo).toHaveBeenCalledWith({ projectId: 'test', fileId: format, page })
  expect(await drawingLineworkFrom(port, 'test', drawing)).toEqual(format === 'pdf' ? [[1, 2, 3, 4]] : null)
  expect(port.linework).toHaveBeenCalledTimes(format === 'pdf' ? 1 : 0)
})

test('a room review belongs to the active plan viewport, even on the same level', async () => {
  const viewId = asElementId('active-plan')
  const scoped: ModelState = { ...model, elements: { plan: { ...plan, viewOnlyId: viewId } } }
  const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
  const { result, rerender } = renderHook((active: typeof viewId) => useSpacesTool({
    projectId: 'test', model: scoped, levelId, levelName: 'Level 1', viewId: active,
    submit: jest.fn(() => null), planCentre: { x: 0, y: 0 },
  }).panel.propose, {
    initialProps: viewId,
    wrapper: ({ children }: { children: ReactNode }) => createElement(EditorHostProvider, { host }, children),
  })
  expect(result.current.reason).toBeNull()
  await act(async () => { result.current.start() })
  expect(result.current.state).toMatchObject({ kind: 'review', underlayId: plan.id })
  rerender(asElementId('other-plan'))
  expect(result.current.state.kind).toBe('idle')
  expect(result.current.reason).not.toBeNull()
  rerender(viewId)
  expect(result.current.state.kind).toBe('idle')
  await act(async () => { result.current.start(); result.current.cancel() })
  expect(result.current.state.kind).toBe('idle')
})
