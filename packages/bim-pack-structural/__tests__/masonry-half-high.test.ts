// SPDX-License-Identifier: Apache-2.0
import { horizontalOver } from "../src/masonry/masonry-wall-design";
import { masonryNotApplicable } from "../src/masonry/masonry-applicability";
import { courseLines, sameCourses } from "../src/masonry/masonry-coursing";
import { layMasonryWall, type MasonryLayout, type MasonryWallInputs } from "../src/masonry/masonry-wall-layout";
import { clashes, dice, faults, IN, opening, plainWall } from "./masonry-sweep";

const layout: MasonryLayout = {
  unit: { nominalThicknessIn: 8, faceShellIn: 1.25, webIn: 1, source: "test", status: "unverified" }, jointIn: 0.375, grout: "partial", vertical: { size: 5, spacingIn: 48, coverIn: 2 }, jambCells: 1,
  bondBeams: [], lintel: { courses: 1, bearingIn: 7.625, bars: { size: 4, count: 1 } }, openings: {},
};
const base: MasonryWallInputs = { lengthMm: 239.625 * IN, heightMm: 124 * IN, thicknessMm: 7.625 * IN, openings: [], start: { kind: "free" }, end: { kind: "free" }, tees: [], layout };
const lay = (l: Partial<MasonryLayout> = {}, more: Partial<MasonryWallInputs> = {}) => layMasonryWall({ ...base, ...more, layout: { ...layout, ...l } });
const codes = (r: { findings: readonly { code: string }[] }) => r.findings.map((f) => f.code);

describe("half-high courses", () => {
  it("puts bed lines 4 in apart where they are stated", () => {
    expect(courseLines(28, { at: ["top"] }).lines).toEqual([0, 8, 16, 24, 28]);
    expect(courseLines(28, { at: [4] }).lines).toEqual([0, 4, 12, 20, 28]);
    expect(courseLines(32, { at: [12, 24] }).lines).toEqual([0, 8, 12, 20, 24, 32]);
    expect(courseLines(28, { at: [10] }).unplaced).toEqual([10]);
    expect(courseLines(24, { at: ["top"] }).unplaced).toEqual(["top"]);
    expect([sameCourses([0, 8, 12], [0, 8, 12, 20]), sameCourses([0, 8, 12], [0, 8, 16])]).toEqual([true, false]);
  });
  it("fills a wall 10 ft 4 in high with one course of 3 5/8 in units and no cut", () => {
    const r = lay({ halfHigh: { at: ["top"] } });
    expect(r.complete).toBe(true);
    expect(r.courses).toBe(16);
    const low = r.units.filter((u) => u.kind === "half_high");
    // The sixteenth course starts on a half: 14 whole units and two halves.
    expect(low).toHaveLength(16);
    expect((low[0]!.z1 - low[0]!.z0) / IN).toBeCloseTo(3.625, 9);
    expect(low[0]!.z1 / IN).toBeCloseTo(124, 9);
    expect(r.units.some((u) => u.kind === "cut")).toBe(false);
    expect(codes(lay())).toContain("off-course");
  });
  it("brings a course line to a door head 7 ft high", () => {
    const door = opening("d1", 47.625, 40.375, 0, 84, "door");
    expect(codes(lay({}, { openings: [door], heightMm: 124 * IN }))).toContain("head-off-course");
    const r = lay({ halfHigh: { at: [4] } }, { openings: [door] });
    expect(r.complete).toBe(true);
    expect(r.lintels[0]!.z0 / IN).toBeCloseTo(84.375, 9);
    expect(r.units.some((u) => u.kind === "cut")).toBe(false);
  });
  it("takes half the mortar, grout and height of a full course, by hand", () => {
    const one = lay({ halfHigh: { at: ["top"] }, vertical: undefined, grout: "solid" }, { heightMm: 4 * IN });
    // 15 units on a 3/8 in bed over two 1 1/4 in shells, and 14 head joints 3 5/8 in high.
    expect(one.mortarFt3).toBeCloseTo((2 * 1.25 * 0.375 * 240 + 14 * 2 * 1.25 * 0.375 * 3.625) / 1728, 9);
    // 30 cells 6 5/16 in by 5 1/8 in, 4 in high.
    expect(one.grout.reduce((n, g) => n + g.ft3, 0)).toBeCloseTo((30 * 6.3125 * 5.125 * 4) / 1728, 9);
  });
  it("refuses one off the coursing, and a bond beam or lintel in one", () => {
    expect(codes(lay({ halfHigh: { at: [10] } }))).toContain("half-high-place");
    expect(codes(lay({ halfHigh: { at: ["top"] }, bondBeams: [{ at: "top", bars: { size: 5, count: 1 } }] }))).toContain("beam-half-high");
    expect(codes(lay({ halfHigh: { at: [92] } }, { openings: [opening("w", 47.625, 40.375, 40, 48)] }))).toContain("lintel-half-high");
  });
  it("is checked in plane, from its beams' own heights", () => {
    const l = { ...layout, halfHigh: { at: [4] }, bondBeams: [{ at: 44, bars: { size: 5, count: 1 } }] };
    const r = lay(l);
    expect(masonryNotApplicable(r, l, { kind: "segment", over: [0, 100] })).toBeNull();
    // One 4 in course under five full ones: the beam's middle is 40 in up, not 44.
    const h = horizontalOver(r, 0, 239.625, { start: { kind: "free" }, end: { kind: "free" } }, [0, 239.625], { developIn: () => 30 });
    expect(h!.fromTopIn).toBeCloseTo(r.courseLinesIn[r.courses]! - 40, 9);
  });
  it("keeps every part apart and every bed line covered, in 150 random walls", () => {
    const d = dice(130);
    for (let i = 0; i < 150; i++) {
      const w = plainWall(d);
      const at = d.pick([[4], ["top" as const], [12, 32], [28]]);
      const input = { ...w, heightMm: w.heightMm + (at.length % 2) * 4 * IN, openings: w.openings.map((o) => ({ ...o, sillMm: o.sillMm + (o.sillMm > 0 ? 4 * IN : 0) })), layout: { ...w.layout, bondBeams: [], anchors: undefined, halfHigh: { at } } };
      const r = layMasonryWall(input);
      expect(faults(input, r)).toEqual([]);
      if (codes(r).includes("half-high-place")) continue;
      expect(r.courseLinesIn[r.courses]! * IN).toBeCloseTo(input.heightMm, 6);
      // Every course's units and joints fill what its openings and lintels leave.
      for (let k = 1; k <= r.courses; k++) {
        const high = new Set(r.units.filter((u) => u.course === k && u.kind !== "precast_lintel").map((u) => Math.round((u.z1 - u.z0) / IN * 1000) / 1000));
        expect([...high]).toEqual([(r.courseLinesIn[k]! - r.courseLinesIn[k - 1]!) - 0.375]);
      }
      expect(clashes(r.units)).toEqual([]);
    }
  });
});
