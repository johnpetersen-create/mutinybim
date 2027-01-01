/**
 * @jest-environment node
 *
 * Script-kit tests for `plumbing.dhwRecirculationLoop` and
 * `plumbing.dhwRecirculationLoopBlock`: pack decoupling, option validation
 * (including nested `segments[i]`), unit conversions, live sheet block
 * placement, discovery, and runnable example execution.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import {
  checkScriptOutput,
  defineScript,
  documents,
  plumbing,
  resolveValues,
  runScript,
  searchReference,
  sliceModel,
  units,
  type ScriptContext,
  type ScriptDefinition,
} from "@permitzip/bim-script";
import dhwRecircExample from "../examples/dhw-recirculation-loop";

installFirstPartyAddOns();

function emptyModel(): ModelState {
  return {
    modelId: "dhw-recirc-kit-test",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function applyOutput(model: ModelState, output: Awaited<ReturnType<typeof runScript>>): ModelState {
  if (output.kind !== "edits") return model;
  let current = model;
  withUpgradePolicy(
    () => true,
    () => {
      for (const batch of output.batches) {
        for (const cmd of batch.commands) {
          const res = executeCommand(current, cmd);
          if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.message}`);
          current = res.model;
        }
      }
    },
  );
  return current;
}

const features = serverProtocol().features;

async function exec(script: ScriptDefinition, model = emptyModel()) {
  const slice = sliceModel(model, script.manifest.reads, [], features);
  const output = await runScript(script, {
    slice,
    values: resolveValues(script.manifest),
    scriptHash: "sha256:dhw-recirc-kit",
  });
  const check = checkScriptOutput(model, output, { features, pictures: false });
  return { output, check, model: check.ok ? applyOutput(model, output) : model };
}

describe("plumbing.dhwRecirculationLoop & dhwRecirculationLoopBlock kit helpers", () => {
  it("refuses misspelled top-level and nested segments[i] options before calling ctx.calc", () => {
    const calc = jest.fn();
    const ctx = { edit: () => undefined, id: () => "x", report: () => undefined, calc } as unknown as ScriptContext;
    const validSeg = { id: "S-1", nominalSizeIn: 1 as const, length: 100, pipeMaterial: "copper_l" as const, insulationThicknessIn: 1 as const };

    expect(() => plumbing.dhwRecirculationLoop(ctx, { supplyTmp: 140, segments: [validSeg] } as never)).toThrow(/supplyTmp/);
    expect(() =>
      plumbing.dhwRecirculationLoop(ctx, {
        segments: [{ ...validSeg, pipeMat: "copper_l" } as never],
      }),
    ).toThrow(/segments\[0\].*pipeMat/);
    expect(() => plumbing.dhwRecirculationLoopBlock({ mrk: "RP-1", segments: [validSeg] } as never)).toThrow(/mrk/);
    expect(() =>
      plumbing.dhwRecirculationLoopBlock({
        segments: [{ ...validSeg, insThick: 1 } as never],
      }),
    ).toThrow(/segments\[0\].*insThick/);
    expect(calc).not.toHaveBeenCalled();
  });

  it("converts Measure inputs (ft, degC/degF) and matches direct calculation", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["plumbing.dhw_recirculation_loop"] },
      parameters: {},
      run(ctx) {
        const res = plumbing.dhwRecirculationLoop(ctx, {
          loopName: "Metric-converted Hotel Loop",
          supplyTemp: units.of("temperature", 60, "degC"), // 140 °F
          allowableDeltaTF: 10,
          staticBalancingLoss: units.ft(5),
          segments: [
            { id: "S-MAIN", nominalSizeIn: 2, length: units.ft(250), pipeMaterial: "copper_l", insulationThicknessIn: 1.5, ambientTemp: units.of("temperature", 70, "degF"), segmentRole: "supply_main" },
            { id: "S-RISER", nominalSizeIn: 1.25, length: units.ft(150), pipeMaterial: "copper_l", insulationThicknessIn: 1, segmentRole: "supply_riser" },
            { id: "R-RISER", nominalSizeIn: 0.75, length: units.ft(150), pipeMaterial: "copper_l", insulationThicknessIn: 1, segmentRole: "return_riser" },
            { id: "R-MAIN", nominalSizeIn: 0.75, length: units.ft(250), pipeMaterial: "copper_l", insulationThicknessIn: 1, segmentRole: "return_main" },
          ],
        });
        if (!res.ok) throw new Error(res.reason);
        ctx.report("values", Object.fromEntries(res.run.values.map((v) => [v.key, v.value])));
      },
    });
    const { output, check } = await exec(script);
    expect(check.ok).toBe(true);
    const values = output.report?.find((r) => r.label === "values")?.value as Record<string, unknown>;
    expect(values.status).toBe("pass");
    expect(values.total_heat_loss_btuh).toBeCloseTo(6638.45, 0);
    expect(values.required_pump_gpm).toBeCloseTo(1.346, 2);
    expect(values.total_dynamic_head_ft).toBeCloseTo(8.434, 2);
  });

  it("runs the dhw-recirculation-loop example and places a clean live calc block on P-509", async () => {
    const { output, check, model } = await exec(dhwRecircExample);
    expect(check.ok).toBe(true);
    const summary = output.report?.find((r) => r.label === "DHW Recirculation Loop Summary")?.value as Record<string, unknown>;
    expect(summary).toMatchObject({
      status: "pass",
      insulationCompliant: true,
      velocityCompliant: true,
    });

    const sheet = Object.values(model.elements).find((e) => e.kind === "sheet" && e.number === "P-509");
    expect(sheet).toBeDefined();
    const layoutScript = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "viewport", "view", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const inspect = documents.inspectSheetLayout(ctx, "P-509");
        ctx.report("layout", {
          overlaps: inspect.overlaps.length,
          outOfBounds: inspect.outOfBounds.length,
          itemCount: inspect.items.length,
        });
      },
    });
    const after = await exec(layoutScript, model);
    expect(after.check.ok).toBe(true);
    expect(after.output.report?.[0]?.value).toEqual({ overlaps: 0, outOfBounds: 0, itemCount: 1 });
  });

  it("discovers plumbing.dhwRecirculationLoop and plumbing.dhwRecirculationLoopBlock cleanly without hurting gasPressurePair", () => {
    expect(searchReference("DHW recirculation pump head loss", 3).map((h) => h.name)).toContain("plumbing.dhwRecirculationLoop");
    expect(searchReference("copper hot water return velocity erosion corrosion", 3).map((h) => h.name)).toContain("plumbing.dhwRecirculationLoop");
    expect(searchReference("place DHW recirculation loop calc block on sheet", 3).map((h) => h.name)).toContain("plumbing.dhwRecirculationLoopBlock");
    expect(searchReference("pressure drop", 3).map((h) => h.name)).toContain("plumbing.gasPressurePair");
    expect(searchReference("which PDF pages are linked", 3).map((h) => h.name)).toContain("documents.underlays");
  });
});
