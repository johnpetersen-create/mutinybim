// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit coverage for `civil.culvertHydraulics` and
 * `civil.placeCulvertHydraulics`, including runnable `civil-culvert-hydraulics`
 * example execution, live `CALC_SHEET_POINT` block evaluation, strict
 * unknown-option rejection, and `searchReference` discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { culvertHydraulicsSheetSpec } from "@permitzip/bim-pack-civil";
import { civil, defineScript, documents, runScript, searchReference, sliceModel, units } from "../src";
import culvertExample from "../examples/civil-culvert-hydraulics";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "culvert-kit",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const sliceWithCalcBlocks = (reads: Parameters<typeof sliceModel>[1]) => ({
  ...sliceModel(EMPTY_MODEL, reads),
  features: [BLOCKS_CALC_FEATURE],
});

describe("civil.culvertHydraulics and civil.placeCulvertHydraulics", () => {
  it("runs the civil-culvert-hydraulics example end-to-end and evaluates its live sheet blocks", async () => {
    const answer = await runScript(culvertExample, {
      slice: sliceWithCalcBlocks(culvertExample.manifest.reads),
      values: {},
      scriptHash: "sha256:culvert-hydraulics-example",
    });
    if (answer.kind !== "edits") throw new Error(`Expected edits, got ${answer.kind}`);

    const steps = answer.batches.flatMap((b) => b.commands);
    const addBlocks = steps.filter((c) => c.type === "add_field_block") as Array<{
      type: "add_field_block";
      block?: { calc?: { template: string; options?: Record<string, string | number | boolean> } };
    }>;
    expect(addBlocks).toHaveLength(2);

    for (const addBlock of addBlocks) {
      expect(addBlock.block?.calc?.template).toBe("civil.culvert_hydraulics");
      const sheetSpec = culvertHydraulicsSheetSpec({ options: addBlock.block?.calc?.options });
      if ("refused" in sheetSpec) throw new Error(sheetSpec.refused);
      const ev = evaluateCalcSheet({ elements: {} }, sheetSpec, { tables: { table: () => null }, limits: {} });
      if ("refused" in ev) throw new Error(ev.refused);
      expect(ev.missing).toEqual([]);
      expect(renderCalcSheet(sheetSpec, ev).text).toContain("PASS");
    }
  });

  it("refuses unknown options on both civil.culvertHydraulics and civil.placeCulvertHydraulics", async () => {
    const badCalc = defineScript({
      kind: "layout",
      reads: { calc: ["civil.culvert_hydraulics"] },
      parameters: {},
      run(ctx) {
        civil.culvertHydraulics(ctx, {
          shape: "circular",
          diameter: units.in(36),
          entranceType: "concrete_square_edge_headwall",
          flowCfs: 35,
          length: units.ft(80),
          inletInvert: units.ft(100),
          outletInvert: units.ft(98.4),
          roadwayCrestElev: units.ft(106),
          bogusFlag: true,
        } as never);
      },
    });
    await expect(
      runScript(badCalc, { slice: sliceModel(EMPTY_MODEL, badCalc.manifest.reads), values: {}, scriptHash: "sha256:bad-culv" }),
    ).rejects.toThrow(/bogusFlag/);

    const badBlock = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet"] },
      parameters: {},
      run(ctx) {
        const sheet = documents.sheet(ctx, { number: "C-502", name: "BAD", discipline: "civil" });
        civil.placeCulvertHydraulics(
          ctx,
          sheet,
          { x: units.mm(25), y: units.mm(40) },
          {
            shape: "circular",
            diameter: 36,
            entranceType: "concrete_square_edge_headwall",
            flowCfs: 35,
            length: 80,
            inletInvert: 100,
            outletInvert: 98.4,
            roadwayCrestElev: 106,
          },
          { wrongOption: "x" } as never,
        );
      },
    });
    await expect(
      runScript(badBlock, { slice: sliceWithCalcBlocks(badBlock.manifest.reads), values: {}, scriptHash: "sha256:bad-culv-block" }),
    ).rejects.toThrow(/wrongOption/);
  });

  it("is discoverable via searchReference for FHWA HDS-5 culvert queries without displacing documents.underlays", () => {
    const culvertHits = searchReference("FHWA HDS-5 culvert headwater inlet outlet control", 5).map((h) => h.name);
    expect(culvertHits).toContain("civil.culvertHydraulics");
    const pdfHits = searchReference("which PDF pages are linked", 3).map((h) => h.name);
    expect(pdfHits).toContain("documents.underlays");
  });
});
