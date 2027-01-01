// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * End-to-end script-kit coverage for `mechanical.boilerSizing` and
 * `mechanical.boilerSizingBlock` (Part of #822), including runnable example
 * execution, live calc block placement + evaluation, strict unknown-option
 * rejection, and `searchReference` discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { CALC_SHEET_POINT, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import {
  defineScript,
  documents,
  mechanical,
  runScript,
  searchReference,
  sliceModel,
  units,
  type BoilerSizingSpec,
} from "../src";
import boilerPlantExample from "../examples/boiler-plant-sizing";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "kit-boiler-test",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const sliceWithCalcBlocks = (reads: Parameters<typeof sliceModel>[1]) => ({
  ...sliceModel(EMPTY_MODEL, reads),
  features: [BLOCKS_CALC_FEATURE],
});

const OFFICE_SPEC: BoilerSizingSpec = {
  design_load_mbh: 1200,
  piping_pickup_factor: 1.0,
  redundancy: "2x67%",
  boiler_type: "gas_condensing_hw",
  thermal_efficiency: 0.94,
  supply_water_temp_f: 160,
  return_water_temp_f: 120,
  elevation_ft: 0,
  turndown_ratio: 10,
  min_building_load_mbh: 120,
};

describe("mechanical.boilerSizing & mechanical.boilerSizingBlock", () => {
  it("runs the boiler-plant-sizing example end-to-end and places two valid live calc blocks on M-505", async () => {
    const answer = await runScript(boilerPlantExample, {
      slice: sliceWithCalcBlocks(boilerPlantExample.manifest.reads),
      values: { sheet: "M-505" },
      scriptHash: "sha256:boiler-plant-sizing-example",
    });
    if (answer.kind !== "edits") throw new Error(`Expected edits, got ${answer.kind}`);
    expect(answer.steps).toBeGreaterThanOrEqual(3);

    const officeReport = (answer.report ?? []).find((r) => r.label === "Office 2x67% gas condensing HW plant (1,200 MBH)")?.value as {
      passes: boolean;
      efficiency_check: string;
      per_boiler_output_mbh: number;
      installed_capacity_mbh: number;
      firm_capacity_mbh: number;
      plant_gas_cfh: number;
      reference_cases: number;
    };
    expect(officeReport).toMatchObject({
      passes: true,
      efficiency_check: "PASS",
      per_boiler_output_mbh: 804,
      installed_capacity_mbh: 1608,
      firm_capacity_mbh: 804,
      reference_cases: 5,
    });
    expect(officeReport.plant_gas_cfh).toBeCloseTo(1710.64, 1);

    const denverReport = (answer.report ?? []).find((r) => r.label === "Denver 5,280 ft hospital N+1 plant (2,400 MBH + 300 DHW)")?.value as {
      passes: boolean;
      gross_output_mbh: number;
      altitude_derate_factor: number;
      per_boiler_sea_level_input_mbh: number;
    };
    expect(denverReport.passes).toBe(true);
    expect(denverReport.gross_output_mbh).toBe(2970);
    expect(denverReport.altitude_derate_factor).toBeCloseTo(0.7888, 4);
    expect(denverReport.per_boiler_sea_level_input_mbh).toBeCloseTo(2214.83, 1);

    const warningReport = (answer.report ?? []).find((r) => r.label === "High return-temp condensing & short-cycling warning case")?.value as {
      condensing_risk: boolean;
      short_cycling_risk: boolean;
      warnings: string[];
    };
    expect(warningReport.condensing_risk).toBe(true);
    expect(warningReport.short_cycling_risk).toBe(true);
    expect(warningReport.warnings.length).toBeGreaterThanOrEqual(2);

    const steps = answer.batches.flatMap((b) => b.commands);
    const calcBlocks = steps.filter(
      (c): c is Extract<typeof c, { type: "add_field_block" }> =>
        c.type === "add_field_block" && c.block?.calc?.template === "mech.boiler_sizing",
    );
    expect(calcBlocks).toHaveLength(2);

    const templateRow = activePackSet().items(CALC_SHEET_POINT).find((r) => r.id === "mech.boiler_sizing");
    const firstBlock = calcBlocks[0];
    if (!templateRow || !firstBlock) throw new Error("expected mech.boiler_sizing template and placed block");
    const built = templateRow.build(EMPTY_MODEL, { options: firstBlock.block?.calc?.options });
    if ("refused" in built) throw new Error(built.refused);
    const ev = evaluateCalcSheet({ elements: {} }, built, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.gross_output).toBeCloseTo(1200, 1);
    expect(ev.values.plant_sl_input).toBeCloseTo(1710.64, 0);
    expect(renderCalcSheet(built, ev).text).toContain("PASS");
  });

  it("composes boilerSizing and boilerSizingBlock cleanly inside a custom script", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const res = mechanical.boilerSizing(ctx, OFFICE_SPEC);
        ctx.report("Boiler check", { passes: res.passes, efficiencyCheck: res.efficiencyCheck, gpm: res.detail.perBoilerFlowGpm });
        const block = mechanical.boilerSizingBlock({ ...OFFICE_SPEC, mark: "Office Plant", title: "OFFICE BOILER PLANT" });
        const sheet = documents.sheet(ctx, { number: "M-509", name: "BOILER CHECK" });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(25) }, {
          title: block.title,
          options: block.options,
        });
      },
    });
    const out = await runScript(script, { slice: sliceWithCalcBlocks({}), values: {}, scriptHash: "sha256:boiler-kit" });
    if (out.kind !== "edits") throw new Error(`Expected edits, got ${out.kind}`);
    const rep = (out.report ?? []).find((r) => r.label === "Boiler check")?.value as {
      passes: boolean;
      efficiencyCheck: string;
      gpm: number;
    };
    expect(rep).toEqual({ passes: true, efficiencyCheck: "PASS", gpm: 40.2 });
  });

  it("rejects unknown options on both mechanical.boilerSizing and mechanical.boilerSizingBlock", async () => {
    expect(() =>
      mechanical.boilerSizingBlock({
        ...OFFICE_SPEC,
        bogusOption: 123,
      } as never),
    ).toThrow(/bogusOption/);

    const badScript = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        mechanical.boilerSizing(ctx, { ...OFFICE_SPEC, unknownKey: true } as never);
      },
    });
    await expect(
      runScript(badScript, { slice: sliceModel(EMPTY_MODEL, {}), values: {}, scriptHash: "sha256:bad-boiler" }),
    ).rejects.toThrow(/unknownKey/);
  });

  it("is discoverable via searchReference for ASHRAE Ch. 32 boiler plant sizing queries", () => {
    const hits = searchReference("ASHRAE boiler plant sizing altitude derating turndown", 5).map((h) => h.name);
    expect(hits).toContain("mechanical.boilerSizing");
  });
});
