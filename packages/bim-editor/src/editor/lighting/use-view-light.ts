import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ViewAtmosphere } from '@permitzip/bim-kernel'
import type { ModelViewer3D, SceneLightingPreset } from '@permitzip/bim-viewer-3d'
import { DEFAULT_ATMOSPHERE_CONTROLS_VALUE, type AtmosphereControlsValue } from './AtmosphereControlsPopover'
import { atmosphereControlsFromView, viewAtmosphereFromControls } from './view-atmosphere-adapter'

type Viewer = Pick<ModelViewer3D, 'setAtmosphere'>

const START: AtmosphereControlsValue = { ...DEFAULT_ATMOSPHERE_CONTROLS_VALUE, spotShadows: true }

function lightViewer(viewer: Viewer, value: AtmosphereControlsValue): void {
  viewer.setAtmosphere({
    useSolarTime: value.useSolarTime,
    preset: value.preset,
    localTimeHours: value.localTimeHours,
    dayOfYear: value.dayOfYear,
    hdriMode: viewAtmosphereFromControls(value).hdriMode ?? 'auto',
    hdriUri: value.customHdriUrl.trim() || null,
    hdriIntensity: value.hdriIntensity ?? 1,
    hdriRotationDeg: value.hdriRotationDeg ?? 0,
    hdriAsBackground: value.hdriAsBackground,
    exposureOffset: value.exposureOffset ?? 0,
    emitterDimmer: value.emitterDimmer,
    emitterColorTempK: value.emitterColorTempK,
    interiorSpotShadows: value.spotShadows,
    siteContext: value.siteLayers,
    darkness: value.mood?.darkness ?? 0,
    fog: value.mood?.fog ?? null,
    flicker: value.mood?.flicker ?? 0,
    flashlight: value.mood?.flashlight ?? null,
  })
}

/**
 * The light of the 3D view: what the open view says, until someone changes it.
 * This is the one place that gives it to the viewer, which happens whenever the
 * light or the viewer is another. A page that opened on a drawing has no viewer
 * yet, and the first one it gets is lit like any other.
 */
export function useViewLight(viewer: Viewer | null, viewId: string | undefined, saved: ViewAtmosphere | undefined) {
  const [value, setValue] = useState(START)
  const setPreset = useCallback((preset: SceneLightingPreset) => setValue((was) => ({ ...was, preset, useSolarTime: false })), [])

  // An edit to the model gives the same light in a new object, and that is no reason to undo what someone changed.
  const says = saved && JSON.stringify(saved)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `says` stands for `saved`
  const light = useMemo(() => saved && atmosphereControlsFromView(saved), [says])
  useEffect(() => {
    if (viewId && light) setValue(light)
  }, [viewId, light])

  useEffect(() => {
    // Until a view or a person says something, the viewer keeps the light it starts with.
    if (viewer && value !== START) lightViewer(viewer, value)
  }, [viewer, value])

  return { value, setValue, setPreset }
}
