// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * End-to-end script-kit coverage for `mechanical.ashrae901FanPower` and
 * `mechanical.ashrae901FanPowerBlock` (ASHRAE 90.1-2022 §6.5.3.1 / IECC 2021
 * §C403.8.1), including runnable example execution, live calc block placement
 * + evaluation, strict unknown-option rejection, and `searchReference` discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { ashrae901FanPowerSheetSpec } from "@permitzip/bim-pack-mechanical";
import { defineScript, documents, mechanical, runScript, searchReference, sliceModel, units } from "../src";
import ashrae901FanPowerExample from "../examples/ashrae901-fan-power";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "synthetic-fan-power",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const VAV_SPEC = {
  system_name: "AHU-1",
  standard: "ashrae_90_1_2022" as const,
  system_type: "variable_volume" as const,
  compliance_option: "option2_bhp" as const,
  design_supply_cfm: 20_000,
  pressure_drop_adjustments: [
    { kind: "fully_ducted_return_or_exhaust" as const, cfm_d: 18_000 },
    { kind: "particulate_filtration_merv13_15" as const },
    { kind: "energy_recovery_device" as const, erv_effectiveness: 0.7, airstreams: 2 as const, cfm_d: 6_000 },
  ],
  fans: [
    {
      name: "SF-1",
      role: "supply" as const,
      airflow_cfm: 20_000,
      total_static_pressure_inwg: 4.5,
      fan_total_efficiency: 0.72,
      drive_type: "direct" as const,
      nameplate_hp: 25,
      motor_efficiency: 0.936,
      has_vfd: true,
      vfd_efficiency: 0.97,
    },
    {
      name: "RF-1",
      role: "return" as const,
      airflow_cfm: 18_000,
      total_static_pressure_inwg: 1.8,
      fan_total_efficiency: 0.68,
      drive_type: "belt" as const,
      nameplate_hp: 10,
      motor_efficiency: 0.917,
      has_vfd: true,
      vfd_efficiency: 0.97,
    },
  ],
};

describe("mechanical.ashrae901FanPower and ashrae901FanPowerBlock", () => {
  it("runs the example script cleanly and places two valid live calc blocks on M-503", async () => {
    const out = await runScript(ashrae901FanPowerExample, {
      slice: sliceModel(EMPTY_MODEL, ashrae901FanPowerExample.manifest.reads, [], [BLOCKS_CALC_FEATURE]),
      values: { sheet: "M-503" },
      scriptHash: "sha256:ashrae901-example",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;

    const vavReport = (out.report ?? []).find((r) => r.label.includes("AHU-1"))?.value as Record<string, unknown>;
    expect(vavReport?.status).toBe("PASS");
    expect(vavReport?.passes).toBe(true);
    expect(Number(vavReport?.allowable_bhp)).toBeCloseTo(35.557, 3);
    expect(Number(vavReport?.actual_bhp)).toBeCloseTo(28.1656, 3);

    const cvReport = (out.report ?? []).find((r) => r.label.includes("RTU-2"))?.value as Record<string, unknown>;
    expect(cvReport?.status).toBe("PASS");
    expect(Number(cvReport?.allowable_hp)).toBeCloseTo(13.2, 4);
    expect(Number(cvReport?.actual_hp)).toBeCloseTo(13.0, 4);

    const calcBlocks = out.batches
      .flatMap((b) => b.commands)
      .filter((c): c is Extract<typeof c, { type: "add_field_block" }> => c.type === "add_field_block" && c.block?.calc !== undefined);
    expect(calcBlocks).toHaveLength(2);
    for (const cmd of calcBlocks) {
      const calc = cmd.block.calc!;
      expect(calc.template).toBe("mech.ashrae901_fan_power");
      const sheetSpec = ashrae901FanPowerSheetSpec({ options: calc.options });
      expect("refused" in sheetSpec).toBe(false);
      if ("refused" in sheetSpec) continue;
      const evaluation = evaluateCalcSheet(EMPTY_MODEL, sheetSpec, { tables: { table: () => null }, limits: {} });
      expect("refused" in evaluation).toBe(false);
      if ("refused" in evaluation) continue;
      expect(evaluation.missing).toEqual([]);
      const rendered = renderCalcSheet(sheetSpec, evaluation).text;
      expect(rendered).toContain("FAN SYSTEM POWER LIMITATION");
      expect(rendered).toContain("PASS");
    }
  });

  it("refuses unknown top-level, adjustment, fan, and block options", async () => {
    const runWith = async (fn: (ctx: Parameters<typeof mechanical.ashrae901FanPower>[0]) => void) => {
      const s = defineScript({ kind: "layout", reads: {}, parameters: {}, run: fn });
      return runScript(s, { slice: sliceModel(EMPTY_MODEL, {}, [], [BLOCKS_CALC_FEATURE]), values: {}, scriptHash: "sha256:ashrae901-bad" });
    };

    await expect(
      runWith((ctx) => {
        mechanical.ashrae901FanPower(ctx, { ...VAV_SPEC, unknownTop: 1 } as never);
      }),
    ).rejects.toThrow(/unknownTop/);

    await expect(
      runWith((ctx) => {
        mechanical.ashrae901FanPower(ctx, {
          ...VAV_SPEC,
          pressure_drop_adjustments: [{ kind: "particulate_filtration_merv13_15", bogusAdj: 1 } as never],
        });
      }),
    ).rejects.toThrow(/bogusAdj/);

    await expect(
      runWith((ctx) => {
        mechanical.ashrae901FanPower(ctx, {
          ...VAV_SPEC,
          fans: [{ name: "SF-1", role: "supply", airflow_cfm: 1000, bhp: 1, bogusFan: 1 } as never],
        });
      }),
    ).rejects.toThrow(/bogusFan/);

    expect(() =>
      mechanical.ashrae901FanPowerBlock({ ...VAV_SPEC, bogusBlock: true } as never),
    ).toThrow(/bogusBlock/);
  });

  it("places a live block via documents.placeCalcBlock using mechanical.ashrae901FanPowerBlock", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const block = mechanical.ashrae901FanPowerBlock({ ...VAV_SPEC, mark: "AHU-1" });
        const sheet = documents.sheet(ctx, { number: "M-504", name: "FAN POWER" });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(20), y: units.mm(20) }, {
          title: block.title,
          options: block.options,
        });
      },
    });
    const out = await runScript(script, { slice: sliceModel(EMPTY_MODEL, {}, [], [BLOCKS_CALC_FEATURE]), values: {}, scriptHash: "sha256:ashrae901-block" });
    expect(out.kind).toBe("edits");
  });

  it("is discoverable via searchReference for natural ASHRAE 90.1 / IECC fan power queries", () => {
    const q1 = searchReference("ASHRAE 90.1 fan power limitation pressure drop adjustment", 5).map((h) => h.name);
    expect(q1.slice(0, 3)).toContain("mechanical.ashrae901FanPower");

    const q2 = searchReference("Table 6.5.3.1-2 MERV 13 ERV BHP allowance", 5).map((h) => h.name);
    expect(q2).toContain("mechanical.ashrae901FanPower");

    const q3 = searchReference("place ASHRAE 90.1 fan power calc block on sheet", 5).map((h) => h.name);
    expect(q3.slice(0, 3)).toContain("mechanical.ashrae901FanPowerBlock");
  });
});
