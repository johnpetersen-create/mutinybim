/** @jest-environment node */
import { asElementId, commandSchema, elementsOfKind, insertPartOnRun, partClearances, slopeInPerFt, withUpgradePolicy, type Command } from "@permitzip/bim-kernel";
import { isPackRefusal } from "@permitzip/bim-kernel/packs";
import { cleanoutInlineType } from "../src";
import { DrainageBuilding, FT } from "../../bim-kernel/__tests__/drainage-fixtures";

function drain() {
  const b = new DrainageBuilding();
  const system = { id: "sys", kind: "sanitary" as const, name: "Drain" };
  const size = { shape: "pipe" as const, nominalMm: 76.2, material: "pvc" as const };
  b.ok({ type: "route_run", domain: "pipe", idPrefix: "trunk", levelId: "lvl-1", size, system, elevationMm: -900,
    points: [{ x: 0, y: 0 }, { x: 0, y: 16 * FT }], slopeInPerFt: 0.125, flow: "against_points", capEnd: true });
  b.ok({ type: "route_run", domain: "pipe", idPrefix: "branch", levelId: "lvl-1", size, system, elevationMm: -900,
    from: { kind: "run_branch", segmentId: "trunk-s1" }, points: [{ x: 0, y: 4 * FT }, { x: -6 * FT, y: 4 * FT }], flow: "against_points" });
  const type = cleanoutInlineType(3, "pvc")!;
  const plan = insertPartOnRun(b.head, { runId: asElementId("trunk-s1"), atMm: 14 * FT, partDefinitionId: type.typeId, partType: type.definition, idPrefix: "inline" });
  if (isPackRefusal(plan)) throw new Error(plan.refused);
  for (const step of plan) b.ok(step);
  return b;
}

const trim = { type: "trim_extend_runs", mode: "axis", primaryId: "trunk-s1", end: "end", byMm: -Math.hypot(6 * FT, 0.75 * 25.4), idPrefix: "shorter" } as const;
const command = (cap: string, byMm = trim.byMm): Command => commandSchema.parse({ ...trim, byMm, carryToCapId: cap });

it("carries a connected inline cleanout, sloped spools and cap as one cutback with the branch held", () => withUpgradePolicy(() => true, () => {
  const b = drain();
  const initial = b.head;
  const before = elementsOfKind(initial.elements, "part")[0]!;
  const cap = elementsOfKind(initial.elements, "run_fitting").find(f => f.fittingType === "cap")!;
  const run = elementsOfKind(initial.elements, "run_segment").find(s => s.id === "trunk-s1")!;
  const [zone] = partClearances(initial, before);
  const after = b.ok(command(cap.id));
  const part = elementsOfKind(after.elements, "part")[0]!;
  expect(part.links).toEqual(before.links);
  expect(part.position.y).toBeCloseTo(before.position.y - 6 * FT, 2);
  expect(part.offsetMm).toBeCloseTo(before.offsetMm - 19.05, 2);
  expect(partClearances(after, part)[0]!.corners[0].y).toBeCloseTo(zone!.corners[0].y - 6 * FT, 2);
  const moved = elementsOfKind(after.elements, "run_fitting").find(f => f.id === cap.id)!;
  expect(moved.position.y).toBeCloseTo(10 * FT, 2);
  expect(moved.position.z).toBeCloseTo(cap.position.z - 19.05, 2);
  expect(after.elements[run.branches[0]!]).toEqual(initial.elements[run.branches[0]!]);
  expect(after.elements["branch-s1"]).toEqual(initial.elements["branch-s1"]);
  for (const seg of elementsOfKind(initial.elements, "run_segment")) {
    const next = after.elements[seg.id];
    if (next?.kind !== "run_segment") throw new Error("lost segment");
    expect(next.links).toEqual(seg.links);
    expect(slopeInPerFt(next)).toBeCloseTo(slopeInPerFt(seg), 4);
  }
}));

it("requires an explicit matching cap and refuses cutting through the takeoff without touching the model", () => withUpgradePolicy(() => true, () => {
  const b = drain();
  const saved = b.head;
  const cap = elementsOfKind(saved.elements, "run_fitting").find(f => f.fittingType === "cap")!;
  expect(b.try(trim)).toMatch(/joins/);
  expect(b.try(command("wrong-cap"))).toMatch(/cap/i);
  expect(b.try(command(cap.id, -11 * FT))).toMatch(/cuts through/);
  expect(b.head).toBe(saved);
}));
