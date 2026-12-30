/**
 * @jest-environment node
 *
 * A collector's tag went with it when the collector was replaced (#378). The tag moves to the pipe the caller names
 * and keeps everything else, or the whole move is refused.
 */
import { documentIndex, elementsDrawnInView, planTagRetarget, validateModel, type Command, type DrawingItem, type TagSpec } from "../src";
import { K15Model } from "./k15-fixtures";

const FT = 304.8;
const COND = { id: "sys-cond", kind: "condensate" as const, name: "Condensate" };
const pvc = (nominalIn: number) => ({ shape: "pipe" as const, nominalMm: nominalIn * 25.4, material: "pvc" as const });
const at = (x: number, y: number) => ({ x: x * FT, y: y * FT });

function building(): K15Model {
  const model = new K15Model();
  const pipe = { type: "route_run" as const, levelId: "lvl-1", domain: "pipe" as const, system: COND, elevationMm: 9 * FT };
  model.ok({ ...pipe, idPrefix: "old", size: pvc(3), points: [at(0, 0), at(40, 0)] });
  // The replacement is drawn the other way round, and is half as long.
  model.ok({ ...pipe, idPrefix: "new", size: pvc(4), points: [at(30, -3), at(10, -3)] });
  model.ok({ ...pipe, idPrefix: "other", size: pvc(2), points: [at(0, 8), at(40, 8)] });
  model.ok({ type: "route_run", levelId: "lvl-1", domain: "duct", system: { id: "sys-sa", kind: "supply_air", name: "Supply" }, elevationMm: 10 * FT, idPrefix: "duct", size: { shape: "round", diameter: 254 }, points: [at(0, 14), at(20, 14)] });
  const plan = (viewId: string, crop: { x0: number; y0: number; x1: number; y1: number }): Command => ({ type: "create_view", viewId, name: viewId, viewType: "floor_plan", crop: { min: at(crop.x0, crop.y0), max: at(crop.x1, crop.y1) }, props: { level: "Level 1", scale: 48 } });
  model.ok(plan("plan-a", { x0: -5, y0: -10, x1: 45, y1: 20 }));
  model.ok(plan("plan-b", { x0: -5, y0: -10, x1: 45, y1: 20 }));
  model.ok({ type: "create_tag_style", styleId: "style-cond", name: "Condensate size", lines: ["{size} COND"], box: "none" });
  const tag = (itemId: string, ownerId: string, spec: Partial<TagSpec>, x: number): Command => ({ type: "add_drawing_item", itemId, ownerId, shape: "tag", points: [at(x, 4)], tag: { elementId: "old-s1", template: "pipe_size", leader: true, ...spec } });
  model.ok(tag("t-a", "plan-a", { styleId: "style-cond", leaderOverride: true, mask: true, textSizeMm: 3, elbow: at(14, 2), anchorT: 0.375 }, 12));
  model.ok(tag("t-b", "plan-b", { template: "fields", fields: ["size"], elbow: "auto" }, 20));
  model.ok({ type: "add_drawing_item", itemId: "t-other", ownerId: "plan-a", shape: "tag", points: [at(5, 10)], tag: { elementId: "other-s1", template: "pipe_size", leader: false } });
  return model;
}
const item = (m: K15Model, id: string) => m.el(id) as unknown as DrawingItem;
const move = (m: K15Model, spec: Parameters<typeof planTagRetarget>[1]) => {
  const plan = planTagRetarget(m.head, spec);
  if ("refusal" in plan) throw new Error(plan.refusal);
  return plan.tags;
};

describe("moving a replaced element's tags to its replacement (#378)", () => {
  it("keeps each tag's id, view, place, style, look and elbow, in every view, and leaves other tags alone", () => {
    const m = building();
    const before = { a: item(m, "t-a"), b: item(m, "t-b"), other: item(m, "t-other") };
    const tags = move(m, { from: ["old-s1"], to: "new-s1" });
    expect(tags.map((t) => [t.id, t.viewName])).toEqual([["t-a", "plan-a"], ["t-b", "plan-b"]]);
    expect(tags[0]?.printed).not.toEqual(tags[0]?.prints);
    for (const t of tags) m.ok({ type: "update_drawing_item", itemId: t.id, tag: t.tag });
    m.ok({ type: "delete_elements", ids: ["old-s1"], policy: "disconnect" });

    const { version: _v, authoredRev: _r, ...was } = before.a;
    expect(item(m, "t-a")).toMatchObject({ ...was, tag: { ...was.tag, elementId: "new-s1", anchorT: expect.any(Number) } });
    expect(item(m, "t-b").tag).toEqual({ ...before.b.tag, elementId: "new-s1" });
    expect(item(m, "t-other")).toBe(before.other);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("puts a hand-placed leader dot at the nearest place on a pipe drawn the other way", () => {
    // The dot was 15 ft east; the new pipe runs west from 30 to 10, so 15 ft is three quarters along.
    expect(move(building(), { from: ["old-s1"], to: "new-s1", tagIds: ["t-a"] })[0]?.tag.anchorT).toBeCloseTo(0.75, 3);
  });

  it("moves only the tags named, and deleting without a move still takes the tag", () => {
    const m = building();
    for (const t of move(m, { from: ["old-s1"], to: "new-s1", tagIds: ["t-b"] })) m.ok({ type: "update_drawing_item", itemId: t.id, tag: t.tag });
    m.ok({ type: "delete_elements", ids: ["old-s1"], policy: "disconnect" });
    expect(m.head.elements["t-a"]).toBeUndefined();
    expect(documentIndex(m.head).tagsByElement.get("new-s1")?.map((t) => t.id)).toEqual(["t-b"]);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("undoes and redoes with the pipe, and saves and reloads", () => {
    const m = building();
    const before = item(m, "t-a");
    const [first] = move(m, { from: ["old-s1"], to: "new-s1", tagIds: ["t-a"] });
    const saved = m.ok({ type: "update_drawing_item", itemId: "t-a", tag: first!.tag });
    const after = item(m, "t-a").tag;
    expect((JSON.parse(JSON.stringify(m.head.elements)) as typeof m.head.elements)["t-a"]).toEqual(item(m, "t-a"));
    const undone = m.ok({ type: "undo", revision: saved.revision });
    expect(item(m, "t-a").tag).toEqual(before.tag);
    m.ok({ type: "undo", revision: undone.revision });
    expect(item(m, "t-a").tag).toEqual(after);
  });

  it.each([
    ["a missing replacement", { from: ["old-s1"], to: "gone" }, 'There is no element "gone" to move the tags to.'],
    ["an old element already deleted", { from: ["gone"], to: "new-s1" }, "Move its tags before you delete it"],
    ["another trade", { from: ["old-s1"], to: "duct-s1" }, "old-s1 is a pipe (run segment) and duct-s1 is a duct (run segment)"],
    ["another kind of element", { from: ["old-s1"], to: "plan-a" }, "only to the same kind of element"],
    ["the same element", { from: ["old-s1"], to: "old-s1" }, "both the old element and its replacement"],
    ["a tag on something else", { from: ["old-s1"], to: "new-s1", tagIds: ["t-other"] }, "t-other isn't a tag on old-s1"],
  ])("refuses %s", (_name, spec, words) => {
    const plan = planTagRetarget(building().head, spec);
    expect("refusal" in plan ? plan.refusal : plan).toContain(words);
  });

  it("refuses a replacement a tag's own view doesn't show, unless that tag is left out", () => {
    const m = building();
    m.ok({ type: "set_view_crop", viewId: "plan-b", crop: { min: at(-5, -1), max: at(45, 20) } } as Command);
    const plan = planTagRetarget(m.head, { from: ["old-s1"], to: "new-s1" });
    expect(plan).toEqual({ refusal: expect.stringContaining("\"plan-b\" doesn't show new-s1, so tag t-b there would point at nothing") });
    expect(move(m, { from: ["old-s1"], to: "new-s1", tagIds: ["t-a"] })).toHaveLength(1);
  });

  it("refuses a cropped replacement even when the original left the crop too", () => {
    const m = building();
    m.ok({ type: "set_view_crop", viewId: "plan-b", crop: { min: at(-5, 2), max: at(45, 20) } } as Command);
    expect(move(m, { from: ["old-s1"], to: "other-s1", tagIds: ["t-b"] })).toHaveLength(1);
    expect(planTagRetarget(m.head, { from: ["old-s1"], to: "new-s1" })).toEqual({ refusal: expect.stringContaining("doesn't show new-s1, so tag t-b") });
  });

  it("refuses a replacement outside a locked 3D view's box", () => {
    const m = building();
    m.ok({
      type: "create_3d_view", viewId: "detail", name: "Collector detail", projection: "orthographic",
      camera: { eye: { ...at(20, 0), z: 200 * FT }, target: { ...at(20, 0), z: 9 * FT }, up: { x: 0, y: 1, z: 0 }, fovDeg: 45, orthoHeightMm: 30000 },
      cropBox: { center: { ...at(20, 0), z: 7 * FT }, halfSize: { ...at(25, 5), z: 7 * FT }, rotationDeg: 0 },
    } as Command);
    m.ok({ type: "set_view_properties", viewId: "detail", props: { locked: true } } as Command);
    m.ok({ type: "add_drawing_item", itemId: "t-3d", ownerId: "detail", shape: "tag", points: [at(0, 2)], tag: { elementId: "old-s1", template: "pipe_size", leader: true } });
    expect(move(m, { from: ["old-s1"], to: "new-s1" })).toHaveLength(3);
    expect(planTagRetarget(m.head, { from: ["old-s1"], to: "other-s1" })).toEqual({ refusal: expect.stringContaining("doesn't show other-s1, so tag t-3d") });
  });

  it("refuses to retarget a duct tag to conduit despite a shared style category", () => {
    const m = building();
    m.ok({ type: "route_run", idPrefix: "feed", levelId: "lvl-1", domain: "conduit", size: { shape: "conduit", tradeSizeMm: 19.05, conduitType: "emt" }, elevationMm: 3000, system: { id: "power", kind: "power" }, points: [at(0, 10), at(25, 10)] });
    m.ok({ type: "add_drawing_item", itemId: "t-air", ownerId: "plan-a", shape: "tag", points: [at(5, 16)], tag: { elementId: "duct-s1", template: "duct_size", leader: true } });
    expect(planTagRetarget(m.head, { from: ["duct-s1"], to: "feed-s1" })).toEqual({ refusal: expect.stringContaining("feed-s1 is a conduit") });
  });

  it("keeps a different discipline's visible pipe in a section until its crop excludes it", () => {
    const m = building();
    m.ok({ type: "route_run", levelId: "lvl-1", domain: "pipe", system: { id: "sys-cw", kind: "domestic_cold_water", name: "Cold water" }, elevationMm: 9 * FT, idPrefix: "cw", size: pvc(4), points: [at(0, -3), at(40, -3)] });
    // At x = 20 ft, the cut crosses both axes at 9 ft up: old at station 10 ft and CW at 7 ft.
    m.ok({
      type: "create_view", viewId: "sec", name: "Mechanical section", viewType: "section",
      crop: { min: at(0, 0), max: at(25, 15) },
      props: { scale: 48, discipline: "mechanical", section: { start: at(20, -10), end: at(20, 15), direction: 1, depthMm: 2 * FT } },
    });
    m.ok({ type: "add_drawing_item", itemId: "t-sec", ownerId: "sec", shape: "tag", points: [at(12, 11)], tag: { elementId: "old-s1", template: "pipe_size", leader: true } });
    const view = m.el("sec");
    if (view.kind !== "view") throw new Error("Missing section");
    expect(elementsDrawnInView(m.head, view, new Set(["cw-s1"])).map(el => el.id)).toEqual(["cw-s1"]);
    const spec = { from: ["old-s1"], to: "cw-s1", tagIds: ["t-sec"] };
    expect(move(m, spec).map(t => t.tag.elementId)).toEqual(["cw-s1"]);
    m.ok({ type: "set_view_crop", viewId: "sec", crop: { min: at(9, 0), max: at(25, 15) } });
    expect(planTagRetarget(m.head, spec)).toEqual({ refusal: expect.stringContaining("doesn't show cw-s1, so tag t-sec") });
  });

  it("refuses a replacement of a discipline the tag's plan leaves out", () => {
    const m = building();
    m.ok({ type: "route_run", levelId: "lvl-1", domain: "pipe", system: { id: "sys-cw", kind: "domestic_cold_water", name: "Cold water" }, elevationMm: 9 * FT, idPrefix: "cw", size: pvc(4), points: [at(0, -3), at(40, -3)] });
    m.ok({ type: "set_view_properties", viewId: "plan-b", props: { discipline: "mechanical" } } as Command);
    expect(planTagRetarget(m.head, { from: ["old-s1"], to: "cw-s1", tagIds: ["t-b"] })).toEqual({ refusal: expect.stringContaining("doesn't show cw-s1") });
    expect(move(m, { from: ["old-s1"], to: "new-s1", tagIds: ["t-b"] })).toHaveLength(1);
  });
});
