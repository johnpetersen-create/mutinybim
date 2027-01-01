/**
 * @jest-environment node
 *
 * End-to-end script-kit tests for `electrical.lightningNfpa780` and
 * `electrical.lightningNfpa780Block`, including `Measure` unit conversions,
 * live sheet block placement (`documents.placeCalcBlock`), strict option
 * checking (`assertKnownOptions`), and reference discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, electrical, runScript, searchReference, sliceModel, units } from "../src";

installFirstPartyAddOns();

const FEATURES = Object.values(PROTOCOL_FEATURES);

const EMPTY_MODEL: ModelState = {
  modelId: "test-lightning-nfpa780-kit",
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

describe("electrical.lightningNfpa780 and electrical.lightningNfpa780Block", () => {
  it("runs end-to-end via defineScript with Measure inputs (ft, in, m) and matches exact NFPA 780 math", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["electrical.lightning_nfpa780"] },
      parameters: {},
      run(ctx) {
        const res = electrical.lightningNfpa780(ctx, {
          structureName: "Central Florida Healthcare Pavilion",
          length: units.ft(200),
          width: units.ft(120),
          height: units.ft(40),
          flashDensityNg: 12.0,
          locationClass: "isolated",
          constructionClass: "reinforced_concrete",
          contentsClass: "high_value_combustible",
          occupancyClass: "difficult_to_evacuate",
          consequenceClass: "continuity_required",
          lpsProvided: true,
          systemClass: "class_i",
          conductorMaterial: "copper",
          conductorSizeCmil: 65300,
          downConductorsProvided: 8,
          airTerminalHeight: units.in(12),
          perimeterTerminalSpacing: units.ft(20),
          midRoofTerminalSpacing: units.ft(45),
          edgeSetback: units.ft(1.5),
          spdProvided: true,
          potentialEqualizationBonded: true,
        });
        if (!res.ok) throw new Error(res.reason);
        const byKey = Object.fromEntries(res.run.values.map((v) => [v.key, v.value]));
        ctx.report("NFPA 780", byKey);
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "lightning-nfpa780-kit-test-1",
    });

    const report = out.report?.find((r) => r.label === "NFPA 780")?.value as Record<string, unknown>;
    expect(report.status).toBe("pass");
    expect(report.lps_required).toBe(true);
    expect(report.chapter4_compliant).toBe(true);
    expect(report.required_system_class).toBe("class_i");
    expect(report.min_down_conductors).toBe(7);
    expect(report.min_conductor_size_cmil).toBe(57400);
    expect(report.rolling_sphere_sag_ft as number).toBeCloseTo(0.3337, 4);
  });

  it("places a live electrical.lightning_nfpa780 calculation block on sheet E-707 that evaluates and renders cleanly", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet"], calc: ["electrical.lightning_nfpa780"] },
      parameters: {},
      run(ctx) {
        ctx.note({ publicNote: "Placed NFPA 780-2023 lightning risk assessment live block on sheet E-707." });
        const sheet = documents.sheet(ctx, { number: "E-707", name: "Lightning Protection Risk Assessment" });
        const block = electrical.lightningNfpa780Block({
          mark: "PAVILION-1",
          structureName: "Central Florida Healthcare Pavilion",
          length: units.ft(200),
          width: units.ft(120),
          height: units.ft(40),
          flashDensityNg: 12.0,
          locationClass: "isolated",
          constructionClass: "reinforced_concrete",
          contentsClass: "high_value_combustible",
          occupancyClass: "difficult_to_evacuate",
          consequenceClass: "continuity_required",
          lpsProvided: true,
          systemClass: "class_i",
          conductorMaterial: "copper",
          conductorSizeCmil: 65300,
          downConductorsProvided: 8,
          airTerminalHeight: units.in(12),
          perimeterTerminalSpacing: units.ft(20),
          edgeSetback: units.ft(1.5),
          spdProvided: true,
          potentialEqualizationBonded: true,
        });
        const blockId = documents.placeCalcBlock(
          ctx,
          sheet,
          block.template,
          { x: units.mm(25), y: units.mm(25) },
          { options: block.options },
        );
        ctx.report("Placed", { sheet, blockId, template: block.template });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "lightning-nfpa780-kit-test-2",
    });

    const updated = applyOutput(EMPTY_MODEL, out);
    const placed = out.report?.find((r) => r.label === "Placed")?.value as { blockId: string; template: string };
    expect(placed.template).toBe("electrical.lightning_nfpa780");

    const blockEl = updated.elements[placed.blockId];
    expect(blockEl?.kind).toBe("drawing_item");
    if (blockEl?.kind !== "drawing_item" || blockEl.shape !== "field_block" || !blockEl.block?.calc) {
      throw new Error("Expected placed calc field_block drawing_item");
    }

    const tpl = calcSheetTemplate(blockEl.block.calc.template);
    expect(tpl).toBeDefined();
    const spec = tpl!.build(updated, { options: blockEl.block.calc.options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;
    const evaluated = evaluateCalcSheet({ elements: updated.elements }, spec, { tables: { table: () => null }, limits: {} });
    expect("refused" in evaluated).toBe(false);
    if ("refused" in evaluated) return;
    const rendered = renderCalcSheet(spec, evaluated);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("PASS");
    expect(rendered.text).toContain("PAVILION-1");
    expect(evaluated.values.risk_ratio).toBeCloseTo(3256.19, 1);
  });

  it("refuses misspelled options upfront before reading or writing", () => {
    const fakeCtx = {
      edit: () => undefined,
      id: () => "x",
      report: () => undefined,
      calc: jest.fn(),
    } as unknown as Parameters<typeof electrical.lightningNfpa780>[0];
    expect(() =>
      electrical.lightningNfpa780(fakeCtx, {
        length: 100,
        width: 60,
        height: 20,
        flashDensityNg: 2,
        locationClass: "isolated",
        constructionClass: "reinforced_concrete",
        contentsClass: "standard",
        occupancyClass: "normally_occupied",
        consequenceClass: "continuity_not_required",
        typoOption: true,
      } as never),
    ).toThrow(/typoOption/);
    expect(fakeCtx.calc).not.toHaveBeenCalled();

    expect(() =>
      electrical.lightningNfpa780Block({
        length: 100,
        width: 60,
        height: 20,
        flashDensityNg: 2,
        locationClass: "isolated",
        constructionClass: "reinforced_concrete",
        contentsClass: "standard",
        occupancyClass: "normally_occupied",
        consequenceClass: "continuity_not_required",
        badBlockKey: 42,
      } as never),
    ).toThrow(/badBlockKey/);
  });

  it("is cleanly discoverable via searchReference for natural NFPA 780 lightning queries", () => {
    for (const query of [
      "NFPA 780 lightning risk assessment",
      "rolling sphere air terminal down conductor",
      "lightning protection calc block sheet",
    ]) {
      const hits = searchReference(query, 5).map((h) => h.name);
      expect(
        hits.some(
          (n) =>
            n === "electrical.lightningNfpa780" ||
            n === "electrical.lightningNfpa780Block" ||
            n === "lightning-nfpa780",
        ),
      ).toBe(true);
    }
  });
});
