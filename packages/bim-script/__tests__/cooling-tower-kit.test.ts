// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * End-to-end script-kit coverage for `mechanical.coolingTowerSizing` and
 * `mechanical.coolingTowerBlock`, including runnable `cooling-tower-sizing`
 * example execution, live `CALC_SHEET_POINT` block placement + evaluation,
 * strict unknown-option rejection, and `searchReference` discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { defineScript, documents, mechanical, runScript, searchReference, sliceModel, units } from "../src";
import coolingTowerExample from "../examples/cooling-tower-sizing";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "synthetic-cooling-tower",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const BASE_SPEC = {
  chiller_tons: 500,
  ewt_f: 95,
  lwt_f: 85,
  wet_bulb_f: 78,
  cells: 2,
  redundancy: "n_plus_1" as const,
  cycles_of_concentration: 5.0,
  tower_type: "open_axial" as const,
  fan_hp_total: 30,
};

const sliceWithCalcBlocks = (reads: Parameters<typeof sliceModel>[1]) => ({
  ...sliceModel(EMPTY_MODEL, reads),
  features: [BLOCKS_CALC_FEATURE],
});

describe("mechanical.coolingTowerSizing and mechanical.coolingTowerBlock", () => {
  it("runs the cooling-tower-sizing example end-to-end and places a valid live calc sheet block", async () => {
    const answer = await runScript(coolingTowerExample, {
      slice: sliceWithCalcBlocks(coolingTowerExample.manifest.reads),
      values: { sheet: "M-490" },
      scriptHash: "sha256:cooling-tower-example",
    });
    if (answer.kind !== "edits") throw new Error(`Expected edits, got ${answer.kind}`);
    expect(answer.steps).toBeGreaterThanOrEqual(2);

    const rep = (answer.report ?? []).find((r) => r.label === "Cooling tower sizing (CT-1, 500-ton 2-cell N+1)")?.value as {
      passes: boolean;
      heat_rejection_btuh: number;
      cti_nominal_tons: number;
      design_flow_gpm: number;
      installed_cells: number;
      makeup_gpm: number;
      fan_power_pass: boolean;
      water_chemistry_pass: boolean;
      basin_pass: boolean;
      reference_cases: number;
    };
    expect(rep).toMatchObject({
      passes: true,
      heat_rejection_btuh: 7_500_000,
      cti_nominal_tons: 500,
      design_flow_gpm: 1500,
      installed_cells: 3,
      makeup_gpm: 15.9375,
      fan_power_pass: true,
      water_chemistry_pass: true,
      basin_pass: true,
      reference_cases: 4,
    });

    const steps = answer.batches.flatMap((b) => b.commands);
    const addBlock = steps.find((c) => c.type === "add_field_block") as {
      type: "add_field_block";
      block?: { calc?: { template: string; options?: Record<string, string | number | boolean> } };
    };
    expect(addBlock?.block?.calc?.template).toBe("mech.cooling_tower_sizing");

    const tmpl = calcSheetTemplate("mech.cooling_tower_sizing");
    expect(tmpl).toBeDefined();
    const spec = tmpl!.build(EMPTY_MODEL, { options: addBlock.block?.calc?.options });
    if ("refused" in spec) throw new Error(spec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.makeup_gpm).toBeCloseTo(15.9375, 4);
    expect(renderCalcSheet(spec, ev).text).toContain("PASS");
  });

  it("exposes coolingTowerBlock directly composable with documents.placeCalcBlock", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const res = mechanical.coolingTowerSizing(ctx, {
          chiller_tons: 200,
          heat_rejection_btuh_per_ton: 20_000,
          ewt_f: 95,
          lwt_f: 85,
          wet_bulb_f: 78,
          tower_type: "open_axial",
          fan_hp_total: 25,
        });
        ctx.report("Fan fail check", {
          passes: res.passes,
          fanGpmPerHp: res.detail.fanGpmPerHp,
          fanPowerPass: res.detail.fanPowerPass,
        });
        const block = mechanical.coolingTowerBlock({ ...BASE_SPEC, mark: "CT-2", title: "CT-2 TOWER CHECK" });
        const sheet = documents.sheet(ctx, { number: "M-411", name: "TOWER CHECK" });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(25) }, {
          title: block.title,
          options: block.options,
        });
      },
    });
    const out = await runScript(script, { slice: sliceWithCalcBlocks({}), values: {}, scriptHash: "sha256:tower-kit" });
    if (out.kind !== "edits") throw new Error(`Expected edits, got ${out.kind}`);
    const rep = (out.report ?? []).find((r) => r.label === "Fan fail check")?.value as {
      passes: boolean;
      fanGpmPerHp: number;
      fanPowerPass: boolean;
    };
    expect(rep).toEqual({ passes: false, fanGpmPerHp: 32, fanPowerPass: false });
  });

  it("rejects unknown options on coolingTowerSizing and coolingTowerBlock", async () => {
    expect(() => mechanical.coolingTowerBlock({ ...BASE_SPEC, extraBogus: 1 } as never)).toThrow(/extraBogus/);

    const bad = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        mechanical.coolingTowerSizing(ctx, { ...BASE_SPEC, bogusKey: 1 } as never);
      },
    });
    await expect(runScript(bad, { slice: sliceModel(EMPTY_MODEL, {}), values: {}, scriptHash: "sha256:bad-tower" })).rejects.toThrow(/bogusKey/);
  });

  it("is discoverable via searchReference for cooling tower sizing and water balance queries", () => {
    const hits = searchReference("cooling tower sizing make-up water blowdown ASHRAE 90.1 fan", 5).map((h) => h.name);
    expect(hits).toContain("mechanical.coolingTowerSizing");
    const underlayHits = searchReference("which PDF pages are linked", 3).map((h) => h.name);
    expect(underlayHits).toContain("documents.underlays");
  });
});
