import { compareModels, compareModelSnapshots, modelDiffCountsByKind, modelDiffElementCounts, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { quantityChangeOf } from "@permitzip/bim-kernel/calc-sheets";

function emptyModel(modelId: string): ModelState {
  return { modelId, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function run(state: ModelState, ...commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let cur = state;
    for (const cmd of commands) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(res.error.message);
      cur = res.model;
    }
    return cur;
  });
}

describe("compareModels (discipline-agnostic kernel diff bedrock)", () => {
  test("classifies added, modified, and removed records with field-level before/after diffs", () => {
    const base = withUpgradePolicy(() => true, () =>
      run(
        emptyModel("diff-test"),
        { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
        { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 },
        {
          type: "create_element",
          elementId: "rec-drop",
          kind: "wall",
          levelId: "L1",
          placement: { kind: "line", start: { x: 0, y: 1000 }, end: { x: 5000, y: 1000 } },
        },
        {
          type: "record_determination",
          determinationId: "det-1",
          subject: { kind: "model" },
          key: "basis_note",
          title: "Design Basis",
          value: "Rev A",
          reasoning: "Initial basis",
          publicNote: "Public basis",
          privateNote: "INTERNAL SECRET — never diff",
          decidedBy: "Reviewer",
          confidence: "high",
        },
      ),
    );

    const target = run(
      base,
      { type: "update_level", levelId: "L2", name: "Level 2 Revised", elevationMm: 4000 },
      { type: "delete_elements", ids: ["rec-drop"], policy: "cascade" },
      {
        type: "create_element",
        elementId: "rec-new",
        kind: "wall",
        levelId: "L1",
        placement: { kind: "line", start: { x: 0, y: 2000 }, end: { x: 5000, y: 2000 } },
      },
    );

    const diff = compareModels(base, target);
    expect(diff.counts).toEqual({ added: 1, modified: 1, removed: 1, total: 3 });
    expect(diff.added.map((e) => e.id)).toEqual(["rec-new"]);
    expect(diff.removed.map((e) => e.id)).toEqual(["rec-drop"]);
    expect(diff.modified).toHaveLength(1);
    expect(diff.modified[0]!.id).toBe("L2");
    expect(diff.modified[0]!.fields).toEqual([
      { path: "elevationMm", before: "3600", after: "4000" },
      { path: "name", before: "Level 2", after: "Level 2 Revised" },
    ]);
    expect(JSON.stringify(diff)).not.toContain("INTERNAL SECRET");
  });

  test("ignores privateNote-only changes fail-closed so private notes never leak into diffs", () => {
    const base = withUpgradePolicy(() => true, () =>
      run(
        emptyModel("diff-privacy"),
        {
          type: "record_determination",
          determinationId: "det-priv",
          subject: { kind: "model" },
          key: "internal_only",
          title: "Check",
          value: "OK",
          reasoning: "Same public reasoning",
          privateNote: "SECRET A",
          decidedBy: "Lead",
          confidence: "high",
        },
      ),
    );
    const det = base.elements["det-priv"]!;
    const mutated = Object.assign({}, det, { privateNote: "SECRET B" }) as BimElement;
    const target: ModelState = {
      ...base,
      elements: {
        ...base.elements,
        "det-priv": mutated,
      },
    };
    const diff = compareModelSnapshots(base.elements, target.elements);
    expect(diff.counts.total).toBe(0);
    expect(JSON.stringify(diff)).not.toContain("SECRET");
  });

  test("leaves an import's check value out, unless it is all that changed", () => {
    const wall = (level: string, ifcSetsOf: string, tag = "a") => ({ w: { id: "w", version: 1, kind: "wall", partition: { level }, provenance: { ifcSetsOf }, tag } as unknown as BimElement });
    const paths = (after: Record<string, BimElement>, maxFieldsPerElement?: number) =>
      compareModelSnapshots(wall("Level 1", "aaaa"), after, maxFieldsPerElement === undefined ? undefined : { maxFieldsPerElement }).modified.map((m) => m.fields.map((f) => f.path));
    expect(paths(wall("Ground floor", "bbbb"))).toEqual([["partition.level"]]);
    // It takes no place from another change where only some fit.
    expect(paths(wall("Ground floor", "bbbb", "b"), 2)).toEqual([["partition.level", "tag"]]);
    expect(paths(wall("Ground floor", "bbbb", "b"), 1)).toEqual([["partition.level"]]);
    expect(paths(wall("Level 1", "bbbb"))).toEqual([["provenance.ifcSetsOf"]]);
  });
});

describe("modelDiffCountsByKind (#2274 change summary counts)", () => {
  const rec = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({ id, kind, ...extra }) as unknown as BimElement;

  it("counts added, modified and removed per kind, in kind order, and leaves out unchanged records", () => {
    const before = { w1: rec("w1", "wall", { name: "A" }), w2: rec("w2", "wall"), d1: rec("d1", "door"), s1: rec("s1", "space") };
    const after = { w1: rec("w1", "wall", { name: "B" }), w3: rec("w3", "wall"), d1: rec("d1", "door"), d2: rec("d2", "door"), s1: rec("s1", "space") };
    const summary = compareModelSnapshots(before, after);
    expect(modelDiffElementCounts(modelDiffCountsByKind(summary))).toMatchObject({ added: 2, modified: 1, removed: 1 });
    expect(modelDiffCountsByKind(summary)).toEqual([
      { kind: "door", added: 1, modified: 0, removed: 0 },
      { kind: "wall", added: 1, modified: 1, removed: 1 },
    ]);
  });

  it("excludes soft-deleted named elements from both live quantities and counts", () => {
    const model = { ...emptyModel("removed"), elements: { w1: rec("w1", "wall", { deleted: true }) } };
    expect(quantityChangeOf(model, ["w1"])).toEqual({ present: [], missing: ["w1"], lines: [], elementCounts: [] });
  });

  it("leaves out the record of an IFC import, which the comparison itself still shows", () => {
    const before = { w1: rec("w1", "wall"), i1: rec("i1", "ifc_import"), i2: rec("i2", "ifc_import", { label: "A" }) };
    const after = { w1: rec("w1", "wall"), w2: rec("w2", "wall"), i2: rec("i2", "ifc_import", { label: "B" }), i3: rec("i3", "ifc_import") };
    const summary = compareModelSnapshots(before, after);
    expect(summary.added.map((r) => r.kind)).toEqual(["ifc_import", "wall"]);
    expect(modelDiffCountsByKind(summary)).toEqual([{ kind: "wall", added: 1, modified: 0, removed: 0 }]);
  });

  it("gives no rows when nothing changed", () => {
    const same = { w1: rec("w1", "wall") };
    expect(modelDiffCountsByKind(compareModelSnapshots(same, same))).toEqual([]);
  });
});
