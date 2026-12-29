/**
 * @jest-environment node
 *
 * #2823: End-to-end script kit verification of `parts.solids` and the
 * `open-shelf-cabinet` public runnable example (plan, elevation, locked iso,
 * control instance, and geometry-backed panel receipt).
 */
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, bindModelPacks, unbindModelPacks } from "@permitzip/bim-kernel/packs";
import { ARCHITECTURE_PACK } from "@permitzip/bim-pack-architecture";
import { serverProtocol } from "@permitzip/bim-sync";
import { runScript, ScriptRunError, sliceModel } from "../src";
import openShelfCabinet from "../examples/open-shelf-cabinet";

const MODEL = "open-shelf-cabinet-script-test";
const PACKS = PackSet.create([ARCHITECTURE_PACK]);
const FEATURES = serverProtocol().features;

beforeAll(() => bindModelPacks(MODEL, PACKS));
afterAll(() => unbindModelPacks(MODEL));

function emptyModel(modelId: string): ModelState {
  return { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

describe("#2823 open-shelf-cabinet script example and parts.solids", () => {
  it("runs cleanly, resizes CAB-1 1200 -> 1500 mm, keeps rotated CAB-2 untouched, and creates native plan/elevation/locked iso on A-915", async () => {
    let model = emptyModel(MODEL);
    const lvl = executeCommand(model, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    if (!lvl.ok) throw new Error(lvl.error.message);
    model = lvl.model;

    const slice = sliceModel(model, openShelfCabinet.manifest.reads, [], FEATURES);
    const result = await runScript(openShelfCabinet, { slice, values: { widthMm: 1500 }, scriptHash: "open-shelf-cabinet-test" });
    expect(result.kind).toBe("edits");
    if (result.kind !== "edits") return;

    const report = result.report?.find((r) => r.label === "CAB-1 panel receipt")?.value as {
      partId: string;
      before: { byThickness: Array<{ thicknessMm: number; count: number; areaM2: number }>; overlaps: number; boards: Array<{ id: string; l: number; w: number; t: number }> };
      after: { byThickness: Array<{ thicknessMm: number; count: number; areaM2: number }>; overlaps: number; boards: Array<{ id: string; l: number; w: number; t: number }> };
      controlUntouched: { rotationDeg: number; byThickness: Array<{ thicknessMm: number; count: number; areaM2: number }>; overlaps: number };
    };
    expect(report).toBeDefined();
    expect(report.before.overlaps).toBe(0);
    expect(report.after.overlaps).toBe(0);
    expect(report.controlUntouched.overlaps).toBe(0);
    expect(report.controlUntouched.rotationDeg).toBe(30);
    expect(report.before.byThickness).toEqual([
      { thicknessMm: 18, count: 9, areaM2: 2.482776 },
      { thicknessMm: 6, count: 1, areaM2: 1.08 },
    ]);
    expect(report.after.byThickness).toEqual([
      { thicknessMm: 18, count: 9, areaM2: 2.889576 },
      { thicknessMm: 6, count: 1, areaM2: 1.35 },
    ]);
    expect(report.controlUntouched.byThickness).toEqual(report.before.byThickness);

    // Apply all commands through the kernel and verify native views + sheet exist.
    let applied = model;
    const cmds = result.batches.flatMap((b) => b.commands);
    expect(cmds.length).toBeGreaterThan(0);
    for (const cmd of cmds) {
      const r = withUpgradePolicy(() => true, () => executeCommand(applied, cmd));
      if (!r.ok) throw new Error(`Command ${cmd.type} failed: ${r.error.message}`);
      applied = r.model;
    }
    const views = Object.values(applied.elements).filter((e) => e.kind === "view");
    expect(views.map((v) => v.viewType).sort()).toEqual(["elevation", "floor_plan", "schedule", "three_d"]);
    expect(views.find(v => v.viewType === "schedule")?.props?.formSchedule).toMatchObject({
      kind: "architecture.cabinet_panels", elementId: report.partId,
    });
    const iso = views.find((v) => v.viewType === "three_d");
    expect(iso?.props?.locked).toBe(true);
    const sheets = Object.values(applied.elements).filter((e) => e.kind === "sheet" && e.number === "A-915");
    expect(sheets).toHaveLength(1);
  });

  it("refuses impossible width (54 mm) when passed to set_parameters inside a script", async () => {
    let model = emptyModel(MODEL);
    const lvl = executeCommand(model, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    if (!lvl.ok) throw new Error(lvl.error.message);
    model = lvl.model;

    const slice = sliceModel(model, openShelfCabinet.manifest.reads, [], FEATURES);
    await expect(runScript(openShelfCabinet, { slice, values: { widthMm: 54 }, scriptHash: "open-shelf-cabinet-bad" })).rejects.toThrow(ScriptRunError);
  });
});
