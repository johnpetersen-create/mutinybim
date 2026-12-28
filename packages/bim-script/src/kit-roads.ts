// SPDX-License-Identifier: Apache-2.0
import type { PackCommand } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/** `civil.alignment`, `civil.road` and `civil.roadReport`: commands and a read of the civil add-on, in lengths. */

export type RoadStripUse = "lane" | "shoulder" | "parking" | "cycle_lane" | "median" | "gutter" | "curb" | "sidewalk" | "verge";

/** One strip as it is now. A figure is null when it can't be read, never zero. */
export interface RoadStripQuantity {
  readonly elementId: string; readonly name: string; readonly use: RoadStripUse; readonly side: "left" | "right";
  readonly widthMm: number;
  /** % down away from the centreline. */
  readonly fallPct: number;
  readonly materialId: string | null; readonly materialName: string | null;
  /** Along the strip's middle, in plan. */
  readonly lengthM: number | null;
  readonly areaM2: number | null;
  readonly depthMm: number | null;
  readonly volumeM3: number | null;
}
/** One point across a road. Offsets are + left of travel. near is the edge next to the centreline. */
export interface RoadSectionPoint {
  readonly offsetMm: number; readonly elevationMm: number; readonly x: number; readonly y: number;
  readonly elementId: string; readonly edge: "near" | "far";
}
export interface RoadReport {
  readonly roadId: string; readonly name: string; readonly alignmentId: string;
  readonly fromStationMm: number | null; readonly toStationMm: number | null;
  /** Along the centreline, in plan. */
  readonly lengthM: number | null;
  /** From the far left to the far right. */
  readonly strips: readonly RoadStripQuantity[];
  readonly sections: readonly { readonly stationMm: number; readonly station: string; readonly points: readonly RoadSectionPoint[] }[];
  readonly problems: readonly {
    readonly problem: "not_drawn" | "gap" | "overlap" | "uneven_ends" | "runs_over_itself" | "no_profile" | "profile_short" | "no_material" | "unknown_material" | "no_depth";
    readonly elementIds: readonly string[]; readonly message: string;
  }[];
  readonly notChecked: readonly string[];
}

/** One centreline, for `civil.alignment`. */
export interface AlignmentSpec {
  readonly name: string;
  readonly id?: string;
  readonly level: string;
  /** The corners in order. A corner with a radius is rounded by a tangent curve. */
  readonly points: readonly (PlanPoint & { readonly radius?: Measure })[];
  /** Station of the first point. Default 0. */
  readonly startStation?: Measure;
  /** Heights above the level, by station. The grade is straight between them. */
  readonly profile?: readonly { readonly station: Measure; readonly elevation: Measure }[];
}

/** One strip of a road, for `civil.road`. */
export interface RoadStripSpec {
  readonly use: RoadStripUse;
  readonly width: Measure;
  readonly name?: string;
  /** % down away from the centreline. Negative rises. Default 0. */
  readonly fall?: number;
  /** Step up at the near edge, such as a curb face. Negative steps down. Default 0. */
  readonly step?: Measure;
  /** Thickness, measured straight down. Without it the strip has no volume. */
  readonly depth?: Measure;
  readonly material?: string;
}

/** One road along a centreline, for `civil.road`. Strips are listed outward from the centreline. */
export interface RoadSpec {
  readonly alignment: string;
  readonly name: string;
  readonly id?: string;
  /** The same strips on both sides. Give this, or `left` and `right`. */
  readonly both?: readonly RoadStripSpec[];
  readonly left?: readonly RoadStripSpec[];
  readonly right?: readonly RoadStripSpec[];
  /** Stations the road runs between. Default: the whole centreline. */
  readonly from?: Measure;
  readonly to?: Measure;
  /** Change the strips of a road with this id. Default false: an existing road is refused. */
  readonly replace?: boolean;
}

/** `civil.roadReport`: a road's id, and stations to cut a section at. */
export interface RoadReportSpec {
  readonly road: string;
  readonly stations?: readonly Measure[];
}

/** A road against a ground surface, for `civil.roadGround`. */
export interface RoadGroundSpec {
  readonly road: string;
  /** A grading surface's id. */
  readonly ground: string;
  /** Compare the underside of the road's layers, or its finished top. Default: underside. */
  readonly at?: "underside" | "finish";
  /** Side slopes from the road's edges, as the run for a rise of 1. Default: none, so only the ground under the road counts. */
  readonly slopes?: { readonly cut: number; readonly fill: number; readonly maxDistance: Measure };
  /** Spacing of the sections. Default: 10 m, or 25 ft. */
  readonly every?: Measure;
}

/** `civil.gradeRoad`: the same question, and the surface to make from it. */
export interface GradeRoadSpec extends RoadGroundSpec {
  readonly name: string;
  readonly id?: string;
  /** Grade a surface this made before again, with the same id. Default false: an existing one is refused. */
  readonly replace?: boolean;
}

export interface RoadGroundSide {
  readonly edgeMm: number; readonly mode: "cut" | "fill" | "level" | "none";
  /** From the road's edge to where the slope meets the ground, in plan. Null when it doesn't, or there is no slope. */
  readonly reachMm: number | null;
  readonly landingMm: number | null;
}
export interface RoadGroundReport {
  readonly roadId: string; readonly name: string; readonly groundId: string; readonly groundName: string; readonly at: "underside" | "finish"; readonly everyMm: number;
  /** groundMm, cutM2 and fillM2 are null where the ground surface doesn't reach. */
  readonly stations: readonly { readonly stationMm: number; readonly station: string; readonly finishMm: number; readonly groundMm: number | null; readonly cutM2: number | null; readonly fillM2: number | null; readonly left: RoadGroundSide; readonly right: RoadGroundSide }[];
  /** Null when any of the road can't be compared. */
  readonly cutM3: number | null;
  readonly fillM3: number | null;
  readonly notCompared: readonly { readonly fromStationMm: number; readonly toStationMm: number; readonly why: "no_ground" | "no_landing" | "folded"; readonly message: string }[];
  /** Surfaces graded from this road, and whether each still fits the road and ground. */
  readonly surfaces: readonly { readonly surfaceId: string; readonly name: string; readonly fits: boolean; readonly message: string }[];
  readonly notChecked: readonly string[];
}

const GROUND_KEYS = knownOptionKeys<RoadGroundSpec>({ road: true, ground: true, at: true, slopes: true, every: true });
const GRADE_KEYS = knownOptionKeys<GradeRoadSpec>({ road: true, ground: true, at: true, slopes: true, every: true, name: true, id: true, replace: true });
const SLOPE_KEYS = knownOptionKeys<NonNullable<RoadGroundSpec["slopes"]>>({ cut: true, fill: true, maxDistance: true });
const ALIGNMENT_KEYS = knownOptionKeys<AlignmentSpec>({ name: true, id: true, level: true, points: true, startStation: true, profile: true });
const POINT_KEYS = knownOptionKeys<AlignmentSpec["points"][number]>({ x: true, y: true, radius: true });
const PROFILE_KEYS = knownOptionKeys<NonNullable<AlignmentSpec["profile"]>[number]>({ station: true, elevation: true });
const ROAD_KEYS = knownOptionKeys<RoadSpec>({ alignment: true, name: true, id: true, both: true, left: true, right: true, from: true, to: true, replace: true });
const STRIP_KEYS = knownOptionKeys<RoadStripSpec>({ use: true, width: true, name: true, fall: true, step: true, depth: true, material: true });
const REPORT_KEYS = knownOptionKeys<RoadReportSpec>({ road: true, stations: true });

function mm(value: Measure, what: string): number {
  if (value?.kind !== "length") throw new ScriptRunError(`${what} must be a length, such as units.m(3.5).`);
  return measureIn(value, "mm");
}

export function drawAlignment(ctx: ScriptContext, spec: AlignmentSpec): string {
  const helper = "civil.alignment";
  assertKnownOptions(spec, ALIGNMENT_KEYS, helper);
  const id = spec.id ?? ctx.id("align");
  ctx.edit({
    type: "civil.create_alignment", id, name: spec.name, levelId: levelOf(ctx, spec.level),
    points: spec.points.map((p, i) => {
      assertKnownOptions(p, POINT_KEYS, `${helper} point ${i + 1}`);
      return { x: mm(p.x, `${helper}: point ${i + 1} x`), y: mm(p.y, `${helper}: point ${i + 1} y`), ...(p.radius ? { radiusMm: mm(p.radius, `${helper}: point ${i + 1} radius`) } : {}) };
    }),
    ...(spec.startStation ? { startStationMm: mm(spec.startStation, `${helper}: startStation`) } : {}),
    ...(spec.profile ? {
      profile: spec.profile.map((p, i) => {
        assertKnownOptions(p, PROFILE_KEYS, `${helper} profile point ${i + 1}`);
        return { stationMm: mm(p.station, `${helper}: profile station ${i + 1}`), elevationMm: mm(p.elevation, `${helper}: profile elevation ${i + 1}`) };
      }),
    } : {}),
  } as PackCommand);
  return id;
}

export function layRoad(ctx: ScriptContext, spec: RoadSpec): string {
  const helper = "civil.road";
  assertKnownOptions(spec, ROAD_KEYS, helper);
  if (spec.both && (spec.left || spec.right)) throw new ScriptRunError(`${helper}: give both, or left and right.`);
  const strips = (all: readonly RoadStripSpec[] | undefined, side: string) => (all ?? []).map((s, i) => {
    const what = `${helper}: ${side} strip ${i + 1}`;
    assertKnownOptions(s, STRIP_KEYS, what);
    return {
      use: s.use, widthMm: mm(s.width, `${what} width`),
      ...(s.name !== undefined ? { name: s.name } : {}), ...(s.fall !== undefined ? { fallPct: s.fall } : {}),
      ...(s.step ? { stepMm: mm(s.step, `${what} step`) } : {}), ...(s.depth ? { depthMm: mm(s.depth, `${what} depth`) } : {}),
      ...(s.material !== undefined ? { materialId: s.material } : {}),
    };
  });
  const roadId = spec.id ?? ctx.id("road");
  ctx.edit({
    type: "civil.layout_road", roadId, name: spec.name, alignmentId: spec.alignment,
    left: strips(spec.both ?? spec.left, "left"), right: strips(spec.both ?? spec.right, "right"),
    ...(spec.from ? { fromStationMm: mm(spec.from, `${helper}: from`) } : {}), ...(spec.to ? { toStationMm: mm(spec.to, `${helper}: to`) } : {}),
    ...(spec.replace !== undefined ? { replace: spec.replace } : {}),
  } as PackCommand);
  return roadId;
}

export function reportRoad(ctx: ScriptContext, spec: RoadReportSpec): RoadReport {
  const helper = "civil.roadReport";
  assertKnownOptions(spec, REPORT_KEYS, helper);
  const stationsMm = spec.stations?.map((s, i) => mm(s, `${helper}: station ${i + 1}`));
  return ctx.read<RoadReport>("civil.road_report", { roadId: spec.road, ...(stationsMm ? { stationsMm } : {}) });
}

function groundAsk(spec: RoadGroundSpec, helper: string): object {
  const { slopes } = spec;
  if (slopes) assertKnownOptions(slopes, SLOPE_KEYS, `${helper} slopes`);
  return {
    roadId: spec.road, groundId: spec.ground, ...(spec.at !== undefined ? { at: spec.at } : {}), ...(spec.every ? { everyMm: mm(spec.every, `${helper}: every`) } : {}),
    ...(slopes ? { slopes: { cutRun: slopes.cut, fillRun: slopes.fill, maxDistanceMm: mm(slopes.maxDistance, `${helper}: slopes.maxDistance`) } } : {}),
  };
}

export function compareRoadWithGround(ctx: ScriptContext, spec: RoadGroundSpec): RoadGroundReport {
  assertKnownOptions(spec, GROUND_KEYS, "civil.roadGround");
  return ctx.read<RoadGroundReport>("civil.road_ground", groundAsk(spec, "civil.roadGround"));
}

export function gradeRoadSurface(ctx: ScriptContext, spec: GradeRoadSpec): string {
  assertKnownOptions(spec, GRADE_KEYS, "civil.gradeRoad");
  const surfaceId = spec.id ?? ctx.id("graded");
  ctx.edit({ type: "civil.grade_road", surfaceId, name: spec.name, ...groundAsk(spec, "civil.gradeRoad"), ...(spec.replace !== undefined ? { replace: spec.replace } : {}) } as PackCommand);
  return surfaceId;
}
