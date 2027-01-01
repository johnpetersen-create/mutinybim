// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * End-to-end script-kit coverage for `electrical.harmonicDistortionCheck` and
 * `electrical.harmonicDistortionBlock`, including runnable example execution,
 * live calc block placement + evaluation, strict unknown-option rejection, and
 * `searchReference` discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { harmonicDistortionSheetSpec } from "@permitzip/bim-pack-electrical";
import { defineScript, documents, electrical, runScript, searchReference, sliceModel, units } from "../src";
import harmonicDistortionExample from "../examples/harmonic-distortion-ieee519";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "synthetic-ieee519",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const BASE_SPEC = {
  bus_voltage_v: 480,
  max_demand_load_current_a: 400,
  short_circuit_current_a: 24000,
  system_type: "3ph_4w_wye" as const,
  load_preset: "vfd_18_pulse" as const,
  voltage_harmonics: [
    { order: 17, pct_of_fundamental: 0.8 },
    { order: 19, pct_of_fundamental: 0.6 },
  ],
  eddy_current_loss_factor: 0.15,
  transformer_kva: 500,
};

const sliceWithCalcBlocks = (reads: Parameters<typeof sliceModel>[1]) => ({
  ...sliceModel(EMPTY_MODEL, reads),
  features: [BLOCKS_CALC_FEATURE],
});

describe("electrical.harmonicDistortionCheck and electrical.harmonicDistortionBlock", () => {
  it("runs the harmonic-distortion-ieee519 example end-to-end and places a valid live calc sheet block", async () => {
    const answer = await runScript(harmonicDistortionExample, {
      slice: sliceWithCalcBlocks(harmonicDistortionExample.manifest.reads),
      values: { sheet: "E-703" },
      scriptHash: "sha256:harmonic-distortion-example",
    });
    if (answer.kind !== "edits") throw new Error(`Expected edits, got ${answer.kind}`);
    expect(answer.steps).toBeGreaterThanOrEqual(2);

    const vfd18Report = (answer.report ?? []).find((r) => r.label === "18-pulse VFD PCC study (IEEE 519-2022 / C57.110-2018)")?.value as {
      status: string;
      isc_il_ratio: number;
      tdd_pct: number;
      thd_v_pct: number;
      recommended_k_rating: string;
      reference_cases: number;
    };
    expect(vfd18Report).toMatchObject({
      status: "pass",
      isc_il_ratio: 60,
      recommended_k_rating: "K-4",
      reference_cases: 4,
    });
    expect(vfd18Report.tdd_pct).toBeCloseTo(3.1, 2);
    expect(vfd18Report.thd_v_pct).toBeCloseTo(1.0, 2);

    const cmpReport = (answer.report ?? []).find((r) => r.label === "Nonlinear load comparison (6-pulse VFD vs SMPS triplen neutral)")?.value as {
      vfd_6_pulse: { status: string; k_rating: string };
      smps_triplen_neutral: { status: string; neutral_oversizing_required: boolean; failing_orders: number[] };
    };
    expect(cmpReport.vfd_6_pulse).toMatchObject({ status: "fail", k_rating: "K-13" });
    expect(cmpReport.smps_triplen_neutral).toMatchObject({
      status: "fail",
      neutral_oversizing_required: true,
      failing_orders: [2, 3, 5],
    });

    const steps = answer.batches.flatMap((b) => b.commands);
    const addBlock = steps.find((c) => c.type === "add_field_block") as {
      type: "add_field_block";
      block?: { calc?: { template: string; options?: Record<string, string | number | boolean> } };
    };
    expect(addBlock?.block?.calc?.template).toBe("electrical.harmonic_distortion_ieee519");
    const sheetSpec = harmonicDistortionSheetSpec({ options: addBlock.block?.calc?.options });
    if ("refused" in sheetSpec) throw new Error(sheetSpec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, sheetSpec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.tdd_result).toBeCloseTo(3.1, 2);
    expect(renderCalcSheet(sheetSpec, ev).text).toContain("PASS");
  });

  it("composes harmonicDistortionBlock directly with documents.placeCalcBlock", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const res = electrical.harmonicDistortionCheck(ctx, {
          bus_voltage_v: 480,
          max_demand_load_current_a: 500,
          short_circuit_current_a: 7500,
          load_preset: "vfd_6_pulse",
          transformer_kva: 750,
        });
        ctx.report("6-pulse check", {
          status: res.status,
          kFactor: res.detail.kFactor,
          kRating: res.detail.recommendedKRating,
          deratedKva: res.detail.transformerDeratedKva,
        });
        const block = electrical.harmonicDistortionBlock({ ...BASE_SPEC, mark: "MDP-1", title: "MDP-1 HARMONIC STUDY" });
        const sheet = documents.sheet(ctx, { number: "E-704", name: "HARMONIC STUDY" });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(25) }, { title: block.title, options: block.options });
      },
    });
    const out = await runScript(script, { slice: sliceWithCalcBlocks({}), values: {}, scriptHash: "sha256:harmonic-kit" });
    if (out.kind !== "edits") throw new Error(`Expected edits, got ${out.kind}`);
    const rep = (out.report ?? []).find((r) => r.label === "6-pulse check")?.value as {
      status: string;
      kFactor: number;
      kRating: string;
      deratedKva: number;
    };
    expect(rep.status).toBe("fail");
    expect(rep.kRating).toBe("K-13");
    expect(rep.kFactor).toBeCloseTo(6.398, 2);
    expect(rep.deratedKva).toBeCloseTo(574.53, 1);
  });

  it("rejects unknown options on harmonicDistortionCheck and harmonicDistortionBlock (top-level and nested)", async () => {
    expect(() => electrical.harmonicDistortionBlock({ ...BASE_SPEC, unknownOpt: 1 } as never)).toThrow(/unknownOpt/);
    expect(() =>
      electrical.harmonicDistortionBlock({
        ...BASE_SPEC,
        voltage_harmonics: [{ order: 5, pct_of_fundamental: 1.0, bogusField: true }],
      } as never),
    ).toThrow(/bogusField/);
    expect(() =>
      electrical.harmonicDistortionBlock({
        bus_voltage_v: 480,
        max_demand_load_current_a: 200,
        short_circuit_current_a: 10000,
        current_harmonics: [{ order: 5, amps: 10, extraField: 99 }],
      } as never),
    ).toThrow(/extraField/);

    const badCheck = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        electrical.harmonicDistortionCheck(ctx, { ...BASE_SPEC, bogusKey: 1 } as never);
      },
    });
    await expect(runScript(badCheck, { slice: sliceModel(EMPTY_MODEL, {}), values: {}, scriptHash: "sha256:bad-harmonic" })).rejects.toThrow(
      /bogusKey/,
    );
  });

  it("is discoverable via searchReference for IEEE 519 harmonic distortion and K-factor queries", () => {
    const hits = searchReference("IEEE 519 harmonic distortion TDD K-factor transformer derating", 5).map((h) => h.name);
    expect(hits).toContain("electrical.harmonicDistortionCheck");
  });
});
