// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import { building, structural, type ScriptContext, type SteelFloorSpec, type SteelRoofSpec, type SteelWallSpec } from "@permitzip/bim-script";
import { S, SETTLED, wallSpec } from "./steel-choices";
import { DESIGN, edit, empty, EAVE_WALL, ft, IN, inch, PLUMB, ROOF_DESIGN, wall, withCodes } from "./steel-deck";

/** Loads as the path takes them, by case. */
export const FLOOR_LOADS = { dead: { psf: 15, source: S }, live: { psf: 40, source: S } };
export const ROOF_LOADS = { dead: { psf: 12, source: S }, snow: { psf: 25, source: S } };
export const WALL_PSF = 8;
export const TAKEDOWN: NonNullable<NonNullable<SteelWallSpec["design"]>["takedown"]> = { path: "GT", asce7: "2022", ownWeight: { psf: WALL_PSF, source: S }, throughFloor: { availableLb: 5000, source: S } };
export type WallDesign = Partial<NonNullable<SteelWallSpec["design"]>>;
/** A wall whose vertical loads all come from the path. */
export const onPath = (wallId: string, id: string, layout: Partial<SteelWallSpec["layout"]> = {}, design: WallDesign = {}, more: Partial<SteelWallSpec> = {}): SteelWallSpec =>
  wallSpec(wallId, layout, { studAxialLb: 0, headerPlf: {}, headerServicePlf: {}, takedown: TAKEDOWN, ...design }, { id, ...more });

export interface BuildingOptions {
  /** The upper west wall stands this far east of the lower one, inches. */
  readonly offsetIn?: number;
  readonly door?: boolean;
  readonly footings?: boolean;
  readonly windUpPsf?: number;
  readonly rafterIn?: number;
  readonly layout?: Partial<SteelWallSpec["layout"]>;
  readonly design?: WallDesign;
  readonly more?: Partial<SteelWallSpec>;
  readonly then?: (ctx: ScriptContext) => void;
}

/**
 * Two stories, 16 ft wide and 12 ft long, on two pairs of stacked steel walls. A tied 6/12 gable with 12 in eaves
 * bears on the upper walls and a joist floor on the lower ones, with a door in the lower west wall. By symmetry
 * each wall takes half: 9 ft x 12 ft = 108 sq ft of roof on plan, 8 ft x 12 ft = 96 sq ft of floor.
 */
export async function twoStories(o: BuildingOptions = {}): Promise<ModelState> {
  return withCodes(await edit(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(10) });
    wall(ctx, "w1", [2.75, 0], [2.75, 144]); wall(ctx, "e1", [189.25, 0], [189.25, 144]);
    const upper = (id: string, x: number) => building.wall(ctx, { id, level: "L2", from: { x: inch(x), y: inch(0) }, to: { x: inch(x), y: inch(144) }, thickness: inch(5.5), height: inch(EAVE_WALL) });
    upper("w2", 2.75 + (o.offsetIn ?? 0)); upper("e2", 189.25);
    if (o.door !== false) building.wallOpening(ctx, { wall: "w1-1", along: ft(6), sill: inch(0), width: inch(36), height: inch(80), mark: "D1" });
    const ring = (x0: number, x1: number) => [[x0, 0], [x1, 0], [x1, 12], [x0, 12]].map(([x, y]) => ({ x: ft(x!), y: ft(y!) }));
    building.floor(ctx, { id: "FL2", level: "L2", points: ring(0, 16), thickness: inch(0.75) });
    structural.steelFloor(ctx, { floor: "FL2", id: "SF", design: { ...DESIGN, ...SETTLED } as SteelFloorSpec["design"], layout: { joist: "1000S162-54", rim: "1000T200-54", spacingMm: 16 * IN, directionDeg: 0, supports: ["w1-1", "e1-1"], headerPlies: 2, trimmerPlies: 2 } });
    building.roof(ctx, { id: "RF", level: "L2", points: ring(-1, 17), form: "gable", slopeDirectionDeg: 0, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(EAVE_WALL + PLUMB - 6) } as Parameters<typeof building.roof>[1]);
    structural.steelRoof(ctx, { roof: "RF", id: "SR", design: ROOF_DESIGN as SteelRoofSpec["design"], layout: { rafter: "800S162-54", spacingMm: (o.rafterIn ?? 24) * IN, supports: ["w2-1", "e2-1"], headerPlies: 2, trimmerPlies: 2, ridge: { size: "800S162-54", plies: 1, postsMm: [] }, ties: { size: "600S162-54" } } as SteelRoofSpec["layout"] });
    if (o.footings !== false) for (const [n, x] of [["f1", 2.75], ["f2", 189.25]] as const) ctx.edit({
      type: "create_element", elementId: n, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad", placement: { kind: "point", position: { x: x * IN, y: 72 * IN }, rotationDeg: 0 },
      size: { widthMm: 24 * IN, depthMm: 168 * IN }, values: { "struct.footing_thickness_mm": 254, mark: n },
    } as Parameters<ScriptContext["edit"]>[0]);
    for (const [w, id] of [["w1-1", "S1"], ["e1-1", "S2"], ["w2-1", "S3"], ["e2-1", "S4"]] as const) structural.steelWall(ctx, onPath(w, id, o.layout, o.design, o.more));
    structural.gravityTransfer(ctx, { id: "GT", framing: ["SF", "SR"], floorLoads: FLOOR_LOADS, roofLoads: { ...ROOF_LOADS, ...(o.windUpPsf ? { windUp: { psf: o.windUpPsf, source: S } } : {}) } });
    o.then?.(ctx);
  }));
}
