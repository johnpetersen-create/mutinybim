// SPDX-License-Identifier: Apache-2.0
/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { asElementId, type ModelState, type ViewElement } from '@permitzip/bim-kernel'
import { readVelocityPlayback, velocityGlyphs, velocityPlaybackCommand, velocitySliceCommand, type VelocityPlaybackInput } from '@permitzip/bim-pack-thermal'
import { VelocityPlaybackPanel } from '../src/editor/ventilation/VelocityPlaybackPanel'

const view = { id: 'plan', name: 'Upper plane', kind: 'view', viewType: 'floor_plan', props: { level: 'Upper' } } as unknown as ViewElement
const model = { modelId: 'demo', settings: {}, elements: {
  plan: view, floor: { id: 'floor', kind: 'level', name: 'Upper', elevationMm: 3000 },
  room: { id: 'room', kind: 'space', levelId: 'floor', ceilingHeightMm: 2700, name: 'Test' },
  fan: { id: 'fan', kind: 'part', mark: 'EF-1' },
} } as unknown as ModelState
const spec: VelocityPlaybackInput = {
  spaceId: 'room', watchedIds: ['fan'], solver: 'Synthetic', runId: 'A', ranAt: '2026-04-01T00:00:00Z',
  grid: { x0Mm: 500, y0Mm: 500, zMm: [3900, 4900], dxMm: 1000, dyMm: 1000, nx: 2, ny: 1 },
  unit: 'm/s', printFrame: 1, printLayer: 0,
  frames: [
    { seconds: 0, vectors: [[1, 0, 0], null, [0, 0, 1], [0, 0, 0]] },
    { seconds: 0.5, vectors: [[0, 2, 0], null, [0, 0, 1], [0, 0, 0]] },
    { seconds: 2, vectors: [[-1, 0, 0], null, [0, 0, -1], [0, 0, 0]] },
  ],
}
const cmd = velocityPlaybackCommand(model, 'plan', spec)
const plan = { ...view, props: { ...view.props, ...cmd.props } }
const saved = { ...model, elements: { ...model.elements, plan } } as ModelState
const changed = { ...saved, elements: { ...saved.elements, fan: { ...saved.elements[asElementId('fan')], mark: 'new' } } } as unknown as ModelState

it('uses supplied XYZ directions and elevations, distinguishing zero from a mask', () => {
  const s = cmd.props.velocityPlayback
  expect(velocityGlyphs(s, 0, 0)).toHaveLength(1)
  expect(velocityGlyphs(s, 0, 0)[0]?.points[0]).toEqual({ x: 910, y: 500 })
  expect(velocityGlyphs(s, 1, 0)[0]?.points[0]).toEqual({ x: 500, y: 910 })
  expect(velocityGlyphs(s, 2, 1).map(v => v.speed)).toEqual([1, 0])
  expect(velocityGlyphs(s, 0, 1)[0]?.color).not.toBe(velocityGlyphs(s, 2, 1)[0]?.color)
})

it('refuses malformed frames, wrong elevation, out-of-range print selection and stale refreshes', () => {
  for (const bad of [
    { printFrame: 3 }, { printLayer: 2 }, { grid: { ...spec.grid, zMm: [1000, 3900] } },
    { grid: { ...spec.grid, zMm: [3900, 3800] } }, { grid: { ...spec.grid, nx: 3 } },
    { frames: [...spec.frames].reverse() }, { frames: [spec.frames[0], spec.frames[0]] },
  ]) expect(() => velocityPlaybackCommand(model, 'plan', { ...spec, ...bad } as VelocityPlaybackInput)).toThrow()
  expect(() => velocityPlaybackCommand(saved, 'plan', spec)).toThrow(/Refresh/)
  expect(() => velocitySliceCommand(saved, 'plan', { x0Mm: 0, y0Mm: 0, dxMm: 100, dyMm: 100, solver: 'Demo', unit: 'm/s', spaceId: 'room', zMm: 3900, runId: 'C', ranAt: spec.ranAt, rows: [[1]] })).toThrow()
  expect(velocityPlaybackCommand(saved, 'plan', { ...spec, runId: 'B', replacesRunId: 'A', watchedIds: undefined, ranAt: '2026-04-02T00:00:00Z' }).props.velocityPlayback.watchedIds).toContain('fan')
  expect(readVelocityPlayback(changed, plan)).toMatch(/out of date/)
})

it('plays irregular times, scrubs, stops and hides stale frames while leaving the printed snapshot alone', () => {
  jest.useFakeTimers()
  try {
    const before = JSON.stringify(saved)
    const { rerender } = render(<VelocityPlaybackPanel model={saved} />)
    fireEvent.click(screen.getByRole('button', { name: 'Airflow playback' }))
    const slider = screen.getByLabelText('Velocity frame') as HTMLInputElement
    fireEvent.click(screen.getByRole('button', { name: 'Play' }))
    act(() => { jest.advanceTimersByTime(500) })
    expect(slider.value).toBe('1')
    act(() => { jest.advanceTimersByTime(1499) })
    expect(slider.value).toBe('1')
    fireEvent.change(slider, { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(slider.value).toBe('0')
    expect(JSON.stringify(saved)).toBe(before)
    rerender(<VelocityPlaybackPanel model={changed} />)
    expect(screen.queryByLabelText('Velocity frame')).toBeNull()
    expect(screen.getByRole('status').textContent).toMatch(/out of date/)
  } finally { jest.useRealTimers() }
})

it('shows real sample spacing at the selected rate and signed speed changes at one unmasked point', () => {
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
  const frames: VelocityPlaybackInput['frames'] = [
    { seconds: 0, vectors: [null, [0, 3, 4], null, null] },
    { seconds: 6, vectors: [[8, 0, 0], [0, 0, 7], null, null] },
    { seconds: 7.5, vectors: [[9, 0, 0], [0, 0, 0], null, null] },
    { seconds: 9, vectors: [[9, 0, 0], null, null, null] },
  ]
  const replacement = velocityPlaybackCommand(model, 'plan', { ...spec, frames })
  const demo = { ...view, props: { ...view.props, ...replacement.props } }
  render(<VelocityPlaybackPanel model={{ ...model, elements: { ...model.elements, plan: demo } } as ModelState} />)
  fireEvent.click(screen.getByRole('button', { name: 'Airflow playback' }))
  const probe = screen.getByLabelText('Probe cell') as HTMLInputElement
  const seek = (value: number) => fireEvent.change(screen.getByLabelText('Velocity frame'), { target: { value: String(value) } })
  expect(probe.value).toBe('1')
  expect(screen.getByText(/Arrows stay at fixed points/)).toBeTruthy()
  expect(screen.getByText(/Speed 5.00 m\/s/)).toBeTruthy()
  expect(screen.getByText('Next step · 6 s simulated · 6 s at 1×')).toBeTruthy()
  expect(screen.queryByText(/Speed change/)).toBeNull()
  fireEvent.click(screen.getByLabelText('Playback speed'))
  fireEvent.click(screen.getByRole('option', { name: '30×' }))
  expect(screen.getByText('Next step · 6 s simulated · 0.2 s at 30×')).toBeTruthy()
  seek(1)
  expect(screen.getByText('Next step · 1.5 s simulated · 0.05 s at 30×')).toBeTruthy()
  expect(screen.getByText('Speed change +2.00 m/s since 0 s')).toBeTruthy()
  seek(2)
  expect(screen.getByText('Speed change -7.00 m/s since 6 s')).toBeTruthy()
  seek(3)
  expect(probe.value).toBe('1')
  expect(screen.getByText('Masked cell')).toBeTruthy()
  expect(screen.queryByText(/Speed change/)).toBeNull()
  expect(screen.getByText('Final sample')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Select available probe' }))
  expect(probe.value).toBe('0')
  expect(screen.getByText('Speed change 0 m/s since 7.5 s')).toBeTruthy()
  seek(1)
  expect(screen.getByText('Previous sample masked')).toBeTruthy()
  expect(screen.queryByText(/Speed change/)).toBeNull()
})

it('identifies a fully masked elevation without inventing zero velocity', () => {
  const frames = spec.frames.map(f => ({ ...f, vectors: f.vectors.map((v, i) => i < 2 ? null : v) }))
  const replacement = velocityPlaybackCommand(model, 'plan', { ...spec, frames })
  const masked = { ...view, props: { ...view.props, ...replacement.props } }
  render(<VelocityPlaybackPanel model={{ ...model, elements: { ...model.elements, plan: masked } } as ModelState} />)
  fireEvent.click(screen.getByRole('button', { name: 'Airflow playback' }))
  expect(screen.getByRole('status').textContent).toMatch(/All cells masked/)
  expect(screen.getByText('Masked cell')).toBeTruthy()
})

it('carries elapsed simulation time across pauses and rate changes, and resets on stop, seek and replay', () => {
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
  jest.useFakeTimers()
  try {
    render(<VelocityPlaybackPanel model={saved} />)
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
    const wait = (ms: number) => act(() => { jest.advanceTimersByTime(ms) })
    click('Airflow playback')
    const slider = screen.getByLabelText('Velocity frame') as HTMLInputElement
    click('Play')
    wait(300)
    click('Pause')
    wait(10000)
    click('Play')
    wait(199)
    expect(slider.value).toBe('0')
    wait(1)
    expect(slider.value).toBe('1')
    wait(500)
    fireEvent.click(screen.getByLabelText('Playback speed'))
    fireEvent.click(screen.getByRole('option', { name: '5×' }))
    wait(199)
    expect(slider.value).toBe('1')
    wait(1)
    expect(slider.value).toBe('2')
    click('Play')
    wait(99)
    expect(slider.value).toBe('0')
    click('Stop')
    click('Play')
    wait(99)
    expect(slider.value).toBe('0')
    fireEvent.change(slider, { target: { value: '1' } })
    click('Play')
    wait(299)
    expect(slider.value).toBe('1')
    wait(1)
    expect(slider.value).toBe('2')
  } finally { jest.useRealTimers() }
})

it('opens the requested second plan paused and never substitutes the first when that plan disappears', () => {
  const second = { ...view, id: asElementId('second'), name: 'Second case' }
  const base = { ...saved, elements: { ...saved.elements, second } } as ModelState
  const props = velocityPlaybackCommand(base, 'second', { ...spec, runId: 'B' }).props
  const both = { ...base, elements: { ...base.elements, second: { ...second, props: { ...second.props, ...props } } } } as ModelState
  const viewer = { setVectorField: jest.fn(), frameVectorField: jest.fn() }
  const { rerender } = render(<VelocityPlaybackPanel model={both} initialPlanId="second" vectorViewer={viewer} />)
  expect(screen.getByLabelText('Velocity plan').title).toBe('Second case')
  expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy()
  expect(document.activeElement === screen.getByRole('button', { name: 'Close airflow playback' })).toBe(true)
  fireEvent.click(screen.getByText('Show in 3D'))
  expect(viewer.setVectorField.mock.lastCall?.[0]).toHaveLength(3)
  rerender(<VelocityPlaybackPanel model={saved} initialPlanId="second" vectorViewer={viewer} />)
  expect(viewer.setVectorField).toHaveBeenLastCalledWith(null)
  expect(screen.queryByLabelText('Velocity frame')).toBeNull()
  expect(screen.getByRole('status').textContent).toMatch(/no longer available/)
})

it('stops on removal of the default case and lets the user choose another without reopening the rail', () => {
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
  const alternate = { ...plan, id: asElementId('second'), name: 'Remaining case' }
  const remaining = { ...saved, elements: { ...model.elements, plan: view, second: alternate } } as ModelState
  const { rerender } = render(<VelocityPlaybackPanel model={saved} />)
  fireEvent.click(screen.getByText('Airflow playback'))
  fireEvent.click(screen.getByText('Play'))
  rerender(<VelocityPlaybackPanel model={remaining} />)
  expect(screen.queryByLabelText('Velocity frame')).toBeNull()
  expect(screen.getByRole('status').textContent).toMatch(/no longer available/)
  fireEvent.click(screen.getByLabelText('Velocity plan'))
  fireEvent.click(screen.getByRole('option', { name: 'Remaining case' }))
  expect(screen.getByLabelText('Velocity plan').title).toBe('Remaining case')
  expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy()
})

it('shows actual XYZ samples in the live viewer, follows time and clears them on stale data', () => {
  const setVectorField = jest.fn()
  const viewer = { setVectorField, frameVectorField: jest.fn() }
  const { rerender } = render(<VelocityPlaybackPanel model={saved} vectorViewer={viewer} />)
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  click('Airflow playback')
  expect(setVectorField).not.toHaveBeenCalled()
  click('Show in 3D')
  const vectors = () => setVectorField.mock.lastCall?.[0]
  expect(vectors()).toMatchObject([
    { centerMm: [500, 500, 3900], direction: [1, 0, 0] },
    { centerMm: [500, 500, 4900], direction: [0, 0, 1] },
    { centerMm: [1500, 500, 4900], direction: [0, 0, 0] },
  ])
  click('Frame arrows')
  expect(viewer.frameVectorField).toHaveBeenCalledTimes(1)
  fireEvent.change(screen.getByLabelText('Velocity frame'), { target: { value: '2' } })
  expect(vectors()[1].direction).toEqual([0, 0, -1])
  click('Selected height only')
  expect(vectors()).toHaveLength(1)
  expect(vectors()[0].direction).toEqual([-1, 0, 0])
  click('Hide in 3D')
  expect(vectors()).toBeNull()
  click('Show in 3D')
  rerender(<VelocityPlaybackPanel model={changed} vectorViewer={viewer} />)
  expect(vectors()).toBeNull()
})

it('can open the model from plan and clears the old viewer on exit', () => {
  const onOpenModel3d = jest.fn()
  const viewer = { setVectorField: jest.fn(), frameVectorField: jest.fn() }
  const { rerender, unmount } = render(<VelocityPlaybackPanel model={saved} onOpenModel3d={onOpenModel3d} />)
  fireEvent.click(screen.getByText('Airflow playback'))
  fireEvent.click(screen.getByText('Show in 3D'))
  expect(onOpenModel3d).toHaveBeenCalled()
  rerender(<VelocityPlaybackPanel model={saved} vectorViewer={viewer} />)
  expect(viewer.setVectorField.mock.lastCall?.[0]).toHaveLength(3)
  unmount()
  expect(viewer.setVectorField).toHaveBeenLastCalledWith(null)
})
