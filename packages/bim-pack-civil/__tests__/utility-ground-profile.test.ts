/** @jest-environment node */
import { asElementId, DEFAULT_SETTINGS, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { END_INVERT_KEY, OUTER_DIAMETER_KEY, START_INVERT_KEY } from "@permitzip/bim-pack/runtime";
import { qty } from "@permitzip/bim-units";
import { CIVIL_PACK } from "../src/pack";
import { CIVIL_PACK_READS } from "../src/pack-reads";
import { gradingSurfaceRecord } from "../src/surfaces";
import { utilityGroundProfile, type GroundProfileSegment } from "../src/utility-ground-profile";

const set = PackSet.create([CIVIL_PACK]);
const level = asElementId("L1");
const surfaceId = asElementId("gs-ground");
const base = { version: 1, authoredRev: {} };
const length = (mm: number) => qty("length", mm, "mm");

/** Flat ground at 1,400 mm from x = -100 to 10,100 mm, except no faces from 4,000 to 6,000 mm. */
function ground() {
  const xs = [-100, 4_000, 6_000, 10_100];
  const points = xs.flatMap((x, i) => [-500, 500].map((y, j) => ({ id: `p${i}-${j}`, easting: length(x), northing: length(y), elevation: length(1_400) })));
  const faces = xs.slice(1).flatMap((_, i) => (i === 1 ? [] : [{ a: 2 * i, b: 2 * i + 2, c: 2 * i + 3 }, { a: 2 * i, b: 2 * i + 3, c: 2 * i + 1 }]));
  return gradingSurfaceRecord(surfaceId, { id: surfaceId, name: "Ground", role: "existing", linearUnit: "mm", sourceLinearUnit: "millimeter", points, faces },
    { levelId: level, levelName: "Ground" });
}

function pipe(id: string, extra: Partial<RunSegment> = {}): RunSegment {
  return {
    ...base, id: asElementId(id), kind: "run_segment", domain: "pipe", systemId: asElementId("san"), levelId: level,
    start: { x: 0, y: 0, z: -100 }, end: { x: 10_000, y: 0, z: -100 },
    size: { shape: "pipe", nominalMm: 150, material: "pvc" }, links: {}, branches: [], flow: 0,
    values: { [OUTER_DIAMETER_KEY]: 200 }, ...extra,
  } as RunSegment;
}

function model(...pipes: RunSegment[]): ModelState {
  const tin = ground();
  const elements: Record<string, unknown> = {
    [level]: { ...base, id: level, kind: "level", name: "Ground", elevationMm: 0 },
    [tin.id]: tin,
  };
  for (const p of pipes) elements[p.id] = p;
  return { modelId: "ground-profile", revision: 0 as ModelState["revision"], settings: DEFAULT_SETTINGS, elements: elements as ModelState["elements"], connections: [] };
}

const read = (m: ModelState, input: Record<string, unknown>) =>
  withPackSet(set, () => utilityGroundProfile(m, { surfaceId, spacingMm: 1_000, ...input }));

function readOne(seg: GroundProfileSegment) {
  if (seg.state !== "read") throw new Error(`not read: ${seg.reason}`);
  return seg;
}

describe("civil.utility_ground_profile", () => {
  it("is a registered civil read", () => {
    expect(CIVIL_PACK_READS.map((r) => r.id)).toContain("civil.utility_ground_profile");
  });

  it("samples ground, crown and invert from the pipe's geometry, with null ground over the terrain gap", () => {
    const out = read(model(pipe("a")), { segmentIds: ["a"] });
    const a = readOne(out.segments[0]!);
    expect(a.invertBasis).toBe("pipe_geometry");
    expect(a.diameterBasis).toBe("recorded_outer_diameter");
    expect(a.samples).toHaveLength(11);
    expect(a.samples[0]).toMatchObject({ stationMm: 0, groundMm: 1_400, invertMm: -200, crownMm: 0, coverMm: 1_400, coverRangeMm: null });
    // The gap's edges at 4,000 and 6,000 mm still touch a face; only 5,000 mm has none.
    expect(a.coverage).toEqual({ requested: 11, known: 10, missingStationsMm: [5_000] });
    expect(a.samples.find((s) => s.stationMm === 5_000)).toMatchObject({ groundMm: null, coverMm: null, invertMm: -200 });
    expect(out.note).toMatch(/not continuous ground and not a minimum-cover decision/);
  });

  it("uses recorded inverts at both ends over the pipe's geometry", () => {
    const out = read(model(pipe("r", { values: { [OUTER_DIAMETER_KEY]: 200, [START_INVERT_KEY]: -500, [END_INVERT_KEY]: -700 } })), { segmentIds: ["r"] });
    const r = readOne(out.segments[0]!);
    expect(r.invertBasis).toBe("recorded_inverts");
    expect(r.samples[0]).toMatchObject({ invertMm: -500, crownMm: -300, coverMm: 1_700 });
    expect(r.samples[10]).toMatchObject({ invertMm: -700, crownMm: -500, coverMm: 1_900 });
  });

  it("lists, without guessing, a half-recorded invert pair, an unknown diameter, a flex pipe, a missing level and a missing pipe", () => {
    const m = model(
      pipe("half", { values: { [OUTER_DIAMETER_KEY]: 200, [START_INVERT_KEY]: -500 } }),
      pipe("od", { values: { [OUTER_DIAMETER_KEY]: 0 } }),
      pipe("flex", { flex: { kind: "spline", points: [] } } as unknown as Partial<RunSegment>),
      pipe("lost", { levelId: asElementId("L9") }),
      pipe("good"),
    );
    const out = read(m, { segmentIds: ["half", "od", "flex", "lost", "nope", "good"] });
    expect(out.segments.map((s) => (s.state === "read" ? "read" : s.reason))).toEqual([
      "half_recorded_inverts", "outer_diameter_unknown", "not_a_straight_pipe", "no_level", "not_found", "read",
    ]);
    for (const s of out.segments) if (s.state === "not_read") expect(s.message.length).toBeGreaterThan(10);
  });

  it("gives a cover range only when a vertical uncertainty is stated", () => {
    const out = read(model(pipe("a")), { segmentIds: ["a"], verticalUncertaintyMm: 50 });
    expect(readOne(out.segments[0]!).samples[0]?.coverRangeMm).toEqual({ low: 1_350, high: 1_450 });
    expect(out.verticalUncertaintyMm).toBe(50);
  });

  it("refuses more than 512 stations, more than 16 pipes, repeated pipes and a surface it can't read", () => {
    const m = model(pipe("a"));
    expect(() => read(m, { segmentIds: ["a"], spacingMm: 10 })).toThrow(/50 mm/);
    expect(() => read(m, { segmentIds: ["a"], spacingMm: 50 })).not.toThrow();
    const long = model(pipe("long", { end: { x: 30_000, y: 0, z: -100 } }));
    expect(() => read(long, { segmentIds: ["long"], spacingMm: 50 })).toThrow(/601 stations; the most is 512/);
    expect(() => read(m, { segmentIds: Array.from({ length: 17 }, (_, i) => `p${i}`) })).toThrow(/1 to 16/);
    expect(() => read(m, { segmentIds: ["a", "a"] })).toThrow(/only once/);
    expect(() => read(m, { segmentIds: ["a"], surfaceId: "gs-none" })).toThrow(/not a grading surface/);
  });
});

it("breaks the ground line across a void between two known stations in either direction", () => {
  for (const backwards of [false, true]) {
    const a = pipe("a");
    const m = model(backwards ? pipe("a", { start: a.end, end: a.start }) : a);
    const result = readOne(read(m, { segmentIds: ["a"], spacingMm: 3_500 }).segments[0]!);
    expect(result.coverage).toMatchObject({ requested: 4, known: 4 });
    expect(result.samples.map((s) => s.breakBefore ?? false)).toEqual([false, false, true, false]);
  }
});

it("never samples a removed pipe, level or grading surface", () => {
  const m = model(pipe("a"));
  const without = (id: string) => ({ ...m, elements: { ...m.elements, [id]: { ...m.elements[id], deleted: true } } } as ModelState);
  expect(read(without("a"), { segmentIds: ["a"] }).segments[0]).toMatchObject({ state: "not_read", reason: "not_found" });
  expect(read(without(level), { segmentIds: ["a"] }).segments[0]).toMatchObject({ state: "not_read", reason: "no_level" });
  expect(() => read(without(surfaceId), { segmentIds: ["a"] })).toThrow(/grading surface/);
});
