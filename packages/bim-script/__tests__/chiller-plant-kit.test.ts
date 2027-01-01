// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * End-to-end script-kit coverage for `mechanical.chillerPlantSizing` and
 * `mechanical.chillerPlantBlock` (`mech.chiller_plant`), including runnable
 * example execution, live calc block placement + evaluation, strict
 * unknown-option rejection, pipe sanitization, and `searchReference` discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { placeCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { defineScript, documents, mechanical, runScript, searchReference, sliceModel, units } from "../src";
import chillerPlantExample from "../examples/chiller-plant-sizing";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "synthetic-chiller-plant",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const sliceWithCalcBlocks = (reads: Parameters<typeof sliceModel>[1]) => ({
  ...sliceModel(EMPTY_MODEL, reads),
  features: [BLOCKS_CALC_FEATURE],
});

describe("mechanical.chillerPlantSizing and mechanical.chillerPlantBlock", () => {
  it("runs chiller-plant-sizing example end-to-end and places valid live calc sheet blocks", async () => {
    const answer = await runScript(chillerPlantExample, {
      slice: sliceWithCalcBlocks(chillerPlantExample.manifest.reads),
      values: { sheet: "M-506" },
      scriptHash: "sha256:chiller-plant-example",
    });
    if (answer.kind !== "edits") throw new Error(`Expected edits, got ${answer.kind}`);
    expect(answer.steps).toBeGreaterThanOrEqual(3);

    const centralReport = (answer.report ?? []).find((r) => r.label.includes("Central Water-Cooled Centrifugal"))?.value as {
      passes: boolean;
      fl_kw_per_ton: number;
      iplv_kw_per_ton: number;
      peak_kw: number;
      plant_chw_gpm: number;
      plant_cw_gpm: number;
      reference_cases: number;
    };
    expect(centralReport.passes).toBe(true);
    expect(centralReport.fl_kw_per_ton).toBeCloseTo(0.56, 4);
    expect(centralReport.iplv_kw_per_ton).toBeCloseTo(0.367, 3);
    expect(centralReport.peak_kw).toBeCloseTo(560, 1);
    expect(centralReport.plant_chw_gpm).toBeCloseTo(2000, 1);
    expect(centralReport.plant_cw_gpm).toBeCloseTo(2782.16, 1);
    expect(centralReport.reference_cases).toBeGreaterThanOrEqual(4);

    const steps = answer.batches.flatMap((b) => b.commands);
    const calcBlocks = steps.filter((c) => c.type === "add_field_block") as Array<{
      type: "add_field_block";
      block?: { calc?: { template: string; options?: Record<string, string | number | boolean> } };
    }>;
    expect(calcBlocks.length).toBe(2);
    for (const b of calcBlocks) {
      expect(b.block?.calc?.template).toBe("mech.chiller_plant");
      const placed = placeCalcSheet(
        EMPTY_MODEL,
        "mech.chiller_plant",
        { options: b.block?.calc?.options },
        { tables: { table: () => null }, limits: {} },
      );
      if ("refused" in placed) throw new Error(placed.refused);
      expect(placed.evaluation.missing).toEqual([]);
      const rendered = renderCalcSheet(placed.spec, placed.evaluation);
      expect(rendered.text).toContain("ASHRAE 90.1-2022 Table 6.8.1-3");
      expect(rendered.text).toContain("PASS");
    }
  });

  it("refuses unknown options in chillerPlantSizing and chillerPlantBlock", async () => {
    const badSizing = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        mechanical.chillerPlantSizing(ctx, {
          design_cooling_tons: 500,
          chiller_type: "water_cooled_centrifugal",
          full_load_kw_per_ton: 0.55,
          iplv_kw_per_ton: 0.48,
          unknown_flag: 123,
        } as never);
      },
    });
    await expect(
      runScript(badSizing, { slice: sliceModel(EMPTY_MODEL, {}), values: {}, scriptHash: "sha256:bad-chiller" }),
    ).rejects.toThrow(/unknown_flag/);

    expect(() =>
      mechanical.chillerPlantBlock({
        design_cooling_tons: 500,
        chiller_type: "water_cooled_centrifugal",
        full_load_kw_per_ton: 0.55,
        iplv_kw_per_ton: 0.48,
        not_a_field: "bad",
      } as never),
    ).toThrow(/not_a_field/);
  });

  it("sanitizes pipe characters in mark and title on chillerPlantBlock", async () => {
    const block = mechanical.chillerPlantBlock({
      design_cooling_tons: 400,
      redundancy: "N",
      chiller_count: 2,
      chiller_type: "water_cooled_positive_displacement",
      compliance_path: "path_a",
      full_load_kw_per_ton: 0.64,
      iplv_kw_per_ton: 0.51,
      glycol_pct: 30,
      mark: "Plant A | Glycol",
    });
    expect(block.template).toBe("mech.chiller_plant");
    expect(block.title).not.toContain("|");
    expect(block.options.mark).toBe("Plant A / Glycol");

    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const s = documents.sheet(ctx, { number: "M-507", name: "GLYCOL CHILLER PLANT" });
        documents.placeCalcBlock(ctx, s, block.template, { x: units.mm(25), y: units.mm(20) }, { title: block.title, options: block.options });
      },
    });
    const out = await runScript(script, { slice: sliceWithCalcBlocks({}), values: {}, scriptHash: "sha256:chiller-pipe" });
    expect(out.kind).toBe("edits");
  });

  it("is discoverable via searchReference for commercial chiller plant and IPLV queries", () => {
    const hits = searchReference("commercial chiller plant sizing IPLV ASHRAE 90.1 Table 6.8.1-3", 5).map((h) => h.name);
    expect(hits).toContain("mechanical.chillerPlantSizing");
  });
});
