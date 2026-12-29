/** @jest-environment node */
import { asElementId, DEFAULT_SETTINGS, lengthText, unitSystemOf, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { END_INVERT_KEY, OUTER_DIAMETER_KEY, START_INVERT_KEY } from "@permitzip/bim-pack/runtime";
import { planCadSurveyRegrade, type CadSurveyRegradePlan } from "../src/cad-survey-regrade";
import { CIVIL_PACK } from "../src/pack";
import { CIVIL_PACK_READS } from "../src/pack-reads";

const set = PackSet.create([CIVIL_PACK]);
const level = asElementId("L1");
const base = { version: 1, authoredRev: {} };

/** A 10 m sewer, 200 mm outside, falling from invert -150 mm at its start to -250 mm at its end (from its geometry). */
function pipe(extra: Partial<RunSegment> = {}): RunSegment {
  return {
    ...base, id: asElementId("san-1"), kind: "run_segment", domain: "pipe", systemId: asElementId("san"), levelId: level,
    start: { x: 0, y: 0, z: -50 }, end: { x: 10_000, y: 0, z: -150 },
    size: { shape: "pipe", nominalMm: 150, material: "pvc" }, links: {}, branches: [], flow: 0,
    values: { [OUTER_DIAMETER_KEY]: 200 }, ...extra,
  } as RunSegment;
}

type Line = readonly [number, number, number, number, number, number];

/** A linked DXF in metres with the given 3D lines on layer SAN-1 (and 2D lines on it, when `flat`). */
function survey(lines: readonly Line[], flat = 0) {
  return {
    ...base, id: asElementId("rev-b"), kind: "drawing_underlay", levelId: level, hidden: true,
    source: { format: "dxf", provider: "local.cad", ref: "rev-b.dxf", name: "rev-b.dxf" },
    placement: { kind: "level", levelId: level },
    calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 }, mmPerUnit: 1000, rotationDeg: 0, method: "cad_units" },
    vectors: {
      cadUnit: "m",
      layers: [{ name: "SAN-1" }],
      segments: Array.from({ length: flat }, (_, k) => [0, k, 10, k, 0] as const),
      segments3d: lines.map((l) => [...l, 0] as const),
      bounds: { minX: 0, minY: 0, maxX: 10, maxY: 1 },
    },
  };
}

function model(drawing: object, segment: RunSegment = pipe()): ModelState {
  const elements: Record<string, unknown> = {
    [level]: { ...base, id: level, kind: "level", name: "Ground", elevationMm: 0 },
    ["rev-b"]: drawing,
    [segment.id]: segment,
  };
  return { modelId: "cad-regrade", revision: 0 as ModelState["revision"], settings: DEFAULT_SETTINGS, elements: elements as ModelState["elements"], connections: [] };
}

const plan = (m: ModelState, input: Record<string, unknown> = {}) =>
  withPackSet(set, () => planCadSurveyRegrade(m, { drawingId: "rev-b", unit: "m", segmentId: "san-1", layer: "SAN-1", z: "invert", ...input }));

function regrade(p: CadSurveyRegradePlan) {
  if (p.state !== "regrade") throw new Error(`not a re-grade: ${p.state} ${p.message}`);
  return p;
}
function refused(p: CadSurveyRegradePlan) {
  if (p.state !== "refused") throw new Error(`not refused: ${p.state}`);
  return p;
}

describe("civil.cad_survey_regrade", () => {
  it("is a registered civil read", () => {
    expect(CIVIL_PACK_READS.map((r) => r.id)).toContain("civil.cad_survey_regrade");
  });

  it("holds the start when the survey drops the downstream end, and turns a reversed line round", () => {
    // Drawn from the downstream manhole, 40 mm lower there.
    const p = regrade(plan(model(survey([[10, 0, -0.29, 0, 0, -0.15]]))));
    expect(p).toMatchObject({
      hold: "start", downstream: "end", keep: "upstream", reversed: true,
      savedInvertsMm: [-150, -250], surveyInvertsMm: [-150, -290], invertShiftMm: [0, -40],
      targetInvertsMm: [-150, -290], fallMm: 140, planLengthMm: 10_000,
    });
    expect(p.surveySlope).toBeCloseTo(-0.014, 6);
    expect(p.message).toContain(lengthText(-40, unitSystemOf(model(survey([])))));
  });

  it("holds the end when only the upstream end moved, keeping the downstream end", () => {
    const p = regrade(plan(model(survey([[0, 0, -0.13, 10, 0, -0.25]]))));
    expect(p).toMatchObject({ hold: "end", downstream: "end", keep: "downstream", fallMm: 120, targetInvertsMm: [-130, -250] });
  });

  it("reads centreline and crown heights down to the invert with the outside diameter", () => {
    expect(regrade(plan(model(survey([[0, 0, -0.05, 10, 0, -0.19]])), { z: "centerline" })).targetInvertsMm).toEqual([-150, -290]);
    expect(regrade(plan(model(survey([[0, 0, 0.05, 10, 0, -0.09]])), { z: "crown" })).targetInvertsMm).toEqual([-150, -290]);
  });

  it("finds nothing to do when both ends are within the tolerance", () => {
    const p = plan(model(survey([[0, 0, -0.152, 10, 0, -0.248]])));
    expect(p.state).toBe("matches");
    // A tighter tolerance still finds one end that matches, and grades the other.
    expect(regrade(plan(model(survey([[0, 0, -0.1505, 10, 0, -0.248]])), { toleranceMm: 1 })).hold).toBe("start");
  });

  it("refuses in words when both ends moved", () => {
    const m = model(survey([[0, 0, -0.16, 10, 0, -0.29]]));
    const p = refused(plan(m));
    expect(p.reason).toBe("both_ends_moved");
    const len = (mm: number) => lengthText(mm, unitSystemOf(m));
    expect(p.message).toContain(`${len(-10)} at its start, ${len(-40)} at its end`);
  });

  it("refuses a survey that drains the other way, or is level", () => {
    expect(refused(plan(model(survey([[0, 0, -0.15, 10, 0, -0.10]])))).reason).toBe("fall_changes");
    expect(refused(plan(model(survey([[0, 0, -0.15, 10, 0, -0.15]])))).reason).toBe("fall_changes");
  });

  it("checks plan tolerance before rounding the review distances", () => {
    const at = (y: number) => plan(model(survey([[0, y, -0.15, 10, y, -0.29]])));
    expect(at(0.1).state).toBe("regrade");
    expect(at(0.10004)).toMatchObject({ state: "refused", reason: "plan_shift" });
  });

  it("rejects a flat or reversed target after fixing the held invert", () => {
    // The survey falls by 2 mm but keeping -150 makes the other end rise by 8 mm.
    const shot = (end: number) => plan(model(survey([[0, 0, -0.14, 10, 0, end]])), { toleranceMm: 10 });
    expect(shot(-0.142)).toMatchObject({ state: "refused", reason: "fall_changes" });
    expect(shot(-0.15)).toMatchObject({ state: "refused", reason: "fall_changes" });
    expect(shot(-0.17)).toMatchObject({ state: "regrade", hold: "start", fallMm: 20 });
    // The same error when holding the downstream end at -250.
    const other = model(survey([[0, 0, -0.258, 10, 0, -0.26]]));
    expect(plan(other, { toleranceMm: 10 })).toMatchObject({ state: "refused", reason: "fall_changes" });
  });

  it("refuses a line that sits too far from the pipe in plan", () => {
    const m = model(survey([[0, 0.3, -0.15, 10, 0.3, -0.29]]));
    const p = refused(plan(m));
    expect(p.reason).toBe("plan_shift");
    expect(p.message).toContain(lengthText(300, unitSystemOf(m)));
    expect(regrade(plan(model(survey([[0, 0.3, -0.15, 10, 0.3, -0.29]])), { planToleranceMm: 500 })).hold).toBe("start");
  });

  it("refuses a pipe with recorded inverts, which a re-grade would leave stale", () => {
    const recorded = pipe({ values: { [OUTER_DIAMETER_KEY]: 200, [START_INVERT_KEY]: -150, [END_INVERT_KEY]: -250 } });
    expect(refused(plan(model(survey([[0, 0, -0.15, 10, 0, -0.29]]), recorded))).reason).toBe("recorded_inverts");
  });

  it("refuses what the review would not read: several lines, a 2D line, a missing pipe", () => {
    expect(refused(plan(model(survey([[0, 0, -0.15, 10, 0, -0.29], [0, 1, -0.15, 10, 1, -0.29]])))).reason).toBe("several_lines");
    expect(refused(plan(model(survey([], 1)))).reason).toBe("flat_line");
    expect(refused(plan(model(survey([[0, 0, -0.15, 10, 0, -0.29]])), { segmentId: "nope" })).reason).toBe("not_found");
  });

  it("never reads heights without a stated unit that matches the drawing", () => {
    const m = model(survey([[0, 0, -0.15, 10, 0, -0.29]]));
    expect(() => withPackSet(set, () => planCadSurveyRegrade(m, { drawingId: "rev-b", segmentId: "san-1", layer: "SAN-1", z: "invert" }))).toThrow(/State the drawing's unit/);
    expect(() => plan(m, { unit: "ft" })).toThrow(/linked in m, not ft/);
  });
});
