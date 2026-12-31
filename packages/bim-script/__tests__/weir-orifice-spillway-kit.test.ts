// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * End-to-end script-kit tests for `civil.weirOrificeSpillway`,
 * `civil.weirOrificeSpillwayBlock`, and the `civil-weir-orifice-spillway`
 * example script: `Measure` conversions (ft/in/m), live sheet block placement
 * (`documents.placeCalcBlock`), zero-overlap sheet layout inspection, and
 * strict option rejection (`assertKnownOptions` on top-level and `stages[i]`).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import exampleScript from "../examples/civil-weir-orifice-spillway";
import { civil, defineScript, documents, runScript, sliceModel, units } from "../src";

installFirstPartyAddOns();

const FEATURES = Object.values(PROTOCOL_FEATURES);

const EMPTY_MODEL: ModelState = {
  modelId: "test-weir-orifice-kit",
  revision: 0 as ModelState["revision"],
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

function applyOutput(base: ModelState, output: Awaited<ReturnType<typeof runScript>>): ModelState {
  if (output.kind !== "edits") throw new Error(`Expected edits output, got ${output.kind}`);
  const featureSet = new Set<string>(FEATURES);
  let cur = base;
  for (const batch of output.batches) {
    const res = withUpgradePolicy((f) => featureSet.has(f), () => executeCommand(cur, batch as Command));
    if (!res.ok) throw new Error(`Batch command failed: ${res.error.message}`);
    cur = res.model;
  }
  return cur;
}

describe("civil.weirOrificeSpillway and civil.weirOrificeSpillwayBlock", () => {
  it("runs end-to-end via defineScript with Measure inputs (ft, in) and bare ft numbers", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["civil.weir_orifice_spillway"] },
      parameters: {},
      run(ctx) {
        const res = civil.weirOrificeSpillway(ctx, {
          structureName: "Detention Basin Multi-Stage Riser",
          designInflowCfs: 45,
          topOfDamEl: units.ft(106),
          minFreeboard: units.in(12), // 1.0 ft
          ratingSteps: 8,
          stages: [
            { id: "low-orifice", type: "orifice_circular", invertEl: 100, diameter: units.in(12), cd: 0.6 },
            { id: "main-weir", type: "sharp_crested_rect", invertEl: units.ft(103), crestLength: units.ft(8), cw: 3.33, nContractions: 2 },
          ],
        });
        if (!res.ok) throw new Error(res.reason);
        const byKey = Object.fromEntries(res.run.values.map((v) => [v.key, v.value]));
        ctx.report("Riser", byKey);
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "weir-orifice-kit-test-1",
    });
    const report = out.report?.find((r) => r.label === "Riser")?.value as Record<string, unknown>;
    expect(report.status).toBe("pass");
    expect(report.design_wse_ft as number).toBeCloseTo(104.287, 2);
    expect(report.provided_freeboard_ft as number).toBeCloseTo(1.713, 2);
    expect(report.max_capacity_cfs as number).toBeCloseTo(79.601, 1);
    expect(report.controlling_regime).toBe("weir_controlled");
  });

  it("places a live civil.weir_orifice_spillway calculation block on C-508 and passes sheet layout inspection", async () => {
    const out = await runScript(exampleScript, {
      slice: sliceModel(EMPTY_MODEL, exampleScript.manifest.reads, [], FEATURES),
      values: { sheet: "C-508" },
      scriptHash: "weir-orifice-kit-example",
    });
    const updated = applyOutput(EMPTY_MODEL, out);
    const summary = out.report?.find((r) => r.label === "Spillway rating summary")?.value as {
      sheet: string;
      block: string;
      riserOk: boolean;
      riserValues: Record<string, unknown>;
      submergedOk: boolean;
      submergedValues: Record<string, unknown>;
    };
    expect(summary.riserOk).toBe(true);
    expect(summary.riserValues.status).toBe("pass");
    expect(summary.submergedOk).toBe(true);
    expect(summary.submergedValues.status).toBe("fail");
    expect(summary.submergedValues.controlling_regime).toBe("submerged");

    const blockEl = updated.elements[summary.block];
    expect(blockEl?.kind).toBe("drawing_item");
    if (blockEl?.kind !== "drawing_item" || blockEl.shape !== "field_block" || !blockEl.block?.calc) {
      throw new Error("Expected placed calc field_block drawing_item");
    }
    const tpl = calcSheetTemplate(blockEl.block.calc.template);
    expect(tpl?.discipline).toBe("civil");
    const spec = tpl!.build(updated, { options: blockEl.block.calc.options });
    if ("refused" in spec) throw new Error(spec.refused);
    const evalResult = evaluateCalcSheet({ elements: updated.elements }, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in evalResult) throw new Error(evalResult.refused);
    const rendered = renderCalcSheet(spec, evalResult);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("WEIR, ORIFICE & SPILLWAY RATING CURVE");
    expect(rendered.text).toContain("OS-1");
    expect(rendered.text).toContain("PASS");

    // Inspect sheet layout on the updated model: zero overlaps, zero out-of-bounds
    const inspectScript = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "viewport", "drawing_item"] },
      parameters: {},
      run(ctx) {
        ctx.report("layout", documents.inspectSheetLayout(ctx, "C-508"));
      },
    });
    const inspOut = await runScript(inspectScript, {
      slice: sliceModel(updated, inspectScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "weir-orifice-kit-inspect",
    });
    const layout = inspOut.report?.find((r) => r.label === "layout")?.value as {
      overlaps: readonly unknown[];
      outOfBounds: readonly unknown[];
    };
    expect(layout.overlaps).toEqual([]);
    expect(layout.outOfBounds).toEqual([]);
  });

  it("refuses unknown options on top-level spec, block spec, and nested stages[i] via assertKnownOptions", async () => {
    const baseStage = { id: "w1", type: "v_notch" as const, invertEl: 100 };
    expect(() =>
      civil.weirOrificeSpillwayBlock({
        designInflowCfs: 5,
        topOfDamEl: 105,
        stages: [baseStage],
        bogusTopLevel: true,
      } as never),
    ).toThrow(/bogusTopLevel/);

    expect(() =>
      civil.weirOrificeSpillwayBlock({
        designInflowCfs: 5,
        topOfDamEl: 105,
        stages: [{ ...baseStage, bogusStageKey: 123 } as never],
      }),
    ).toThrow(/bogusStageKey/);

    const badScript = defineScript({
      kind: "layout",
      reads: { calc: ["civil.weir_orifice_spillway"] },
      parameters: {},
      run(ctx) {
        civil.weirOrificeSpillway(ctx, {
          designInflowCfs: 5,
          topOfDamEl: 105,
          stages: [{ ...baseStage, typoField: 1 } as never],
        });
      },
    });
    await expect(
      runScript(badScript, {
        slice: sliceModel(EMPTY_MODEL, badScript.manifest.reads, [], FEATURES),
        values: {},
        scriptHash: "weir-orifice-kit-bad-opt",
      }),
    ).rejects.toThrow(/typoField/);
  });
});
