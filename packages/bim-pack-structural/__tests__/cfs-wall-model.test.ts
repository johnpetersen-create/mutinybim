/**
 * @jest-environment node
 *
 * Steel walls in a model through the script kit: running a script twice makes
 * nothing twice, an acceptance goes stale with the loads, a duct through the
 * studs is a clash, and a wall already framed is refused.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checks, defineScript, routes, runScript, sliceModel, structural, units, type ClashReport, type ScriptContext, type ScriptOutput, type SteelWallInfo, type SteelWallSpec } from "@permitzip/bim-script";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE];
const { ft, in: inch } = units;
const empty = (): ModelState => ({ modelId: "cfs-wall", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<{ output: ScriptOutput; model: ModelState }> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:cfs-wall" }));
  let cur = model;
  if (output.kind === "edits") withUpgradePolicy(() => true, () => {
    for (const cmd of output.batches) {
      const r = executeCommand(cur, cmd);
      if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
      cur = { ...r.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return { output, model: cur };
}
const report = <T,>(output: ScriptOutput, name: string): T => {
  const r = output.report?.find((x) => x.label === name);
  if (!r) throw new Error(`no report ${name}`);
  return r.value as T;
};

const spec = (wallId: string, psf = 15): SteelWallSpec => ({
  wallId,
  layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 406.4, bearing: "bearing", header: "800S162-54", jacks: 1, kings: 1, punchouts: { widthIn: 1.5, lengthIn: 4, spacingIn: 24, firstIn: 24, endClearIn: 10 }, bridging: { kind: "channel", designation: "150U050-54", maxSpacingMm: 1219.2 } },
  design: { method: "ASD", combination: "synthetic", loadSource: "Synthetic test loads", fyKsi: 50, fuKsi: 65, trackFuKsi: 65, materialSource: "Synthetic test steel", studAxialLb: 500, transversePsf: psf, servicePsf: 10, spanOver: 360, headerPlf: { "*": 300 }, headerServicePlf: { "*": 200 } },
});

async function room() {
  let wall = ""; let set = ""; let level = "";
  const { model } = await run(empty(), (ctx) => {
    level = building.level(ctx, { name: "L1", elevation: ft(0) });
    wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(16), y: ft(0) }, thickness: inch(6.125), height: ft(9) });
    building.wallOpening(ctx, { wall, along: ft(8), sill: inch(0), width: inch(36), height: inch(80), mark: "D1" });
    set = structural.steelWall(ctx, spec(wall));
  });
  return { model, wall, set, level };
}
const read = async (model: ModelState, set: string) => report<SteelWallInfo>((await run(model, (ctx) => { ctx.report("w", structural.steelWallOf(ctx, set)); })).output, "w");

describe("steel walls in a model", () => {
  it("frames once however often the script runs, with the same member ids", async () => {
    const base = await room();
    let again = "";
    const second = await run(base.model, (ctx) => { again = structural.steelWall(ctx, spec(base.wall)); });
    expect(again).toBe(base.set);
    expect(Object.keys(second.model.elements).sort()).toEqual(Object.keys(base.model.elements).sort());
    const [a, b] = [await read(base.model, base.set), await read(second.model, base.set)];
    expect(a.members.length).toBeGreaterThan(20);
    expect(new Set(a.members.map((m) => m.id)).size).toBe(a.members.length);
    expect(b.members).toEqual(a.members);
  });

  it("reconciles the cut list and the takeoff with the members", async () => {
    const base = await room();
    const r = await read(base.model, base.set);
    const total = (xs: readonly { lengthMm: number; count?: number }[]) => xs.reduce((n, x) => n + x.lengthMm * (x.count ?? 1), 0);
    expect(r.cutList.reduce((n, c) => n + c.count, 0)).toBe(r.members.length);
    expect(r.takeoff.reduce((n, t) => n + t.pieces, 0)).toBe(r.members.length);
    expect(Math.abs(total(r.cutList) - total(r.members))).toBeLessThan(r.members.length);
    expect(Math.abs(total(r.takeoff) - total(r.members))).toBeLessThan(r.members.length);
  });

  it("refuses to accept what isn't checked, and an acceptance goes stale with the loads and comes back with them", async () => {
    const base = await room();
    await expect(run(base.model, (ctx) => { structural.acceptSteelWall(ctx, base.set); })).rejects.toThrow(/AISI S100/);
    const { output } = await run(base.model, (ctx) => {
      structural.acceptSteelWall(ctx, base.set, { despite: "Synthetic test, no edition recorded" });
      ctx.report("accepted", structural.steelWallOf(ctx, base.set).choice);
      structural.steelWall(ctx, spec(base.wall, 25));
      ctx.report("higher", structural.steelWallOf(ctx, base.set).choice);
      structural.steelWall(ctx, spec(base.wall));
      ctx.report("back", structural.steelWallOf(ctx, base.set).choice);
    });
    expect(["accepted", "higher", "back"].map((n) => report(output, n))).toEqual(["current", "stale", "current"]);
  });

  it("finds a duct through the studs, and passes a pipe through the punchouts", async () => {
    const base = await room();
    const open = (await read(base.model, base.set)).passages.filter((p) => p.use === "open");
    expect(open.length).toBeGreaterThan(0);
    const { output } = await run(base.model, (ctx) => {
      const clash = (n: string) => ctx.report(n, checks.clashReport(ctx, { scope: "all", types: ["hard"], detail: "full", maxFindings: 100 }));
      const along = (id: string, domain: "duct" | "pipe", size: Parameters<typeof routes.along>[1]["size"], height: number) =>
        routes.along(ctx, { id, level: base.level, domain, size, height: units.mm(height), system: domain === "duct" ? { id: "sa", kind: "supply_air", name: "Supply" } : { id: "cw", kind: "domestic_cold_water", name: "Cold water" }, points: [{ x: ft(1), y: ft(0) }, { x: ft(5), y: ft(0) }] });
      clash("before");
      along("pipe", "pipe", routes.pipe(inch(0.5), "copper"), open[0]!.zMm);
      clash("punchouts");
      along("low", "pipe", routes.pipe(inch(0.5), "copper"), open[0]!.zMm + 200);
      clash("web");
      along("duct", "duct", routes.round(inch(5)), 7 * 304.8);
      clash("duct");
    });
    const hits = (n: string) => (report<ClashReport>(output, n).findings ?? []).filter((f) => f.elementIds.includes(base.set)).map((f) => f.rule);
    expect(["before", "punchouts", "web", "duct"].map(hits)).toEqual([[], [], ["struct.cfs_wall_clash"], ["struct.cfs_wall_clash", "struct.cfs_wall_clash"]]);
  });

  it("refuses a second set on a wall, and steel on a wall framed in wood", async () => {
    const base = await room();
    await expect(run(base.model, (ctx) => { structural.steelWall(ctx, { ...spec(base.wall), id: "another" }); })).rejects.toThrow(/already framed/);
    await expect(run(empty(), (ctx) => {
      const level = building.level(ctx, { name: "L1", elevation: ft(0) });
      const wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(10), y: ft(0) }, thickness: inch(5.5), height: ft(9) });
      structural.frameWall(ctx, { wall, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "non_bearing" });
      structural.steelWall(ctx, spec(wall));
    })).rejects.toThrow(/framed in wood/);
  });
});
