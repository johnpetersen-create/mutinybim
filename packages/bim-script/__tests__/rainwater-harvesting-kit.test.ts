// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * End-to-end script-kit coverage for `plumbing.rainwaterHarvesting` and
 * `plumbing.rainwaterHarvestingBlock` (#822), including runnable example
 * execution (`examples/rainwater-harvesting.ts`), live calc block placement
 * on P-507 + evaluation, strict first-line unknown-option rejection, and
 * `searchReference` discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { rainwaterHarvestingSheetSpec } from "@permitzip/bim-pack-plumbing";
import { defineScript, documents, plumbing, runScript, searchReference, sliceModel, units } from "../src";
import rainwaterHarvestingExample from "../examples/rainwater-harvesting";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "synthetic-rainwater",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const BASE_SPEC = {
  catchment_area_sf: 40_000,
  roof_surface: "membrane_tpo_epdm" as const,
  filter_efficiency: 0.9,
  first_flush_gal_per_1000sf: 10,
  storm_events_per_month: 4,
  monthly_rainfall_in: [5.6, 3.8, 3.9, 2.8, 1.9, 1.5, 0.7, 0.9, 1.6, 3.6, 6.2, 5.4],
  toilet_urinal_gpd: 1200,
  operating_days_per_month: 22,
  cistern_capacity_gal: 15_000,
  target_potable_offset_pct: 70,
  makeup_supply_gpm: 10,
};

const sliceWithCalcBlocks = (reads: Parameters<typeof sliceModel>[1]) => ({
  ...sliceModel(EMPTY_MODEL, reads),
  features: [BLOCKS_CALC_FEATURE],
});

describe("plumbing.rainwaterHarvesting and plumbing.rainwaterHarvestingBlock", () => {
  it("runs the rainwater-harvesting example end-to-end and places a valid live calc sheet block on P-507", async () => {
    const answer = await runScript(rainwaterHarvestingExample, {
      slice: sliceWithCalcBlocks(rainwaterHarvestingExample.manifest.reads),
      values: { sheet: "P-507" },
      scriptHash: "sha256:rainwater-harvesting-example",
    });
    if (answer.kind !== "edits") throw new Error(`Expected edits, got ${answer.kind}`);
    expect(answer.steps).toBeGreaterThanOrEqual(2);

    const seattleReport = (answer.report ?? []).find((r) => r.label === "Seattle office rainwater cistern (ARCSA/ASPE 63)")?.value as {
      pass: boolean;
      potable_offset_pct: number;
      capture_efficiency_pct: number;
      recommended_cistern_gal: number;
      peak_deficit_month: string;
      reference_cases: number;
    };
    expect(seattleReport).toMatchObject({
      pass: true,
      recommended_cistern_gal: 30_000,
      peak_deficit_month: "Aug",
      reference_cases: 4,
    });
    expect(seattleReport.potable_offset_pct).toBeCloseTo(96.55, 1);

    const atlantaReport = (answer.report ?? []).find((r) => r.label === "Atlanta campus auto-sized cistern")?.value as {
      pass: boolean;
      sizing_mode: string;
      recommended_cistern_gal: number;
      potable_offset_pct: number;
    };
    expect(atlantaReport).toMatchObject({
      pass: true,
      sizing_mode: "auto_sized",
      recommended_cistern_gal: 185_000,
      potable_offset_pct: 100,
    });

    const aridReport = (answer.report ?? []).find((r) => r.label === "Arid southwest shortfall check")?.value as {
      pass: boolean;
      potable_offset_pct: number;
      peak_deficit_month: string;
    };
    expect(aridReport.pass).toBe(false);
    expect(aridReport.peak_deficit_month).toBe("Jun");
    expect(aridReport.potable_offset_pct).toBeLessThan(50);

    const steps = answer.batches.flatMap((b) => b.commands);
    const addBlock = steps.find((c) => c.type === "add_field_block") as {
      type: "add_field_block";
      block?: { calc?: { template: string; options?: Record<string, string | number | boolean> } };
    };
    expect(addBlock?.block?.calc?.template).toBe("plumbing.rainwater_harvesting");
    const sheetSpec = rainwaterHarvestingSheetSpec({ options: addBlock.block?.calc?.options });
    if ("refused" in sheetSpec) throw new Error(sheetSpec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, sheetSpec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.potable_offset_pct).toBeCloseTo(96.55, 1);
    expect(renderCalcSheet(sheetSpec, ev).text).toContain("PASS");
  });

  it("composes plumbing.rainwaterHarvestingBlock cleanly with documents.placeCalcBlock", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const res = plumbing.rainwaterHarvesting(ctx, {
          catchment_area_sf: 20_000,
          roof_surface: "green_roof",
          filter_efficiency: 0.85,
          first_flush_gal_per_1000sf: 20,
          storm_events_per_month: 5,
          monthly_rainfall_in: [2.8, 2.4, 3.0, 2.5, 2.2, 1.8, 1.2, 1.4, 2.0, 2.6, 3.1, 2.9],
          toilet_urinal_gpd: 1500,
          operating_days_per_month: 22,
          cistern_capacity_gal: 10_000,
        });
        ctx.report("Green roof check", {
          pass: res.pass,
          captureEfficiencyPct: res.captureEfficiencyPct,
          overflowGal: res.detail.annualOverflowGal,
        });
        const block = plumbing.rainwaterHarvestingBlock({ ...BASE_SPEC, mark: "CIS-2", title: "CUSTOM RAINWATER BLOCK" });
        const sheet = documents.sheet(ctx, { number: "P-508", name: "RAINWATER CHECK" });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(25) }, { title: block.title, options: block.options });
      },
    });
    const out = await runScript(script, { slice: sliceWithCalcBlocks({}), values: {}, scriptHash: "sha256:rainwater-kit" });
    if (out.kind !== "edits") throw new Error(`Expected edits, got ${out.kind}`);
    const rep = (out.report ?? []).find((r) => r.label === "Green roof check")?.value as {
      pass: boolean;
      captureEfficiencyPct: number;
      overflowGal: number;
    };
    expect(rep).toEqual({ pass: true, captureEfficiencyPct: 100, overflowGal: 0 });
  });

  it("rejects unknown options on both rainwaterHarvesting and rainwaterHarvestingBlock", async () => {
    expect(() => plumbing.rainwaterHarvestingBlock({ ...BASE_SPEC, unknownOpt: 1 } as never)).toThrow(/unknownOpt/);

    const badCheck = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        plumbing.rainwaterHarvesting(ctx, { ...BASE_SPEC, bogusKey: 1 } as never);
      },
    });
    await expect(runScript(badCheck, { slice: sliceModel(EMPTY_MODEL, {}), values: {}, scriptHash: "sha256:bad-rainwater" })).rejects.toThrow(/bogusKey/);
  });

  it("is discoverable via searchReference for rainwater cistern and ARCSA 63 queries", () => {
    const hits = searchReference("ARCSA 63 rainwater harvesting cistern sizing", 5).map((h) => h.name);
    expect(hits).toContain("plumbing.rainwaterHarvesting");
  });
});
