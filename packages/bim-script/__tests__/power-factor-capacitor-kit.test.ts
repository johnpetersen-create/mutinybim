// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script kit, option-guard, live sheet block placement, discovery, and example
 * tests for `electrical.powerFactorCapacitor` & `electrical.powerFactorCapacitorBlock`.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import {
  defineScript,
  documents,
  electrical,
  kitExample,
  runScript,
  searchReference,
  sliceModel,
  type ScriptContext,
} from "../src";
import powerFactorExample from "../examples/power-factor-capacitor";

installFirstPartyAddOns();

const FEATURES = Object.values(PROTOCOL_FEATURES);

const EMPTY_MODEL: ModelState = {
  modelId: "test-pf-cap-kit",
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
    const res = withUpgradePolicy(
      (f) => featureSet.has(f),
      () => executeCommand(cur, batch as Command),
    );
    if (!res.ok) throw new Error(`Batch command failed: ${res.error.message}`);
    cur = res.model;
  }
  return cur;
}

describe("electrical.powerFactorCapacitor & powerFactorCapacitorBlock", () => {
  it("runs commercial linear, un-detuned VFD, detuned VFD, and leading MV cases through ctx.calc", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["electrical.power_factor_capacitor"] },
      parameters: {},
      run(ctx) {
        const commercial = electrical.powerFactorCapacitor(ctx, {
          mark: "CAP-COM-1",
          realPowerKw: 600,
          existingPf: 0.78,
          targetPf: 0.95,
          systemVoltageV: 480,
          transformerKva: 1500,
          transformerZPct: 5.75,
        });
        const vfdRaw = electrical.powerFactorCapacitor(ctx, {
          mark: "CAP-VFD-RAW",
          realPowerKw: 800,
          existingPf: 0.8,
          targetPf: 0.95,
          systemVoltageV: 480,
          transformerKva: 2000,
          transformerZPct: 5.75,
          nonlinearLoadPct: 35,
          detuningReactorPct: 0,
        });
        const vfdDetuned = electrical.powerFactorCapacitor(ctx, {
          mark: "CAP-VFD-7PCT",
          realPowerKw: 800,
          existingPf: 0.8,
          targetPf: 0.95,
          systemVoltageV: 480,
          transformerKva: 2000,
          transformerZPct: 5.75,
          nonlinearLoadPct: 35,
          detuningReactorPct: 7,
        });
        const mvLeading = electrical.powerFactorCapacitor(ctx, {
          mark: "CAP-MV-OVR",
          realPowerKw: 500,
          existingPf: 0.82,
          targetPf: 0.95,
          systemVoltageV: 4160,
          transformerKva: 2500,
          transformerZPct: 5.75,
          providedKvar: 900,
        });

        ctx.report("results", {
          commercial: { status: commercial.status, kvar: commercial.detail.selectedKvar, ocpd: commercial.detail.standardOcpdA },
          vfdRaw: { status: vfdRaw.status, detune: vfdRaw.detail.detuningRequired },
          vfdDetuned: { status: vfdDetuned.status, ht: vfdDetuned.detail.seriesTunedOrder, vCan: vfdDetuned.detail.recommendedCapVoltageV },
          mvLeading: { status: mvLeading.status, leading: mvLeading.detail.isLeading, discMin: mvLeading.detail.dischargeMaxTimeMin },
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "pf-cap-kit-test-1",
    });
    const report = out.report?.find((r) => r.label === "results")?.value as Record<string, Record<string, unknown>>;
    expect(report.commercial).toEqual({ status: "PASS", kvar: 300, ocpd: 500 });
    expect(report.vfdRaw).toEqual({ status: "FAIL", detune: true });
    expect(report.vfdDetuned).toEqual({ status: "PASS", ht: 3.78, vCan: 525 });
    expect(report.mvLeading).toEqual({ status: "FAIL", leading: true, discMin: 5 });
  });

  it("refuses misspelled options immediately in both kit helpers", () => {
    const fakeCtx = {
      edit: () => undefined,
      id: () => "x",
      report: () => undefined,
      calc: jest.fn(),
    } as unknown as ScriptContext;
    expect(() =>
      electrical.powerFactorCapacitor(fakeCtx, {
        realPowerKw: 600,
        existingPf: 0.78,
        targetPf: 0.95,
        systemVoltageV: 480,
        detunePct: 7,
      } as never),
    ).toThrow(/detunePct/);
    expect((fakeCtx.calc as jest.Mock)).not.toHaveBeenCalled();

    expect(() =>
      electrical.powerFactorCapacitorBlock({
        realPowerKw: 600,
        existingPf: 0.78,
        targetPf: 0.95,
        systemVoltageV: 480,
        bogusOpt: true,
      } as never),
    ).toThrow(/bogusOpt/);
  });

  it("places live calculation sheet blocks with zero overlaps on sheet E-708 via the runnable example", async () => {
    const out = await runScript(powerFactorExample, {
      slice: sliceModel(EMPTY_MODEL, powerFactorExample.manifest.reads, [], FEATURES),
      values: { sheet: "E-708" },
      scriptHash: "pf-cap-example-test-1",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.publicNote).toBeTruthy();

    const after = applyOutput(EMPTY_MODEL, out);
    const tpl = calcSheetTemplate("electrical.power_factor_capacitor");
    expect(tpl).toBeDefined();

    const blocks = Object.values(after.elements).filter(
      (el) => el.kind === "drawing_item" && el.shape === "field_block" && Boolean(el.block?.calc),
    );
    expect(blocks.length).toBe(2);
    for (const item of blocks) {
      if (item.kind !== "drawing_item" || item.shape !== "field_block" || !item.block?.calc) continue;
      const spec = tpl!.build(after, { options: item.block.calc.options });
      expect("refused" in spec).toBe(false);
      if ("refused" in spec) continue;
      const ev = evaluateCalcSheet({ elements: after.elements }, spec, { tables: { table: () => null }, limits: {} });
      expect("refused" in ev).toBe(false);
      if ("refused" in ev) continue;
      const rendered = renderCalcSheet(spec, ev);
      expect(rendered.unresolved).toEqual([]);
      expect(rendered.text).toContain("IEEE Std 1036");
      expect(rendered.text).toContain("NEC");
    }

    const inspectScript = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "viewport", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const layout = documents.inspectSheetLayout(ctx, "E-708");
        ctx.report("layout", {
          overlaps: layout.overlaps.length,
          outOfBounds: layout.outOfBounds.length,
          items: layout.items.length,
        });
      },
    });
    const inspectOut = await runScript(inspectScript, {
      slice: sliceModel(after, inspectScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "pf-cap-layout-test-1",
    });
    const layout = inspectOut.report?.find((r) => r.label === "layout")?.value as {
      overlaps: number;
      outOfBounds: number;
      items: number;
    };
    expect(layout.overlaps).toBe(0);
    expect(layout.outOfBounds).toBe(0);
    expect(layout.items).toBe(2);
  });

  it("discovers electrical.powerFactorCapacitor, powerFactorCapacitorBlock, and power-factor-capacitor example cleanly", () => {
    expect(searchReference("power factor correction capacitor bank", 5).map((h) => h.name)).toContain(
      "electrical.powerFactorCapacitor",
    );
    expect(searchReference("capacitor harmonic resonance detuning reactor", 5).map((h) => h.name)).toContain(
      "electrical.powerFactorCapacitor",
    );
    expect(searchReference("capacitor sizing calculation sheet block", 5).map((h) => h.name)).toContain(
      "electrical.powerFactorCapacitorBlock",
    );
    expect(kitExample("power-factor-capacitor")).toBeDefined();
  });
});
