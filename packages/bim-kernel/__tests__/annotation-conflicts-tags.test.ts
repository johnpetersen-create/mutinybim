/**
 * @jest-environment node
 *
 * Tags in the annotation conflict analysis (Phase 5B-1): a tag is analysed by its item's own measured box, only when it
 * is drawn, and its words are not counted a second time.
 */
import {
  DEFAULT_SETTINGS,
  analyzeAnnotationConflicts,
  buildViewScene,
  withUpgradePolicy,
  planCommit,
  type AnnotationConflictReport,
  type Command,
  type CommandRequest,
  type ModelState,
} from "../src";

const FT = 304.8;

let seq = 0;
function commit(head: ModelState, command: Command): ModelState {
  seq += 1;
  const req: CommandRequest = {
    idempotencyKey: `tag-conf-${seq}-key`,
    baseRevision: head.revision,
    actor: { id: "a", name: "Agent", kind: "agent" },
    command,
  };
  const d = planCommit(head, [], req, () => "2026-12-09T00:00:00.000Z");
  if (!d.ok) throw new Error(`${command.type} refused: ${d.error.message}`);
  return d.model;
}

function seed(): ModelState {
  let m: ModelState = { modelId: "tag-conf", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = commit(m, {
    type: "save_part_types",
    types: [
      {
        typeId: "pt-eq",
        definition: {
          familyName: "Equipment",
          typeName: "Unit",
          category: "mechanical_equipment",
          typeParams: [],
          typeValues: {},
          instanceParams: [],
          tagFields: [],
          source: { kind: "builtin", libraryVersion: "1" },
          connectors: [],
          geometry: [{ kind: "box", center: [0, 0, 1200], size: [600, 600, 600] }],
          symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
        },
      },
    ],
  });
  m = commit(m, { type: "place_part", partId: "eq-1", typeId: "pt-eq", levelId: "lvl-1", position: { x: 5 * FT, y: 5 * FT }, offsetMm: 0, mark: "EQ-1" });
  m = commit(m, { type: "create_tag_style", styleId: "ts-box", name: "Boxed Mark", lines: ["{mark}"], box: "box" });
  m = commit(m, { type: "create_view", viewId: "v-plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: 0, y: 0 }, max: { x: 10 * FT, y: 10 * FT } }, props: { level: "Level 1", scale: 48, cropView: true } });
  return m;
}

const tag = (m: ModelState, id: string, x: number, y: number): ModelState =>
  commit(m, { type: "add_drawing_item", itemId: id, ownerId: "v-plan", shape: "tag", points: [{ x, y }], tag: { elementId: "eq-1", template: "fields", leader: false, styleId: "ts-box" } });

const ext = (m: ModelState, o = {}): AnnotationConflictReport => analyzeAnnotationConflicts(m, "v-plan", { extended: true, ...o });

describe("tags", () => {
  it("analyses a drawn tag by its own box, once", () => {
    const r = ext(tag(seed(), "tag-a", 3 * FT, 3 * FT), { includeInventory: true });
    expect(r.analyzed.tagBoxes).toBe(1);
    expect((r.inventory ?? []).filter((e) => e.role === "tag")).toHaveLength(1);
    // its words are inside the box, not a second free-text box
    expect((r.inventory ?? []).filter((e) => e.role === "free_text" && e.text === "EQ-1")).toHaveLength(0);
    expect(r.conflicts).toEqual([]);
  });

  it("does not analyse tags in standard coverage", () => {
    const r = analyzeAnnotationConflicts(tag(seed(), "tag-a", 3 * FT, 3 * FT), "v-plan");
    expect(r.analyzed.tagBoxes).toBe(0);
    expect(r.coverage).toBe("standard");
  });

  it("reports two tags on top of each other as annotation against a symbol, and tags apart as clear", () => {
    const over = tag(tag(seed(), "tag-a", 3 * FT, 3 * FT), "tag-b", 3 * FT + 96, 3 * FT);
    const r = ext(over);
    const hit = r.conflicts.filter((c) => c.type === "annotation_symbol");
    expect(hit).toHaveLength(1);
    expect(hit[0]!.a.role).toBe("tag");
    expect(hit[0]!.b.role).toBe("tag");
    expect(hit[0]!.classification).toBe("definite");
    expect(hit[0]!.itemIds).toEqual(["tag-a", "tag-b"]);
    const apart = tag(tag(seed(), "tag-a", 3 * FT, 3 * FT), "tag-b", 7 * FT, 7 * FT);
    expect(ext(apart).conflicts).toEqual([]);
  });

  it.each(["tag-a", "tag-b"])("does not attribute a visible tag's text to hidden sibling %s", (hidden) => {
    const over = tag(tag(seed(), "tag-a", 3 * FT, 3 * FT), "tag-b", 3 * FT + 96, 3 * FT);
    const hide = (hiddenElementIds: string[]) => withUpgradePolicy(() => true, () =>
      commit(over, { type: "set_view_properties", viewId: "v-plan", props: { hiddenElementIds } }));
    const one = hide([hidden]);
    const words = buildViewScene(one, "v-plan").scene.primitives.filter((p) => p.kind === "text" && p.text === "EQ-1");
    expect(words).toHaveLength(1);
    const report = ext(one, { includeInventory: true });
    expect(report.analyzed.tagBoxes).toBe(1);
    expect(report.inventory?.filter((e) => e.role === "tag").map((e) => e.itemId)).toEqual([hidden === "tag-a" ? "tag-b" : "tag-a"]);
    expect(report.conflicts).toEqual([]);
    expect(ext(hide(["tag-a", "tag-b"])).analyzed.tagBoxes).toBe(0);
  });

  it("checks the separation of two tags against a clearance rule in paper mm", () => {
    const m0 = tag(seed(), "tag-a", 3 * FT, 3 * FT);
    const at = (dx: number) => tag(m0, "tag-b", 3 * FT + dx * 48, 3 * FT);
    // find the gap by asking for a large rule, then move the second tag to leave 0.5 mm of paper
    const pair = (r: AnnotationConflictReport) => r.conflicts.filter((c) => c.kind === "clearance" && c.itemIds.join() === "tag-a,tag-b");
    const probe = (dx: number) => pair(ext(at(dx), { clearance: { rules: { annotation_symbol: 100 } } }))[0];
    const d20 = probe(20)?.clearanceMm as number;
    expect(d20).toBeGreaterThan(0);
    const dx = 20 - (d20 - 0.5);
    const r = ext(at(dx), { clearance: { defaultMm: 1 } });
    const c = pair(r);
    expect(c).toHaveLength(1);
    expect(c[0]!.type).toBe("annotation_symbol");
    expect(Math.abs((c[0]!.clearanceMm as number) - 0.5)).toBeLessThan(0.05);
    expect(c[0]!.exactness).toBe("approximate");
    expect(pair(ext(at(dx + 3), { clearance: { defaultMm: 1 } }))).toEqual([]);
  });
});
