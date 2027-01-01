/**
 * @jest-environment node
 *
 * End-to-end script-kit tests for `mechanical.ashrae15RefrigerantRcl` and
 * `mechanical.ashrae15RefrigerantRclBlock`, including Measure unit conversions,
 * live sheet block placement (`documents.placeCalcBlock`), zero-overlap layout
 * inspection (`documents.inspectSheetLayout`), and strict `assertKnownOptions`.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";
import {
  calcSheetTemplate,
  evaluateCalcSheet,
  renderCalcSheet,
} from "@permitzip/bim-kernel/calc-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, mechanical, runScript, sliceModel, units } from "../src";

installFirstPartyAddOns();

const FEATURES = Object.values(PROTOCOL_FEATURES);

const EMPTY_MODEL: ModelState = {
  modelId: "test-ashrae15-kit",
  revision: 0 as ModelState["revision"],
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

function applyOutput(
  base: ModelState,
  output: Awaited<ReturnType<typeof runScript>>,
): ModelState {
  if (output.kind !== "edits") throw new Error(`Expected edits output, got ${output.kind}`);
  const featureSet = new Set<string>(FEATURES);
  let cur = base;
  for (const batch of output.batches) {
    const res = withUpgradePolicy(
      (f) => featureSet.has(f),
      () => executeCommand(cur, batch as Command),
    );
    if (!res.ok) throw new Error(`Batch command failed: ${res.error.message}`);
    cur = res.model;
  }
  return cur;
}

describe("mechanical.ashrae15RefrigerantRcl and mechanical.ashrae15RefrigerantRclBlock", () => {
  it("runs occupied-space VRF and machinery-room exhaust checks end-to-end with Measure inputs", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["mech.ashrae15_refrigerant_rcl"] },
      parameters: {},
      run(ctx) {
        const vrf = mechanical.ashrae15RefrigerantRcl(ctx, {
          application: "occupied_space",
          spaceName: "Office 101",
          systemName: "VRF-1",
          refrigerant: "R-410A",
          occupancyClass: "commercial",
          totalChargeLb: 45,
          roomArea: units.of("area", 200, "ft2"),
          ceilingHeight: units.ft(10),
        });
        if (!vrf.ok) throw new Error(vrf.reason);

        const chiller = mechanical.ashrae15RefrigerantRcl(ctx, {
          application: "machinery_room",
          spaceName: "Chiller Room B101",
          systemName: "CH-1",
          refrigerant: "R-514A",
          largestSystemChargeLb: 900,
          roomArea: units.of("area", 1200, "ft2"),
          ceilingHeight: units.ft(16),
          providedEmergencyExhaustCfm: 3200,
          providedNormalExhaustCfm: 650,
        });
        if (!chiller.ok) throw new Error(chiller.reason);

        ctx.report(
          "VRF",
          Object.fromEntries(vrf.run.values.map((v) => [v.key, v.value])),
        );
        ctx.report(
          "Chiller",
          Object.fromEntries(chiller.run.values.map((v) => [v.key, v.value])),
        );
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "ashrae15-kit-test-1",
    });

    const vrf = out.report?.find((r) => r.label === "VRF")?.value as Record<string, unknown>;
    expect(vrf.status).toBe("pass");
    expect(vrf.max_charge_lb).toBeCloseTo(52, 2);
    expect(vrf.actual_conc_lb_per_kcf).toBeCloseTo(22.5, 2);

    const chiller = out.report?.find((r) => r.label === "Chiller")?.value as Record<string, unknown>;
    expect(chiller.status).toBe("pass");
    expect(chiller.emergency_exhaust_cfm).toBeCloseTo(3000, 1);
    expect(chiller.normal_exhaust_cfm).toBeCloseTo(600, 1);
    expect(chiller.makeup_louver_free_area_sf).toBeCloseTo(6, 2);
  });

  it("places live occupied-space and machinery-room calc blocks on M-513 with zero overlaps and clean evaluation", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet"], calc: ["mech.ashrae15_refrigerant_rcl"] },
      parameters: {},
      run(ctx) {
        const sheet = documents.sheet(ctx, {
          number: "M-513",
          name: "ASHRAE 15 REFRIGERANT RCL & MACHINERY ROOM VENTILATION",
          discipline: "mechanical",
        });

        const vrfBlock = mechanical.ashrae15RefrigerantRclBlock({
          mark: "VRF-1",
          application: "occupied_space",
          spaceName: "Office 101",
          refrigerant: "R-410A",
          occupancyClass: "commercial",
          totalChargeLb: 45,
          roomArea: units.of("area", 200, "ft2"),
          ceilingHeight: units.ft(10),
        });
        const chillerBlock = mechanical.ashrae15RefrigerantRclBlock({
          mark: "CH-1",
          application: "machinery_room",
          spaceName: "Chiller Room B101",
          refrigerant: "R-514A",
          largestSystemChargeLb: 900,
          roomArea: units.of("area", 1200, "ft2"),
          ceilingHeight: units.ft(16),
          providedEmergencyExhaustCfm: 3200,
          providedNormalExhaustCfm: 650,
        });

        const vrfBlockId = documents.placeCalcBlock(
          ctx,
          sheet,
          vrfBlock.template,
          { x: units.mm(25), y: units.mm(25) },
          { title: "ASHRAE 15 VRF RCL CHECK — VRF-1", options: vrfBlock.options, textSize: units.mm(2.0) },
        );
        const chillerBlockId = documents.placeCalcBlock(
          ctx,
          sheet,
          chillerBlock.template,
          { x: units.mm(440), y: units.mm(25) },
          { title: "ASHRAE 15 MACHINERY ROOM EXHAUST — CH-1", options: chillerBlock.options, textSize: units.mm(2.0) },
        );

        const layout = documents.inspectSheetLayout(ctx, sheet);
        ctx.report("Placed", {
          sheet,
          vrfBlockId,
          chillerBlockId,
          overlaps: layout.overlaps.length,
          outOfBounds: layout.outOfBounds.length,
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "ashrae15-kit-test-2",
    });

    const updated = applyOutput(EMPTY_MODEL, out);
    const placed = out.report?.find((r) => r.label === "Placed")?.value as {
      vrfBlockId: string;
      chillerBlockId: string;
      overlaps: number;
      outOfBounds: number;
    };
    expect(placed.overlaps).toBe(0);
    expect(placed.outOfBounds).toBe(0);

    for (const blockId of [placed.vrfBlockId, placed.chillerBlockId]) {
      const el = updated.elements[blockId];
      expect(el?.kind).toBe("drawing_item");
      if (el?.kind !== "drawing_item" || el.shape !== "field_block" || !el.block?.calc) {
        throw new Error(`Expected field_block calc drawing_item for ${blockId}`);
      }
      const tmpl = calcSheetTemplate(el.block.calc.template);
      expect(tmpl).not.toBeNull();
      const spec = tmpl!.build(updated, {
        options: el.block.calc.options,
      });
      expect("refused" in spec).toBe(false);
      if ("refused" in spec) return;
      const evaluated = evaluateCalcSheet({ elements: updated.elements }, spec, {
        tables: { table: () => null },
        limits: {},
      });
      expect("refused" in evaluated).toBe(false);
      if ("refused" in evaluated) return;
      const rendered = renderCalcSheet(spec, evaluated);
      expect(rendered.unresolved).toEqual([]);
      expect(rendered.text.split("\n").length).toBeGreaterThan(10);
    }
  });

  it("refuses unknown options immediately on both mechanical.ashrae15RefrigerantRcl and ashrae15RefrigerantRclBlock", () => {
    const dummyCtx = {
      edit: () => undefined,
      id: () => "x",
      report: () => undefined,
      calc: jest.fn(),
    } as unknown as Parameters<typeof mechanical.ashrae15RefrigerantRcl>[0];

    expect(() =>
      mechanical.ashrae15RefrigerantRcl(dummyCtx, {
        refrigerant: "R-410A",
        totalChargeLb: 45,
        effectiveVolume: 2000,
        unknownOptionKey: 123,
      } as never),
    ).toThrow(/unknownOptionKey/);

    expect(() =>
      mechanical.ashrae15RefrigerantRclBlock({
        refrigerant: "R-410A",
        totalChargeLb: 45,
        effectiveVolume: 2000,
        bogusKey: true,
      } as never),
    ).toThrow(/bogusKey/);
  });
});
