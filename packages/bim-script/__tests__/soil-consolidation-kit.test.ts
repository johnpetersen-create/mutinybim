// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit tests for `civil.soilConsolidation` and `civil.soilConsolidationBlock`,
 * verifying pack decoupling, unknown-option refusals, runnable example execution,
 * live sheet block placement, zero overlap / out-of-bounds layout, and discovery.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import soilConsolidationExample from "../examples/soil-consolidation-settlement";
import { checkScriptOutput, civil, defineScript, documents, runScript, searchReference, sliceModel, units } from "../src";

installFirstPartyAddOns();

const EMPTY: ModelState = {
  modelId: "soil-consolidation-kit-test",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const FEATURES = [...new Set([BLOCKS_CALC_FEATURE, ...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

describe("civil.soilConsolidation & civil.soilConsolidationBlock script kit", () => {
  it("keeps kit-soil-consolidation.ts strictly free of direct @permitzip/bim-pack-civil imports", () => {
    const src = readFileSync(join(__dirname, "../src/kit-soil-consolidation.ts"), "utf8");
    expect(src).not.toMatch(/from\s+["']@permitzip\/bim-pack-civil/);
    expect(src).not.toMatch(/require\(["']@permitzip\/bim-pack-civil/);
  });

  it("runs the soil-consolidation-settlement example cleanly and produces valid side-by-side blocks with zero overlaps", async () => {
    const out = await runScript(soilConsolidationExample, {
      slice: sliceModel(EMPTY, soilConsolidationExample.manifest.reads, [], FEATURES),
      values: { sheet: "C-520" },
      scriptHash: "sha256:soil-consolidation-example",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;

    const check = checkScriptOutput(EMPTY, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);

    const summary = (out.report ?? []).find((r) => r.label === "Soil consolidation settlement summary")?.value as Record<string, unknown>;
    expect(summary).toBeDefined();
    expect(summary.reference_cases).toBe(4);
    expect(summary.b1_soft_clay).toMatchObject({ regime: "normally_consolidated", status: "PASS" });
    expect(summary.b2_stiff_oc_clay).toMatchObject({ regime: "overconsolidated_elastic", ocr: 3, status: "PASS" });
    expect(summary.b3_yielding_surcharge).toMatchObject({ regime: "overconsolidated_yielding", surcharge_recommended: true, status: "FAIL" });
    expect(summary.b4_organic_creep).toMatchObject({ status: "PASS" });

    // Apply all emitted steps and verify sheet layout has zero overlaps and zero out-of-bounds
    let committed = EMPTY;
    for (const step of out.batches.flatMap((b) => b.commands)) {
      const applied = withUpgradePolicy(() => true, () => executeCommand(committed, step));
      expect(applied.ok).toBe(true);
      if (applied.ok) committed = applied.model;
    }

    const inspectScript = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item", "viewport", "view"] },
      parameters: {},
      run(ctx) {
        ctx.report("layout", documents.inspectSheetLayout(ctx, "C-520"));
      },
    });
    const inspected = await runScript(inspectScript, {
      slice: sliceModel(committed, inspectScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:soil-consolidation-inspect",
    });
    expect(inspected.kind).toBe("edits");
    if (inspected.kind !== "edits") return;
    const layout = (inspected.report ?? []).find((r) => r.label === "layout")?.value as {
      items: readonly unknown[];
      overlaps: readonly unknown[];
      outOfBounds: readonly unknown[];
    };
    expect(layout.items.length).toBe(2);
    expect(layout.overlaps).toEqual([]);
    expect(layout.outOfBounds).toEqual([]);
  });

  it("refuses unknown options immediately in civil.soilConsolidation and civil.soilConsolidationBlock", async () => {
    const badCalc = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        civil.soilConsolidation(ctx, {
          layer_thickness_ft: 10,
          initial_void_ratio: 1.0,
          compression_index_cc: 0.3,
          initial_effective_stress_psf: 1000,
          delta_stress_psf: 500,
          cv_ft2_per_day: 0.1,
          unknown_flag: true,
        } as never);
      },
    });
    await expect(
      runScript(badCalc, {
        slice: sliceModel(EMPTY, badCalc.manifest.reads, [], FEATURES),
        values: {},
        scriptHash: "sha256:bad-calc",
      }),
    ).rejects.toThrow(/unknown_flag/);

    const badBlock = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        civil.soilConsolidationBlock(ctx, {
          sheet: "C-520",
          at: { x: units.mm(20), y: units.mm(20) },
          inputs: {
            layer_thickness_ft: 10,
            initial_void_ratio: 1.0,
            compression_index_cc: 0.3,
            initial_effective_stress_psf: 1000,
            delta_stress_psf: 500,
            cv_ft2_per_day: 0.1,
          },
          extra_bogus: 123,
        } as never);
      },
    });
    await expect(
      runScript(badBlock, {
        slice: sliceModel(EMPTY, badBlock.manifest.reads, [], FEATURES),
        values: {},
        scriptHash: "sha256:bad-block",
      }),
    ).rejects.toThrow(/extra_bogus/);
  });

  it("discovers civil.soilConsolidation #1 on natural geotechnical consolidation queries", () => {
    for (const query of [
      "Terzaghi 1D soil consolidation settlement",
      "clay consolidation settlement time rate t90",
      "overconsolidation ratio OCR preconsolidation settlement",
      "secondary compression creep settlement clay",
    ]) {
      const hits = searchReference(query);
      expect(hits[0]?.name).toBe("civil.soilConsolidation");
    }
  });
});
