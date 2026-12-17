/**
 * @jest-environment node
 *
 * Vents drain back to the drainage pipe by gravity (IPC 2021 905.2), so a
 * horizontal dry vent is graded toward the stack it joins. `route_run` used to
 * accept `slopeInPerFt` and `flow` on a vent system and drop them: the header
 * came out level. A vent given a slope now falls as a drain does; a vent given
 * none stays level, as before. A slope on a service that is never graded is
 * refused in words. `set_slope` re-grades a vent already drawn level.
 */
import { slopeInPerFt, type RunSegment } from "../src";
import { CW, FT, IN, K15Model, PVC, SAN } from "./k15-fixtures";

const VENT = { id: "sys-vent", kind: "vent" as const, name: "Vent" };
const at = (xFt: number, yFt = 0) => ({ x: xFt * FT, y: yFt * FT });

function seg(m: K15Model, id: string): RunSegment {
  const el = m.head.elements[id];
  if (el?.kind !== "run_segment") throw new Error(`${id} is not a run segment`);
  return el;
}

/** A 3 in. vent stack from 2 ft to 12 ft at x = 0, for headers to join. */
function withStack(m: K15Model): string {
  m.ok({ type: "route_run", idPrefix: "vs", levelId: "lvl-1", domain: "pipe", size: PVC(3), system: VENT, elevationMm: 2 * FT, points: [at(0), { ...at(0), elevationMm: 12 * FT }] });
  return "vs-s1";
}

describe("route_run on a vent system", () => {
  it("honours slope: a header drawn away from the stack falls back into it at 1/8 in. per ft", () => {
    const m = new K15Model();
    const stack = withStack(m);
    m.ok({ type: "route_run", idPrefix: "vh", levelId: "lvl-1", domain: "pipe", size: PVC(2), system: VENT, elevationMm: 9 * FT, slopeInPerFt: 0.125, from: { kind: "run_branch", segmentId: stack }, points: [at(0), at(16)] });
    const header = seg(m, "vh-s1");
    expect(slopeInPerFt(header)).toBeCloseTo(0.125, 3);
    // A branch falls into the pipe it leaves: the end out at 16 ft is the high one.
    const far = Math.abs(header.start.x) > Math.abs(header.end.x) ? header.start : header.end;
    const near = far === header.start ? header.end : header.start;
    expect(far.z - near.z).toBeCloseTo((0.125 / 12) * 16 * FT, 0);
  });

  it("honours flow: with_points falls from the first point toward the last", () => {
    const m = new K15Model();
    m.ok({ type: "route_run", idPrefix: "vh", levelId: "lvl-1", domain: "pipe", size: PVC(2), system: VENT, elevationMm: 9 * FT, slopeInPerFt: 0.125, flow: "with_points", points: [at(0), at(16)] });
    const h = seg(m, "vh-s1");
    expect(h.start.z - h.end.z).toBeCloseTo(2 * IN, 0);
  });

  it("against_points falls toward the first point", () => {
    const m = new K15Model();
    m.ok({ type: "route_run", idPrefix: "vh", levelId: "lvl-1", domain: "pipe", size: PVC(2), system: VENT, elevationMm: 9 * FT, slopeInPerFt: 0.125, flow: "against_points", points: [at(0), at(16)] });
    const h = seg(m, "vh-s1");
    expect(h.end.z - h.start.z).toBeCloseTo(2 * IN, 0);
  });

  it("with no slope a vent stays level, as before", () => {
    const m = new K15Model();
    m.ok({ type: "route_run", idPrefix: "vh", levelId: "lvl-1", domain: "pipe", size: PVC(2), system: VENT, elevationMm: 9 * FT, points: [at(0), at(16)] });
    const h = seg(m, "vh-s1");
    expect(h.start.z).toBe(h.end.z);
  });

  it("refuses flow with no slope on a vent instead of dropping it", () => {
    const m = new K15Model();
    expect(m.refused({ type: "route_run", idPrefix: "vh", levelId: "lvl-1", domain: "pipe", size: PVC(2), system: VENT, elevationMm: 9 * FT, flow: "with_points", points: [at(0), at(16)] })).toMatch(/Vent stays level unless you give a slope/);
  });

  it("refuses a slope on domestic water instead of dropping it", () => {
    const m = new K15Model();
    expect(m.refused({ type: "route_run", idPrefix: "cw", levelId: "lvl-1", domain: "pipe", size: PVC(1), system: CW, elevationMm: 9 * FT, slopeInPerFt: 0.125, points: [at(0), at(16)] })).toMatch(/runs as drawn: slope and flow grade gravity pipe/);
  });

  it("a drain still takes its system minimum when no slope is given (control)", () => {
    const m = new K15Model();
    m.ok({ type: "route_run", idPrefix: "dr", levelId: "lvl-1", domain: "pipe", size: PVC(3), system: SAN, elevationMm: 2 * FT, points: [at(0), at(16)] });
    expect(slopeInPerFt(seg(m, "dr-s1"))).toBeGreaterThan(0.1);
  });
});

describe("set_slope re-grades a level vent header in place", () => {
  /** A level header off the stack at 9 ft, turning down at its far end into a 4 ft vent riser (as from a lavatory). */
  function levelHeader(): K15Model {
    const m = new K15Model();
    const stack = withStack(m);
    m.ok({ type: "route_run", idPrefix: "vh", levelId: "lvl-1", domain: "pipe", size: PVC(2), system: VENT, elevationMm: 9 * FT, from: { kind: "run_branch", segmentId: stack }, points: [at(0), at(12), { ...at(12), elevationMm: 5 * FT }] });
    return m;
  }

  it("keeps the stack end, lowers nothing there, and stretches the riser at the far end", () => {
    const m = levelHeader();
    const before = seg(m, "vh-s1");
    expect(before.start.z).toBe(before.end.z);
    const riserBefore = seg(m, "vh-s2");
    m.ok({ type: "set_slope", segmentId: "vh-s1", inPerFt: 0.125, flow: "toward_start", keep: "downstream" });
    const after = seg(m, "vh-s1");
    expect(after.start.z).toBe(before.start.z);
    expect(slopeInPerFt(after)).toBeCloseTo(0.125, 3);
    expect(after.end.z).toBeGreaterThan(before.end.z);
    // The riser's top rose with the header; its foot stayed.
    const riser = seg(m, "vh-s2");
    const foot = (s: RunSegment) => Math.min(s.start.z, s.end.z);
    expect(foot(riser)).toBe(foot(riserBefore));
  });

  it("refuses a vent with no slope given, in words", () => {
    const m = levelHeader();
    expect(m.refused({ type: "set_slope", segmentId: "vh-s1" })).toMatch(/Vent has no slope rule of its own; give the slope/);
  });
});
