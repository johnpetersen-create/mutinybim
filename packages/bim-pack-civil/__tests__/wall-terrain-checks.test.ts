// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, DEFAULT_SETTINGS, projectMaterialRecordId, type BimElement, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { bindModelPacks, runPackLint, withPackSet } from "@permitzip/bim-pack";
import { qty } from "@permitzip/bim-units";
import { CREATE_FEATURE_LINE } from "../src/feature-lines";
import { gradingSurfaceRecord, type TinFace, type TinVertex } from "../src/surfaces";
import { CREATE_TERRAIN_WALL_CONTACT, type TerrainWallContact } from "../src/terrain-wall-intent";
import {
  evaluateTerrainWallContact, TERRAIN_WALL_CONTACT_RULE, TERRAIN_WALL_GRADE_RULE, terrainWallFindings, terrainWallReadIssue, WALL_TERRAIN_RULES,
} from "../src/wall-terrain-checks";
import { CIVIL_SET, commit } from "./fixtures/synthetic-site";

const at = (xMm: number, yMm = 0) => ({ xMm, yMm });
const contact: TerrainWallContact = { id: "c", wallId: "wall", wallSide: "left", terrainId: "tin", from: at(0), to: at(6000) };
type Strip = [from: number, to: number, faceY: number, z0: number, z1: number];
// Each strip consists of two triangles, at the selected face or set back from it.
function surface(strips: Strip[], place = (x: number, y: number): Vec2 => ({ x, y })): BimElement {
  const points: TinVertex[] = [], faces: TinFace[] = [];
  for (const [from, to, faceY, z0, z1] of strips) {
    const i = points.length;
    for (const [s, n, z] of [[from, faceY, z0], [to, faceY, z1], [to, 1000, z1], [from, 1000, z0]] as const) {
      const { x, y } = place(s, n);
      points.push({ id: String(points.length), easting: qty("length", x, "mm"), northing: qty("length", y, "mm"), elevation: qty("length", z, "mm") });
    }
    faces.push({ a: i, b: i + 1, c: i + 2 }, { a: i, b: i + 2, c: i + 3 });
  }
  return gradingSurfaceRecord(asElementId("tin"), { id: "tin", name: "Terrain", role: "proposed", linearUnit: "mm", sourceLinearUnit: "millimeter", points, faces });
}
function site(tin: BimElement, end = { x: 6000, y: 0 }): ModelState {
  const modelId = "terrain-wall-checks";
  bindModelPacks(modelId, CIVIL_SET);
  const model: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: { tin }, connections: [],
    settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
  const level = commit(model, { type: "create_level", levelId: "L1", name: "Ground", elevationMm: 1000 });
  return commit(level, { type: "create_element", kind: "wall", elementId: "wall", levelId: "L1",
    placement: { kind: "line", start: { x: 0, y: 0 }, end }, size: { thicknessMm: 200, heightMm: 3000 } });
}
function bind(model: ModelState, changes: Partial<TerrainWallContact> = {}): ModelState {
  return withPackSet(CIVIL_SET, () => commit(model, { type: CREATE_TERRAIN_WALL_CONTACT, ...contact, ...changes }));
}
function findings(model: ModelState, ids?: string[]) {
  return runPackLint(model, CIVIL_SET, { ids, config: { tolerance_in: 0.5 } }).filter(f => f.rule === TERRAIN_WALL_CONTACT_RULE || f.rule === TERRAIN_WALL_GRADE_RULE);
}

test("lint names and locates a 50 mm setback only in the designated stretch; a light well outside it is quiet", () => {
  const model = site(surface([[0, 2000, 100, 1100, 1100], [2000, 4000, 150, 1100, 1100], [4000, 6000, 100, 1100, 1100]]));
  expect(findings(model)).toEqual([]);
  expect(findings(bind(model, { to: at(2000) }))).toEqual([]);
  const saved = bind(model);
  const all = findings(saved);
  expect(all).toHaveLength(1);
  expect(all[0]).toMatchObject({ rule: TERRAIN_WALL_CONTACT_RULE, elementIds: ["c", "tin", "wall"],
    at: { level: "Ground", y_ft: expect.closeTo(100 / 304.8), z_ft: expect.closeTo(1100 / 304.8) } });
  expect(all[0]!.message).toContain("50 mm");
  const raw = withPackSet(CIVIL_SET, () => evaluateTerrainWallContact(saved, contact, 12.7));
  expect(raw[0]?.span).toMatchObject({ kind: "gap", fromMm: 2000, toMm: 4000, distanceMm: 50 });
  for (const id of ["tin", "wall", "L1"]) expect(findings(saved, [id])).toEqual(all);
});

test("a contact half-way up a wall can pass while the design grade dips; read the observed TIN independently", () => {
  const base = site(surface([[0, 6000, 100, 2200, 2200]]));
  const line = withPackSet(CIVIL_SET, () => commit(base, { type: CREATE_FEATURE_LINE, id: "grade", name: "Design", role: "breakline",
    vertices: [{ xMm: 0, yMm: 100, elevationMm: 2200 }, { xMm: 3000, yMm: 100, elevationMm: 2050 }, { xMm: 6000, yMm: 100, elevationMm: 2200 }] }));
  expect(findings(bind(line))).toEqual([]);
  const saved = bind(line, { gradeLineId: "grade" });
  const result = findings(saved, ["grade"]);
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ rule: TERRAIN_WALL_GRADE_RULE, elementIds: ["c", "grade", "tin", "wall"] });
  expect(result[0]!.message).toContain("150 mm above");
  expect(result[0]!.at.z_ft).toBeCloseTo(2200 / 304.8);
  // 5 mm of plan separation is within the 0.5 in contact tolerance; the grade still has no elevation at the line.
  const offFace = { ...saved, elements: { ...saved.elements, tin: surface([[0, 6000, 105, 2200, 2200]]) } };
  const unknown = findings(offFace);
  expect(unknown).toHaveLength(1);
  expect(unknown[0]).toMatchObject({ rule: TERRAIN_WALL_GRADE_RULE, message: expect.stringContaining("No terrain elevation") });
  expect(withPackSet(CIVIL_SET, () => evaluateTerrainWallContact(offFace, { ...contact, gradeLineId: "grade" }, 12.7))[0])
    .toMatchObject({ atMm: { z: null }, span: { kind: "grade-unavailable", distanceMm: null } });
  const { grade: _removed, ...rest } = saved.elements;
  expect(findings({ ...saved, elements: rest })[0]).toMatchObject({ rule: TERRAIN_WALL_GRADE_RULE, subject: "grade-line" });
});

test("no coverage is unmeasured, the native marker uses the wall's level, and deleted references remain visible", () => {
  const saved = bind(site(surface([[0, 2000, 100, 2010, 2010]])));
  const raw = withPackSet(CIVIL_SET, () => evaluateTerrainWallContact(saved, contact, 12.7));
  expect(raw).toHaveLength(1);
  expect(raw[0]).toMatchObject({ atMm: { y: 100, z: null }, span: { kind: "uncovered", fromMm: 2000, toMm: 6000, distanceMm: null } });
  expect(findings(saved)[0]!.at.z_ft).toBeCloseTo(1000 / 304.8);
  for (const [id, subject] of [["tin", "terrain"], ["wall", "wall"], ["L1", "level"]] as const) {
    const { [id]: _removed, ...rest } = saved.elements;
    expect(findings({ ...saved, elements: rest })[0]?.subject).toBe(subject);
  }
});

test("editing a bound wall into a path does not report a measurement along its former axis", () => {
  const saved = bind(site(surface([[0, 6000, 100, 1400, 1400]])));
  const curved = commit(saved, { type: "set_element_placement", elementId: "wall", placement: { kind: "path", levelId: "L1",
    start: { x: 0, y: 0 }, segments: [{ kind: "arc", to: { x: 6000, y: 0 }, bulge: 0.2 }], offsetMm: 0, lateral: "center" } });
  expect(findings(curved, ["wall"])[0]?.subject).toBe("path");
});

test("an opening interrupts the contact only where the ground reaches it; the wall beside it is still checked", () => {
  // The ground stands 400 mm above the wall base and stops 50 mm short of the face over the last metre.
  const saved = bind(site(surface([[0, 5000, 100, 1400, 1400], [5000, 6000, 150, 1400, 1400]])));
  const short = findings(saved);
  expect(short.map(f => f.subject)).toEqual(["gap/5000"]);
  const hosted = { type: "create_hosted", kind: "opening", hostId: "wall", side: 1 } as const;
  // A window with its sill 900 mm up never meets this ground.
  const window = commit(saved, { ...hosted, elementId: "window", openingType: "window", s: 1500,
    size: { widthMm: 900, heightMm: 1200 }, values: { "opening.sill_mm": 900 } });
  expect(findings(window, ["window"])).toEqual(short);
  // A door stands on the wall base: across its width the ground meets an opening, not the wall.
  const door = commit(window, { ...hosted, elementId: "door", openingType: "door", s: 3100, size: { widthMm: 900, heightMm: 2100 } });
  const result = findings(door, ["door"]);
  expect(result.map(f => f.subject).sort()).toEqual(["gap/5000", "opening/door/2650"]);
  const atDoor = result.find(f => f.subject === "opening/door/2650")!;
  expect(atDoor).toMatchObject({ rule: TERRAIN_WALL_CONTACT_RULE, elementIds: ["c", "door", "tin", "wall"] });
  expect(atDoor.message).toBe("An opening at stations 2 650 mm–3 550 mm is at the terrain edge's elevation and is not checked. Mark the wall on either side to leave it out.");
  expect(atDoor.at.x_ft).toBeCloseTo(3100 / 304.8);
  const raw = withPackSet(CIVIL_SET, () => evaluateTerrainWallContact(door, contact, 12.7));
  expect(raw.find(f => f.span?.kind === "opening")?.span).toMatchObject({ fromMm: 2650, toMm: 3550, distanceMm: null });
  // Ground lowered below the door sill leaves the door out of it; the wall itself now stands clear of the ground.
  const lowered = { ...door, elements: { ...door.elements, tin: surface([[0, 6000, 100, 900, 900]]) } };
  expect(findings(lowered).map(f => f.subject)).toEqual(["below-wall/0"]);
});

test("a setback at door height is measured only against the wall at its jambs", () => {
  const withDoor = (tin: BimElement) => commit(bind(site(tin)), {
    type: "create_hosted", elementId: "door", kind: "opening", openingType: "door",
    hostId: "wall", s: 3000, side: 1, size: { widthMm: 1000, heightMm: 2100 },
  });
  const doorOnly = withDoor(surface([[0, 2500, 100, 1400, 1400], [2500, 3500, 150, 1400, 1400], [3500, 6000, 100, 1400, 1400]]));
  expect(findings(doorOnly)).toEqual([expect.objectContaining({ subject: "opening/door/2500", elementIds: ["c", "door", "tin", "wall"] })]);

  const pastJambs = withDoor(surface([[0, 2000, 100, 1400, 1400], [2000, 4000, 150, 1400, 1400], [4000, 6000, 100, 1400, 1400]]));
  const result = withPackSet(CIVIL_SET, () => evaluateTerrainWallContact(pastJambs, contact, 12.7));
  expect(result.map(f => f.span)).toMatchObject([
    { kind: "opening", fromMm: 2500, toMm: 3500, distanceMm: null },
    { kind: "gap", fromMm: 2000, toMm: 2500, distanceMm: 50 },
    { kind: "gap", fromMm: 3500, toMm: 4000, distanceMm: 50 },
  ]);
  for (const { span } of result.slice(1)) {
    expect(span!.stationMm).toBeGreaterThan(span!.fromMm);
    expect(span!.stationMm).toBeLessThan(span!.toMm);
  }
});

test("the marked stretch stays where it is in plan when the wall is lengthened at its start", () => {
  const notch = surface([[-2000, 2000, 100, 1400, 1400], [2000, 4000, 150, 1400, 1400], [4000, 6000, 100, 1400, 1400]]);
  const saved = bind(site(notch), { from: at(2000), to: at(4000) });
  const stations = (model: ModelState) => withPackSet(CIVIL_SET, () =>
    evaluateTerrainWallContact(model, { ...contact, from: at(2000), to: at(4000) }, 12.7)).map(f => f.span);
  expect(stations(saved)).toMatchObject([{ kind: "gap", fromMm: 2000, toMm: 4000, distanceMm: 50 }]);
  const longer = commit(saved, { type: "move_line_end", elementId: "wall", end: "start", to: { x: -2000, y: 0 } });
  // Still the same two metres of wall, now further from its start.
  expect(stations(longer)).toMatchObject([{ kind: "gap", fromMm: 4000, toMm: 6000, distanceMm: 50 }]);
  expect(findings(longer, ["wall"])).toHaveLength(1);
});

test("a wall turned end for end keeps its marked face; one turned away from the marked points says so", () => {
  const saved = bind(site(surface([[0, 6000, 100, 1400, 1400]])));
  expect(findings(saved)).toEqual([]);
  const wall = saved.elements.wall!;
  if (wall.kind !== "wall" || wall.placement?.kind !== "line") throw new Error("Missing test wall");
  const turned = (start: Vec2, end: Vec2): ModelState => ({ ...saved, elements: { ...saved.elements,
    wall: { ...wall, start, end, placement: { ...wall.placement!, start, end } } as BimElement } });
  // The ground lies on one side only: looking at the other face would report no coverage.
  expect(findings(turned(wall.end, wall.start))).toEqual([]);
  const away = findings(turned(wall.start, { x: 5900, y: 1100 }));
  expect(away).toHaveLength(1);
  expect(away[0]).toMatchObject({ subject: "extent", message: expect.stringContaining("no longer lines up") });
});

test("an edit elsewhere in the model keeps the saved answer; an edit to what it was read from measures again", () => {
  const base = site(surface([[0, 6000, 100, 1400, 1400]]));
  const other = commit(base, { type: "create_element", kind: "wall", elementId: "other", levelId: "L1",
    placement: { kind: "line", start: { x: 0, y: -9000 }, end: { x: 6000, y: -9000 } }, size: { thicknessMm: 200, heightMm: 3000 } });
  const saved = bind(other);
  const answer = (model: ModelState) => withPackSet(CIVIL_SET, () => terrainWallFindings(model, model.elements.c!, contact, 12.7));
  const first = answer(saved);
  expect(first).toEqual([]);
  expect(answer(commit(saved, { type: "move_wall", wallId: "other", delta: { x: 0, y: -500 } }))).toBe(first);
  expect(withPackSet(CIVIL_SET, () => terrainWallFindings(saved, saved.elements.c!, contact, 1))).not.toBe(first);
  const again = answer(saved);
  for (const edit of [
    { type: "move_wall", wallId: "wall", delta: { x: 0, y: -40 } },
    { type: "update_level", levelId: "L1", elevationMm: 1500 },
    { type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "wall", s: 3100, side: 1, size: { widthMm: 900, heightMm: 2100 } },
  ] as const) {
    const edited = answer(commit(saved, edit));
    expect(edited).not.toBe(again);
    expect(edited).toHaveLength(1);
  }
  const regraded = { ...saved, elements: { ...saved.elements, tin: surface([[0, 6000, 160, 1400, 1400]]) } };
  expect(answer(regraded)).toMatchObject([{ span: { kind: "gap", distanceMm: 60 } }]);
});

test("a design line given in whole millimetres along a skewed wall is taken as the line at its face", () => {
  const end = { x: 4312, y: 3957 };
  const length = Math.hypot(end.x, end.y);
  const tangent = { x: end.x / length, y: end.y / length };
  const place = (s: number, n: number) => ({ x: tangent.x * s - tangent.y * n, y: tangent.y * s + tangent.x * n });
  const base = site(surface([[0, length, 100, 1100, 1100]], place), end);
  const vertex = (s: number, elevationMm: number) => ({ xMm: Math.round(place(s, 100).x), yMm: Math.round(place(s, 100).y), elevationMm });
  const line = withPackSet(CIVIL_SET, () => commit(base, { type: CREATE_FEATURE_LINE, id: "grade", name: "Design", role: "breakline",
    vertices: [vertex(0, 1100), vertex(length, 1300)] }));
  const saved = bind(line, { from: at(0), to: at(end.x, end.y), gradeLineId: "grade" });
  const result = findings(saved);
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ rule: TERRAIN_WALL_GRADE_RULE, message: expect.stringContaining("below the design line") });
});

test("a full-length oblique contact checks the fraction beyond the rounded end of its wall profile", () => {
  const end = { x: 4312.531, y: 3956.693 };
  const length = Math.hypot(end.x, end.y);
  const tangent = { x: end.x / length, y: end.y / length };
  const place = (s: number, n: number) => ({ x: tangent.x * s - tangent.y * n, y: tangent.y * s + tangent.x * n });
  const saved = site(surface([[0, length, 100, 1100, 1100]], place), end);
  const wall = saved.elements.wall!;
  if (wall.kind !== "wall") throw new Error("Missing test wall");
  const last = Math.floor(length);
  const slopingWall = { ...wall, bodyProfile: [{ atMm: 0, baseMm: 200, topMm: 3200 }, { atMm: last, baseMm: 200, topMm: 3200 }] };
  const result = withPackSet(CIVIL_SET, () => evaluateTerrainWallContact({ ...saved, elements: { ...saved.elements, wall: slopingWall } },
    { ...contact, from: at(tangent.x * last, tangent.y * last), to: at(end.x, end.y) }, 0));
  expect(result[0]?.span).toMatchObject({ kind: "below-wall", distanceMm: 100 });
  expect(result[0]?.span?.fromMm).toBeCloseTo(last, 5);
  expect(result[0]?.span?.toMm).toBeCloseTo(length, 5);
});

test("a recess at the terrain edge's elevation is named and left out: terrain is only measured to the face", () => {
  const saved = bind(site(surface([[0, 6000, 100, 1100, 1100]])), { to: at(3000) });
  const cut = (face: "left" | "right", fromMm: number, bottomMm = 0): ModelState => {
    const wall = saved.elements.wall;
    if (wall?.kind !== "wall") throw new Error("no wall");
    const cuts = [{ id: "r", kind: "recess", face, fromMm, toMm: fromMm + 1000, bottomMm, topMm: bottomMm + 1000, depthMm: 50 }] as const;
    return { ...saved, elements: { ...saved.elements, wall: { ...wall, cuts } } };
  };
  const named = findings(cut("left", 2500));
  expect(named).toHaveLength(1);
  expect(named[0]!.message).toContain("A recess in the wall face");
  expect(named[0]!.message).toMatch(/2.500 mm–3.000 mm/);
  expect(findings(cut("right", 2500))).toEqual([]);
  expect(findings(cut("left", 3500))).toEqual([]);
  // The wall stands at 1000 and the terrain at 1100, so a recess from 500 up is clear of it.
  expect(findings(cut("left", 2500, 500))).toEqual([]);

  // Two can share an id, and both are named.
  const both = cut("left", 500);
  const wall = both.elements.wall;
  if (wall?.kind !== "wall") throw new Error("no wall");
  const twin = { ...wall, cuts: [...wall.cuts!, { ...wall.cuts![0]!, fromMm: 2000, toMm: 2500 }] };
  expect(findings({ ...both, elements: { ...both.elements, wall: twin } })).toHaveLength(2);
});

test.each([false, true])("lint keeps both clipped spans when recesses share a name and start (longer first: %s)", longerFirst => {
  const saved = bind(site(surface([[0, 6000, 100, 1100, 1100]])), { from: at(1000), to: at(3000) });
  const wall = saved.elements.wall;
  if (wall?.kind !== "wall") throw new Error("no wall");
  const short = { id: "r", kind: "recess", face: "left", fromMm: 500, toMm: 1500, bottomMm: 0, topMm: 1000, depthMm: 50 } as const;
  const long = { ...short, fromMm: 750, toMm: 2500 };
  const cuts = longerFirst ? [long, short] : [short, long];
  const result = findings({ ...saved, elements: { ...saved.elements, wall: { ...wall, cuts } } });
  expect(result.map(f => f.subject).sort()).toEqual(["recess/r/1000/1500", "recess/r/1000/2500"]);
  expect(result.map(f => f.at.x_ft * 304.8).sort((a, b) => a - b)).toEqual([expect.closeTo(1250), expect.closeTo(1750)]);
  for (const finding of result) expect(finding.elementIds).toEqual(["c", "tin", "wall"]);
});

test("a setback at recess height marks the clipped midpoint on a sloping wall base", () => {
  const saved = bind(site(surface([[0, 6000, 150, 1500, 1500]])), { from: at(1000), to: at(3000) });
  const wall = saved.elements.wall;
  if (wall?.kind !== "wall") throw new Error("no wall");
  const cuts = [{ id: "r", kind: "recess", face: "left", fromMm: 500, toMm: 2500, bottomMm: 0, topMm: 1000, depthMm: 50 }] as const;
  const bodyProfile = [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 6000, baseMm: 600, topMm: 3600 }];
  const model = { ...saved, elements: { ...saved.elements, wall: { ...wall, bodyProfile, cuts } } };
  const raw = withPackSet(CIVIL_SET, () => evaluateTerrainWallContact(model, { ...contact, from: at(1000), to: at(3000) }, 12.7));
  expect(raw.find(f => f.subject.startsWith("recess/"))?.span).toEqual({
    kind: "recess", cutId: "r", fromMm: 1000, toMm: 2500, stationMm: 1750, distanceMm: null, elevationMm: null,
  });
  const result = findings(model).find(f => f.subject?.startsWith("recess/"));
  // At 1750 mm along the clipped face the base has risen 175 mm above the 1000 mm level.
  expect(result?.at).toMatchObject({ level: "Ground", x_ft: expect.closeTo(1750 / 304.8), y_ft: expect.closeTo(100 / 304.8), z_ft: expect.closeTo(1175 / 304.8) });
  expect(result?.message).toContain("at the terrain edge's elevation");
  expect(result?.message).not.toContain("meets");
});

test("a real door with the same id as a recess measurement keeps its own terrain finding", () => {
  const saved = bind(site(surface([[0, 6000, 100, 1100, 1100]])));
  const door = commit(saved, { type: "create_hosted", kind: "opening", hostId: "wall", side: 1,
    elementId: "recess/0", openingType: "door", s: 2200, size: { widthMm: 900, heightMm: 2100 } });
  const wall = door.elements.wall;
  if (wall?.kind !== "wall") throw new Error("no wall");
  const cuts = [{ id: "r", kind: "recess", face: "left", fromMm: 500, toMm: 1500, bottomMm: 0, topMm: 1000, depthMm: 50 }] as const;
  const result = findings({ ...door, elements: { ...door.elements, wall: { ...wall, cuts } } });
  expect(result).toHaveLength(2);
  expect(result).toContainEqual(expect.objectContaining({ subject: "opening/recess/0/1750", elementIds: ["c", "recess/0", "tin", "wall"] }));
  expect(result.filter(f => f.message.includes("A recess in the wall face"))).toHaveLength(1);
});

test("a recessed wall is read again when its type becomes a curtain wall", () => {
  const saved = bind(site(surface([[0, 6000, 100, 1100, 1100]])));
  const wall = saved.elements.wall;
  if (wall?.kind !== "wall") throw new Error("no wall");
  const cuts = [{ id: "r", kind: "recess", face: "left", fromMm: 1000, toMm: 2000, bottomMm: 0, topMm: 1000, depthMm: 50 }] as const;
  const type = (value: string) => ({ id: "t", version: 1, authoredRev: {}, kind: "element_type", name: "T", forKinds: ["wall"], values: { "architecture.wall_function": value } }) as unknown as BimElement;
  const solid: ModelState = { ...saved, elements: { ...saved.elements, wall: { ...wall, cuts, typeId: asElementId("t") }, t: type("EXTERIOR") } };
  expect(findings(solid)).toHaveLength(1);
  expect(WALL_TERRAIN_RULES[0]!.dependencyIds!(solid, solid.elements.c!)).toContain("t");
  expect(terrainWallReadIssue({ ...solid, elements: { ...solid.elements, t: undefined } } as unknown as ModelState, contact, { holdsAll: (kind) => kind !== "element_type" })).toContain('wall type "t"');
  expect(findings({ ...solid, elements: { ...solid.elements, t: type("CURTAIN") } })).toEqual([]);
});

test("a recessed wall's project materials are named as inputs, its own and its type's, and a plain wall names nothing new", () => {
  const saved = bind(site(surface([[0, 6000, 100, 1100, 1100]])));
  const wall = saved.elements.wall;
  if (wall?.kind !== "wall") throw new Error("no wall");
  const cuts = [{ id: "r", kind: "recess", face: "left", fromMm: 1000, toMm: 2000, bottomMm: 0, topMm: 1000, depthMm: 50 }] as const;
  const type = { id: "t", version: 1, authoredRev: {}, kind: "element_type", name: "T", forKinds: ["wall"], values: { "material.id": "project.shared" } } as unknown as BimElement;
  const named = (over: Partial<typeof wall>) => {
    const model: ModelState = { ...saved, elements: { ...saved.elements, wall: { ...wall, ...over }, t: type } };
    const [first, ...rest] = WALL_TERRAIN_RULES.map((rule) => rule.dependencyIds!(model, model.elements.c!));
    for (const other of rest) expect(other).toEqual(first);
    // Nobody can add a material that was deleted, so a partial read is never refused for one.
    expect(terrainWallReadIssue(model, contact, { holdsAll: (kind) => kind !== "service_catalog" })).toBeNull();
    return first;
  };
  const plain = ["wall", "tin", "L1"];
  const own = { "material.id": " Project.Own " };
  expect(named({})).toEqual(plain);
  expect(named({ typeId: asElementId("t"), values: own })).toEqual(plain);
  expect(named({ cuts: [], typeId: asElementId("t"), values: own })).toEqual(plain);
  expect(named({ cuts })).toEqual(plain);
  expect(named({ cuts, values: { "material.id": "concrete" } })).toEqual(plain);
  expect(named({ cuts, values: own })).toEqual([...plain, projectMaterialRecordId("project.own")]);
  expect(named({ cuts, typeId: asElementId("t"), values: own })).toEqual([...plain, "t", projectMaterialRecordId("project.own"), projectMaterialRecordId("project.shared")]);
});

test("an empty cut list does not require a type outside the script's read", () => {
  const saved = bind(site(surface([[0, 6000, 100, 1100, 1100]])));
  const wall = saved.elements.wall;
  if (wall?.kind !== "wall") throw new Error("no wall");
  const model = { ...saved, elements: { ...saved.elements, wall: { ...wall, cuts: [], typeId: asElementId("unread") } } };
  expect(terrainWallReadIssue(model, contact, { holdsAll: (kind) => kind !== "element_type" })).toBeNull();
});
