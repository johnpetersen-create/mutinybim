/**
 * @jest-environment node
 *
 * Arc grid lines. A round building is set out on concentric ring grid lines
 * (A, B, C) crossed by straight radial ones (1, 2, 3). A ring is a true
 * circular arc, up to a full circle: drawn, labelled, picked, crossed and
 * measured as the arc. Before this a grid line could only be drawn straight,
 * and a grid placed on an arc was drawn, picked and crossed as the straight
 * line between its ends.
 */
import {
  applyChangeset,
  asElementId,
  autoDimensionCommand,
  boxForRegion,
  buildViewScene,
  datumSnapLines,
  ELEMENTS_CREATE_FEATURE,
  elementPlacementOf,
  gridArcMeetings,
  gridArcOf,
  gridArcSnapPoints,
  gridCurveOf,
  gridIntersection,
  GRIDS_ARC_FEATURE,
  modelAnchor,
  modelToPaper,
  paperToModel,
  pickAt,
  pickInBox,
  readLayoutPoints,
  recomputeDerived,
  buildViewPickIndex,
  resolvePlacementAnchor,
  viewCropAndWindow,
  type GridLine,
  type ModelState,
  type PlacementAnchor,
  type Primitive,
  type Vec2,
  type ViewElement,
} from "../src";
import { ALL, element, twoLevels, type Log } from "./a13a-fixtures";

const id = asElementId;
const C: Vec2 = { x: 30_000, y: 20_000 };
const polar = (r: number, deg: number, c: Vec2 = C): Vec2 => ({ x: c.x + r * Math.cos((deg * Math.PI) / 180), y: c.y + r * Math.sin((deg * Math.PI) / 180) });
const distC = (p: Vec2) => Math.hypot(p.x - C.x, p.y - C.y);

const ring = (elementId: string, radiusMm: number, startAngleDeg = 0, sweepDeg = 360, more: Record<string, unknown> = {}) => ({
  type: "create_element", elementId, kind: "grid", levelId: "L1", placement: { kind: "arc", center: C, radiusMm, startAngleDeg, sweepDeg }, ...more,
});
const radial = (elementId: string, deg: number, from = 0, to = 18_000) => ({ type: "create_element", elementId, kind: "grid", levelId: "L1", placement: { kind: "line", start: polar(from, deg), end: polar(to, deg) } });
const grid = (m: ModelState, gid: string): GridLine => {
  const el = element(m, gid);
  if (el.kind !== "grid") throw new Error(`${gid} is a ${el.kind}`);
  return el;
};
const view = (m: ModelState, vid = "plan"): ViewElement => {
  const v = element(m, vid);
  if (v.kind !== "view") throw new Error("no view");
  return v;
};
const plan = (m: Log, viewId = "plan", props: Record<string, unknown> = {}) => m.ok({ type: "create_view", viewId, name: viewId, viewType: "floor_plan", props: { level: "Level 1", scale: 96, ...props } });

/** Rings A (part), B (nearly closed), C (full) and radials 1 to 3. */
function round(): Log {
  const m = twoLevels("ring-grid");
  m.ok(ring("ga", 6000, 20, 140));
  m.ok(ring("gb", 9000, 95, 350));
  m.ok(ring("gc", 12_000));
  m.ok(radial("g1", 100));
  m.ok(radial("g2", 60, 3000));
  m.ok(radial("g3", 90, 3000, 10_000));
  plan(m);
  return m;
}
const bubbles = (prims: readonly Primitive[]) => prims.flatMap((p) => (p.kind === "circle" && Math.abs(p.r - 4.2) < 0.01 ? [p.at] : []));
const textAt = (prims: readonly Primitive[], text: string) => prims.flatMap((p) => (p.kind === "text" && p.text === text ? [p.at] : []));

describe("drawing an arc grid line", () => {
  it("keeps the true arc, one full circle or less, and labels rings with letters and radials with numbers", () => {
    const m = round();
    for (const [gid, r, start, sweep, label] of [["ga", 6000, 20, 140, "A"], ["gb", 9000, 95, 350, "B"], ["gc", 12_000, 0, 360, "C"]] as const) {
      const arc = gridArcOf(grid(m.head, gid));
      if (!arc) throw new Error(`${gid} is not an arc`);
      expect(grid(m.head, gid).label).toBe(label);
      expect(Math.abs(arc.center.x - C.x)).toBeLessThan(0.05);
      expect(Math.abs(arc.center.y - C.y)).toBeLessThan(0.05);
      expect(Math.abs(arc.radiusMm - r)).toBeLessThan(0.05);
      expect((arc.startAngle * 180) / Math.PI).toBeCloseTo(start, 3);
      expect((arc.sweep * 180) / Math.PI).toBeCloseTo(sweep, 3);
      expect(arc.full).toBe(sweep === 360);
    }
    expect(["g1", "g2", "g3"].map((g) => grid(m.head, g).label)).toEqual(["1", "2", "3"]);
    // Drawn clockwise, it is the same arc from the other end.
    m.ok(ring("cw", 15_000, 90, -200, { label: "CW" }));
    expect((gridArcOf(grid(m.head, "cw"))!.sweep * 180) / Math.PI).toBeCloseTo(-200, 3);
  });

  it("is refused in words when it is no arc, on a kind that has none, or on a server that would draw its chord", () => {
    const m = twoLevels();
    expect(m.refused(ring("g", 5))).toContain('radius of at least 0.394"');
    expect(m.refused(ring("g", 5000, 0, 0.2))).toContain("sweeps at least 1°");
    expect(m.refused(ring("g", 5000, 0, 400))).toContain("at most 360°");
    expect(m.refused({ ...ring("w", 5000, 0, 90), kind: "wall" })).toBe("A wall is drawn on a line, not on an arc; only a grid line is drawn on an arc");
    const older = (feature: string) => feature !== GRIDS_ARC_FEATURE;
    expect(m.refused(ring("g", 5000), older)).toContain("older version");
    expect(older(ELEMENTS_CREATE_FEATURE)).toBe(true);
    // The same server still takes a straight grid.
    m.ok(radial("g1", 0), older);
  });

  it("can be placed again on another arc, never on a path a grid can't be, and never sent to an older server", () => {
    const m = round();
    const path = (segments: unknown[]) => ({ type: "set_element_placement", elementId: "ga", placement: { kind: "path", levelId: "L1", start: { x: 0, y: 0 }, segments, offsetMm: 0, lateral: "center" } });
    const half = [{ kind: "arc", to: { x: 8000, y: 0 }, bulge: 1 }];
    expect(m.refused(path(half), (f) => f !== GRIDS_ARC_FEATURE)).toContain("older version");
    const turn = [...half, { kind: "arc", to: { x: 0, y: 0 }, bulge: 1 }];
    expect(m.refused(path([...turn, ...turn]))).toContain("one circular arc");
    expect(m.refused(path([{ kind: "arc", to: { x: 10, y: 0 }, bulge: 1 }]))).toContain("radius of at least");
    m.ok(path(half));
    expect(gridArcOf(grid(m.head, "ga"))).toMatchObject({ radiusMm: 4000, center: { x: 4000 } });
    const bent = [{ kind: "line", to: { x: 8000, y: 0 } }, { kind: "line", to: { x: 8000, y: 5000 } }];
    expect(m.refused({ type: "set_element_placement", elementId: "ga", placement: null })).toContain("its placement is that arc");
    expect(m.refused(path(bent))).toBe("Grid A can't follow that path: a grid line is one straight line or one circular arc");
  });

  it("saves, reloads and undoes exactly", () => {
    const m = twoLevels();
    const before = m.head;
    const cs = m.ok(ring("gc", 12_000, 30, 330));
    const reopened = recomputeDerived(JSON.parse(JSON.stringify(m.head)) as ModelState).model;
    expect(reopened.elements["gc"]).toEqual(m.head.elements["gc"]);
    expect(gridCurveOf(grid(reopened, "gc"))).toEqual(gridCurveOf(grid(m.head, "gc")));
    expect(applyChangeset(before, cs).elements["gc"]).toEqual(m.head.elements["gc"]);
    m.ok({ type: "undo", revision: cs.revision });
    expect(m.head.elements["gc"]).toBeUndefined();
  });

  it("keeps its shape when an older writer moved only its ends", () => {
    const m = round();
    const shift = (p: Vec2) => ({ x: p.x + 1000, y: p.y - 500 });
    for (const gid of ["ga", "gb", "gc"]) {
      const was = grid(m.head, gid);
      const now: GridLine = { ...was, start: shift(was.start), end: shift(was.end) };
      const [a, b] = [gridArcOf(was)!, gridArcOf(now)!];
      expect(b.radiusMm).toBeCloseTo(a.radiusMm, 2);
      expect(b.sweep).toBeCloseTo(a.sweep, 6);
      expect(b.center.x).toBeCloseTo(a.center.x + 1000, 2);
      const read = elementPlacementOf({ ...m.head.elements, [gid]: now }, now);
      expect(read?.placement.kind).toBe("path");
    }
  });
});

describe("an arc grid line on a plan", () => {
  it("draws along the arc and never across its chord, with a bubble at each open end", () => {
    const m = round();
    const { scene, frame } = buildViewScene(m.head, "plan");
    const c = modelToPaper(frame, C);
    const r = (p: Vec2) => Math.hypot(p.x - c.x, p.y - c.y) * 96;
    const lines = scene.primitives.flatMap((p) => (p.kind === "line" ? [p] : []));
    // Ring A's pieces all lie on its circle, and there are enough to be round.
    const onA = lines.filter((l) => Math.abs(r(l.a) - 6000) < 5 && Math.abs(r(l.b) - 6000) < 5);
    expect(onA.length).toBeGreaterThan(20);
    const [s, e] = [grid(m.head, "ga").start, grid(m.head, "ga").end].map((p) => modelToPaper(frame, p));
    const chord = lines.filter((l) => Math.hypot(l.a.x - s!.x, l.a.y - s!.y) < 0.5 && Math.hypot(l.b.x - e!.x, l.b.y - e!.y) < 0.5);
    expect(chord).toHaveLength(0);
    expect(textAt(scene.primitives, "A")).toHaveLength(2);
    // The full ring is one true circle with one bubble on it.
    const full = scene.primitives.filter((p) => p.kind === "circle" && Math.abs(p.r * 96 - 12_000) < 1);
    expect(full).toHaveLength(1);
    const [cAt] = textAt(scene.primitives, "C");
    expect(textAt(scene.primitives, "C")).toHaveLength(1);
    expect(Math.abs(r(cAt!) - 12_000)).toBeLessThan(100);
    expect(bubbles(scene.primitives).length).toBeGreaterThanOrEqual(5);
  });

  it("is on the plan of every level, in the view's extent, and cropped to its window", () => {
    const m = twoLevels();
    m.ok(ring("gc", 12_000));
    plan(m);
    const window = { min: { x: C.x - 14_000, y: C.y - 14_000 }, max: { x: C.x + 14_000, y: C.y + 14_000 } };
    m.ok({ type: "create_view", viewId: "up", name: "up", viewType: "floor_plan", crop: window, props: { level: "Level 2", scale: 96 } });
    for (const v of ["plan", "up"]) expect(textAt(buildViewScene(m.head, v).scene.primitives, "A")).toHaveLength(1);
    // The ring alone sets the extent: the whole circle is inside the view, not a dot at its start.
    const { crop } = viewCropAndWindow(m.head, view(m.head));
    for (const deg of [0, 90, 180, 270]) {
      const p = polar(12_000, deg);
      expect(p.x > crop.min.x && p.x < crop.max.x && p.y > crop.min.y && p.y < crop.max.y).toBe(true);
    }
    // A crop over the east side draws that piece and its label, and nothing of the ring outside it.
    m.ok({ type: "create_view", viewId: "crop", name: "crop", viewType: "floor_plan", crop: { min: { x: C.x + 9000, y: C.y - 3000 }, max: { x: C.x + 15_000, y: C.y + 3000 } }, props: { level: "Level 1", scale: 96 } });
    // The west crop cannot be found from either flat endpoint (both are due east).
    m.ok({ type: "create_view", viewId: "west", name: "west", viewType: "floor_plan", crop: { min: { x: C.x - 15_000, y: C.y - 3000 }, max: { x: C.x - 9000, y: C.y + 3000 } }, props: { level: "Level 1", scale: 96 } });
    expect(textAt(buildViewScene(m.head, "west").scene.primitives, "A").length).toBeGreaterThanOrEqual(1);
    const cropped = buildViewScene(m.head, "crop");
    expect(textAt(cropped.scene.primitives, "A").length).toBeGreaterThanOrEqual(1);
    const xs = cropped.scene.primitives.flatMap((p) => (p.kind === "line" ? [paperToModel(cropped.frame, p.a).x] : []));
    expect(xs.length).toBeGreaterThan(5);
    expect(Math.min(...xs)).toBeGreaterThan(C.x + 9000);
    // A crop inside the ring that it never enters shows none of it.
    m.ok({ type: "create_view", viewId: "middle", name: "middle", viewType: "floor_plan", crop: { min: { x: C.x - 3000, y: C.y - 3000 }, max: { x: C.x + 3000, y: C.y + 3000 } }, props: { level: "Level 1", scale: 96 } });
    expect(textAt(buildViewScene(m.head, "middle").scene.primitives, "A")).toHaveLength(0);
  });

  it("does not fit a 3D crop box to the coincident ends of a ring as if it were an axis", () => {
    const m = twoLevels();
    const region = { min: { x: 38_000, y: 17_000, z: 500 }, max: { x: 39_000, y: 19_000, z: 1500 } };
    const module = boxForRegion(m.head, region);
    m.ok(ring("gc", 12_000));
    expect(boxForRegion(m.head, region)).toEqual(module);
    m.ok(radial("east", 90));
    expect(boxForRegion(m.head, region)).not.toEqual(module);
  });

  it("is picked on the arc, not on its chord or inside the ring", () => {
    const m = round();
    const index = buildViewPickIndex(m.head, view(m.head));
    expect(pickAt(index, polar(6010, 80), 60)).toContain("ga");
    expect(pickAt(index, polar(12_000, 270), 60)).toContain("gc");
    expect(pickAt(index, polar(12_000, 135), 60)).toContain("gc");
    expect(pickAt(index, C, 60)).not.toContain("gc");
    const a = grid(m.head, "ga");
    expect(pickAt(index, { x: (a.start.x + a.end.x) / 2, y: (a.start.y + a.end.y) / 2 }, 60)).not.toContain("ga");
    const box = (x: number, y: number, h: number): [Vec2, Vec2] => [{ x: x - h, y: y - h }, { x: x + h, y: y + h }];
    expect(pickInBox(index, ...box(C.x, C.y, 13_000), "window")).toContain("gc");
    expect(pickInBox(index, ...box(C.x, C.y, 11_000), "window")).not.toContain("gc");
  });

  it("shows in a section where the cut crosses the arc, twice for a ring", () => {
    const m = twoLevels();
    m.ok(ring("gc", 12_000));
    m.ok({ type: "create_view", viewId: "sec", name: "Section", viewType: "section", props: { scale: 96, section: { start: { x: C.x - 20_000, y: C.y }, end: { x: C.x + 20_000, y: C.y }, direction: 1, depthMm: 6000 } } });
    const at = textAt(buildViewScene(m.head, "sec").scene.primitives, "A");
    expect(at).toHaveLength(2);
    expect(Math.abs(at[0]!.x - at[1]!.x) * 96).toBeCloseTo(24_000, 0);
  });

  it("only prints a hidden group's ring and straight grid when the section shows that group", () => {
    const m = twoLevels();
    m.ok(ring("ring", 12_000, 0, 360, { label: "HX" }));
    m.ok({ ...radial("axis", 90, -5000, 5000), label: "HY" });
    m.ok({ type: "create_group", groupId: "study", name: "Study", defaultVisibility: "hide" });
    m.ok({ type: "assign_elements_to_group", groupId: "study", ids: ["ring", "axis"] });
    const section = { start: polar(20_000, 180), end: polar(20_000, 0), direction: 1, depthMm: 6000 };
    m.ok({ type: "create_view", viewId: "sec", name: "Section", viewType: "section", props: { scale: 96, section } });
    const heads = () => {
      const prims = buildViewScene(m.head, "sec").scene.primitives;
      return ["HX", "HY"].map(label => textAt(prims, label).length);
    };
    expect(heads()).toEqual([0, 0]);
    m.ok({ type: "set_view_properties", viewId: "sec", props: { groupDisplay: { study: "show" } } });
    expect(heads()).toEqual([2, 1]);
  });
});

describe("where an arc grid line crosses another", () => {
  const cross = (m: Log, a: string, b: string, near?: Vec2) => gridIntersection(m.head.elements, id(a), id(b), near ? { near } : {});

  it("keeps both crossings of equal rings whose centres are half a millimetre apart", () => {
    const m = twoLevels("close-rings");
    const draw = (name: string, x: number, radiusMm: number) => {
      m.ok({ type: "create_element", elementId: name, kind: "grid", levelId: "L1", placement: { kind: "arc", center: { x, y: 0 }, radiusMm, startAngleDeg: 0, sweepDeg: 360 } });
      return gridCurveOf(grid(m.head, name));
    };
    const a = draw("a", 0, 1000);
    const b = draw("b", 0.5, 1000);
    const snaps = gridArcSnapPoints([a, b]).sort((p, q) => p.y - q.y);
    expect(snaps).toHaveLength(2);
    const ambiguous = cross(m, "a", "b");
    expect(!ambiguous.ok && ambiguous.reason).toContain("cross twice");
    for (const [i, sign] of [-1, 1].entries()) {
      const y = sign * Math.sqrt(1000 ** 2 - 0.25 ** 2);
      expect(snaps[i]?.x).toBeCloseTo(0.25, 8);
      expect(snaps[i]?.y).toBeCloseTo(y, 8);
      const chosen = cross(m, "a", "b", { x: 0, y: sign * 1200 });
      expect(chosen.ok && chosen.point).toEqual(snaps[i]);
    }
    const concentric = draw("c", 0, 900);
    expect(gridArcSnapPoints([a, concentric])).toEqual([]);
    const none = cross(m, "a", "c", { x: 0, y: 1000 });
    expect(!none.ok && none.reason).toContain("share a centre");
  });

  it("meets each radial once, at the ring's radius on the radial's side", () => {
    const m = round();
    for (const [r, g, deg] of [["ga", "g1", 100], ["ga", "g2", 60], ["gb", "g1", 100], ["gc", "g2", 60], ["gc", "g3", 90]] as const) {
      const radius = { ga: 6000, gb: 9000, gc: 12_000 }[r];
      for (const hit of [cross(m, r, g), cross(m, g, r)]) {
        if (!hit.ok) throw new Error(hit.reason);
        const want = polar(radius, deg);
        expect(Math.hypot(hit.point.x - want.x, hit.point.y - want.y)).toBeLessThan(0.1);
      }
    }
  });

  it("refuses in words where they don't cross, or cross twice, unless told which", () => {
    const m = round();
    m.ok({ type: "create_element", elementId: "dia", kind: "grid", levelId: "L1", label: "D", placement: { kind: "line", start: polar(14_000, 180), end: polar(14_000, 0) } });
    m.ok({ type: "create_element", elementId: "far", kind: "grid", levelId: "L1", label: "F", placement: { kind: "line", start: { x: 0, y: -50_000 }, end: { x: 9000, y: -50_000 } } });
    m.ok(radial("south", 270, 1000));
    const reason = (a: string, b: string) => {
      const r = cross(m, a, b);
      return r.ok ? "crossed" : r.reason;
    };
    expect(reason("gc", "dia")).toContain("cross twice");
    expect(reason("gc", "far")).toBe("Grid line F passes outside arc grid line C, so they don't cross");
    expect(reason("ga", "south")).toContain("only where the arc isn't drawn");
    expect(reason("gb", "gc")).toBe("Arc grid lines B and C share a centre, so they never cross");
    const west = cross(m, "gc", "dia", polar(9000, 200));
    expect(west.ok && distC(west.point)).toBeCloseTo(12_000, 1);
    expect(west.ok && west.point.x).toBeLessThan(C.x);
  });

  it("carries a footing anchored to the crossing, or along the arc, when the ring is redrawn", () => {
    const m = round();
    const at = (anchor: PlacementAnchor) => {
      const r = resolvePlacementAnchor(m.head.elements, anchor);
      if (!r.ok) throw new Error(r.reason);
      return r.point;
    };
    m.ok({ type: "create_element", kind: "component", category: "footing", elementId: "f1", levelId: "L1", placement: { kind: "point", position: C } });
    m.ok({ type: "set_element_anchor", elementId: "f1", anchor: { kind: "grid_intersection", gridIds: ["gc", "g2"] } });
    const pos = () => {
      const footing = element(m.head, "f1");
      if (footing.kind !== "component") throw new Error("Missing footing");
      return footing.position;
    };
    expect(distC(pos())).toBeCloseTo(12_000, 1);
    m.ok({ type: "set_element_placement", elementId: "gc", placement: { kind: "path", levelId: "L1", start: { x: C.x + 15_000, y: C.y }, segments: [{ kind: "arc", to: { x: C.x - 15_000, y: C.y }, bulge: 1 }, { kind: "arc", to: { x: C.x + 15_000, y: C.y }, bulge: 1 }], offsetMm: 0, lateral: "center" } });
    expect(distC(pos())).toBeCloseTo(15_000, 1);
    // A quarter of the way round, 500 mm to the left: toward the centre of a counter-clockwise ring.
    const q = at({ kind: "grid_offset", gridId: id("gc"), alongMm: (15_000 * Math.PI) / 2, offsetMm: 500 });
    expect(q.x).toBeCloseTo(C.x, 1);
    expect(q.y).toBeCloseTo(C.y + 14_500, 1);
  });
});

describe("what can't use an arc yet says so or leaves it out", () => {
  it("offers no straight snap line for an arc, and keeps the straight ones", () => {
    const m = round();
    expect(datumSnapLines(m.head, id("L1")).map((l) => l.datumId)).toEqual(["g1", "g2", "g3"]);
  });

  it("refuses an arc as what a run trims to or aligns with, and still takes a straight grid line", () => {
    const m = round();
    m.ok({ type: "create_element", elementId: "w1", kind: "wall", levelId: "L1", placement: { kind: "line", start: polar(1000, 100), end: polar(5000, 100) } });
    expect(m.refused({ type: "align_elements", referenceId: "gc", elementIds: ["w1"], axis: "center" })).toBe(
      "Can't align to grid line C: it is drawn on an arc, and this works to straight lines. Use a straight grid line, or a reference plane across the arc",
    );
    expect(m.refused({ type: "trim_extend_runs", mode: "single", primaryId: "gc", targetIds: ["w1"] })).toContain("Can't trim or extend to grid line C");
    m.ok({ type: "align_elements", referenceId: "g1", elementIds: ["w1"], axis: "center" });
  });

  it("refuses an arc in a string of automatic dimensions, by name, and dimensions the straight ones", () => {
    const m = round();
    for (const x of [0, 6000]) m.ok({ type: "create_element", elementId: `s${x}`, kind: "grid", levelId: "L1", placement: { kind: "line", start: { x, y: 0 }, end: { x, y: 40_000 } } });
    const opts = { mode: "chain", idPrefix: "ad" } as const;
    expect(autoDimensionCommand(m.head, "plan", view(m.head), ["s0", "gc"], opts)).toMatch(/^Grid line C is drawn on an arc/);
    expect(typeof autoDimensionCommand(m.head, "plan", view(m.head), ["s0", "s6000"], opts)).toBe("object");
  });

  it("refuses to jog an arc's bubble sideways in a view, and still jogs a straight grid line's", () => {
    const m = round();
    const why = "Grid line C is drawn on an arc, so its bubble can't be offset sideways. Start or end the arc somewhere else to move its bubble";
    expect(m.refused({ type: "set_view_properties", viewId: "plan", props: { gridHeadOffsetsMm: { gc: 6 } } })).toBe(why);
    expect(m.refused({ type: "create_view", viewId: "plan2", name: "plan2", viewType: "floor_plan", props: { level: "Level 1", gridHeadOffsetsMm: { gc: 6 } } })).toBe(why);
    expect(m.refused({ type: "set_view_properties", viewId: "plan", props: { gridHeads: { manual: { gc: { a: 6 } } } } })).toBe(why);
    m.ok({ type: "set_view_properties", viewId: "plan", props: { gridHeadOffsetsMm: { g1: 6 } } });
  });

  it("puts a tag or dimension that follows the arc's middle on the arc", () => {
    const m = round();
    const p = modelAnchor(m.head, { elementId: "ga", anchor: "mid" });
    expect(p && distC(p)).toBeCloseTo(gridArcOf(grid(m.head, "ga"))?.radiusMm ?? 0, 1);
  });

  it("lists every point two grid lines share where an arc is one of them, on both as drawn", () => {
    const m = round();
    m.ok({ type: "create_element", elementId: "dia", kind: "grid", levelId: "L1", placement: { kind: "line", start: polar(14_000, 180), end: polar(14_000, 0) } });
    const meet = (a: string, b: string) => gridArcMeetings(gridCurveOf(grid(m.head, a)), gridCurveOf(grid(m.head, b)));
    expect(meet("gc", "dia")).toHaveLength(2);
    const layout = readLayoutPoints(m.head, { levelId: "L1", gridIntersections: true });
    const ends = layout.points.filter(p => p.sourceIds.includes("gc") && p.sourceIds.includes("dia"));
    expect(ends.map(p => p.x).sort((a, b) => a - b)).toEqual([C.x - 12_000, C.x + 12_000]);
    expect(new Set(ends.map(p => p.name)).size).toBe(2);
    expect(meet("gc", "gb")).toEqual([]);
    expect(meet("g1", "dia")).toEqual([]);
  });
});

describe("straight grid lines are untouched", () => {
  it("stores, crosses and draws them as before", () => {
    const m = twoLevels();
    m.ok({ type: "create_element", elementId: "g1", kind: "grid", levelId: "L1", placement: { kind: "line", start: { x: 0, y: -1000 }, end: { x: 0, y: 9000 } } }, (f) => f !== GRIDS_ARC_FEATURE);
    m.ok({ type: "create_element", elementId: "gA", kind: "grid", levelId: "L1", placement: { kind: "line", start: { x: 2000, y: 3000 }, end: { x: 9000, y: 3000 } } }, ALL);
    expect(gridCurveOf(grid(m.head, "g1"))).toEqual({ kind: "line", start: { x: 0, y: -1000 }, end: { x: 0, y: 9000 } });
    // Still infinite lines: gA stops 2 m short of g1.
    expect(gridIntersection(m.head.elements, id("g1"), id("gA"))).toEqual({ ok: true, point: { x: 0, y: 3000 } });
    plan(m);
    const { scene } = buildViewScene(m.head, "plan");
    expect(textAt(scene.primitives, "1")).toHaveLength(2);
    expect(textAt(scene.primitives, "A")).toHaveLength(2);
  });
});
