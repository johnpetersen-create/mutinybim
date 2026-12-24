import { resolveViewLighting, viewMoodOf, type ViewAtmosphere } from '@permitzip/bim-kernel'
import type { AtmosphereControlsValue, AtmosphereHdriPreset } from './AtmosphereControlsPopover'

const DEFAULT_SITE_LAYERS = {
  terrain: true,
  imagery: true,
  massing: true,
  scatter: true,
} as const

/** Convert a saved kernel `ViewAtmosphere` into controlled `AtmosphereControlsValue` state. */
export function atmosphereControlsFromView(
  viewAtmosphere: ViewAtmosphere | undefined,
): AtmosphereControlsValue {
  if (!viewAtmosphere) {
    return {
      preset: 'noon',
      useSolarTime: false,
      localTimeHours: 14.0,
      dayOfYear: 172,
      hdriPreset: 'physical_sky',
      customHdriUrl: '',
      hdriAsBackground: false,
      exposureOffset: 0,
      emitterDimmer: 1.0,
      emitterColorTempK: null,
      spotShadows: true,
      siteLayers: DEFAULT_SITE_LAYERS,
    }
  }
  const light = resolveViewLighting(viewAtmosphere)
  const hdriMode = viewAtmosphere.hdriMode ?? (light.overcastHdri ? 'overcast' : 'auto')
  const hdriPreset: AtmosphereHdriPreset =
    hdriMode === 'studio'
      ? 'studio-neutral'
      : hdriMode === 'overcast'
        ? 'overcast-daylight'
        : hdriMode === 'golden_hour'
          ? 'golden-hour'
          : hdriMode === 'custom'
            ? 'custom'
            : 'physical_sky'
  const sc = viewAtmosphere.siteContext
  return {
    preset: light.preset,
    useSolarTime: light.useSolarTime,
    localTimeHours: light.localTimeHours,
    dayOfYear: Math.min(365, Math.max(1, light.dayOfYear)),
    hdriPreset,
    customHdriUrl: viewAtmosphere.hdriMode === 'custom' && viewAtmosphere.hdriUri ? viewAtmosphere.hdriUri : '',
    hdriIntensity: viewAtmosphere.hdriIntensity ?? 1,
    hdriRotationDeg: viewAtmosphere.hdriRotationDeg ?? 0,
    hdriAsBackground: viewAtmosphere.hdriAsBackground ?? false,
    exposureOffset: viewAtmosphere.exposureOffset ?? 0,
    emitterDimmer: viewAtmosphere.emitterDimmer ?? 1.0,
    emitterColorTempK: viewAtmosphere.emitterColorTempK !== undefined ? viewAtmosphere.emitterColorTempK : null,
    spotShadows: viewAtmosphere.interiorSpotShadows ?? true,
    siteLayers: {
      terrain: sc?.terrain ?? true,
      imagery: sc?.imagery ?? true,
      massing: sc?.massing ?? true,
      scatter: sc?.scatter ?? true,
    },
    mood: viewMoodOf(viewAtmosphere),
  }
}

/** Convert controlled `AtmosphereControlsValue` state into a kernel `ViewAtmosphere` payload. */
export function viewAtmosphereFromControls(value: AtmosphereControlsValue): ViewAtmosphere {
  const hdriMode =
    value.hdriPreset === 'physical_sky'
      ? 'auto'
      : value.hdriPreset === 'studio-neutral'
        ? 'studio'
        : value.hdriPreset === 'overcast-daylight'
          ? 'overcast'
          : value.hdriPreset === 'golden-hour'
            ? 'golden_hour'
            : 'custom'
  const customUri = value.customHdriUrl.trim()
  return {
    lightingPreset:
      value.preset === 'night_blackout_90min'
        ? 'night_blackout'
        : value.preset === 'no_shadows'
          ? 'overcast'
          : value.preset,
    useSolarTime: value.useSolarTime,
    localTimeHours: value.localTimeHours,
    dayOfYear: value.dayOfYear,
    hdriMode,
    hdriUri: hdriMode === 'custom' && customUri ? customUri : null,
    ...(value.hdriIntensity !== undefined ? { hdriIntensity: value.hdriIntensity } : {}),
    ...(value.hdriRotationDeg !== undefined ? { hdriRotationDeg: value.hdriRotationDeg } : {}),
    hdriAsBackground: value.hdriAsBackground,
    ...(value.exposureOffset !== undefined ? { exposureOffset: value.exposureOffset } : {}),
    emitterDimmer: value.emitterDimmer,
    emitterColorTempK: value.emitterColorTempK,
    interiorSpotShadows: value.spotShadows,
    siteContext: {
      terrain: value.siteLayers.terrain,
      imagery: value.siteLayers.imagery,
      massing: value.siteLayers.massing,
      scatter: value.siteLayers.scatter,
    },
    ...value.mood,
  }
}
