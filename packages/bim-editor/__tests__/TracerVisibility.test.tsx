// SPDX-License-Identifier: Apache-2.0
/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { encodeTracerRuns, type TracerPassagesInput } from '@permitzip/bim-pack-thermal'
import { TracerVolume } from '../src/editor/ventilation/TracerVolume'

const volume = {
  runId: 'demo', nx: 2, ny: 2, nz: 1, x0Mm: 0, y0Mm: 0, z0Mm: 0, dxMm: 500, dyMm: 500, dzMm: 500,
  sourceCell: 0, outletCells: [], mask: encodeTracerRuns([1, 0, 1, 1]),
  frames: [[0, 0, 0], [0, 0, 0], [0, 3, 0]].map(encodeTracerRuns),
}
const cell = (x: number) => ({ centerMm: [x, 0, 0] as [number, number, number],
  axis: [1, 0, 0] as [number, number, number], diameterMm: 150, lengthMm: 250 })
const frames = [{ seconds: 0 }, { seconds: 7.5 }, { seconds: 42 }]
const passages: TracerPassagesInput = {
  runId: volume.runId, watchedIds: ['fan'], method: 'Test',
  routes: [{ label: 'North', cells: [cell(0), cell(250)] }, { label: 'South', cells: [cell(500)] }],
  frames: [[0, 0, 0], [0, 1, 1], [4, 1, 0]].map((values, i) => ({ seconds: frames[i]!.seconds, bands: encodeTracerRuns(values) })),
}

it('finds the first visible sample by actual solver time and follows filters across a run shared by two routes', () => {
  const viewer = { setScalarField: jest.fn(), frameScalarField: jest.fn() }
  const onSeek = jest.fn()
  const panel = (index: number) => <TracerVolume {...{ volume, passages, viewer, index, onSeek, frames }}
    source="Outlet" active outlets={[]} />
  const { rerender } = render(panel(0))
  const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
  expect(screen.getByText(/below the display cutoff/)).toBeTruthy()
  click(/Jump to first visible tracer · 7.5 s/)
  expect(onSeek).toHaveBeenCalledWith(1)
  rerender(panel(1))
  expect(screen.getByText('North, South')).toBeTruthy()
  expect(viewer.setScalarField).toHaveBeenLastCalledWith(expect.objectContaining({ roundCells: [
    expect.objectContaining({ band: 0 }), expect.objectContaining({ band: 1 }), expect.objectContaining({ band: 1 }),
  ] }))
  click('South')
  click('Show at or above 1% of reference')
  click(/Jump to first visible tracer · 42 s/)
  expect(onSeek).toHaveBeenLastCalledWith(2)
  click('Volume')
  expect(screen.queryByText(/Jump to/)).toBeNull()
  expect(screen.getByText(/No sample reaches/)).toBeTruthy()
  click('North')
  rerender(panel(2))
  expect(screen.getByText('North', { selector: 'strong' })).toBeTruthy()
  click('Volume')
  expect(screen.getByText('Volume, North')).toBeTruthy()
  click('Passages')
  expect(screen.getByText('Volume', { selector: 'strong' })).toBeTruthy()
  expect(viewer.frameScalarField).not.toHaveBeenCalled()
})

it('frames a volume once on direct open and cancels pending camera work on close', () => {
  jest.useFakeTimers()
  try {
    const viewer = { setScalarField: jest.fn(), frameScalarField: jest.fn() }
    const panel = (index: number) => <TracerVolume {...{ volume, viewer, index, frames }}
      source="Outlet" active outlets={[]} autoFrame onSeek={jest.fn()} />
    const { rerender, unmount } = render(panel(0))
    expect(screen.getByText(/Jump to first visible tracer · 42 s/)).toBeTruthy()
    act(() => jest.advanceTimersByTime(50))
    rerender(panel(2))
    act(() => jest.advanceTimersByTime(50))
    expect(viewer.frameScalarField).toHaveBeenCalledTimes(1)
    unmount()
    expect(viewer.setScalarField).toHaveBeenLastCalledWith(null)
    render(panel(0)).unmount()
    act(() => jest.advanceTimersByTime(50))
    expect(viewer.frameScalarField).toHaveBeenCalledTimes(1)
  } finally {
    jest.useRealTimers()
  }
})
