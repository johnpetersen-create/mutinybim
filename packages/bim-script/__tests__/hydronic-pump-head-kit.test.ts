// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit tests for `mechanical.hydronicPumpHead` and
 * `mechanical.placeHydronicPumpHeadBlock`.
 */
import { MECHANICAL_PACK } from "@permitzip/bim-pack-mechanical";
import { PackSet, bindModelPacks } from "@permitzip/bim-pack";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { checkScriptOutput, defineScript, documents, mechanical, runScript, sliceModel, units, type HydronicPumpHeadSpec } from "../src";

const packs = PackSet.create([MECHANICAL_PACK]);
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

const EMPTY_MODEL: ModelState = {
  modelId: "hydronic-kit-test",
  revision: 1 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};
bindModelPacks(EMPTY_MODEL.modelId, packs);

const BASE_SPEC: HydronicPumpHeadSpec = {
  mark: "CHWP-1",
  fluidType: "water",
  tempF: units.of("temperature", 44, "degF"),
  pipeMaterial: "steel_sch40",
  pumpEfficiency: 0.75,
  motorEfficiency: 0.9,
  safetyFactorPct: 10,
  segments: [
    {
      id: "S1",
      label: "Chiller main",
      flowGpm: units.of("flow_liquid", 120, "gpm"),
      length: units.ft(160),
      nominalSizeIn: units.in(3),
      fittings: [
        { type: "elbow_90_lr", count: 4 },
        { type: "gate_valve", count: 2 },
        { type: "swing_check_valve", count: 1 },
        { type: "y_strainer", count: 1 },
      ],
      equipmentDropFt: units.ft(14),
    },
    {
      id: "S2",
      label: "AHU-1 branch",
      loadBtuh: units.of("thermal_power", 180_000, "Btu/h"),
      deltaTF: units.of("temperature_delta", 12, "delta_degF"),
      length: units.ft(120),
      nominalSizeIn: 2,
      pipeMaterial: "copper_type_l",
      fittings: [
        { type: "tee_branch", count: 2 },
        { type: "elbow_90_std", count: 4 },
        { type: "ball_valve", count: 2 },
        { type: "balancing_valve", count: 1 },
      ],
      equipmentDropFt: 18,
    },
  ],
};

describe("mechanical.hydronicPumpHead & mechanical.placeHydronicPumpHeadBlock", () => {
  it("runs mech.hydronic_pump_head with typed Measure inputs and places a live calc sheet block", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["sheet"], calc: ["mech.hydronic_pump_head"] },
      parameters: {},
      run(ctx) {
        const res = mechanical.hydronicPumpHead(ctx, BASE_SPEC);
        if (!res.ok) throw new Error(res.reason);
        ctx.report("hydronic", Object.fromEntries(res.run.values.map((v) => [v.key, v.value])));
        const sheet = documents.sheet(ctx, { number: "M-601", name: "HYDRONIC PUMP HEAD" });
        const blockId = mechanical.placeHydronicPumpHeadBlock(ctx, sheet, { x: units.mm(25), y: units.mm(25) }, BASE_SPEC);
        ctx.report("blockId", blockId);
      },
    });

    const out = await runScript(script, { slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "hydronic", packs });
    const hydronicReport = out.report?.find((r) => r.label === "hydronic")?.value as Record<string, unknown>;
    expect(hydronicReport.status).toBe("PASS");
    expect(Number(hydronicReport.tdh_design_ft)).toBeCloseTo(48.35, 1);
    expect(hydronicReport.recommended_motor_hp).toBe(2);

    let afterModel: ModelState | null = null;
    const checked = checkScriptOutput(EMPTY_MODEL, out, {
      features: FEATURES,
      pictures: false,
      onAfterEdits: (after) => {
        afterModel = after;
      },
    });
    expect(checked.ok).toBe(true);
    const blockId = out.report?.find((r) => r.label === "blockId")?.value as string;
    expect(afterModel).not.toBeNull();
    expect((afterModel as ModelState | null)?.elements[blockId]).toMatchObject({ kind: "drawing_item" });
  });

  it("refuses unknown nested options before calling the calc", async () => {
    const badSegment = defineScript({
      kind: "layout",
      reads: { calc: ["mech.hydronic_pump_head"] },
      parameters: {},
      run(ctx) {
        mechanical.hydronicPumpHead(ctx, {
          ...BASE_SPEC,
          segments: [{ ...BASE_SPEC.segments[0]!, extraTypo: 1 } as never],
        });
      },
    });
    await expect(
      runScript(badSegment, { slice: sliceModel(EMPTY_MODEL, badSegment.manifest.reads, [], FEATURES), values: {}, scriptHash: "hydronic-bad1", packs }),
    ).rejects.toThrow(/extraTypo/);

    const badBlockOpt = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["sheet"], calc: ["mech.hydronic_pump_head"] },
      parameters: {},
      run(ctx) {
        const sheet = documents.sheet(ctx, { number: "M-601", name: "TEST" });
        mechanical.placeHydronicPumpHeadBlock(ctx, sheet, { x: units.mm(25), y: units.mm(25) }, BASE_SPEC, { textSzie: units.mm(3) } as never);
      },
    });
    await expect(
      runScript(badBlockOpt, { slice: sliceModel(EMPTY_MODEL, badBlockOpt.manifest.reads, [], FEATURES), values: {}, scriptHash: "hydronic-bad2", packs }),
    ).rejects.toThrow(/textSzie/);
  });
});
