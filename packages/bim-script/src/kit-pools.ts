// SPDX-License-Identifier: Apache-2.0
import type { PackCommand } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/** `civil.pool` and `civil.poolReport`: a command and a read of the civil add-on, in lengths. */

export type PoolFeatureKind = "steps" | "bench" | "ledge";
export type PoolPartUse = "floor_finish" | "wall_finish" | "feature" | "coping" | "deck";

/** Steps, a bench or a ledge standing off one straight side, for `civil.pool`. */
export interface PoolFeatureSpec {
  readonly kind: PoolFeatureKind;
  readonly name: string;
  /** 0 runs from the outline's first point to its second. A rectangle's sides are 0 bottom, 1 right, 2 top, 3 left. */
  readonly side: number;
  /** From where the straight part of that side starts. Default 0. */
  readonly from?: Measure;
  /** Along the side. */
  readonly length: Measure;
  /** Outward from the side. Each is a flat top, this deep under water, and deeper than the one before. */
  readonly treads: readonly { readonly run: Measure; readonly depth: Measure }[];
  readonly material?: string;
}

/** One pool, for `civil.pool`. */
export interface PoolSpec {
  readonly name: string;
  readonly id?: string;
  readonly level: string;
  /** Give this or `outline`. `at` is the lower left corner of the water. */
  readonly rectangle?: { readonly at: PlanPoint; readonly length: Measure; readonly width: Measure };
  /** The water's edge, corner by corner. A corner with a radius is rounded by a tangent curve. */
  readonly outline?: readonly (PlanPoint & { readonly radius?: Measure })[];
  /** Top of the coping above the level. Default 0. */
  readonly copingTop?: Measure;
  /** From the top of the coping down to the water. */
  readonly waterBelow: Measure;
  /** Water depth of a level floor. Give this or `floor`. */
  readonly depth?: Measure;
  /** Water depths along a line from one point toward another. The floor is straight between them, and they must reach both ends of the pool. */
  readonly floor?: { readonly from: PlanPoint; readonly toward: PlanPoint; readonly depths: readonly { readonly along: Measure; readonly depth: Measure }[] };
  readonly features?: readonly PoolFeatureSpec[];
  /** The interior finish. The outline and depths are to its face. */
  readonly finish?: { readonly thickness: Measure; readonly floorMaterial?: string; readonly wallMaterial?: string };
  /** `overhang` is how far it reaches over the water. Default 0. */
  readonly coping?: { readonly width: Measure; readonly thickness: Measure; readonly overhang?: Measure; readonly material?: string };
  /** Give a width out from the coping, or the deck's own outline. */
  readonly deck?: { readonly thickness: Measure; readonly width?: Measure; readonly outline?: readonly PlanPoint[]; readonly material?: string };
  /** Change the pool with this id. Default false: an existing pool is refused. */
  readonly replace?: boolean;
}

export interface PoolReport {
  readonly poolId: string; readonly name: string; readonly levelId: string;
  /** Heights above project zero. Null when its level is gone. */
  readonly copingTopElevationMm: number | null; readonly waterElevationMm: number | null; readonly deepestFloorElevationMm: number | null;
  readonly shallowestMm: number; readonly deepestMm: number;
  readonly waterAreaM2: number; readonly waterVolumeM3: number; readonly perimeterM: number;
  /** The floor along the depth line. fall is the drop for a run of 1, below zero when it rises. */
  readonly floor: readonly { readonly fromMm: number | null; readonly toMm: number | null; readonly fromDepthMm: number; readonly toDepthMm: number; readonly fall: number; readonly planAreaM2: number }[];
  readonly parts: readonly {
    readonly elementId: string; readonly name: string; readonly part: PoolPartUse;
    readonly materialId: string | null; readonly materialName: string | null;
    readonly areaM2: number; readonly volumeM3: number; readonly lengthM: number | null;
  }[];
  /** What finish covers inside the pool: each face once. */
  readonly interiorM2: { readonly floor: number; readonly walls: number; readonly stepTops: number; readonly stepFaces: number; readonly total: number };
  readonly steps: readonly { readonly name: string; readonly kind: PoolFeatureKind; readonly risers: readonly { readonly from: string; readonly minMm: number; readonly maxMm: number }[] }[];
  readonly problems: readonly { readonly problem: "no_level" | "part_missing" | "no_finish" | "no_material" | "unknown_material"; readonly elementIds: readonly string[]; readonly message: string }[];
  readonly notChecked: readonly string[];
}

/** `civil.poolReport`: a pool's id. */
export interface PoolReportSpec { readonly pool: string }

const POOL_KEYS = knownOptionKeys<PoolSpec>({ name: true, id: true, level: true, rectangle: true, outline: true, copingTop: true, waterBelow: true, depth: true, floor: true, features: true, finish: true, coping: true, deck: true, replace: true });
const RECTANGLE_KEYS = knownOptionKeys<NonNullable<PoolSpec["rectangle"]>>({ at: true, length: true, width: true });
const POINT_KEYS = knownOptionKeys<NonNullable<PoolSpec["outline"]>[number]>({ x: true, y: true, radius: true });
const FLOOR_KEYS = knownOptionKeys<NonNullable<PoolSpec["floor"]>>({ from: true, toward: true, depths: true });
const FEATURE_KEYS = knownOptionKeys<PoolFeatureSpec>({ kind: true, name: true, side: true, from: true, length: true, treads: true, material: true });
const FINISH_KEYS = knownOptionKeys<NonNullable<PoolSpec["finish"]>>({ thickness: true, floorMaterial: true, wallMaterial: true });
const COPING_KEYS = knownOptionKeys<NonNullable<PoolSpec["coping"]>>({ width: true, thickness: true, overhang: true, material: true });
const DECK_KEYS = knownOptionKeys<NonNullable<PoolSpec["deck"]>>({ thickness: true, width: true, outline: true, material: true });
const REPORT_KEYS = knownOptionKeys<PoolReportSpec>({ pool: true });
const HELPER = "civil.pool";

function mm(value: Measure, what: string): number {
  if (value?.kind !== "length") throw new ScriptRunError(`${HELPER}: ${what} must be a length, such as units.ft(4).`);
  return measureIn(value, "mm");
}
const point = (p: PlanPoint, what: string) => ({ x: mm(p.x, `${what} x`), y: mm(p.y, `${what} y`) });
const material = (id: string | undefined) => (id !== undefined ? { materialId: id } : {});

export function layPool(ctx: ScriptContext, spec: PoolSpec): string {
  assertKnownOptions(spec, POOL_KEYS, HELPER);
  const { rectangle: r, outline, floor, finish, coping, deck } = spec;
  if ((r === undefined) === (outline === undefined)) throw new ScriptRunError(`${HELPER}: give a rectangle or an outline.`);
  if ((spec.depth === undefined) === (floor === undefined)) throw new ScriptRunError(`${HELPER}: give one depth, or a floor with depths along a line.`);
  const corners = (): { x: number; y: number; radiusMm?: number }[] => {
    if (!r) return (outline ?? []).map((p, i) => {
      assertKnownOptions(p, POINT_KEYS, `${HELPER} outline point ${i + 1}`);
      return { ...point(p, `outline point ${i + 1}`), ...(p.radius ? { radiusMm: mm(p.radius, `outline point ${i + 1} radius`) } : {}) };
    });
    assertKnownOptions(r, RECTANGLE_KEYS, `${HELPER} rectangle`);
    const { x, y } = point(r.at, "rectangle at"), l = mm(r.length, "rectangle length"), w = mm(r.width, "rectangle width");
    return [{ x, y }, { x: x + l, y }, { x: x + l, y: y + w }, { x, y: y + w }];
  };
  if (floor) assertKnownOptions(floor, FLOOR_KEYS, `${HELPER} floor`);
  if (finish) assertKnownOptions(finish, FINISH_KEYS, `${HELPER} finish`);
  if (coping) assertKnownOptions(coping, COPING_KEYS, `${HELPER} coping`);
  if (deck) assertKnownOptions(deck, DECK_KEYS, `${HELPER} deck`);
  const poolId = spec.id ?? ctx.id("pool");
  ctx.edit({
    type: "civil.layout_pool", poolId, name: spec.name, levelId: levelOf(ctx, spec.level), outline: corners(),
    copingTopMm: spec.copingTop ? mm(spec.copingTop, "copingTop") : 0, waterBelowMm: mm(spec.waterBelow, "waterBelow"),
    ...(floor ? { depthLine: { from: point(floor.from, "floor from"), to: point(floor.toward, "floor toward") } } : {}),
    depths: floor ? floor.depths.map((d, i) => ({ alongMm: mm(d.along, `depth ${i + 1} along`), depthMm: mm(d.depth, `depth ${i + 1}`) })) : spec.depth ? [{ alongMm: 0, depthMm: mm(spec.depth, "depth") }] : [],
    features: (spec.features ?? []).map((f, i) => {
      const what = `feature ${i + 1}`;
      assertKnownOptions(f, FEATURE_KEYS, `${HELPER} ${what}`);
      return {
        kind: f.kind, name: f.name, side: f.side, fromMm: f.from ? mm(f.from, `${what} from`) : 0, lengthMm: mm(f.length, `${what} length`),
        treads: f.treads.map((t, k) => ({ runMm: mm(t.run, `${what} tread ${k + 1} run`), depthMm: mm(t.depth, `${what} tread ${k + 1} depth`) })), ...material(f.material),
      };
    }),
    ...(finish ? { finishMm: mm(finish.thickness, "finish thickness"), ...(finish.floorMaterial !== undefined ? { floorMaterialId: finish.floorMaterial } : {}), ...(finish.wallMaterial !== undefined ? { wallMaterialId: finish.wallMaterial } : {}) } : {}),
    ...(coping ? { coping: { widthMm: mm(coping.width, "coping width"), thicknessMm: mm(coping.thickness, "coping thickness"), overhangMm: coping.overhang ? mm(coping.overhang, "coping overhang") : 0, ...material(coping.material) } } : {}),
    ...(deck ? { deck: { thicknessMm: mm(deck.thickness, "deck thickness"), ...(deck.width ? { widthMm: mm(deck.width, "deck width") } : {}), ...(deck.outline ? { outline: deck.outline.map((p, i) => point(p, `deck point ${i + 1}`)) } : {}), ...material(deck.material) } } : {}),
    ...(spec.replace !== undefined ? { replace: spec.replace } : {}),
  } as PackCommand);
  return poolId;
}

export function reportPool(ctx: ScriptContext, spec: PoolReportSpec): PoolReport {
  assertKnownOptions(spec, REPORT_KEYS, "civil.poolReport");
  return ctx.read<PoolReport>("civil.pool_report", { poolId: spec.pool });
}
