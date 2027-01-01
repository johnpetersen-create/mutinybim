// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { placeCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/battery-ups-ieee485";
import { checkScriptOutput, defineScript, documents, electrical, runScript, searchReference, sliceModel, units, type BatteryUpsIeee485Spec, type EditBatch, type ScriptContext } from "../src";

installFirstPartyAddOns();

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

function emptyModel(): ModelState {
  return { modelId: "battery-ups-kit-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function applyBatches(base: ModelState, batches: readonly EditBatch[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let model = base;
    for (const batch of batches) {
      const next = executeCommand(model, batch);
      if (!next.ok) throw new Error(next.error.message);
      model = { ...next.model, revision: asRevision(model.revision + 1) };
    }
    return model;
  });
}

describe("electrical.batteryUpsIeee485 & electrical.batteryUpsIeee485Block kit helpers", () => {
  const substationSpec: BatteryUpsIeee485Spec = {
    mark: "BATT-SUB-125",
    mode: "dc_stationary",
    chemistry: "vla_flooded",
    nominal_v: 125,
    min_system_v: 105,
    max_system_v: 140,
    periods: [
      { duration_min: 1, load_a: 120 },
      { duration_min: 59, load_a: 30 },
      { duration_min: 120, load_a: 15 },
    ],
    ambient_temp_f: 65,
    design_margin: 1.1,
    aging_factor: 1.25,
    recharge_hours: 8,
    continuous_dc_load_a: 15,
    parallel_strings: 1,
    provided_ah_per_string: 125,
  };

  it("refuses unknown top-level and nested period options upfront before calling ctx.calc", () => {
    const calc = jest.fn();
    const fakeCtx = { calc, edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;

    expect(() => electrical.batteryUpsIeee485(fakeCtx, { ...substationSpec, notReal: 42 } as never)).toThrow(/notReal/);
    expect(() =>
      electrical.batteryUpsIeee485(fakeCtx, {
        ...substationSpec,
        periods: [{ duration_min: 10, load_a: 20, typoKey: 1 } as never],
      }),
    ).toThrow(/typoKey/);
    expect(calc).not.toHaveBeenCalled();

    expect(() => electrical.batteryUpsIeee485Block({ ...substationSpec, bogusOption: 1 } as never)).toThrow(/bogusOption/);
    expect(() =>
      electrical.batteryUpsIeee485Block({
        ...substationSpec,
        periods: [{ duration_min: 10, load_a: 20, extraKey: true } as never],
      }),
    ).toThrow(/extraKey/);
  });

  it("runs the battery-ups-ieee485 example, places live blocks on E-706, and renders cleanly with zero overlaps", async () => {
    const model0 = emptyModel();
    const res = await runScript(example, {
      slice: sliceModel(model0, example.manifest.reads, [], FEATURES),
      values: { sheet: "E-706" },
      scriptHash: "sha256:battery-ups-example",
    });
    expect(res.kind).toBe("edits");
    if (res.kind !== "edits") throw new Error("Expected edits");
    expect(checkScriptOutput(model0, res, { features: FEATURES, pictures: false }).ok).toBe(true);
    const reports = res.report ?? [];
    expect(reports).toHaveLength(2);
    expect(reports[0]!.value).toMatchObject({ status: "PASS", cells: 60, governingSection: 3, recommendedAhPerString: 125, chargerStandardA: 25 });
    expect(reports[1]!.value).toMatchObject({ status: "PASS", cells: 240, recommendedAhPerString: 125, chargerStandardA: 25 });

    const model1 = applyBatches(model0, res.batches);
    const sheet = Object.values(model1.elements).find((el) => el.kind === "sheet" && el.number === "E-706");
    expect(sheet).toBeDefined();
    if (!sheet || sheet.kind !== "sheet") throw new Error("Missing E-706 sheet");

    const blocks = Object.values(model1.elements).filter(
      (el) => el.kind === "drawing_item" && el.ownerId === sheet.id && el.shape === "field_block",
    );
    expect(blocks).toHaveLength(2);
    const evaluatedText = blocks
      .map((b) => {
        if (b.kind !== "drawing_item" || b.shape !== "field_block" || !b.block?.calc) return "";
        return JSON.stringify(placeCalcSheet(model1, b.block.calc.template, { options: b.block.calc.options }, { stage: "issue", limits: {}, tables: { table: () => null } }));
      })
      .join("\n");
    expect(evaluatedText).toContain("BATT-SUB-125");
    expect(evaluatedText).toContain("UPS-DC-150");
    expect(evaluatedText).toContain("PASS");

    const inspectScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const layout = documents.inspectSheetLayout(ctx, "E-706");
        ctx.report("layout", { items: layout.items.length, overlaps: layout.overlaps.length, outOfBounds: layout.outOfBounds.length });
      },
    });
    const inspected = await runScript(inspectScript, {
      slice: sliceModel(model1, inspectScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:inspect-e706",
    });
    expect(inspected.kind).toBe("edits");
    if (inspected.kind === "edits") {
      expect((inspected.report ?? [])[0]!.value).toEqual({ items: 2, overlaps: 0, outOfBounds: 0 });
    }
  });

  it("is discoverable via searchReference for IEEE 485, battery bank, UPS autonomy, and charger sizing queries", () => {
    for (const q of ["IEEE 485 battery bank sizing", "UPS autonomy Peukert", "battery charger sizing IEEE 946"]) {
      const names = searchReference(q, 5).map((h) => h.name);
      expect(names).toContain("electrical.batteryUpsIeee485");
    }
  });

  it("places a failing cold-room block cleanly and reports FAIL status on the rendered sheet", async () => {
    const model0 = emptyModel();
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"], calc: ["electrical.battery_ups_ieee485"] },
      parameters: {},
      run(ctx) {
        const coldSpec: BatteryUpsIeee485Spec = {
          mark: "BATT-TEL-48",
          mode: "dc_stationary",
          chemistry: "vlra_agm",
          nominal_v: 48,
          load_a: 40,
          runtime_min: 240,
          ambient_temp_f: 40,
          provided_ah_per_string: 250,
        };
        const check = electrical.batteryUpsIeee485(ctx, coldSpec);
        const block = electrical.batteryUpsIeee485Block(coldSpec);
        const sh = documents.sheet(ctx, { number: "E-707", name: "Cold Room Battery Check" });
        documents.placeCalcBlock(ctx, sh, block.template, { x: units.mm(25), y: units.mm(25) }, { options: block.options });
        ctx.report("cold", { status: check.status, kt: check.detail.ktFactor, ahRequired: Number(check.detail.ahRequired.toFixed(2)) });
      },
    });
    const res = await runScript(script, {
      slice: sliceModel(model0, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:cold-block",
    });
    expect(res.kind).toBe("edits");
    if (res.kind !== "edits") throw new Error("Expected edits");
    expect(checkScriptOutput(model0, res, { features: FEATURES, pictures: false }).ok).toBe(true);
    expect((res.report ?? [])[0]!.value).toEqual({ status: "FAIL", kt: 1.3, ahRequired: 317.9 });

    const model1 = applyBatches(model0, res.batches);
    const sheet = Object.values(model1.elements).find((el) => el.kind === "sheet" && el.number === "E-707");
    if (!sheet || sheet.kind !== "sheet") throw new Error("Missing E-707 sheet");
    const block = Object.values(model1.elements).find(
      (el) => el.kind === "drawing_item" && el.ownerId === sheet.id && el.shape === "field_block",
    );
    expect(block).toBeDefined();
    if (block?.kind === "drawing_item" && block.shape === "field_block" && block.block?.calc) {
      const evaluated = placeCalcSheet(model1, block.block.calc.template, { options: block.block.calc.options }, { stage: "issue", limits: {}, tables: { table: () => null } });
      expect(JSON.stringify(evaluated)).toContain("FAIL");
    }
  });
});
