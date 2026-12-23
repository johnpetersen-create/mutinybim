/**
 * @jest-environment node
 *
 * A pipe or duct fitting's finish in 3D. An elbow between two painted straights draws in their finish, without its
 * system's color over it; a finish of its own wins; and painting a run redraws the fittings that follow it, a tap on
 * a trunk included, in the incremental pass as in a fresh one.
 *
 * Fails on the previous code: the elbow kept its system's tint whatever its straights were, and no fitting took a finish.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, commandSchema, planCommit, withUpgradePolicy, type ModelState, type RunFitting } from "@permitzip/bim-kernel";
import { DEFAULT_ELEVATIONS, changedElements, elementSolids, modelSolids, type Solid } from "../src/native-geometry";

beforeAll(() => {
  installFirstPartyAddOns();
});

const FT = 304.8;
const PVC = "plumbing_gas.pvc_white";
const GALV = "mechanical.galvanized_duct";

let n = 0;
function commit(model: ModelState, command: Readonly<Record<string, unknown>>): ModelState {
  const d = withUpgradePolicy(() => true, () => planCommit(model, [], { idempotencyKey: `finish-${++n}`, baseRevision: model.revision, actor: { id: "test", name: "Test", kind: "human" }, command: commandSchema.parse(command) }, () => "2026-12-23T00:00:00.000Z"));
  if (!d.ok) throw new Error(`${String(command.type)}: ${d.error.message}`);
  return d.model;
}
const paint = (m: ModelState, elementIds: readonly string[], materialId: string | null) => commit(m, { type: "set_element_values", elementIds, values: { "material.id": materialId } });

/** An L of condensate pipe, and an L of duct with a round branch tapped off its first leg. */
function ells(): ModelState {
  let m: ModelState = { modelId: "fitting-finish-3d", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = commit(m, { type: "route_run", idPrefix: "P", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 25.4, material: "pvc" }, system: { id: "sys-cond", kind: "condensate", name: "Condensate 1" }, elevationMm: 2700, points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }, { x: 10 * FT, y: 10 * FT }] });
  const supply = { id: "sys-sa", kind: "supply_air", name: "Supply Air 1" };
  m = commit(m, { type: "route_run", idPrefix: "D", levelId: "L1", domain: "duct", size: { shape: "rect", width: 355.6, height: 254 }, system: supply, elevationMm: 3000, points: [{ x: 0, y: 9000 }, { x: 12 * FT, y: 9000 }, { x: 12 * FT, y: 9000 + 12 * FT }] });
  return commit(m, { type: "route_run", idPrefix: "B", levelId: "L1", domain: "duct", size: { shape: "round", diameter: 203.2 }, system: supply, elevationMm: 3000, points: [{ x: 6 * FT, y: 9000 }, { x: 6 * FT, y: 9000 - 8 * FT }], from: { kind: "run_branch", segmentId: "D-s1" } });
}

const fitting = (m: ModelState, prefix: string): RunFitting => {
  const f = Object.values(m.elements).find((el): el is RunFitting => el.kind === "run_fitting" && el.id.startsWith(`${prefix}-`));
  if (!f) throw new Error(`no fitting on ${prefix}`);
  return f;
};
const looks = (m: ModelState, id: string) => {
  const el = m.elements[id];
  if (!el) throw new Error(id);
  return elementSolids(el, undefined, m).map((s) => ({ tint: s.tint, materialId: s.materialId }));
};
const sorted = (solids: readonly Solid[]) => [...solids].sort((a, b) => a.elementId.localeCompare(b.elementId) || a.group.localeCompare(b.group));
const fresh = (m: ModelState) => Object.values(m.elements).flatMap((el) => elementSolids(el, DEFAULT_ELEVATIONS, m));

describe("a fitting's finish in 3D", () => {
  it.each([["P", PVC], ["D", GALV]])("%s: the elbow draws exactly as its two straights do", (prefix, materialId) => {
    const m = ells();
    const id = fitting(m, prefix).id;
    // Nothing painted: the system's color, as before.
    expect(looks(m, id)[0]?.tint).toBeDefined();
    const painted = paint(m, [`${prefix}-s1`, `${prefix}-s2`], materialId);
    expect(looks(painted, `${prefix}-s1`)).toEqual([{ tint: undefined, materialId }]);
    for (const look of looks(painted, id)) expect(look).toEqual({ tint: undefined, materialId });
    // One straight only: today's look.
    expect(looks(paint(m, [`${prefix}-s1`], materialId), id)).toEqual(looks(m, id));
  });

  it("draws a finish of its own over its runs', and its runs' again once cleared", () => {
    const m = paint(ells(), ["P-s1", "P-s2"], PVC);
    const id = fitting(m, "P").id;
    const own = paint(m, [id], GALV);
    for (const look of looks(own, id)) expect(look.materialId).toBe(GALV);
    expect(looks(paint(own, [id], null), id)).toEqual(looks(m, id));
  });

  it("redraws the fittings that follow a run when it is painted, cleared or taken away", () => {
    const m = ells();
    const tap = fitting(m, "B").id;
    let last = m;
    const step = (next: ModelState) => {
      modelSolids(last);
      expect(sorted(modelSolids(next))).toEqual(sorted(fresh(next)));
      last = next;
    };
    step(paint(last, ["B-s1"], GALV));
    // Only the trunk's record changes; the tap on it now agrees on both sides.
    const trunk = paint(last, ["D-s1"], GALV);
    expect(changedElements(last, trunk).changed).toContain(tap);
    step(trunk);
    for (const look of looks(last, tap)) expect(look).toEqual({ tint: undefined, materialId: GALV });
    step(paint(last, ["D-s2"], PVC));
    step(commit(last, { type: "delete_elements", ids: ["D-s2"], policy: "disconnect" }));
    step(paint(last, ["D-s1"], null));
  });
});
