/** @jest-environment node */
import { executeCommand, previewGroupAssignment, withUpgradePolicy, type Command, type ModelState } from "../src";
import { modelWith, wall } from "./a13b-fixtures";

function fixture(): ModelState {
  const walls = ["eligible", "held", "already", "element-lock"].map((id, i) => wall(id, { x: 0, y: i * 1200 }, { x: 5000, y: i * 1200 }));
  let model = modelWith(walls);
  const steps: readonly Command[] = [
    { type: "create_group", groupId: "target", name: "Target" },
    { type: "create_group", groupId: "locked-group", name: "Hold" },
    { type: "assign_elements_to_group", groupId: "target", ids: ["already"] },
    { type: "assign_elements_to_group", groupId: "locked-group", ids: ["held"] },
    { type: "set_element_phases", ids: ["eligible"], phaseCreated: "phase-existing" },
    { type: "lock_group", groupId: "locked-group", locked: true },
    { type: "set_element_locks", ids: ["element-lock"], locked: true },
  ];
  for (const command of steps) {
    const next = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!next.ok) throw new Error(next.error.message);
    model = next.model;
  }
  return model;
}

it("reports and excludes incompatible, missing, locked and already assigned records, then changes only groupId", () => {
  const model = fixture();
  const reviewed = previewGroupAssignment(model, ["eligible", "held", "already", "element-lock", "L1", "missing", "eligible"], "target");
  if (!reviewed.ok || !reviewed.command) throw new Error("Expected an eligible subset");
  expect(reviewed).toMatchObject({ total: 6, unchanged: 1, locked: 2, unavailable: 2, command: { ids: ["eligible"], groupId: "target" } });
  expect(reviewed.rows.map((r) => [r.id, r.status])).toEqual([
    ["eligible", "eligible"],
    ["held", "locked"],
    ["already", "already_set"],
    ["element-lock", "locked"],
    ["L1", "unavailable"],
    ["missing", "unavailable"],
  ]);
  expect(reviewed.rows.find((r) => r.id === "already")?.reason).toBe('It is already in "Target".');
  expect(reviewed.rows.find((r) => r.id === "eligible")).not.toHaveProperty("reason");
  const before = model.elements.eligible;
  expect(before).toMatchObject({ phaseCreated: "phase-existing" });
  expect(before?.groupId).toBeUndefined();
  const result = executeCommand(model, reviewed.command);
  if (!result.ok) throw new Error(result.error.message);
  expect(result.changedIds).toEqual(["eligible"]);
  expect(result.model.elements.eligible).toEqual({ ...before, groupId: "target" });
  for (const id of ["held", "already", "element-lock", "L1"]) expect(result.model.elements[id]).toBe(model.elements[id]);
  expect(model.elements.eligible).toBe(before);
});

it("offers no edit if no selected record needs or can take a change, and refuses a locked or missing destination", () => {
  const model = fixture();
  expect(previewGroupAssignment(model, ["already", "held"], "target")).toMatchObject({ ok: true, command: null, unchanged: 1, locked: 1 });
  expect(previewGroupAssignment(model, ["eligible"], "locked-group")).toEqual({ ok: false, message: expect.stringMatching(/locked/) });
  expect(previewGroupAssignment(model, ["eligible"], "missing")).toEqual({ ok: false, message: expect.stringMatching(/no longer available/) });
});
