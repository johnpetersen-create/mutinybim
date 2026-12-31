/**
 * @jest-environment node
 *
 * End-to-end script-kit tests for `mechanical.dataCenterCooling` and
 * `mechanical.dataCenterCoolingBlock`, including unit conversions (`Measure`),
 * live sheet block placement (`documents.placeCalcBlock`), side-by-side layout
 * verification on sheet M-510, and strict option rejection (`assertKnownOptions`).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, mechanical, runScript, sliceModel, units } from "../src";
import dataCenterCoolingExample from "../examples/data-center-cooling-sizing";

installFirstPartyAddOns();

const FEATURES = Object.values(PROTOCOL_FEATURES);

const EMPTY_MODEL: ModelState = {
  modelId: "dc-kit-test",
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

describe("mechanical.dataCenterCooling & mechanical.dataCenterCoolingBlock", () => {
  it("runs mech.data_center_cooling via mechanical.dataCenterCooling with Measure inputs", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["mech.data_center_cooling"] },
      parameters: {},
      run(ctx) {
        const res = mechanical.dataCenterCooling(ctx, {
          hallName: "Denver High-Altitude Hall",
          itLoadKw: 200,
          hallAreaSf: 2000,
          rackCount: 32,
          supplyAirTemp: units.of("temperature", 70, "degF"),
          supplyRhPct: 40,
          containmentType: "cold_aisle_containment",
          serverDeltaTF: 20,
          altitude: units.ft(5280),
          raisedFloor: true,
          tileOpenAreaPct: 25,
          maxTileCfm: 750,
          coolingSystemType: "crah_chw",
          unitSensibleKw: 120,
          unitAirflowCfm: 22000,
          redundancyMode: "N+1",
          chwDeltaTF: 12,
          coolingKwPerTon: 0.8,
          targetPue: 1.4,
        });
        if (!res.ok) throw new Error(res.reason);
        const byKey = Object.fromEntries(res.run.values.map((v) => [v.key, v.value]));
        ctx.report("Denver DC", byKey);
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "dc-kit-test-1",
    });
    const report = out.report?.find((r) => r.label === "Denver DC")?.value as Record<string, unknown>;
    expect(report.status).toBe("pass");
    expect(report.required_tile_count).toBe(56);
    expect(report.estimated_pue as number).toBeCloseTo(1.3381, 3);
  });

  it("rejects incomplete inputs before placing the block", () => {
    const base = { itLoadKw: 200, unitSensibleKw: 100 };
    expect(mechanical.dataCenterCoolingBlock({ ...base, silverCorrosionAngstromPerMonth: 195, copperCorrosionAngstromPerMonth: 284 }).options)
      .toMatchObject({ silver_corrosion_a_per_month: 195, copper_corrosion_a_per_month: 284 });
    expect(() => mechanical.dataCenterCoolingBlock({ ...base, fanKw: 10 })).toThrow(/pumpTowerKw/);
    expect(() => mechanical.dataCenterCoolingBlock({ ...base, lightingWPerSf: 1 })).toThrow(/hallAreaSf/);
    expect(() => mechanical.dataCenterCoolingBlock({ ...base, installedTileCount: 1 })).toThrow(/raisedFloor/);
    expect(() => mechanical.dataCenterCoolingBlock({ ...base, supplyRhPct: 0, supplyDewPoint: 40 })).toThrow(/supplyDewPoint/);
  });

  it("rejects unknown options upfront via assertKnownOptions", async () => {
    const badCalc = defineScript({
      kind: "layout",
      reads: { calc: ["mech.data_center_cooling"] },
      parameters: {},
      run(ctx) {
        mechanical.dataCenterCooling(ctx, {
          itLoadKw: 200,
          unitSensibleKw: 100,
          // @ts-expect-error unknown option should fail assertKnownOptions
          notARealOption: true,
        });
      },
    });
    await expect(
      runScript(badCalc, {
        slice: sliceModel(EMPTY_MODEL, badCalc.manifest.reads, [], FEATURES),
        values: {},
        scriptHash: "dc-kit-bad-opt",
      }),
    ).rejects.toThrow(/notARealOption/);

    expect(() =>
      mechanical.dataCenterCoolingBlock({
        itLoadKw: 200,
        unitSensibleKw: 100,
        // @ts-expect-error unknown option should fail assertKnownOptions
        notARealOption: true,
      }),
    ).toThrow(/notARealOption/);
  });

  it("places DH-1 and DH-2 live blocks side-by-side on M-510 with zero overlaps or out-of-bounds", async () => {
    const out = await runScript(dataCenterCoolingExample, {
      slice: sliceModel(EMPTY_MODEL, dataCenterCoolingExample.manifest.reads, [], FEATURES),
      values: { sheet: "M-510" },
      scriptHash: "dc-kit-example-m510",
    });

    const summary = out.report?.find((r) => r.label === "Data center cooling sizing summary")?.value as {
      dh1: { status: string; estimatedPue: number };
      dh2: { status: string; estimatedPue: number };
    };
    expect(summary.dh1.status).toBe("pass");
    expect(summary.dh1.estimatedPue).toBeCloseTo(1.3511, 3);
    expect(summary.dh2.status).toBe("pass");
    expect(summary.dh2.estimatedPue).toBeCloseTo(1.2648, 3);

    const next = applyOutput(EMPTY_MODEL, out);
    const inspectScript = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "viewport", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const layout = documents.inspectSheetLayout(ctx, "M-510");
        ctx.report("Sheet layout", {
          items: layout.items.length,
          overlaps: layout.overlaps.length,
          outOfBounds: layout.outOfBounds.length,
        });
      },
    });
    const inspectOut = await runScript(inspectScript, {
      slice: sliceModel(next, inspectScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "dc-kit-inspect-m510",
    });
    const layoutReport = inspectOut.report?.find((r) => r.label === "Sheet layout")?.value as {
      items: number;
      overlaps: number;
      outOfBounds: number;
    };
    expect(layoutReport.items).toBe(2);
    expect(layoutReport.overlaps).toBe(0);
    expect(layoutReport.outOfBounds).toBe(0);

    const tpl = calcSheetTemplate("mech.data_center_cooling");
    expect(tpl).toBeDefined();
    const sheetBlocks = Object.values(next.elements).filter(
      (e) => e.kind === "drawing_item" && e.shape === "field_block" && Boolean(e.block?.calc),
    );
    expect(sheetBlocks).toHaveLength(2);
    for (const blk of sheetBlocks) {
      if (blk.kind !== "drawing_item" || blk.shape !== "field_block" || !blk.block?.calc) continue;
      const built = tpl!.build(next, { options: blk.block.calc.options });
      expect("refused" in built).toBe(false);
      if ("refused" in built) continue;
      const ev = evaluateCalcSheet({ elements: next.elements }, built, {
        tables: { table: () => null },
        limits: {},
      });
      expect("refused" in ev).toBe(false);
      if ("refused" in ev) continue;
      const rendered = renderCalcSheet(built, ev);
      expect(rendered.unresolved).toEqual([]);
      expect(rendered.text).toContain("Estimated design PUE");
    }
  });
});
