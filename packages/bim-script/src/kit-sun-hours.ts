// SPDX-License-Identifier: Apache-2.0
import { sunHours as readSunHours, treeContext, type SunContext, type SunContextOptions, type SunPlaceSpec, type SunShadeBody } from "@permitzip/bim-pack-architecture";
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

/** A neighbouring building you know the size of, taken as a solid block. */
export interface SunNeighborSpec {
  readonly name: string;
  /** Where its size comes from, such as a survey and its date. */
  readonly source: string;
  readonly footprint: readonly PlanPoint[];
  /** The elevation it stands on, in the model's own heights. */
  readonly base: Measure;
  readonly height: Measure;
}

/** Shade from round the building. Each part is off unless you ask for it. */
export interface SunContextSpec {
  /** A ground surface, by its element id. */
  readonly ground?: string;
  /** Site plants with a stored height and mature spread, each taken as solid. */
  readonly trees?: boolean;
  /** true: the surrounding buildings kept with the site (rendering.setSiteContext). Or list your own. */
  readonly neighbors?: boolean | readonly SunNeighborSpec[];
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
  /** Leave out to count shade from the building alone. */
  readonly context?: SunContextSpec;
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
  /** What was counted from round the building with its source, and what couldn't be. Only when context was given. */
  readonly context?: SunContext;
}

const HELPER = "building.sunHours";
const OPTIONS = knownOptionKeys<SunHoursSpec>({ date: true, places: true, from: true, to: true, stepMinutes: true, grid: true, context: true });
const CONTEXT_OPTIONS = knownOptionKeys<SunContextSpec>({ ground: true, trees: true, neighbors: true });
const NEIGHBOR_OPTIONS = knownOptionKeys<SunNeighborSpec>({ name: true, source: true, footprint: true, base: true, height: true });
const PLACE_OPTIONS = knownOptionKeys<SunPlaceOptions>({ name: true, at: true, level: true, over: true, height: true });

function neighborBody(n: SunNeighborSpec, i: number): SunShadeBody {
  assertKnownOptions(n, NEIGHBOR_OPTIONS, "sunHours.context.neighbors");
  const who = n.name || `neighbor ${i + 1}`;
  const source = typeof n.source === "string" ? n.source.trim() : "";
  if (!source) throw new ScriptRunError(`${HELPER}: ${who} needs a source, saying where its size came from.`);
  const mm = (v: Measure | undefined, what: string): number => {
    if (v?.kind !== "length") throw new ScriptRunError(`${HELPER}: the ${what} of ${who} must be a length with a unit, such as units.m(9).`);
    return measureIn(v, "mm");
  };
  if (!Array.isArray(n.footprint)) throw new ScriptRunError(`${HELPER}: ${who} needs a footprint, a list of plan points.`);
  const bottomMm = mm(n.base, "base");
  return { id: who, name: who, kind: "neighbor", source, outline: n.footprint.map((p: PlanPoint) => ({ x: mm(p.x, "footprint"), y: mm(p.y, "footprint") })), bottomMm, topMm: bottomMm + mm(n.height, "height") };
}

function contextOf(ctx: ScriptContext, spec: SunContextSpec): SunContextOptions {
  const trees = spec.trees ? treeContext(ctx.read("civil.plant_shade")) : null;
  return {
    ...(spec.ground === undefined ? {} : { groundId: spec.ground }), neighbors: spec.neighbors === true,
    bodies: [...(Array.isArray(spec.neighbors) ? spec.neighbors.map(neighborBody) : []), ...(trees?.bodies ?? [])], notAssessed: trees?.notAssessed ?? [],
  };
}

export function sunHours(ctx: ScriptContext, spec: SunHoursSpec): SunHoursResult {
  assertKnownOptions(spec, OPTIONS, "sunHours");
  const { context } = spec;
  if (context !== undefined) assertKnownOptions(context, CONTEXT_OPTIONS, "sunHours.context");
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
      ...(context === undefined ? {} : { context: contextOf(ctx, context) }),
    });
    if ("refused" in read) throw new ScriptRunError(`${HELPER}: ${read.refused}`);
    return { ...read, places: read.places.map(({ elementId, ...p }) => ({ ...p, over: elementId })) };
  }, `${HELPER} needs everything that can cast shade. Set reads: { all: true } and run the script again.`);
}
