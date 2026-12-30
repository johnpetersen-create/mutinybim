// SPDX-License-Identifier: Apache-2.0
/**
 * `civil.plantingAlong` and `civil.mulch` (#218): plants at a set spacing beside a path, and how much mulch a bed takes.
 * Spacing, offsets, setbacks and depth are the caller's: nothing here knows a horticultural rule.
 */
import { cleanPolygon, distance, PATH_POINT_SLACK_MM, pathPoints, pointInPolygon, querySurfaceElevation, signedPolygonArea, type Vec2 } from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";
import { bedOf, kindsOf, lengthMm, plantAll, plantsOn, shareOut, slug, type CivilPlantingLayoutSpec, type CivilPlantingMixItem } from "./civil-planting";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlacedPart, PlanPoint } from "./kit-building";
import type { CivilPlantSpec } from "./kit-civil";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

export interface CivilPlantingAlongSpec extends Pick<CivilPlantingLayoutSpec, "plant" | "mix" | "groupSize" | "schedule" | "exclusions" | "maxPlants" | "create"> {
  /** Names this row. Its plants' ids come from it, so the same name finds them again. */
  readonly name: string;
  readonly level: string;
  /** The middle of the path, in order: two or more corners. Left and right are as you walk it. */
  readonly path: readonly PlanPoint[];
  readonly side: "left" | "right" | "both";
  /** From the path's line to the plants' centres. */
  readonly offset: Measure;
  /** Along the path, centre to centre. Whatever length is left over is shared between the two ends. */
  readonly spacing: Measure;
  /** Kept clear at the path's first and last points. Default 0. */
  readonly endSetback?: Measure;
  /** What the plants stand on: the level, or the surface with this id. A place with no surface under it isn't planted. */
  readonly ground: "level" | { readonly surface: string };
}

export interface CivilPathPlace {
  /** The same name, side and number always give the same id. */
  readonly id: string;
  readonly side: "left" | "right";
  /** Counted from the path's first point. */
  readonly number: number;
  /** Along the path, mm. */
  readonly stationMm: number;
  readonly xMm: number;
  readonly yMm: number;
  /** Of the plant's base, above the level. Null with no ground. */
  readonly heightMm: number | null;
  /**
   * `open`: free to plant. `taken`: a plant already stands here or closer than the spacing. `excluded`: inside an
   * exclusion. `near_path`: a bend brings the path closer than the offset. `crowded`: a bend puts it closer than the
   * spacing to the place before. `no_ground`: the surface doesn't reach it.
   */
  readonly status: "open" | "taken" | "excluded" | "near_path" | "crowded" | "no_ground";
  readonly takenBy?: string;
  /** In a mix, the mark or species that goes here or stands here from an earlier run. */
  readonly plant?: string;
}

export interface CivilPlantingAlong {
  readonly name: string;
  readonly pathLengthMm: number;
  readonly open: number;
  readonly places: readonly CivilPathPlace[];
  /** Plants this row made before that are no longer on a place of it: someone moved them, or the path, ground or spacing changed. While any remain, `create` is refused. */
  readonly outOfPlace: readonly string[];
  readonly mix?: readonly { readonly plant: string; readonly count: number; readonly open: number }[];
  readonly created: readonly string[];
}

const HELPER = "civil.plantingAlong";
const OPTIONS = knownOptionKeys<CivilPlantingAlongSpec>({
  name: true, level: true, path: true, side: true, offset: true, spacing: true, endSetback: true, ground: true, plant: true, mix: true, groupSize: true, schedule: true, exclusions: true, maxPlants: true, create: true,
});
const GROUND_OPTIONS = knownOptionKeys<{ readonly surface: string }>({ surface: true });
/** Two places each rounded to the millimetre. */
const SLACK_MM = 2 * PATH_POINT_SLACK_MM;
const HARD_MAX = 2000;
const fail = (message: string): never => { throw new ScriptRunError(`${HELPER}: ${message}`); };

export function plantingAlong(
  ctx: ScriptContext,
  spec: CivilPlantingAlongSpec,
  kit: { readonly typeId: (plant: CivilPlantingMixItem["plant"]) => string; readonly plantTypes: ReadonlySet<string>; readonly plant: (spec: CivilPlantSpec, height: Measure | undefined) => PlacedPart },
): CivilPlantingAlong {
  assertKnownOptions(spec, OPTIONS, HELPER);
  const name = typeof spec.name === "string" ? slug(spec.name) : "";
  if (!name) fail("name needs a letter or a digit.");
  if (!["left", "right", "both"].includes(spec.side)) fail(`side is "left", "right" or "both", not "${String(spec.side)}".`);
  if (!Array.isArray(spec.path) || spec.path.length < 2) fail("path needs two or more points.");
  const surface = spec.ground === "level" ? null : spec.ground?.surface;
  if (surface === undefined || surface === "") return fail(`ground is "level", or { surface } with a surface's id.`);
  if (spec.ground !== "level") assertKnownOptions(spec.ground, GROUND_OPTIONS, `${HELPER}.ground`);
  const kinds = kindsOf(spec, kit.typeId, HELPER);
  const offsetMm = lengthMm(spec.offset, "offset", HELPER), spacingMm = lengthMm(spec.spacing, "spacing", HELPER);
  const endMm = spec.endSetback ? lengthMm(spec.endSetback, "endSetback", HELPER) : 0;
  const maxPlants = spec.maxPlants ?? 250;
  if (!Number.isInteger(maxPlants) || maxPlants < 1 || maxPlants > HARD_MAX) fail(`maxPlants is a whole number from 1 to ${HARD_MAX}.`);
  const point = (p: PlanPoint, what: string): Vec2 => ({ x: lengthMm(p.x, `${what}'s x`, HELPER), y: lengthMm(p.y, `${what}'s y`, HELPER) });
  const path = spec.path.map((p) => point(p, "a path point"));
  const exclusions = (spec.exclusions ?? []).map((ring) => ring.map((p) => point(p, "an exclusion")));
  if (exclusions.some((ring) => cleanPolygon(ring).length < 3)) fail("an exclusion needs three or more corners.");
  const sides = spec.side === "both" ? (["left", "right"] as const) : [spec.side];
  const walked = pathPoints({ path, sides, offsetMm, spacingMm, endSetbackMm: endMm, maxPoints: maxPlants });
  if (!walked.ok) return fail(walked.reason === "too_many" ? `${walked.problem}. Widen the spacing or raise maxPlants (at most ${HARD_MAX}). Nothing was placed.` : `${walked.problem}.`);
  const level = levelOf(ctx, spec.level);

  const layout = onCompleteWorking(ctx, HELPER, (model) => {
    const storey = model.elements[level];
    if (storey?.kind !== "level") return fail(`"${spec.level}" isn't a level.`);
    const bed = surface === null ? null : model.elements[surface];
    if (surface !== null && !bed) fail(`there is no surface "${surface}" to plant on.`);
    const heightAt = (at: Vec2): number | null => {
      if (!bed) return 0;
      const sample = querySurfaceElevation(model.elements, at.x, at.y, { elementId: bed.id, includeSlope: false });
      return sample && Math.round(sample.elevationMm - storey.elevationMm);
    };
    const standing = plantsOn(model, level, kit.plantTypes);
    const kept: { readonly side: string; readonly at: Vec2 }[] = [];
    const laid = walked.points.map(({ side, number, stationMm, at, nearPath }): CivilPathPlace => {
      const id = `${name}-${side}-${number}`;
      const heightMm = heightAt(at);
      const tooClose = (other: Vec2): boolean => distance(other, at) < spacingMm - SLACK_MM;
      // Its own plant first. Its neighbours in the row may stand a little closer across a bend.
      const there = standing.find((p) => p.id === id && distance(p.at, at) <= PATH_POINT_SLACK_MM) ?? standing.find((p) => tooClose(p.at) && !p.id.startsWith(`${name}-${side}-`));
      const status = nearPath ? "near_path" : exclusions.some((ring) => pointInPolygon(at, ring)) ? "excluded" : there?.id !== id && kept.some((k) => k.side === side && tooClose(k.at)) ? "crowded" : there ? "taken" : heightMm === null ? "no_ground" : "open";
      if (status === "open" || status === "taken") kept.push({ side, at });
      return { id, side, number, stationMm, xMm: at.x, yMm: at.y, heightMm, status, ...(status === "taken" && there ? { takenBy: there.id } : {}) };
    });
    const places = spec.mix && laid.some((p) => p.status === "open" || p.takenBy === p.id) ? shareOut(laid, kinds, standing, spec.groupSize ?? 1, HELPER) : laid;
    const placeById = new Map(places.map((p) => [p.id, p]));
    const outOfPlace = Object.values(model.elements)
      .filter((el) => el.id.startsWith(`${name}-`) && /^(left|right)-\d+$/.test(el.id.slice(name.length + 1)))
      .filter((el) => {
        const place = placeById.get(el.id);
        if (place?.status !== "taken" || place.takenBy !== el.id || el.kind !== "part") return true;
        if (spec.mix && !place.plant) return true;
        return place.heightMm === null || Math.abs(el.offsetMm - place.heightMm) > PATH_POINT_SLACK_MM;
      })
      .map((el) => el.id);
    const mix = spec.mix && kinds.map((k) => {
      const its = places.filter((p) => p.plant === k.key);
      return { plant: k.key, count: its.length, open: its.filter((p) => p.status === "open").length };
    });
    return { name, pathLengthMm: Math.round(walked.pathLengthMm), open: places.filter((p) => p.status === "open").length, places, outOfPlace, ...(mix ? { mix } : {}), created: [] };
  });
  if (spec.create !== true) return layout;
  const stale = layout.outOfPlace;
  if (stale.length) fail(`${stale.length} plant${stale.length === 1 ? "" : "s"} from an earlier "${name}" row would be out of place in this one (${stale.slice(0, 5).join(", ")}${stale.length > 5 ? ", …" : ""}). Someone may have moved them on purpose. Move them back, delete them, or give this row another name. Nothing was placed.`);
  const open = layout.places.filter((p) => p.status === "open");
  if (!open.length) return layout;
  return { ...layout, created: plantAll(ctx, HELPER, open, kinds, (p, plant) => kit.plant({ ...plant, level }, p.heightMm ? measure("length", p.heightMm, "mm") : undefined)) };
}

export interface CivilMulchSpec {
  /** Beds: landscape bed zones, or slabs such as `civil.groundcover`. A slab's holes are left out. */
  readonly beds: readonly string[];
  /** How deep it is laid. */
  readonly depth: Measure;
  /** Extra to order, as a part of the volume: 0.1 is a tenth more. Default 0. */
  readonly extra?: number;
}
export interface CivilMulch {
  readonly beds: readonly { readonly id: string; readonly areaM2: number; readonly volumeM3: number }[];
  readonly depthMm: number;
  readonly areaM2: number;
  readonly volumeM3: number;
  readonly withExtraM3: number;
  readonly note: string;
}
const MULCH_OPTIONS = knownOptionKeys<CivilMulchSpec>({ beds: true, depth: true, extra: true });

export function mulchFor(ctx: ScriptContext, spec: CivilMulchSpec): CivilMulch {
  const helper = "civil.mulch";
  assertKnownOptions(spec, MULCH_OPTIONS, helper);
  if (!Array.isArray(spec.beds) || !spec.beds.length) throw new ScriptRunError(`${helper}: name one or more beds.`);
  if (new Set(spec.beds).size !== spec.beds.length) throw new ScriptRunError(`${helper}: a bed is listed twice.`);
  const depthMm = lengthMm(spec.depth, "depth", helper);
  if (!(depthMm > 0)) throw new ScriptRunError(`${helper}: depth must be more than 0.`);
  const extra = spec.extra ?? 0;
  if (!Number.isFinite(extra) || extra < 0 || extra > 1) throw new ScriptRunError(`${helper}: extra is from 0 to 1, such as 0.1 for a tenth more.`);
  const beds = onCompleteWorking(ctx, helper, (model) => spec.beds.map((id) => {
    const bed = bedOf(model, id, helper);
    const mm2 = Math.abs(signedPolygonArea(bed.outline)) - bed.holes.reduce((sum, h) => sum + Math.abs(signedPolygonArea(h)), 0);
    return { id, areaM2: mm2 / 1e6, volumeM3: (mm2 * depthMm) / 1e9 };
  }));
  const sum = (pick: (b: (typeof beds)[number]) => number): number => beds.reduce((total, b) => total + pick(b), 0);
  const volumeM3 = sum((b) => b.volumeM3);
  return {
    beds, depthMm, areaM2: sum((b) => b.areaM2), volumeM3, withExtraM3: volumeM3 * (1 + extra),
    note: "Area in plan times depth. Beds that overlap are counted twice. Nothing is taken off for plants, and nothing is added for a slope or for settling.",
  };
}
