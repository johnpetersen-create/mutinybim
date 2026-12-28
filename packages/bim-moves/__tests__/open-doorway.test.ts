/** @jest-environment node */
// Synthetic walls. Every distance is worked by hand; a probe slides square through the wall, which stands on y = 0.
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { checkStraightMove, type MoveAnswer } from "../src";
import { moveWallAroundOpenings } from "../src/move-building-envelope";

installFirstPartyAddOns();
type Data = Record<string, unknown>;
type Pt = readonly [number, number];
const rec = (id: string, kind: string, data: Data) => ({ id, kind, version: 1, authoredRev: {}, partition: { level: "floor" }, ...data }) as unknown as BimElement;
const definition = (more: Data) => ({ familyName: "Test", typeName: "Test", category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
  geometry: [], symbol: [], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" }, ...more });
const model = (list: readonly BimElement[]): ModelState => ({ modelId: "doorway", revision: 1 as ModelState["revision"],
  elements: Object.fromEntries([rec("floor", "level", { name: "floor", elevationMm: 0 }), ...list].map(e => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS });
const wall = (id = "wall", more: Data = {}) => rec(id, "wall", { start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, thickness: 200, height: 3000, wallType: "simple", ...more });
/** A plain hole from x = 2000 to 3000, floor to 2100, unless it says otherwise. */
const hole = (id = "hole", more: Data = {}, values: Data = {}) => rec(id, "opening", { hostId: "wall", openingType: "opening", offset: 2500, width: 1000, height: 2100,
  position: { x: 2500, y: 0 }, values: { "opening.sill_mm": 0, ...values }, ...more });
const placed = (id: string, typeId: string, x: number, y: number, z: number, more: Data = {}) =>
  rec(id, "part", { typeId, levelId: "floor", position: { x, y }, offsetMm: z, rotationDeg: 0, values: {}, mark: id, ...more });

/** Slide a box spanning x0..x1 and z0..z1 from 950 mm in front of the wall's centre to 950 mm behind it. */
function pass(list: readonly BimElement[], [x0, x1]: Pt, [z0, z1]: Pt = [100, 200]): MoveAnswer {
  const type = rec("probe-type", "part_type", { definition: definition({ geometry: [{ kind: "box", center: [0, 0, 0], size: [x1 - x0, 100, z1 - z0] }] }) });
  return checkStraightMove(model([...list, type, placed("probe", "probe-type", (x0 + x1) / 2, -1000, (z0 + z1) / 2)]),
    { partId: "probe", kind: "slide", localAxis: [0, 1, 0], fromMm: 0, toMm: 2000 }, []);
}
const stoppedBy = (a: MoveAnswer) => [...a.contacts.map(c => c.obstacleId), ...a.unresolved].sort();
const grade = (a: MoveAnswer, id: string) => a.coverage.find(c => c.id === id);

it("a plain opening is a way through, up to its jambs and head", () => {
  const list = [wall(), hole()];
  const through = pass(list, [2001, 2999], [1, 2099]);
  expect(through).toMatchObject({ state: "clear", unresolved: [], clearBeforeMm: 2000 });
  expect(grade(through, "wall")).toMatchObject({ grade: "outer", reason: "wall-in-pieces-around-its-openings" });
  expect(grade(through, "hole")).toMatchObject({ grade: "reference", reason: "opening-with-nothing-in-it" });
  for (const [x, z] of [[[1999, 2500], [1, 2099]], [[2500, 3001], [1, 2099]], [[2001, 2999], [1, 2101]]] as const) {
    const answer = pass(list, x, z);
    expect(answer).toMatchObject({ state: "not-proven", contacts: [], unresolved: ["wall"] });
    // The probe's face starts at y = -950 and the wall's near face is y = -100.
    expect(answer.clearBeforeMm).toBeCloseTo(850, 2);
  }
});

it("a shut door or a window still fills the hole, with or without a stored class", () => {
  for (const more of [{ openingType: "door" }, { openingType: "door", classId: "arch.door" }, { openingType: "window" }]) {
    const answer = pass([wall(), hole("hole", more)], [2300, 2700], [900, 1000]);
    expect(stoppedBy(answer)).toEqual(["hole"]);
    expect(grade(answer, "hole")).toMatchObject({ grade: "outer", reason: "registered-whole-solid-envelope" });
  }
});

it("a cased opening keeps its lining and nothing else", () => {
  const list = [wall(), hole("hole", { openingType: "cased_opening" })];
  expect(pass(list, [2100, 2900]).state).toBe("clear");
  expect(stoppedBy(pass(list, [2010, 2900]))).toEqual(["hole"]);
});

it("an opening of a class this build does not know stays unread, though the wall is cut", () => {
  const answer = pass([wall(), hole("hole", { classId: "someone.elses_door" })], [2300, 2700]);
  expect(answer).toMatchObject({ state: "not-proven", unresolved: ["hole"], clearBeforeMm: 0 });
});

it("a plain opening classed as something else does not read as empty", () => {
  for (const classId of ["mep.electrical_equipment", "gen.generic_model"])
    expect(stoppedBy(pass([wall(), hole("hole", { classId })], [2300, 2700]))).toEqual(["hole"]);
});

it("heights are measured from the wall's own level", () => {
  const up = { partition: { level: "upper" }, levelId: "upper" };
  const list = [rec("upper", "level", { name: "upper", elevationMm: 4000 }), wall("wall", up), hole("hole", up)];
  expect(pass(list, [2100, 2900], [4010, 6090]).state).toBe("clear");
  const answer = pass(list, [2100, 2900], [6000, 6200]);
  expect(stoppedBy(answer)).toEqual(["wall"]);
  expect(answer.clearBeforeMm).toBeCloseTo(850, 2);
});

it("every piece of the wall reaches a little past what is drawn", () => {
  const m = model([wall(), hole()]), host = m.elements.wall;
  if (host?.kind !== "wall") throw Error("Expected the wall");
  const points = moveWallAroundOpenings(m, host)?.flatMap(c => c.points) ?? [];
  expect(Math.min(...points.map(p => p.y))).toBeLessThan(-100);
  expect(Math.max(...points.filter(p => p.x < 2500 && p.z < 2000).map(p => p.x))).toBeGreaterThan(2000);
  expect(Math.min(...points.map(p => p.z))).toBeLessThan(0);
});

it("sills, stacked holes and overlapping holes leave exactly the wall between them", () => {
  const list = [wall(), hole("low", { height: 1000 }, { "opening.sill_mm": 500 }), hole("high", { height: 800 }, { "opening.sill_mm": 1700 }),
    hole("side", { offset: 3200, height: 1500 }, { "opening.sill_mm": 800 })];
  expect(pass(list, [2100, 2600], [510, 1490]).state).toBe("clear");
  expect(pass(list, [2100, 2600], [1710, 2490]).state).toBe("clear");
  expect(pass(list, [2100, 3600], [810, 1490]).state).toBe("clear");
  expect(stoppedBy(pass(list, [2100, 2600], [100, 510]))).toEqual(["wall"]);
  expect(stoppedBy(pass(list, [2100, 2600], [1490, 1710]))).toEqual(["wall"]);
  expect(stoppedBy(pass(list, [2100, 3600], [510, 700]))).toEqual(["wall"]);
});

it("a hole taller than the wall has no head, and one past the wall's end stops nothing there", () => {
  expect(pass([wall(), hole("hole", { height: 4000 })], [2010, 2990], [10, 2990]).state).toBe("clear");
  const list = [wall(), hole("hole", { offset: 5900 })];
  expect(pass(list, [5410, 6300]).state).toBe("clear");
  expect(stoppedBy(pass(list, [5390, 6300]))).toEqual(["wall"]);
});

it("a recess beside a doorway counts as wall, and the doorway stays open", () => {
  const cuts = [{ id: "r", kind: "recess", face: "right", fromMm: 2800, toMm: 4500, bottomMm: 0, topMm: 2500, depthMm: 100 }];
  const list = [wall("wall", { cuts }), hole()];
  expect(pass(list, [2001, 2999], [1, 2099]).state).toBe("clear");
  // Into the open recess: not proven clear, and stopped at the wall's face as without it.
  const answer = pass(list, [3500, 4000]);
  expect(answer).toMatchObject({ state: "not-proven", contacts: [], unresolved: ["wall"] });
  expect(answer.clearBeforeMm).toBeCloseTo(850, 2);
});

it("the wall's hole follows the cut, not the opening's own size (#1547)", () => {
  const cut = { "opening.cut_start_mm": 150, "opening.cut_end_mm": 50, "opening.cut_above_mm": 80 };
  const list = [wall(), hole("hole", {}, cut)];
  expect(pass(list, [1860, 3040], [10, 2170]).state).toBe("clear");
  expect(stoppedBy(pass(list, [1840, 3040]))).toEqual(["wall"]);
  expect(stoppedBy(pass(list, [1860, 3060]))).toEqual(["wall"]);
  // A cut can't be smaller than the opening: a stored negative reach is ignored, as the kernel does.
  expect(pass([wall(), hole("hole", {}, { "opening.cut_start_mm": -200 })], [2010, 2990]).state).toBe("clear");
  // A door's frame widens to fill the extra cut.
  expect(stoppedBy(pass([wall(), hole("hole", { openingType: "door" }, cut)], [1860, 1900]))).toEqual(["hole"]);
});

it("a wall a rounding hair off square still reads in pieces, and does not stop a slide far away", () => {
  // Turning a wall 180 degrees leaves its end 3.67e-13 mm off its line.
  for (const y of [0, 3.6739403974420594e-13]) {
    const list = [wall("wall", { end: { x: -3000, y } }), hole("hole", { offset: 1500, position: { x: -1500, y: 0 } })];
    const near = pass(list, [-1999, -1001]);
    expect(grade(near, "wall")).toMatchObject({ grade: "outer", reason: "wall-in-pieces-around-its-openings" });
    expect(near.state).toBe("clear");
    expect(stoppedBy(pass(list, [-1999, -999]))).toEqual(["wall"]);
    expect(pass(list, [20000, 20100])).toMatchObject({ state: "clear", unresolved: [] });
  }
});

it("rising ground in an open doorway still stops the way through", () => {
  const points = [[1000, 0], [4000, 0], [4000, 600], [1000, 600]].map(([x = 0, z = 0], i) => ({ id: `p${i}`, easting: x / 1000, northing: i < 2 ? -0.9 : 0.9, elevation: z / 1000 }));
  const berm = rec("berm", "civil.grading_surface", { levelId: "floor", name: "Berm", role: "proposed", linearUnit: "m", points, faces: [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }] });
  expect(pass([wall(), hole()], [2100, 2900], [100, 500]).state).toBe("clear");
  const answer = pass([wall(), hole(), berm], [2100, 2900], [100, 500]);
  expect(answer.state).not.toBe("clear");
  expect(stoppedBy(answer)).toEqual(["berm"]);
});

it("a round hole is read as solid, and a doorway in the same wall stays open", () => {
  const sleeve = hole("sleeve", { offset: 4500, width: 200, height: 200 }, { "opening.sill_mm": 1000, "opening.shape": "round" });
  expect(pass([wall(), hole(), sleeve], [2010, 2990]).state).toBe("clear");
  expect(stoppedBy(pass([wall(), hole(), sleeve], [4490, 4510], [1090, 1110]))).toEqual(["wall"]);
  // Its height counts from the wall's own base.
  const raised = wall("wall", { bodyProfile: [{ atMm: 0, baseMm: 1000, topMm: 4000 }, { atMm: 6000, baseMm: 1000, topMm: 4000 }] });
  expect(stoppedBy(pass([raised, sleeve], [4490, 4510], [2090, 2110]))).toEqual(["wall"]);
});

it("two holes that meet stay a way through, unless a round hole makes the viewer draw the edge between them", () => {
  const pair = [wall(), hole("a", { height: 1200 }, { "opening.sill_mm": 900 }), hole("b", { offset: 3500, height: 1200 }, { "opening.sill_mm": 900 })];
  expect(pass(pair, [2600, 3400], [1300, 1700]).state).toBe("clear");
  const sleeve = hole("sleeve", { offset: 5000, width: 200, height: 200 }, { "opening.sill_mm": 1000, "opening.shape": "round" });
  expect(stoppedBy(pass([...pair, sleeve], [2600, 3400], [1300, 1700]))).toEqual(["wall"]);
});

it("a doorway beside a mitred corner is open, and the corner past the wall's own end is not", () => {
  const side = wall("side", { end: { x: 0, y: 4000 } });
  const list = [wall(), side, hole("hole", { offset: 700 })];
  expect(pass(list, [210, 1190]).state).toBe("clear");
  expect(stoppedBy(pass(list, [110, 1190]))).toContain("wall");
  expect(stoppedBy(pass(list, [-90, -60]))).toEqual(["side", "wall"]);
});

it("a sloped top keeps the wall under it and over the head", () => {
  const list = [wall("wall", { bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 2400 }, { atMm: 6000, baseMm: 0, topMm: 3000 }] }), hole()];
  expect(pass(list, [2010, 2990]).state).toBe("clear");
  // 2,650 mm high over the middle of the hole.
  expect(stoppedBy(pass(list, [2490, 2510], [2110, 2200]))).toEqual(["wall"]);
  expect(stoppedBy(pass(list, [2490, 2510], [2640, 2700]))).toEqual(["wall"]);
  expect(pass(list, [2490, 2510], [2660, 2700]).state).toBe("clear");
});

it("a wall joined to one from another phase stays whole", () => {
  for (const [later, cut] of [[{}, true], [{ phaseCreated: "later" }, false], [{ phaseDemolished: "later" }, false]] as const) {
    const m = model([wall(), wall("side", { end: { x: 0, y: 4000 }, ...later }), hole("hole", { offset: 700 })]), host = m.elements.wall;
    if (host?.kind !== "wall") throw Error("Expected the wall");
    expect(moveWallAroundOpenings(m, host) !== null).toBe(cut);
  }
});

const group = (more: Data) => rec("unit", "organization", { entry: { type: "group", name: "Unit",
  typical: { mark: "001", basePoint: { x: 0, y: 0 }, mode: "count", copies: [{ id: "c", mark: "002", offset: { x: 0, y: 500 }, rotationDeg: 0 }], ...more } } });
it("a typical's copy is open only if its opening is copied too", () => {
  const inUnit = { groupId: "unit" };
  expect(pass([group({}), wall("wall", inUnit), hole("hole", inUnit)], [2010, 2990]).state).toBe("clear");
  expect(stoppedBy(pass([group({}), wall("wall", inUnit), hole()], [2010, 2990]))).toEqual(["unit#002/wall", "wall"]);
});

it.each<[string, Data, Data]>([
  ["a storefront, drawn as bars and glass", { values: { "architecture.wall_function": "CURTAIN" } }, {}],
  ["a wall the viewer may draw taller than it is", { height: 299 }, {}],
  ["an opening cut in a later phase", {}, { phaseCreated: "later" }],
  ["a wall demolished before its opening", { phaseDemolished: "later" }, {}],
  ["a round hole running off its end", {}, { offset: 0, height: 1000, values: { "opening.sill_mm": 500, "opening.shape": "round" } }],
  ["a top that dips below its base", { bodyProfile: [{ atMm: 0, baseMm: 500, topMm: 400 }, { atMm: 6000, baseMm: 0, topMm: 3000 }] }, {}],
  ["an opening with an unreadable size", {}, { width: Number.NaN }],
])("keeps the whole wall for %s", (_name, wallData, holeData) => {
  const m = model([wall("wall", wallData), hole("hole", holeData)]), host = m.elements.wall;
  if (host?.kind !== "wall") throw Error("Expected the wall");
  expect(moveWallAroundOpenings(m, host)).toBeNull();
  expect(stoppedBy(pass(Object.values(m.elements), [2300, 2700]))).toContain("wall");
});

/** One part of upright leaves, each a sketch of straight lines through its corners. */
function leaves(outlines: readonly (readonly Pt[])[], more: { cut?: boolean; hollow?: boolean; round?: boolean } = {}) {
  return definition({ model: { schema: 2, id: "leaves", planDisplay: "model", referencePlanes: [], symbols: [], types: [],
    sketches: outlines.map((points, k) => ({ id: `s${k}`, name: `s${k}`, plane: "base", constraints: points.map((p, i) => ({ kind: "fix", point: `s${k}p${i}`, u: p[0], v: p[1] })),
      points: points.map((p, i) => ({ id: `s${k}p${i}`, u: p[0], v: p[1] })),
      entities: points.map((_, i) => more.round && i === 1 ? { id: `s${k}e1`, kind: "arc", center: `s${k}p0`, start: `s${k}p1`, end: `s${k}p2` } :
        { id: `s${k}e${i}`, kind: "line", a: `s${k}p${i}`, b: `s${k}p${more.hollow && i % 4 === 3 ? i - 3 : (i + 1) % points.length}` }) })),
    profiles: outlines.map((points, k) => ({ id: `r${k}`, name: `r${k}`, sketch: `s${k}`, outer: { edges: points.slice(0, more.hollow ? 4 : undefined).map((_, i) => `s${k}e${i}`) },
      ...(more.hollow ? { holes: [{ edges: [4, 5, 6, 7].map(i => `s${k}e${i}`) }] } : {}) })),
    features: outlines.map((_, k) => ({ id: `f${k}`, name: `f${k}`, kind: "extrude", profile: `r${k}`, start: 0, end: 2000, operation: more.cut && k ? "cut" : "join" })) } });
}
const leafType = (...args: Parameters<typeof leaves>) => rec("leaf-type", "part_type", { definition: leaves(...args) });
const diamond: readonly Pt[] = [[0, -300], [400, 0], [0, 300], [-400, 0]];

it("a turned leaf is exact: it stops a probe at its slanted face, and as the mover too", () => {
  // At x = 200 the near face is y = -150, and the probe's near corner starts at y = -950.
  const list = [leafType([diamond]), placed("leaf", "leaf-type", 0, 0, 0)];
  const answer = pass(list, [200, 300]);
  expect(grade(answer, "leaf")).toMatchObject({ grade: "exact", reason: "placed-convex-prisms" });
  expect(answer.contacts).toHaveLength(1);
  expect(answer.firstContactMm).toBeCloseTo(800, 9);
  expect(answer.contacts[0]?.exitMm).toBeCloseTo(1200, 9);
  expect(pass(list, [400.001, 500]).state).toBe("clear");
  const swap = checkStraightMove(model([...list, rec("post-type", "part_type", { definition: definition({ geometry: [{ kind: "box", center: [250, 1000, 100], size: [100, 100, 100] }] }) }),
    placed("post", "post-type", 0, 0, 0)]), { partId: "leaf", kind: "slide", localAxis: [0, 1, 0], fromMm: 0, toMm: 2000 }, []);
  expect(swap.firstContactMm).toBeCloseTo(800, 9);
});

it("folded leaves in an open doorway leave the gap between them, turned over or upright", () => {
  // Two leaves folded 60 degrees off the wall, hinged at the jambs.
  const c = 0.5, s = Math.sqrt(3) / 2, L = 400, t = 40;
  const west: Pt[] = [[0, 0], [L * c, L * s], [L * c - t * s, L * s + t * c], [-t * s, t * c]];
  const east: Pt[] = west.map(([x, y]) => [1000 - x, y]);
  for (const more of [{}, { mount: "turned_over", offsetMm: 2000 }]) {
    const list = [wall(), hole(), leafType([west, east]), placed("door", "leaf-type", 2000, 0, 0, more)];
    expect(pass(list, [2200.001, 2799.999]).state).toBe("clear");
    expect(pass(list, [2199.999, 2799.999])).toMatchObject({ state: "blocked", unresolved: [], contacts: [{ obstacleId: "door" }] });
  }
});

it("anything but separate straight convex joins stays unread", () => {
  const star: Pt[] = [0, 2, 4, 1, 3].map(k => [300 * Math.sin(k * 0.4 * Math.PI), 300 * Math.cos(k * 0.4 * Math.PI)]);
  const notched: Pt[] = [[0, 0], [400, 0], [400, 100], [100, 100], [100, 400], [0, 400]];
  const inner = diamond.map(([x, y]) => [x / 2, y / 2] as const), quarter: Pt[] = [[0, 0], [300, 0], [0, 300]];
  expect(grade(pass([leafType([quarter]), placed("leaf", "leaf-type", 0, 0, 0)], [900, 1000]), "leaf")?.grade).toBe("exact");
  for (const type of [leafType([star]), leafType([notched]), leafType([diamond, inner], { cut: true }), leafType([[...diamond, ...inner]], { hollow: true }), leafType([quarter], { round: true })])
    expect(pass([type, placed("leaf", "leaf-type", 0, 0, 0)], [900, 1000])).toMatchObject({ state: "not-proven", unresolved: ["leaf"], clearBeforeMm: 0 });
});
