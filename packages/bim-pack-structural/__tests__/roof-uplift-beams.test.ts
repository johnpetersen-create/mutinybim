/**
 * @jest-environment node
 *
 * Wind uplift reactions from rafters and wood trusses bearing on modeled beams
 * reach timber posts and foundations or a steel handoff.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext } from "@permitzip/bim-script";
import { roofUpliftOf, type RoofUpliftRead } from "../src";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values", "graph:determinations"];
const LB = 4.4482216152605;
const lb = (n: number) => n / LB;
const { ft, in: inch } = units;
const lbf = (n: number) => units.of("force", n, "lbf");
const empty = (): ModelState => ({ modelId: "uplift-beams", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

function apply(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:uplift-beams" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 400));
  return apply(model, output.batches);
}

const withAsce7 = (ctx: ScriptContext) => {
  ctx.edit({
    type: "record_determination", determinationId: "det-asce7", subject: { kind: "model" }, key: "code_of_record.structural.asce7",
    title: "Structural Code of Record: ASCE 7-22 (SAMPLE)", value: "ASCE 7-22",
    inputs: [{ key: "instrument", value: "ASCE 7" }, { key: "edition", value: "2022" }, { key: "source_reference", value: "Synthetic test record" }],
    reasoning: "Synthetic test.", decidedBy: "Test", decidedAt: "2026-12-29T00:00:00Z", edition: "2022", confidence: "high",
  });
};

const upliftOf = (m: ModelState, id = "UP"): RoofUpliftRead => {
  const el = m.elements[id];
  const read = el ? roofUpliftOf(m.elements, el, "imperial") : null;
  if (!read) throw new Error(`${id} is not a roof uplift set`);
  return read;
};

describe("roof uplift bearing on beams", () => {
  const posts = (ctx: ScriptContext, id: string, y: number, length: number, height: number) => {
    for (const x of [3, length - 3]) {
      building.column(ctx, { id: `${id}-${x}`, at: { x: inch(x), y: inch(y) }, level: "L1", width: inch(5.5), depth: inch(5.5), height: inch(height), columnMaterial: "timber" });
    }
    building.footing(ctx, { id: `F-${id}`, level: "L1", at: { x: inch(length / 2), y: inch(y) }, width: inch(length), depth: inch(16), thickness: inch(12) });
  };

  it.each(["architecture.wood", "struct.steel_a992"])("carries shed rafter uplift on %s with zero residual", async material => {
    const rise = 0.25;
    const dv = 7.25 * Math.sqrt(1 + rise ** 2);
    const base = 96 + dv - 1.5 - rise * 12;
    const m = await run(empty(), (ctx) => {
      withAsce7(ctx);
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      posts(ctx, "PB1", 2.75, 192, 86.75);
      building.beam(ctx, { id: "PB1", level: "L1", from: { x: ft(0), y: inch(2.75) }, to: { x: ft(16), y: inch(2.75) }, width: inch(5.5), depth: inch(9.25), material, baseOffset: inch(96) });
      building.wall(ctx, { id: "wHi", level: "L1", from: { x: ft(0), y: inch(117.25) }, to: { x: ft(16), y: inch(117.25) }, thickness: inch(5.5), height: inch(base + rise * (114.5 + 12) - dv + 1.5) });
      building.footing(ctx, { id: "F1", level: "L1", at: { x: ft(8), y: inch(117.25) }, width: ft(16), depth: inch(16), thickness: inch(12), mark: "SF1" });
      building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: ft(-1) }, { x: ft(16), y: ft(-1) }, { x: ft(16), y: ft(10) }, { x: ft(0), y: ft(10) }], form: "shed", slopeRise: rise, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(base) });
      structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x8", spacing: inch(16), supports: ["PB1", "wHi-1"], id: "RFF" });
      const gt = structural.gravityTransfer(ctx, { id: "GT", framing: ["RFF"], roofLoads: { dead: { psf: 10, source: "test" } } });
      structural.roofUplift(ctx, { id: "UP", gravityTransfer: gt, basis: "asd", cases: [{ name: "W1", roofs: [{ framing: "RFF", psf: 24, source: "test" }] }], resistingDead: [{ framing: "RFF", psf: 10, source: "test" }] });
    });
    const r = upliftOf(m);
    expect(r.complete).toBe(true);
    expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
    const steel = material === "struct.steel_a992";
    expect(r.findings.some((f) => f.code === "uplift-handed-off" && f.ids.includes("PB1"))).toBe(steel);
    if (!steel) {
      expect(r.joints.filter(j => j.kind === "post_base").map(j => j.to.id)).toEqual(["F-PB1", "F-PB1"]);
      expect(r.foundations.map(f => f.id)).toContain("F-PB1");
    }
    for (const f of r.findings.filter((f) => f.code === "uplift-handed-off")) expect(f.message).not.toMatch(/steel|concrete/i);
    expect(r.dependsOn).toContain("PB1");
    expect(r.solved[0]?.result.handoffs.map((h) => h.id)).toEqual(steel ? ["PB1"] : []);
    const residual = r.balance[0]?.rows.find((row) => row.what === "residual");
    expect(residual).toBeDefined();
    expect(Math.abs(lb(residual!.wind))).toBeLessThan(0.01);
    expect(Math.abs(lb(residual!.dead))).toBeLessThan(0.01);
  });

  it("traces truss uplift through a wood beam and hands off at steel with zero residual", async () => {
    const m = await run(empty(), (ctx) => {
      withAsce7(ctx);
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      posts(ctx, "PB_S", 2.75, 96, 98.75);
      building.beam(ctx, { id: "PB_S", level: "L1", from: { x: ft(0), y: inch(2.75) }, to: { x: ft(8), y: inch(2.75) }, width: inch(5.5), depth: inch(9.25), material: "architecture.wood", baseOffset: ft(9) });
      building.beam(ctx, { id: "PB_N", level: "L1", from: { x: ft(0), y: inch(288 - 2.75) }, to: { x: ft(8), y: inch(288 - 2.75) }, width: inch(5.5), depth: inch(9.25), material: "struct.steel_a992", baseOffset: ft(9) });
      const t = building.woodTruss(ctx, {
        mark: "PT1", configuration: "fink", span: ft(24), pitch: 6, heel: inch(9), overhang: inch(12), spacing: inch(24),
        lumber: { topChord: "2x6", bottomChord: "2x4", webs: "2x4" },
        bearings: [
          { from: inch(0), width: inch(5.5), uplift: lbf(310), cases: [{ case: "dead", vertical: lbf(200) }] },
          { from: inch(288 - 5.5), width: inch(5.5), uplift: lbf(310), cases: [{ case: "dead", vertical: lbf(200) }] },
        ],
        supplier: { name: "Synthetic Truss Co.", job: "EX-P", drawing: "PT1", revision: "A" },
        source: "Synthetic drawing PT1 rev A",
      });
      const placed = building.placeWoodTrusses(ctx, { truss: t.type, level: "L1", at: { x: ft(1), y: ft(0) }, rotationDeg: 90, side: "right", height: ft(9), count: 3, spacing: inch(24) });
      building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: inch(-12) }, { x: ft(8), y: inch(-12) }, { x: ft(8), y: inch(288 + 12) }, { x: ft(0), y: inch(288 + 12) }], form: "gable", slopeRise: 0.5, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(111) });
      structural.frameRoof(ctx, { roof: "RF", system: "trusses", trusses: [...placed], supports: ["PB_S", "PB_N"], id: "RFF" });
      const gt = structural.gravityTransfer(ctx, { id: "GT", framing: ["RFF"] });
      structural.roofUplift(ctx, { id: "UP", gravityTransfer: gt, basis: "asd", trusses: { framing: ["RFF"], basis: "asd", source: "Synthetic drawing PT1 rev A" } });
    });
    const r = upliftOf(m);
    expect(r.complete).toBe(true);
    expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(r.findings.some((f) => f.code === "uplift-handed-off" && f.ids.includes("PB_S"))).toBe(false);
    expect(r.findings.some((f) => f.code === "uplift-handed-off" && f.ids.includes("PB_N"))).toBe(true);
    for (const f of r.findings.filter((f) => f.code === "uplift-handed-off")) expect(f.message).not.toMatch(/steel|concrete/i);
    expect(r.dependsOn).toEqual(expect.arrayContaining(["PB_S", "PB_N"]));
    expect(r.solved[0]?.result.handoffs.map((h) => [h.id, Math.round(lb(h.load.roof_live))])).toEqual([["PB_N", 930]]);
    expect(r.solved[0]?.result.foundations.map(f => [f.id, Math.round(lb(f.load.roof_live))])).toEqual([["F-PB_S", 930]]);
    expect(r.solved[0]?.result.posts).toHaveLength(2);
    const residual = r.balance[0]?.rows.find((row) => row.what === "residual");
    expect(residual).toBeDefined();
    expect(Math.abs(lb(residual!.stated))).toBeLessThan(0.01);
  });
});
