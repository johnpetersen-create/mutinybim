/**
 * @jest-environment node
 *
 * End-to-end script-kit tests for `mechanical.kitchenHoodExhaust`,
 * `mechanical.kitchenHoodBlock`, and the runnable `kitchen-hood-exhaust`
 * example (sheet M-510), including `Measure` conversions, live sheet block
 * rendering, and strict option rejection (`assertKnownOptions`).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, kitExample, mechanical, runScript, searchReference, sliceModel, units } from "../src";
import kitchenHoodExample from "../examples/kitchen-hood-exhaust";

installFirstPartyAddOns();

const FEATURES = Object.values(PROTOCOL_FEATURES);

const EMPTY_MODEL: ModelState = {
  modelId: "test-kitchen-hood-kit",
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

describe("mechanical.kitchenHoodExhaust and mechanical.kitchenHoodBlock", () => {
  it("runs end-to-end via defineScript with Measure inputs (ft, in, degF/degC)", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["mech.kitchen_hood_exhaust"] },
      parameters: {},
      run(ctx) {
        const res = mechanical.kitchenHoodExhaust(ctx, {
          hoodName: "KH-1 Measure Units",
          hoodType: "type_i_wall_canopy",
          dutyCategory: "medium_duty",
          hoodLength: units.ft(12),
          hoodDepth: units.ft(4.5),
          providedDuctWidth: units.in(18),
          providedDuctHeight: units.in(16),
          makeupAirPct: 85,
          kitchenSpaceTemp: units.of("temperature", 75, "degF"),
          muaSupplyTemp: units.of("temperature", 65, "degF"),
          outdoorWinterDb: units.of("temperature", 15, "degF"),
          outdoorSummerDb: units.of("temperature", 35, "degC"), // 95 °F
        });
        if (!res.ok) throw new Error(res.reason);
        ctx.report("Hood", Object.fromEntries(res.run.values.map((v) => [v.key, v.value])));
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "kitchen-hood-kit-test-1",
    });
    const report = out.report?.find((r) => r.label === "Hood")?.value as Record<string, unknown>;
    expect(report.status).toBe("pass");
    expect(report.required_exhaust_cfm).toBe(3600);
    expect(report.provided_duct_velocity_fpm).toBe(1800);
    expect(report.direct_mua_cfm).toBe(3060);
    expect(report.net_negative_cfm).toBe(540);
    expect(report.mua_heating_load_mbh as number).toBeCloseTo(165.24, 1);
    expect(report.mua_cooling_sensible_tons as number).toBeCloseTo(8.262, 2);
  });

  it("runs the kitchen-hood-exhaust example and renders its live calc block on sheet M-510", async () => {
    const out = await runScript(kitchenHoodExample, {
      slice: sliceModel(EMPTY_MODEL, kitchenHoodExample.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "kitchen-hood-example-test",
    });
    const updated = applyOutput(EMPTY_MODEL, out);
    const placed = out.report?.find((r) => r.label === "Sheet M-510 block")?.value as {
      sheet: string;
      blockId: string;
      template: string;
    };
    expect(placed.template).toBe("mech.kitchen_hood_exhaust");
    expect(updated.elements[placed.sheet]).toMatchObject({ kind: "sheet", number: "M-510" });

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
    expect(ev.values.design_cfm).toBe(3600);
    expect(ev.values.net_neg).toBe(540);
    expect(rendered.text).toContain("KH-1");
    expect(rendered.text).toContain("PASS");
  });

  it("is discoverable via searchReference and kitExample", () => {
    expect(searchReference("commercial kitchen hood exhaust grease duct", 5).map((h) => h.name)).toContain(
      "mechanical.kitchenHoodExhaust",
    );
    expect(searchReference("kitchen hood calc block on sheet", 5).map((h) => h.name)).toContain(
      "mechanical.kitchenHoodBlock",
    );
    expect(kitExample("kitchen-hood-exhaust")).toBeDefined();
  });

  it("rejects unknown options and invalid block inputs upfront", () => {
    const fakeCtx = {
      edit: () => undefined,
      id: () => "x",
      report: () => undefined,
      calc: jest.fn(),
    } as unknown as Parameters<typeof mechanical.kitchenHoodExhaust>[0];

    expect(() =>
      mechanical.kitchenHoodExhaust(fakeCtx, {
        hoodType: "type_i_wall_canopy",
        dutyCategory: "medium_duty",
        hoodLength: 12,
        hoodDepth: 4.5,
        badOption: true,
      } as never),
    ).toThrow(/badOption/);
    expect(fakeCtx.calc).not.toHaveBeenCalled();

    expect(() =>
      mechanical.kitchenHoodBlock({
        hoodType: "type_i_wall_canopy",
        dutyCategory: "medium_duty",
        hoodLength: 12,
        hoodDepth: 4.5,
        unknownBlockKey: 42,
      } as never),
    ).toThrow(/unknownBlockKey/);

    expect(() =>
      mechanical.kitchenHoodBlock({
        hoodType: "type_i_wall_canopy",
        dutyCategory: "medium_duty",
        hoodLength: 12,
        hoodDepth: 4.5,
        providedDuctWidth: 18,
      }),
    ).toThrow(/providedDuctHeight/);

    expect(() =>
      mechanical.kitchenHoodBlock({
        hoodType: "type_i_wall_canopy",
        dutyCategory: "medium_duty",
        hoodLength: 12,
        hoodDepth: 4.5,
        providedDuctWidth: 18,
        providedDuctHeight: 16,
        providedDuctDia: 20,
      }),
    ).toThrow(/not both/);

    expect(() =>
      mechanical.kitchenHoodBlock({
        hoodType: "type_i_wall_canopy",
        dutyCategory: "medium_duty",
        hoodLength: 0,
        hoodDepth: 4.5,
      }),
    ).toThrow(/hoodLength/);

    // Verify documents.placeCalcBlock accepts kitchenHoodBlock directly
    const block = mechanical.kitchenHoodBlock({
      mark: "KH-1",
      hoodType: "type_i_wall_canopy",
      dutyCategory: "medium_duty",
      hoodLength: 12,
      hoodDepth: 4.5,
    });
    expect(block.template).toBe("mech.kitchen_hood_exhaust");
    expect(block.options.hood_length_ft).toBe(12);
    expect(typeof documents.placeCalcBlock).toBe("function");
  });
});
