/**
 * @jest-environment node
 *
 * End-to-end script-kit tests for `mechanical.cleanroomIso14644` and
 * `mechanical.cleanroomIso14644Block`, including unit conversions (`Measure`),
 * live sheet block placement (`documents.placeCalcBlock`), reference discovery,
 * and strict option rejection (`assertKnownOptions`).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, mechanical, runScript, searchReference, sliceModel, units } from "../src";

installFirstPartyAddOns();

const FEATURES = Object.values(PROTOCOL_FEATURES);

const EMPTY_MODEL: ModelState = {
  modelId: "test-cleanroom-kit",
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

describe("mechanical.cleanroomIso14644 and mechanical.cleanroomIso14644Block", () => {
  it("runs end-to-end via defineScript with Measure inputs (Pa, ft, in, cfm, ft2) and plain numbers", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["mech.cleanroom_iso14644"] },
      parameters: {},
      run(ctx) {
        const res = mechanical.cleanroomIso14644(ctx, {
          roomName: "ISO 7 Compounding Suite",
          isoClass: 7,
          floorArea: units.of("area", 1200, "ft2"),
          ceilingHeight: units.ft(10),
          processExhaust: units.of("flow_air", 500, "cfm"),
          occupants: 4,
          oaPerPerson: units.of("flow_air", 20, "cfm"),
          targetPressureDiff: units.of("pressure", 12.454445, "Pa"), // 0.05 in. w.g.
          doorCount: 2,
          doorCrackWidth: units.in(0.125),
          filterFaceVelocity: units.of("velocity", 90, "ft/min"),
          ffuModuleArea: units.of("area", 8.0, "ft2"),
        });
        if (!res.ok) throw new Error(res.reason);
        const byKey = Object.fromEntries(res.run.values.map((v) => [v.key, v.value]));
        ctx.report("Cleanroom", byKey);
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "cleanroom-kit-test-1",
    });
    const report = out.report?.find((r) => r.label === "Cleanroom")?.value as Record<string, unknown>;
    expect(report.status).toBe("pass");
    expect(report.actual_ach).toBeCloseTo(60, 1);
    expect(report.min_ffu_count).toBe(23);
    expect(report.exfiltration_cfm as number).toBeCloseTo(242.54, 1);
    expect(report.required_makeup_air_cfm as number).toBeCloseTo(742.54, 1);
    expect(report.recovery_time_100to1_min as number).toBeCloseTo(4.61, 1);
  });

  it("places a live mech.cleanroom_iso14644 calculation block on sheet M-511 that evaluates cleanly", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet"], calc: ["mech.cleanroom_iso14644"] },
      parameters: {},
      run(ctx) {
        ctx.note({ publicNote: "Place live ISO 14644-1 cleanroom calculation block on sheet M-511." });
        const sheet = documents.sheet(ctx, { number: "M-511", name: "CLEANROOM ISO 14644 PRESSURIZATION", discipline: "mechanical" });
        const block = mechanical.cleanroomIso14644Block({
          mark: "CR-701",
          roomName: "ISO 7 Compounding Suite",
          isoClass: 7,
          floorArea: units.of("area", 1200, "ft2"),
          ceilingHeight: units.ft(10),
          processExhaust: 500,
          occupants: 4,
          targetPressureDiff: 0.05,
          doorCount: 2,
        });
        const blockId = documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(25) }, { options: block.options });
        ctx.report("Placed", { sheet, blockId, template: block.template });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "cleanroom-kit-test-2",
    });

    const updated = applyOutput(EMPTY_MODEL, out);
    const placed = out.report?.find((r) => r.label === "Placed")?.value as { blockId: string; template: string };
    expect(placed.template).toBe("mech.cleanroom_iso14644");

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
    expect(ev.values.req_supply).toBeCloseTo(12000, 1);
    expect(rendered.text).toContain("CR-701");
    expect(rendered.text).toContain("PASS");
  });

  it("rejects unknown options and invalid block inputs upfront", () => {
    const fakeCtx = {
      edit: () => undefined,
      id: () => "x",
      report: () => undefined,
      calc: jest.fn(),
    } as unknown as Parameters<typeof mechanical.cleanroomIso14644>[0];

    expect(() =>
      mechanical.cleanroomIso14644(fakeCtx, {
        isoClass: 7,
        floorArea: 1200,
        ceilingHeight: 10,
        badOption: true,
      } as never),
    ).toThrow(/badOption/);
    expect(fakeCtx.calc).not.toHaveBeenCalled();

    expect(() =>
      mechanical.cleanroomIso14644Block({
        isoClass: 4 as never,
        floorArea: 1200,
        ceilingHeight: 10,
      }),
    ).toThrow(/isoClass/);

    expect(() =>
      mechanical.cleanroomIso14644Block({
        isoClass: 7,
        floorArea: 0,
        ceilingHeight: 10,
      }),
    ).toThrow(/floorArea/);

    expect(() =>
      mechanical.cleanroomIso14644Block({
        isoClass: 7,
        floorArea: 1200,
        ceilingHeight: 10,
        targetPressureDiff: 0.5,
      }),
    ).toThrow(/targetPressureDiff/);

    expect(() =>
      mechanical.cleanroomIso14644Block({
        isoClass: 7,
        floorArea: 1200,
        ceilingHeight: 10,
        unknownBlockKey: 42,
      } as never),
    ).toThrow(/unknownBlockKey/);
  });

  it("discovers mechanical.cleanroomIso14644 and mechanical.cleanroomIso14644Block via natural queries", () => {
    expect(searchReference("ISO 14644 cleanroom ACH HEPA FFU", 3).map((h) => h.name)).toContain("mechanical.cleanroomIso14644");
    expect(searchReference("cleanroom pressurization calc block sheet", 3).map((h) => h.name)).toContain("mechanical.cleanroomIso14644Block");
  });
});
