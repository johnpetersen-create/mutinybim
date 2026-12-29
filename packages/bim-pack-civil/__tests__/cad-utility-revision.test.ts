/** @jest-environment node */
import { asElementId, DEFAULT_SETTINGS, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { END_INVERT_KEY, OUTER_DIAMETER_KEY, START_INVERT_KEY } from "@permitzip/bim-pack/runtime";
import { qty } from "@permitzip/bim-units";
import { reviewCadUtilityRevision, type CadRevisionLine, type CadRevisionRow } from "../src/cad-utility-revision";
import { CIVIL_PACK } from "../src/pack";
import { CIVIL_PACK_READS } from "../src/pack-reads";
import { gradingSurfaceRecord } from "../src/surfaces";

const set = PackSet.create([CIVIL_PACK]);
const level = asElementId("L1");
const surfaceId = asElementId("gs-ground");
const base = { version: 1, authoredRev: {} };
const length = (mm: number) => qty("length", mm, "mm");

/** Flat ground at 1,400 mm over the whole pipe. */
function ground() {
  const points = [[-500, -500], [10_500, -500], [10_500, 500], [-500, 500]].map(([x, y], i) => ({
    id: `p${i}`, easting: length(x!), northing: length(y!), elevation: length(1_400),
  }));
  return gradingSurfaceRecord(surfaceId, { id: surfaceId, name: "Ground", role: "existing", linearUnit: "mm", sourceLinearUnit: "millimeter", points, faces: [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }] },
    { levelId: level, levelName: "Ground" });
}

/** A 10 m sewer with recorded inverts -150 mm and -250 mm, 200 mm outside. */
function pipe(id: string, extra: Partial<RunSegment> = {}): RunSegment {
  return {
    ...base, id: asElementId(id), kind: "run_segment", domain: "pipe", systemId: asElementId("san"), levelId: level,
    start: { x: 0, y: 0, z: -100 }, end: { x: 10_000, y: 0, z: -200 },
    size: { shape: "pipe", nominalMm: 150, material: "pvc" }, links: {}, branches: [], flow: 0,
    values: { [OUTER_DIAMETER_KEY]: 200, [START_INVERT_KEY]: -150, [END_INVERT_KEY]: -250 }, ...extra,
  } as RunSegment;
}

type Line = readonly [number, number, number, number, number, number];

/** A linked DXF in metres, hidden like a reference drawing: `lines` on 3D layers, `flat` on 2D ones. */
function drawing(id: string, layers: Record<string, readonly Line[]>, flat: Record<string, number> = {}, extra: Record<string, unknown> = {}) {
  const names = [...new Set([...Object.keys(layers), ...Object.keys(flat)])];
  return {
    ...base, id: asElementId(id), kind: "drawing_underlay", levelId: level, hidden: true,
    source: { format: "dxf", provider: "local.cad", ref: `${id}.dxf`, name: `${id}.dxf` },
    placement: { kind: "level", levelId: level },
    calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 }, mmPerUnit: 1000, rotationDeg: 0, method: "cad_units" },
    vectors: {
      cadUnit: "m",
      layers: names.map((name) => ({ name })),
      segments: names.flatMap((name, i) => Array.from({ length: flat[name] ?? 0 }, (_, k) => [0, k, 10, k, i] as const)),
      segments3d: names.flatMap((name, i) => (layers[name] ?? []).map((l) => [...l, i] as const)),
      bounds: { minX: 0, minY: 0, maxX: 10, maxY: 1 },
    },
    ...extra,
  };
}

function model(before: object, after: object, ...pipes: RunSegment[]): ModelState {
  const tin = ground();
  const elements: Record<string, unknown> = {
    [level]: { ...base, id: level, kind: "level", name: "Ground", elevationMm: 0 },
    [tin.id]: tin,
    ["rev-a"]: before,
    ["rev-b"]: after,
  };
  for (const p of pipes) elements[p.id] = p;
  return { modelId: "cad-revision", revision: 0 as ModelState["revision"], settings: DEFAULT_SETTINGS, elements: elements as ModelState["elements"], connections: [] };
}

const SURVEYED: Line = [0, 0, -0.15, 10, 0, -0.25];
/** Drawn downstream first, 20 mm north and 40 mm lower at the downstream manhole. */
const RESHOT: Line = [10, 0.02, -0.29, 0, 0, -0.15];

const review = (m: ModelState, bindings: readonly object[], input: Record<string, unknown> = {}) =>
  withPackSet(set, () => reviewCadUtilityRevision(m, { beforeId: "rev-a", afterId: "rev-b", surfaceId, unit: "m", bindings, ...input }));

function readRow(row: CadRevisionRow | undefined) {
  if (row?.state !== "read") throw new Error(`not read: ${row?.state === "not_read" ? row.reason : "missing"}`);
  return row;
}
function readLine(line: CadRevisionLine) {
  if (line.state !== "read") throw new Error(`not read: ${line.reason}`);
  return line;
}

describe("civil.cad_utility_revision", () => {
  it("is a registered civil read", () => {
    expect(CIVIL_PACK_READS.map((r) => r.id)).toContain("civil.cad_utility_revision");
  });

  it("compares a saved sewer with its line in two revisions, matching a reversed line to the pipe's ends", () => {
    const m = model(drawing("rev-a", { "SAN-1": [SURVEYED] }), drawing("rev-b", { "SAN-1": [RESHOT] }), pipe("san-1"));
    const out = review(m, [{ segmentId: "san-1", layer: "SAN-1", z: "invert" }]);
    expect(out.before).toEqual({ underlayId: "rev-a", name: "rev-a.dxf", version: 1 });
    const row = readRow(out.rows[0]);
    expect(row.saved).toEqual({ invertBasis: "recorded_inverts", invertsMm: [-150, -250], slope: -0.01, endCoverMm: [1350, 1450] });
    const was = readLine(row.before);
    expect(was).toMatchObject({ reversed: false, invertsMm: [-150, -250], planShiftMm: [0, 0], invertShiftMm: [0, 0], endCoverMm: [1350, 1450] });
    const now = readLine(row.after);
    expect(now).toMatchObject({ reversed: true, invertsMm: [-150, -290], planShiftMm: [0, 20], invertShiftMm: [0, -40], endCoverMm: [1350, 1490] });
    expect(now.endsMm).toEqual([{ x: 0, y: 0 }, { x: 10_000, y: 20 }]);
    expect(now.slope).toBeCloseTo(-0.014, 6);
    expect(row.revisionInvertShiftMm).toEqual([0, -40]);
    expect(out.note).toMatch(/nothing is changed/);
  });

  it("reads centreline and crown heights down to the invert with the pipe's outside diameter", () => {
    const up = (l: Line, by: number): Line => [l[0], l[1], l[2] + by, l[3], l[4], l[5] + by];
    const m = model(drawing("rev-a", { CL: [up(SURVEYED, 0.1)] }), drawing("rev-b", { CL: [up(SURVEYED, 0.2)] }), pipe("san-1"));
    const centre = readRow(review(m, [{ segmentId: "san-1", layer: "CL", z: "centerline" }]).rows[0]);
    expect(readLine(centre.before).invertsMm).toEqual([-150, -250]);
    expect(readLine(centre.after).invertsMm).toEqual([-50, -150]);
    const crown = readRow(review(m, [{ segmentId: "san-1", layer: "cl", z: "crown" }]).rows[0]);
    expect(readLine(crown.before).invertsMm).toEqual([-250, -350]);
    expect(readLine(crown.after).invertsMm).toEqual([-150, -250]);
  });

  it("refuses in words a missing layer, an empty one, a doubled one, a 2D line and a line it can't orient", () => {
    const across: Line = [5, -1, -0.2, 5, 1, -0.2];
    const before = drawing("rev-a", { EMPTY: [], TWO: [SURVEYED, SURVEYED], ACROSS: [across] }, { FLAT: 1 });
    const m = model(before, drawing("rev-b", { "SAN-1": [RESHOT] }), pipe("a"), pipe("b"), pipe("c"), pipe("d"), pipe("e"));
    const out = review(m, [
      { segmentId: "a", layer: "SAN-1", z: "invert" },
      { segmentId: "b", layer: "EMPTY", z: "invert" },
      { segmentId: "c", layer: "TWO", z: "invert" },
      { segmentId: "d", layer: "FLAT", z: "invert" },
      { segmentId: "e", layer: "ACROSS", z: "invert" },
    ]);
    const reasons = out.rows.map((r) => readRow(r).before).map((l) => (l.state === "not_read" ? [l.reason, l.lines] : ["read"]));
    expect(reasons).toEqual([["no_line", 0], ["no_line", 0], ["several_lines", 2], ["flat_line", 1], ["cannot_orient", 1]]);
    const first = readRow(out.rows[0]);
    expect(first.before).toMatchObject({ message: "rev-a.dxf has no layer named SAN-1." });
    expect(first.after.state).toBe("read");
    expect(first.revisionInvertShiftMm).toBeNull();
  });

  it("lists a pipe it can't review with the reason, and never reads one recorded invert", () => {
    const m = model(drawing("rev-a", { A: [SURVEYED] }), drawing("rev-b", { A: [RESHOT] }), pipe("half", { values: { [OUTER_DIAMETER_KEY]: 200, [START_INVERT_KEY]: -150 } }));
    const out = review(m, [{ segmentId: "half", layer: "A", z: "invert" }, { segmentId: "gone", layer: "B", z: "invert" }]);
    expect(out.rows.map((r) => (r.state === "not_read" ? r.reason : "read"))).toEqual(["half_recorded_inverts", "not_found"]);
  });

  it("refuses units that are not stated or don't match the drawing", () => {
    const m = model(drawing("rev-a", { A: [SURVEYED] }), drawing("rev-b", { A: [RESHOT] }, {}, { vectors: { ...drawing("rev-b", { A: [RESHOT] }).vectors, cadUnit: "ft" } }), pipe("san-1"));
    const bindings = [{ segmentId: "san-1", layer: "A", z: "invert" }];
    expect(() => withPackSet(set, () => reviewCadUtilityRevision(m, { beforeId: "rev-a", afterId: "rev-b", surfaceId, bindings }))).toThrow(/State the drawings' unit/);
    expect(() => review(m, bindings, { unit: "ft" })).toThrow("rev-a is linked in m, not ft as stated");
    expect(() => review(m, bindings)).toThrow("rev-b's file header says ft, not m as stated");
  });

  it.each([
    ["metric", 12.7, "12.7 mm per drawing unit"],
    ["imperial", 12.7, '0.5" per drawing unit'],
    ["metric", 0.0000000125, "0.0125 mm per 1000000 drawing units"],
    ["imperial", 0.0000000127, '0.0005" per 1000000 drawing units'],
  ] as const)("shows the %s calibration of %s without rounding it to zero", (unitSystem, mmPerUnit, shown) => {
    const a = drawing("rev-a", { A: [SURVEYED] });
    const m = model({ ...a, calibration: { ...a.calibration, mmPerUnit } }, drawing("rev-b", { A: [RESHOT] }), pipe("san-1"));
    const configured = { ...m, settings: { ...m.settings, unitSystem } };
    expect(() => review(configured, [{ segmentId: "san-1", layer: "A", z: "invert" }])).toThrow(shown);
  });

  it.each(["level placement", "legacy level"])("requires the live survey datum for a %s", (kind) => {
    const id = asElementId("survey-level");
    const host = kind === "level placement" ? { placement: { kind: "level", levelId: id } } : { placement: undefined, levelId: id };
    const m = model(drawing("rev-a", { A: [SURVEYED] }), drawing("rev-b", { A: [RESHOT] }, {}, host), pipe("san-1"));
    const bindings = [{ segmentId: "san-1", layer: "A", z: "invert" }];
    expect(() => review(m, bindings)).toThrow("rev-b's host level");
    const datum = { ...base, kind: "level" as const, id, name: "Survey", elevationMm: 1000 };
    const deleted = { ...datum, deleted: true };
    expect(() => review({ ...m, elements: { ...m.elements, [id]: deleted } }, bindings)).toThrow("rev-b's host level");
    const result = review({ ...m, elements: { ...m.elements, [id]: datum } }, bindings);
    expect(readLine(readRow(result.rows[0]).after).invertsMm).toEqual([850, 710]);
  });

  it("rounds the change once after subtracting the original invert heights", () => {
    const a: Line = [0, 0, -0.15004, 10, 0, -0.25004];
    const b: Line = [10, 0, -0.25006, 0, 0, -0.15006];
    const m = model(drawing("rev-a", { A: [a] }), drawing("rev-b", { A: [b] }), pipe("san-1"));
    const row = readRow(review(m, [{ segmentId: "san-1", layer: "A", z: "invert" }]).rows[0]);
    expect(readLine(row.after).invertsMm).toEqual([-150.1, -250.1]);
    expect(row.revisionInvertShiftMm).toEqual([0, 0]);
  });

  it("refuses the same drawing twice, a layer bound to two pipes, and a drawing that isn't flat", () => {
    const tilted = drawing("rev-b", { A: [RESHOT] }, {}, {
      placement: { kind: "plane", origin: { x: 0, y: 0, z: 0 }, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 0, z: 1 } },
    });
    const m = model(drawing("rev-a", { A: [SURVEYED] }), tilted, pipe("san-1"), pipe("san-2"));
    const bindings = [{ segmentId: "san-1", layer: "A", z: "invert" }];
    expect(() => review(m, bindings, { afterId: "rev-a" })).toThrow("Choose two different drawings");
    expect(() => review(m, [...bindings, { segmentId: "san-2", layer: "a", z: "invert" }])).toThrow("Each layer may be bound to only one pipe");
    expect(() => review(m, bindings)).toThrow("rev-b is not placed flat and facing up");
  });
});
