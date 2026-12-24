/** @jest-environment jsdom */
import { act, renderHook } from '@testing-library/react'
import type { ViewAtmosphere } from '@permitzip/bim-kernel'
import { viewAtmosphereFromControls } from '../src/editor/lighting/view-atmosphere-adapter'
import { useViewLight } from '../src/editor/lighting/use-view-light'

const HAUNTED: ViewAtmosphere = { useSolarTime: true, localTimeHours: 21.5, dayOfYear: 300, darkness: 0.8, fog: { visibilityMm: 9000, color: '#223344' }, flicker: 0.4 }
const SHOWN = { useSolarTime: true, localTimeHours: 21.5, dayOfYear: 300, darkness: 0.8, fog: HAUNTED.fog, flicker: 0.4 }

const newViewer = () => ({ setAtmosphere: jest.fn() })
type Shown = { readonly viewer: ReturnType<typeof newViewer> | null; readonly viewId?: string; readonly saved?: ViewAtmosphere }

const open = (first: Shown) => renderHook(({ viewer, viewId, saved }: Shown) => useViewLight(viewer, viewId, saved), { initialProps: first })

describe('the light of a saved 3D view', () => {
  it('is there when a plan was open first and the viewer came after the view', () => {
    const viewer = newViewer()
    const { result, rerender } = open({ viewer: null, viewId: 'plan' })
    rerender({ viewer: null, viewId: 'room', saved: HAUNTED })
    rerender({ viewer, viewId: 'room', saved: HAUNTED })
    expect(viewer.setAtmosphere).toHaveBeenLastCalledWith(expect.objectContaining(SHOWN))
    expect(result.current.value).toMatchObject({ localTimeHours: 21.5, mood: { darkness: 0.8 } })
  })

  it('keeps the saved environment through a preset change and clears it for the next saved view', () => {
    const viewer = newViewer()
    const saved: ViewAtmosphere = { hdriMode: 'studio', hdriIntensity: 0, hdriRotationDeg: -45 }
    const { result, rerender } = open({ viewer: null, viewId: 'room', saved })
    rerender({ viewer, viewId: 'room', saved })
    expect(viewer.setAtmosphere).toHaveBeenLastCalledWith(expect.objectContaining(saved))
    act(() => result.current.setPreset('evening'))
    expect(viewAtmosphereFromControls(result.current.value)).toMatchObject(saved)
    rerender({ viewer, viewId: 'hall', saved: { lightingPreset: 'overcast', hdriMode: 'auto' } })
    expect(viewer.setAtmosphere).toHaveBeenLastCalledWith(expect.objectContaining({ hdriMode: 'auto', hdriIntensity: 1, hdriRotationDeg: 0 }))
    rerender({ viewer, viewId: 'hall', saved: { lightingPreset: 'overcast' } })
    expect(viewer.setAtmosphere).toHaveBeenLastCalledWith(expect.objectContaining({ hdriMode: 'overcast' }))
  })

  it('is given to a second viewer too', () => {
    const second = newViewer()
    const { rerender } = open({ viewer: newViewer(), viewId: 'room', saved: HAUNTED })
    rerender({ viewer: second, viewId: 'room', saved: HAUNTED })
    expect(second.setAtmosphere).toHaveBeenLastCalledWith(expect.objectContaining(SHOWN))
  })

  it('stays as someone changed it through an edit to the model, and is the view\'s own when another view opens', () => {
    const viewer = newViewer()
    const { result, rerender } = open({ viewer, viewId: 'room', saved: HAUNTED })
    act(() => result.current.setPreset('noon'))
    const drawn = viewer.setAtmosphere.mock.calls.length
    rerender({ viewer, viewId: 'room', saved: { ...HAUNTED } })
    expect(viewer.setAtmosphere).toHaveBeenCalledTimes(drawn)
    expect(viewer.setAtmosphere).toHaveBeenLastCalledWith(expect.objectContaining({ preset: 'noon', useSolarTime: false }))
    rerender({ viewer, viewId: 'hall', saved: { ...HAUNTED, darkness: 0.2 } })
    expect(viewer.setAtmosphere).toHaveBeenLastCalledWith(expect.objectContaining({ ...SHOWN, darkness: 0.2 }))
  })

  it('leaves the viewer alone while nobody says anything about light', () => {
    const viewer = newViewer()
    open({ viewer, viewId: 'room' })
    expect(viewer.setAtmosphere).not.toHaveBeenCalled()
  })
})
