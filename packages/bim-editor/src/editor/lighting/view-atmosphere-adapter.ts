import type { ViewAtmosphere } from '@permitzip/bim-kernel'
import type { SceneLightingPreset } from '@permitzip/bim-viewer-3d'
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
  const preset: SceneLightingPreset =
    viewAtmosphere.lightingPreset === 'dusk'
      ? 'evening'
      : viewAtmosphere.lightingPreset === 'overcast'
        ? 'noon'
        : (viewAtmosphere.lightingPreset ?? 'noon')
  const hdriPreset: AtmosphereHdriPreset =
    viewAtmosphere.hdriMode === 'studio'
      ? 'studio-neutral'
      : viewAtmosphere.hdriMode === 'overcast'
        ? 'overcast-daylight'
        : viewAtmosphere.hdriMode === 'golden_hour'
          ? 'golden-hour'
          : viewAtmosphere.hdriMode === 'custom'
            ? 'custom'
            : viewAtmosphere.lightingPreset === 'overcast'
              ? 'overcast-daylight'
              : 'physical_sky'
  const sc = viewAtmosphere.siteContext
  return {
    preset,
    useSolarTime:
      viewAtmosphere.useSolarTime ??
      (viewAtmosphere.localTimeHours !== undefined || viewAtmosphere.dayOfYear !== undefined),
    localTimeHours: viewAtmosphere.localTimeHours ?? 14.0,
    dayOfYear: Math.min(365, Math.max(1, viewAtmosphere.dayOfYear ?? 172)),
    hdriPreset,
    customHdriUrl: viewAtmosphere.hdriMode === 'custom' && viewAtmosphere.hdriUri ? viewAtmosphere.hdriUri : '',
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
  }
}
