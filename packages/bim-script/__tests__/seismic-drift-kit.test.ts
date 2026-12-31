// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * End-to-end script-kit coverage for `structural.seismicDriftCheck` and
 * `structural.seismicDriftBlock` (#76, #2318), including runnable example
 * execution, live calc block placement + evaluation, strict unknown-option
 * rejection, and `searchReference` discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { seismicDriftSheetSpec } from "@permitzip/bim-pack-structural";
import { defineScript, documents, runScript, searchReference, sliceModel, structural, units } from "../src";
import seismicDriftExample from "../examples/seismic-drift-pdelta";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "synthetic-drift",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const BASE_SPEC = {
  cd: { value: 4.0, source: "ASCE 7-22 Table 12.2-1 (test C_d = 4.0)" },
  ie: { value: 1.0, source: "ASCE 7-22 Table 1.5-2 (test I_e = 1.0)" },
  allowable_drift_ratio: { value: 0.02, source: "ASCE 7-22 Table 12.12-1 (0.020 h_sx)" },
  stories: [
    { name: "Story 1", story_height_ft: 15, elastic_displacement_in: 0.45, gravity_load_px_kip: 1500, story_shear_vx_kip: 300 },
    { name: "Story 2", story_height_ft: 12, elastic_displacement_in: 0.9, gravity_load_px_kip: 1000, story_shear_vx_kip: 240 },
    { name: "Story 3 (Roof)", story_height_ft: 12, elastic_displacement_in: 1.26, gravity_load_px_kip: 500, story_shear_vx_kip: 120 },
  ],
};

const sliceWithCalcBlocks = (reads: Parameters<typeof sliceModel>[1]) => ({
  ...sliceModel(EMPTY_MODEL, reads),
  features: [BLOCKS_CALC_FEATURE],
});

describe("structural.seismicDriftCheck and structural.seismicDriftBlock", () => {
  it("runs the seismic-drift-pdelta example end-to-end and places a valid live calc sheet block", async () => {
    const answer = await runScript(seismicDriftExample, {
      slice: sliceWithCalcBlocks(seismicDriftExample.manifest.reads),
      values: { sheet: "S-793" },
      scriptHash: "sha256:seismic-drift-example",
    });
    if (answer.kind !== "edits") throw new Error(`Expected edits, got ${answer.kind}`);
    expect(answer.steps).toBeGreaterThanOrEqual(2);

    const passingReport = (answer.report ?? []).find((r) => r.label === "Seismic drift & P-Delta (ASCE 7-22 §12.8.6 & §12.8.7)")?.value as {
      passes: boolean | null;
      governing_pdelta_status: string;
      theta_max: number;
      max_drift_ratio: number;
      reference_cases: number;
    };
    expect(passingReport).toMatchObject({
      passes: true,
      governing_pdelta_status: "not_required",
      theta_max: 0.125,
      max_drift_ratio: 0.0125,
      reference_cases: 4,
    });

    const driftOnlyReport = (answer.report ?? []).find((r) => r.label === "Drift-only (unchecked allowable & P-Delta)")?.value as {
      passes: boolean | null;
      governing_pdelta_status: string;
      max_theta: number | null;
      warnings: string[];
    };
    expect(driftOnlyReport.passes).toBeNull();
    expect(driftOnlyReport.governing_pdelta_status).toBe("not_checked");
    expect(driftOnlyReport.max_theta).toBeNull();
    expect(driftOnlyReport.warnings.length).toBeGreaterThanOrEqual(2);

    const steps = answer.batches.flatMap((b) => b.commands);
    const addBlock = steps.find((c) => c.type === "add_field_block") as {
      type: "add_field_block";
      block?: { calc?: { template: string; options?: Record<string, string | number | boolean> } };
    };
    expect(addBlock?.block?.calc?.template).toBe("struct.asce7_seismic_drift");
    const sheetSpec = seismicDriftSheetSpec({ options: addBlock.block?.calc?.options });
    if ("refused" in sheetSpec) throw new Error(sheetSpec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, sheetSpec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.peak_drift_ratio).toBeCloseTo(0.0125, 6);
    expect(renderCalcSheet(sheetSpec, ev).text).toContain("PASS");
  });

  it("exposes seismicDriftBlock options directly composable with documents.placeCalcBlock", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const res = structural.seismicDriftCheck(ctx, {
          cd: { value: 2.5, source: "ASCE 7-22 Table 12.2-1" },
          ie: { value: 1.0, source: "ASCE 7-22 Table 1.5-2" },
          allowable_drift_ratio: { value: 0.02, source: "ASCE 7-22 Table 12.12-1" },
          stories: [
            { name: "Story 1", story_height_ft: 12, elastic_displacement_in: 1.008, gravity_load_px_kip: 4000, story_shear_vx_kip: 200 },
          ],
        });
        ctx.report("Amplify check", {
          passes: res.passes,
          governingPDeltaStatus: res.governingPDeltaStatus,
          a_d: res.detail.stories[0]?.amplificationFactor,
          designDriftIn: res.detail.stories[0]?.designDriftIn,
        });
        const block = structural.seismicDriftBlock({ ...BASE_SPEC, mark: "North Frame", title: "NORTH FRAME DRIFT" });
        const sheet = documents.sheet(ctx, { number: "S-799", name: "DRIFT CHECK" });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(25) }, { title: block.title, options: block.options });
      },
    });
    const out = await runScript(script, { slice: sliceWithCalcBlocks({}), values: {}, scriptHash: "sha256:drift-kit" });
    if (out.kind !== "edits") throw new Error(`Expected edits, got ${out.kind}`);
    const rep = (out.report ?? []).find((r) => r.label === "Amplify check")?.value as {
      passes: boolean;
      governingPDeltaStatus: string;
      a_d: number;
      designDriftIn: number;
    };
    expect(rep.passes).toBe(false);
    expect(rep.governingPDeltaStatus).toBe("amplify");
    expect(rep.a_d).toBeCloseTo(1 / 0.86, 4);
    expect(rep.designDriftIn).toBeCloseTo(2.52 / 0.86, 4);
  });

  it("rejects unknown options on seismicDriftCheck and seismicDriftBlock (top-level and nested)", async () => {
    // seismicDriftBlock rejects unknown top-level, sourced, and story keys immediately.
    expect(() => structural.seismicDriftBlock({ ...BASE_SPEC, unknownOpt: 1 } as never)).toThrow(/unknownOpt/);
    expect(() =>
      structural.seismicDriftBlock({
        ...BASE_SPEC,
        cd: { value: 4, source: "ASCE 7-22 Table 12.2-1", extra: true },
      } as never),
    ).toThrow(/extra/);
    expect(() =>
      structural.seismicDriftBlock({
        ...BASE_SPEC,
        stories: [{ ...(BASE_SPEC.stories[0] ?? { name: "Story 1", story_height_ft: 15, elastic_displacement_in: 0.45 }), bogusStoryKey: 5 }],
      } as never),
    ).toThrow(/bogusStoryKey/);

    // seismicDriftCheck rejects unknown top-level and nested keys before calling ctx.calc.
    const badCheck = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        structural.seismicDriftCheck(ctx, { ...BASE_SPEC, bogusKey: 1 } as never);
      },
    });
    await expect(runScript(badCheck, { slice: sliceModel(EMPTY_MODEL, {}), values: {}, scriptHash: "sha256:bad-drift" })).rejects.toThrow(/bogusKey/);
  });

  it("is discoverable via searchReference for ASCE 7-22 story drift and P-Delta queries", () => {
    const hits = searchReference("ASCE 7-22 seismic story drift P-delta", 5).map((h) => h.name);
    expect(hits).toContain("structural.seismicDriftCheck");
  });
});
