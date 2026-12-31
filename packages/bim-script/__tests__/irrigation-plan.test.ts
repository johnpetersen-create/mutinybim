// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import example from "../examples/irrigation-plan";
import { civil, defineScript, runScript, sliceModel, units, type IrrigationPlan, type IrrigationPlanSpec, type ScriptContext, type ScriptDefinition } from "../src";

beforeAll(() => installFirstPartyAddOns());
type Raw = { readonly type: string } & Readonly<Record<string, unknown>>;
const HEADS = ["irr-h1", "irr-h2"], SOURCE = "Test sheet, 2027", LPM = (v: number) => units.of("flow_liquid", v, "L/min");
const LAWN = { zoneId: "irr-lawn", valveId: "irr-v1", heads: [{ ids: HEADS, flow: LPM(8), radius: units.m(4), arcDeg: 360, source: SOURCE }], runMinutes: 20, runSource: SOURCE } as const;
const BED = { zoneId: "irr-bed", valveId: "irr-v2", drip: [{ ids: ["irr-drip-s1"], emitterFlow: LPM(2 / 60), emitterSpacing: units.mm(300), source: SOURCE }], runMinutes: 45, runSource: SOURCE } as const;
const SPEC: IrrigationPlanSpec = { zones: [LAWN, BED], supply: { partId: "irr-supply", flow: LPM(15), source: SOURCE }, controller: { stations: 4, windowMinutes: 60, source: SOURCE } };

const run = (model: ModelState, script: ScriptDefinition) =>
  withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:irrigation" }));

/** The example's two zones, saved in a model. H1 has been moved to 12 m by the example itself. */
let base: ModelState, said: readonly { readonly label: string; readonly value: unknown }[];
beforeAll(async () => {
  const log = twoLevels("irrigation"), out = await run(log.head, example);
  if (out.kind !== "edits") throw Error("Expected the two zones");
  withUpgradePolicy(() => true, () => { for (const batch of out.batches) log.ok(batch); });
  base = log.head;
  said = (out.report ?? []).map((r) => ({ label: r.label, value: r.value }));
});

async function plan(spec: IrrigationPlanSpec = SPEC, edits: readonly Raw[] = [], reads: ScriptDefinition["manifest"]["reads"] = { all: true }): Promise<IrrigationPlan> {
  let got: IrrigationPlan | undefined;
  await run(base, defineScript({ kind: "layout", reads, parameters: {}, run(ctx: ScriptContext) {
    ctx.note({ publicNote: "Test" });
    for (const e of edits) ctx.edit(e as Parameters<ScriptContext["edit"]>[0]);
    got = civil.irrigationPlan(ctx, spec);
    ctx.report("Plan", got);
  } }));
  if (!got) throw Error("No plan");
  return got;
}
const zone = (p: IrrigationPlan, id = "irr-lawn") => { const z = p.zones.find((v) => v.zoneId === id); if (!z) throw Error(id); return z; };
const feeds = (p: IrrigationPlan, id?: string) => zone(p, id).devices.map((d) => [d.id, d.feed]);
const level = () => { const el = base.elements["irr-lawn"]; if (el?.kind !== "zone") throw Error("lawn"); const l = base.elements["irr-h1"]; if (l?.kind !== "part") throw Error("head"); return l.levelId; };

describe("civil.irrigationPlan", () => {
  it("runs its example, and the pipe follows the head that moves", () => {
    expect(said.map((s) => s.label)).toEqual(["As laid out", "With the first head moved 1 m west", "Controller", "Not checked"]);
    const [before, after] = said.map((s) => s.value as { fed: string[]; demandLPerMin: number }[]);
    expect(before?.[0]?.fed).toEqual(["irr-h1: connected", "irr-h2: connected"]);
    expect(after?.[0]?.fed).toEqual(before?.[0]?.fed);
    const pipe = base.elements["irr-lat-s1"];
    expect(pipe?.kind === "run_segment" && pipe.end.x).toBe(720_000 + 11_950);
  });

  it("adds up the stated flow and times the controller", async () => {
    const p = await plan();
    expect(zone(p).throw?.valveConnectedM2).toBe(zone(p).throw?.coveredM2);
    expect(feeds(p)).toEqual([["irr-h1", "connected"], ["irr-h2", "connected"]]);
    expect(zone(p)).toMatchObject({ demandLPerMin: 16, litresPerRun: 320, overSupply: true, supply: "connected", areaM2: 72, run: { fromMin: 0, toMin: 20 } });
    // 12.95 m of drip line with an emitter each 300 mm at 2 L/h.
    const bed = zone(p, "irr-bed");
    expect(bed.demandLPerMin).toBeCloseTo((12_950 / 300) * (2 / 60), 6);
    expect(bed).toMatchObject({ overSupply: false, throw: null, supply: "connected", run: { fromMin: 20, toMin: 65 } });
    expect(p).toMatchObject({ cycleMinutes: 65, overWindow: true, stationsShort: 0 });
    expect(p.notVerified).toContain("backflow protection");
  });

  it("lists what isn't stated and gives no total for it", async () => {
    const p = await plan({ zones: [{ ...LAWN, heads: [{ ids: ["irr-h1"], flow: LPM(8), radius: units.m(4), arcDeg: 360, source: SOURCE }, { ids: ["irr-h2"], source: SOURCE }] }, { zoneId: "irr-bed", valveId: "irr-v2", drip: [{ ids: ["irr-drip-s1"], source: SOURCE }] }] });
    expect(zone(p)).toMatchObject({ demandLPerMin: null, litresPerRun: null, overSupply: null, supply: "not_checked", throw: { complete: false, valveConnectedM2: null } });
    expect(zone(p).devices[1]?.unknown).toEqual(["flow", "radius", "arc", "pressure"]);
    expect(zone(p, "irr-bed").devices[0]?.unknown).toEqual(["emitter_flow", "emitter_spacing", "pressure"]);
    expect(p).toMatchObject({ cycleMinutes: null, overWindow: null, stationsShort: null });
  });

  it("measures where two throws overlap, what they miss and what lands outside", async () => {
    const at = { x: 730_000, y: 423_000 }, heads = (arcDeg: number, radius = 2) => plan({ zones: [{ ...LAWN, heads: [{ ids: HEADS, radius: units.m(radius), arcDeg, source: SOURCE }] }], spacing: units.mm(50) }, [
      { type: "disconnect_run", elementId: "irr-lat-s1", port: "end" }, { type: "disconnect_run", elementId: "irr-arm-s2", port: "end" },
      { type: "move_elements", ids: ["irr-h1"], delta: { x: at.x - 732_000, y: 0 } }, { type: "move_elements", ids: ["irr-h2"], delta: { x: at.x + 2000 - 727_000, y: at.y - 424_500 } },
    ]);
    const full = zone(await heads(360)).throw;
    // Two 2 m circles 2 m apart share 4.913 m² and cover 25.133 - 4.913 m².
    expect(full?.overlapM2).toBeCloseTo(4.913, 1);
    expect(full?.coveredM2).toBeCloseTo(20.22, 0);
    expect(full?.outsideM2).toBe(0);
    // Facing east, a half circle each: the west one's half meets the east one's edge only.
    const half = zone(await heads(180)).throw;
    expect(half?.coveredM2).toBeCloseTo(12.566, 0);
    expect((await heads(360, 4)).zones[0]?.throw?.outsideM2).toBeGreaterThan(5);
  });

  it("refuses an unsampled zone instead of reporting its whole area dry", async () => {
    // A one metre square centred on H1 fits inside its one metre radius, even at the corners.
    const outline = [
      { x: 731_500, y: 422_500 }, { x: 732_500, y: 422_500 },
      { x: 732_500, y: 423_500 }, { x: 731_500, y: 423_500 },
    ];
    const zoneId = "small-lawn";
    const create = { type: "create_zone", zoneId, name: "Small lawn", purpose: "civil.open_space", outline: { levelId: level(), outline } };
    const survey = (step: number) => plan({
      zones: [{ ...LAWN, zoneId, heads: [{ ids: ["irr-h1"], radius: units.m(1), arcDeg: 360, source: SOURCE }] }],
      spacing: units.mm(step),
    }, [create]);
    expect(zone(await survey(100), zoneId)).toMatchObject({ areaM2: 1, throw: { coveredM2: 1, uncoveredM2: 0, complete: true } });
    await expect(survey(5000)).rejects.toThrow(/small-lawn.*smaller spacing/);
  });

  it("hides the lawn behind a wall from a head", async () => {
    const wall: Raw = { type: "create_element", kind: "wall", elementId: "screen", levelId: level(), size: { thicknessMm: 200, heightMm: 2000 }, placement: { kind: "line", start: { x: 733_000, y: 419_000 }, end: { x: 733_000, y: 427_000 } } };
    const open = zone(await plan()), shut = zone(await plan(SPEC, [wall]));
    expect(open.devices[0]?.blockedM2).toBe(0);
    expect(shut.devices[0]?.blockedM2).toBeGreaterThan(15);
    expect(shut.throw?.coveredM2).toBeLessThan(open.throw?.coveredM2 ?? 0);
  });

  it("says which valve really feeds a head, and which pipe leads nowhere", async () => {
    expect(feeds(await plan({ ...SPEC, zones: [{ ...LAWN, valveId: "irr-v2" }, { ...BED, valveId: "irr-v1" }] }))).toEqual([["irr-h1", "other_valve"], ["irr-h2", "other_valve"]]);
    expect(feeds(await plan({ zones: [{ zoneId: "irr-lawn", heads: LAWN.heads }] }))).toEqual([["irr-h1", "not_checked"], ["irr-h2", "not_checked"]]);
    const cut = await plan(SPEC, [{ type: "disconnect_run", elementId: "irr-arm-s2", port: "end" }, { type: "disconnect_run", elementId: "irr-lat-s1", port: "start" }]);
    expect(zone(cut).throw?.coveredM2).toBeGreaterThan(0);
    expect(zone(cut).throw?.valveConnectedM2).toBe(0);
    expect(feeds(cut)).toEqual([["irr-h1", "not_reached"], ["irr-h2", "loose"]]);
  });

  it("takes no sprinkler head for a valve", async () => {
    await expect(plan({ zones: [{ ...LAWN, valveId: "irr-h1", heads: [{ ids: ["irr-h2"], source: SOURCE }] }] })).rejects.toThrow(/irr-h1 has fewer than two pipe connectors/);
  });

  it("does not count a head as the water source or feed a valve backwards through its outlet", async () => {
    await expect(plan({ zones: [BED], supply: { partId: "irr-h1", source: SOURCE } })).rejects.toThrow(/no pipe outlet/);
    // The only path from the breaker to V1 is downstream through the breaker's outlet.
    const backwards = await plan({ zones: [{ ...LAWN, valveId: "irr-pvb" }], supply: { partId: "irr-v1", source: SOURCE } });
    expect(zone(backwards).supply).toBe("not_reached");
    await expect(plan({ zones: [{ ...LAWN, heads: [{ ids: ["irr-v1"], source: SOURCE }] }] })).rejects.toThrow(/also be a valve/);
  });

  it("puts no head on a valve's supply side under that valve", async () => {
    // H2 moves from the lateral to the branch that feeds the other valve, upstream of V1.
    const edits = [{ type: "disconnect_run", elementId: "irr-arm-s2", port: "end" }, { type: "disconnect_run", elementId: "irr-feed-s2", port: "end" }, { type: "move_elements", ids: ["irr-h2"], delta: { x: -4500, y: -7750 } }, { type: "connect_runs", a: { elementId: "irr-feed-s2", port: "end" }, b: { elementId: "irr-h2", port: "in" } }];
    const lawn = { ...LAWN, heads: [{ ids: ["irr-h2"], source: SOURCE }] };
    expect(feeds(await plan({ zones: [lawn], supply: SPEC.supply }, edits))).toEqual([["irr-h2", "no_valve"]]);
    // With no supply named, V1's inlet still says which side of it the head is on.
    expect(feeds(await plan({ zones: [lawn] }, edits))).toEqual([["irr-h2", "no_valve"]]);
  });

  it("lists a pipe that crosses or passes too near what was named", async () => {
    const slab: Raw = { type: "create_element", kind: "slab", elementId: "pad", levelId: level(), size: { thicknessMm: 100 }, placement: { kind: "area", outline: [{ x: 728_000, y: 423_400 }, { x: 729_000, y: 423_400 }, { x: 729_000, y: 424_000 }, { x: 728_000, y: 424_000 }] } };
    const near = async (mm: number) => (await plan({ ...SPEC, keepClear: [{ id: "pad", distance: units.mm(mm), source: SOURCE }] }, [slab])).tooClose;
    expect(await near(400)).toEqual([]);
    expect(await near(500)).toEqual([{ runId: "irr-lat-s1", zoneId: "irr-lawn", obstacleId: "pad", apartMm: 400, neededMm: 500, crosses: false, source: SOURCE }]);
    const over = await plan({ ...SPEC, keepClear: [{ id: "irr-lawn", distance: units.mm(0), source: SOURCE }] });
    expect(over.tooClose.every((c) => c.crosses)).toBe(true);
  });

  it.each([
    [{ zones: [{ ...LAWN, zoneId: "irr-h1" }] }, /isn't a zone with an outline/], [{ zones: [{ zoneId: "irr-lawn" }] }, /Name the heads or drip lines/],
    [{ zones: [LAWN, { ...BED, valveId: "irr-v1" }] }, /its own valve/], [{ zones: [LAWN, { ...LAWN, valveId: "irr-v2" }] }, /named twice/],
    [{ zones: [{ ...LAWN, valveId: "nothing" }] }, /isn't a placed part/], [{ zones: [{ ...LAWN, runSource: undefined }] }, /runSource/],
    [{ zones: [{ ...LAWN, heads: [{ ids: HEADS, radius: units.m(4), source: "" }] }] }, /source/], [{ zones: [{ ...BED, drip: [{ ids: ["irr-h1"], source: SOURCE }] }] }, /isn't a pipe run/],
    [{ zones: [{ ...LAWN, hydraulics: true }] }, /hydraulics/],
  ] as const)("refuses %#", async (spec, words) => {
    await expect(plan(spec as unknown as IrrigationPlanSpec)).rejects.toThrow(words);
  });

  it("refuses a partial read, where a wall or pipe could be missing", async () => {
    await expect(plan(SPEC, [], { kinds: ["part", "zone", "run_segment"] })).rejects.toThrow(/all: true/);
  });
});
