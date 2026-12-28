/**
 * @jest-environment node
 *
 * `mechanical.fabricDuct`: the solved airflow and static pressure of a fabric
 * duct reach the duct run, the unit's external static pressure and the
 * schedule row, and a duct that isn't the one calculated is refused.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { FABRIC_DUCT_SCHEDULE } from "@permitzip/bim-pack-mechanical";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, executeCommand, scheduleV2Paper, withUpgradePolicy, type ModelState, type Revision, type RunSegment } from "@permitzip/bim-kernel";
import example from "../examples/fabric-duct-airflow";
import { defineScript, mechanical, runScript, sliceModel, units, type FabricDuctSpec, type ScriptContext, type ScriptDefinition, type ScriptOutput } from "../src";

installFirstPartyAddOns();

const EMPTY: ModelState = { modelId: "fabric-duct", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function apply(m: ModelState, output: ScriptOutput): ModelState {
  if (output.kind !== "edits") throw new Error("the script made no edits");
  return withUpgradePolicy(() => true, () => output.batches.flatMap((b) => b.commands).reduce((cur, cmd) => {
    const r = executeCommand(cur, cmd);
    if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
    return r.model;
  }, m));
}

const run = async (m: ModelState, s: ScriptDefinition) => runScript(s, { slice: sliceModel(m, s.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: `sha256:${"7".repeat(64)}` });
const reported = (o: ScriptOutput, label: string) => o.report?.find((r) => r.label === label)?.value;

const SPEC: FabricDuctSpec = {
  diameter: units.in(20), length: units.ft(40), cfm: 1600,
  roughness: { value: units.ft(0.0004), source: "test" },
  staticRegain: { value: 1, source: "test" },
  rows: [{ clock: 6, outlet: "nozzle", diameter: units.in(2), count: 40, dischargeCoefficient: { value: 0.9, source: "test" } }],
};
const script = (work: (ctx: ScriptContext) => void) => defineScript({
  kind: "layout",
  reads: { all: true, calc: ["mech.fabric_duct_airflow", "mech.fabric_duct_outlets"] },
  parameters: {},
  run: work,
});

describe("mechanical.fabricDuct", () => {
  let model: ModelState;
  let output: ScriptOutput;
  let ductId: string;
  beforeAll(async () => {
    output = await run(EMPTY, example);
    model = apply(EMPTY, output);
    ductId = (reported(output, "fabricDuct") as { placed: { duct: string } }).placed.duct;
  });

  it("carries the airflow up the duct run to the unit", () => {
    const flows = Object.values(model.elements).filter((e): e is RunSegment => e.kind === "run_segment").map((s) => s.flow);
    expect(flows.length).toBeGreaterThan(0);
    expect(flows).toEqual(flows.map(() => 1600));
    expect(reported(output, "fabricDuct")).toMatchObject({ ductRunCfm: 1600 });
  });

  it("adds the static pressure it needs to the unit's external static pressure", () => {
    const r = reported(output, "fabricDuct") as { inletStaticInWc: number; unitExternalStaticInWc: number };
    expect(r.inletStaticInWc).toBeGreaterThan(0.4);
    expect(r.inletStaticInWc).toBeLessThanOrEqual(0.5);
    expect(r.unitExternalStaticInWc).toBeGreaterThan(r.inletStaticInWc);
  });

  it("prints its airflow, pressure and assumed coefficients on the schedule", () => {
    const text = JSON.stringify(scheduleV2Paper(model, FABRIC_DUCT_SCHEDULE));
    expect(text).toContain("FD-1");
    expect(text).toContain("1,600");
    expect(text).toMatch(/x 2 in\. orifices at 5 and 7 o'clock/);
    expect(text).toMatch(/0\.4\d in/); // the inlet static pressure, in. w.g.
    expect(text).toMatch(/"[1-9]\.\d ?%"/); // the spread
    expect(text).toContain("5 assumed, not confirmed");
  });

  it("says when every coefficient has a source, and clears results a later run doesn't have", async () => {
    const m = apply(model, await run(model, script((ctx) => { mechanical.fabricDuct(ctx, { ...SPEC, part: ductId }); })));
    const part = m.elements[ductId];
    const values = part?.kind === "part" ? part.values : {};
    expect(values).toMatchObject({ "mechanical.airflow": 1600, "mechanical.fabric_basis": "All have a source", "mechanical.fabric_outlets": "40 x 2 in. nozzles at 6 o'clock" });
    expect(values["mechanical.fabric_throw"] ?? null).toBeNull();
  });

  it.each<[string, (ctx: ScriptContext) => unknown, RegExp]>([
    ["a duct of another diameter", (ctx) => mechanical.fabricDuct(ctx, { ...SPEC, part: ductId, diameter: units.in(18) }), /FD-1's inlet is 20 in\., and the calculation is for a 18 in\. duct/],
    ["a part that isn't there", (ctx) => mechanical.fabricDuct(ctx, { ...SPEC, part: "nope" }), /"nope" is not a placed part/],
    ["a number where a length goes", (ctx) => mechanical.fabricDuct(ctx, { ...SPEC, length: 40 as never }), /length is a measure of length, e\.g\. units\.ft\(40\)/],
    ["a duct with nowhere for the air to leave", (ctx) => mechanical.fabricDuct(ctx, { ...SPEC, rows: [] }), /nowhere to leave/],
    ["a coefficient with no source", (ctx) => mechanical.fabricDuctOutlets(ctx, { ...SPEC, staticPressure: 0.5, clocks: [6], outletDiameter: units.in(2), dischargeCoefficient: { value: 0.65 } as never }), /source/],
  ])("refuses %s, and leaves the model alone", async (_, work, words) => {
    let message = "";
    const o = await run(model, script((ctx) => {
      try { work(ctx); } catch (e) { message = String((e as Error).message); }
      ctx.report("refused", message);
    }));
    expect(message).toMatch(words);
    expect(o.kind === "edits" ? o.batches.flatMap((b) => b.commands) : []).toEqual([]);
  });
});
