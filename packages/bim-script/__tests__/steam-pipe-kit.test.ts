// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * End-to-end script-kit coverage for `mechanical.steamPipeSizing` and
 * `mechanical.steamPipeSizingBlock`, including runnable example execution,
 * live `CALC_SHEET_POINT` block placement + evaluation, strict unknown-option
 * rejection, and `searchReference` discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { steamPipeSheetSpec } from "@permitzip/bim-pack-mechanical";
import { defineScript, documents, mechanical, runScript, searchReference, sliceModel, units, type ScriptContext } from "../src";
import steamPipeExample from "../examples/steam-pipe-sizing";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "steam-kit-test",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const sliceWithCalcBlocks = (reads: Parameters<typeof sliceModel>[1]) => ({
  ...sliceModel(EMPTY_MODEL, reads),
  features: [BLOCKS_CALC_FEATURE],
});

describe("mechanical.steamPipeSizing and mechanical.steamPipeSizingBlock", () => {
  it("runs the steam-pipe-sizing example end-to-end and places valid live calc sheet blocks", async () => {
    const answer = await runScript(steamPipeExample, {
      slice: sliceWithCalcBlocks(steamPipeExample.manifest.reads),
      values: { sheet: "M-504" },
      scriptHash: "sha256:steam-pipe-example",
    });
    if (answer.kind !== "edits") throw new Error(`Expected edits, got ${answer.kind}`);
    expect(answer.steps).toBeGreaterThanOrEqual(3);

    const report = (answer.report ?? []).find((r) => r.label === "Saturated steam & condensate pipe sizing (ASHRAE Ch. 22)")?.value as {
      lp_main: { passes: boolean; nominal_pipe_in: number; velocity_fpm: number; outlet_psig: number };
      hp_main_with_return: { passes: boolean; supply_pipe_in: number; return_pipe_in: number; flash_steam_pct: number };
      counterflow_riser: { passes: boolean; nominal_pipe_in: number; velocity_fpm: number };
      undersized_check: { passes: boolean; outlet_psig: number };
      reference_cases: number;
    };
    expect(report).toMatchObject({
      lp_main: { passes: true, nominal_pipe_in: 5 },
      hp_main_with_return: { passes: true, supply_pipe_in: 5, return_pipe_in: 4 },
      counterflow_riser: { passes: true, nominal_pipe_in: 2.5 },
      undersized_check: { passes: false },
      reference_cases: 5,
    });
    expect(report.hp_main_with_return.flash_steam_pct).toBeCloseTo(11.82, 1);
    expect(report.undersized_check.outlet_psig).toBeLessThan(0);

    const steps = answer.batches.flatMap((b) => b.commands);
    const addBlocks = steps.filter((c) => c.type === "add_field_block") as Array<{
      type: "add_field_block";
      block?: { calc?: { template: string; options?: Record<string, string | number | boolean> } };
    }>;
    expect(addBlocks).toHaveLength(2);
    for (const addBlock of addBlocks) {
      expect(addBlock.block?.calc?.template).toBe("mech.steam_pipe_sizing");
      const sheetSpec = steamPipeSheetSpec({ options: addBlock.block?.calc?.options });
      if ("refused" in sheetSpec) throw new Error(sheetSpec.refused);
      const ev = evaluateCalcSheet({ elements: {} }, sheetSpec, { tables: { table: () => null }, limits: {} });
      if ("refused" in ev) throw new Error(ev.refused);
      expect(renderCalcSheet(sheetSpec, ev).text).toContain("PASS");
    }
  });

  it("refuses unknown options on both steamPipeSizing and steamPipeSizingBlock", () => {
    const fakeCtx = {
      edit: () => undefined,
      id: () => "x",
      report: () => undefined,
      calc: () => ({ ok: false, reason: "unused" }),
    } as unknown as ScriptContext;
    expect(() =>
      mechanical.steamPipeSizing(fakeCtx, { inlet_psig: 15, steam_lb_hr: 1000, badField: 1 } as never),
    ).toThrow(/badField/);
    expect(() =>
      mechanical.steamPipeSizingBlock({ inlet_psig: 15, steam_lb_hr: 1000, badBlockOpt: true } as never),
    ).toThrow(/badBlockOpt/);
  });

  it("sanitizes `|` in mark/title and rejects invalid block specs cleanly", () => {
    const block = mechanical.steamPipeSizingBlock({
      inlet_psig: 50,
      steam_lb_hr: 4000,
      return_type: "pumped_condensate",
      trap_downstream_psig: 0,
      mark: "Plant | Main 1",
    });
    expect(block.template).toBe("mech.steam_pipe_sizing");
    expect(block.options.mark).toBe("Plant / Main 1");
    expect(block.title).not.toContain("|");

    expect(() => mechanical.steamPipeSizingBlock({ inlet_psig: 15 })).toThrow(/steam_lb_hr or load_mbh/);
    expect(() =>
      mechanical.steamPipeSizingBlock({ inlet_psig: 15, steam_lb_hr: 1000, load_mbh: 500 }),
    ).toThrow(/not both/);
    expect(() =>
      mechanical.steamPipeSizingBlock({ inlet_psig: 15, steam_lb_hr: 1000, nominal_pipe_in: 3.5 }),
    ).toThrow(/ASME B36.10M/);
  });

  it("places a live counterflow riser block via documents.placeCalcBlock with zero divergence", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const spec = { inlet_psig: 5, load_mbh: 150, service: "riser_counterflow" as const, equiv_length_ft: 60 };
        const res = mechanical.steamPipeSizing(ctx, spec);
        const blk = mechanical.steamPipeSizingBlock({ ...spec, mark: "Riser R-1" });
        const sh = documents.sheet(ctx, { number: "M-505", name: "Steam Riser" });
        documents.placeCalcBlock(ctx, sh, blk.template, { x: units.mm(25), y: units.mm(25) }, {
          title: blk.title,
          options: blk.options,
        });
        ctx.report("riser", { size: res.nominalPipeIn, passes: res.passes });
      },
    });
    const answer = await runScript(script, {
      slice: sliceWithCalcBlocks(script.manifest.reads),
      values: {},
      scriptHash: "sha256:steam-riser-test",
    });
    if (answer.kind !== "edits") throw new Error(`Expected edits, got ${answer.kind}`);
    expect(answer.report?.[0]?.value).toEqual({ size: 2.5, passes: true });
  });

  it("is discoverable via searchReference without regressing underlay queries", () => {
    const steamHits = searchReference("saturated steam pipe sizing condensate return", 3).map((h) => h.name);
    expect(steamHits).toContain("mechanical.steamPipeSizing");
    const underlayHits = searchReference("which PDF pages are linked", 3).map((h) => h.name);
    expect(underlayHits).toContain("documents.underlays");
  });
});
