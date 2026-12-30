// SPDX-License-Identifier: Apache-2.0
/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { asElementId, type ModelState, type ViewElement } from '@permitzip/bim-kernel'
import { readTracerPlayback, tracerPassagesCommand, tracerSliceCommand, type TracerSliceInput } from '@permitzip/bim-pack-thermal'
import { playbackForView } from '../src/editor/ventilation/thermal-rail'
import { TracerPlaybackRail, TracerPlaybackPanel } from '../src/editor/ventilation/TracerPlaybackPanel'

const view = { id: 'plan', name: 'Upper plane', kind: 'view', viewType: 'floor_plan', props: { level: 'Upper' } } as unknown as ViewElement
const model = { modelId: 'demo', settings: {}, elements: {
  plan: view, floor: { id: 'floor', kind: 'level', name: 'Upper', elevationMm: 3000 },
  room: { id: 'room', kind: 'space', levelId: 'floor', ceilingHeightMm: 2700, name: 'Sample' },
  fan: { id: 'fan', kind: 'part', mark: 'EF-1' },
} } as unknown as ModelState
const grid = [[0, null], [0.05, 1.2]]
const spec: TracerSliceInput = {
  spaceId: 'room', watchedIds: ['fan'], solver: 'Synthetic', runId: 'A', ranAt: '2026-04-01T00:00:00Z',
  x0Mm: 500, y0Mm: 500, dxMm: 1000, dyMm: 500, zMm: 3900, unit: 'C/Cref',
  reference: 'Test', source: 'Bench', sourceColumn: 0, sourceRow: 1, minutesAfterStop: 0, rows: grid,
  playback: { stopSeconds: 120, outlets: [{ label: 'EF-1', removedFractions: [0, 0.55, 0.94] }], frames: [
    { seconds: 0, rows: [[0, null], [0, 0]], remainingFraction: 0 },
    { seconds: 120, rows: grid, remainingFraction: 0.34 },
    { seconds: 360, rows: [[0, null], [0, 0.01]], remainingFraction: 0.03 },
  ] },
}
const plan = { ...view, props: { ...view.props, ...tracerSliceCommand(model, 'plan', spec).props } }
const saved = { ...model, elements: { ...model.elements, plan } } as ModelState

it('uses the recorded times and masks, stops on seek or stale data, and never edits the printed frame', () => {
  jest.useFakeTimers()
  try {
    const before = JSON.stringify(saved)
    const { rerender } = render(<TracerPlaybackPanel model={saved} />)
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
    click('Tracer playback')
    const slider = screen.getByLabelText<HTMLInputElement>('Tracer frame')
    expect(screen.getByRole('img').querySelectorAll('rect')).toHaveLength(3)
    click('Play')
    act(() => { jest.advanceTimersByTime(400) })
    click('Pause')
    act(() => { jest.advanceTimersByTime(5000) })
    expect(slider.value).toBe('0')
    click('Play')
    act(() => { jest.advanceTimersByTime(600) })
    expect(slider.value).toBe('1')
    expect(screen.getByText('Release stopped')).toBeTruthy()
    expect(screen.getByText('34.00%')).toBeTruthy()
    expect(screen.getByText('55.00%')).toBeTruthy()
    expect(screen.queryByText('66.00%')).toBeNull()
    const cells = screen.getByRole('img').querySelectorAll('rect')
    expect(cells[1]?.getAttribute('fill')).toBe('#9ebcda')
    expect(cells[1]?.getAttribute('y')).toBe('0')
    act(() => { jest.advanceTimersByTime(1999) })
    expect(slider.value).toBe('1')
    fireEvent.change(slider, { target: { value: '2' } })
    expect(screen.getByText('240 s since shutoff')).toBeTruthy()
    click('Play')
    expect(slider.value).toBe('0')
    click('Stop')
    expect(JSON.stringify(saved)).toBe(before)
    click('Play')
    rerender(<TracerPlaybackPanel model={{ ...saved, elements: { ...saved.elements, fan: { ...saved.elements[asElementId('fan')], mark: 'changed' } } } as unknown as ModelState} />)
    expect(screen.queryByLabelText('Tracer frame')).toBeNull()
    expect(screen.getByRole('status').textContent).toMatch(/OUT OF DATE/)
  } finally { jest.useRealTimers() }
})

it('does not offer a movie on a static grid or accept a damaged stored series', () => {
  const { playback, ...still } = spec
  const props = tracerSliceCommand(model, 'plan', still).props
  const single = { ...view, props: { ...view.props, ...props } }
  render(<TracerPlaybackPanel model={{ ...model, elements: { ...model.elements, plan: single } } as ModelState} />)
  expect(screen.queryByText('Tracer playback')).toBeNull()
  expect(readTracerPlayback(model, { ...single, props: { ...single.props,
    velocitySlice: { ...single.props.velocitySlice, playback: { stopSeconds: 120, frames: playback!.frames.slice(0, 1) } },
  } } as ViewElement)).toMatch(/Invalid/)
})

it('stops on removal of the active plan and waits for a choice before showing another run', () => {
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
  const alternate = { ...plan, id: asElementId('second'), name: 'Remaining case' }
  const remaining = { ...saved, elements: { ...model.elements, second: alternate } } as ModelState
  const { rerender } = render(<TracerPlaybackPanel model={saved} />)
  fireEvent.click(screen.getByText('Tracer playback'))
  fireEvent.click(screen.getByText('Play'))
  rerender(<TracerPlaybackPanel model={remaining} />)
  expect(screen.queryByLabelText('Tracer frame')).toBeNull()
  expect(screen.getByRole('status').textContent).toMatch(/no longer available/)
  fireEvent.click(screen.getByLabelText('Tracer plan'))
  fireEvent.click(screen.getByRole('option', { name: 'Remaining case' }))
  expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy()
  expect(screen.getByLabelText<HTMLInputElement>('Tracer frame').value).toBe('0')
  rerender(<TracerPlaybackPanel model={model} />)
  expect(screen.queryByLabelText('Tracer frame')).toBeNull()
  expect(screen.getByRole('status').textContent).toMatch(/no longer available/)
})

it('shows the solved cells, isolates the exhaust and clears the overlay on stale data', () => {
  const volume = { runId: 'A', nx: 2, ny: 2, nz: 2, x0Mm: 500, y0Mm: 500, z0Mm: 3900,
    dxMm: 1000, dyMm: 500, dzMm: 200, sourceCell: 2, outletCells: [7], mask: 'IAAAIF',
    frames: ['AG', 'AAgAwAAAIAYA4A', 'ABYAAD'] }
  const props = tracerSliceCommand(model, 'plan', { ...spec, playback: { ...spec.playback!, volume } }).props
  const live = { ...saved, elements: { ...saved.elements, plan: { ...plan, props: { ...plan.props, ...props } } } } as ModelState
  const viewer = { setScalarField: jest.fn(), frameScalarField: jest.fn() }
  const { rerender } = render(<TracerPlaybackPanel model={live} scalarViewer={viewer} />)
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  click('Tracer playback')
  click('Show tracer in 3D')
  fireEvent.change(screen.getByLabelText('Tracer frame'), { target: { value: '1' } })
  expect(viewer.setScalarField).toHaveBeenLastCalledWith(expect.objectContaining({
    bands: new Uint8Array([0, 0, 4, 6, 0, 1, 3, 7]),
    markers: [expect.objectContaining({ cell: 7, strength: 1 }), expect.objectContaining({ cell: 2, strength: 0 })],
  }))
  click('Frame volume')
  expect(viewer.frameScalarField).toHaveBeenCalled()
  click('EF-1')
  expect(viewer.setScalarField).toHaveBeenLastCalledWith(expect.objectContaining({ markers: [expect.objectContaining({ cell: 7 })] }))
  rerender(<TracerPlaybackPanel model={model} scalarViewer={viewer} />)
  expect(viewer.setScalarField).toHaveBeenLastCalledWith(null)
})

it('shows a separate downstream station and watches changed route inputs', () => {
  const volume = { runId: 'A', nx: 2, ny: 2, nz: 2, x0Mm: 500, y0Mm: 500, z0Mm: 3900,
    dxMm: 1000, dyMm: 500, dzMm: 200, sourceCell: 2, outletCells: [7], mask: 'IAAAIF',
    frames: ['AG', 'AAgAwAAAIAYA4A', 'ABYAAD'], downstream: { method: 'Test transfer', watchedIds: ['fan'],
      stations: [{ label: 'Inlet', pointMm: [5000, 300, 4100] as [number, number, number], upstream: [0], passedFractions: [0, .4, .89] }] } }
  const props = tracerSliceCommand(model, 'plan', { ...spec, watchedIds: [], playback: { ...spec.playback!, volume } }).props
  expect(props.velocitySlice.watchedIds).toContain('fan')
  const live = { ...saved, elements: { ...saved.elements, plan: { ...plan, props: { ...plan.props, ...props } } } } as ModelState
  const viewer = { setScalarField: jest.fn(), frameScalarField: jest.fn() }
  render(<TracerPlaybackPanel model={live} scalarViewer={viewer} />)
  for (const name of ['Tracer playback', 'Show tracer in 3D', 'Inlet']) fireEvent.click(screen.getByRole('button', { name }))
  fireEvent.change(screen.getByLabelText('Tracer frame'), { target: { value: '1' } })
  expect(screen.getByText('40.00%')).toBeTruthy()
  expect(viewer.setScalarField).toHaveBeenLastCalledWith(expect.objectContaining({ markers: [
    expect.objectContaining({ pointMm: [5000, 300, 4100], strength: .4 / .55 }),
  ] }))
})

it('isolates solved duct sections on the original clock and refuses stale or duplicate attachments', () => {
  const volume = { runId: 'A', nx: 2, ny: 2, nz: 2, x0Mm: 500, y0Mm: 500, z0Mm: 3900,
    dxMm: 1000, dyMm: 500, dzMm: 200, sourceCell: 2, outletCells: [7], mask: 'IAAAIF',
    frames: ['AG', 'AAgAwAAAIAYA4A', 'ABYAAD'] }
  const props = tracerSliceCommand(model, 'plan', { ...spec, watchedIds: [], playback: { ...spec.playback!, volume } }).props
  const base = { ...saved, elements: { ...saved.elements, plan: { ...plan, props: { ...plan.props, ...props } } } } as ModelState
  const cell = { centerMm: [1, 2, 3] as [number, number, number], axis: [0, 1, 0] as [number, number, number], lengthMm: 100, diameterMm: 150 }
  const data = { runId: 'A', method: 'Measured sections', watchedIds: ['fan'],
    routes: [{ label: 'East', cells: [cell] }, { label: 'West', cells: [{ ...cell, lengthMm: 120 }] }],
    frames: [{ seconds: 0, bands: 'AB' }, { seconds: 120, bands: 'IAQA' }, { seconds: 360, bands: 'AB' }] }
  const cmd = tracerPassagesCommand(base, 'plan', data)
  expect(cmd.props.velocitySlice.watchedIds).toContain('fan')
  expect(() => tracerPassagesCommand(base, 'plan', { ...data, runId: 'other' })).toThrow(/run ID/)
  expect(() => tracerPassagesCommand(base, 'plan', { ...data, watchedIds: ['gone'] })).toThrow(/existing inputs/)
  const livePlan = { ...plan, props: { ...plan.props, ...cmd.props } } as ViewElement
  const live = { ...base, elements: { ...base.elements, plan: livePlan } } as ModelState
  expect(() => tracerPassagesCommand(live, 'plan', data)).toThrow(/already/)
  const stale = { ...live, elements: { ...live.elements, fan: { ...live.elements.fan, mark: 'changed' } } } as ModelState
  expect(readTracerPlayback(stale, livePlan)).toMatch(/OUT OF DATE/)
  const viewer = { setScalarField: jest.fn(), frameScalarField: jest.fn() }
  render(<TracerPlaybackPanel model={live} scalarViewer={viewer} />)
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  click('Tracer playback')
  click('Show tracer in 3D')
  fireEvent.change(screen.getByLabelText('Tracer frame'), { target: { value: '1' } })
  click('West')
  expect(screen.getByText('120 s elapsed')).toBeTruthy()
  expect(viewer.setScalarField).toHaveBeenLastCalledWith(expect.objectContaining({ roundCells: [
    expect.objectContaining({ band: 0 }), expect.objectContaining({ band: 2 }),
  ] }))
  click('Passages')
  expect(viewer.setScalarField).toHaveBeenLastCalledWith(expect.objectContaining({ roundCells: [] }))
})

it('opens exactly the requested 3D run paused, resets on a repeat and clears rather than substituting another run', () => {
  const volume = { runId: 'A', nx: 2, ny: 2, nz: 2, x0Mm: 500, y0Mm: 500, z0Mm: 3900,
    dxMm: 1000, dyMm: 500, dzMm: 200, sourceCell: 2, outletCells: [7], mask: 'IAAAIF',
    frames: ['AG', 'AAgAwAAAIAYA4A', 'ABYAAD'] }
  const props = tracerSliceCommand(model, 'plan', { ...spec, playback: { ...spec.playback!, volume } }).props
  const first = { ...plan, props: { ...plan.props, ...props } } as ViewElement
  const second = { ...first, id: asElementId('second'), name: 'Second case' }
  const live: ModelState = { ...saved, elements: { ...saved.elements, plan: first, second } }
  const viewer = { setScalarField: jest.fn(), frameScalarField: jest.fn() }
  const close = jest.fn()
  const rail = (m: ModelState, nonce = 1) => <TracerPlaybackRail model={m} error={null} onClose={close}
    scalarViewer={viewer} viewRequest={{ viewId: 'second', nonce }} levelId={null} levelName={null}
    onSelectSpace={jest.fn()} onOpenSpaces={jest.fn()} canEdit={false} />
  expect(playbackForView(plan as ViewElement)).toBeNull()
  expect(playbackForView(second)?.railId).toBe('tracer-3d')
  const { rerender } = render(rail(live))
  expect(screen.getByText('Second case')).toBeTruthy()
  expect(screen.queryByText(first.name)).toBeNull()
  expect(viewer.setScalarField).toHaveBeenCalledWith(expect.objectContaining({ nx: 2 }))
  fireEvent.click(screen.getByRole('button', { name: 'Play' }))
  expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Jump to first visible/ }))
  expect(screen.getByText('120 s elapsed')).toBeTruthy()
  rerender(rail(live, 2))
  expect(screen.getByText('0 s elapsed')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy()
  rerender(rail({ ...live, elements: { ...live.elements, fan: { ...live.elements.fan, mark: 'changed' } } } as ModelState))
  expect(screen.getByRole('status').textContent).toMatch(/OUT OF DATE/)
  expect(viewer.setScalarField).toHaveBeenLastCalledWith(null)
  rerender(rail({ ...live, elements: { ...saved.elements, plan: first } }))
  expect(screen.getByRole('status').textContent).toMatch(/no longer available/)
  expect(screen.queryByLabelText('Tracer frame')).toBeNull()
  fireEvent.click(screen.getByText('Close'))
  expect(close).toHaveBeenCalled()
})
