/** @jest-environment node */
import { asElementId, commandSchema, DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { bindModelPacks, PackSet, runPackCalc, withPackSet } from "@permitzip/bim-pack";
import { querySurfaceElevation } from "@permitzip/bim-pack/runtime";
import { IMPORT_LANDXML_SURFACES } from "../src/grading-command";
import { CIVIL_PACK } from "../src/pack";
import { readGradingSurfaces } from "../src/surfaces";
import { overlappingTinFaces } from "../src/tin-face-footprints";

const SET = PackSet.create([CIVIL_PACK]);
const MODEL_ID = "civil-duplicate-tin";
const MAIN = "<F>1 2 3</F><F>1 3 4</F>";
const HALF = "<F>1 2 3</F>";
const ALIAS_POINTS = '<P id="5">0 0 1</P><P id="6">0 2 1</P><P id="7">2 2 1</P>';
const ALIAS_OTHER_Z = '<P id="5">0 0 2</P><P id="6">0 2 2</P><P id="7">2 2 2</P>';
const DUPLICATES = [
  { name: "reversed winding", faces: HALF + "<F>3 2 1</F>", points: "", a: 2, b: 1, c: 0 },
  { name: "different ids at the same XY", faces: HALF + "<F>7 5 6</F>", points: ALIAS_POINTS, a: 6, b: 4, c: 5 },
  { name: "conflicting heights at the same XY", faces: HALF + "<F>7 5 6</F>", points: ALIAS_OTHER_Z, a: 6, b: 4, c: 5 },
];

function landXml(faces: string, extraPoints = ""): string {
  function surface(name: string, z: number, triangles: string, extra = ""): string {
    return `<Surface name="${name}"><Definition surfType="TIN"><Pnts>
      <P id="1">0 0 ${z}</P><P id="2">0 2 ${z}</P><P id="3">2 2 ${z}</P><P id="4">2 0 ${z}</P>
      ${extra}</Pnts><Faces>${triangles}</Faces></Definition></Surface>`;
  }
  return `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces>
    ${surface("Existing", 0, MAIN)}${surface("Proposed", 1, faces, extraPoints)}</Surfaces></LandXML>`;
}
function empty(): ModelState {
  return { modelId: MODEL_ID, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}
function importSurfaces(head: ModelState, faces: string, points?: string) {
  const command = withPackSet(SET, () => commandSchema.parse({ type: IMPORT_LANDXML_SURFACES, landXml: landXml(faces, points) }));
  return withUpgradePolicy(() => true, () =>
    planCommit(head, [], {
      idempotencyKey: `duplicate-tin-${head.revision}`, baseRevision: head.revision,
      actor: { id: "agent:test", name: "Test", kind: "agent" }, command,
    }, () => "2026-01-15T00:00:00.000Z"),
  );
}
function readBack(model: ModelState): ModelState {
  return JSON.parse(JSON.stringify(model)) as ModelState;
}
function cutFill(model: ModelState) {
  const result = runPackCalc(SET, {
    calc: "civil.surface_cut_fill",
    inputs: { existingId: "gs-existing", proposedId: "gs-proposed" },
    model,
  });
  if (!result.ok) throw new Error(result.reason);
  return result.run;
}

beforeAll(() => { bindModelPacks(MODEL_ID, SET); });

it.each(DUPLICATES)("rejects a duplicate projected LandXML face ($name) before saving either surface", ({ faces, points }) => {
  const head = empty();
  const result = importSurfaces(head, faces, points);
  expect(result).toMatchObject({ ok: false, error: { message: expect.stringMatching(/Proposed: faces 1 and 2 cover the same triangle in plan/) } });
  expect(readBack(head).elements).toEqual({});
});

it("reports original LandXML face numbers when hidden faces are skipped", () => {
  const result = importSurfaces(empty(), HALF + '<F i="1">1 3 4</F><F>3 2 1</F>');
  expect(result).toMatchObject({ ok: false, error: { message: expect.stringMatching(/Proposed: faces 1 and 3 cover the same triangle in plan/) } });
});

it.each(DUPLICATES)("rejects a legacy saved duplicate projected face ($name) at readback and withholds the calculation", ({ points, a, b, c }) => {
  const imported = importSurfaces(empty(), HALF, points);
  if (!imported.ok) throw new Error(imported.error.message);
  const snapshot = readBack(imported.model);
  const proposed = snapshot.elements["gs-proposed"] as unknown as { faces: { a: number; b: number; c: number }[] };
  proposed.faces.push({ a, b, c });
  const reopened = readBack(snapshot);
  const read = readGradingSurfaces(reopened.elements);
  expect(read.surfaces.map((surface) => surface.id)).toEqual(["gs-existing"]);
  expect(read.problems).toEqual([expect.stringMatching(/Proposed: faces 1 and 2 cover the same triangle in plan/)]);
  const result = cutFill(reopened);
  expect(result.values).toEqual([]);
  expect(result.issues).toEqual(expect.arrayContaining([
    expect.objectContaining({ severity: "warning", message: expect.stringMatching(/faces 1 and 2 cover the same triangle in plan/) }),
  ]));
});

it.each([
  { name: "shared edge and opposite winding", faces: HALF + "<F>4 3 1</F>", quantity: 4 },
  { name: "legitimate half coverage", faces: HALF, quantity: 2 },
  { name: "hidden reversed face", faces: HALF + '<F i="1">3 2 1</F>', quantity: 2 },
  { name: "hidden earlier face", faces: '<F i="1">3 2 1</F>' + HALF, quantity: 2 },
])("preserves $name through import, readback and cut/fill", ({ faces, quantity }) => {
  const imported = importSurfaces(empty(), faces);
  if (!imported.ok) throw new Error(imported.error.message);
  const reopened = readBack(imported.model);
  expect(readGradingSurfaces(reopened.elements).problems).toEqual([]);
  const result = cutFill(reopened);
  expect(result.values).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: "fill_m3", value: quantity }),
    expect.objectContaining({ key: "overlap_area_m2", value: quantity }),
  ]));
});

it("does not reuse a warmed terrain index for a malformed saved replacement with the same ID", () => {
  const imported = importSurfaces(empty(), HALF);
  if (!imported.ok) throw new Error(imported.error.message);
  const valid = imported.model;
  const id = asElementId("gs-proposed");
  const pick = { elementId: id };
  expect(querySurfaceElevation(valid.elements, 1500, 500, pick)?.elevationMm).toBe(1000);

  const replacement = readBack(valid);
  const proposed = replacement.elements[id] as unknown as { faces: { a: number; b: number; c: number }[] };
  proposed.faces.push({ a: 2, b: 1, c: 0 });
  const reopened = readBack(replacement);
  expect(reopened.elements[id]).not.toBe(valid.elements[id]);
  const sample = querySurfaceElevation(reopened.elements, 1500, 500, pick);
  const calc = cutFill(reopened);
  expect({ sample, values: calc.values }).toEqual({ sample: null, values: [] });
  expect(querySurfaceElevation(valid.elements, 1500, 500, pick)?.elevationMm).toBe(1000);
});

// The 2 m square again, split along its other diagonal. No triangle repeats, but every bit of ground is covered twice.
const OTHER_SPLIT = "<F>1 2 4</F><F>2 3 4</F>";
const SAME_PLACE_POINTS = '<P id="5">0 0 1</P><P id="6">0 2 1</P><P id="7">2 2 1</P><P id="8">2 0 1</P>';
const OVERLAPS = [
  { name: "an extra triangle wholly inside one face with no shared vertex", faces: MAIN + "<F>5 6 7</F>",
    points: '<P id="5">0.1 0.5 1</P><P id="6">0.1 1.9 1</P><P id="7">1.5 1.9 1</P>', says: /Proposed: faces 1 and 3 cover some of the same ground/ },
  { name: "a second surface shifted by one millimetre", faces: HALF + "<F>5 6 7</F>",
    points: '<P id="5">0 0.001 1</P><P id="6">0 2.001 1</P><P id="7">2 2.001 1</P>', says: /Proposed: faces 1 and 2 cover some of the same ground/ },
  { name: "the square covered twice by different triangles", faces: MAIN + OTHER_SPLIT, points: "", says: /Proposed: faces 2 and 3 cover some of the same ground/ },
  { name: "the second covering on its own points at the same places", faces: MAIN + "<F>5 6 8</F><F>6 7 8</F>", points: SAME_PLACE_POINTS, says: /Proposed: faces 2 and 3 cover some of the same ground/ },
  { name: "half the square missing and the other half partly doubled", faces: HALF + "<F>1 2 4</F>", points: "", says: /Proposed: faces 1 and 2 cover some of the same ground/ },
  { name: "clockwise triangles", faces: "<F>3 2 1</F><F>4 3 1</F><F>4 2 1</F>", points: "", says: /Proposed: faces 2 and 3 cover some of the same ground/ },
  { name: "file face numbers after a hidden face", faces: HALF + '<F i="1">1 3 4</F><F>1 2 4</F>', points: "", says: /Proposed: faces 1 and 3 cover some of the same ground/ },
];

it.each(OVERLAPS)("rejects overlapping LandXML faces before saving either surface: $name", ({ faces, points, says }) => {
  const head = empty();
  const result = importSurfaces(head, faces, points);
  expect(result).toMatchObject({ ok: false, error: { message: expect.stringMatching(says) } });
  expect(readBack(head).elements).toEqual({});
});

it("withholds cut and fill for a saved surface that covers its ground twice", () => {
  const imported = importSurfaces(empty(), MAIN);
  if (!imported.ok) throw new Error(imported.error.message);
  expect(cutFill(imported.model).values).toEqual(expect.arrayContaining([expect.objectContaining({ key: "fill_m3", value: 4 })]));
  const reopened = readBack(imported.model);
  const proposed = reopened.elements["gs-proposed"] as unknown as { faces: { a: number; b: number; c: number }[] };
  proposed.faces.push({ a: 0, b: 1, c: 3 }, { a: 1, b: 2, c: 3 });
  expect(readGradingSurfaces(reopened.elements).problems).toEqual([expect.stringMatching(/Proposed: faces 2 and 3 cover some of the same ground/)]);
  const result = cutFill(reopened);
  expect(result.values).toEqual([]);
  expect(result.issues).toEqual(expect.arrayContaining([
    expect.objectContaining({ severity: "warning", message: expect.stringMatching(/cover some of the same ground/) }),
  ]));
});

/** A repeatable stand-in for Math.random. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

/** A strip of triangles that touch but never overlap, far from the origin, with points as close as 1 mm. */
function strip(random: () => number) {
  const origin = { easting: 635000, northing: 5527000 };
  const angle = random() * Math.PI * 2;
  const width = 0.001 + random() ** 4 * 30;
  const points: { easting: number; northing: number }[] = [];
  let along = 0;
  for (let i = 0; i < 24; i++) {
    along += 0.001 + random() ** 4 * 50;
    const across = i % 2 === 0 ? 0 : width;
    points.push({
      easting: origin.easting + along * Math.cos(angle) - across * Math.sin(angle),
      northing: origin.northing + along * Math.sin(angle) + across * Math.cos(angle),
    });
  }
  const faces = points.slice(2).map((_, i) => (random() < 0.5 ? { a: i, b: i + 1, c: i + 2 } : { a: i + 2, b: i + 1, c: i }));
  return { points, faces };
}

it("accepts triangles that only touch, even when the file rounds their points to 0.1 m", () => {
  const random = seeded(20261222);
  for (const step of [0, 0.01, 0.03048, 0.1]) {
    for (let i = 0; i < 750; i++) {
      const { points, faces } = strip(random);
      const written = step === 0 ? points : points.map((p) => ({ easting: Math.round(p.easting / step) * step, northing: Math.round(p.northing / step) * step }));
      expect(overlappingTinFaces(written, faces)).toBeNull();
    }
  }
});

it("accepts nearly the worst that rounding to 0.1 m can do to two triangles that touch", () => {
  // The third point is left of the first edge and the fourth is right of it. Rounded, both are on the left and share a 60 mm circle.
  const surveyed = [[38.4415, 35.5857], [14.346, 11.7508], [15.7748, 13.1155], [16.655, 14.0415]] as const;
  const faces = [{ a: 0, b: 1, c: 2 }, { a: 1, b: 0, c: 3 }];
  const written = surveyed.map(([easting, northing]) => ({ easting: Math.round(easting * 10) / 10, northing: Math.round(northing * 10) / 10 }));
  expect(overlappingTinFaces(surveyed.map(([easting, northing]) => ({ easting, northing })), faces)).toBeNull();
  expect(overlappingTinFaces(written, faces)).toBeNull();
});

it("draws the line at a shared circle of 75 mm", () => {
  // The second triangle folds back over the first along a 100 m edge. A long thin triangle's circle is about half its height.
  const folded = (height: number) => overlappingTinFaces(
    [{ easting: 0, northing: 0 }, { easting: 100, northing: 0 }, { easting: 50, northing: 40 }, { easting: 50, northing: height }],
    [{ a: 0, b: 1, c: 2 }, { a: 0, b: 1, c: 3 }],
  );
  expect(folded(-40)).toBeNull();
  expect(folded(0.149)).toBeNull();
  expect(folded(0.151)).toMatch(/faces 1 and 2 cover some of the same ground/);
});
