// SPDX-License-Identifier: Apache-2.0
import { sunHours as readSunHours, type SunPlaceSpec } from "@permitzip/bim-pack-architecture";
import type { ModelState } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { levelOf } from "./levels";
import { onCompleteWorking } from "./working";

/** One place to count direct sun at: a point on a level, or a slab, room or outlined zone. */
export interface SunPlaceOptions {
  readonly name?: string;
  /** A point in plan, with `level`. Give this or `over`. */
  readonly at?: PlanPoint;
  readonly level?: string;
  /** The id of a slab, a room or a zone with its own outline. */
  readonly over?: string;
  /** Above the level, or above the slab. Default 0. */
  readonly height?: Measure;
}

export interface SunHoursSpec {
  /** The day, such as "2027-06-21". */
  readonly date: string;
  readonly places: readonly SunPlaceOptions[];
  /** Count only between these times, such as "09:00" and "15:00". Standard time: there is no daylight saving. */
  readonly from?: string;
  readonly to?: string;
  /** Default 10. */
  readonly stepMinutes?: number;
  /** Spacing of the points over an area. Default 1 m. */
  readonly grid?: Measure;
}

export interface SunHoursPlace {
  readonly name: string;
  /** The slab, room or zone. Null for a point. */
  readonly over: string | null;
  /** The mean over an area, or a point's own. */
  readonly hours: number;
  /** The part of hours that came through glass. */
  readonly throughGlassHours: number;
  readonly minHours: number;
  readonly maxHours: number;
  /** When any of it is in the sun, in clock hours: 13.5 is 13:30. */
  readonly periods: readonly { readonly from: number; readonly to: number }[];
  /** Plan points in mm, with the hours each one gets. */
  readonly points: readonly { readonly x: number; readonly y: number; readonly hours: number }[];
}

export interface SunHoursResult {
  readonly date: string;
  readonly site: {
    readonly latitudeDeg: number; readonly longitudeDeg: number; readonly timeZoneOffsetHours: number;
    /** True when the site states no time zone and it was worked out from the longitude. */
    readonly timeZoneAssumed: boolean;
    readonly trueNorthDeg: number;
  };
  /** Hours the sun is above the horizon, between from and to. */
  readonly possibleHours: number;
  /** The sun on each clock hour it is up. Azimuth is clockwise from true north. */
  readonly sun: readonly { readonly hour: number; readonly altitudeDeg: number; readonly azimuthDeg: number }[];
  readonly places: readonly SunHoursPlace[];
  /** What casts no shade in this count, in words. */
  readonly notCounted: readonly string[];
}

const HELPER = "building.sunHours";
const OPTIONS = knownOptionKeys<SunHoursSpec>({ date: true, places: true, from: true, to: true, stepMinutes: true, grid: true });
const PLACE_OPTIONS = knownOptionKeys<SunPlaceOptions>({ name: true, at: true, level: true, over: true, height: true });

export function sunHours(ctx: ScriptContext, spec: SunHoursSpec): SunHoursResult {
  assertKnownOptions(spec, OPTIONS, "sunHours");
  const places = spec.places.map((p, i): SunPlaceSpec => {
    assertKnownOptions(p, PLACE_OPTIONS, "sunHours.places");
    const which = p.name ?? `place ${i + 1}`;
    const more = { ...(p.name === undefined ? {} : { name: p.name }), ...(p.height === undefined ? {} : { heightMm: measureIn(p.height, "mm") }) };
    if ((p.at === undefined) === (p.over === undefined)) throw new ScriptRunError(`${HELPER}: give ${which} either at, a point with its level, or over, the id of a slab, room or zone.`);
    if (p.over !== undefined) return { over: p.over, ...more };
    if (p.at === undefined || p.level === undefined) throw new ScriptRunError(`${HELPER}: ${which} is a point, so give the level it stands on.`);
    return { at: { x: measureIn(p.at.x, "mm"), y: measureIn(p.at.y, "mm") }, levelId: levelOf(ctx, p.level), ...more };
  });
  return onCompleteWorking(ctx, HELPER, (model: ModelState) => {
    const read = readSunHours(model, {
      date: spec.date, places, ...(spec.from === undefined ? {} : { from: spec.from }), ...(spec.to === undefined ? {} : { to: spec.to }),
      ...(spec.stepMinutes === undefined ? {} : { stepMinutes: spec.stepMinutes }), ...(spec.grid === undefined ? {} : { gridMm: measureIn(spec.grid, "mm") }),
    });
    if ("refused" in read) throw new ScriptRunError(`${HELPER}: ${read.refused}`);
    return { ...read, places: read.places.map(({ elementId, ...p }) => ({ ...p, over: elementId })) };
  }, `${HELPER} needs everything that can cast shade. Set reads: { all: true } and run the script again.`);
}
