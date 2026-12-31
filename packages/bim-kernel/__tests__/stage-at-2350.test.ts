/** @jest-environment node */
import { STAGE_AT_LIMIT, classifyStageChange, compareStageAt, stageAtDefinition, stageAtIds, stageAtRows, stageAtRowsInModel, stageAtStageIds, type BimElement, type StageAtRow } from "../src";
import { STAGE_MEMBERSHIP_SHEET, stageMembershipIdsFromOptions, stageMembershipSheetOptions, stageMembershipSheetSpec } from "../src/calc-sheets";

const el = (record: Record<string, unknown>) => record as unknown as BimElement;
const stage = (id: string, body: Record<string, unknown>) => el({ id, kind: "construction_stage", stage: body });
const wall = (id: string, extra: Record<string, unknown> = {}) => el({ id, kind: "wall", ...extra });

describe("stage read (#2350)", () => {
  const records = {
    "w-1": wall("w-1", { constructionStageId: "shell" }),
    "w-2": wall("w-2"),
    "w-3": null,
    "w-4": wall("w-4", { constructionStageId: "gone" }),
    "w-bad": wall("w-bad", { constructionStageId: 42 }),
    "w-blank": wall("w-blank", { constructionStageId: "  " }),
    "w-wrong": wall("other-id"),
  };
  const stages = {
    shell: stage("shell", { name: "Shell", order: 2, plannedStart: "2027-01-05", plannedFinish: "2027-02-20" }),
  };

  it("excludes retained deleted items and deleted stage definitions", () => {
    const old = el({ id: "n", kind: "drawing_item", deleted: true, constructionStageId: "shell" });
    const gone = el({ ...stages.shell, deleted: true });
    const read = stageAtRows({ ...records, n: old }, { shell: gone }, ["n", "w-1"]);
    expect(read.rows[0]).toEqual({ id: "n", state: "absent" });
    expect(read.rows[1]).toMatchObject({ state: "assigned", stage: null });
  });

  it("tells assigned, unassigned, absent and unread apart", () => {
    const { rows } = stageAtRows(records, stages, ["w-1", "w-2", "w-3", "w-4", "w-bad", "w-blank", "w-wrong", "not-returned"]);
    expect(rows).toEqual([
      { id: "w-1", state: "assigned", kind: "wall", stageId: "shell", stage: { id: "shell", name: "Shell", order: 2, start: "2027-01-05", finish: "2027-02-20" } },
      { id: "w-2", state: "unassigned", kind: "wall" },
      { id: "w-3", state: "absent" },
      // The stored id is reported even when its stage record isn't there.
      { id: "w-4", state: "assigned", kind: "wall", stageId: "gone", stage: null },
      { id: "w-bad", state: "unread" },
      { id: "w-blank", state: "unread" },
      { id: "w-wrong", state: "unread" },
      { id: "not-returned", state: "unread" },
    ]);
  });

  it("caps at 40 and names the rest as not assessed, without repeats or blanks", () => {
    const ids = Array.from({ length: STAGE_AT_LIMIT + 3 }, (_, i) => `e-${i}`);
    const read = stageAtRows({}, {}, [" e-0 ", "e-0", "", ...ids]);
    expect(read.rows).toHaveLength(STAGE_AT_LIMIT);
    expect(read.notAssessed).toEqual(["e-40", "e-41", "e-42"]);
    expect(stageAtIds([]).assessed).toEqual([]);
    expect(stageAtIds(["a"], 1)).toEqual({ assessed: ["a"], notAssessed: [] });
    expect(stageAtIds(["a", "b"], 1)).toEqual({ assessed: ["a"], notAssessed: ["b"] });
  });

  it("refuses a stage record that doesn't read as a stage", () => {
    expect(stageAtDefinition({ s: stage("s", { name: "", order: 1 }) }, "s")).toBeNull();
    expect(stageAtDefinition({ s: stage("s", { name: "S", order: -1 }) }, "s")).toBeNull();
    expect(stageAtDefinition({ s: stage("s", { name: "S", order: 1, plannedStart: "soon" }) }, "s")).toBeNull();
    expect(stageAtDefinition({ s: stage("s", { name: "S", order: 1, plannedStart: "2027-02-01", plannedFinish: "2027-01-01" }) }, "s")).toBeNull();
    expect(stageAtDefinition({ s: wall("s") }, "s")).toBeNull();
    expect(stageAtDefinition({ s: stage("t", { name: "S", order: 1 }) }, "s")).toBeNull();
    // Same day start and finish is a milestone, not an error.
    expect(stageAtDefinition({ s: stage("s", { name: "S", order: 0, plannedStart: "2027-01-01", plannedFinish: "2027-01-01" }) }, "s")).toEqual({ id: "s", name: "S", order: 0, start: "2027-01-01", finish: "2027-01-01" });
  });

  it("names only the stages assessed elements store", () => {
    expect(stageAtStageIds(records, ["w-1", "w-2", "w-4", "w-bad"])).toEqual(["shell", "gone"]);
  });

  it("treats an id a model doesn't hold as absent, and ids like __proto__ as plain keys", () => {
    const model = { "w-1": records["w-1"], shell: stages.shell } as Record<string, BimElement>;
    expect(stageAtRowsInModel(model, ["w-1", "missing", "__proto__", "constructor"]).rows.map((r) => r.state)).toEqual(["assigned", "absent", "absent", "absent"]);
  });
});

describe("stage membership block (#2350)", () => {
  it("preserves all 40 long ids within the flat option limit and refuses missing pieces", () => {
    const ids = Array.from({ length: 40 }, (_, i) => "floor-level-stage-element-000000000000-" + i);
    const parts = stageMembershipSheetOptions(ids);
    expect(Object.values(parts).every(s => s.length <= 400)).toBe(true);
    expect(stageMembershipIdsFromOptions(parts)).toEqual(ids);
    expect(stageMembershipIdsFromOptions({ ...parts, ids1: null })).toHaveProperty("refused");
    expect(stageMembershipIdsFromOptions({ ...parts, ids: "other" })).toHaveProperty("refused");
  });

  it("round-trips its ids and refuses empty or too many", () => {
    expect(stageMembershipIdsFromOptions(stageMembershipSheetOptions(["a", " b ", "a"]))).toEqual(["a", "b"]);
    expect(stageMembershipIdsFromOptions({})).toEqual({ refused: expect.stringContaining("names the elements") });
    expect(stageMembershipIdsFromOptions({ ids: " , " })).toEqual({ refused: expect.stringContaining("names the elements") });
    const many = Array.from({ length: STAGE_AT_LIMIT + 1 }, (_, i) => `e${i}`);
    expect(stageMembershipIdsFromOptions(stageMembershipSheetOptions(many))).toEqual({ refused: expect.stringContaining("at most 40") });
  });

  it("prints one row per element and reads the elements and their stages", () => {
    const elements = { "w-1": wall("w-1", { constructionStageId: "shell", mark: "W1" }), shell: stage("shell", { name: "Shell", order: 2 }) } as Record<string, BimElement>;
    const spec = stageMembershipSheetSpec({ elements }, ["w-1", "gone"]);
    expect(spec.sections?.[0]?.rows).toEqual([["W1 (w-1)", "wall", "Shell", "2", "— to —"], ["gone", "—", "Not in the model", "—", "—"]]);
    expect(spec.reads).toEqual(["w-1", "gone", "shell"]);
    expect(STAGE_MEMBERSHIP_SHEET.additionalReads?.({} as never, {} as never)(stage("new", { name: "N", order: 1 }))).toBe(true);
  });
});

describe("compareStageAt (#2350 Later Step 1)", () => {
  const shellStage = { id: "shell", name: "Shell", order: 0, start: "2027-01-05", finish: "2027-02-20" };
  const shellRevised = { id: "shell", name: "Shell revised", order: 1, start: "2027-01-05", finish: "2027-03-10" };
  const fitoutStage = { id: "fitout", name: "Fit-out", order: 1, start: "2027-02-21", finish: "2027-04-01" };

  const assigned = (id: string, stageId: string, meta: typeof shellStage | null): StageAtRow => ({
    id, state: "assigned", kind: "wall", stageId, stage: meta,
  });
  const unassigned = (id: string): StageAtRow => ({ id, state: "unassigned", kind: "wall" });
  const absent = (id: string): StageAtRow => ({ id, state: "absent" });
  const unread = (id: string): StageAtRow => ({ id, state: "unread" });

  it("classifies every transition and never treats unread as unchanged", () => {
    expect(classifyStageChange(assigned("e", "shell", shellStage), assigned("e", "fitout", fitoutStage))).toBe("changed");
    expect(classifyStageChange(assigned("e", "shell", shellStage), assigned("e", "shell", shellRevised))).toBe("unchanged");
    expect(classifyStageChange(unassigned("e"), assigned("e", "shell", shellStage))).toBe("changed");
    expect(classifyStageChange(assigned("e", "shell", shellStage), unassigned("e"))).toBe("changed");
    expect(classifyStageChange(absent("e"), assigned("e", "shell", shellStage))).toBe("changed");
    expect(classifyStageChange(absent("e"), unassigned("e"))).toBe("changed");
    expect(classifyStageChange(assigned("e", "shell", shellStage), absent("e"))).toBe("changed");
    expect(classifyStageChange(unassigned("e"), absent("e"))).toBe("changed");
    expect(classifyStageChange(unassigned("e"), unassigned("e"))).toBe("unchanged");
    expect(classifyStageChange(absent("e"), absent("e"))).toBe("unchanged");
    // Fail closed: unread on either or both sides is always unread, never unchanged or changed.
    expect(classifyStageChange(unread("e"), assigned("e", "shell", shellStage))).toBe("unread");
    expect(classifyStageChange(assigned("e", "shell", shellStage), unread("e"))).toBe("unread");
    expect(classifyStageChange(unread("e"), unassigned("e"))).toBe("unread");
    expect(classifyStageChange(absent("e"), unread("e"))).toBe("unread");
    expect(classifyStageChange(unread("e"), unread("e"))).toBe("unread");
  });

  it("preserves full from/to stage metadata, computes counts, and filters with onlyChanged", () => {
    const from = {
      rows: [
        assigned("e-moved", "shell", shellStage),
        unassigned("e-assigned"),
        assigned("e-cleared", "shell", shellStage),
        absent("e-added-staged"),
        absent("e-added-unstaged"),
        assigned("e-deleted-staged", "shell", shellStage),
        unassigned("e-deleted-unstaged"),
        assigned("e-same-stage", "shell", shellStage),
        unassigned("e-same-unassigned"),
        absent("e-same-absent"),
        unread("e-unread-from"),
        assigned("e-unread-to", "shell", shellStage),
      ],
      notAssessed: ["e-over-1"],
    };
    const to = {
      rows: [
        assigned("e-moved", "fitout", fitoutStage),
        assigned("e-assigned", "shell", shellRevised),
        unassigned("e-cleared"),
        assigned("e-added-staged", "fitout", fitoutStage),
        unassigned("e-added-unstaged"),
        absent("e-deleted-staged"),
        absent("e-deleted-unstaged"),
        assigned("e-same-stage", "shell", shellRevised),
        unassigned("e-same-unassigned"),
        absent("e-same-absent"),
        assigned("e-unread-from", "shell", shellRevised),
        unread("e-unread-to"),
      ],
      notAssessed: ["e-over-1", "e-over-2"],
    };

    const full = compareStageAt(from, to);
    expect(full.counts).toEqual({ changed: 7, unchanged: 3, unread: 2 });
    expect(full.rows).toHaveLength(12);
    expect(full.notAssessed).toEqual(["e-over-1", "e-over-2"]);
    expect(full.rows[0]).toEqual({
      id: "e-moved",
      status: "changed",
      from: assigned("e-moved", "shell", shellStage),
      to: assigned("e-moved", "fitout", fitoutStage),
    });
    expect(full.rows.find((r) => r.id === "e-same-stage")).toEqual({
      id: "e-same-stage",
      status: "unchanged",
      from: assigned("e-same-stage", "shell", shellStage),
      to: assigned("e-same-stage", "shell", shellRevised),
    });

    const filtered = compareStageAt(from, to, { onlyChanged: true });
    expect(filtered.counts).toEqual({ changed: 7, unchanged: 3, unread: 2 });
    expect(filtered.rows.map((r) => r.id)).toEqual([
      "e-moved",
      "e-assigned",
      "e-cleared",
      "e-added-staged",
      "e-added-unstaged",
      "e-deleted-staged",
      "e-deleted-unstaged",
    ]);
    expect(filtered.notAssessed).toEqual(["e-over-1", "e-over-2"]);
  });

  it("caps assessed elements at STAGE_AT_LIMIT and treats missing snapshot rows as unread unless listed in notAssessed", () => {
    const ids = Array.from({ length: STAGE_AT_LIMIT + 4 }, (_, i) => `item-${i}`);
    const fromRows = ids.map((id) => assigned(id, "shell", shellStage));
    const toRows = ids.map((id, i) => (i === 0 ? assigned(id, "fitout", fitoutStage) : assigned(id, "shell", shellStage)));
    const capped = compareStageAt({ rows: fromRows }, { rows: toRows });
    expect(capped.rows).toHaveLength(STAGE_AT_LIMIT);
    expect(capped.counts).toEqual({ changed: 1, unchanged: STAGE_AT_LIMIT - 1, unread: 0 });
    expect(capped.notAssessed).toEqual(["item-40", "item-41", "item-42", "item-43"]);

    // Missing from one snapshot without being in notAssessed fails closed as unread; listed in notAssessed stays notAssessed.
    const partial = compareStageAt(
      { rows: [assigned("a", "shell", shellStage)], notAssessed: ["c"] },
      { rows: [assigned("a", "shell", shellStage), assigned("b", "shell", shellStage)], notAssessed: ["c"] },
      { ids: ["a", "b", "c"] },
    );
    expect(partial.counts).toEqual({ changed: 0, unchanged: 1, unread: 1 });
    expect(partial.rows.find((r) => r.id === "b")).toEqual({
      id: "b",
      status: "unread",
      from: unread("b"),
      to: assigned("b", "shell", shellStage),
    });
    expect(partial.notAssessed).toEqual(["c"]);
  });
});
