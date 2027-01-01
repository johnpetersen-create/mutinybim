/** @jest-environment node */
import { kitDeclarations, kitExample, reconciliationValuesSchema, referenceTopic, searchReference } from "../src";
import { reconciliationCall } from "../src/reconciliation";
import { typeCheck } from "./support/type-check";

test("review choices round trip through scalar arguments, including a new object and dotted IDs", () => {
  const request = {
    source: "survey", name: "Select", kind: "wall", query: "test", focus: "conflicts", state: "conflict", revision: 0, destination: 4, limit: 1, offset: 3,
    choices: [
      { action: "adopt", id: "p.1", target: null },
      { action: "adopt", id: "p.2", target: "ours" },
      { action: "keep", id: "p.3" },
      { action: "defer", id: "p.4" },
    ],
  } as const;
  const { values } = reconciliationCall("studio", request);
  expect(values).toMatchObject({ "adopt.p.1": false, "adopt.p.2": "ours", "keep.p.3": true, "defer.p.4": true });
  expect(reconciliationValuesSchema.parse(values)).toEqual(request);
  expect(() => reconciliationCall("survey", request)).toThrow(/distinct/);
  expect(() => reconciliationCall("studio", { ...request, choices: [...request.choices, request.choices[0]] })).toThrow(/once/);
});

test("rejects unpinned writes, duplicate decisions, invalid actions, invalid pages and oversized selections", () => {
  for (const item of [
    { name: "Unpinned", destination: 0 }, { name: "Unpinned", revision: 0 }, { source: "other~option" },
    { "adopt.a": "dest", "keep.a": true }, { "defer.b": "dest" }, { "adopt.": true }, { "keep.a": false },
    { focus: "unknown" }, { state: "removed" }, { kind: " " }, { query: 4 }, { "delete.p": true }, { offset: -1 }, { limit: 51 }, { approved: true },
    Object.fromEntries(Array.from({ length: 2001 }, (_, i) => ["adopt." + i, true])),
  ]) expect(reconciliationValuesSchema.safeParse({ source: "survey", ...item }).success).toBe(false);
});

test("discovers and type-checks the headless review example", () => {
  for (const query of ["host.reconciliation", "reconcile model revisions", "reconcile into a branch",
    "stage reconciliation branch", "import changes into existing model", "adopt source changes",
    "reconciliation conflict report", "filter reconciliation rows", "affected branches and dependencies",
    "headless reconciliation", "keep adopt defer", "reconcile another model", "preview reconciliation branch"])
    expect(searchReference(query, 3).map(h => h.name)).toContain("branches.reconcileModel");
  expect(referenceTopic("host.reconciliation")).toMatchObject({ name: "branches.reconcileModel" });
  const source = kitExample("reconcile-branch")?.source;
  if (!source) throw new Error("Missing reconciliation example");
  expect(typeCheck(new Map([["/kit/bim-script.d.ts", kitDeclarations()], ["/ex/reconcile-branch.ts", source]]))).toEqual([]);
}, 120_000);

test("personal review markers require both pins and exclude object decisions and branches", () => {
  const pin = { source: "survey", revision: 0, destination: 3, markReviewed: true };
  expect(reconciliationCall("design", pin).values).toEqual(pin);
  for (const bad of [{ revision: null }, { destination: undefined }, { name: "Review" }, { "keep.datum": true }])
    expect(reconciliationValuesSchema.safeParse({ ...pin, ...bad }).success).toBe(false);
});

test("a retained snapshot needs distinct models and both original pins", () => {
  const pinned = { source: "survey", revision: 7, destination: 4, snapshot: "owned-copy" };
  expect(reconciliationCall("design", pinned).values).toEqual(pinned);
  for (const bad of [{ revision: undefined }, { destination: undefined }, { snapshot: "survey" },
    { snapshot: "design" }, { snapshot: "x~branch" }, { markReviewed: true }, { unlink: true }])
    expect(() => reconciliationCall("design", { ...pinned, ...bad })).toThrow();
});

test("find synchronization without knowing its name", () => {
  for (const query of ["upstream synchronization", "list tracked sources", "available model updates", "cross model sync status"])
    expect(searchReference(query, 3).map(h => h.name)).toContain("branches.reconciliationUpdates");
});

test("separates personal unlink from review, adoption and source reads", () => {
  const unlink = { source: "survey", destination: 3, unlink: true };
  expect(reconciliationCall("design", unlink).values).toEqual(unlink);
  for (const bad of [{ revision: 1 }, { destination: undefined }, { name: "Review" }, { "keep.datum": true },
    { markReviewed: true }, { includeDependencies: true }, { focus: "edits" }])
    expect(reconciliationValuesSchema.safeParse({ ...unlink, ...bad }).success).toBe(false);
  expect(reconciliationCall("design", { source: "survey", includeDependencies: true,
    choices: [{ id: "door", action: "adopt" }] }).values).toEqual({ source: "survey", includeDependencies: true, "adopt.door": true });
});
