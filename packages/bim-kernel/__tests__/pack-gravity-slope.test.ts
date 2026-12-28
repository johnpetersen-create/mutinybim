/**
 * @jest-environment node
 *
 * A slope given to a pack's own gravity pipe. `gradeRule` answered null for a
 * service the kernel doesn't size, so `route_run` neither used nor refused the
 * slope: a site storm pipe asked to fall 0.5% came out level, without a word.
 * Every pipe service now does one of two things with a slope: falls at it, or
 * refuses it.
 */
import { activeServiceRegistry, serviceById, slopeInPerFt, takesSlope, type RunSegment, type SystemKind } from "../src";
import { FT, IN, K15Model, PVC } from "./k15-fixtures";

const STORM = { id: "sys-site-storm", kind: "civil.storm" as SystemKind, name: "Site storm" };
const SEWER = { id: "sys-site-san", kind: "civil.sanitary" as SystemKind, name: "Site sewer" };
const WATER = { id: "sys-site-water", kind: "civil.water" as SystemKind, name: "Site water" };
const ROOF = { id: "sys-roof", kind: "storm" as SystemKind, name: "Roof storm" };
const HALF_PERCENT = 0.06; // in per ft
const at = (xFt: number, yFt = 0) => ({ x: xFt * FT, y: yFt * FT });
const reach = { type: "route_run" as const, idPrefix: "r", levelId: "lvl-1", domain: "pipe" as const, size: PVC(12), elevationMm: -6 * FT, points: [at(0), at(100)] };

/** The run's pieces in order, each end checked against the next. */
function pieces(m: K15Model, prefix = "r"): RunSegment[] {
  const out: RunSegment[] = [];
  for (let i = 1; m.head.elements[`${prefix}-s${i}`]; i++) out.push(m.seg(`${prefix}-s${i}`));
  return out;
}

describe("route_run grades a pack's gravity pipe when it is given a slope", () => {
  it.each([STORM, SEWER])("$kind falls 0.5% from the first point: -6.00 ft to -6.50 ft over 100 ft", (system) => {
    const m = new K15Model();
    m.ok({ ...reach, system, slopeInPerFt: HALF_PERCENT, flow: "with_points" });
    expect(m.seg("r-s1").start.z / FT).toBeCloseTo(-6, 3);
    expect(m.seg("r-s1").end.z / FT).toBeCloseTo(-6.5, 3);
  });

  it("control: the building's own storm service already falls as asked", () => {
    const m = new K15Model();
    m.ok({ ...reach, system: ROOF, slopeInPerFt: 0.125, flow: "with_points" });
    expect((m.seg("r-s1").start.z - m.seg("r-s1").end.z) / IN).toBeCloseTo(12.5, 2);
  });

  it("against_points holds the first point as the low end", () => {
    const m = new K15Model();
    m.ok({ ...reach, system: STORM, slopeInPerFt: HALF_PERCENT, flow: "against_points" });
    expect(m.seg("r-s1").start.z / FT).toBeCloseTo(-6, 3);
    expect(m.seg("r-s1").end.z / FT).toBeCloseTo(-5.5, 3);
  });

  it("keeps falling round a bend", () => {
    const m = new K15Model();
    m.ok({ ...reach, system: STORM, slopeInPerFt: HALF_PERCENT, points: [at(0), at(50), at(50, 50)] });
    const run = pieces(m);
    expect(run).toHaveLength(2);
    for (const s of run) {
      expect(s.end.z).toBeLessThan(s.start.z);
      expect(slopeInPerFt(s)).toBeCloseTo(HALF_PERCENT, 3);
    }
    expect(run[1]!.end.z / FT).toBeCloseTo(-6.5, 2);
  });

  it("a lateral falls into the trunk it leaves", () => {
    const m = new K15Model();
    m.ok({ ...reach, system: STORM, slopeInPerFt: HALF_PERCENT });
    m.ok({ type: "route_run", idPrefix: "lat", levelId: "lvl-1", domain: "pipe", size: PVC(8), system: STORM, slopeInPerFt: 0.125, fittings: { pipe_tee: { family: "dwv.sanitary_tee" } }, from: { kind: "run_branch", segmentId: "r-s1" }, points: [at(40), at(40, 20)] });
    const lateral = m.seg("lat-s1");
    expect(lateral.end.z).toBeGreaterThan(lateral.start.z);
    expect(slopeInPerFt(lateral)).toBeCloseTo(0.125, 3);
  });

  it("stays level with no slope, as before", () => {
    const m = new K15Model();
    m.ok({ ...reach, system: STORM });
    expect(m.seg("r-s1").start.z).toBe(m.seg("r-s1").end.z);
  });
});

describe("a slope that can't be used is refused", () => {
  it("flow without a slope", () => {
    expect(new K15Model().refused({ ...reach, system: STORM, flow: "with_points" })).toMatch(/Site storm stays level unless you give a slope/);
  });

  it("a slope or a flow on a pack's pressure pipe", () => {
    const m = new K15Model();
    expect(m.refused({ ...reach, system: WATER, slopeInPerFt: 0.125 })).toMatch(/Site water is pressure pipe, which runs as drawn/);
    expect(m.refused({ ...reach, system: WATER, flow: "with_points" })).toMatch(/runs as drawn/);
  });

  it.each([STORM, ROOF])("a slope on a pumped $kind run", (system) => {
    expect(new K15Model().refused({ ...reach, system, slopeInPerFt: 0.125, pumped: true })).toMatch(/is pumped here, so it runs as drawn/);
  });

  it("set_slope with no slope on a service that has no minimum of its own", () => {
    const m = new K15Model();
    m.ok({ ...reach, system: STORM });
    expect(m.refused({ type: "set_slope", segmentId: "r-s1" })).toMatch(/Site storm has no slope rule of its own; give the slope/);
  });

  it("every pipe service either falls at the slope or refuses it", () => {
    const kinds = activeServiceRegistry().systemKindIds.filter((id) => serviceById(id)?.connector === "pipe");
    expect(kinds).toEqual(expect.arrayContaining(["sanitary", "vent", "civil.storm", "civil.sanitary", "civil.water"]));
    for (const id of kinds) {
      const m = new K15Model();
      const d = m.submit({ ...reach, size: PVC(4), system: { id: "sys", kind: id as SystemKind }, slopeInPerFt: 0.25 });
      if (!d.ok) expect(`${id}: ${d.error.message}`).toMatch(/runs as drawn/);
      else expect(`${id} ${slopeInPerFt(m.seg("r-s1")).toFixed(2)}`).toBe(`${id} 0.25`);
      expect(`${id} ${d.ok}`).toBe(`${id} ${takesSlope(id as SystemKind)}`);
    }
  });
});
