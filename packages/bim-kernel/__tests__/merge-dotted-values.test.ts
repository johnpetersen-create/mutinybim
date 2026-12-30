/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_SETTINGS, asElementId, asRevision, commandSchema, landMergePart,
  planBranchMergeInto, planCommit, validateModel, withUpgradePolicy,
  type ElementAt, type MergeResolution, type ModelState,
} from "../src";

import { executeCommand, recomputeDerived, KINDS_ADDON_OWNED_FEATURE } from "../src";
import { resolveThreeWayMerge } from "../src/branches/merge";
import { AIRFLOW_KEY, airflowOf } from "@permitzip/bim-pack-mechanical";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";

const wall = asElementId("wall");
const at = (model: ModelState): ElementAt => id => model.elements[id] ?? null;

function commit(model: ModelState, command: unknown): ModelState {
  const result = withUpgradePolicy(() => true, () => planCommit(model, [], {
    idempotencyKey: `values-${model.revision}`, baseRevision: model.revision,
    actor: { id: "test", name: "Test", kind: "human" }, command: commandSchema.parse(command),
  }, () => "2026-12-30T12:00:00.000Z"));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

const set = (model: ModelState, values: Record<string, unknown>) =>
  commit(model, { type: "set_element_values", elementIds: [wall], values });

const plain = [
  { type: "create_level", levelId: "level", name: "Level", elevationMm: 0 },
  { type: "create_element", elementId: wall, kind: "wall", levelId: "level", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } },
].reduce(commit, { modelId: "values", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS } as ModelState);

const plan = (base: ModelState, target: ModelState, source: ModelState, resolutions: MergeResolution[] = [], reviewReverts = false) =>
  planBranchMergeInto({ base: at(base), target: at(target), source: at(source), changedOnTarget: [wall], changedOnSource: [wall], resolutions, reviewReverts });

function landed(target: ModelState, writes: ReturnType<typeof plan>["writes"]): unknown {
  const result = withUpgradePolicy(() => true, () => landMergePart(target, writes));
  if (!result.ok) throw new Error(result.error.message);
  expect(validateModel(result.model)).toEqual([]);
  const record = result.model.elements[wall];
  return record && "values" in record ? record.values : undefined;
}

describe.each(["acme.sill", "acme.window.sill", "sill"])("a choice on %s", key => {
  const base = set(plain, { [key]: 900, other: "kept" });
  const target = set(base, { [key]: 1000 }), source = set(base, { [key]: 800 });
  const field = `values.${key}`;

  test("is offered by name", () => {
    expect(plan(base, target, source).conflicts.map(c => c.fields)).toEqual([[{ path: field, base: 900, ours: 1000, theirs: 800 }]]);
  });

  test.each([
    [{ choose: "ours" }, 1000],
    [{ choose: "theirs" }, 800],
    [{ choose: "custom", value: 850 }, 850],
  ] as const)("%j is what lands", (choice, want) => {
    const settled = plan(base, target, source, [{ elementId: wall, field, ...choice }]);
    expect(settled.conflicts).toEqual([]);
    expect(landed(target, settled.writes)).toEqual({ [key]: want, other: "kept" });
  });

  test("taking the side that cleared it clears it", () => {
    const cleared = set(base, { [key]: null });
    const settled = plan(base, target, cleared, [{ elementId: wall, field, choose: "theirs" }]);
    expect(settled.conflicts).toEqual([]);
    expect(landed(target, settled.writes)).toEqual({ other: "kept" });
  });
});

test("a name and a longer name that starts with it stay apart", () => {
  const base = set(plain, { acme: 1, "acme.sill": 1 });
  const target = set(base, { acme: 2, "acme.sill": 2 }), source = set(base, { acme: 3, "acme.sill": 3 });
  const settled = plan(base, target, source, [
    { elementId: wall, field: "values.acme", choose: "ours" },
    { elementId: wall, field: "values.acme.sill", choose: "theirs" },
  ]);
  expect(settled.conflicts).toEqual([]);
  expect(landed(target, settled.writes)).toEqual({ acme: 2, "acme.sill": 3 });
});

describe("the first values on a wall", () => {
  test("two different ones are both kept", () => {
    const target = set(plain, { "acme.a": 1 }), source = set(plain, { "acme.b": 2 });
    const merged = plan(plain, target, source);
    expect(merged.conflicts).toEqual([]);
    expect(landed(target, merged.writes)).toEqual({ "acme.a": 1, "acme.b": 2 });
  });

  test("the same one set two ways is still a conflict, and names it", () => {
    const target = set(plain, { "acme.a": 1, x: 1 }), source = set(plain, { "acme.a": 2, y: 2 });
    expect(plan(plain, target, source).conflicts.map(c => c.fields)).toEqual([[{ path: "values.acme.a", base: null, ours: 1, theirs: 2 }]]);
    const settled = plan(plain, target, source, [{ elementId: wall, field: "values.acme.a", choose: "theirs" }]);
    expect(landed(target, settled.writes)).toEqual({ "acme.a": 2, x: 1, y: 2 });
  });
});

// A newer app may leave a field this one doesn't know. Its name can read the same as the path to a value.
describe("a stored field named like the path to a value", () => {
  const path = "values.acme.sill";
  const holding = (model: ModelState, field: number): ModelState =>
    ({ ...model, elements: { ...model.elements, [wall]: { ...model.elements[wall], [path]: field } } }) as ModelState;
  const base = holding(set(plain, { "acme.sill": 900 }), 42);
  const target = holding(set(base, { "acme.sill": 1000 }), 42);
  const source = holding(set(base, { "acme.sill": 800 }), 42);
  const cleared = holding(set(base, { "acme.sill": null, note: "kept" }), 42);

  it.each<[string, ModelState, ModelState, Omit<MergeResolution, "elementId">, object]>([
    ["the incoming value", target, source, { choose: "theirs" }, { "acme.sill": 800 }],
    ["the receiving value", target, source, { choose: "ours" }, { "acme.sill": 1000 }],
    ["a value of your own", target, source, { choose: "custom", value: 850 }, { "acme.sill": 850 }],
    ["a cleared value", target, cleared, { choose: "theirs" }, { note: "kept" }],
  ])("doesn't take the choice of %s", (_name, into, from, choice, values) => {
    for (const model of [base, into, from]) expect(validateModel(model)).toEqual([]);
    const settled = plan(base, into, from, [{ elementId: wall, field: path, ...choice }]);
    expect(settled.conflicts).toEqual([]);
    const result = withUpgradePolicy(() => true, () => landMergePart(into, settled.writes));
    if (!result.ok) throw new Error(result.error.message);
    expect(result.model.elements[wall]).toMatchObject({ [path]: 42 });
    expect((result.model.elements[wall] as { values?: unknown }).values).toEqual(values);
  });

  it("doesn't take the choice when the merge asks about a value put back", () => {
    // The receiving side changed the value and put it back, so only the source differs from the base.
    const putBack = holding(set(base, { note: "seen" }), 42);
    const open = plan(base, putBack, source, [], true).conflicts;
    expect(open.map((c) => c.fields)).toEqual([[{ path, base: 900, ours: 900, theirs: 800 }]]);
    const settled = plan(base, putBack, source, [{ elementId: wall, field: path, choose: "theirs" }], true);
    expect(settled.conflicts).toEqual([]);
    expect(settled.writes[0]?.record).toMatchObject({ [path]: 42, values: { "acme.sill": 800, note: "seen" } });
  });

  it("is settled as a whole record when both conflict, since one name can't say which", () => {
    const into = holding(target, 43), from = holding(source, 44);
    const [open] = plan(base, into, from).conflicts;
    expect(open).toMatchObject({ elementId: wall, kind: "both_modified" });
    expect(open).not.toHaveProperty("fields");
    const named = plan(base, into, from, [{ elementId: wall, field: path, choose: "theirs" }]);
    expect([named.conflicts.length, named.resolutions[0]?.outcome]).toEqual([1, "not_applied"]);
    const whole = plan(base, into, from, [{ elementId: wall, choose: "theirs" }]);
    expect([whole.conflicts, whole.writes[0]?.record]).toEqual([[], from.elements[wall]]);
  });
});

test.each([
  [true, {choose:"theirs"} as const, 800],
  [true, {choose:"ours"} as const, 1000],
  [true, {choose:"custom",value:850} as const, 850],
  [false, {choose:"theirs"} as const, 800],
  [false, {choose:"ours"} as const, 1000],
  [false, {choose:"custom",value:850} as const, 850],
])("a fresh mixed-schema terminal choice (target upgraded: %s, %j)", (targetUpgraded, choice, expected) => {
  const id = asElementId("sd-1");
  const old = (f: string) => f !== KINDS_ADDON_OWNED_FEATURE;
  const edit = (model: ModelState, cfm: number, policy: (f: string) => boolean): ModelState => {
    const r = withUpgradePolicy(policy, () => executeCommand(model, {type:"set_terminal_cfm", terminalId:id, cfm}));
    if (!r.ok) throw new Error(r.error.message);
    return r.model;
  };
  const base = edit(recomputeDerived(createDemoModel("dot-mixed-choice")).model, 900, old);
  const target = edit(base, 1000, targetUpgraded ? () => true : old);
  const source = edit(base, 800, targetUpgraded ? old : () => true);
  expect(base.elements[id]).toMatchObject({cfm:900});
  expect(target.elements[id]).toMatchObject(targetUpgraded ? {schemaVersion:2, values:{[AIRFLOW_KEY]:1000}} : {cfm:1000});
  expect(source.elements[id]).toMatchObject(targetUpgraded ? {cfm:800} : {schemaVersion:2, values:{[AIRFLOW_KEY]:800}});
  const input = {base:at(base), target:at(target), source:at(source), changedOnTarget:[id], changedOnSource:[id]};
  const field = `values.${AIRFLOW_KEY}`;
  const preview = planBranchMergeInto({...input,resolutions:[]});
  expect(preview.conflicts.map(c=>c.fields)).toEqual([[{path:field,base:900,ours:1000,theirs:800}]]);
  const settled = planBranchMergeInto({...input,resolutions:[{elementId:id,field,...choice}]});
  expect(settled.conflicts).toEqual([]);
  expect(settled.resolutions[0]?.outcome).toBe("applied");
  const result = withUpgradePolicy(()=>true,()=>landMergePart(target,settled.writes));
  if (!result.ok) throw new Error(result.error.message);
  expect(validateModel(result.model)).toEqual([]);
  expect(airflowOf(result.model.elements[id]!)).toBe(expected);
});
test("settling concurrent graph edits does not settle an unrelated dotted value", () => {
  const record = (source: string, sill: number): ModelState => {
    const model = set(plain, { "acme.sill": sill });
    return { ...model, elements: { ...model.elements, [wall]: { ...model.elements[wall], source } } } as ModelState;
  };
  const base = record("base", 900), target = record("receiving", 1000), incoming = record("incoming", 800);
  const key = "values.acme.sill";
  const preview = plan(base, target, incoming);
  expect(preview.conflicts[0]?.fields?.map((field) => field.path)).toEqual(["source", key]);
  const graphChoice: MergeResolution = { elementId: wall, field: "source", choose: "ours" };
  const partial = plan(base, target, incoming, [graphChoice]);
  expect(partial.writes).toEqual([]);
  expect(partial.conflicts[0]?.fields?.map((field) => field.path)).toEqual([key]);
  const complete = plan(base, target, incoming, [graphChoice, { elementId: wall, field: key, choose: "theirs" }]);
  expect(complete.conflicts).toEqual([]);
  expect(complete.writes[0]?.record).toMatchObject({ source: "receiving", values: { "acme.sill": 800 } });
  expect(landed(target, complete.writes)).toEqual({ "acme.sill": 800 });
});

test("many choices on one record preserve every selected field and leave input maps untouched", () => {
  const keys = Array.from({ length: 2000 }, (_, index) => `acme.field.${index}`);
  const values = (offset: number) => Object.freeze(Object.fromEntries(keys.map((key, index) => [key, offset + index])));
  const record = (offset: number): ElementAt => at({
    ...plain, elements: { ...plain.elements, [wall]: { ...plain.elements[wall], values: values(offset) } },
  } as ModelState);
  const choices: MergeResolution[] = keys.map((key, index) => ({
    elementId: wall, field: `values.${key}`, choose: index % 2 === 0 ? "ours" : "theirs",
  }));
  const result = resolveThreeWayMerge(record(0), record(1), record(2), [wall], [wall], choices);
  expect(result.conflicts).toEqual([]);
  expect(result.writes[0]?.record).toMatchObject({
    values: Object.fromEntries(keys.map((key, index) => [key, index + (index % 2 === 0 ? 1 : 2)])),
  });
});
