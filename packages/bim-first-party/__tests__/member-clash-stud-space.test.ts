// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * `struct.member_clash` against a wall that states its layers. A post, a
 * header or a king stud between the studs is part of that wall's framing. One
 * too deep for them, or one that crosses the wall, is still a clash.
 */
import { ARCHITECTURE_LAYER_SETS } from "@permitzip/bim-pack-architecture";
import { DEFAULT_LINT_CONFIG, lintEdit, LintEngine } from "@permitzip/bim-lint";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();

const IN = 25.4, FT = 304.8;
type Layer = readonly [materialId: string, inches: number, studSpace?: boolean];
const partition = (studs: number): readonly Layer[] => [["project.gyp", 5 / 8], ["project.stud", studs, true], ["project.gyp", 5 / 8]];
const BRICK: readonly Layer[] = [["project.brick", 3.625], ["project.ply", 0.5], ["project.stud", 5.5, true], ["project.gyp", 5 / 8]];

/** A 20 ft wall along x, 10 ft tall, centred on y = 0. `layers` may be a layer set's id. */
function wall(layers: readonly Layer[] | string, thicknessIn: number, side?: "left" | "right") {
  const m = twoLevels("member-clash-stud-space");
  for (const [id, name] of [["project.gyp", "gypsum board"], ["project.stud", "stud layer"], ["project.ply", "sheathing"], ["project.brick", "face brick"], ["project.cmu", "block"]] as const) m.ok({ type: "save_catalog_entry", entry: { type: "material", id, name, category: "building", color: "#cccccc" } });
  if (typeof layers !== "string") m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.w", name: "W", layers: layers.map(([materialId, inches, studSpace]) => ({ materialId, thicknessMm: inches * IN, function: "structure", ...(studSpace === undefined ? {} : { studSpace }) })) } });
  m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", values: { mark: "W-1", "material.layer_set": typeof layers === "string" ? layers : "project.w", ...(side ? { "material.exterior_side": side } : {}) }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 20 * FT, y: 0 } }, size: { thicknessMm: Math.round(thicknessIn * IN), heightMm: 10 * FT } });
  return {
    m,
    /** A post as tall as the wall, clear of its ends: one that starts at the wall's base and stops short is a joint there. */
    post(depthIn: number, y = 0) {
      m.ok({ type: "create_element", kind: "column", elementId: "post", levelId: "L1", values: { mark: "P-1" }, placement: { kind: "point", position: { x: 5 * FT, y: y * IN } }, size: { widthMm: Math.round(depthIn * IN), depthMm: Math.round(depthIn * IN), heightMm: 10 * FT } });
    },
    /** A beam `x0` to `x1` ft along the wall (or from `y0` to `y1` in. across it), its underside at `under` ft. */
    beam(widthIn: number, from: readonly [number, number], to: readonly [number, number], under: number) {
      const line = { kind: "line", start: { x: from[0] * FT, y: from[1] * IN }, end: { x: to[0] * FT, y: to[1] * IN } } as const;
      const top = under * FT + 9.25 * IN;
      m.ok({ type: "create_element", kind: "beam", elementId: "beam", levelId: "L1", values: { mark: "B-1" }, placement: line, size: { widthMm: Math.round(widthIn * IN), depthMm: 9.25 * IN } });
      m.ok({ type: "set_element_placement", elementId: "beam", placement: { ...line, levelId: "L1", lateral: "center", vertical: "top", startOffsetMm: top, endOffsetMm: top } });
    },
    found() {
      const engine = new LintEngine();
      engine.build(m.head);
      return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["struct.member_clash"] }).map((f) => `${f.severity}: ${f.message}`);
    },
  };
}
const OVERLAP = /^error: .*(B-1|P-1).* overlap/;

describe("struct.member_clash and the studs of a layered wall", () => {
  it("leaves a post, a king stud and a header in the studs alone", () => {
    const post = wall(partition(3.5), 4.75);
    post.post(3);
    expect(post.found()).toEqual([]);
    const header = wall(partition(3.5), 4.75);
    header.beam(3, [4, 0], [9, 0], 7);
    expect(header.found()).toEqual([]);
  });

  it("still finds one that stands partly in a recess of the wall, and leaves a header that passes through one", () => {
    // No command writes a recess yet, so the wall is given one directly: 60 mm into its right face.
    const cut = (w: ReturnType<typeof wall>, over: object) => {
      const own = w.m.head.elements["wall"];
      w.m.head = { ...w.m.head, elements: { ...w.m.head.elements, wall: { ...own, cuts: [{ id: "r", kind: "recess", face: "right", fromMm: 4 * FT, toMm: 6 * FT, bottomMm: 600, topMm: 2400, depthMm: 60, ...over }] } } } as never;
    };
    for (const over of [{}, { fromMm: 5 * FT, depthMm: 106 }]) {
      const post = wall(partition(3.5), 4.75);
      post.post(3);
      cut(post, over);
      expect(post.found()).toEqual([expect.stringMatching(OVERLAP)]);
    }
    const header = wall(partition(3.5), 4.75);
    header.beam(3, [3, 0], [9, 0], 7);
    cut(header, { topMm: 2600, depthMm: 106 });
    expect(header.found()).toEqual([]);
    cut(header, { topMm: 7.4 * FT, depthMm: 106 });
    expect(header.found()).toEqual([expect.stringMatching(OVERLAP)]);
  });

  it("still finds one buried in solid wall beside a recess, which makes no joint of it", () => {
    const solid = (over: object | null, put: (w: ReturnType<typeof wall>) => void) => {
      const w = wall([["project.cmu", 200 / IN]], 200 / IN);
      put(w);
      const own = w.m.head.elements["wall"];
      const cuts = over && [{ id: "r", kind: "recess", face: "left", fromMm: 1000, toMm: 2000, bottomMm: 0, topMm: 500, depthMm: 100, ...over }];
      w.m.head = { ...w.m.head, elements: { ...w.m.head.elements, wall: { ...own, ...(cuts ? { cuts } : {}) } } } as never;
      return w.found();
    };
    const post = (w: ReturnType<typeof wall>) => w.post(80 / IN, 50 / IN);
    const along = (from: number, to: number) => (w: ReturnType<typeof wall>) => w.beam(80 / IN, [from / FT, 50 / IN], [to / FT, 50 / IN], 4);
    const around = { bottomMm: 500, topMm: 2000 };
    // The recess reaches one end of the post, or the beam starts in it. The rest stands in solid wall.
    for (const [over, put] of [[{}, post], [{ bottomMm: 2000, topMm: 10 * FT }, post], [around, along(1100, 5000)]] as const) {
      expect(solid(null, put)).toEqual([expect.stringMatching(OVERLAP)]);
      expect(solid(over, put)).toEqual([expect.stringMatching(OVERLAP)]);
    }
    expect(solid(around, along(1100, 1900))).toEqual([]);
    // A beam that ends in the wall is a joint, also where it comes in through the recess.
    const seated = (w: ReturnType<typeof wall>) => w.beam(80 / IN, [1500 / FT, 2000 / IN], [1500 / FT, -50 / IN], 4);
    expect(solid(null, seated)).toEqual([]);
    expect(solid(around, seated)).toEqual([]);
  });

  it("finds it again when only the wall's project material or the recess changes, with the post untouched", () => {
    const w = wall(partition(3.5), 4.75);
    const finish = (pattern: string) => w.m.ok({ type: "save_catalog_entry", entry: { type: "material", id: "project.finish", name: "Finish", category: "finish", color: "#cccccc", pattern } });
    finish("concrete");
    w.post(3);
    const own = w.m.head.elements["wall"] as never as { values: object };
    const put = (over: object) => { w.m.head = { ...w.m.head, revision: w.m.head.revision + 1, elements: { ...w.m.head.elements, wall: { ...own, values: { ...own.values, "material.id": "project.finish" }, ...over } } } as never; };
    const cuts = (depthMm: number) => ({ cuts: [{ id: "r", kind: "recess", face: "right", fromMm: 4 * FT, toMm: 6 * FT, bottomMm: 600, topMm: 2400, depthMm }] });
    put(cuts(60));
    const engine = new LintEngine();
    engine.build(w.m.head);
    const edits: readonly (readonly [() => void, "new" | "resolved"])[] = [
      [() => finish("glass"), "resolved"],
      [() => finish("concrete"), "new"],
      [() => put(cuts(10)), "resolved"],
      [() => put(cuts(60)), "new"],
    ];
    for (const [edit, side] of edits) {
      const before = w.m.head;
      edit();
      const after = w.m.head;
      const changedIds = Object.keys(after.elements).filter((id) => before.elements[id] !== after.elements[id]);
      expect(changedIds).not.toContain("post");
      const block = lintEdit(engine, { before, after, changedIds, options: { config: DEFAULT_LINT_CONFIG, onlyRules: ["struct.member_clash"] }, budgetMs: Infinity });
      expect([block.status, block.new.length, block.resolved.length]).toEqual(["ok", side === "new" ? 1 : 0, side === "resolved" ? 1 : 0]);
      expect(w.found()).toHaveLength(side === "new" ? 1 : 0);
      expect(engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["struct.member_clash"] })).toHaveLength(side === "new" ? 1 : 0);
    }
  });

  it("leaves a post alone that fills the studs exactly", () => {
    const w = wall(partition(5.5), 6.75);
    w.post(5.5);
    expect(w.found()).toEqual([]);
  });

  it("leaves a triple 2x header alone that rests on a window's head", () => {
    const w = wall(partition(5.5), 6.75);
    w.m.ok({ type: "create_hosted", elementId: "win", kind: "opening", openingType: "window", hostId: "wall", s: 6 * FT, side: 1, size: { widthMm: 4 * FT, heightMm: 4 * FT }, values: { "opening.sill_mm": 3 * FT } });
    w.beam(4.5, [3.5, 0], [8.5, 0], 7);
    expect(w.found()).toEqual([]);
    const low = wall(partition(5.5), 6.75);
    low.m.ok({ type: "create_hosted", elementId: "win", kind: "opening", openingType: "window", hostId: "wall", s: 6 * FT, side: 1, size: { widthMm: 4 * FT, heightMm: 4 * FT }, values: { "opening.sill_mm": 3 * FT } });
    low.beam(4.5, [3.5, 0], [8.5, 0], 6.5);
    expect(low.found()).toHaveLength(1);
  });

  it("finds studs that lie off the wall's centre line, whichever way the wall was drawn", () => {
    // 10 1/4 in. of wall: the studs' middle is 1 3/4 in. from its centre line, away from the brick.
    for (const [side, y] of [["left", -1.75], ["right", 1.75]] as const) {
      const inside = wall(BRICK, 10.25, side);
      inside.post(5.5, y);
      expect(inside.found()).toEqual([]);
      const mirrored = wall(BRICK, 10.25, side);
      mirrored.post(5.5, -y);
      expect(mirrored.found()).toEqual([expect.stringMatching(/P-1 doesn't fit in the studs of W-1: it stands .* into sheathing and face brick/)]);
    }
  });

  it("names the layers a post or blocking stands into", () => {
    const post = wall(partition(3.5), 4.75);
    post.post(5.5);
    expect(post.found()).toEqual([expect.stringMatching(/^error: P-1 doesn't fit in the studs of W-1: it stands 0'-1" into gypsum board and out of the wall's face/)]);
    // From the studs out into the brick, short of its face.
    const blocking = wall(BRICK, 10.25, "left");
    blocking.beam(1.5, [5, -3], [5, 3.5], 4);
    expect(blocking.found()).toEqual([expect.stringMatching(/B-1 doesn't fit in the studs of W-1: it stands .* into sheathing and face brick/)]);
  });

  it("still reports a beam across the wall, and a post in brick or block", () => {
    const across = wall(partition(3.5), 4.75);
    across.beam(3, [5, -60], [5, 60], 4);
    expect(across.found()).toEqual([expect.stringMatching(OVERLAP)]);
    const block = wall([["project.gyp", 5 / 8], ["project.cmu", 7.625], ["project.gyp", 5 / 8]], 8.875);
    block.post(3);
    expect(block.found()).toEqual([expect.stringMatching(OVERLAP)]);
    const veneer = wall(BRICK, 10.25, "left");
    veneer.post(3, 3.4);
    expect(veneer.found()).toEqual([expect.stringMatching(OVERLAP)]);
  });
});

describe("the shipped layer sets", () => {
  it("mark studs in the partitions and nowhere else", () => {
    expect(ARCHITECTURE_LAYER_SETS.filter((s) => s.layers.some((l) => l.studSpace)).map((s) => s.id)).toEqual(["architecture.int_partition_gypsum", "architecture.int_partition_oak_feature"]);
  });

  it("let a post stand in the shipped gypsum partition", () => {
    const w = wall("architecture.int_partition_gypsum", 124 / IN);
    w.post(3.5);
    expect(w.found()).toEqual([]);
  });
});
