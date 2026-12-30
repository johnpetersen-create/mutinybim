import { asElementId, measurePoints, measureRunEnds, type Level, type RunEndAnchor, type ModelState, type RunSegment } from "../src";
import { to } from "@permitzip/bim-units";

const id = asElementId;
const meta = { version: 0, authoredRev: {} };
const level = (name: string, elevationMm: number): Level => ({ ...meta, kind: "level", id: id(name), name, elevationMm });
const one = level("lower", 0);
const two = level("upper", 3500);
const run = (name: string, floor: Level, x: number, z: number): RunSegment => ({
  ...meta, id: id(name), kind: "run_segment", domain: "duct", systemId: id("system"), levelId: floor.id,
  start: { x, y: 0, z }, end: { x, y: 1500, z },
  size: { shape: "round", diameter: 200 }, links: {}, branches: [], flow: 0,
});
const a = run("a", one, 0, 0);
const b = run("b", two, 3000, 500);
const startA = { elementId: a.id, end: "start" } as const;
const startB = { elementId: b.id, end: "start" } as const;
const model: ModelState["elements"] = { [one.id]: one, [two.id]: two, [a.id]: a, [b.id]: b };

it("measures 3D, plan and vertical lengths between model points in either order", () => {
  const low = { x: -2000, y: 500, z: 3500 }, high = { x: 1000, y: 4500, z: 15500 };
  const lengths = measurePoints(low, high);
  if (!lengths) throw new Error("Expected finite lengths");
  expect(to(lengths.distance, "mm")).toBe(13000);
  expect(to(lengths.inPlan, "mm")).toBe(5000);
  expect(to(lengths.elevationDifference, "mm")).toBe(12000);
  expect(measurePoints(high, low)).toEqual(lengths);
});

it("does not report a length for non-finite points or an overflowing separation", () => {
  expect(measurePoints(a.start, { ...a.end, z: NaN })).toBeNull();
  const left = run("a", one, -Number.MAX_VALUE, 0), right = run("b", two, Number.MAX_VALUE, 0);
  expect(measurePoints(left.start, right.start)).toBeNull();
  expect(measureRunEnds({ ...model, [left.id]: left, [right.id]: right }, startA, startB))
    .toEqual({ kind: "unavailable", reason: "missing_position" });
});

it("combines measured plan distance with absolute elevation across storeys without edits", () => {
  const before = JSON.stringify(model);
  const result = measureRunEnds(model, startA, startB);
  if (result.kind !== "measured") throw new Error(result.reason);
  expect(to(result.distance, "mm")).toBe(5000);
  expect(to(result.inPlan, "mm")).toBe(3000);
  expect(to(result.elevationDifference, "mm")).toBe(4000);
  expect(JSON.stringify(model)).toBe(before);
});

it("distinguishes an ambiguous repeated anchor from two real, coincident ends", () => {
  expect(measureRunEnds(model, startA, startA)).toEqual({ kind: "unavailable", reason: "same_anchor" });
  const touching = { ...b, start: a.start, levelId: a.levelId };
  const result = measureRunEnds({ ...model, [b.id]: touching }, startA, startB);
  expect(result.kind === "measured" && to(result.distance, "mm")).toBe(0);
});

it("never backs into a number when a target or its level is gone", () => {
  expect(measureRunEnds({ [one.id]: one, [a.id]: a }, startA, startB)).toEqual({ kind: "unavailable", reason: "missing_run" });
  expect(measureRunEnds({ [one.id]: one, [a.id]: a, [b.id]: b }, startA, startB)).toEqual({ kind: "unavailable", reason: "missing_level" });
  expect(measureRunEnds(model, startA, { elementId: two.id, end: "start" })).toEqual({ kind: "unavailable", reason: "not_run" });
  const broken = { ...b, end: { x: 0, y: 0, z: NaN } };
  expect(measureRunEnds({ ...model, [b.id]: broken }, startA, { ...startB, end: "end" })).toEqual({ kind: "unavailable", reason: "missing_position" });
});

describe("angle into the runs (#2328)", () => {
  const flat = (name: string, start: { x: number; y: number }, end: { x: number; y: number }): RunSegment => ({
    ...run(name, one, 0, 0), start: { ...start, z: 0 }, end: { ...end, z: 0 },
  });
  const angleOf = (elements: ModelState["elements"], first: RunEndAnchor = startA, second: RunEndAnchor = startB) => {
    const result = measureRunEnds(elements, first, second);
    if (result.kind !== "measured") throw new Error(result.reason);
    return result;
  };

  it("is the angle between the directions from each chosen end into its own straight run", () => {
    // Both runs point north from their starts: parallel, 0 degrees, whatever the level.
    expect(to(angleOf(model).angleIntoRuns!, "deg")).toBeCloseTo(0, 9);
    // A gap on one line: the first run ends going east, the second starts going east.
    const west = flat("a", { x: 0, y: 0 }, { x: 1000, y: 0 });
    const east = flat("b", { x: 1500, y: 0 }, { x: 2500, y: 0 });
    const line = { ...model, [west.id]: west, [east.id]: east };
    expect(to(angleOf(line, { elementId: west.id, end: "end" }, startB).angleIntoRuns!, "deg")).toBeCloseTo(180, 9);
    // A 45 degree offset: into the first run is west, into the second is north-east.
    const offset = flat("b", { x: 1500, y: 0 }, { x: 2500, y: 1000 });
    const turned = angleOf({ ...line, [offset.id]: offset }, { elementId: west.id, end: "end" }, startB);
    expect(to(turned.angleIntoRuns!, "deg")).toBeCloseTo(135, 9);
    expect(turned.noAngle).toBeUndefined();
  });

  it("gives no angle for a flexible run or a run with no length, and still gives the distance", () => {
    const flex = { ...b, flex: { kind: "spline", points: [] } } as unknown as RunSegment;
    const flexible = angleOf({ ...model, [b.id]: flex });
    expect(flexible.angleIntoRuns).toBeNull();
    expect(flexible.noAngle).toBe("flexible_run");
    expect(to(flexible.distance, "mm")).toBe(5000);
    const stub = { ...b, end: b.start };
    const zero = angleOf({ ...model, [b.id]: stub });
    expect(zero.angleIntoRuns).toBeNull();
    expect(zero.noAngle).toBe("zero_length");
    expect(to(zero.distance, "mm")).toBe(5000);
  });
});
