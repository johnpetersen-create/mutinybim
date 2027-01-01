// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit tests for `plumbing.expansionTankSizing`, `plumbing.expansionTankSizingBlock`,
 * search discovery, fail-closed option checking, and live sheet block placement.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import {
  defineScript,
  documents,
  plumbing,
  runScript,
  searchReference,
  sliceModel,
  units,
  type ExpansionTankSizingSpec,
} from "../src";
import expansionTankSizingExample from "../examples/expansion-tank-sizing";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "synthetic-exp-tank",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const sliceWithCalcBlocks = (reads: Parameters<typeof sliceModel>[1]) => ({
  ...sliceModel(EMPTY_MODEL, reads),
  features: [BLOCKS_CALC_FEATURE],
});

describe("plumbing.expansionTankSizing script kit", () => {
  it("is discoverable via natural search queries without breaking unrelated queries", () => {
    for (const q of [
      "size a thermal expansion tank",
      "hydronic glycol expansion tank sizing",
      "plumbing.expansion_tank_sizing",
      "IPC 607.3 expansion tank",
    ]) {
      const hits = searchReference(q, 5).map((h) => h.name);
      expect(hits).toEqual(expect.arrayContaining(["plumbing.expansionTankSizing"]));
    }
    const underlayHits = searchReference("which PDF pages are linked", 3).map((h) => h.name);
    expect(underlayHits).toContain("documents.underlays");
  });

  it("runs potable DHW and hydronic glycol sizing and places live sheet blocks identically to CALC_POINT", async () => {
    const answer = await runScript(expansionTankSizingExample, {
      slice: sliceWithCalcBlocks(expansionTankSizingExample.manifest.reads),
      values: { sheet: "P-168" },
      scriptHash: "sha256:expansion-tank-sizing-example",
    });
    if (answer.kind !== "edits") throw new Error(`Expected edits, got ${answer.kind}`);

    const reports = Object.fromEntries((answer.report ?? []).map((r) => [r.label, r.value as Record<string, unknown>]));
    expect(reports["Potable DHW expansion tank (ET-DHW-1)"]).toMatchObject({
      systemVolumeGal: 110,
      reliefValveStatus: "ok",
      passes: true,
    });
    expect(reports["Chilled-water 30% PG expansion tank (ET-CHW-1)"]).toMatchObject({
      systemVolumeGal: 800,
      reliefValveStatus: "ok",
      passes: true,
    });

    const steps = answer.batches.flatMap((b) => b.commands);
    const calcBlocks = steps.filter(
      (c) =>
        c.type === "add_field_block" &&
        (c as { block?: { calc?: { template?: string } } }).block?.calc?.template === "plumbing.expansion_tank_sizing",
    );
    expect(calcBlocks).toHaveLength(2);

    const dhwBlock = plumbing.expansionTankSizingBlock({
      system_mode: "potable_dhw",
      heater_volume_gal: 100,
      piping_volume_gal: 10,
      t_min_f: 50,
      t_max_f: 140,
      p_fill_psig: 60,
      p_max_psig: 135,
      relief_valve_psig: 150,
      selected_tank_gal: 5,
      mark: "ET-DHW-1",
    });
    expect(dhwBlock.template).toBe("plumbing.expansion_tank_sizing");
    expect(dhwBlock.options.mark).toBe("ET-DHW-1");
  });

  it("refuses unknown options on expansionTankSizing and expansionTankSizingBlock", async () => {
    const badSizing = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        plumbing.expansionTankSizing(ctx, {
          system_mode: "potable_dhw",
          system_volume_gal: 100,
          t_min_f: 50,
          t_max_f: 140,
          p_fill_psig: 60,
          p_max_psig: 135,
          bogusKey: 1,
        } as unknown as ExpansionTankSizingSpec);
      },
    });
    await expect(
      runScript(badSizing, {
        slice: sliceWithCalcBlocks(badSizing.manifest.reads),
        values: {},
        scriptHash: "sha256:bad-opt",
      }),
    ).rejects.toThrow(/bogusKey/);

    expect(() =>
      plumbing.expansionTankSizingBlock({
        system_mode: "potable_dhw",
        system_volume_gal: 100,
        t_min_f: 50,
        t_max_f: 140,
        p_fill_psig: 60,
        p_max_psig: 135,
        bogusKey: 1,
      } as unknown as ExpansionTankSizingSpec),
    ).toThrow(/bogusKey/);
  });

  it("places a live block via documents.placeCalcBlock cleanly", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const sheet = documents.sheet(ctx, { number: "P-901", name: "EXPANSION" });
        const b = plumbing.expansionTankSizingBlock({
          system_mode: "hydronic_closed",
          system_volume_gal: 1500,
          t_min_f: 50,
          t_max_f: 200,
          pipe_material: "steel",
          p_fill_psig: 12,
          p_max_psig: 27,
          relief_valve_psig: 30,
          selected_tank_gal: 150,
          mark: "ET-HHW-1",
        });
        documents.placeCalcBlock(ctx, sheet, b.template, { x: units.mm(20), y: units.mm(20) }, {
          title: b.title,
          options: b.options,
        });
      },
    });
    const answer = await runScript(script, {
      slice: sliceWithCalcBlocks(script.manifest.reads),
      values: {},
      scriptHash: "sha256:place-block",
    });
    expect(answer.kind).toBe("edits");
  });
});
