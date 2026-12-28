/**
 * #1339: branch-to-branch merges in the kernel. A pure plan (creates, edits,
 * deletes, conflicts, resolutions), the merge base (fork point or the last
 * merge recorded on the target) and the history graph's parent lanes and
 * branch-to-branch merge edges.
 *
 * Fails before #1339: there is no `planBranchMergeInto`, no merge record on
 * `merge_branch_part`, and the history graph forks every lane from Main.
 */
import {
  DEFAULT_SETTINGS,
  MERGE_INTO_MAIN_REFUSED,
  MODEL_SETTINGS_MERGE_ID,
  asConnectionId,
  asElementId,
  asRevision,
  buildHistoryGraph,
  expandMergeIntoResolutions,
  groupedKeepRefusal,
  lastMergeInto,
  mergeIntoBase,
  mergeIntoPlanHasWrites,
  planBranchMergeInto,
  summarizeChangeset,
  withUpgradePolicy,
  type BimElement,
  type BranchRef,
  type Changeset,
  type Connection,
  type ElementAt,
  type ElementId,
} from "../src/index";
import { serverCommandSchemas } from "../src/commands";
import { twoLevels } from "./a13a-fixtures";
import { straightPiece } from "./fixtures/j9-pieces";

function part(id: string, values: Record<string, unknown>, mark = id): BimElement {
  return { id: asElementId(id), kind: "part", typeId: "t-equip", discipline: "discipline_a", mark, values, version: 1 } as unknown as BimElement;
}

function reader(records: readonly BimElement[]): ElementAt {
  const byId = new Map(records.map((r) => [r.id, r] as const));
  return (id: ElementId) => byId.get(id) ?? null;
}

const ids = (...xs: string[]) => xs.map(asElementId);

function landing(revision: number, branchModelId: string, sourceRevision?: number): Changeset {
  return {
    revision: asRevision(revision),
    actor: { id: "u1", name: "Pat", kind: "human" },
    committedAt: new Date(Date.UTC(2026, 11, 1, 0, revision)).toISOString(),
    command: { type: "merge_branch_part", branchModelId, discipline: "branch", label: "Merge", ...(sourceRevision !== undefined ? { sourceRevision } : {}) },
    elements: [],
    rebased: false,
  } as unknown as Changeset;
}

describe("planBranchMergeInto (#1339)", () => {
  const base = [part("p1", { cfm: 100 }), part("p2", { cfm: 200 }), part("p3", { cfm: 300 })];

  test("includeIds carries one roof past 2,100 unrelated notes and preserves the target and settings", () => {
    const roof = part("roof", { slope: 0.25 });
    const notes = Array.from({ length: 2100 }, (_, i) =>
      ({ kind: "drawing_item", id: asElementId("note-" + i), version: 1 }) as BimElement);
    const source = [roof, ...notes];
    const input = {
      base: reader([]), target: reader(base), source: reader(source),
      changedOnSource: source.map(r => r.id), changedOnTarget: base.map(r => r.id),
      settings: { base: DEFAULT_SETTINGS, target: DEFAULT_SETTINGS, source: { ...DEFAULT_SETTINGS, minStraightMm: 800 } },
      includeIds: ids("roof"),
    };
    const plan = planBranchMergeInto(input);
    expect(plan.creates).toEqual(ids("roof"));
    expect(plan).toMatchObject({ settings: null, edits: [], deletes: [], conflicts: [] });
    expect(() => planBranchMergeInto({ ...input, includeIds: ids("roof", "typo") })).toThrow(/typo/);
    expect(() => planBranchMergeInto({ ...input, includeIds: [] })).toThrow(/includeIds/);
  });

  test("includeIds refuses a wall move that would move an omitted or explicitly kept door", () => {
    const model = twoLevels();
    model.ok({
      type: "create_element", elementId: "w", kind: "wall", levelId: "L1",
      size: { thicknessMm: 200, heightMm: 3000 },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
    });
    model.ok({
      type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", mark: "101",
      hostId: "w", s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 },
    });
    const target = model.head;
    const move = model.ok({ type: "move_wall", wallId: "w", delta: { x: 0, y: 1000 } });
    expect(model.head.elements["d"]).toMatchObject({ position: { y: 1000 } });
    const atTarget: ElementAt = id => target.elements[id] ?? null;
    const plan = (includeIds: ElementId[], keepDoor = false) => withUpgradePolicy(() => true, () => planBranchMergeInto({
      base: atTarget, target: atTarget, targetModel: target, source: id => model.head.elements[id] ?? null,
      changedOnSource: move.elements.map(el => el.id), changedOnTarget: [], includeIds,
      ...(keepDoor ? { resolutions: [{ elementId: "d", choose: "ours" as const }] } : {}),
    }));
    expect(() => plan(ids("w"))).toThrow(/would also change "d"/);
    expect(() => plan(ids("w", "d"), true)).toThrow(/would also change "d"/);
    expect([...plan(ids("w", "d")).edits].sort()).toEqual(ids("d", "w"));
    expect(target.elements["d"]).toMatchObject({ position: { y: 0 } });
  });

  test("includeIds can select both ends of a connection without any record edits", () => {
    const connection: Connection = {
      id: asConnectionId("p1-p2"),
      a: { elementId: asElementId("p1"), end: "start" },
      b: { elementId: asElementId("p2"), end: "end" },
    };
    const input = {
      base: reader(base), source: reader(base), target: reader(base), changedOnSource: [], changedOnTarget: [],
      connections: { source: { added: [connection], removed: [] }, target: { added: [], removed: [] } },
      includeIds: ids("p1", "p2"),
    };
    expect(() => planBranchMergeInto({ ...input, includeIds: ids("p1") })).toThrow(/both ends/);
    expect(planBranchMergeInto(input)).toMatchObject({ writes: [], addConnections: [connection] });
    const removal = { ...input.connections, source: { added: [], removed: [connection] } };
    expect(planBranchMergeInto({ ...input, connections: removal })).toMatchObject({ writes: [], removeConnections: [connection] });
  });

  test("includeIds cannot strand a dependent or remove a host without its user", () => {
    const pair: BimElement[] = [
      part("new-1", {}),
      { kind: "part_type", id: asElementId("t-equip"), version: 1, authoredRev: {}, definition: straightPiece("Equipment") },
    ];
    const input = {
      base: reader([]), target: reader([]), source: reader(pair),
      changedOnSource: pair.map(r => r.id), changedOnTarget: [],
      includeIds: ids("new-1"),
    };
    expect(() => planBranchMergeInto(input)).toThrow(/t-equip/);
    expect(() => planBranchMergeInto({ ...input, base: reader(pair), target: reader(pair), source: reader([]), includeIds: ids("t-equip") })).toThrow(/new-1/);
    expect(planBranchMergeInto({ ...input, includeIds: input.changedOnSource }).creates).toEqual(input.changedOnSource);
  });

  test("lists creates, edits and deletes and keeps the source's ids", () => {
    const source = [part("p1", { cfm: 150 }), part("p3", { cfm: 300 }), part("p9", { cfm: 900 })];
    const target = [...base];
    const plan = planBranchMergeInto({
      base: reader(base),
      target: reader(target),
      source: reader(source),
      changedOnSource: ids("p1", "p2", "p9"),
      changedOnTarget: [],
    });
    expect(plan.conflicts).toEqual([]);
    expect(plan.creates).toEqual(ids("p9"));
    expect(plan.edits).toEqual(ids("p1"));
    expect(plan.deletes).toEqual(ids("p2"));
    expect(plan.writes.map((w) => w.elementId)).toEqual(ids("p1", "p2", "p9"));
    expect(plan.writes.find((w) => w.elementId === "p9")?.record?.id).toBe("p9");
    expect(mergeIntoPlanHasWrites(plan)).toBe(true);
  });

  test("a same-field edit on both sides is a structured conflict, settled by a resolution", () => {
    const target = [part("p1", { cfm: 120 }), base[1]!, base[2]!];
    const source = [part("p1", { cfm: 150 }), base[1]!, base[2]!];
    const input = { base: reader(base), target: reader(target), source: reader(source), changedOnSource: ids("p1"), changedOnTarget: ids("p1") };
    const plan = planBranchMergeInto(input);
    expect(plan.writes).toEqual([]);
    expect(plan.conflicts).toEqual([
      expect.objectContaining({ elementId: "p1", kind: "both_modified", fields: [{ path: "values.cfm", base: 100, ours: 120, theirs: 150 }] }),
    ]);
    const theirs = planBranchMergeInto({ ...input, resolutions: [{ elementId: asElementId("p1"), field: "values.cfm", choose: "theirs" }] });
    expect(theirs.conflicts).toEqual([]);
    expect((theirs.writes[0]?.record as unknown as { values: { cfm: number } }).values.cfm).toBe(150);
    const ours = planBranchMergeInto({ ...input, resolutions: [{ elementId: asElementId("p1"), choose: "ours" }] });
    expect(ours.conflicts).toEqual([]);
    expect(ours.edits).toEqual([]);
  });

  test("only the winning choice is reported for a repeated field or a whole-record override", () => {
    const input = {
      base: reader(base),
      target: reader([part("p1", { cfm: 120 })]),
      source: reader([part("p1", { cfm: 150 })]),
      changedOnSource: ids("p1"),
      changedOnTarget: ids("p1"),
    };
    const elementId = asElementId("p1");
    const field = { elementId, field: "values.cfm", choose: "theirs" } as const;
    const repeated = planBranchMergeInto({ ...input, resolutions: [field, { ...field, choose: "ours" }] });
    expect(repeated.writes[0]?.record).toMatchObject({ values: { cfm: 150 } });
    expect(repeated.resolutions.map((r) => r.outcome)).toEqual(["applied", "not_applied"]);
    const whole = planBranchMergeInto({ ...input, resolutions: [field, { elementId, choose: "ours" }, { elementId, choose: "theirs" }] });
    expect(whole.writes).toEqual([]);
    expect(whole.resolutions.map((r) => r.outcome)).toEqual(["not_applied", "applied", "not_applied"]);
  });

  test("a fallback merge reviews a target's partially restored record", () => {
    const level = (name: string, elevationMm: number): BimElement =>
      ({ id: asElementId("L1"), kind: "level", name, elevationMm, version: 1 } as unknown as BimElement);
    const input = {
      base: reader([level("Original", 0)]),
      target: reader([level("Plant", 0)]),
      source: reader([level("Plant", 4000)]),
      changedOnSource: ids("L1"),
      changedOnTarget: ids("L1"),
    };
    const review = planBranchMergeInto({ ...input, reviewReverts: true });
    expect(review.writes).toEqual([]);
    expect(review.conflicts).toEqual([expect.objectContaining({
      elementId: "L1", kind: "both_modified",
      fields: [{ path: "elevationMm", base: 0, ours: 0, theirs: 4000 }],
    })]);
    const settle = (choose: "ours" | "theirs") => planBranchMergeInto({
      ...input, reviewReverts: true, resolutions: [{ elementId: asElementId("L1"), field: "elevationMm", choose }],
    });
    const ours = settle("ours");
    expect(ours.conflicts).toEqual([]);
    expect(ours.writes[0]?.record).toMatchObject({ name: "Plant", elevationMm: 0 });
    const theirs = settle("theirs");
    expect(theirs.conflicts).toEqual([]);
    expect(theirs.writes[0]?.record).toMatchObject({ name: "Plant", elevationMm: 4000 });
    const ordinary = planBranchMergeInto(input);
    expect(ordinary.conflicts).toEqual([]);
    expect(ordinary.writes[0]?.record).toMatchObject({ name: "Plant", elevationMm: 4000 });
  });

  test("a fallback merge cannot silently hide an element the target revealed again", () => {
    const view = (...hiddenElementIds: string[]) => reader([{
      id: asElementId("v"), kind: "view", name: "Plan", viewType: "floor_plan", props: { hiddenElementIds },
    } as unknown as BimElement]);
    const input = {
      base: view(), source: view("p1", "p2"), target: view("p2"),
      changedOnSource: ids("v"), changedOnTarget: ids("v"),
    };
    const plan = planBranchMergeInto({ ...input, reviewReverts: true });
    expect(plan.writes).toEqual([]);
    expect(plan.conflicts).toMatchObject([{ elementId: "v", fields: [{ path: "props.hiddenElementIds" }] }]);
    expect(planBranchMergeInto(input).writes[0]?.record).toMatchObject({ props: { hiddenElementIds: ["p2", "p1"] } });
  });

  test("fallback cannot silently restore one reference the target removed", () => {
    const view = (references: Record<string, unknown>) => reader([{
      id: asElementId("v"), kind: "view", name: "Plan", viewType: "floor_plan", props: { references },
    } as unknown as BimElement]);
    const input = {
      base: view({}), source: view({ a: { visible: false, halftone: false }, b: { visible: false, halftone: false } }), target: view({ b: { visible: false, halftone: false } }),
      changedOnSource: ids("v"), changedOnTarget: ids("v"),
    };
    const plan = planBranchMergeInto({ ...input, reviewReverts: true });
    expect(plan.writes).toEqual([]);
    expect(plan.conflicts).toMatchObject([{ elementId: "v", fields: [{ path: "props.references" }] }]);
  });

  test("only previously changed settings require review when the target restored its units", () => {
    const original = { ...DEFAULT_SETTINGS, unitSystem: "metric" as const };
    const incoming = { ...DEFAULT_SETTINGS, unitSystem: "imperial" as const };
    const input = {
      base: reader([]), source: reader([]), target: reader([]), changedOnSource: [], changedOnTarget: [],
      settings: { base: original, target: original, source: incoming },
      reviewReverts: true, targetSettingsTouched: new Set(["unitSystem"]),
    };
    const plan = planBranchMergeInto(input);
    expect(plan.settings).toBeNull();
    expect(plan.conflicts).toMatchObject([{ elementId: MODEL_SETTINGS_MERGE_ID, fields: [{ path: "unitSystem" }] }]);
    const resolve = (choose: "ours" | "theirs") => planBranchMergeInto({
      ...input, resolutions: [{ elementId: MODEL_SETTINGS_MERGE_ID, field: "unitSystem", choose }],
    });
    expect(resolve("ours")).toMatchObject({ settings: null, conflicts: [] });
    expect(resolve("theirs")).toMatchObject({ settings: { unitSystem: "imperial" }, conflicts: [] });
    expect(planBranchMergeInto({ ...input, targetSettingsTouched: new Set<string>() }).settings).toMatchObject({ unitSystem: "imperial" });
  });

  test("disjoint fields on the same record auto-merge", () => {
    const b = [part("p1", { cfm: 100, serves: "A" })];
    const plan = planBranchMergeInto({
      base: reader(b),
      target: reader([part("p1", { cfm: 100, serves: "A2" })]),
      source: reader([part("p1", { cfm: 140, serves: "A" })]),
      changedOnSource: ids("p1"),
      changedOnTarget: ids("p1"),
    });
    expect(plan.conflicts).toEqual([]);
    expect(plan.autoMergedIds).toEqual(ids("p1"));
    expect((plan.writes[0]?.record as unknown as { values: unknown }).values).toEqual({ cfm: 140, serves: "A2" });
  });

  test("a target edit the source never had is an overlap even when the target's side is read from after the last merge", () => {
    // After a merge, the base is the source's state at that merge. The target edited p1 before it; the source edits p1 now.
    const plan = planBranchMergeInto({
      base: reader(base),
      target: reader([part("p1", { cfm: 110 }), base[1]!, base[2]!]),
      source: reader([part("p1", { cfm: 150 }), base[1]!, base[2]!]),
      changedOnSource: ids("p1"),
      changedOnTarget: [],
    });
    expect(plan.writes).toEqual([]);
    expect(plan.conflicts.map((c) => c.elementId)).toEqual(ids("p1"));
  });

  test("an id both sides added differently is a conflict, never a duplicate", () => {
    const plan = planBranchMergeInto({
      base: reader([]),
      target: reader([part("pX", { cfm: 1 })]),
      source: reader([part("pX", { cfm: 2 })]),
      changedOnSource: ids("pX"),
      changedOnTarget: ids("pX"),
    });
    expect(plan.writes).toEqual([]);
    expect(plan.conflicts).toEqual([expect.objectContaining({ elementId: "pX", kind: "both_added" })]);
  });

  test("model settings merge by key, and nothing to land reads as no writes", () => {
    const plan = planBranchMergeInto({
      base: reader(base),
      target: reader(base),
      source: reader(base),
      changedOnSource: [],
      changedOnTarget: [],
      settings: { base: DEFAULT_SETTINGS, target: DEFAULT_SETTINGS, source: DEFAULT_SETTINGS },
    });
    expect(plan.settings).toBeNull();
    expect(mergeIntoPlanHasWrites(plan)).toBe(false);
  });

  test("Main is never a target: the refusal points to proposeMerge", () => {
    expect(MERGE_INTO_MAIN_REFUSED).toMatch(/reviewed merge/);
    expect(MERGE_INTO_MAIN_REFUSED).toMatch(/branches\.proposeMerge/);
  });

  test("expandMergeIntoResolutions expands grouped target ids in order alongside single choices", () => {
    expect(expandMergeIntoResolutions(undefined)).toEqual({ resolutions: [], groupedKeepIds: new Set() });
    const expanded = expandMergeIntoResolutions([
      { choose: "ours", elementIds: ["p1", "p2"] },
      { elementId: "p3", field: "values.cfm", choose: "theirs" },
    ]);
    expect(expanded.resolutions).toEqual([
      { elementId: asElementId("p1"), choose: "ours" },
      { elementId: asElementId("p2"), choose: "ours" },
      { elementId: asElementId("p3"), field: "values.cfm", choose: "theirs" },
    ]);
    expect([...expanded.groupedKeepIds]).toEqual(ids("p1", "p2"));
  });

  test("grouped target keep applies whole-element ours and refuses unapplied or unmatched ids", () => {
    const source = [part("p1", { cfm: 150 }), part("p2", { cfm: 250 }), part("p3", { cfm: 350 })];
    const target = [part("p1", { cfm: 120 }), base[1]!, base[2]!];
    const kept = planBranchMergeInto({
      base: reader(base),
      target: reader(target),
      source: reader(source),
      changedOnSource: ids("p1", "p2", "p3"),
      changedOnTarget: ids("p1"),
      resolutions: [{ choose: "ours", elementIds: ["p1", "p2"] }],
    });
    expect(kept.groupedKeepRefusal).toBeUndefined();
    expect(kept.conflicts).toEqual([]);
    expect(kept.edits).toEqual(ids("p3"));
    expect(kept.resolutions.map((r) => [r.elementId, r.outcome])).toEqual([
      [asElementId("p1"), "applied"],
      [asElementId("p2"), "applied"],
    ]);

    const unmatched = planBranchMergeInto({
      base: reader(base),
      target: reader(target),
      source: reader(source),
      changedOnSource: ids("p1", "p2", "p3"),
      changedOnTarget: ids("p1"),
      resolutions: [{ choose: "ours", elementIds: ["p2", "missing"] }],
    });
    expect(unmatched.groupedKeepRefusal).toMatch(/Could not keep "missing"/);
  });

  test("grouped target keep refuses residual addConnections or removeConnections touching a kept id", () => {
    const conn: Connection = {
      id: asConnectionId("c-p1-p2"),
      a: { elementId: asElementId("p1"), end: "start" },
      b: { elementId: asElementId("p2"), end: "end" },
    };
    // Target edits p1 while source deletes p1 and removes its connection: settling the record conflict leaves removeConnections touching p1.
    const plan = planBranchMergeInto({
      base: reader(base),
      target: reader([part("p1", { cfm: 120 }), base[1]!, base[2]!]),
      source: reader([base[1]!, base[2]!]),
      changedOnSource: ids("p1"),
      changedOnTarget: ids("p1"),
      connections: {
        source: { added: [], removed: [conn] },
        target: { added: [], removed: [] },
      },
      resolutions: [{ choose: "ours", elementIds: ["p1"] }],
    });
    expect(plan.resolutions).toEqual([expect.objectContaining({ elementId: asElementId("p1"), outcome: "applied" })]);
    expect(plan.removeConnections).toEqual([conn]);
    expect(plan.groupedKeepRefusal).toMatch(/connection between "p1" and "p2"/);

    // Direct check for residual addConnections too.
    expect(
      groupedKeepRefusal(
        {
          resolutions: [{ elementId: asElementId("p1"), choose: "ours", outcome: "applied", words: "Kept" }],
          addConnections: [conn],
          removeConnections: [],
        },
        new Set(ids("p1")),
      ),
    ).toMatch(/connection between "p1" and "p2"/);
  });
});

describe("merge base and merge record (#1339)", () => {
  test("the landing command carries the source head it merged", () => {
    const schema = serverCommandSchemas.find((s) => s.shape.type.value === "merge_branch_part")!;
    expect(schema.safeParse({ type: "merge_branch_part", branchModelId: "m~b", discipline: "branch", label: "x", sourceRevision: 7 }).success).toBe(true);
    expect(schema.safeParse({ type: "merge_branch_part", branchModelId: "m~b", discipline: "branch", label: "x" }).success).toBe(true);
    expect(schema.safeParse({ type: "merge_branch_part", branchModelId: "m~b", discipline: "branch", label: "x", sourceRevision: -1 }).success).toBe(false);
  });

  test("the last merge from a source is the newest record naming it; a rebase landing or another source isn't one", () => {
    const changes = [landing(11, "m~B", 9), landing(12, "m~A"), landing(14, "m~C", 13), landing(15, "m~B", 13)];
    expect(lastMergeInto(changes, "m~B")).toEqual({ sourceModelId: "m~B", sourceRevision: 13, targetRevision: 15 });
    expect(lastMergeInto(changes, "m~A")).toBeNull();
    expect(lastMergeInto([], "m~B")).toBeNull();
  });

  test("the base moves to the last merge, and falls back to the fork when the record predates the common ancestor", () => {
    expect(mergeIntoBase(5, null)).toEqual({ kind: "fork", sourceRevision: 5, targetFrom: 5 });
    expect(mergeIntoBase(5, { sourceModelId: "m~B", sourceRevision: 9, targetRevision: 11 })).toEqual({ kind: "last_merge", sourceRevision: 9, targetFrom: 11 });
    // The source was rebased onto the target after that merge: its line below the new pin is the target's now.
    expect(mergeIntoBase(12, { sourceModelId: "m~B", sourceRevision: 9, targetRevision: 11 })).toEqual({ kind: "fork", sourceRevision: 12, targetFrom: 12 });
  });

  test("a live source must still own the recorded revision on the same parent and fork", () => {
    const fork = { baseRevision: 5, parentBranchId: "A" };
    const old = { sourceModelId: "m~B", sourceRevision: 9, targetRevision: 11 };
    const last = { ...old, sourceFork: fork };
    const shared = { kind: "fork", sourceRevision: 5, targetFrom: 5 };
    expect(mergeIntoBase(5, last, { head: 9, fork })).toEqual({ kind: "last_merge", sourceRevision: 9, targetFrom: 11 });
    expect(mergeIntoBase(5, last, { head: 8, fork })).toEqual(shared);
    expect(mergeIntoBase(5, last, { head: 10, fork: { ...fork, baseRevision: 7 } })).toEqual(shared);
    expect(mergeIntoBase(5, last, { head: 10, fork: { baseRevision: 5 } })).toEqual(shared);
    expect(mergeIntoBase(5, old, { head: 10, fork })).toEqual(shared);
  });

  test("summaries carry the merged source head", () => {
    expect(summarizeChangeset(landing(15, "m~B", 13), "A")).toMatchObject({ mergedFromBranchId: "B", mergedFromRevision: 13 });
    expect(summarizeChangeset(landing(12, "m~A"), "A").mergedFromRevision).toBeUndefined();
  });
});

describe("history graph: parent lanes and branch-to-branch merges (#1339)", () => {
  const ref = (branchId: string, baseRevision: number, parentBranchId?: string): BranchRef => ({
    branchId,
    modelId: `m~${branchId}`,
    baseModelId: "m",
    baseRevision,
    name: branchId === "A" ? "Unified set" : "Plumbing",
    createdBy: "u1",
    createdAt: new Date(Date.UTC(2026, 11, 1)).toISOString(),
    state: "open",
    ...(parentBranchId ? { parentBranchId } : {}),
  });
  const edit = (revision: number, lineage: string): Changeset => ({
    revision: asRevision(revision),
    actor: { id: "u1", name: "Pat", kind: "human" },
    committedAt: new Date(Date.UTC(2026, 11, 1, 0, revision)).toISOString(),
    command: { type: "set_parameters", id: "p1", values: { cfm: revision } },
    elements: [part("p1", { cfm: revision })],
    rebased: false,
    lineage,
  } as unknown as Changeset);

  test("a child forks from its parent's lane and its merge lands on the parent's lane", () => {
    const graph = buildHistoryGraph({
      mainModelId: "m",
      mainHead: 5,
      mainCommits: [summarizeChangeset(edit(5, "main"), "main")],
      branches: [ref("A", 5), ref("B", 6, "A")],
      branchCommits: {
        A: [summarizeChangeset(edit(6, "A"), "A"), summarizeChangeset(landing(9, "m~B", 8), "A")],
        B: [summarizeChangeset(edit(7, "B"), "B"), summarizeChangeset(edit(8, "B"), "B")],
      },
      versions: [],
    });
    const laneB = graph.lanes.find((l) => l.lineageId === "B")!;
    const laneA = graph.lanes.find((l) => l.lineageId === "A")!;
    expect(laneB.parentLineageId).toBe("A");
    expect(laneA.parentLineageId).toBe("main");
    expect(graph.edges.filter((e) => e.kind === "fork").map((e) => e.id).sort()).toEqual(["fork:A@6->B@7", "fork:main@5->A@6"]);
    expect(graph.edges.filter((e) => e.kind === "merge").map((e) => e.id)).toEqual(["merge:B@8->A@9"]);
    expect(graph.nodes.find((n) => n.id === "A@9")?.isMergeCommit).toBe(true);
    // Main has no baseline anchor for B: B forked from A, not Main.
    expect(graph.nodes.some((n) => n.id === "main@6")).toBe(false);
  });

  test("a branch whose parent isn't listed (or an older server's, with none) forks from Main", () => {
    const graph = buildHistoryGraph({ mainModelId: "m", mainHead: 5, mainCommits: [], branches: [ref("B", 4, "gone")], branchCommits: { B: [summarizeChangeset(edit(5, "B"), "B")] }, versions: [] });
    expect(graph.lanes.find((l) => l.lineageId === "B")?.parentLineageId).toBe("main");
    expect(graph.edges.find((e) => e.kind === "fork")?.id).toBe("fork:main@4->B@5");
  });

  test("filtering out a known parent preserves the fork label and never invents a Main revision", () => {
    const graph = buildHistoryGraph({
      mainModelId: "m", mainHead: 5, mainCommits: [], branches: [ref("B", 8, "A")],
      branchLabels: new Map([["A", "Structure"]]), branchCommits: {}, versions: [],
    });
    expect(graph.lanes.map(l => l.lineageId)).toEqual(["main", "B"]);
    expect(graph.lanes[1]?.parentLineageId).toBe("A");
    expect(graph.nodes.find(n => n.lineageId === "B")?.commit.summary).toContain('from "Structure" Rev 8');
    expect(graph.nodes.some(n => n.id === "main@8")).toBe(false);
    expect(graph.edges).toHaveLength(0);
  });

  test("a nested session uses its parent as the base lane and lands the exact revision carried", () => {
    const parent = ref("A", 5);
    const graph = buildHistoryGraph({
      rootBranch: parent, mainModelId: parent.modelId, mainHead: 10,
      mainCommits: [summarizeChangeset(edit(6, "A"), "main"), summarizeChangeset(landing(10, "m~B", 7), "main")],
      branches: [parent, ref("B", 6, "A"), ref("C", 7, "B")],
      branchCommits: { B: [summarizeChangeset(edit(7, "B"), "B"), summarizeChangeset(edit(9, "B"), "B")] },
      versions: [],
    });
    expect(graph.lanes.map(l => l.lineageId)).toEqual(["A", "B", "C"]);
    expect(graph.lanes.map(l => l.behindCount)).toEqual([0, 4, 2]);
    expect(graph.edges.filter(e => e.kind === "fork").map(e => e.id).sort()).toEqual(["fork:A@6->B@7", "fork:B@7->C@7"]);
    expect(graph.edges.filter(e => e.kind === "merge").map(e => e.id)).toEqual(["merge:B@7->A@10"]);
  });

  test("a child forked before the first parent edit keeps its real anchor and only one parent tip", () => {
    const graph = buildHistoryGraph({
      mainModelId: "m", mainHead: 5, mainCommits: [], branches: [ref("A", 5), ref("B", 5, "A")],
      branchCommits: { A: [summarizeChangeset(edit(6, "A"), "A")] }, versions: [],
    });
    expect(graph.nodes.find(n => n.id === "A@5")).toMatchObject({ isForkPoint: true, branchTips: [] });
    expect(graph.nodes.find(n => n.id === "A@6")?.branchTips).toEqual(["A"]);
    expect(graph.edges.map(e => e.id)).toContain("fork:A@5->B@5");
    expect(graph.totalCommits).toBe(1);
  });

  test("missing history cannot connect forks or merges to newer edits on the same lane", () => {
    const graph = buildHistoryGraph({
      mainModelId: "m", mainHead: 5, mainCommits: [],
      branches: [ref("A", 5), ref("B", 6, "A")],
      branchCommits: {
        A: [summarizeChangeset(landing(10, "m~B", 7), "A")],
        B: [summarizeChangeset(edit(9, "B"), "B")],
      },
      versions: [],
    });
    expect(graph.edges.map(e => e.id)).toEqual(["fork:main@5->A@10"]);
    expect(graph.nodes.find(n => n.id === "A@10")?.isMergeCommit).toBe(true);
  });

  test("orders nested landings above their exact sources even when the source revision is larger", () => {
    const graph = buildHistoryGraph({
      mainModelId: "m", mainHead: 6, mainCommits: [summarizeChangeset(landing(6, "m~A", 7), "main")],
      branches: [ref("A", 5), ref("B", 6, "A")],
      branchCommits: {
        A: [summarizeChangeset(edit(6, "A"), "A"), summarizeChangeset(landing(7, "m~B", 12), "A")],
        B: [summarizeChangeset(edit(12, "B"), "B"), summarizeChangeset(edit(13, "B"), "B")],
      },
      versions: [],
    });
    expect(graph.edges.filter(e => e.kind === "merge").map(e => e.id).sort()).toEqual(["merge:A@7->main@6", "merge:B@12->A@7"]);
    for (const edge of graph.edges) {
      expect(edge.fromRow).toBeGreaterThan(edge.toRow);
      expect(graph.nodes[edge.fromRow]?.id).toBe(edge.fromNodeId);
      expect(graph.nodes[edge.toRow]?.id).toBe(edge.toNodeId);
    }
  });

  test("neither merged state nor a later edit proves a merge endpoint", () => {
    const graph = buildHistoryGraph({
      mainModelId: "m", mainHead: 7, mainCommits: [summarizeChangeset(edit(6, "main"), "main"), summarizeChangeset(landing(7, "m~B"), "main")],
      branches: [{ ...ref("A", 5), state: "merged" }, ref("B", 5)],
      branchCommits: { A: [summarizeChangeset(edit(6, "A"), "A")], B: [summarizeChangeset(edit(8, "B"), "B")] },
      versions: [],
    });
    expect(graph.edges.filter(e => e.kind === "merge")).toEqual([]);
    expect(graph.nodes.find(n => n.id === "main@7")?.isMergeCommit).toBe(true);
  });

  test("a rebase on a branch's own lane is not a merge commit", () => {
    const graph = buildHistoryGraph({ mainModelId: "m", mainHead: 5, mainCommits: [], branches: [ref("A", 5)], branchCommits: { A: [summarizeChangeset(landing(6, "m~A"), "A")] }, versions: [] });
    expect(graph.nodes.find((n) => n.id === "A@6")?.isMergeCommit).toBeUndefined();
  });
});
