// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { bioretentionBasinSheetSpec } from "@permitzip/bim-pack-civil";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import bioretentionExample from "../examples/bioretention-basin-sizing";
import { checkScriptOutput, civil, defineScript, documents, kitExample, runScript, searchReference, sliceModel } from "../src";

installFirstPartyAddOns();

const EMPTY: ModelState = {
  modelId: "bioretention-basin-kit-test",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const FEATURES = [...new Set([BLOCKS_CALC_FEATURE, ...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

describe("civil.bioretentionBasin & civil.bioretentionBasinBlock kit helpers", () => {
  it("runs the bioretention-basin-sizing example and places two side-by-side live blocks with zero overlaps", async () => {
    const out = await runScript(bioretentionExample, {
      slice: sliceModel(EMPTY, bioretentionExample.manifest.reads, [], FEATURES),
      values: { sheet: "C-501" },
      scriptHash: "sha256:bioretention-basin-sizing-example",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;

    let state: ModelState | null = null;
    const check = checkScriptOutput(EMPTY, out, {
      features: FEATURES,
      pictures: false,
      onAfterEdits: (after) => {
        state = after;
      },
    });
    expect(check.ok).toBe(true);
    expect(state).not.toBeNull();
    if (!state) return;

    const summary = (out.report ?? []).find((r) => r.label === "Stormwater bioretention basin summary")?.value as Record<string, unknown>;
    expect(summary).toBeDefined();
    expect(summary.reference_cases).toBe(4);
    expect(summary.bio1_full_infiltration).toMatchObject({ status: "PASS" });
    expect(summary.bio2_urban_planter).toMatchObject({ status: "PASS" });
    expect(summary.clay_no_underdrain).toMatchObject({ status: "FAIL", underdrain_required: true });
    expect(summary.high_water_table_edge).toMatchObject({ status: "FAIL", failed_checks: ["groundwater_separation"] });

    const finalState: ModelState = state;
    const sheets = Object.values(finalState.elements).filter((e) => e.kind === "sheet");
    expect(sheets).toHaveLength(1);
    const sheetId = sheets[0]!.id;
    const layoutCheck = defineScript({
      kind: "check",
      reads: { kinds: ["sheet", "viewport", "drawing_item"] },
      parameters: {},
      run(ctx) {
        ctx.report("layout", documents.inspectSheetLayout(ctx, sheetId));
      },
    });
    const layoutRun = await runScript(layoutCheck, {
      slice: sliceModel(finalState, layoutCheck.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:bioretention-layout-check",
    });
    expect(layoutRun.kind).toBe("edits");
    if (layoutRun.kind !== "edits") return;
    const layout = (layoutRun.report ?? []).find((r) => r.label === "layout")?.value as {
      items: readonly unknown[];
      overlaps: readonly unknown[];
      outOfBounds: readonly unknown[];
    };
    expect(layout.items.length).toBeGreaterThanOrEqual(2);
    expect(layout.overlaps).toEqual([]);
    expect(layout.outOfBounds).toEqual([]);

    const steps = out.batches.flatMap((b) => b.commands);
    const calcBlocks = steps.filter((c) => c.type === "add_field_block") as {
      type: "add_field_block";
      block?: { calc?: { template: string; options?: Record<string, string | number | boolean> } };
    }[];
    expect(calcBlocks).toHaveLength(2);
    for (const blk of calcBlocks) {
      expect(blk.block?.calc?.template).toBe("civil.bioretention_basin");
      const spec = bioretentionBasinSheetSpec({ options: blk.block?.calc?.options });
      if ("refused" in spec) throw new Error(spec.refused);
      const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
      if ("refused" in ev) throw new Error(ev.refused);
      const rendered = renderCalcSheet(spec, ev);
      expect(rendered.text).toContain("PASS");
      expect(rendered.text).not.toMatch(/\{[a-zA-Z0-9_]+\}/);
    }
  });

  it("refuses unknown options immediately on both civil.bioretentionBasin and civil.bioretentionBasinBlock", async () => {
    const badCheck = defineScript({
      kind: "check",
      reads: {},
      parameters: {},
      run(ctx) {
        civil.bioretentionBasin(ctx, {
          subsoil_infiltration_in_per_hr: 2.0,
          required_wqv_ft3: 1000,
          typoOptionName: 1,
        } as never);
      },
    });
    await expect(
      runScript(badCheck, {
        slice: sliceModel(EMPTY, badCheck.manifest.reads, [], FEATURES),
        values: {},
        scriptHash: "sha256:bad-bioret-check",
      }),
    ).rejects.toThrow(/typoOptionName/);

    expect(() =>
      civil.bioretentionBasinBlock({
        subsoil_infiltration_in_per_hr: 2.0,
        required_wqv_ft3: 1000,
        typoBlockOpt: 1,
      } as never),
    ).toThrow(/typoBlockOpt/);
  });

  it("discovers civil.bioretentionBasin #1 for bioretention, rain garden, WQv, and Darcy queries", () => {
    for (const q of [
      "bioretention basin sizing",
      "rain garden water quality volume WQv",
      "darcy filter exfiltration draindown",
    ]) {
      const hits = searchReference(q, 5);
      expect(hits[0]?.name).toBe("civil.bioretentionBasin");
    }
    expect(kitExample("bioretention-basin-sizing")?.name).toBe("bioretention-basin-sizing");
  });
});
