// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit coverage for `electrical.generatorSizing` and
 * `electrical.generatorSizingBlock` (#822), including runnable example
 * execution, live calc block placement + evaluation, strict unknown-option
 * rejection, and `searchReference` discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { generatorSizingSheetSpec } from "@permitzip/bim-pack-electrical";
import { defineScript, documents, electrical, runScript, searchReference, sliceModel, units } from "../src";
import generatorSizingExample from "../examples/generator-sizing-nfpa110";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "synthetic-gen",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const BASE_SPEC = {
  voltage_v: 480,
  phases: 3 as const,
  duty: "standby" as const,
  fuel: "diesel" as const,
  rated_pf: 0.8,
  max_voltage_dip_pct: 20,
  xd_double_prime_pu: { value: 0.15, source: "Alternator datasheet (kit test)" },
  altitude_ft: 500,
  ambient_temp_f: 90,
  selected_gen_kw: 500,
  runtime_hours: 24,
  selected_tank_gal: 750,
  steps: [
    {
      label: "Step 1: Fire Pump",
      loads: [
        { id: "ltg", label: "Egress Lighting", load_kind: "resistive_lighting" as const, running_kw: 40 },
        { id: "fp", label: "75 HP Fire Pump", load_kind: "motor" as const, hp: 75, nema_code_letter: "G" as const, starting_method: "across_the_line" as const },
      ],
    },
    {
      label: "Step 2: UPS",
      loads: [
        { id: "ups", label: "Critical UPS", load_kind: "ups_nonlinear" as const, running_kw: 120, harmonic_oversize_factor: 1.25 },
      ],
    },
  ],
};

const sliceWithCalcBlocks = (reads: Parameters<typeof sliceModel>[1]) => ({
  ...sliceModel(EMPTY_MODEL, reads),
  features: [BLOCKS_CALC_FEATURE],
});

describe("electrical.generatorSizing & electrical.generatorSizingBlock", () => {
  it("runs the generator-sizing-nfpa110 example end-to-end and places a live calc sheet block", async () => {
    const answer = await runScript(generatorSizingExample, {
      slice: sliceWithCalcBlocks(generatorSizingExample.manifest.reads),
      values: { sheet: "E-701" },
      scriptHash: "sha256:generator-sizing-example",
    });
    if (answer.kind !== "edits") throw new Error(`Expected edits, got ${answer.kind}`);
    expect(answer.steps).toBeGreaterThanOrEqual(2);

    const hcReport = (answer.report ?? []).find((r) => r.label === "Healthcare 3-step standby generator (NFPA 110 / IEEE 446)")?.value as {
      passes: boolean | null;
      governing_criterion: string;
      required_nameplate_kw: number;
      fuel_tank_pass: boolean | null;
      reference_cases: number;
    };
    expect(hcReport).toMatchObject({
      passes: true,
      governing_criterion: "peak_starting_kw",
      fuel_tank_pass: true,
      reference_cases: 4,
    });
    expect(hcReport.required_nameplate_kw).toBeCloseTo(455.03, 1);

    const dipReport = (answer.report ?? []).find((r) => r.label === "125 HP motor voltage dip mitigation (ATL vs VFD)")?.value as {
      atl_passes: boolean | null;
      atl_voltage_dip_pct: number;
      vfd_passes: boolean | null;
      vfd_voltage_dip_pct: number;
    };
    expect(dipReport.atl_passes).toBe(false);
    expect(dipReport.atl_voltage_dip_pct).toBeGreaterThan(20);
    expect(dipReport.vfd_passes).toBe(true);
    expect(dipReport.vfd_voltage_dip_pct).toBeLessThan(20);

    const steps = answer.batches.flatMap((b) => b.commands);
    const addBlock = steps.find((c) => c.type === "add_field_block") as {
      type: "add_field_block";
      block?: { calc?: { template: string; options?: Record<string, string | number | boolean> } };
    };
    expect(addBlock?.block?.calc?.template).toBe("electrical.generator_sizing");
    const sheetSpec = generatorSizingSheetSpec({ options: addBlock.block?.calc?.options });
    if ("refused" in sheetSpec) throw new Error(sheetSpec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, sheetSpec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.required_kw_out).toBeCloseTo(455.03, 1);
    expect(renderCalcSheet(sheetSpec, ev).text).toContain("PASS");
  });

  it("composes electrical.generatorSizing and electrical.generatorSizingBlock cleanly", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const res = electrical.generatorSizing(ctx, BASE_SPEC);
        ctx.report("gen_check", {
          calc: res.calc,
          passes: res.passes,
          governingCriterion: res.governingCriterion,
          requiredNameplateKw: res.detail.requiredNameplateKw,
        });
        const block = electrical.generatorSizingBlock({ ...BASE_SPEC, mark: "GEN-1" });
        const sheet = documents.sheet(ctx, { number: "E-702", name: "GEN SIZING" });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(20) }, {
          title: block.title,
          options: block.options,
        });
      },
    });
    const out = await runScript(script, { slice: sliceWithCalcBlocks({}), values: {}, scriptHash: "sha256:gen-kit" });
    if (out.kind !== "edits") throw new Error(`Expected edits, got ${out.kind}`);
    const rep = (out.report ?? []).find((r) => r.label === "gen_check")?.value as {
      calc: string;
      passes: boolean | null;
      requiredNameplateKw: number;
    };
    expect(rep.calc).toBe("electrical.generator_sizing");
    expect(rep.passes).toBe(true);
    expect(rep.requiredNameplateKw).toBeGreaterThan(200);
  });

  it("rejects unknown top-level and nested options on generatorSizing and generatorSizingBlock", async () => {
    expect(() => electrical.generatorSizingBlock({ ...BASE_SPEC, bogus_opt: 1 } as never)).toThrow(/bogus_opt/);
    expect(() =>
      electrical.generatorSizingBlock({
        ...BASE_SPEC,
        xd_double_prime_pu: { value: 0.15, source: "Datasheet", extra: 1 },
      } as never),
    ).toThrow(/extra/);

    const badCheck = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        electrical.generatorSizing(ctx, { ...BASE_SPEC, bogusKey: 1 } as never);
      },
    });
    await expect(runScript(badCheck, { slice: sliceModel(EMPTY_MODEL, {}), values: {}, scriptHash: "sha256:bad-gen" })).rejects.toThrow(/bogusKey/);
  });

  it("is discoverable via searchReference for NFPA 110 generator sizing queries", () => {
    const hits = searchReference("NFPA 110 standby generator sizing motor starting voltage dip", 5).map((h) => h.name);
    expect(hits).toContain("electrical.generatorSizing");
  });
});
