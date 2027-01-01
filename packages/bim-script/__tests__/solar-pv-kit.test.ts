// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit tests for `electrical.solarPvSizing`, `electrical.solarPvSizingBlock`,
 * and the runnable `solar-pv-nec690` worked example.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import {
  defineScript,
  documents,
  electrical,
  runScript,
  searchReference,
  sliceModel,
  units,
  type ScriptOutput,
  type SolarPvSizingSpec,
} from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import solarPvExample from "../examples/solar-pv-nec690";

installFirstPartyAddOns();

function emptyModel(modelId = "solar-pv-kit-test"): ModelState {
  return {
    modelId,
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function applyOutput(model: ModelState, output: ScriptOutput): ModelState {
  if (output.kind !== "edits") return model;
  let current = model;
  withUpgradePolicy(
    () => true,
    () => {
      for (const batch of output.batches) {
        for (const cmd of batch.commands) {
          const res = executeCommand(current, cmd);
          if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
          current = res.model;
        }
      }
    },
  );
  return current;
}

const COMMERCIAL_SPEC: SolarPvSizingSpec = {
  mark: "PV-KIT-1",
  module_pmax_w: 450,
  module_voc_v: 49.5,
  module_vmp_v: 41.5,
  module_isc_a: 11.4,
  module_imp_a: 10.85,
  voc_temp_coeff_pct_per_c: -0.27,
  module_max_series_fuse_a: 20,
  min_ambient_temp_c: -10,
  max_ambient_temp_c: 38,
  inverter_max_dc_v: 1000,
  mppt_min_v: 250,
  mppt_max_v: 850,
  inverter_ac_kw: 50,
  inverter_ac_voltage_v: 480,
  inverter_phases: 3,
  modules_per_string: 16,
  parallel_strings_per_inverter: 8,
  panel_busbar_rating_a: 400,
  main_breaker_rating_a: 400,
  interconnection_method: "120_pct_opposite_end",
};

describe("electrical solar PV script-kit helpers", () => {
  it("runs electrical.solarPvSizing and places a live calculation block via electrical.solarPvSizingBlock", async () => {
    const model = emptyModel();
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const res = electrical.solarPvSizing(ctx, COMMERCIAL_SPEC);
        const block = electrical.solarPvSizingBlock(COMMERCIAL_SPEC);
        const sheet = documents.sheet(ctx, { number: "E-704", name: "Solar PV", discipline: "electrical" });
        const blockId = documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(20) }, {
          options: block.options,
        });
        ctx.report("pv", {
          calc: res.calc,
          status: res.status,
          stringVocMaxV: res.detail.stringVocMaxV,
          pvAcOcpdA: res.detail.pvAcOcpdA,
          maxPvBreakerA: res.detail.maxPvBreakerA,
          blockTemplate: block.template,
          blockId,
        });
      },
    });
    const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
    const output = await runScript(script, { slice, values: {}, scriptHash: "sha256:solar-pv-kit" });
    expect(output.kind).toBe("edits");
    const pv = output.report?.find((r) => r.label === "pv")?.value as Record<string, unknown>;
    expect(pv).toMatchObject({
      calc: "electrical.solar_pv_nec690",
      status: "PASS",
      stringVocMaxV: 866.84,
      pvAcOcpdA: 80,
      maxPvBreakerA: 80,
      blockTemplate: "electrical.solar_pv_nec690",
    });

    const applied = applyOutput(model, output);
    const sheet = Object.values(applied.elements).find(
      (e) => e.kind === "sheet" && e.number === "E-704",
    );
    expect(sheet).toBeDefined();
    expect(Object.values(applied.elements).some((e) => e.kind === "drawing_item")).toBe(true);
  });

  it("refuses unknown options on both electrical.solarPvSizing and electrical.solarPvSizingBlock", async () => {
    const model = emptyModel();
    const badSizing = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        electrical.solarPvSizing(ctx, { ...COMMERCIAL_SPEC, unknownField: 1 } as SolarPvSizingSpec);
      },
    });
    const slice = sliceModel(model, badSizing.manifest.reads, [], serverProtocol().features);
    await expect(runScript(badSizing, { slice, values: {}, scriptHash: "sha256:bad" })).rejects.toThrow(/unknownField/);

    expect(() =>
      electrical.solarPvSizingBlock({ ...COMMERCIAL_SPEC, badBlockField: true } as SolarPvSizingSpec),
    ).toThrow(/badBlockField/);
  });

  it("runs the worked example solar-pv-nec690 cleanly and creates sheet E-704", async () => {
    const model = emptyModel("solar-pv-example");
    const slice = sliceModel(model, solarPvExample.manifest.reads, [], serverProtocol().features);
    const output = await runScript(solarPvExample, { slice, values: {}, scriptHash: "sha256:example" });
    expect(output.kind).toBe("edits");
    const summary = output.report?.find((r) => r.label === "Commercial Solar PV Sizing (NEC 690 / 705)")?.value as Record<string, unknown>;
    expect(summary).toMatchObject({
      status: "PASS",
      referenceCases: 4,
    });
    const applied = applyOutput(model, output);
    expect(Object.values(applied.elements).some((e) => e.kind === "sheet" && e.number === "E-704")).toBe(true);
  });

  it("is discoverable via searchReference for NEC 690 / solar PV / 120% busbar queries", () => {
    const hits = searchReference("solar pv nec 690 120% busbar");
    expect(hits.slice(0, 3).map((h) => h.name)).toContain("electrical.solarPvSizing");
  });
});
