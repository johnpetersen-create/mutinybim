/**
 * @jest-environment node
 *
 * A level always belongs to the whole model. IFC and LandXML imports stored
 * theirs without a partition, and such a record read as `L1 / Z1 / mechanical`:
 * the level list, pickers, syncs and area loading skipped it, and a merge asked
 * Mechanical to approve it. It is read as global now, without rewriting it.
 * Part types are the same: loading one area left out the types its parts use.
 *
 * The cases marked "as before", the real differences that must still conflict
 * and the merge of different fields guard what must not change.
 */
import {
  DEFAULT_PARTITION,
  DEFAULT_SETTINGS,
  GLOBAL_PARTITION,
  applyChangeset,
  approvalEvaluator,
  asElementId,
  builtinPartTypes,
  canonicalJson,
  changesetInInterest,
  coveringResponsibilities,
  landImportChunk,
  levelsByHeight,
  mergeParts,
  modelCoverageContext,
  modelLevels,
  needsStarterLevel,
  partDeltaDigest,
  partitionOf,
  planCommit,
  planLevelSync,
  resolveModelLevel,
  sheetDependsOn,
  sliceModel,
  threeWayMerge,
  type BimElement,
  type Changeset,
  type Command,
  type Level,
  type MergeApprovalRecord,
  type ModelState,
  type PartTypeElement,
  type Responsibility,
  type SyncStorey,
} from "../src";

const REF = "ref-arch";
const empty: ModelState = { modelId: "m", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };

/** A level as an import stored it before (`bare`), or with its partition stated. */
function level(id: string, name: string, elevationMm: number, storeyId: string, bare = true): Level {
  return { id: asElementId(id), kind: "level", version: 0, authoredRev: {}, ...(bare ? {} : { partition: GLOBAL_PARTITION }), name, elevationMm, source: { referenceId: REF, storeyId, storeyName: name } };
}
const ENTRY = level("imp-entry", "Entry", 0, "s1");
const UPPER = level("imp-upper", "Upper", 3600, "s2");
const STOREYS: SyncStorey[] = [
  { storeyId: "s1", name: "Entry", elevationMm: 0, levelId: "lvl-s1" },
  { storeyId: "s2", name: "Upper", elevationMm: 3600, levelId: "lvl-s2" },
];

function landed(model: ModelState, ...records: BimElement[]): ModelState {
  const r = landImportChunk(model, records);
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}
const imported = () => landed(empty, ENTRY, UPPER);

let n = 0;
function submit(model: ModelState, command: Command, log: readonly Changeset[] = []) {
  return planCommit(model, [], { idempotencyKey: `lwp-${++n}`, baseRevision: model.revision, actor: { id: "a", name: "A", kind: "human" }, command }, () => "2026-12-23T00:00:00.000Z", log);
}
function ok(model: ModelState, command: Command) {
  const d = submit(model, command);
  if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
  return d;
}
function refused(model: ModelState, command: Command): string {
  const d = submit(model, command);
  if (d.ok) throw new Error(`${command.type} was expected to be refused`);
  return d.error.message;
}
const ids = (levels: readonly Level[]) => levels.map((l) => String(l.id)).sort();

describe("a level stored without a partition", () => {
  it("reads as global, and anything else without one still reads as the default (as before)", () => {
    expect(partitionOf(ENTRY)).toEqual(GLOBAL_PARTITION);
    const { partition: _none, ...wall } = { id: asElementId("w"), kind: "wall", version: 0, authoredRev: {}, partition: undefined };
    expect(partitionOf(wall as unknown as BimElement)).toEqual(DEFAULT_PARTITION);
  });

  it("is one of the model's levels, found by id and by a loosely typed name", () => {
    const m = imported();
    expect(ids(modelLevels(m))).toEqual(["imp-entry", "imp-upper"]);
    expect(levelsByHeight(m).map((l) => l.name)).toEqual(["Entry", "Upper"]);
    expect(resolveModelLevel(m, "imp-upper")).toMatchObject({ ok: true, name: "Upper" });
    expect(resolveModelLevel(m, "UPPER")).toMatchObject({ ok: true, name: "Upper" });
  });

  it("is enough for a model to need no starter level", () => {
    const m = imported();
    expect(needsStarterLevel(m)).toBe(false);
    expect(refused(m, { type: "ensure_starter_level" })).toMatch(/already has 2 levels/);
  });

  it("is the storey's level when its storeys are synced, not a reason to add a second", () => {
    const m = imported();
    expect(planLevelSync(m, REF, STOREYS).rows.map((r) => [r.action, r.levelId])).toEqual([["unchanged", "imp-entry"], ["unchanged", "imp-upper"]]);
    expect(refused(m, { type: "sync_levels", referenceId: REF, storeys: STOREYS })).toMatch(/already match/);
  });

  it("keeps its name: another level can't be renamed to it", () => {
    const m = ok(imported(), { type: "create_level", levelId: "mine", name: "Mine", elevationMm: 9000 }).model;
    expect(refused(m, { type: "update_level", levelId: "mine", name: "Upper" })).toMatch(/Upper/);
  });

  it("loads with every area, and a change to it reaches every area", () => {
    const m = imported();
    const interest = { areas: [{ level: "Upper" }] };
    expect(ids(modelLevels(sliceModel(m, interest)))).toEqual(["imp-entry", "imp-upper"]);
    const moved = ok(m, { type: "update_level", levelId: "imp-entry", elevationMm: 50 });
    expect(changesetInInterest(moved.changeset, interest)).toBe(true);
  });

  it("tells a sheet showing one level that it changed, so the sheet is drawn again", () => {
    let m = imported();
    for (const c of [
      { type: "create_view", viewId: "v", name: "Upper 3D", viewType: "three_d", props: { level: "Upper", scale: 50 } },
      { type: "create_sheet", sheetId: "s", number: "A-901", name: "Upper" },
      { type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "v", center: { x: 300, y: 300 } },
    ] satisfies Command[]) m = ok(m, c).model;
    const moved = ok(m, { type: "update_level", levelId: "imp-upper", elevationMm: 3900 }).model;
    expect(sheetDependsOn(m, "s")("imp-upper", moved.elements["imp-upper"])).toBe(true);
  });

  it("isn't rewritten by being read, and moving it changes only what was asked", () => {
    const m = imported();
    modelLevels(m);
    expect(m.elements["imp-upper"]).not.toHaveProperty("partition");
    const moved = ok(m, { type: "update_level", levelId: "imp-upper", elevationMm: 3700 });
    expect(moved.model.elements["imp-entry"]).toBe(m.elements["imp-entry"]);
    expect(canonicalJson(applyChangeset(m, moved.changeset))).toBe(canonicalJson(moved.model));
    expect(ids(modelLevels(moved.model))).toEqual(["imp-entry", "imp-upper"]);
    const back = ok(moved.model, { type: "update_level", levelId: "imp-upper", elevationMm: 3600 });
    const { version: _v, authoredRev: _a, ...after } = back.model.elements["imp-upper"] as Level;
    const { version: _w, authoredRev: _b, ...before } = UPPER;
    expect(after).toEqual(before);
  });
});

describe("a model where a sync already added a second level for the storey", () => {
  const synced = (bare: boolean) => [level("lvl-s1", "Entry", 0, "s1", bare), level("lvl-s2", "Upper", 3600, "s2", bare)];
  const raised = STOREYS.map((s) => ({ ...s, elevationMm: s.elevationMm + 100 }));
  const moves = (m: ModelState) => planLevelSync(m, REF, raised).rows.map((r) => [r.action, r.levelId]);

  it("lists both, adds none, and says the name means two levels", () => {
    const m = landed(imported(), ...synced(false));
    expect(ids(modelLevels(m))).toEqual(["imp-entry", "imp-upper", "lvl-s1", "lvl-s2"]);
    expect(planLevelSync(m, REF, STOREYS).changes).toBe(false);
    expect(resolveModelLevel(m, "Upper")).toMatchObject({ ok: false });
  });

  it("keeps syncing the level it synced before: the one that states its partition", () => {
    expect(moves(landed(imported(), ...synced(false)))).toEqual([["update", "lvl-s1"], ["update", "lvl-s2"]]);
    // The order they are stored in doesn't matter.
    expect(moves(landed(landed(empty, ...synced(false)), ENTRY, UPPER))).toEqual([["update", "lvl-s1"], ["update", "lvl-s2"]]);
  });

  it("keeps to it when the linked file gives its storeys new ids", () => {
    const m = landed(imported(), ...synced(false));
    const renumbered = STOREYS.map((s) => ({ ...s, storeyId: `new-${s.storeyId}`, levelId: `lvl-new-${s.storeyId}` }));
    expect(planLevelSync(m, REF, renumbered).rows.map((r) => [r.action, r.levelId])).toEqual([["match", "lvl-s1"], ["match", "lvl-s2"]]);
  });

  it("takes the first in the model when both state one, or neither does", () => {
    const stated = landed(empty, level("imp-entry", "Entry", 0, "s1", false), level("imp-upper", "Upper", 3600, "s2", false), ...synced(false));
    expect(moves(stated)).toEqual([["update", "imp-entry"], ["update", "imp-upper"]]);
    expect(moves(landed(imported(), ...synced(true)))).toEqual([["update", "imp-entry"], ["update", "imp-upper"]]);
  });
});

describe("merging a level stored with and without its partition", () => {
  const stated = (l: Level): Level => ({ ...l, partition: GLOBAL_PARTITION });
  const merge = (base: BimElement | null, main: BimElement | null, branch: BimElement | null) => {
    const id = (branch ?? main ?? base)!.id;
    return threeWayMerge(() => base, () => main, () => branch, [id], base === main ? [] : [id]);
  };

  it.each([
    ["Main's import is older", UPPER, stated(UPPER)],
    ["the branch's import is older", stated(UPPER), UPPER],
  ])("the same import on Main and a branch is no conflict: %s", (_when, main, branch) => {
    expect(merge(null, main, branch)).toMatchObject({ conflicts: [], writes: [], alreadyOnMain: ["imp-upper"] });
  });

  it.each([
    ["name", { name: "Upper floor" }],
    ["height", { elevationMm: 3650 }],
  ])("a different %s still conflicts, whichever side states the partition", (_field, change) => {
    for (const [main, branch] of [[UPPER, { ...stated(UPPER), ...change }], [{ ...stated(UPPER), ...change }, UPPER]] as const) {
      expect(merge(null, main, branch).conflicts).toMatchObject([{ elementId: "imp-upper", kind: "both_added" }]);
    }
  });

  it("a partition that isn't the global one is a real difference", () => {
    const elsewhere = { ...UPPER, partition: { level: "L1", zone: "Z1", discipline: "mechanical" } } as Level;
    expect(merge(null, UPPER, elsewhere).conflicts).toHaveLength(1);
  });

  it("only for levels: a wall without a partition differs from one in the global partition (as before)", () => {
    const wall = { id: asElementId("w"), kind: "wall", version: 0, authoredRev: {} } as unknown as BimElement;
    expect(merge(null, wall, { ...wall, partition: GLOBAL_PARTITION } as BimElement).conflicts).toHaveLength(1);
  });

  it("edits to different fields still merge", () => {
    const out = merge(UPPER, { ...UPPER, name: "Upper floor" }, { ...stated(UPPER), elevationMm: 3650 });
    expect(out.conflicts).toEqual([]);
    expect(out.writes).toMatchObject([{ record: { name: "Upper floor", elevationMm: 3650 } }]);
  });
});

describe("a part type stored without a partition", () => {
  const stated = (t: PartTypeElement): PartTypeElement => ({ ...t, partition: GLOBAL_PARTITION });
  const TYPE: PartTypeElement = { id: asElementId("imp-type"), kind: "part_type", version: 0, authoredRev: {}, definition: { ...builtinPartTypes()[0]!.definition, category: "generic", typeName: "Imported" } };
  const merge = (main: BimElement, branch: BimElement) => threeWayMerge(() => null, () => main, () => branch, [TYPE.id], [TYPE.id]);
  const model = () => landed(imported(), TYPE);

  it("loads with every area, without being rewritten, and a change to it reaches every area", () => {
    const m = model();
    expect(partitionOf(TYPE)).toEqual(GLOBAL_PARTITION);
    expect(Object.keys(sliceModel(m, { areas: [{ level: "Upper" }] }).elements)).toContain("imp-type");
    expect(m.elements["imp-type"]).not.toHaveProperty("partition");
    const renamed = ok(m, { type: "save_part_types", types: [{ typeId: "imp-type", definition: { ...TYPE.definition, typeName: "Renamed" } }] });
    expect(changesetInInterest(renamed.changeset, { areas: [{ level: "Upper" }] })).toBe(true);
  });

  it("is no conflict with the same type that states the global partition; a real difference still is", () => {
    expect(merge(TYPE, stated(TYPE))).toMatchObject({ conflicts: [], writes: [], alreadyOnMain: ["imp-type"] });
    expect(merge(stated(TYPE), TYPE)).toMatchObject({ conflicts: [], writes: [], alreadyOnMain: ["imp-type"] });
    const other = { ...TYPE, definition: { ...TYPE.definition, typeName: "Other" } };
    expect(merge(TYPE, stated(other)).conflicts).toMatchObject([{ elementId: "imp-type", kind: "both_added" }]);
    expect(merge(stated(other), TYPE).conflicts).toMatchObject([{ elementId: "imp-type", kind: "both_added" }]);
    expect(merge(TYPE, { ...TYPE, partition: { level: "L1", zone: "Z1", discipline: "mechanical" } }).conflicts).toHaveLength(1);
  });

  it("is approved by its category's discipline, with or without the partition (as before)", () => {
    const rows = ["mechanical", "architecture", "plumbing", "electrical"].map((d): Responsibility => ({ id: d, party: { kind: "person", ref: d, label: d }, discipline: d, acceptedAt: "2026-12-01T00:00:00Z" }));
    const ctx = modelCoverageContext(model());
    const who = (t: PartTypeElement) => coveringResponsibilities([t], rows, ctx).map((c) => [c.discipline, c.covering.map((r) => r.id)]);
    for (const [category, discipline] of [["electrical_equipment", "electrical"], ["mechanical_equipment", "mechanical"], ["plumbing_fixture", "plumbing"]] as const) {
      const t: PartTypeElement = { ...TYPE, definition: { ...TYPE.definition, category } };
      expect(who(t)).toEqual([[discipline, [discipline]]]);
      expect(who(stated(t))).toEqual(who(t));
    }
  });
});

describe("who approves an imported level", () => {
  const row = (id: string, discipline: string): Responsibility => ({ id, party: { kind: "person", ref: `u-${id}`, label: id }, discipline, acceptedAt: "2026-12-01T00:00:00Z" });
  const mech = row("mech", "mechanical");
  const arch = row("arch", "architecture");
  const partsOf = (m: ModelState) => mergeParts(coveringResponsibilities([ENTRY, UPPER], [mech, arch], modelCoverageContext(m)));

  it("is Architecture, as for every other level", () => {
    expect(partsOf(imported())).toEqual([{ discipline: "architecture", responsibilityIds: ["arch"], elementIds: ["imp-entry", "imp-upper"] }]);
  });

  it("an open proposal Mechanical approved before asks Architecture, whose fresh approval opens it", () => {
    const m = imported();
    const parts = partsOf(m);
    const part = parts[0]!;
    const digestOf = (p: typeof part) => partDeltaDigest(p, 1, (id) => m.elements[id] ?? null);
    const approval = (r: Responsibility): MergeApprovalRecord => ({ responsibilityId: r.id, approverRef: r.party.ref, approverLabel: r.party.label, decision: "approved", seenBranchHead: 2, deltaDigest: digestOf(part), decidedAt: "2026-12-20T00:00:00Z" });
    const states = (approvals: MergeApprovalRecord[]) =>
      approvalEvaluator(parts, { responsibilities: [mech, arch], approvals, leads: [], ruleFor: () => "each", changedSince: () => new Set(), digestOf }).approversOf(part).map((a) => [a.responsibilityId, a.state]);
    expect(states([approval(mech)])).toEqual([["arch", "waiting"]]);
    expect(states([approval(mech), approval(arch)])).toEqual([["arch", "approved"]]);
  });
});
