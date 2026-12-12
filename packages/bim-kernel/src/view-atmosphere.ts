import { z } from "zod";

/**
 * Pure, trade-neutral 3D view atmosphere and lighting state stored on
 * `ViewProps.atmosphere` (and optionally enforced by `view_template` locks).
 *
 * Captures everything needed to reproduce a saved 3D view or still deterministically
 * from the model alone: lighting preset, solar date/time, environment map (HDRI),
 * exposure offset, emitter brightness/color-temperature overrides, and site context
 * layer visibility.
 */

export const VIEW_LIGHTING_PRESETS = [
  "morning",
  "noon",
  "afternoon",
  "evening",
  "dusk",
  "night",
  "night_blackout",
  "overcast",
] as const;
export type ViewLightingPreset = (typeof VIEW_LIGHTING_PRESETS)[number];

export const VIEW_HDRI_MODES = ["auto", "overcast", "golden_hour", "studio", "custom"] as const;
export type ViewHdriMode = (typeof VIEW_HDRI_MODES)[number];

export interface ViewSiteContextVisibility {
  readonly terrain?: boolean;
  readonly imagery?: boolean;
  readonly massing?: boolean;
  readonly scatter?: boolean;
}

export interface ViewAtmosphere {
  /** Named lighting preset used when `useSolarTime` is false or absent. */
  readonly lightingPreset?: ViewLightingPreset;
  /** When true, synthesize sky and sun position from site location + `localTimeHours` / `dayOfYear`. */
  readonly useSolarTime?: boolean;
  /** Local standard clock time in decimal hours, `[0, 24)`. */
  readonly localTimeHours?: number;
  /** Calendar day of year in `[1, 366]` (Jan 1 = 1, Jun 21 = 172, Dec 21 = 355). */
  readonly dayOfYear?: number;
  /** Environment image lighting source selector. */
  readonly hdriMode?: ViewHdriMode;
  /** Safe URI for a custom `.hdr` / `.exr` / `preset:*` environment when `hdriMode === "custom"`. */
  readonly hdriUri?: string | null;
  /** Environment image intensity multiplier in `[0, 3]`. */
  readonly hdriIntensity?: number;
  /** Horizontal rotation of the environment map in degrees (`[-360, 360]`). */
  readonly hdriRotationDeg?: number;
  /** Render the active environment map directly as the viewport backdrop. */
  readonly hdriAsBackground?: boolean;
  /** Additive tone-mapping exposure offset in `[-4, 4]`. */
  readonly exposureOffset?: number;
  /** Master emitter brightness multiplier in `[0, 2]`. */
  readonly emitterDimmer?: number;
  /** Optional Kelvin color temperature override for emitters (`[1800, 12000]`), or `null` for native tint. */
  readonly emitterColorTempK?: number | null;
  /** Enable primary interior spot shadows within GPU sampler budgets. */
  readonly interiorSpotShadows?: boolean;
  /** Per-layer visibility overrides for 3D site context. */
  readonly siteContext?: ViewSiteContextVisibility;
}

/** Peers that store and apply `ViewProps.atmosphere`. */
export const VIEW_ATMOSPHERE_FEATURE = "views:atmosphere";

const SAFE_HDRI_URI_PATTERN = /^(?:https:\/\/|\/|preset:[a-z0-9_-]+$)/i;

export const viewSiteContextVisibilitySchema = z
  .object({
    terrain: z.boolean().optional(),
    imagery: z.boolean().optional(),
    massing: z.boolean().optional(),
    scatter: z.boolean().optional(),
  })
  .strict();

export const viewAtmosphereSchema: z.ZodType<ViewAtmosphere> = z
  .object({
    lightingPreset: z.enum(VIEW_LIGHTING_PRESETS).optional(),
    useSolarTime: z.boolean().optional(),
    localTimeHours: z.number().finite().min(0).lt(24).optional(),
    dayOfYear: z.number().int().min(1).max(366).optional(),
    hdriMode: z.enum(VIEW_HDRI_MODES).optional(),
    hdriUri: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .refine((u) => SAFE_HDRI_URI_PATTERN.test(u), "hdriUri must use https://, a site-relative / path, or preset:<id>")
      .nullable()
      .optional(),
    hdriIntensity: z.number().finite().min(0).max(3).optional(),
    hdriRotationDeg: z.number().finite().min(-360).max(360).optional(),
    hdriAsBackground: z.boolean().optional(),
    exposureOffset: z.number().finite().min(-4).max(4).optional(),
    emitterDimmer: z.number().finite().min(0).max(2).optional(),
    emitterColorTempK: z.number().finite().min(1800).max(12000).nullable().optional(),
    interiorSpotShadows: z.boolean().optional(),
    siteContext: viewSiteContextVisibilitySchema.optional(),
  })
  .strict();

/** Merge an existing `ViewAtmosphere` with a partial update, preserving nested `siteContext` keys. */
export function mergeViewAtmosphere(
  base: ViewAtmosphere | undefined,
  patch: ViewAtmosphere | undefined,
): ViewAtmosphere | undefined {
  if (!base && !patch) return undefined;
  if (!patch) return base;
  if (!base) return patch;
  const siteContext =
    base.siteContext || patch.siteContext
      ? { ...(base.siteContext ?? {}), ...(patch.siteContext ?? {}) }
      : undefined;
  return {
    ...base,
    ...patch,
    ...(siteContext ? { siteContext } : {}),
  };
}
