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
  elementsAabb,
  executeCommand,
  floorForPiece,
  floorsBetween,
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
  viewFloorMm,
  visibleViewLevelElements,
  withUpgradePolicy,
  type BimElement,
  type Changeset,
  type Command,
  type Level,
  type MergeApprovalRecord,
  type ModelState,
  type PartTypeElement,
  type Responsibility,
  type SyncStorey,
  type ViewElement,
} from "../src";
import { planAutoTopLimit } from "../src/drawing/view-visibility";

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
function ok(model: ModelState, command: Command, log: readonly Changeset[] = []) {
  const d = submit(model, command, log);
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

  it("lists only the synced one, by id and by name, and adds none (as before)", () => {
    const m = landed(imported(), ...synced(false));
    expect(ids(modelLevels(m))).toEqual(["lvl-s1", "lvl-s2"]);
    expect(levelsByHeight(m).map((l) => l.id)).toEqual(["lvl-s1", "lvl-s2"]);
    expect(resolveModelLevel(m, "Upper")).toMatchObject({ ok: true, level: { id: "lvl-s2" } });
    expect(planLevelSync(m, REF, STOREYS).changes).toBe(false);
    expect(m.elements["imp-upper"]).toMatchObject({ kind: "level", name: "Upper" });
  });

  it("stands a plan and a rising duct on the synced floors once the architect has raised them (as before)", () => {
    const TOP = level("imp-top", "Top", 7200, "s3");
    const now = [level("lvl-s1", "Entry", 0, "s1", false), level("lvl-s2", "Upper", 4300, "s2", false), level("lvl-s3", "Top", 8600, "s3", false)];
    const m = landed(landed(imported(), TOP), ...now);
    expect(viewFloorMm(m, "Upper")).toBe(4300);
    expect(planAutoTopLimit(m, 4300)).toEqual({ elevationMm: 8600, levelName: "Top" });
    const levels = levelsByHeight(m);
    expect(floorsBetween(levels, { id: asElementId("lvl-s1") }, 0, 9500).map((l) => l.id)).toEqual(["lvl-s2", "lvl-s3"]);
    expect(floorForPiece(levels, now[0]!, 7900).id).toBe("lvl-s2");
  });

  it("knows the synced one by its storey after a person renamed it, and frees the old name (as before)", () => {
    const m = ok(landed(imported(), ...synced(false)), { type: "update_level", levelId: "lvl-s2", name: "Level 2" }).model;
    expect(ids(modelLevels(m))).toEqual(["lvl-s1", "lvl-s2"]);
    const back = ok(m, { type: "update_level", levelId: "lvl-s2", name: "Upper" }).model;
    expect((back.elements["lvl-s2"] as Level).name).toBe("Upper");
  });

  it("matches the renamed one by height when the linked file also gives its storeys new ids, each time (as before)", () => {
    let m = ok(landed(imported(), ...synced(false)), { type: "update_level", levelId: "lvl-s2", name: "Level 2" }).model;
    for (const round of ["b", "c"]) {
      const storeys = STOREYS.map((s) => ({ ...s, storeyId: `${round}-${s.storeyId}`, levelId: `lvl-${round}-${s.storeyId}` }));
      expect(planLevelSync(m, REF, storeys).rows.map((r) => [r.action, r.levelId])).toEqual([["match", "lvl-s1"], ["match", "lvl-s2"]]);
      m = ok(m, { type: "sync_levels", referenceId: REF, storeys }).model;
    }
  });

  it("only a level for the same storey or of the same name stands in for an old one", () => {
    const other = { ...level("drawn", "Level 01", 3600, "x", false), source: undefined } as Level;
    const m = landed(landed(empty, level("imp-1", "Level 1", 0, "s1"), UPPER), other, level("lvl-s2", "Second floor", 3600, "s2", false));
    expect(ids(modelLevels(m))).toEqual(["drawn", "imp-1", "lvl-s2"]);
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

  it("keeps a synced height match ahead of a legacy name match, and claims each only once", () => {
    const stated = level("synced", "Lobby", 0, "former", false);
    const legacy = level("old", "Entry", 700, "old");
    const m = landed(empty, legacy, stated);
    const incoming = STOREYS.map((s, i) => ({ ...s, name: "Entry", elevationMm: i * 700 }));
    expect(planLevelSync(m, REF, incoming).rows.map(r => r.levelId)).toEqual(["synced", "old"]);
  });

  it("takes the first in the model when both state one, or neither does", () => {
    const stated = landed(empty, level("imp-entry", "Entry", 0, "s1", false), level("imp-upper", "Upper", 3600, "s2", false), ...synced(false));
    expect(moves(stated)).toEqual([["update", "imp-entry"], ["update", "imp-upper"]]);
    expect(moves(landed(imported(), ...synced(true)))).toEqual([["update", "imp-entry"], ["update", "imp-upper"]]);
  });
});

describe("an old copy that stays unlisted", () => {
  const listed = (m: ModelState) => modelLevels(m).map((l) => String(l.id)).sort();
  const both = () => landed(imported(), level("lvl-s1", "Entry", 0, "s1", false), level("lvl-s2", "Upper", 4300, "s2", false));
  /** The change, then its undo: the levels listed after each. */
  const thenUndone = (m: ModelState, command: Command) => {
    const done = ok(m, command);
    const undone = ok(done.model, { type: "undo", revision: done.changeset.revision } as Command, [done.changeset]);
    return [listed(done.model), listed(undone.model)];
  };

  it("comes back when the synced level is deleted, and goes again on undo", () => {
    expect(thenUndone(both(), { type: "delete_elements", ids: ["lvl-s2"], policy: "refuse" })).toEqual([["imp-upper", "lvl-s1"], ["lvl-s1", "lvl-s2"]]);
  });

  it("comes back when a drawn level that shares only its name is renamed, and goes again on undo", () => {
    const drawn = { ...level("drawn", "Upper", 0, "x", false), source: undefined } as Level;
    const m = landed(landed(empty, UPPER), drawn);
    // Another floor, as on main: the drawn one is the only "Upper" listed.
    expect(listed(m)).toEqual(["drawn"]);
    expect(thenUndone(m, { type: "update_level", levelId: "drawn", name: "Ground" })).toEqual([["drawn", "imp-upper"], ["drawn"]]);
  });

  it("still holds up what stands on it, at its own height, and its plan still shows it", () => {
    const wall = { type: "create_element", elementId: "w", kind: "wall", levelId: "imp-upper", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } } } as Command;
    const view = { type: "create_view", viewId: "v", name: "Upper plan", viewType: "floor_plan", props: { level: "Upper", scale: 50 } } as Command;
    const before = ok(withUpgradePolicy(() => true, () => ok(imported(), wall)).model, view).model;
    const m = landed(before, level("lvl-s1", "Entry", 0, "s1", false), level("lvl-s2", "Upper", 4300, "s2", false));
    expect(listed(m)).toEqual(["lvl-s1", "lvl-s2"]);
    expect(m.elements.w).toEqual(before.elements.w);
    expect(elementsAabb(m, ["w"])).toEqual(elementsAabb(before, ["w"]));
    expect(visibleViewLevelElements(m, m.elements.v as ViewElement).map((el) => el.id)).toContain("w");
  });
});

describe("an old copy stays with its level through new storey ids and renames", () => {
  const both = () => landed(imported(), level("lvl-s1", "Entry", 0, "s1", false), level("lvl-s2", "Upper", 4300, "s2", false));
  const storeys = (tag: string): SyncStorey[] => [
    { storeyId: `${tag}1`, name: "Entry", elevationMm: 0, levelId: `lvl-${tag}1` },
    { storeyId: `${tag}2`, name: "Upper", elevationMm: 4300, levelId: `lvl-${tag}2` },
  ];
  const sync = (tag: string): Command => ({ type: "sync_levels", referenceId: REF, storeys: storeys(tag) });
  const rename: Command = { type: "update_level", levelId: "lvl-s2", name: "Level 2" };
  const listed = (m: ModelState) => [ids(modelLevels(m)), levelsByHeight(m).map((l) => l.elevationMm)];
  const ONLY_SYNCED = [["lvl-s1", "lvl-s2"], [0, 4300]];
  /** The copy as it was, but for the storey it is tied to. */
  const copyIn = (m: ModelState) => m.elements["imp-upper"] as Level;

  it.each([
    ["renamed, then new ids", [rename, sync("n")]],
    ["new ids, then renamed", [sync("n"), rename]],
    ["renamed between two files with new ids", [sync("n"), rename, sync("r")]],
  ])("%s", (_order, commands) => {
    let m = both();
    for (const c of commands) {
      m = ok(m, c).model;
      expect(listed(m)).toEqual(ONLY_SYNCED);
    }
    expect(copyIn(m)).toMatchObject({ name: "Upper", elevationMm: 3600, source: { storeyId: (m.elements["lvl-s2"] as Level).source?.storeyId } });
    expect(copyIn(m)).not.toHaveProperty("partition");
  });

  it("renamed after an older version took the new ids for the synced level alone", () => {
    const m = landed(imported(), level("lvl-s1", "Entry", 0, "n1", false), level("lvl-s2", "Upper", 4300, "n2", false));
    expect(listed(m)).toEqual(ONLY_SYNCED);
    expect(listed(ok(m, rename).model)).toEqual(ONLY_SYNCED);
  });

  it("the preview and the change's words name only the levels people see, and the same file again changes nothing", () => {
    const m = ok(both(), rename).model;
    const plan = planLevelSync(m, REF, storeys("n"));
    expect([...plan.rows, ...plan.orphaned].filter((r) => r.levelId.startsWith("imp-"))).toEqual([]);
    expect(plan.rows.map((r) => r.levelId)).toEqual(["lvl-s1", "lvl-s2"]);
    const done = ok(m, sync("n"));
    const told = executeCommand(m, sync("n"));
    expect(told.ok && told.summary).toEqual(expect.arrayContaining(["Level 2 now follows Upper in the linked model"]));
    expect(told.ok && told.summary?.filter((line) => /^(Added|Upper|Moved|Renamed)/.test(line))).toEqual([]);
    expect(planLevelSync(done.model, REF, storeys("n"))).toMatchObject({ changes: false, orphaned: [] });
    expect(refused(done.model, sync("n"))).toMatch(/already match/);
  });

  it("undo puts both back on the old storey ids", () => {
    const m = ok(both(), rename).model;
    const done = ok(m, sync("n"));
    const undone = ok(done.model, { type: "undo", revision: done.changeset.revision } as Command, [done.changeset]).model;
    expect([copyIn(undone).source, (undone.elements["lvl-s2"] as Level).source]).toEqual([copyIn(m).source, (m.elements["lvl-s2"] as Level).source]);
    expect(listed(undone)).toEqual(ONLY_SYNCED);
  });

  it("keeps the copies of two buildings with the same floor name apart", () => {
    const m = landed(
      empty,
      level("old-a", "Ground", 0, "a"), level("old-b", "Ground", 300, "b"),
      level("lvl-a", "Ground", 0, "a", false), level("lvl-b", "Ground (2)", 300, "b", false),
    );
    const listedIds = (x: ModelState) => ids(modelLevels(x));
    expect(listedIds(m)).toEqual(["lvl-a", "lvl-b"]);
    const renamed = ok(m, { type: "update_level", levelId: "lvl-a", name: "Lobby" }).model;
    expect(renamed.elements["old-b"]).toBe(m.elements["old-b"]);
    expect(listedIds(renamed)).toEqual(["lvl-a", "lvl-b"]);
    const without = ok(renamed, { type: "delete_elements", ids: ["lvl-a"], policy: "refuse" }).model;
    expect(listedIds(without)).toEqual(["lvl-b", "old-a"]);
  });

  it("leaves alone another linked model's level, and an old level that is the storey's own", () => {
    const other = { ...level("other", "Upper", 3000, "o2"), source: { referenceId: "ref-other", storeyId: "s2", storeyName: "Upper" } };
    const m = landed(both(), other);
    expect(ok(m, sync("n")).model.elements.other).toBe(m.elements.other);
    const only = imported();
    const renamed = ok(only, { type: "update_level", levelId: "imp-upper", name: "Level 2" }).model;
    expect(renamed.elements["imp-entry"]).toBe(only.elements["imp-entry"]);
    expect(copyIn(renamed).source).toEqual(copyIn(only).source);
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
