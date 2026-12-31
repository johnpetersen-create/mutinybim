/**
 * @jest-environment node
 *
 * End-to-end script-kit tests for `mechanical.condensationRisk` and
 * `mechanical.condensationRiskBlock`, including unit conversions (`Measure`),
 * live sheet block placement (`documents.placeCalcBlock`), and strict option
 * rejection (`assertKnownOptions`).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, mechanical, runScript, sliceModel, units } from "../src";

installFirstPartyAddOns();

const FEATURES = Object.values(PROTOCOL_FEATURES);

const EMPTY_MODEL: ModelState = {
  modelId: "test-condensation-kit",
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

describe("mechanical.condensationRisk and mechanical.condensationRiskBlock", () => {
  it("runs end-to-end via defineScript with Measure inputs (degF, in) and SI numbers", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["mech.condensation_risk"] },
      parameters: {},
      run(ctx) {
        const res = mechanical.condensationRisk(ctx, {
          assemblyName: "Cold-climate wall (Measure units)",
          interiorTemp: units.of("temperature", 68, "degF"), // 20 °C
          interiorRhPct: 50,
          exteriorTemp: units.of("temperature", 14, "degF"), // -10 °C
          exteriorRhPct: 80,
          condensationDurationHours: 1440,
          layers: [
            { name: "Gypsum board", thickness: units.mm(12.5), thermalConductivityWMK: 0.25, mu: 8, source: "ISO 10456 Table 3" },
            { name: "Mineral wool", thickness: units.mm(140), thermalConductivityWMK: 0.035, mu: 1, source: "ISO 10456 Table 4" },
            { name: "OSB sheathing", thickness: units.mm(12), thermalConductivityWMK: 0.13, mu: 50, source: "ISO 10456 Table 3" },
          ],
        });
        if (!res.ok) throw new Error(res.reason);
        const byKey = Object.fromEntries(res.run.values.map((v) => [v.key, v.value]));
        ctx.report("Glaser", byKey);
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "condensation-kit-test-1",
    });
    const report = out.report?.find((r) => r.label === "Glaser")?.value as Record<string, unknown>;
    expect(report.status).toBe("condensation_risk");
    expect(report.interstitial_condensation).toBe(true);
    expect(report.condensation_plane_count).toBe(1);
    expect(report.total_condensation_rate_g_m2_day as number).toBeCloseTo(61.764, 1);
    expect(report.accumulated_moisture_g_m2 as number).toBeCloseTo(3705.9, 0);
  });

  it("places a live mech.condensation_risk calculation block on a sheet that evaluates cleanly", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet"], calc: ["mech.condensation_risk"] },
      parameters: {},
      run(ctx) {
        const sheet = documents.sheet(ctx, { number: "M-303", name: "Envelope Condensation" });
        const block = mechanical.condensationRiskBlock({
          mark: "W-1",
          assemblyName: "Insulated wall with PE vapor retarder",
          interiorTemp: 20,
          interiorRhPct: 50,
          exteriorTemp: -10,
          exteriorRhPct: 80,
          condensationDurationHours: 1440,
          layers: [
            { name: "Gypsum board", thickness: units.mm(12.5), thermalConductivityWMK: 0.25, mu: 8, source: "ISO 10456 Table 3" },
            { name: "PE vapor retarder", thickness: units.mm(0.2), thermalConductivityWMK: 0.33, sdM: 50, source: "ISO 10456 Table 3" },
            { name: "Mineral wool", thickness: units.mm(140), thermalConductivityWMK: 0.035, mu: 1, source: "ISO 10456 Table 4" },
            { name: "OSB sheathing", thickness: units.mm(12), thermalConductivityWMK: 0.13, mu: 50, source: "ISO 10456 Table 3" },
          ],
        });
        const blockId = documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(25) }, { options: block.options });
        ctx.report("Placed", { sheet, blockId, template: block.template });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "condensation-kit-test-2",
    });

    const updated = applyOutput(EMPTY_MODEL, out);
    const placed = out.report?.find((r) => r.label === "Placed")?.value as { blockId: string; template: string };
    expect(placed.template).toBe("mech.condensation_risk");

    const blockEl = updated.elements[placed.blockId];
    expect(blockEl?.kind).toBe("drawing_item");
    if (blockEl?.kind !== "drawing_item" || blockEl.shape !== "field_block" || !blockEl.block?.calc) {
      throw new Error("Expected placed calc field_block drawing_item");
    }

    const template = calcSheetTemplate(blockEl.block.calc.template);
    expect(template).not.toBeNull();
    const spec = template!.build(updated, { options: blockEl.block.calc.options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;

    const ev = evaluateCalcSheet({ elements: updated.elements }, spec, { tables: { table: () => null }, limits: {} });
    expect("refused" in ev).toBe(false);
    if ("refused" in ev) return;
    const rendered = renderCalcSheet(spec, ev);
    expect(rendered.unresolved).toEqual([]);
    expect(ev.values.cond_rate).toBe(0);
    expect(rendered.text).toContain("PASS");
    expect(rendered.text).toContain("PE vapor retarder");
  });

  it("rejects unknown options and invalid block inputs upfront", () => {
    const fakeCtx = {
      edit: () => undefined,
      id: () => "x",
      report: () => undefined,
      calc: jest.fn(),
    } as unknown as Parameters<typeof mechanical.condensationRisk>[0];

    expect(() =>
      mechanical.condensationRisk(fakeCtx, {
        interiorTemp: 20,
        interiorRhPct: 50,
        exteriorTemp: -10,
        exteriorRhPct: 80,
        layers: [{ name: "Gyp", thickness: 12.5, thermalConductivityWMK: 0.25, mu: 8 }],
        badOption: true,
      } as never),
    ).toThrow(/badOption/);
    expect(fakeCtx.calc).not.toHaveBeenCalled();

    expect(() =>
      mechanical.condensationRisk(fakeCtx, {
        interiorTemp: 20,
        interiorRhPct: 50,
        exteriorTemp: -10,
        exteriorRhPct: 80,
        layers: [{ name: "Gyp", thickness: 12.5, thermalConductivityWMK: 0.25, mu: 8, typoField: 1 } as never],
      }),
    ).toThrow(/typoField/);

    expect(() =>
      mechanical.condensationRiskBlock({
        interiorTemp: 20,
        interiorRhPct: 105,
        exteriorTemp: -10,
        exteriorRhPct: 80,
        layers: [{ name: "Gyp", thickness: 12.5, thermalConductivityWMK: 0.25, mu: 8 }],
      }),
    ).toThrow(/interiorRhPct/);

    expect(() =>
      mechanical.condensationRiskBlock({
        interiorTemp: 20,
        interiorRhPct: 50,
        exteriorTemp: -10,
        exteriorRhPct: 80,
        layers: [],
      }),
    ).toThrow(/layers/);

    expect(() =>
      mechanical.condensationRiskBlock({
        interiorTemp: 20,
        interiorRhPct: 50,
        exteriorTemp: -10,
        exteriorRhPct: 80,
        layers: [{ name: "Open", thickness: 50, rValueM2KW: 0.5, sdM: 0 }],
      }),
    ).toThrow(/Sd/);

    expect(() =>
      mechanical.condensationRiskBlock({
        interiorTemp: 20,
        interiorRhPct: 50,
        exteriorTemp: -10,
        exteriorRhPct: 80,
        layers: [{ name: "Gyp", thickness: 12.5, thermalConductivityWMK: 0.25, mu: 8 }],
        unknownBlockKey: 42,
      } as never),
    ).toThrow(/unknownBlockKey/);
  });
});
