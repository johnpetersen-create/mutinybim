// SPDX-License-Identifier: Apache-2.0
import { act, renderHook } from '@testing-library/react'
import { DEFAULT_SETTINGS, importedBodiesChanged, type ModelState, type Revision } from '@permitzip/bim-kernel'
import { LintEngine } from '@permitzip/bim-lint'
import { loadAddOns } from '../src/contracts/building-model/add-ons'
import { useCoordinationFrom } from '../src/editor/coordination/use-coordination'

const advance = (ms: number) => act(() => { jest.advanceTimersByTime(ms) })

afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
})

it.each([
  { files: 3, interval: 5 },
  { files: 50, interval: 100 },
])('rechecks once after $files mesh files arrive $interval ms apart', async ({ files, interval }) => {
  await loadAddOns()
  jest.useFakeTimers()
  const model: ModelState = { modelId: 'local', revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const check = jest.spyOn(LintEngine.prototype, 'check')
  const { result, unmount } = renderHook(() => useCoordinationFrom(undefined, 'project', model.modelId, model))
  advance(30) // Initial check after the loading state paints.
  expect(result.current.state.status).toBe('ready')
  expect(check).toHaveBeenCalledTimes(1)

  // Separate turns let React run effects between arrivals, as it does in the editor.
  for (let i = 0; i < files; i++) {
    if (i > 0) advance(interval)
    act(() => { importedBodiesChanged() })
  }
  advance(499)
  expect(check).toHaveBeenCalledTimes(1)
  advance(1) // The last arrival has now had 500 ms of quiet.
  advance(30)
  expect(result.current.state.status).toBe('ready')
  expect(check).toHaveBeenCalledTimes(2)
  advance(1500)
  expect(check).toHaveBeenCalledTimes(2)

  act(() => { importedBodiesChanged() })
  unmount()
  advance(1500)
  expect(check).toHaveBeenCalledTimes(2)
})
