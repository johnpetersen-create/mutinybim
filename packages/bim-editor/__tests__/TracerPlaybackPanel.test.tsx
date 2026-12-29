// SPDX-License-Identifier: Apache-2.0
/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { asElementId, type ModelState, type ViewElement } from '@permitzip/bim-kernel'
import { readTracerPlayback, tracerSliceCommand, type TracerSliceInput } from '@permitzip/bim-pack-thermal'
import { TracerPlaybackPanel } from '../src/editor/ventilation/TracerPlaybackPanel'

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
