/** @jest-environment node */
import { MAX_FIELD_REVIEW_IDS, executeCommand, previewInstanceField, withUpgradePolicy, type Command, type ModelState } from "../src";
import { modelWith, wall } from "./a13b-fixtures";

const ACOUSTIC = "architecture.acoustic_rating";
const EXTERNAL = "architecture.is_external";

function fixture(): ModelState {
  const walls = ["eligible", "held", "already", "pinned", "other"].map((id, i) => wall(id, { x: 0, y: i * 1200 }, { x: 5000, y: i * 1200 }));
  let model = modelWith(walls);
  const steps: readonly Command[] = [
    { type: "set_element_values", elementIds: ["already"], values: { [ACOUSTIC]: "STC 50" } },
    { type: "set_element_values", elementIds: ["eligible", "other"], values: { [EXTERNAL]: true } },
    { type: "create_group", groupId: "locked-group", name: "Hold" },
    { type: "assign_elements_to_group", groupId: "locked-group", ids: ["held"] },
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
const run = (model: ModelState, command: Command) => withUpgradePolicy(() => true, () => executeCommand(model, command));

it("reviews one field on a mixed selection: a row and reason for each record, and a command that changes only that field", () => {
  const model = fixture();
  const review = withUpgradePolicy(() => true, () => previewInstanceField(model, ["eligible", "held", "already", "pinned", "L1", "missing", "eligible"], ACOUSTIC, "STC 50"));
  if (!review.ok || !review.command) throw new Error("Expected an eligible subset");
  expect(review).toMatchObject({ total: 6, field: ACOUSTIC, eligible: 1, unchanged: 1, locked: 2, unavailable: 1, incompatible: 1, refused: 0 });
  expect(review.command).toEqual({ type: "set_element_values", elementIds: ["eligible"], values: { [ACOUSTIC]: "STC 50" } });
  expect(statusOf(review.rows)).toEqual({ eligible: "eligible", held: "locked", already: "already_set", pinned: "locked", L1: "incompatible", missing: "unavailable" });
  for (const row of review.rows) if (row.status !== "eligible") expect(row.reason).toEqual(expect.any(String));
  expect(review.rows.find((r) => r.id === "held")?.reason).toMatch(/locked group "Hold"/);
  expect(review.rows.find((r) => r.id === "pinned")?.reason).toMatch(/existing conditions \(Surveyed\)/);
  expect(review.rows.find((r) => r.id === "L1")?.reason).toMatch(/isn't a registered field of a gen\.level/);

  // Applying it changes the eligible wall's one value and no other record or field.
  const result = run(model, review.command);
  if (!result.ok) throw new Error(result.error.message);
  expect(result.changedIds).toEqual(["eligible"]);
  const before = model.elements.eligible as { values?: Record<string, unknown> };
  expect(result.model.elements.eligible).toMatchObject({ values: { ...before.values, [ACOUSTIC]: "STC 50" } });
  for (const id of ["held", "already", "pinned", "other", "L1"]) expect(result.model.elements[id]).toBe(model.elements[id]);
});

it("clears a record's own value with null and keeps its other values", () => {
  const model = fixture();
  const review = withUpgradePolicy(() => true, () => previewInstanceField(model, ["eligible", "other", "already"], EXTERNAL, null));
  if (!review.ok || !review.command) throw new Error("Expected an eligible subset");
  expect(review).toMatchObject({ eligible: 2, unchanged: 1 });
  expect(review.rows.find((r) => r.id === "already")).toEqual({ id: "already", status: "already_set", reason: "It has no value of its own." });
  const result = run(model, review.command);
  if (!result.ok) throw new Error(result.error.message);
  expect(result.changedIds).toEqual(["eligible", "other"]);
  expect(result.model.elements.eligible).not.toHaveProperty(["values", EXTERNAL]);
});

it("leaves out a value that doesn't fit the field, and refuses an unknown field or a value of no type", () => {
  const model = fixture();
  expect(previewInstanceField(model, ["eligible"], "architecture.wall_function", "WOBBLY")).toMatchObject({
    ok: true, incompatible: 1, command: null, rows: [{ id: "eligible", status: "incompatible", reason: expect.stringMatching(/is one of STANDARD/) }],
  });
  expect(previewInstanceField(model, ["eligible"], EXTERNAL, "yes")).toMatchObject({ ok: true, incompatible: 1, command: null });
  expect(previewInstanceField(model, ["eligible"], "architecture.total_thickness", "200")).toMatchObject({ ok: true, incompatible: 1, command: null });
  expect(previewInstanceField(model, ["eligible"], "no.such_field", "x")).toMatchObject({ ok: true, incompatible: 1, command: null });
  expect(previewInstanceField(model, ["eligible"], EXTERNAL, 1 as unknown as string)).toMatchObject({ ok: false });
  expect(previewInstanceField(model, ["eligible"], "", "x")).toMatchObject({ ok: false });
});

it("writes a quantity in the field's own unit", () => {
  const model = fixture();
  const review = withUpgradePolicy(() => true, () => previewInstanceField(model, ["eligible"], "architecture.total_thickness", { kind: "length", value: 0.2 }));
  expect(review).toMatchObject({ ok: true, eligible: 1, command: { values: { "architecture.total_thickness": 200 } } });
});

it("reports invalid measures on the relevant row without losing the rest of a selection", () => {
  const model = fixture();
  for (const value of [{ kind: "length", value: 0.2, unit: "mm" }, { kind: "length", value: Number.MAX_VALUE }] as const) {
    const review = withUpgradePolicy(() => true, () => previewInstanceField(model, ["eligible", "missing"], "architecture.total_thickness", value));
    expect(review).toMatchObject({ ok: true, incompatible: 1, unavailable: 1, command: null });
  }
});

it("never offers a command for a removed wall", () => {
  const model = fixture();
  const gone = model.elements["other"];
  if (!gone) throw new Error("Missing wall");
  const changed = { ...model, elements: { ...model.elements, other: { ...gone, deleted: true } } };
  const review = withUpgradePolicy(() => true, () => previewInstanceField(changed, ["other", "eligible"], ACOUSTIC, "STC 45"));
  expect(review).toMatchObject({ ok: true, unavailable: 1, eligible: 1, command: { elementIds: ["eligible"] } });
});

it("leaves out, with the model's own words, a record the model refuses to change", () => {
  const model = fixture();
  // A server that doesn't store pack values refuses the edit: the review returns no command and says why for each record.
  const review = withUpgradePolicy(() => false, () => previewInstanceField(model, ["eligible", "other"], ACOUSTIC, "STC 45"));
  if (!review.ok) throw new Error(review.message);
  expect(review).toMatchObject({ eligible: 0, refused: 2, command: null });
  for (const row of review.rows) expect(row).toEqual({ id: row.id, status: "refused", reason: expect.stringMatching(/\.$/) });
});

it("requires an explicit list of at most 64 distinct ids", () => {
  const ids = Array.from({ length: MAX_FIELD_REVIEW_IDS + 1 }, (_, i) => `wall-${i}`);
  const model = modelWith(ids.map((id, i) => wall(id, { x: 0, y: 1000 * i }, { x: 5000, y: 1000 * i })));
  for (const invalid of ["abc", [1], null, ["  "], [], new Array<string>(1)]) {
    expect(previewInstanceField(model, invalid as readonly string[], ACOUSTIC, "STC 45")).toMatchObject({ ok: false });
  }
  expect(withUpgradePolicy(() => true, () => previewInstanceField(model, ["constructor", "__proto__", "wall-0"], ACOUSTIC, "STC 45"))).toMatchObject({ ok: true, unavailable: 2, command: { elementIds: ["wall-0"] } });
  expect(withUpgradePolicy(() => true, () => previewInstanceField(model, [...ids.slice(0, 64), "wall-0"], ACOUSTIC, "STC 45"))).toMatchObject({ ok: true, eligible: 64 });
  expect(previewInstanceField(model, ids, ACOUSTIC, "STC 45")).toEqual({ ok: false, message: expect.stringContaining("at most 64") });
});
