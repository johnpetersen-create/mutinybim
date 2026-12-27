import type { ViewAtmosphere, ViewFlashlight, ViewFog, ViewSiteContextVisibility } from "../view-atmosphere";
import { sentOf, travels, type Decided } from "./named";

const ATMOSPHERE: Decided<ViewAtmosphere> = {
  lightingPreset: true, useSolarTime: true, localTimeHours: true, dayOfYear: true, hdriMode: true, hdriUri: false, hdriIntensity: true, hdriRotationDeg: true,
  hdriAsBackground: true, exposureOffset: true, emitterDimmer: true, emitterColorTempK: true, interiorSpotShadows: true, siteContext: false,
  darkness: true, fog: false, flicker: true, flashlight: false,
};
const FOG: Decided<ViewFog> = { visibilityMm: true, color: true, sky: true };
const FLASHLIGHT: Decided<ViewFlashlight> = { on: true, beamDeg: true, reachMm: true, brightness: true, color: true };
const SITE_CONTEXT: Decided<ViewSiteContextVisibility> = { terrain: true, imagery: true, massing: true, scatter: true };

/** A sky somebody uploaded, or one at an address, is a file; the rest of the light is not. */
export function playSky(from: ViewAtmosphere): ViewAtmosphere {
  const { hdriUri, siteContext, fog, flashlight } = from;
  return {
    ...sentOf(from, ATMOSPHERE),
    ...(hdriUri === undefined ? {} : hdriUri !== null && !travels(hdriUri) ? { hdriUri: null, hdriMode: "auto" } : { hdriUri }),
    ...(siteContext ? { siteContext: sentOf(siteContext, SITE_CONTEXT) } : {}),
    // Null says there is none.
    ...(fog === undefined ? {} : { fog: fog && sentOf(fog, FOG) }),
    ...(flashlight === undefined ? {} : { flashlight: flashlight && sentOf(flashlight, FLASHLIGHT) }),
  };
}
