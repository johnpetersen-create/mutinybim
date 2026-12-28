// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { caseworkRuns, type BimElement, type CaseworkRunOptions, type CaseworkRuns } from "../src";
import { asElementId } from "../src/types";
import { modelWith } from "./a13b-fixtures";

interface Box { x: number; y?: number; w?: number; d?: number; h?: number | null; base?: number; deg?: number; more?: Record<string, unknown> }

function cabinet(id: string, { x, y = 0, w = 600, d = 600, h = 900, base = 0, deg = 0, more = {} }: Box): BimElement {
  const position = { x: Math.round(x), y: Math.round(y) };
  const record: unknown = {
    id: asElementId(id), kind: "component", category: "casework", version: 1, authoredRev: {}, partition: { building: "B1", level: "L1", discipline: "arch" },
    typeName: "Cabinet", position, size: { x: w, y: d }, rotationDeg: deg, ...(h !== null ? { height: h } : {}),
    placement: { kind: "point", levelId: "L1", position, rotationDeg: deg, offsetMm: base }, ...more,
  };
  return record as BimElement;
}
function runs(boxes: Record<string, Box>, options?: CaseworkRunOptions): CaseworkRuns {
  return caseworkRuns(modelWith(Object.entries(boxes).map(([id, box]) => cabinet(id, box))).elements, options);
}
const lengths = (r: CaseworkRuns) => r.runs.map((run) => [run.elementIds, run.lengthMm]);

describe("casework runs", () => {
  it("adds three 600 mm pieces into one 1,800 mm run, in order along it whatever their ids", () => {
    const r = runs({ c: { x: 300 }, a: { x: 900 }, b: { x: 1500 } });
    expect(r.runs).toEqual([{ levelId: "L1", elementIds: ["c", "a", "b"], lengthMm: 1800, depthMm: 600, heightMm: 900, baseMm: 0, rotationDeg: 0, start: { x: 0, y: 0 }, end: { x: 1800, y: 0 } }]);
    expect(r).toMatchObject({ totals: { onFloorMm: 1800, aboveFloorMm: 0 }, gaps: [], joints: [], notMeasured: [] });
  });

  it("joins odd widths whose centres were rounded to the millimetre", () => {
    expect(lengths(runs({ a: { x: 304.5, w: 609 }, b: { x: 913.5, w: 609 }, c: { x: 1522.5, w: 609 } }))).toEqual([[["a", "b", "c"], 1827]]);
  });

  it("breaks the run at a gap and gives its width; a wide one is two places, and the limit is the caller's", () => {
    const boxes = { a: { x: 300 }, b: { x: 950 }, c: { x: 5000 } };
    const r = runs(boxes);
    expect(r.runs.map((x) => x.lengthMm)).toEqual([600, 600, 600]);
    expect(r.gaps).toEqual([{ after: "a", before: "b", gapMm: 50 }]);
    expect(runs(boxes, { gapsUpToMm: 40 }).gaps).toEqual([]);
    expect(runs(boxes, { gapsUpToMm: 4000 }).gaps).toHaveLength(2);
    expect(runs({ a: { x: 300 }, b: { x: 903 } }).gaps).toEqual([{ after: "a", before: "b", gapMm: 3 }]);
  });

  it("joins at the outer edge when a shorter piece ends inside the run", () => {
    // A spans 0–1200 mm. B spans 600–800 mm, so A still covers the next 400 mm.
    const boxes = { a: { x: 600, w: 1200 }, b: { x: 700, w: 200 } };
    const touching = runs({ ...boxes, c: { x: 1500 } });
    expect(touching.gaps).toEqual([]);
    expect(lengths(touching)).toEqual([[["a", "c"], 1800], [["b"], 200]]);
    expect(touching.joints).toMatchObject([{ kind: "overlap", a: "a", b: "b" }]);
    expect(touching.totals.onFloorMm).toBe(2000);

    const separated = runs({ ...boxes, c: { x: 1550 } }, { gapsUpToMm: 50 });
    expect(separated.gaps).toEqual([{ after: "a", before: "c", gapMm: 50 }]);
  });

  it("uses the outer start for a preceding gap and joins adjacent pieces inside it", () => {
    const r = runs({ left: { x: -350 }, a: { x: 600, w: 1200 }, b: { x: 200, w: 200 }, c: { x: 400, w: 200 } });
    expect(r.gaps).toEqual([{ after: "left", before: "a", gapMm: 50 }]);
    expect(lengths(r)).toEqual([[["a"], 1200], [["left"], 600], [["b", "c"], 400]]);
    expect(r.joints).toMatchObject([{ kind: "overlap", a: "a", b: "b" }, { kind: "overlap", a: "a", b: "c" }]);
  });

  it("measures a run turned 30 degrees", () => {
    const r = (30 * Math.PI) / 180;
    const along = (i: number): Box => ({ x: 600 * i * Math.cos(r), y: 600 * i * Math.sin(r), deg: 30 });
    const out = runs({ a: along(0), b: along(1), c: along(2) });
    expect(lengths(out)).toEqual([[["a", "b", "c"], 1800]]);
    expect(out.runs[0]).toMatchObject({ rotationDeg: 30, start: { x: -259.8, y: -150 } });
    expect(out.joints).toEqual([]);
    // -330 degrees is the same way round.
    expect(lengths(runs({ a: along(0), b: { ...along(1), deg: -330 } }))).toEqual([[["a", "b"], 1200]]);
  });

  it("keeps uppers apart from the bases under them, with a total each", () => {
    const upper = { d: 300, h: 750, base: 1400 };
    const r = runs({ a: { x: 300 }, b: { x: 900 }, u1: { x: 300, y: 150, ...upper }, u2: { x: 900, y: 150, ...upper } });
    expect(lengths(r)).toEqual([[["a", "b"], 1200], [["u1", "u2"], 1200]]);
    expect(r.totals).toEqual({ onFloorMm: 1200, aboveFloorMm: 1200 });
    expect(r.joints).toEqual([]);
  });

  it("doesn't join pieces of another height or depth, or with fronts out of line, and says what differs", () => {
    const r = runs({ a: { x: 300 }, tall: { x: 900, h: 2100 }, deep: { x: 1500, h: 2100, d: 700 }, back: { x: 2100, h: 2100, d: 700, y: 60 } });
    expect(r.runs).toHaveLength(4);
    expect(r.joints.map((j) => [j.kind, j.a, j.b, j.differs])).toEqual([["step", "a", "tall", ["height"]], ["step", "back", "deep", ["alignment"]], ["step", "deep", "tall", ["depth"]]]);
  });

  it("reports a corner and lengthens neither run", () => {
    const r = runs({ a: { x: 300 }, b: { x: 900 }, turn1: { x: -300, y: 0, deg: 90 }, turn2: { x: -300, y: 600, deg: 90 } });
    expect(lengths(r)).toEqual([[["a", "b"], 1200], [["turn1", "turn2"], 1200]]);
    expect(r.joints).toEqual([{ kind: "corner", a: "a", b: "turn1", differs: [], turnDeg: 90 }]);
  });

  it("reports pieces that face opposite ways and pieces that overlap, and leaves back-to-back rows alone", () => {
    expect(runs({ a: { x: 300 }, b: { x: 900, deg: 180 } }).joints).toMatchObject([{ kind: "opposite_facing", a: "a", b: "b", turnDeg: 180 }]);
    const over = runs({ a: { x: 300 }, b: { x: 800 } });
    expect(over.joints).toMatchObject([{ kind: "overlap", a: "a", b: "b" }]);
    expect(over.runs).toHaveLength(2);
    expect(over.gaps).toEqual([]);
    const island = runs({ a: { x: 300 }, b: { x: 900 }, c: { x: 300, y: 600, deg: 180 }, d: { x: 900, y: 600, deg: 180 } });
    expect(lengths(island)).toEqual([[["a", "b"], 1200], [["d", "c"], 1200]]);
    expect(island.joints).toEqual([]);
  });

  it("lists what it can't measure, and measures only casework", () => {
    const r = runs({ ok: { x: 300 }, plain: { x: 900, h: null }, flat: { x: 1500, d: 0 }, spun: { x: 2100, deg: NaN }, gone: { x: 2700, more: { phaseDemolished: "p2" } }, table: { x: 3300, more: { category: "furniture" } } });
    expect(r.notMeasured).toEqual([{ elementId: "flat", reason: "no_size" }, { elementId: "gone", reason: "demolished" }, { elementId: "plain", reason: "no_height" }, { elementId: "spun", reason: "no_direction" }]);
    expect(lengths(r)).toEqual([[["ok"], 600]]);
  });

  it("measures only the pieces named, and refuses an id that isn't casework", () => {
    const boxes = { a: { x: 300 }, b: { x: 900 }, t: { x: 1500, more: { category: "furniture" } } };
    expect(lengths(runs(boxes, { elementIds: ["a"] }))).toEqual([[["a"], 600]]);
    expect(() => runs(boxes, { elementIds: ["t"] })).toThrow(/isn't a piece of casework/);
    expect(() => runs(boxes, { gapsUpToMm: -1 })).toThrow(/0 or more/);
  });
});
