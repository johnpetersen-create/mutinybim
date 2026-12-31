/** @jest-environment node */
import {
  asElementId,
  executeCommand,
  narrowOrganizationSelection,
  organizationScopeKey,
  organizationSelectionScopes,
  parseOrganizationScopeKey,
  previewCreationPhase,
  previewDemolitionPhase,
  previewGroupAssignment,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelState,
} from "../src";
import { L1, modelWith, wall } from "./a13b-fixtures";

function opening(id: string, wallId: string, openingType: "door" | "window", typeId?: string): BimElement {
  const record: unknown = {
    id: asElementId(id),
    kind: "opening",
    version: 1,
    authoredRev: {},
    partition: { level: "Level 1", zone: "A", discipline: "architecture" },
    hostId: asElementId(wallId),
    openingType,
    mark: "D-1",
    offset: 1000,
    width: 900,
    height: 2100,
    position: { x: 1000, y: 0 },
    ...(typeId ? { typeId } : {}),
  };
  return record as BimElement;
}

function elementType(id: string, name: string, forKinds: readonly string[]): BimElement {
  const record: unknown = {
    id: asElementId(id),
    kind: "element_type",
    version: 1,
    authoredRev: {},
    name,
    forKinds,
  };
  return record as BimElement;
}

function runSteps(model: ModelState, steps: readonly Command[]): ModelState {
  let next = model;
  for (const command of steps) {
    const res = withUpgradePolicy(() => true, () => executeCommand(next, command));
    if (!res.ok) throw new Error(`${command.type} failed: ${res.error.message}`);
    next = res.model;
  }
  return next;
}

function fixture(): ModelState {
  // Two distinct wall element_types with the EXACT SAME display label ("Standard Partition")
  // to prove narrowing keys strictly by exact typeId, never by display label.
  const base = modelWith([
    elementType("type-wall-a", "Standard Partition", ["wall"]),
    elementType("type-wall-b", "Standard Partition", ["wall"]),
    elementType("type-door-a", "36 in Flush", ["opening"]),
    wall("w-a1", { x: 0, y: 0 }, { x: 5000, y: 0 }, { typeId: "type-wall-a" }),
    wall("w-a2", { x: 0, y: 1500 }, { x: 5000, y: 1500 }, { typeId: "type-wall-a" }),
    wall("w-b1", { x: 0, y: 3000 }, { x: 5000, y: 3000 }, { typeId: "type-wall-b" }),
    wall("w-untyped", { x: 0, y: 4500 }, { x: 5000, y: 4500 }),
    opening("d-1", "w-a1", "door", "type-door-a"),
  ]);
  return runSteps(base, [
    { type: "create_group", groupId: "grp-target", name: "Target" },
    { type: "create_group", groupId: "grp-hold", name: "Hold" },
    { type: "assign_elements_to_group", groupId: "grp-hold", ids: ["w-a2"] },
    { type: "create_phase", phaseId: "phase-clearing", name: "Clearing", after: "phase-existing" },
    { type: "set_element_phases", ids: ["w-a1", "w-a2", "w-b1", "d-1"], phaseCreated: "phase-existing" },
    { type: "lock_group", groupId: "grp-hold", locked: true },
  ]);
}

it("buckets exact classes and exact types by id even when two types share the exact same display label", () => {
  const model = fixture();
  const ids = ["w-a1", "w-a2", "w-b1", "w-untyped", "d-1", L1, "missing", "w-a1", "constructor", "__proto__"];
  const scopes = organizationSelectionScopes(model, ids);

  expect(scopes.total).toBe(9);
  expect(scopes.organized).toBe(5);
  expect(scopes.classes.map((c) => ({ id: c.id, key: c.key, count: c.count, ids: c.ids }))).toEqual([
    { id: "arch.wall", key: "class:arch.wall", count: 4, ids: ["w-a1", "w-a2", "w-b1", "w-untyped"] },
    { id: "arch.door", key: "class:arch.door", count: 1, ids: ["d-1"] },
  ]);

  // Both wall types have label "Standard Partition" yet remain separate buckets keyed by exact typeId.
  expect(scopes.types).toEqual([
    { kind: "type", id: "type-wall-a", key: "type:type-wall-a", label: "Standard Partition", count: 2, ids: ["w-a1", "w-a2"] },
    { kind: "type", id: "type-door-a", key: "type:type-door-a", label: "36 in Flush", count: 1, ids: ["d-1"] },
    { kind: "type", id: "type-wall-b", key: "type:type-wall-b", label: "Standard Partition", count: 1, ids: ["w-b1"] },
  ]);
});

it("narrows strictly by exact class id or exact type id and never matches by display label", () => {
  const model = fixture();
  const ids = ["w-a1", "w-a2", "w-b1", "w-untyped", "d-1", L1];

  // Exact type id separates type-wall-a from type-wall-b despite identical labels.
  expect(narrowOrganizationSelection(model, ids, { kind: "type", id: asElementId("type-wall-a") })).toEqual(["w-a1", "w-a2"]);
  expect(narrowOrganizationSelection(model, ids, { kind: "type", id: asElementId("type-wall-b") })).toEqual(["w-b1"]);
  // Passing a display label as an id matches nothing.
  expect(narrowOrganizationSelection(model, ids, { kind: "type", id: asElementId("Standard Partition") })).toEqual([]);
  expect(narrowOrganizationSelection(model, ids, { kind: "class", id: "Wall" })).toEqual([]);
  // Exact class id matches only that class in selection order.
  expect(narrowOrganizationSelection(model, ids, { kind: "class", id: "arch.door" })).toEqual(["d-1"]);
  expect(narrowOrganizationSelection(model, ids, { kind: "class", id: "arch.wall" })).toEqual(["w-a1", "w-a2", "w-b1", "w-untyped"]);
});

it("round-trips compound scope keys cleanly and ignores malformed keys", () => {
  const clsKey = organizationScopeKey({ kind: "class", id: "arch.wall" });
  const typeKey = organizationScopeKey({ kind: "type", id: asElementId("type-wall-a") });
  expect(clsKey).toBe("class:arch.wall");
  expect(typeKey).toBe("type:type-wall-a");
  expect(parseOrganizationScopeKey(clsKey)).toEqual({ kind: "class", id: "arch.wall" });
  expect(parseOrganizationScopeKey(typeKey)).toEqual({ kind: "type", id: "type-wall-a" });
  expect(parseOrganizationScopeKey("all")).toBeNull();
  expect(parseOrganizationScopeKey("class:")).toBeNull();
  expect(parseOrganizationScopeKey("type:")).toBeNull();
});

it("composes exact narrowing with group and phase reviews so unrelated records never change", () => {
  const model = fixture();
  const mixed = ["w-a1", "w-a2", "w-b1", "d-1", L1];

  const narrowed = narrowOrganizationSelection(model, mixed, { kind: "type", id: asElementId("type-wall-a") });
  expect(narrowed).toEqual(["w-a1", "w-a2"]);

  const groupReview = previewGroupAssignment(model, narrowed, "grp-target");
  expect(groupReview).toMatchObject({ ok: true, total: 2, locked: 1, command: { type: "assign_elements_to_group", groupId: "grp-target", ids: ["w-a1"] } });

  const builtReview = previewCreationPhase(model, narrowed, "phase-clearing");
  expect(builtReview).toMatchObject({ ok: true, total: 2, eligible: 1, locked: 1, command: { type: "set_element_phases", ids: ["w-a1"], phaseCreated: "phase-clearing" } });

  const demoReview = previewDemolitionPhase(model, narrowed, "phase-clearing");
  expect(demoReview).toMatchObject({ ok: true, total: 2, eligible: 1, locked: 1, command: { type: "set_element_phases", ids: ["w-a1"], phaseDemolished: "phase-clearing" } });

  if (!builtReview.ok || !builtReview.command) throw new Error("Expected eligible creation phase command");
  const applied = executeCommand(model, builtReview.command);
  if (!applied.ok) throw new Error(applied.error.message);
  expect(applied.changedIds).toEqual(["w-a1"]);
  expect(applied.model.elements["w-b1"]).toBe(model.elements["w-b1"]);
  expect(applied.model.elements["d-1"]).toBe(model.elements["d-1"]);
  expect(applied.model.elements["w-a2"]).toBe(model.elements["w-a2"]);
});

it("keeps two part_types with identical typeName separate by exact part typeId", () => {
  const partType = (id: string, typeName: string): BimElement =>
    ({
      id: asElementId(id),
      kind: "part_type",
      version: 1,
      authoredRev: {},
      definition: {
        schemaVersion: 1,
        typeId: id,
        familyName: "Fixture",
        typeName,
        category: "furniture",
        discipline: "architecture",
        primitives: [],
        connectors: [],
        typeParams: [],
        instanceParams: [],
        typeValues: {},
      },
    }) as unknown as BimElement;
  const part = (id: string, typeId: string): BimElement =>
    ({
      id: asElementId(id),
      kind: "part",
      version: 1,
      authoredRev: {},
      partition: { level: "Level 1", zone: "A", discipline: "architecture" },
      typeId: asElementId(typeId),
      levelId: L1,
      position: { x: 0, y: 0 },
      offsetMm: 0,
      rotationDeg: 0,
      mark: id,
      values: {},
    }) as unknown as BimElement;

  const model = modelWith([
    partType("pt-1", "Standard Desk"),
    partType("pt-2", "Standard Desk"),
    part("p-1", "pt-1"),
    part("p-2", "pt-2"),
  ]);

  const scopes = organizationSelectionScopes(model, ["p-1", "p-2"]);
  expect(scopes.types).toEqual([
    { kind: "type", id: "pt-1", key: "type:pt-1", label: "Standard Desk", count: 1, ids: ["p-1"] },
    { kind: "type", id: "pt-2", key: "type:pt-2", label: "Standard Desk", count: 1, ids: ["p-2"] },
  ]);
  expect(narrowOrganizationSelection(model, ["p-1", "p-2"], { kind: "type", id: asElementId("pt-1") })).toEqual(["p-1"]);
  expect(narrowOrganizationSelection(model, ["p-1", "p-2"], { kind: "type", id: asElementId("pt-2") })).toEqual(["p-2"]);
  expect(narrowOrganizationSelection(model, ["p-1", "p-2"], { kind: "type", id: asElementId("Standard Desk") })).toEqual([]);
});
