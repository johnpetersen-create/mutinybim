// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import { building, structural, type ScriptContext, type SteelFloorSpec, type SteelFramingComparison, type SteelFramingSearch, type SteelWallSpec } from "@permitzip/bim-script";
import { CFS_EVIDENCE } from "../../src/cfs/cfs-evidence";
import { DESIGN, edit, empty, floor, ft, inch, run, withCodes } from "./steel-deck";

/** Framing with everything stated that a check needs, so that what a comparison finds is the framing's own. All synthetic. */
export const S = "Synthetic test source";
/** Everything stated holds for every choice listed: said outright, and here only so that a test finds what it looks for. */
export const HOLDS = [{ of: [...CFS_EVIDENCE], for: "listed" as const, why: S }];
/** Thin sections in 50 ksi steel, each confirmed by itself. */
export const inGrade50 = (...sections: string[]) => sections.map((section) => ({ section, fyKsi: 50, fuKsi: 65, source: "Synthetic supplier's quote 12" }));
export const SUPPLY = inGrade50(...["600S137", "600S162", "600S200", "600S250", "600T125", "800S162", "800S200", "800S250", "1000S162", "1000S200", "1000S250", "1000T200"].flatMap((x) => [`${x}-33`, `${x}-43`]));
export const CARRIES = { studLoad: S, steel: SUPPLY, evidence: HOLDS };
const list = (...k: string[]) => Object.fromEntries(k.map((x) => [x, S]));
export const strength = (availableLb: number, upliftLb = 5000) => ({ availableLb, upliftLb, source: S });
export const connections = (over: Record<string, unknown> = {}) => ({ ...Object.fromEntries(["seat", "joist_beam", "tail_header", "header_trimmer", "girder_seat", "rafter_wall", "rafter_ridge", "post_ends"].map((k) => [k, strength(12_000)])), ...over });
export const SETTLED = { connections: connections(), separately: list("edges", "supports", "diaphragm", "built_up", "uplift", "other_loads", "vibration"), pairTies: { spacingIn: 6, gaugeIn: 6, tensionLb: 2000, source: S }, bracing: { topIn: "held", bottomIn: "held", source: S } };

type Layout = Partial<SteelWallSpec["layout"]>;
type Design = Partial<NonNullable<SteelWallSpec["design"]>>;
export const wallSpec = (wallId: string, layout: Layout = {}, design: Design = {}, more: Partial<SteelWallSpec> = {}): SteelWallSpec => ({
  wallId, id: "SW",
  layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 406.4, bearing: "bearing", header: "800S162-54", jacks: 1, kings: 1, punchouts: { widthIn: 1.5, lengthIn: 4, spacingIn: 24, firstIn: 24, endClearIn: 10 }, bridging: { kind: "channel", designation: "150U050-54", maxSpacingMm: 1220 }, ...layout },
  design: {
    method: "ASD", combination: "Synthetic", loadSource: S, fyKsi: 50, fuKsi: 65, trackFuKsi: 65, materialSource: S, studAxialLb: 500, transversePsf: 15, servicePsf: 10, spanOver: 360, headerPlf: { "*": 200 }, headerServicePlf: { "*": 200 }, seat: { gapIn: 0.125, source: S },
    bracing: { perStudLb: 200, anchorLb: 3000, stiffnessLbPerIn: 2000, anchored: ["*"], source: S }, separately: list("connections", "anchorage", "top_track", "opening_track", "header_ends", "uplift", "lateral"), ...design,
  }, ...more,
});
/** A 20 ft wall 9 ft tall with a door, framed as SW. */
export const steelWall = async (layout?: Layout, design?: Design, more?: Partial<SteelWallSpec>): Promise<ModelState> => withCodes(await edit(empty(), (ctx) => {
  building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
  building.wall(ctx, { id: "W", level: "L1", from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(6.125), height: ft(9) });
  building.wallOpening(ctx, { wall: "W-1", along: ft(10), sill: inch(0), width: inch(36), height: inch(80), mark: "D1" });
  structural.steelWall(ctx, wallSpec("W-1", layout, design, more));
}));
/** The fixture's 16 ft x 12 ft floor with everything settled. */
export const steelFloor = (design: object = {}, layout: Partial<SteelFloorSpec["layout"]> = {}, more: Partial<SteelFloorSpec> = {}): Promise<ModelState> =>
  floor({ layout, spec: { design: { ...DESIGN, ...SETTLED, ...design } as SteelFloorSpec["design"], ...more } });

/** What a script reads, with the edits it made. */
export async function ask<T>(model: ModelState, body: (ctx: ScriptContext) => T): Promise<T> {
  let out: { readonly value: T } | undefined;
  await run(model, (ctx) => { out = { value: body(ctx) }; ctx.report("read", true); });
  if (!out) throw new Error("not read");
  return out.value;
}
export const compare = (model: ModelState, set: string, search?: SteelFramingSearch): Promise<SteelFramingComparison> => ask(model, (ctx) => structural.optimizeSteelFraming(ctx, set, search));
