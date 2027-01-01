// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * End-to-end script-kit coverage for `electrical.arcFlashIeee1584` and
 * `electrical.arcFlashIeee1584Block` (Part of #822), including runnable example
 * execution, live calc block placement + evaluation, strict unknown-option
 * rejection, and `searchReference` discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { arcFlashIeee1584SheetSpec } from "@permitzip/bim-pack-electrical";
import { defineScript, documents, electrical, runScript, searchReference, sliceModel, units } from "../src";
import arcFlashExample from "../examples/arc-flash-ieee1584";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "synthetic-arc-flash",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const BASE_SPEC = {
  equipment_label: "MCC-1",
  v_oc_kv: 0.48,
  i_bf_ka: 22,
  electrode_config: "VCB" as const,
  gap_mm: 25,
  working_distance_mm: 455,
  enclosure_height_mm: 508,
  enclosure_width_mm: 508,
  enclosure_depth_mm: 508,
  arc_duration_ms: 50,
  reduced_arc_duration_ms: 80,
};

const sliceWithCalcBlocks = (reads: Parameters<typeof sliceModel>[1]) => ({
  ...sliceModel(EMPTY_MODEL, reads),
  features: [BLOCKS_CALC_FEATURE],
});

describe("electrical.arcFlashIeee1584 and electrical.arcFlashIeee1584Block", () => {
  it("runs the arc-flash-ieee1584 example end-to-end and places two live calc sheet blocks on E-702", async () => {
    const answer = await runScript(arcFlashExample, {
      slice: sliceWithCalcBlocks(arcFlashExample.manifest.reads),
      values: { sheet: "E-702" },
      scriptHash: "sha256:arc-flash-ieee1584-example",
    });
    if (answer.kind !== "edits") throw new Error(`Expected edits, got ${answer.kind}`);
    expect(answer.steps).toBeGreaterThanOrEqual(3);

    const summary = (answer.report ?? []).find((r) => r.label === "Arc-flash study summary (IEEE 1584-2018 / NFPA 70E-2024)")?.value as {
      reference_cases: number;
      lv_mcc: {
        i_arc_ka: number;
        i_arc_min_ka: number;
        governing_case: string;
        incident_energy_cal_cm2: number;
        afb_mm: number;
        rating_decision: string;
        minimum_arc_rating_cal_cm2: number;
        project_limit_status: string;
      };
      mv_switchgear: {
        i_arc_ka: number;
        i_arc_min_ka: number;
        governing_case: string;
        incident_energy_cal_cm2: number;
        afb_mm: number;
        rating_decision: string;
        minimum_arc_rating_cal_cm2: number;
        project_limit_status: string;
      };
    };

    expect(summary.reference_cases).toBe(6);
    expect(summary.lv_mcc).toMatchObject({
      i_arc_ka: 16.764,
      i_arc_min_ka: 14.697,
      governing_case: "reduced",
      incident_energy_cal_cm2: 2.82,
      afb_mm: 777,
      rating_decision: "match_incident_energy",
      minimum_arc_rating_cal_cm2: 2.82,
      project_limit_status: "not_set",
    });
    expect(summary.mv_switchgear).toMatchObject({
      i_arc_ka: 17.565,
      i_arc_min_ka: 17.101,
      governing_case: "reduced",
      incident_energy_cal_cm2: 10.69,
      afb_mm: 3262,
      rating_decision: "match_incident_energy",
      minimum_arc_rating_cal_cm2: 10.69,
      project_limit_status: "not_set",
    });

    const blocks = answer.batches
      .flatMap((b) => b.commands)
      .filter((c) => c.type === "add_field_block") as {
      type: "add_field_block";
      block?: { calc?: { template: string; options?: Record<string, string | number | boolean> } };
    }[];
    expect(blocks).toHaveLength(2);
    for (const blk of blocks) {
      expect(blk.block?.calc?.template).toBe("electrical.arc_flash_ieee1584");
      const spec = arcFlashIeee1584SheetSpec({ options: blk.block?.calc?.options });
      if ("refused" in spec) throw new Error(spec.refused);
      const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
      if ("refused" in ev) throw new Error(ev.refused);
      expect(renderCalcSheet(spec, ev).text).toContain("No comparison");
    }
  });

  it("supports Table 8 equipment_class defaults and an explicit project limit above 40 cal/cm² via script kit", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const res = electrical.arcFlashIeee1584(ctx, {
          equipment_label: "MDP-SLOW",
          v_oc_kv: 0.48,
          i_bf_ka: 35,
          electrode_config: "VCB",
          equipment_class: "lv_switchgear",
          working_distance_mm: 455,
          arc_duration_ms: 1200,
          reduced_arc_duration_ms: 1500,
          max_incident_energy_cal_cm2: 90,
        });
        ctx.report("Dangerous bus", {
          projectLimitStatus: res.projectLimitStatus,
          exceeds40Cal: res.exceeds40Cal,
          minimumArcRatingCalCm2: res.minimumArcRatingCalCm2,
          incidentEnergyCalCm2: Number(res.incidentEnergyCalCm2.toFixed(2)),
        });
        const blk = electrical.arcFlashIeee1584Block({ ...BASE_SPEC, mark: "MCC-1", title: "MCC-1 ARC FLASH" });
        const sh = documents.sheet(ctx, { number: "E-709", name: "ARC FLASH TEST" });
        documents.placeCalcBlock(ctx, sh, blk.template, { x: units.mm(25), y: units.mm(25) }, { title: blk.title, options: blk.options });
      },
    });
    const out = await runScript(script, { slice: sliceWithCalcBlocks({}), values: {}, scriptHash: "sha256:arc-flash-kit" });
    if (out.kind !== "edits") throw new Error(`Expected edits, got ${out.kind}`);
    const rep = (out.report ?? []).find((r) => r.label === "Dangerous bus")?.value as {
      projectLimitStatus: string;
      exceeds40Cal: boolean;
      minimumArcRatingCalCm2: number;
      incidentEnergyCalCm2: number;
    };
    expect(rep).toEqual({
      projectLimitStatus: "within",
      exceeds40Cal: true,
      minimumArcRatingCalCm2: 85.35,
      incidentEnergyCalCm2: 85.35,
    });
  });

  it("rejects unknown options and out-of-scope inputs on arcFlashIeee1584 and arcFlashIeee1584Block", async () => {
    expect(() => electrical.arcFlashIeee1584Block({ ...BASE_SPEC, unknownOpt: 1 } as never)).toThrow(/unknownOpt/);
    expect(() => electrical.arcFlashIeee1584Block({ ...BASE_SPEC, v_oc_kv: 25 })).toThrow(/0\.208 kV/);

    const badCheck = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        electrical.arcFlashIeee1584(ctx, { ...BASE_SPEC, bogusKey: true } as never);
      },
    });
    await expect(runScript(badCheck, { slice: sliceModel(EMPTY_MODEL, {}), values: {}, scriptHash: "sha256:bad-arc" })).rejects.toThrow(/bogusKey/);
  });

  it("is discoverable via searchReference for IEEE 1584 arc-flash queries without breaking unrelated discovery", () => {
    const hits = searchReference("IEEE 1584 arc flash incident energy boundary", 5).map((h) => h.name);
    expect(hits).toContain("electrical.arcFlashIeee1584");
    const blockHits = searchReference("arc flash calc block sheet IEEE 1584", 5).map((h) => h.name);
    expect(blockHits).toContain("electrical.arcFlashIeee1584Block");
    const underlayHits = searchReference("which PDF pages are linked", 3).map((h) => h.name);
    expect(underlayHits).toContain("documents.underlays");
  });
});
