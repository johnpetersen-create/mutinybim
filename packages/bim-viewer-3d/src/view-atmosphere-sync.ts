import { mergeViewAtmosphere, resolveViewLighting, type ViewAtmosphere, type ViewLightingPreset } from "@permitzip/bim-kernel";
import {
  DEFAULT_ATMOSPHERE_STATE,
  DEFAULT_SITE_CONTEXT_VISIBILITY,
  type AtmosphereState,
} from "./atmosphere-controller";
import type { SceneLightingPreset } from "./scene-lighting";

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
  const resolved = resolveViewLighting(viewAtmosphere);
  return {
    preset: resolved.preset,
    useSolarTime: resolved.useSolarTime,
    localTimeHours: resolved.localTimeHours,
    dayOfYear: resolved.dayOfYear,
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
    darkness: viewAtmosphere.darkness ?? DEFAULT_ATMOSPHERE_STATE.darkness,
    fog: viewAtmosphere.fog ?? DEFAULT_ATMOSPHERE_STATE.fog,
    flicker: viewAtmosphere.flicker ?? DEFAULT_ATMOSPHERE_STATE.flicker,
    flashlight: viewAtmosphere.flashlight ?? DEFAULT_ATMOSPHERE_STATE.flashlight,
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
    ...(state.darkness > 0 ? { darkness: state.darkness } : {}),
    ...(state.fog ? { fog: state.fog } : {}),
    ...(state.flicker > 0 ? { flicker: state.flicker } : {}),
    ...(state.flashlight ? { flashlight: state.flashlight } : {}),
  };
}

/**
 * A state with a look laid over it, for as long as a play shows it. Only what
 * the look says changes; fog and the flashlight keep details it leaves out.
 * Site context stays the view's own: it is part of what a person walks into.
 */
export function atmosphereWithLook(state: AtmosphereState, look: ViewAtmosphere): AtmosphereState {
  const { siteContext: _keep, ...asked } = look;
  const own: ViewAtmosphere = { ...(state.fog ? { fog: state.fog } : {}), ...(state.flashlight ? { flashlight: state.flashlight } : {}) };
  const merged = atmosphereStateFromView(mergeViewAtmosphere(own, asked));
  const says = (key: keyof typeof asked) => asked[key] !== undefined;
  const clock = says("lightingPreset") || says("useSolarTime") || says("localTimeHours") || says("dayOfYear");
  return {
    ...state,
    ...(clock ? { useSolarTime: merged.useSolarTime } : {}),
    ...(says("lightingPreset") ? { preset: merged.preset, hdriMode: merged.hdriMode } : {}),
    ...(says("localTimeHours") ? { localTimeHours: merged.localTimeHours } : {}),
    ...(says("dayOfYear") ? { dayOfYear: merged.dayOfYear } : {}),
    ...(says("hdriMode") ? { hdriMode: merged.hdriMode } : {}),
    ...(says("hdriUri") ? { hdriUri: merged.hdriUri } : {}),
    ...(says("hdriIntensity") ? { hdriIntensity: merged.hdriIntensity } : {}),
    ...(says("hdriRotationDeg") ? { hdriRotationDeg: merged.hdriRotationDeg } : {}),
    ...(says("hdriAsBackground") ? { hdriAsBackground: merged.hdriAsBackground } : {}),
    ...(says("exposureOffset") ? { exposureOffset: merged.exposureOffset } : {}),
    ...(says("emitterDimmer") ? { emitterDimmer: merged.emitterDimmer } : {}),
    ...(says("emitterColorTempK") ? { emitterColorTempK: merged.emitterColorTempK } : {}),
    ...(asked.interiorSpotShadows !== undefined ? { interiorSpotShadows: asked.interiorSpotShadows } : {}),
    ...(says("darkness") ? { darkness: merged.darkness } : {}),
    ...(says("flicker") ? { flicker: merged.flicker } : {}),
    fog: merged.fog,
    flashlight: merged.flashlight,
  };
}
