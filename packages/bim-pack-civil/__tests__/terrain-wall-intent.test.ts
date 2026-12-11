// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, DEFAULT_SETTINGS, elementKindTable, type ModelState } from "@permitzip/bim-kernel";
import { bindModelPacks, withPackSet } from "@permitzip/bim-pack";
import { qty } from "@permitzip/bim-units";
import { CREATE_FEATURE_LINE, type FeatureLine } from "../src/feature-lines";
import { gradingSurfaceRecord } from "../src/surfaces";
import {
  CREATE_TERRAIN_WALL_CONTACT, readTerrainWallContact, TERRAIN_WALL_CONTACT_KIND, terrainWallGradeProfile, terrainWallStretch,
} from "../src/terrain-wall-intent";
import { CIVIL_SET, commit } from "./fixtures/synthetic-site";

const contact = {
  id: "contact", wallId: "wall", wallSide: "left", terrainId: "terrain", from: { xMm: 250, yMm: 0 }, to: { xMm: 750, yMm: 0 },
} as const;
const stretch = { side: "left", fromMm: 250, toMm: 750 } as const;

const designLine: FeatureLine = {
  id: "grade", name: "Design grade", role: "breakline", closed: false,
  // Digitised from the far end of the face back towards the wall start.
  vertices: [
    { xMm: 900, yMm: 100, elevationMm: 500 },
    { xMm: 450, yMm: 100, elevationMm: 200 },
    { xMm: 50, yMm: 100, elevationMm: 300 },
  ],
};

function author(model: ModelState, changes: object = {}): ModelState {
  return withPackSet(CIVIL_SET, () => commit(model, { type: CREATE_TERRAIN_WALL_CONTACT, ...contact, ...changes }));
}

function site(): ModelState {
  const modelId = "terrain-wall-authoring";
  bindModelPacks(modelId, CIVIL_SET);
  const surface = gradingSurfaceRecord(asElementId("terrain"), {
    id: "terrain", name: "Terrain", role: "proposed", linearUnit: "mm", sourceLinearUnit: "millimeter",
    points: [[0, 100], [1000, 100], [0, 800]].map(([x, y], i) => ({
      id: String(i), easting: qty("length", x!, "mm"), northing: qty("length", y!, "mm"), elevation: qty("length", 200, "mm"),
    })),
    faces: [{ a: 0, b: 1, c: 2 }],
  });
  const seed: ModelState = {
    modelId, revision: 0 as ModelState["revision"], elements: { terrain: surface }, connections: [], settings: DEFAULT_SETTINGS,
  };
  const level = commit(seed, { type: "create_level", levelId: "L1", name: "Site", elevationMm: 0 });
  return commit(level, {
    type: "create_element", kind: "wall", elementId: "wall", levelId: "L1",
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 1000, y: 0 } },
    size: { thicknessMm: 200, heightMm: 3000 },
  });
}

function withGrade(model: ModelState, line = designLine): ModelState {
  return withPackSet(CIVIL_SET, () => commit(model, { type: CREATE_FEATURE_LINE, ...line }));
}

describe("authoring a terrain contact", () => {
  it("saves the named side and stretch, with grade optional, through the Civil pack", () => {
    const model = site();
    const saved = author(model);
    const record = JSON.parse(JSON.stringify(saved.elements.contact));
    expect(record.kind).toBe(TERRAIN_WALL_CONTACT_KIND);
    expect(elementKindTable(CIVIL_SET).row(record.kind)?.nature).toBe("intent");
    expect(readTerrainWallContact(record)).toMatchObject(contact);
    expect(record).not.toHaveProperty("gradeLineId");
    expect(record.partition).toEqual(model.elements.wall!.partition);
    expect(() => author(saved)).toThrow(/already exists/);
  });

  it("saves the two points where they fall on the wall line, the one nearer the wall start first", () => {
    // Picked on the face and beside the wall, far end first.
    const saved = author(site(), { from: { xMm: 750, yMm: 100 }, to: { xMm: 250, yMm: -40 } });
    expect(readTerrainWallContact(saved.elements.contact!)).toMatchObject(contact);
    // A point within 1 mm of a wall end is that end.
    const whole = author(site(), { from: { xMm: -0.4, yMm: 0 }, to: { xMm: 1000.6, yMm: 0 } });
    expect(readTerrainWallContact(whole.elements.contact!)).toMatchObject({ from: { xMm: 0, yMm: 0 }, to: { xMm: 1000, yMm: 0 } });
  });

  it("keeps the marked stretch in place and on the same face while the wall is edited", () => {
    const wall = { start: { x: 0, y: 0 }, end: { x: 1000, y: 0 } };
    expect(terrainWallStretch(wall, contact)).toEqual(stretch);
    // Lengthened at its start: the same plan points now lie further along the wall.
    expect(terrainWallStretch({ ...wall, start: { x: -2000, y: 0 } }, contact)).toEqual({ side: "left", fromMm: 2250, toMm: 2750 });
    // Moved sideways: the points still fall on the same stretch.
    expect(terrainWallStretch({ start: { x: 0, y: 3000 }, end: { x: 1000, y: 3000 } }, contact)).toEqual(stretch);
    // Turned end for end: the wall's left is now its right, and the marked face stays the same one.
    expect(terrainWallStretch({ start: wall.end, end: wall.start }, contact)).toEqual({ side: "right", fromMm: 250, toMm: 750 });
    // Shortened past the stretch, or turned away from it: the points no longer mark a stretch of this wall.
    expect(terrainWallStretch({ ...wall, end: { x: 600, y: 0 } }, contact)).toBeNull();
    const turned = { x: 1000 * Math.cos(Math.PI / 36), y: 1000 * Math.sin(Math.PI / 36) };
    expect(terrainWallStretch({ ...wall, end: turned }, contact)).toBeNull();
  });

  it("allows 1 mm of transverse drift across the marks and detects a small wall rotation", () => {
    const marked = { ...contact, from: { xMm: 0, yMm: 0 }, to: { xMm: 1000, yMm: 0 } };
    const rotated = (angle: number) => ({
      start: { x: 0, y: 0 }, end: { x: 2000 * Math.cos(angle), y: 2000 * Math.sin(angle) },
    });
    expect(terrainWallStretch(rotated(Math.asin(0.9 / 1000)), marked)?.side).toBe("left");
    expect(terrainWallStretch(rotated(Math.asin(1.1 / 1000)), marked)).toBeNull();
    // At 2°, the projections shorten by only 0.61 mm, but the far marker misses the wall by 34.9 mm.
    expect(terrainWallStretch(rotated(2 * Math.PI / 180), marked)).toBeNull();
  });

  it("uses explicit elevations and increasing stations, even for a line drawn backwards", () => {
    const model = withGrade(site());
    const wall = model.elements.wall!;
    if (wall.kind !== "wall") throw new Error("Missing test wall");
    const saved = author(model, { gradeLineId: "grade" });
    expect(readTerrainWallContact(saved.elements.contact!)).toMatchObject({ ...contact, gradeLineId: "grade" });
    expect(terrainWallGradeProfile(designLine, wall, stretch)).toEqual([
      { stationMm: 50, elevationMm: 300 }, { stationMm: 450, elevationMm: 200 }, { stationMm: 900, elevationMm: 500 },
    ]);
  });

  it("refuses a path wall whose stored endpoints only describe its chord", () => {
    const model = commit(site(), {
      type: "set_element_placement", elementId: "wall",
      placement: {
        kind: "path", levelId: "L1", start: { x: 0, y: 0 }, segments: [{ kind: "arc", to: { x: 1000, y: 0 }, bulge: 0.2 }],
        startStationMm: 0, offsetMm: 0, lateral: "center",
      },
    });
    expect(() => author(model)).toThrow(/straight wall/);
  });

  it.each([
    { from: contact.to }, { to: { xMm: 250.5, yMm: 0 } }, { to: { xMm: 1002, yMm: 0 } }, { from: { xMm: -2, yMm: 0 } },
    { from: { xMm: 250 } }, { fromMm: 250 }, { wallSide: "center" },
    { wallId: "terrain" }, { terrainId: "wall" }, { terrainId: "absent" }, { gradeLineId: "wall" },
  ])("rejects an invalid point, side or reference %j", (changes) => {
    expect(() => author(site(), changes)).toThrow();
  });

  it.each(["metric", "imperial"] as const)("prints both limits in the model's %s units", (unitSystem) => {
    const seed = site();
    const model = withGrade({ ...seed, settings: { ...seed.settings, unitSystem } }, { ...designLine, closed: true });
    expect(() => author(model, { from: contact.to })).toThrow(unitSystem === "metric" ? "at least 1 mm" : 'at least 0\'-0 1/16"');
    expect(() => author(model, { gradeLineId: "grade" })).toThrow(unitSystem === "metric" ? "within 5 mm" : 'within 0\'-0 3/16"');
  });

  it.each<[number, boolean]>([[97, true], [103, true], [105, true], [106, false]])("takes a design line drawn within 5 mm of the face: y = %d", (yMm, accepted) => {
    const model = withGrade(site(), { ...designLine, vertices: designLine.vertices.map(vertex => ({ ...vertex, yMm })) });
    const save = () => author(model, { gradeLineId: "grade" });
    if (accepted) expect(readTerrainWallContact(save().elements.contact!)).toMatchObject({ gradeLineId: "grade" });
    else expect(save).toThrow(/design line/);
  });

  it.each<[string, Partial<FeatureLine>]>([
    ["the wall axis", { vertices: designLine.vertices.map(vertex => ({ ...vertex, yMm: 0 })) }],
    ["the opposite face", { vertices: designLine.vertices.map(vertex => ({ ...vertex, yMm: -100 })) }],
    ["a partial stretch", { vertices: designLine.vertices.slice(1) }],
    ["a closed line", { closed: true }],
    ["a line that doubles back", { vertices: [...designLine.vertices, designLine.vertices[1]!] }],
    ["surface-relative elevations", { vertices: designLine.vertices.map(vertex => ({ ...vertex, relativeToSurfaceId: "terrain" })) }],
    ["a slope with no explicit elevation", { vertices: [designLine.vertices[0]!, { xMm: 0, yMm: 100, gradePctFromPrev: 0 }] }],
    ["a daylight projection onto the same terrain", { targetSurfaceId: "terrain" }],
    ["an offset line with elevations copied from its parent", { parentFeatureLineId: "daylight-line" }],
  ])("rejects %s as the design grade", (_name, changes) => {
    const model = withGrade(site(), { ...designLine, ...changes });
    expect(() => author(model, { gradeLineId: "grade" })).toThrow(/design line/);
  });
});
