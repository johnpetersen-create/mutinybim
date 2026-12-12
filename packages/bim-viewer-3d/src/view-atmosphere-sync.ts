import type { ViewAtmosphere, ViewLightingPreset } from "@permitzip/bim-kernel";
import {
  DEFAULT_ATMOSPHERE_STATE,
  DEFAULT_SITE_CONTEXT_VISIBILITY,
  type AtmosphereState,
} from "./atmosphere-controller";
import type { SceneLightingPreset } from "./scene-lighting";

function resolveLightingPreset(preset: ViewLightingPreset | undefined): {
  readonly preset: SceneLightingPreset;
  readonly overcastHdri: boolean;
} {
  switch (preset) {
    case "morning":
    case "noon":
    case "afternoon":
    case "evening":
    case "night":
    case "night_blackout":
      return { preset, overcastHdri: false };
    case "dusk":
      return { preset: "evening", overcastHdri: false };
    case "overcast":
      return { preset: "noon", overcastHdri: true };
    default:
      return { preset: DEFAULT_ATMOSPHERE_STATE.preset, overcastHdri: false };
  }
}

/**
 * Resolve a viewer `AtmosphereState` from a saved kernel `ViewAtmosphere`.
 * Absent fields inherit `DEFAULT_ATMOSPHERE_STATE` so partial saved records
 * (e.g., `{ lightingPreset: "dusk", exposureOffset: 0.2 }`) stay forward-compatible.
 */
export function atmosphereStateFromView(
  viewAtmosphere: ViewAtmosphere | undefined,
): AtmosphereState {
  if (!viewAtmosphere) return DEFAULT_ATMOSPHERE_STATE;
  const sc = viewAtmosphere.siteContext;
  const resolved = resolveLightingPreset(viewAtmosphere.lightingPreset);
  return {
    preset: resolved.preset,
    useSolarTime:
      viewAtmosphere.useSolarTime ??
      (viewAtmosphere.localTimeHours !== undefined || viewAtmosphere.dayOfYear !== undefined
        ? true
        : DEFAULT_ATMOSPHERE_STATE.useSolarTime),
    localTimeHours: viewAtmosphere.localTimeHours ?? DEFAULT_ATMOSPHERE_STATE.localTimeHours,
    dayOfYear: viewAtmosphere.dayOfYear ?? DEFAULT_ATMOSPHERE_STATE.dayOfYear,
    hdriMode: viewAtmosphere.hdriMode ?? (resolved.overcastHdri ? "overcast" : DEFAULT_ATMOSPHERE_STATE.hdriMode),
    hdriUri: viewAtmosphere.hdriUri !== undefined ? viewAtmosphere.hdriUri : DEFAULT_ATMOSPHERE_STATE.hdriUri,
    hdriIntensity: viewAtmosphere.hdriIntensity ?? DEFAULT_ATMOSPHERE_STATE.hdriIntensity,
    hdriRotationDeg: viewAtmosphere.hdriRotationDeg ?? DEFAULT_ATMOSPHERE_STATE.hdriRotationDeg,
    hdriAsBackground: viewAtmosphere.hdriAsBackground ?? DEFAULT_ATMOSPHERE_STATE.hdriAsBackground,
    exposureOffset: viewAtmosphere.exposureOffset ?? DEFAULT_ATMOSPHERE_STATE.exposureOffset,
    emitterDimmer: viewAtmosphere.emitterDimmer ?? DEFAULT_ATMOSPHERE_STATE.emitterDimmer,
    emitterColorTempK:
      viewAtmosphere.emitterColorTempK !== undefined
        ? viewAtmosphere.emitterColorTempK
        : DEFAULT_ATMOSPHERE_STATE.emitterColorTempK,
    interiorSpotShadows:
      viewAtmosphere.interiorSpotShadows ?? DEFAULT_ATMOSPHERE_STATE.interiorSpotShadows,
    siteContext: {
      terrain: sc?.terrain ?? DEFAULT_SITE_CONTEXT_VISIBILITY.terrain,
      imagery: sc?.imagery ?? DEFAULT_SITE_CONTEXT_VISIBILITY.imagery,
      massing: sc?.massing ?? DEFAULT_SITE_CONTEXT_VISIBILITY.massing,
      scatter: sc?.scatter ?? DEFAULT_SITE_CONTEXT_VISIBILITY.scatter,
    },
  };
}

function toViewLightingPreset(preset: SceneLightingPreset): ViewLightingPreset {
  if (preset === "night_blackout_90min") return "night_blackout";
  if (preset === "no_shadows") return "overcast";
  return preset;
}

/**
 * Serialize a live viewer `AtmosphereState` into a canonical kernel `ViewAtmosphere`
 * suitable for `set_view_properties` / `create_view`.
 */
export function viewAtmosphereFromState(state: AtmosphereState): ViewAtmosphere {
  return {
    lightingPreset: toViewLightingPreset(state.preset),
    useSolarTime: state.useSolarTime,
    localTimeHours: state.localTimeHours,
    dayOfYear: state.dayOfYear,
    hdriMode: state.hdriMode,
    ...(state.hdriUri !== null ? { hdriUri: state.hdriUri } : { hdriUri: null }),
    hdriIntensity: state.hdriIntensity,
    hdriRotationDeg: state.hdriRotationDeg,
    hdriAsBackground: state.hdriAsBackground,
    exposureOffset: state.exposureOffset,
    emitterDimmer: state.emitterDimmer,
    emitterColorTempK: state.emitterColorTempK,
    ...(state.interiorSpotShadows !== undefined
      ? { interiorSpotShadows: state.interiorSpotShadows }
      : {}),
    siteContext: {
      terrain: state.siteContext.terrain,
      imagery: state.siteContext.imagery,
      massing: state.siteContext.massing,
      scatter: state.siteContext.scatter,
    },
  };
}
