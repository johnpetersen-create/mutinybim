// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A checkpoint that requires the clash rule can't pass a duct through a stair: a stair and a cabinet have no clash
 * solid, so the rule finds nothing there. The answer is "unknown" and names the one in the way.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type BimElement, type CheckpointPolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, checks, defineScript, routes, runScript, sliceModel, units, type ScriptContext } from "../src";

const { mm } = units;
const xy = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const level = (id: string, name: string, elevationMm: number) => ({ id, kind: "level", name, elevationMm, authoredRev: {}, version: 1 }) as unknown as BimElement;
const empty: ModelState = {
  modelId: "no-solid-checkpoint", revision: asRevision(1), connections: [], settings: DEFAULT_SETTINGS,
  elements: { L1: level("L1", "Level 1", 0), L2: level("L2", "Level 2", 3000), L3: level("L3", "Level 3", 6000) },
};

async function run<T>(model: ModelState, draw: (ctx: ScriptContext) => T) {
  installFirstPartyAddOns();
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { ctx.report("read", draw(ctx) ?? null); } });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "no-solid" });
  if (result.kind !== "edits") throw new Error(JSON.stringify(result));
  return result;
}

const duct = (ctx: ScriptContext, id: string, x: number, z = 1150, on = "L1") => routes.along(ctx, {
  id, level: on, domain: "duct", size: routes.round(mm(200)), height: mm(z),
  system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [xy(x, -3000), xy(x, 3000)],
});
const stair = (ctx: ScriptContext) => building.stair(ctx, { id: "stair", level: "L1", topLevel: "L2", risers: 18, width: mm(1200), from: xy(0, 0), to: xy(17 * 280, 0) });
const cabinet = (ctx: ScriptContext, x = 8000) => building.furniture(ctx, { id: "cabinet", level: "L1", category: "casework", at: xy(x, 0), width: mm(900), depth: mm(600), height: mm(900) });

async function modelWith(before: (ctx: ScriptContext) => void) {
  return (await run(empty, before)).batches.reduce<ModelState>((model, batch) => {
    const done = withUpgradePolicy(() => true, () => executeCommand(model, batch as Command));
    if (!done.ok) throw new Error(done.error.message);
    return done.model;
  }, empty);
}

/** What the checkpoint says about `change`, made to a model that already holds `before`. */
async function checkpoint(before: (ctx: ScriptContext) => void, change: (ctx: ScriptContext) => void, policy: Partial<CheckpointPolicy> = {}, scope?: "all") {
  const base = await modelWith(before);
  const result = await run(base, (ctx) => {
    change(ctx);
    const { verdict, unknowns } = checks.feasibility(ctx, { policy: { scopeId: "site", requiredChecks: ["clash-hard"], ...policy }, includeConnectivity: false, includeValidation: false, ...(scope ? { scope } : {}) });
    return { verdict, named: unknowns.map((u) => [u.kind, ...u.elementIds]), reasons: unknowns.map((u) => u.reason) };
  });
  return result.report?.find((r) => r.label === "read")?.value as { verdict: string; named: string[][]; reasons: string[] };
}
const room = (ctx: ScriptContext) => { stair(ctx); cabinet(ctx); };
const PASS = { verdict: "pass", named: [], reasons: [] };

it("a new duct through a stair is unknown and names the stair", async () => {
  const said = await checkpoint(room, (ctx) => { duct(ctx, "new", 2000); });
  expect(said).toMatchObject({ verdict: "unknown", named: [["unverified_geometry", "stair"]] });
  expect(said.reasons[0]).toMatch(/stair .*no clash solid.*"clash-hard"/);
});

it("so is one through a cabinet, and a rule set that asks for every rule", async () => {
  expect(await checkpoint(room, (ctx) => { duct(ctx, "new", 8000, 450); })).toMatchObject({ verdict: "unknown", named: [["unverified_geometry", "cabinet"]] });
  expect(await checkpoint(room, (ctx) => { duct(ctx, "new", 2000); }, { requiredChecks: ["*"] })).toMatchObject({ verdict: "unknown", named: [["unverified_geometry", "stair"]] });
});

it("so is a 20 mm duct through a cabinet, and one that only touches it passes", async () => {
  const thin = (z: number) => (ctx: ScriptContext) => {
    routes.along(ctx, { id: "thin", level: "L1", domain: "duct", size: routes.round(mm(20)), height: mm(z), system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [xy(8000, -3000), xy(8000, 3000)] });
  };
  expect(await checkpoint(room, thin(450))).toMatchObject({ verdict: "unknown", named: [["unverified_geometry", "cabinet"]] });
  expect(await checkpoint(room, thin(910))).toEqual(PASS);
});

it("a new stair or cabinet put through a duct that was there is unknown too", async () => {
  expect(await checkpoint((ctx) => { duct(ctx, "old", 2000); }, (ctx) => { stair(ctx); })).toMatchObject({ verdict: "unknown", named: [["unverified_geometry", "stair"]] });
  expect(await checkpoint((ctx) => { duct(ctx, "old", 8000, 450); }, (ctx) => { cabinet(ctx); })).toMatchObject({ verdict: "unknown", named: [["unverified_geometry", "cabinet"]] });
});

it("so is a new cabinet put through a stair, or a stair through a cabinet, when neither has a solid", async () => {
  const inStair = (ctx: ScriptContext) => { cabinet(ctx, 1000); };
  expect(await checkpoint(stair, inStair)).toMatchObject({ verdict: "unknown" });
  expect(await checkpoint(inStair, stair)).toMatchObject({ verdict: "unknown" });
  // One beside the stair, and the next flight up, meet nothing.
  expect(await checkpoint(stair, (ctx) => { building.stair(ctx, { id: "upper", level: "L2", topLevel: "L3", risers: 18, width: mm(1200), from: xy(0, 0), to: xy(17 * 280, 0) }); })).toEqual(PASS);
  expect(await checkpoint(stair, (ctx) => { cabinet(ctx, 8000); })).toEqual(PASS);
});

it("still passes a building whose stair and cabinet are somewhere else, in either scope", async () => {
  expect(await checkpoint(room, (ctx) => { duct(ctx, "clear", 12_000); })).toEqual(PASS);
  expect(await checkpoint(room, (ctx) => { duct(ctx, "clear", 12_000); }, {}, "all")).toEqual(PASS);
  expect(await checkpoint(() => undefined, room)).toEqual(PASS);
});

it("tells a new stair in its own floor opening from one through a solid floor", async () => {
  const at = (x0: number, y0: number, x1: number, y1: number) => [xy(x0, y0), xy(x1, y0), xy(x1, y1), xy(x0, y1)];
  const floor = (holes?: ReturnType<typeof at>[]) => (ctx: ScriptContext) => { building.floor(ctx, { id: "deck", level: "L2", points: at(-3000, -4000, 9000, 4000), thickness: mm(200), ...(holes ? { holes } : {}) }); };
  expect(await checkpoint(floor([at(-100, -700, 4900, 700)]), stair)).toEqual(PASS);
  expect(await checkpoint(floor(), stair)).toMatchObject({ verdict: "unknown", named: [["unverified_geometry", "stair"]] });
});

it("a relabelled duct that already ran through the stair adds nothing new", async () => {
  const before = (ctx: ScriptContext) => { room(ctx); duct(ctx, "old", 2000); };
  expect(await checkpoint(before, (ctx) => { ctx.edit({ type: "set_element_values", elementIds: ["old-s1"], values: { "vendor.note": "checked on site" } }); })).toEqual(PASS);
});

it("leaves a duct that ran through the stair before to the baseline, unless the policy wants that clean", async () => {
  const before = (ctx: ScriptContext) => { room(ctx); duct(ctx, "old", 2000); };
  const change = (ctx: ScriptContext) => { duct(ctx, "clear", 12_000); };
  expect(await checkpoint(before, change)).toEqual(PASS);
  expect(await checkpoint(before, change, { baselinePolicy: "require_clean" }, "all")).toMatchObject({ verdict: "unknown", named: [["unverified_geometry", "stair"]] });
});

it("says nothing about stairs when the policy doesn't ask for the clash rule", async () => {
  expect(await checkpoint(room, (ctx) => { duct(ctx, "new", 2000); }, { requiredChecks: ["clash-self"] })).toEqual(PASS);
});

it("reads a slope that turns round inside the same outline and height as a change", async () => {
  const L_SHAPE = [xy(0, 0), xy(10000, 0), xy(10000, 500), xy(2000, 500), xy(2000, 3000), xy(0, 3000)];
  const result = await checkpoint((ctx) => {
    building.furniture(ctx, { id: "cabinet", level: "L1", category: "casework", at: xy(1000, 2000), width: mm(900), depth: mm(600), height: mm(900) });
    building.floor(ctx, { id: "ramp", level: "L1", points: L_SHAPE, thickness: mm(100), slope: { directionDeg: 180, pitch: 0.2 } });
  }, (ctx) => {
    const ramp = ctx.model.get("ramp");
    if (ramp?.kind !== "slab" || ramp.placement?.kind !== "area") throw new Error("expected a ramp");
    ctx.edit({ type: "set_element_placement", elementId: "ramp", placement: { ...ramp.placement, slope: { directionDeg: 0, rise: 0.2 } } });
  });
  expect(result).toMatchObject({ verdict: "unknown" });
  expect(JSON.stringify(result)).toContain("cabinet");
});

it("reads a cabinet moved onto a duct that was there as a change", async () => {
  const slid = (to: number) => (ctx: ScriptContext) => {
    const it = ctx.model.get("cabinet");
    if (it?.kind !== "component" || it.placement?.kind !== "point") throw new Error("expected a cabinet");
    ctx.edit({ type: "set_element_placement", elementId: "cabinet", placement: { ...it.placement, position: { x: to, y: 0 } } });
  };
  const before = (ctx: ScriptContext) => { cabinet(ctx, 12_000); duct(ctx, "old", 8000, 450); };
  expect(await checkpoint(before, slid(8000))).toMatchObject({ verdict: "unknown", named: [["unverified_geometry", "cabinet"]] });
  expect(await checkpoint(before, slid(15_000))).toEqual(PASS);
  // One that ran through the duct before, and is only relabelled, adds nothing new.
  expect(await checkpoint((ctx) => { cabinet(ctx); duct(ctx, "old", 8000, 450); }, (ctx) => { ctx.edit({ type: "set_element_values", elementIds: ["cabinet"], values: { "vendor.note": "checked on site" } }); })).toEqual(PASS);
});

it("passes a near miss: under the high end of a stair, beside one, or past a cabinet's corner on a slant", async () => {
  // The treads at 4500 are above 2600, and the duct's top is at 1250.
  expect(await checkpoint(room, (ctx) => { duct(ctx, "under", 4500); })).toEqual(PASS);
  expect(await checkpoint(room, (ctx) => { duct(ctx, "past", -150); })).toEqual(PASS);
  // The slanted duct's box takes in the whole cabinet. The duct itself stays clear of its corner.
  const slant = (offset: number) => (ctx: ScriptContext) => {
    routes.along(ctx, { id: "slant", level: "L1", domain: "duct", size: routes.round(mm(200)), height: mm(450), system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [xy(6000 + offset, -2000), xy(10_000 + offset, 2000)] });
  };
  expect(await checkpoint(room, slant(1500))).toEqual(PASS);
  expect(await checkpoint(room, slant(0))).toMatchObject({ verdict: "unknown", named: [["unverified_geometry", "cabinet"]] });
});

it("passes a duct drawn through a stair and then deleted", async () => {
  expect(await checkpoint(stair, (ctx) => { duct(ctx, "gone", 2000); ctx.edit({ type: "delete_elements", ids: ["gone-s1"], policy: "cascade" }); })).toEqual(PASS);
});

describe("a level edit, which moves a stair without touching its record", () => {
  const lift = (levelId: string, elevationMm: number) => (ctx: ScriptContext) => { ctx.edit({ type: "update_level", levelId, elevationMm } as Command); };
  const STAIR = { verdict: "unknown", named: [["unverified_geometry", "stair"]] };
  // Clear over the treads at 2000 until the upper level goes up and every riser grows with it.
  const over = (ctx: ScriptContext) => { stair(ctx); duct(ctx, "old", 2000, 1550); };
  // Hung from the upper level, over the foot of the stair until the lower level comes up.
  const hung = (ctx: ScriptContext) => { stair(ctx); duct(ctx, "old", 300, -2000, "L2"); };

  it("includes a stair changed through its upper level in a touched clash report", async () => {
    const base = await modelWith(over);
    const report = async (levelId: string, elevation: number, ids?: string[]) => {
      const res = await run(base, (ctx) => {
        lift(levelId, elevation)(ctx);
        return checks.clashReport(ctx, { scope: "touched", types: ["hard"], includeLinked: false, ...(ids ? { ids } : {}) })
          .not_checked?.flatMap(r => r.elementIds) ?? [];
      });
      return res.report?.find(r => r.label === "read")?.value;
    };
    expect(await report("L2", 3600)).toEqual(["stair"]);
    expect(await report("L3", 6600)).toEqual([]);
    expect(await report("L2", 3600, ["L3"])).toEqual([]);
  });

  it("is unknown when the top level takes the stair up into a duct that stays put, in either scope", async () => {
    expect(await checkpoint(over, lift("L2", 3600))).toMatchObject(STAIR);
    expect(await checkpoint(over, lift("L2", 3600), {}, "all")).toMatchObject(STAIR);
  });

  it("is unknown when the bottom level brings the stair up into a duct hung from the one above", async () => {
    expect(await checkpoint(hung, lift("L1", 900))).toMatchObject(STAIR);
  });

  it("is unknown when the policy wants the baseline clean too, in either scope", async () => {
    expect(await checkpoint(over, lift("L2", 3600), { baselinePolicy: "require_clean" })).toMatchObject(STAIR);
    expect(await checkpoint(over, lift("L2", 3600), { baselinePolicy: "require_clean" }, "all")).toMatchObject(STAIR);
  });

  it("is unknown when the level takes a duct or a cabinet into one that stays put", async () => {
    // The duct hangs 2000 below its level, over the high end of the stair, and comes down with it.
    expect(await checkpoint((ctx) => { stair(ctx); duct(ctx, "old", 4500, -2000, "L3"); }, lift("L3", 4700))).toMatchObject(STAIR);
    const under = (ctx: ScriptContext) => { cabinet(ctx); duct(ctx, "old", 8000, -1500, "L2"); };
    expect(await checkpoint(under, lift("L1", 900))).toMatchObject({ verdict: "unknown", named: [["unverified_geometry", "cabinet"]] });
  });

  it("still passes a stair that moves clear of everything, and one no level edit moves", async () => {
    expect(await checkpoint(over, lift("L2", 3010))).toEqual(PASS);
    expect(await checkpoint(over, lift("L3", 6600))).toEqual(PASS);
    expect(await checkpoint(over, lift("L3", 6600), { baselinePolicy: "require_clean" })).toEqual(PASS);
    // It ran through the stair before, and neither of them moved.
    expect(await checkpoint((ctx) => { stair(ctx); duct(ctx, "old", 2000); }, lift("L3", 6600))).toEqual(PASS);
  });
});
