/** @jest-environment node */
import { asElementId } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { danglingReferences, entityCounts, readStep } from "../src";

function planCuts(phaseId: string, hiddenElementIds: string[]) {
  const m = twoLevels("ifc-plan-cuts");
  m.ok({ type: "create_element", elementId: "wall", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 8000, y: 0 } } });
  m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "wall", s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  m.ok({ type: "set_element_phases", ids: ["wall", "door"], phaseCreated: "phase-existing" });
  m.ok({ type: "create_hosted", elementId: "window", kind: "opening", openingType: "window", hostId: "wall", s: 5000, side: 1, size: { widthMm: 1200, heightMm: 1200 } });
  m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 50, phaseId, hiddenElementIds, cropView: false } });
  const out = exportTo("ifc", {
    model: m.head,
    project: { id: "plan-cuts", name: "Plan cuts" },
    timeStamp: "2026-12-29T00:00:00Z",
    scope: { kind: "view", viewId: asElementId("plan") },
  });
  const file = readStep(new TextDecoder().decode(out.bytes));
  expect(danglingReferences(file)).toEqual([]);
  return entityCounts(file);
}

it("includes the other cuts of a wall brought into the IFC view by its visible door", () => {
  expect(planCuts("phase-new", ["wall", "window"])).toMatchObject({ IFCDOOR: 1, IFCWINDOW: 1, IFCRELVOIDSELEMENT: 2 });
});

it("does not cut an existing wall with a future window in an earlier IFC view", () => {
  const counts = planCuts("phase-existing", []);
  expect(counts.IFCWINDOW ?? 0).toBe(0);
  expect(counts).toMatchObject({ IFCDOOR: 1, IFCRELVOIDSELEMENT: 1 });
});
