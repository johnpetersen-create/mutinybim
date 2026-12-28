// SPDX-License-Identifier: Apache-2.0
import { act, renderHook, waitFor } from '@testing-library/react'
import { DEFAULT_SETTINGS, importedBodiesChanged, type ModelState, type Revision } from '@permitzip/bim-kernel'
import { LintEngine } from '@permitzip/bim-lint'
import { loadAddOns } from '../src/contracts/building-model/add-ons'
import { useCoordinationFrom } from '../src/editor/coordination/use-coordination'

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

it('checks again once when parts\' shapes arrive, however many arrive together', async () => {
  await loadAddOns()
  const model: ModelState = { modelId: 'local', revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const check = jest.spyOn(LintEngine.prototype, 'check')
  const { result } = renderHook(() => useCoordinationFrom(undefined, 'project', model.modelId, model))
  await waitFor(() => expect(result.current.state.status).toBe('ready'))
  expect(check).toHaveBeenCalledTimes(1)
  // Three mesh files loading a few milliseconds apart, as a batch does.
  await act(async () => {
    importedBodiesChanged()
    await pause(5)
    importedBodiesChanged()
    await pause(5)
    importedBodiesChanged()
  })
  await waitFor(() => expect(check).toHaveBeenCalledTimes(2))
  await act(() => pause(100))
  expect(check).toHaveBeenCalledTimes(2)
  check.mockRestore()
})

it('checks once more when 50 mesh files arrive 100 ms apart, after the last', async () => {
  await loadAddOns()
  const model: ModelState = { modelId: 'local', revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const check = jest.spyOn(LintEngine.prototype, 'check')
  const { result } = renderHook(() => useCoordinationFrom(undefined, 'project', model.modelId, model))
  await waitFor(() => expect(result.current.state.status).toBe('ready'))
  const first = check.mock.calls.length
  // Outside act, so React renders and runs the effects as each file arrives, as in the editor.
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  for (let i = 0; i < 50; i++) {
    importedBodiesChanged()
    await pause(100)
  }
  await pause(1500)
  error.mockRestore()
  expect(check.mock.calls.length - first).toBe(1)
  check.mockRestore()
}, 20_000)
