/**
 * @jest-environment node
 *
 * End-to-end script-kit tests for `mechanical.stairwellPressurization`,
 * `mechanical.stairwellPressurizationBlock`, the `stairwell-pressurization-nfpa92`
 * example (sheet M-512), Measure unit conversions, strict option rejection
 * (`assertKnownOptions`), and search discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, kitExample, mechanical, runScript, searchReference, sliceModel, units } from "../src";
import stairwellExample from "../examples/stairwell-pressurization-nfpa92";

installFirstPartyAddOns();

const FEATURES = Object.values(PROTOCOL_FEATURES);

const EMPTY_MODEL: ModelState = {
  modelId: "test-stairwell-kit",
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
    for (const cmd of batch.commands) {
      const res = withUpgradePolicy((f) => featureSet.has(f), () => executeCommand(cur, cmd as Command));
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = res.model;
    }
  }
  return cur;
}

describe("mechanical.stairwellPressurization and mechanical.stairwellPressurizationBlock", () => {
  it("runs end-to-end via defineScript with Measure inputs (m, mm, degC) and IP numbers", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["mech.stairwell_pressurization_nfpa92"] },
      parameters: {},
      run(ctx) {
        const res = mechanical.stairwellPressurization(ctx, {
          stairName: "Stair A (Metric Measures)",
          stories: 8,
          floorToFloor: units.ft(12),
          sprinklered: true,
          doorWidth: units.in(36),
          doorHeight: units.in(84),
          doorCloserForceLbf: 12,
          doorHandleSetback: units.in(3),
          crackGap: units.in(0.125),
          wallLeakageClass: "average",
          stairWallPerimeter: units.ft(44),
          openDoorsCount: 1,
          outdoorTemp: units.of("temperature", 15, "degF"),
          indoorTemp: units.of("temperature", 70, "degF"),
        });
        if (!res.ok) throw new Error(res.reason);
        const byKey = Object.fromEntries(res.run.values.map((v) => [v.key, v.value]));
        ctx.report("NFPA92", byKey);
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "stairwell-kit-test-1",
    });
    const report = out.report?.find((r) => r.label === "NFPA92")?.value as Record<string, unknown>;
    expect(report.status).toBe("pass");
    expect(report.shaft_height_ft).toBe(96);
    expect(report.max_allowable_dp_inwc as number).toBeCloseTo(0.3022, 3);
    expect(report.stack_dp_inwc as number).toBeCloseTo(0.16045, 3);
    expect(report.actual_door_force_lbf as number).toBeCloseTo(24.535, 1);
    expect(report.required_supply_cfm as number).toBeCloseTo(8159.6, 0);
  });

  it("runs the stairwell-pressurization-nfpa92 example cleanly on sheet M-512 with zero overlaps or out-of-bounds", async () => {
    expect(kitExample("stairwell-pressurization-nfpa92")).toBeDefined();

    const out = await runScript(stairwellExample, {
      slice: sliceModel(EMPTY_MODEL, stairwellExample.manifest.reads, [], FEATURES),
      values: { sheet: "M-512" },
      scriptHash: "stairwell-example-test",
    });
    const updated = applyOutput(EMPTY_MODEL, out);
    const report = out.report?.find((r) => r.label === "Stairwell pressurization (NFPA 92-2024)")?.value as {
      stairA_office: { status: string; requiredSupplyCfm: number };
      stairB_singleInjection: { status: string; reliefDamperAreaSf: number };
      stairB_multiInjection: { status: string; injectionZones: number };
      sheetLayout: { sheetNumber: string; overlaps: number; outOfBounds: number };
    };

    expect(report.stairA_office.status).toBe("pass");
    expect(report.stairA_office.requiredSupplyCfm).toBeCloseTo(8792.77, 0);
    expect(report.stairB_singleInjection.status).toBe("fail");
    expect(report.stairB_singleInjection.reliefDamperAreaSf).toBeGreaterThan(3);
    expect(report.stairB_multiInjection.status).toBe("pass");
    expect(report.stairB_multiInjection.injectionZones).toBe(7);
    expect(report.sheetLayout).toEqual({ sheetNumber: "M-512", overlaps: 0, outOfBounds: 0 });

    const blocks = Object.values(updated.elements).filter(
      (e) => e.kind === "drawing_item" && e.shape === "field_block" && e.block?.calc?.template === "mech.stairwell_pressurization_nfpa92",
    );
    expect(blocks).toHaveLength(2);
    const template = calcSheetTemplate("mech.stairwell_pressurization_nfpa92")!;
    for (const b of blocks) {
      if (b.kind !== "drawing_item" || !b.block?.calc) continue;
      expect(b.block.calc.options?.pressure_basis).toBe("ibc_stair");
      const spec = template.build(updated, { options: b.block.calc.options });
      expect("refused" in spec).toBe(false);
      if ("refused" in spec) continue;
      const ev = evaluateCalcSheet({ elements: updated.elements }, spec, { tables: { table: () => null }, limits: {} });
      expect("refused" in ev).toBe(false);
      if ("refused" in ev) continue;
      const rendered = renderCalcSheet(spec, ev);
      expect(rendered.unresolved).toEqual([]);
      expect(rendered.text).toContain("PASS");
    }
  });

  it("places a live block via mechanical.stairwellPressurizationBlock and rejects unknown/invalid options upfront", async () => {
    const fakeCtx = {
      edit: () => undefined,
      id: () => "x",
      report: () => undefined,
      calc: jest.fn(),
    } as unknown as Parameters<typeof mechanical.stairwellPressurization>[0];

    expect(() =>
      mechanical.stairwellPressurization(fakeCtx, {
        stories: 8,
        typoOption: true,
      } as never),
    ).toThrow(/typoOption/);
    expect(fakeCtx.calc).not.toHaveBeenCalled();

    expect(() =>
      mechanical.stairwellPressurizationBlock({
        stories: 8,
        badBlockKey: 42,
      } as never),
    ).toThrow(/badBlockKey/);

    expect(() =>
      mechanical.stairwellPressurizationBlock({ stories: 1 }),
    ).toThrow(/stories/);

    expect(() =>
      mechanical.stairwellPressurizationBlock({ stories: 8, doorCloserForceLbf: 20, maxDoorForceLbf: 18 }),
    ).toThrow(/maxDoorForceLbf/);

    expect(() =>
      mechanical.stairwellPressurizationBlock({ stories: 8, wallLeakageClass: "tight", wallLeakageRatio: 0.0012 }),
    ).toThrow(/conflicts/);

    const block = mechanical.stairwellPressurizationBlock({
      mark: "STAIR C",
      stories: 6,
      sprinklered: false,
      providedSupplyCfm: 8500,
    });
    expect(block.template).toBe("mech.stairwell_pressurization_nfpa92");
    expect(block.options.stories).toBe(6);
    expect(block.options.sprinklered).toBe(false);
    expect(block.options.mark).toBe("STAIR C");

    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet"] },
      parameters: {},
      run(ctx) {
        const sheet = documents.sheet(ctx, { number: "M-513", name: "Stair C" });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(25) }, { options: block.options });
      },
    });
    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "stairwell-kit-test-3",
    });
    const updated = applyOutput(EMPTY_MODEL, out);
    expect(Object.values(updated.elements).some((e) => e.kind === "sheet" && e.number === "M-513")).toBe(true);
  });

  it("discovers mechanical.stairwellPressurization cleanly without colliding with plumbing.gasPressurePair", () => {
    expect(searchReference("stairwell pressurization NFPA 92", 3).map((h) => h.name)).toContain(
      "mechanical.stairwellPressurization",
    );
    expect(searchReference("barometric relief damper stairwell", 3).map((h) => h.name)).toContain(
      "mechanical.stairwellPressurization",
    );
    expect(searchReference("stairwell pressurization calc block on sheet", 3).map((h) => h.name)).toContain(
      "mechanical.stairwellPressurizationBlock",
    );
    // Regression guard: gasPressurePair must stay top 3 for pressure drop / inches of water
    expect(searchReference("pressure drop", 3).map((h) => h.name)).toContain("plumbing.gasPressurePair");
    expect(searchReference("inches of water", 3).map((h) => h.name)).toContain("plumbing.gasPressurePair");
  });
});
