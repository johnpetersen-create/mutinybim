/** @jest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ViewElement } from '@permitzip/bim-kernel'
import { backgroundForFrom, clearViewBackgroundCache, pruneViewBackgroundCache, useViewBackgroundsFrom } from '../src/editor/views-sheets/view-backgrounds'

function plan(cutHeightMm: number): ViewElement {
  return {
    kind: 'view', id: 'plan' as ViewElement['id'], version: 1, authoredRev: {},
    name: 'Plan', viewType: 'floor_plan', props: { level: 'Level 1', cutHeightMm },
    cropMin: { x: 0, y: 0 }, cropMax: { x: 10000, y: 10000 },
  }
}

afterEach(clearViewBackgroundCache)

it('keeps a previous cut through a view edit but never across projects or link revisions', async () => {
  const cut = jest.fn(async ({ projectId }: { projectId: string }) => ({
    ok: true, status: 200, text: async () => '',
    json: async () => ({ backgrounds: [{ label: projectId, plan: { id: projectId, layers: [{ id: 'walls', segments: [0, 0, 100, 100] }], labels: [], bounds: {} } }] }),
  }))
  const port = { cut }
  const initialProps = { project: 'east', revision: '1', views: [plan(1200)] }
  const { result, rerender } = renderHook(
    ({ project, revision, views }) => useViewBackgroundsFrom(port, project, views, [], { referenceRevision: revision }),
    { initialProps },
  )
  const ready = (project: string) => waitFor(() => expect(result.current.states.plan).toMatchObject({ state: 'ready', drawn: [project] }))
  await ready('east')
  const edited = { ...initialProps, views: [plan(1500)] }
  rerender(edited)
  expect(result.current.states.plan).toMatchObject({ state: 'updating', drawn: ['east'] })
  await ready('east')
  rerender({ ...edited, project: 'west' })
  expect(result.current.backgrounds.plan).toEqual([])
  await ready('west')
  rerender({ ...edited, project: 'west', revision: '2' })
  expect(result.current.backgrounds.plan).toEqual([])
  await ready('west')
  expect(cut).toHaveBeenCalledTimes(4)
})

function answer(label: string) {
  return {
    ok: true, status: 200, text: async () => '',
    json: async () => ({ backgrounds: [{ label, plan: { id: label, layers: [{ id: 'walls', segments: [0, 0, 100, 100] }], labels: [], bounds: {} } }] }),
  }
}

function pendingCut() {
  let release!: (response: ReturnType<typeof answer>) => void
  const pending = new Promise<ReturnType<typeof answer>>(resolve => { release = resolve })
  return { pending, release }
}

it('does not paint a late cut after switching projects or replacing the link', async () => {
  const east = pendingCut()
  const west = pendingCut()
  const cut = jest.fn().mockReturnValueOnce(east.pending).mockReturnValueOnce(west.pending).mockResolvedValue(answer('new'))
  const port = { cut }
  const views = [plan(1200)]
  const { result, rerender } = renderHook(
    ({ project, revision }) => useViewBackgroundsFrom(port, project, views, [], { referenceRevision: revision }),
    { initialProps: { project: 'east', revision: '1' } },
  )
  rerender({ project: 'west', revision: '1' })
  rerender({ project: 'west', revision: '2' })
  await waitFor(() => expect(result.current.states.plan).toMatchObject({ state: 'ready', drawn: ['new'] }))
  await act(async () => { east.release(answer('east')); west.release(answer('west')) })
  expect(result.current.states.plan).toMatchObject({ state: 'ready', drawn: ['new'] })
  expect(cut).toHaveBeenCalledTimes(3)
})

it('drops the previous host’s cut when the editor no longer has a linked-model port', async () => {
  const port = { cut: async () => answer('private') }
  const views = [plan(1200)]
  const { result, rerender } = renderHook(
    (enabled: boolean) => useViewBackgroundsFrom(enabled ? port : undefined, 'project', views), { initialProps: true },
  )
  await waitFor(() => expect(result.current.states.plan).toMatchObject({ state: 'ready', drawn: ['private'] }))
  rerender(false)
  expect(result.current.backgrounds.plan).toEqual([])
  await waitFor(() => expect(result.current.states.plan).toMatchObject({ state: 'ready', drawn: [] }))
})

it('does not let an evicted request overwrite the replacement in the shared cache', async () => {
  const old = pendingCut()
  const cut = jest.fn().mockReturnValueOnce(old.pending).mockResolvedValue(answer('new'))
  const port = { cut }
  const views = [plan(1200)]
  const usePlanBackground = () => useViewBackgroundsFrom(port, 'project', views)
  const first = renderHook(usePlanBackground)
  first.unmount()
  expect(pruneViewBackgroundCache()).toBe(1)
  const replacement = renderHook(usePlanBackground)
  await waitFor(() => expect(replacement.result.current.states.plan).toMatchObject({ state: 'ready', drawn: ['new'] }))
  replacement.unmount()
  await act(async () => { old.release(answer('old')) })
  const reopened = renderHook(usePlanBackground)
  expect(reopened.result.current.states.plan).toMatchObject({ state: 'ready', drawn: ['new'] })
  expect(cut).toHaveBeenCalledTimes(2)
})

it('does not let an evicted failure remove a newer in-flight request', async () => {
  const old = pendingCut()
  const cut = jest.fn().mockReturnValueOnce(old.pending).mockResolvedValue(answer('new'))
  const port = { cut }
  const req = { kind: 'plan', level: 'L1', cutHeightMm: 1200 } as const
  const initial = backgroundForFrom(port, 'project', req)
  pruneViewBackgroundCache()
  const current = backgroundForFrom(port, 'project', req)
  old.release({ ...answer('old'), ok: false, status: 503 })
  await expect(initial).rejects.toThrow('HTTP 503')
  expect(backgroundForFrom(port, 'project', req)).toBe(current)
})
