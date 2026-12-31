import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENT_TYPES_FEATURE, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext, type ScriptOutput, type SteelFloorSpec, type SteelRoofSpec } from "@permitzip/bim-script";
import { cfsDeckOf, type CfsDeckRead } from "../../src";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENT_TYPES_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values", "graph:determinations"];
export const { ft, in: inch } = units;
export const IN = 25.4;
export const FT = 304.8;
export const empty = (): ModelState => ({ modelId: "steel-deck", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

export function apply(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}
export async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:steel-deck" }));
  return { output, model: output.kind === "edits" ? apply(model, output.batches) : model };
}
export async function failure(model: ModelState, body: (ctx: ScriptContext) => void): Promise<string> {
  try { await run(model, body); return ""; } catch (e) { return e instanceof Error ? e.message : String(e); }
}
export const edit = async (model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> => (await run(model, body)).model;

export const read = (m: ModelState, id: string): CfsDeckRead => { const el = m.elements[id]; const r = el && cfsDeckOf(m.elements, el); if (!r) throw new Error(`${id} is not a steel deck`); return r; };
export const keysOf = (r: CfsDeckRead): string[] => r.members.map((m) => m.key).sort();
export const errorsOf = (r: CfsDeckRead): string[] => r.findings.filter((f) => f.severity === "error" || f.incomplete).map((f) => `${f.code}: ${f.message}`);
export const row = (r: CfsDeckRead, target: string) => { const x = r.rows.find((d) => d.target === target); if (!x) throw new Error(`no row ${target}: ${r.rows.map((d) => d.target).join(", ")}`); return x; };

/** The codes the strength checks need, confirmed. */
export const withCodes = (m: ModelState): Promise<ModelState> => edit(m, (ctx) => {
  for (const [key, instrument, edition] of [["aisi_s100", "AISI S100", "2016"], ["aisi_s240", "AISI S240", "2015"]] as const) ctx.edit({
    type: "record_determination", determinationId: `det-${key}`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: instrument, value: `${instrument}-${edition}`,
    inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "high",
  });
});

const hole = (x0: number, y0: number, x1: number, y1: number) => [{ x: ft(x0), y: ft(y0) }, { x: ft(x0), y: ft(y1) }, { x: ft(x1), y: ft(y1) }, { x: ft(x1), y: ft(y0) }];
export const RECT = [[0, 0], [16, 0], [16, 12], [0, 12]] as const;
export const HOLE = (x0 = 10, y0 = 4, x1 = 14, y1 = 7) => hole(x0, y0, x1, y1);
/** 1000S joists under a 3/4 in deck whose top is at 10 ft: their underside is 109.25 in up. */
export const WALL_TOP = 120 - 0.75 - 10;

export const DESIGN = {
  method: "ASD", combination: "D + L", loadSource: "Synthetic test loads", fyKsi: 50, fuKsi: 65, materialSource: "Synthetic test steel", steadyPsf: 15, patternPsf: 40,
  service: { steadyPsf: 0, patternPsf: 40, spanOver: 360, source: "Synthetic limit" }, bracing: { topIn: "held", bottomIn: 48, source: "Synthetic test bracing" }, carrierBracing: { topIn: 16, bottomIn: 48, source: "Synthetic test bracing" },
} as const satisfies SteelFloorSpec["design"];

export interface FloorOptions { readonly layout?: Partial<SteelFloorSpec["layout"]>; readonly holes?: ReturnType<typeof hole>[]; readonly outline?: readonly (readonly [number, number])[]; readonly walls?: (ctx: ScriptContext) => void; readonly spec?: Partial<SteelFloorSpec>; readonly skipFrame?: boolean }
export const wall = (ctx: ScriptContext, id: string, from: readonly [number, number], to: readonly [number, number], top = WALL_TOP) => building.wall(ctx, { id, level: "L1", from: { x: inch(from[0]), y: inch(from[1]) }, to: { x: inch(to[0]), y: inch(to[1]) }, thickness: inch(5.5), height: inch(top) });

/** A 16 ft x 12 ft floor on Level 2 with one 4 ft x 3 ft hole, on two 5-1/2 in walls. */
export async function floor(o: FloorOptions = {}): Promise<ModelState> {
  return withCodes(await edit(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(10) });
    if (o.walls) o.walls(ctx);
    else { wall(ctx, "wW", [2.75, 0], [2.75, 144]); wall(ctx, "wE", [189.25, 0], [189.25, 144]); }
    building.floor(ctx, { id: "FL2", level: "L2", points: (o.outline ?? RECT).map(([x, y]) => ({ x: ft(x), y: ft(y) })), thickness: inch(0.75), holes: o.holes ?? [HOLE()] });
    if (!o.skipFrame) structural.steelFloor(ctx, {
      floor: "FL2", id: "SF", design: DESIGN, ...o.spec,
      layout: { joist: "1000S162-54", rim: "1000T200-54", spacingMm: 16 * IN, directionDeg: 0, supports: ["wW-1", "wE-1"], headerPlies: 2, trimmerPlies: 2, ...o.layout },
    });
  }));
}

export const ROOF_DESIGN = { ...DESIGN, combination: "D + S", steadyPsf: 12, patternPsf: 25, service: { steadyPsf: 0, patternPsf: 25, spanOver: 240, source: "Synthetic limit" }, uplift: { netPsf: 10, combination: "0.6D + 0.6W", source: "Synthetic test uplift" }, bracing: { topIn: "held", bottomIn: "held", source: "Synthetic test bracing" } } as const satisfies SteelRoofSpec["design"];

/** 800S rafters at 6/12: 8 in square to the slope is 8.944 in plumb. The roof's underside is set so each rafter meets the wall's outer face at its top. */
export const PLUMB = 8 * Math.sqrt(1.25);
export const EAVE_WALL = 96;
export interface RoofOptions { readonly form?: "gable" | "hip"; readonly layout?: Partial<SteelRoofSpec["layout"]>; readonly spec?: Partial<SteelRoofSpec>; readonly holes?: ReturnType<typeof hole>[]; readonly walls?: (ctx: ScriptContext) => void; readonly outline?: readonly (readonly [number, number])[]; readonly skipFrame?: boolean }
export const RIDGE: NonNullable<NonNullable<SteelRoofSpec["layout"]>["ridge"]> = { size: "1200S250-97", plies: 2, postsMm: [2.75 * IN, 180 * IN, 357.25 * IN], post: "600S250-97", postPlies: 2, postBaseMm: 0 };
/** A 30 ft x 24 ft roof at 6/12 with 12 in eaves on 8 ft walls: a gable on two, or a hip on four. */
export async function roof(o: RoofOptions = {}): Promise<ModelState> {
  const hip = o.form === "hip";
  return withCodes(await edit(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    if (o.walls) o.walls(ctx);
    else {
      wall(ctx, "wS", [0, 2.75], [360, 2.75], EAVE_WALL); wall(ctx, "wN", [0, 285.25], [360, 285.25], EAVE_WALL);
      if (hip) { wall(ctx, "wW", [2.75, 0], [2.75, 288], EAVE_WALL); wall(ctx, "wE", [357.25, 0], [357.25, 288], EAVE_WALL); }
    }
    const outline = o.outline ?? (hip ? [[-1, -1], [31, -1], [31, 25], [-1, 25]] as const : [[0, -1], [30, -1], [30, 25], [0, 25]] as const);
    building.roof(ctx, { id: "RF", level: "L1", points: outline.map(([x, y]) => ({ x: ft(x), y: ft(y) })), form: o.form ?? "gable", ...(hip ? {} : { slopeDirectionDeg: 90 }), slopeRise: 0.5, thickness: inch(1), baseOffset: inch(EAVE_WALL + PLUMB - 6), ...(o.holes ? { holes: o.holes } : {}) } as Parameters<typeof building.roof>[1]);
    if (!o.skipFrame) structural.steelRoof(ctx, {
      roof: "RF", id: "SR", design: ROOF_DESIGN, ...o.spec,
      layout: { rafter: "800S162-54", spacingMm: 24 * IN, supports: hip ? ["wS-1", "wN-1", "wW-1", "wE-1"] : ["wS-1", "wN-1"], headerPlies: 2, trimmerPlies: 2, ...(hip ? { hip: { size: "800S250-97", plies: 2 }, ridge: { ...RIDGE, postsMm: [2 * IN, 70 * IN] } } : { ridge: RIDGE }), ...o.layout },
    });
  }));
}
/** A 16 ft wide shed roof at 3/12 on a low and a high wall. */
export async function shed(o: RoofOptions = {}): Promise<ModelState> {
  const plumb = 10 * Math.sqrt(1 + 0.25 ** 2);
  const base = EAVE_WALL + plumb - 0.25 * 12;
  return withCodes(await edit(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    wall(ctx, "wLo", [0, 2.75], [192, 2.75], EAVE_WALL);
    wall(ctx, "wHi", [0, 141.25], [192, 141.25], base + 0.25 * (138.5 + 12) - plumb);
    building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: ft(-1) }, { x: ft(16), y: ft(-1) }, { x: ft(16), y: ft(12) }, { x: ft(0), y: ft(12) }], form: "shed", slopeRise: 0.25, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(base), ...(o.holes ? { holes: o.holes } : {}) });
    structural.steelRoof(ctx, { roof: "RF", id: "SR", design: ROOF_DESIGN, ...o.spec, layout: { rafter: "1000S162-54", spacingMm: 16 * IN, supports: ["wLo-1", "wHi-1"], headerPlies: 2, trimmerPlies: 2, ...o.layout } });
  }));
}
export const SKYLIGHT = [{ x: inch(64), y: inch(48) }, { x: inch(96), y: inch(48) }, { x: inch(96), y: inch(96) }, { x: inch(64), y: inch(96) }];

/**
 * Two 6/12 gables that cross: 40 ft x 24 ft, with a 24 ft wide wing 10 ft south of it, on 8 ft walls with 12 in eaves.
 * On plan, 480 x 312 in and the wing past the main eave 312 x 108 in: 1,274 sq ft.
 */
export async function crossGable(o: RoofOptions = {}): Promise<ModelState> {
  return withCodes(await edit(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    wall(ctx, "wN", [0, 285.25], [480, 285.25], EAVE_WALL);
    wall(ctx, "wSW", [0, 2.75], [125.5, 2.75], EAVE_WALL); wall(ctx, "wSE", [402.5, 2.75], [480, 2.75], EAVE_WALL);
    wall(ctx, "wWW", [122.75, -120], [122.75, 0], EAVE_WALL); wall(ctx, "wWE", [405.25, -120], [405.25, 0], EAVE_WALL);
    const gable = { level: "L1", form: "gable" as const, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(EAVE_WALL + PLUMB - 6) };
    const ring = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x: inch(x!), y: inch(y!) }));
    building.roof(ctx, { ...gable, id: "RF", points: ring(0, -12, 480, 300), slopeDirectionDeg: 90 });
    building.roof(ctx, { ...gable, id: "RW", points: ring(108, -120, 420, 144), slopeDirectionDeg: 0 });
    if (!o.skipFrame) structural.steelRoof(ctx, {
      roof: "RF", id: "SR", design: ROOF_DESIGN, ...o.spec,
      layout: {
        rafter: "800S162-54", spacingMm: 16 * IN, supports: ["wN-1", "wSW-1", "wSE-1", "wWW-1", "wWE-1"], joined: ["RW"], valley: { kind: "rafters", size: "800S250-97", plies: 2 },
        ridge: { ...RIDGE, postsMm: [2.75 * IN, 264 * IN, 477.25 * IN], postsBy: { RB2: [2.75 * IN] } }, ...o.layout,
      },
    });
  }));
}
/** A 24 ft square 6/12 gable with a 10 ft wide gable over its door, built over the main roof on plates. */
export async function overbuilt(o: RoofOptions = {}): Promise<ModelState> {
  return withCodes(await edit(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    wall(ctx, "wS", [0, 2.75], [288, 2.75], EAVE_WALL); wall(ctx, "wN", [0, 285.25], [288, 285.25], EAVE_WALL);
    const gable = { level: "L1", form: "gable" as const, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(EAVE_WALL + PLUMB - 6) };
    const ring = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x: inch(x!), y: inch(y!) }));
    building.roof(ctx, { ...gable, id: "RF", points: ring(0, -12, 288, 300), slopeDirectionDeg: 90 });
    building.roof(ctx, { ...gable, id: "RD", points: ring(84, -12, 204, 60), slopeDirectionDeg: 0 });
    if (!o.skipFrame) structural.steelRoof(ctx, {
      roof: "RF", id: "SR", design: ROOF_DESIGN, ...o.spec,
      layout: {
        rafter: "800S162-54", spacingMm: 16 * IN, supports: ["wS-1", "wN-1"], joined: ["RD"], valley: { kind: "overbuilt", size: "600T125-54" },
        ridge: { ...RIDGE, postsMm: [2.75 * IN, 144 * IN, 285.25 * IN], postsBy: { RB2: [2.75 * IN] } }, ...o.layout,
      },
    });
  }));
}
