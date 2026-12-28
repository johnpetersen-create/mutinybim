/** @jest-environment node */
import { executeCommand, previewCreationPhase, previewDemolitionPhase, withUpgradePolicy, type Command, type ModelState } from "../src";
import { modelWith, wall } from "./a13b-fixtures";

// Phases in order: Existing, Clearing (phase-esc-1), New Construction (phase-new).
function fixture(): ModelState {
  const walls = ["eligible", "held", "already", "pinned", "late"].map((id, i) => wall(id, { x: 0, y: i * 1200 }, { x: 5000, y: i * 1200 }));
  let model = modelWith(walls);
  const steps: readonly Command[] = [
    { type: "create_phase", phaseId: "phase-esc-1", name: "Clearing", after: "phase-existing" },
    { type: "create_group", groupId: "locked-group", name: "Hold" },
    { type: "assign_elements_to_group", groupId: "locked-group", ids: ["held"] },
    { type: "set_element_phases", ids: ["eligible", "held", "pinned"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" },
    { type: "set_element_phases", ids: ["already"], phaseCreated: "phase-esc-1", phaseDemolished: "phase-new" },
    { type: "set_element_phases", ids: ["late"], phaseCreated: "phase-new" },
    { type: "lock_group", groupId: "locked-group", locked: true },
    { type: "lock_elements", elementIds: ["pinned"], state: "existing", reason: "Surveyed" },
  ];
  for (const command of steps) {
    const next = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!next.ok) throw new Error(next.error.message);
    model = next.model;
  }
  return model;
}

const statusOf = (rows: readonly { id: string; status: string }[]) => Object.fromEntries(rows.map((r) => [r.id, r.status]));

it("reviews Built in: one row per record with a reason, and a command that changes only phaseCreated", () => {
  const model = fixture();
  const review = previewCreationPhase(model, ["eligible", "held", "already", "pinned", "L1", "missing", "eligible"], "phase-esc-1");
  if (!review.ok || !review.command) throw new Error("Expected an eligible subset");
  expect(review).toMatchObject({ total: 6, field: "phaseCreated", phaseName: "Clearing", eligible: 1, unchanged: 1, locked: 2, unavailable: 2, phaseOrder: 0 });
  expect(review.command).toEqual({ type: "set_element_phases", ids: ["eligible"], phaseCreated: "phase-esc-1" });
  expect(statusOf(review.rows)).toEqual({ eligible: "eligible", held: "locked", already: "already_set", pinned: "locked", L1: "unavailable", missing: "unavailable" });
  for (const row of review.rows) if (row.status !== "eligible") expect(row.reason).toEqual(expect.any(String));
  expect(review.rows.find((r) => r.id === "held")?.reason).toMatch(/locked group "Hold"/);
  expect(review.rows.find((r) => r.id === "pinned")?.reason).toMatch(/existing conditions \(Surveyed\)/);

  const before = model.elements.eligible;
  const result = executeCommand(model, review.command);
  if (!result.ok) throw new Error(result.error.message);
  expect(result.changedIds).toEqual(["eligible"]);
  expect(result.model.elements.eligible).toEqual({ ...before, phaseCreated: "phase-esc-1" });
  for (const id of ["held", "already", "pinned", "late", "L1"]) expect(result.model.elements[id]).toBe(model.elements[id]);
});

it("reviews Demolished in: leaves out a record that would be demolished before it is created", () => {
  const model = fixture();
  const review = previewDemolitionPhase(model, ["eligible", "held", "already", "late", "L1"], "phase-existing");
  if (!review.ok || !review.command) throw new Error("Expected an eligible subset");
  expect(review).toMatchObject({ total: 5, field: "phaseDemolished", phaseName: "Existing", eligible: 1, unchanged: 0, locked: 1, unavailable: 1, phaseOrder: 2 });
  expect(statusOf(review.rows)).toEqual({ eligible: "eligible", held: "locked", already: "phase_order", late: "phase_order", L1: "unavailable" });
  expect(review.rows.find((r) => r.id === "already")?.reason).toMatch(/can't be demolished in "Existing"/);
  expect(review.command).toEqual({ type: "set_element_phases", ids: ["eligible"], phaseDemolished: "phase-existing" });
  const result = executeCommand(model, review.command);
  if (!result.ok) throw new Error(result.error.message);
  expect(result.changedIds).toEqual(["eligible"]);
  expect(result.model.elements.eligible).toEqual({ ...model.elements.eligible, phaseDemolished: "phase-existing" });
});

it("clears Demolished in with null and keeps Built in", () => {
  const model = fixture();
  const review = previewDemolitionPhase(model, ["eligible", "already", "late"], null);
  if (!review.ok || !review.command) throw new Error("Expected an eligible subset");
  expect(review).toMatchObject({ phaseName: "Not demolished", eligible: 2, unchanged: 1 });
  expect(review.rows.find((r) => r.id === "late")).toEqual({ id: "late", status: "already_set", reason: "It is not demolished." });
  const result = executeCommand(model, review.command);
  if (!result.ok) throw new Error(result.error.message);
  expect(result.changedIds).toEqual(["eligible", "already"]);
  const { phaseDemolished: _gone, ...kept } = model.elements.eligible as { phaseDemolished?: string };
  expect(result.model.elements.eligible).toEqual(kept);
  expect(result.model.elements.already).toMatchObject({ phaseCreated: "phase-esc-1" });
  expect(result.model.elements.already).not.toHaveProperty("phaseDemolished");
});

it("offers no edit when nothing can change, and refuses a missing phase or an empty Built in", () => {
  const model = fixture();
  expect(previewCreationPhase(model, ["already", "held"], "phase-esc-1")).toMatchObject({ ok: true, command: null, eligible: 0, unchanged: 1, locked: 1 });
  expect(previewCreationPhase(model, ["eligible"], "gone")).toEqual({ ok: false, message: expect.stringMatching(/no longer available/) });
  expect(previewDemolitionPhase(model, ["eligible"], "gone")).toEqual({ ok: false, message: expect.stringMatching(/no longer available/) });
  expect(previewCreationPhase(model, ["eligible"], null as unknown as string)).toEqual({ ok: false, message: expect.stringMatching(/Choose a phase/) });
});

it("preserves the unreviewed stored phase and does not claim it as an authored edit", () => {
  const model = modelWith([
    wall("old", { x: 0, y: 0 }, { x: 5000, y: 0 }, { phaseCreated: "phase-new" }),
    wall("legacy", { x: 0, y: 2000 }, { x: 5000, y: 2000 }, { phaseDemolished: "phase-no-longer-loaded" }),
  ]);
  for (const [id, review, field, value] of [
    ["old", previewDemolitionPhase(model, ["old"], "phase-new"), "phaseDemolished", "phase-new"],
    ["legacy", previewCreationPhase(model, ["legacy"], "phase-existing"), "phaseCreated", "phase-existing"],
  ] as const) {
    if (!review.ok || !review.command) throw new Error("Expected an eligible record");
    const result = executeCommand(model, review.command);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.authored).toEqual([{ elementId: id, field: `org.${field}`, value }]);
    expect(result.model.elements[id]).toEqual({ ...model.elements[id], [field]: value });
  }
});

it("requires an explicit list and does not turn a string or prototype property into model ids", () => {
  const model = modelWith([wall("a", { x: 0, y: 0 }, { x: 5000, y: 0 })]);
  for (const invalid of ["abc", [1], null, ["  "], new Array<string>(1)]) {
    expect(previewCreationPhase(model, invalid as readonly string[], "phase-existing")).toMatchObject({ ok: false });
  }
  expect(previewCreationPhase(model, ["constructor", "__proto__", "a"], "phase-existing")).toMatchObject({
    ok: true, unavailable: 2, command: { ids: ["a"] },
  });
});

it("uses the existing group and phase command limit on distinct ids, including selections larger than 64", () => {
  const ids = Array.from({ length: 65 }, (_, i) => `wall-${i}`);
  const model = modelWith(ids.map((id, i) => wall(id, { x: 0, y: 1000 * i }, { x: 5000, y: 1000 * i })));
  for (const size of [64, 65]) {
    const selected = ids.slice(0, size);
    expect(previewCreationPhase(model, selected, "phase-existing")).toMatchObject({ ok: true, eligible: size, command: { ids: selected } });
  }
  const limit = Array.from({ length: 50_000 }, (_, i) => `wall-${i}`);
  expect(previewDemolitionPhase(model, [...limit, ids[0]!], "phase-new")).toMatchObject({ ok: true, total: 50_000, eligible: 65 });
  expect(previewCreationPhase(model, [...limit, "extra"], "phase-existing")).toMatchObject({ ok: false, message: expect.stringContaining("50,000") });
});
