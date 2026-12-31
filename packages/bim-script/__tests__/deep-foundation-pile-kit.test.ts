/**
 * @jest-environment node
 *
 * End-to-end script-kit tests for `civil.deepFoundationPile` and
 * `civil.deepFoundationPileBlock`, including Measure unit conversions,
 * live sheet block placement (`documents.placeCalcBlock`), strict option
 * rejection (`assertKnownOptions`), and running the `deep-foundation-pile`
 * example script.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { civil, defineScript, documents, runScript, sliceModel, units, type ScriptContext } from "../src";
import deepFoundationExample from "../examples/deep-foundation-pile";

installFirstPartyAddOns();

const FEATURES = Object.values(PROTOCOL_FEATURES);

const EMPTY_MODEL: ModelState = {
  modelId: "test-deep-foundation-kit",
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

describe("civil.deepFoundationPile and civil.deepFoundationPileBlock", () => {
  it("runs end-to-end via defineScript with Measure inputs (in, ft, mm, m)", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["civil.deep_foundation_pile"] },
      parameters: {},
      run(ctx) {
        const res = civil.deepFoundationPile(ctx, {
          foundationName: "DS-1 Measure Units",
          foundationType: "drilled_shaft",
          diameterOrWidth: units.in(36),
          embedment: units.ft(45),
          groundwaterDepth: units.ft(15),
          designMethod: "LRFD",
          factoredCompressionKips: 360,
          factoredUpliftKips: 120,
          layers: [
            { name: "Stiff Clay", thickness: units.ft(25), soilType: "clay", gammaPcf: 120, suPsf: 2000 },
            { name: "Dense Sand", thickness: units.ft(30), soilType: "sand", gammaPcf: 125, phiDeg: 36, n60: 35 },
          ],
        });
        if (!res.ok) throw new Error(res.reason);
        ctx.report("Shaft", Object.fromEntries(res.run.values.map((v) => [v.key, v.value])));
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "deep-foundation-kit-1",
    });
    const report = out.report?.find((r) => r.label === "Shaft")?.value as Record<string, unknown>;
    expect(report.status).toBe("pass");
    expect(report.design_compression_kips as number).toBeCloseTo(460.017, 1);
    expect(report.design_uplift_kips as number).toBeCloseTo(282.189, 1);
  });

  it("places a live civil.deep_foundation_pile calculation block via the example script and evaluates cleanly", async () => {
    const out = await runScript(deepFoundationExample, {
      slice: sliceModel(EMPTY_MODEL, deepFoundationExample.manifest.reads, [], FEATURES),
      values: { sheetNumber: "C-507" },
      scriptHash: "deep-foundation-kit-example",
    });

    const updated = applyOutput(EMPTY_MODEL, out);
    const placed = out.report?.find((r) => r.label === "Placed calculation sheet")?.value as {
      sheet: string;
      blockId: string;
      template: string;
    };
    expect(placed.sheet).toBe("C-507");
    expect(placed.template).toBe("civil.deep_foundation_pile");

    const blockEl = updated.elements[placed.blockId];
    expect(blockEl?.kind).toBe("drawing_item");
    if (blockEl?.kind !== "drawing_item" || blockEl.shape !== "field_block" || !blockEl.block?.calc) {
      throw new Error("Expected placed calc field_block drawing_item");
    }

    const tpl = calcSheetTemplate(blockEl.block.calc.template);
    expect(tpl).toBeDefined();
    const spec = tpl!.build(updated, {
      options: blockEl.block.calc.options,
    });
    if ("refused" in spec) throw new Error(spec.refused);
    const evaluated = evaluateCalcSheet({ elements: updated.elements }, spec, {
      tables: { table: () => null },
      limits: {},
    });
    if ("refused" in evaluated) throw new Error(evaluated.refused);
    const rendered = renderCalcSheet(spec, evaluated);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("DS-1");
    expect(rendered.text).toContain("460.02");
    expect(rendered.text).toContain("PASS");
  });

  it("places a driven pile group block with Converse-Labarre efficiency and Terzaghi-Peck block check", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet"], calc: ["civil.deep_foundation_pile"] },
      parameters: {},
      run(ctx) {
        const sheet = documents.sheet(ctx, { number: "C-508", name: "Driven Pile Group" });
        const block = civil.deepFoundationPileBlock({
          mark: "PG-1",
          foundationType: "driven_concrete_square",
          diameterOrWidth: units.in(14),
          embedment: units.ft(50),
          groundwaterDepth: units.ft(10),
          designMethod: "LRFD",
          factoredCompressionKips: 600,
          group: { rows: 3, cols: 3, spacingDiameters: 3 },
          layers: [
            { name: "Medium Clay", thickness: units.ft(20), soilType: "clay", gammaPcf: 115, suPsf: 1200 },
            { name: "Medium-Dense Sand", thickness: units.ft(40), soilType: "sand", gammaPcf: 122, phiDeg: 34, n60: 25 },
          ],
        });
        const blockId = documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(25) }, { options: block.options });
        ctx.report("Placed", { blockId, options: block.options });
      },
    });
    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "deep-foundation-kit-group",
    });
    const updated = applyOutput(EMPTY_MODEL, out);
    const placed = out.report?.find((r) => r.label === "Placed")?.value as {
      blockId: string;
      options: Record<string, string | number>;
    };
    expect(placed.options.group_rows).toBe(3);
    expect(placed.options.group_cols).toBe(3);
    expect(placed.options.group_spacing_diameters).toBe(3);
    const el = updated.elements[placed.blockId];
    if (el?.kind !== "drawing_item" || el.shape !== "field_block" || !el.block?.calc) throw new Error("Expected block");
    const spec = calcSheetTemplate(el.block.calc.template)!.build(updated, {
      options: el.block.calc.options,
    });
    if ("refused" in spec) throw new Error(spec.refused);
    const evaluated = evaluateCalcSheet({ elements: updated.elements }, spec, {
      tables: { table: () => null },
      limits: {},
    });
    if ("refused" in evaluated) throw new Error(evaluated.refused);
    const text = renderCalcSheet(spec, evaluated).text;
    expect(text).toContain("3x3");
    expect(text).toContain("0.727");
  });

  it("refuses unknown top-level, layer, and group options via assertKnownOptions", () => {
    const stubCtx = {
      edit: () => undefined,
      id: () => "x",
      report: () => undefined,
      calc: jest.fn(),
    } as unknown as ScriptContext;
    const valid = {
      foundationType: "drilled_shaft" as const,
      diameterOrWidth: 36,
      embedment: 45,
      factoredCompressionKips: 300,
      layers: [{ thickness: 50, soilType: "clay" as const, gammaPcf: 120, suPsf: 2000 }],
    };

    expect(() =>
      civil.deepFoundationPile(stubCtx, { ...valid, embedmnt: 40 } as never),
    ).toThrow(/"embedmnt".*"embedment"/);

    expect(() =>
      civil.deepFoundationPile(stubCtx, {
        ...valid,
        layers: [{ thickness: 50, soilType: "clay", gammaPcf: 120, suPsf: 2000, downdrg: true } as never],
      }),
    ).toThrow(/"downdrg".*"downdrag"/);

    expect(() =>
      civil.deepFoundationPile(stubCtx, {
        ...valid,
        group: { rows: 3, cols: 3, spacingDiametrs: 3 } as never,
      }),
    ).toThrow(/"spacingDiametrs".*"spacingDiameters"/);

    expect(() =>
      civil.deepFoundationPileBlock({ ...valid, mrk: "DS-1" } as never),
    ).toThrow(/"mrk".*"mark"/);
  });
});
