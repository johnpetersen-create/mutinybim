/**
 * @jest-environment node
 *
 * End-to-end script-kit tests for `plumbing.prvWaterHammer` and
 * `plumbing.prvWaterHammerBlock`, including Measure unit conversions,
 * `assertKnownOptions` strict rejection, live calc sheet block placement &
 * evaluation, `prv-water-hammer-study` example layout verification, and
 * discovery non-regression.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, plumbing, runScript, searchReference, sliceModel, units } from "../src";
import prvStudyExample from "../examples/prv-water-hammer-study";

installFirstPartyAddOns();

const FEATURES = Object.values(PROTOCOL_FEATURES);

const EMPTY_MODEL: ModelState = {
  modelId: "test-prv-water-hammer-kit",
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

describe("plumbing.prvWaterHammer and plumbing.prvWaterHammerBlock", () => {
  it("runs end-to-end via defineScript with Measure inputs and SI/US conversions", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["plumbing.prv_water_hammer"] },
      parameters: {},
      run(ctx) {
        const res = plumbing.prvWaterHammer(ctx, {
          stationLabel: "PRV-1 Measure Check",
          inletStatic: units.of("pressure", 110, "psi"),
          inletResidual: units.of("pressure", 95, "psi"),
          outletSetpoint: units.of("pressure", 60, "psi"),
          peakFlow: units.of("flow_liquid", 45, "gpm"),
          lowFlow: units.of("flow_liquid", 4.5, "gpm"),
          waterTemp: units.of("temperature", 60, "degF"),
          pipeMaterial: "copper_l",
          branchDiameter: units.in(2),
          fixtureUnitsWsfu: 28,
          branchLength: units.ft(20),
          arresterProvided: true,
          arresterDistance: units.ft(12),
        });
        if (!res.ok) throw new Error(res.reason);
        ctx.report("PRV", Object.fromEntries(res.run.values.map((v) => [v.key, v.value])));
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "prv-kit-test-1",
    });
    const report = out.report?.find((r) => r.label === "PRV")?.value as Record<string, unknown>;
    expect(report.status).toBe("PASS");
    expect(report.pass).toBe(true);
    expect(report.prv_configuration).toBe("parallel_1_3_2_3");
    expect(report.pdi_arrester_size).toBe("B");
    expect(report.thermal_expansion_required).toBe(true);
  });

  it("refuses unknown options up front via assertKnownOptions", async () => {
    expect(() =>
      plumbing.prvWaterHammerBlock({
        inletStatic: 110,
        inletResidual: 95,
        peakFlow: 45,
        pipeMaterial: "copper_l",
        branchDiameter: 2,
        ...({ unknownOption: 1 } as Record<string, unknown>),
      } as never),
    ).toThrow(/unknownOption/);

    const badScript = defineScript({
      kind: "layout",
      reads: { calc: ["plumbing.prv_water_hammer"] },
      parameters: {},
      run(ctx) {
        plumbing.prvWaterHammer(ctx, {
          inletStatic: 110,
          inletResidual: 95,
          peakFlow: 45,
          pipeMaterial: "copper_l",
          branchDiameter: 2,
          ...({ unknownKey: true } as Record<string, unknown>),
        } as never);
      },
    });
    await expect(
      runScript(badScript, {
        slice: sliceModel(EMPTY_MODEL, badScript.manifest.reads, [], FEATURES),
        values: {},
        scriptHash: "prv-kit-test-bad-opt",
      }),
    ).rejects.toThrow(/unknownKey/);
  });

  it("runs prv-water-hammer-study example, places live blocks on P-508 with zero overlaps/outOfBounds, and evaluates cleanly", async () => {
    const out = await runScript(prvStudyExample, {
      slice: sliceModel(EMPTY_MODEL, prvStudyExample.manifest.reads, [], FEATURES),
      values: { sheet: "P-508" },
      scriptHash: "prv-kit-example-1",
    });

    const layout = out.report?.find((r) => r.label === "Sheet layout")?.value as {
      sheetNumber: string;
      items: number;
      overlaps: number;
      outOfBounds: number;
    };
    expect(layout).toEqual({ sheetNumber: "P-508", items: 2, overlaps: 0, outOfBounds: 0 });

    const updated = applyOutput(EMPTY_MODEL, out);
    const tpl = calcSheetTemplate("plumbing.prv_water_hammer");
    expect(tpl).toBeDefined();

    const blocks = Object.values(updated.elements).filter(
      (el) => el.kind === "drawing_item" && el.shape === "field_block" && el.block?.calc?.template === "plumbing.prv_water_hammer",
    );
    expect(blocks).toHaveLength(2);

    for (const blockEl of blocks) {
      if (blockEl.kind !== "drawing_item" || !blockEl.block?.calc) throw new Error("Expected calc block");
      const spec = tpl!.build(updated, {
        options: blockEl.block.calc.options,
      });
      if ("refused" in spec) throw new Error(spec.refused);
      const evaluated = evaluateCalcSheet({ elements: updated.elements }, spec, { tables: { table: () => null }, limits: {} });
      if ("refused" in evaluated) throw new Error(evaluated.refused);
      const rendered = renderCalcSheet(spec, evaluated);
      expect(rendered.unresolved).toEqual([]);
      expect(rendered.text).toContain("PRV STATION & WATER HAMMER SIZING");
      expect(rendered.text).toContain("PASS");
    }
  });

  it("discovers plumbing.prvWaterHammer and preserves existing gasPressurePair discovery", () => {
    expect(searchReference("PRV water hammer arrester", 5).map((h) => h.name)).toContain("plumbing.prvWaterHammer");
    expect(searchReference("PDI-WH 201 water hammer", 5).map((h) => h.name)).toContain("plumbing.prvWaterHammer");
    expect(searchReference("place PRV calc block on sheet", 5).map((h) => h.name)).toContain("plumbing.prvWaterHammerBlock");
    expect(searchReference("pressure drop", 3).map((h) => h.name)).toContain("plumbing.gasPressurePair");
  });
});
