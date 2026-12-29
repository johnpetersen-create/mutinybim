/**
 * @jest-environment node
 *
 * #2823: Architecture open-shelf cabinet (`builtin:open-shelf-cabinet@1`)
 * full acceptance regression — 10 named solid boards, 1200 -> 1500 mm edit,
 * 54 / 53 mm nonpositive refusal, second control instance untouched, rotation
 * invariance, undo/redo, and save/reopen round-trip.
 */
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  planCommit,
  type Changeset,
  resolvedPartSolids,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartInstance,
  type PartTypeElement,
} from "@permitzip/bim-kernel";

function emptyModel(modelId: string): ModelState {
  return { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}
import { PackSet, bindModelPacks, unbindModelPacks } from "@permitzip/bim-kernel/packs";
import { CABINET_PANEL_RECEIPT } from "../src/cabinet-panel-receipt";
import { ARCHITECTURE_PACK, OPEN_SHELF_CABINET_PART_TYPE_ROW, OPEN_SHELF_CABINET_TYPE_ID } from "../src";

const MODEL = "arch-open-shelf-cabinet-test";
const PACKS = PackSet.create([ARCHITECTURE_PACK]);

beforeAll(() => bindModelPacks(MODEL, PACKS));
afterAll(() => unbindModelPacks(MODEL));

function runCmd(model: ModelState, cmd: Command) {
  return withUpgradePolicy(() => true, () => executeCommand(model, cmd));
}

function commit(model: ModelState, cmd: Command): ModelState {
  const res = runCmd(model, cmd);
  if (!res.ok) throw new Error(`Expected commit to succeed for ${cmd.type}, got: ${res.error.code}: ${res.error.message}`);
  return res.model;
}

function solidsOf(model: ModelState, partId: string) {
  const part = model.elements[partId] as PartInstance;
  const type = model.elements[part.typeId] as PartTypeElement;
  return resolvedPartSolids(type.definition, part.values);
}

describe("#2823 builtin:open-shelf-cabinet@1", () => {
  it("matches every panel dimension, stock area, overlap, empty cavity, control instance, rotation, and save/reopen check", () => {
    let m = emptyModel(MODEL);
    m = commit(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    m = commit(m, {
      type: "place_part",
      partId: "cab-1",
      typeId: OPEN_SHELF_CABINET_TYPE_ID,
      partType: OPEN_SHELF_CABINET_PART_TYPE_ROW.entry.definition,
      levelId: "L1",
      position: { x: 0, y: 0 },
      rotationDeg: 0,
      mark: "CAB-1",
    });
    m = commit(m, {
      type: "place_part",
      partId: "cab-2",
      typeId: OPEN_SHELF_CABINET_TYPE_ID,
      levelId: "L1",
      position: { x: 0, y: 3000 },
      rotationDeg: 37,
      mark: "CAB-2",
    });

    const before = solidsOf(m, "cab-1");
    expect(before.unassessed).toHaveLength(0);
    expect(before.overlaps).toHaveLength(0);
    expect(before.solids.map((s) => s.id)).toEqual(["S1", "S2", "B1", "T1", "D1", "F1", "F2", "F3", "F4", "K1"]);
    expect(before.envelopeMm?.size).toEqual([350, 1200, 900]);

    const dims = (r: ReturnType<typeof resolvedPartSolids>) =>
      Object.fromEntries(r.solids.map((s) => [s.id, s.dimensionsMm]));

    expect(dims(before)).toEqual({
      S1: [900, 344, 18],
      S2: [900, 344, 18],
      B1: [1164, 344, 18],
      T1: [1164, 344, 18],
      D1: [864, 344, 18],
      F1: [573, 334, 18],
      F2: [573, 334, 18],
      F3: [573, 334, 18],
      F4: [573, 334, 18],
      K1: [1200, 900, 6],
    });
    expect(before.byThickness).toEqual([
      { thicknessMm: 18, count: 9, areaM2: 2.482776, volumeM3: 0.044689968 },
      { thicknessMm: 6, count: 1, areaM2: 1.08, volumeM3: 0.00648 },
    ]);

    // Cavity stays empty: interior bay point is outside all 10 boards.
    const cavityPoint = [0, -295.5, 150] as const;
    for (const s of before.solids) {
      const c = s.centerMm;
      const sz = s.sizeMm;
      expect(c).toBeDefined();
      expect(sz).toBeDefined();
      if (!c || !sz) continue;
      const inside =
        Math.abs(cavityPoint[0] - c[0]) < sz[0] / 2 - 1e-3 &&
        Math.abs(cavityPoint[1] - c[1]) < sz[1] / 2 - 1e-3 &&
        Math.abs(cavityPoint[2] - c[2]) < sz[2] / 2 - 1e-3;
      expect(inside).toBe(false);
    }

    // Resize CAB-1 width 1200 -> 1500 on the same element ID; CAB-2 stays untouched.
    const resized = commit(m, { type: "set_parameters", id: "cab-1", scope: "instance", values: { width: 1500 } });
    expect(resized.elements[asElementId("cab-1")]?.id).toBe("cab-1");

    const template = CABINET_PANEL_RECEIPT.template;
    if (!template) throw new Error("No panel receipt");
    const receipt = (model: ModelState) => CABINET_PANEL_RECEIPT.evaluate(model, {
      kind: CABINET_PANEL_RECEIPT.kind, elementId: "cab-1", template,
    });
    const log: Changeset[] = [];
    let current = m;
    const save = (command: Command): number => {
      const result = withUpgradePolicy(() => true, () => planCommit(current, [], {
        idempotencyKey: `edit-cabinet-${log.length}`, baseRevision: current.revision, actor: { id: "maker", name: "Maker", kind: "human" },
        command, clientSessionId: "joinery",
      }, () => "2026-10-19T00:00:00.000Z", log));
      if (!result.ok) throw new Error(result.error.message);
      current = result.model;
      log.push(result.changeset);
      return result.changeset.revision;
    };
    expect(receipt(m).footer).toContain("2.482776");
    const revision = save({ type: "set_parameters", id: "cab-1", scope: "instance", values: { width: 1500 } });
    expect(receipt(current).footer).toContain("2.889576");
    const undone = save({ type: "undo", revision });
    expect(receipt(current)).toEqual(receipt(m));
    save({ type: "undo", revision: undone });
    expect(receipt(current)).toEqual(receipt(resized));
    expect(receipt(current).grid.rows.find(row => row[0] === "F1")?.slice(2, 5)).toEqual(["723", "334", "18"]);
    expect(solidsOf(current, "cab-2")).toEqual(solidsOf(m, "cab-2"));
    const after = solidsOf(resized, "cab-1");
    expect(after.overlaps).toHaveLength(0);
    expect(after.solids.map((s) => s.id)).toEqual(["S1", "S2", "B1", "T1", "D1", "F1", "F2", "F3", "F4", "K1"]);
    expect(after.envelopeMm?.size).toEqual([350, 1500, 900]);
    expect(dims(after)).toEqual({
      S1: [900, 344, 18],
      S2: [900, 344, 18],
      B1: [1464, 344, 18],
      T1: [1464, 344, 18],
      D1: [864, 344, 18],
      F1: [723, 334, 18],
      F2: [723, 334, 18],
      F3: [723, 334, 18],
      F4: [723, 334, 18],
      K1: [1500, 900, 6],
    });
    const changedIds = after.solids
      .filter((s, i) => JSON.stringify(s.dimensionsMm) !== JSON.stringify(before.solids[i]?.dimensionsMm))
      .map((s) => s.id);
    expect(changedIds).toEqual(["B1", "T1", "F1", "F2", "F3", "F4", "K1"]);
    expect(after.byThickness).toEqual([
      { thicknessMm: 18, count: 9, areaM2: 2.889576, volumeM3: 0.052012368 },
      { thicknessMm: 6, count: 1, areaM2: 1.35, volumeM3: 0.0081 },
    ]);

    // Second instance CAB-2 is untouched and rotated 37 deg, yet local sizes stay identical.
    const control = solidsOf(resized, "cab-2");
    expect(dims(control)).toEqual(dims(before));
    expect(control.byThickness).toEqual(before.byThickness);

    // Refuses 54 mm (zero shelf) and 53 mm (-0.5 mm shelf) without clamping or mutating CAB-1.
    expect(runCmd(resized, { type: "set_parameters", id: "cab-1", scope: "instance", values: { width: 54 } }).ok).toBe(false);
    expect(runCmd(resized, { type: "set_parameters", id: "cab-1", scope: "instance", values: { width: 53 } }).ok).toBe(false);
    expect(runCmd(resized, { type: "set_parameters", id: "cab-1", scope: "instance", values: { height: 36 } }).ok).toBe(false);
    // Positive boards alone do not guarantee that the shelves leave three clear openings.
    const impossible: readonly Record<string, number>[] = [{ height: 72 }, { height: 71 }, { stock_thickness: 226 }, { depth: 16 }];
    for (const values of impossible) {
      expect(runCmd(resized, { type: "set_parameters", id: "cab-1", scope: "instance", values }).ok).toBe(false);
    }
    expect(runCmd(resized, { type: "set_parameters", id: "cab-1", scope: "instance", values: { height: 75 } }).ok).toBe(true);
    expect((resized.elements["cab-1"] as PartInstance).values.width).toBe(1500);

    // JSON save/reopen preserves exact IDs, values, and resolved solids.
    const reloaded = JSON.parse(JSON.stringify(resized)) as ModelState;
    expect(receipt(reloaded)).toEqual(receipt(resized));
    expect(dims(solidsOf(reloaded, "cab-1"))).toEqual(dims(after));
    expect(dims(solidsOf(reloaded, "cab-2"))).toEqual(dims(before));
  });
});
