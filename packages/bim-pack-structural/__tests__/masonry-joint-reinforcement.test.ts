// SPDX-License-Identifier: Apache-2.0
import { layMasonryWall, type MasonryLayout, type MasonryWallInputs } from "../src/masonry/masonry-wall-layout";
import { clashes, dice, faults, IN, opening, overlap, plainWall } from "./masonry-sweep";

const wire = { product: "SAMPLE LADDER", wireIn: 0.148, widthIn: 6, everyCourses: 2, lengthIn: 120, lapIn: 6, source: "test" };
const layout: MasonryLayout = {
  unit: { nominalThicknessIn: 8, faceShellIn: 1.25, webIn: 1, source: "test", status: "unverified" }, jointIn: 0.375, grout: "partial", vertical: { size: 5, spacingIn: 48, coverIn: 2 }, jambCells: 1,
  bondBeams: [], lintel: { courses: 1, bearingIn: 7.625, bars: { size: 4, count: 1 } }, openings: {}, jointReinforcement: wire,
};
const base: MasonryWallInputs = { lengthMm: 239.625 * IN, heightMm: 120 * IN, thicknessMm: 7.625 * IN, openings: [], start: { kind: "free" }, end: { kind: "free" }, tees: [], layout };
const codes = (r: { findings: readonly { code: string }[] }) => r.findings.map((f) => f.code);

describe("joint reinforcement", () => {
  it("lies in every second bed joint of a plain wall, inside its mortar", () => {
    const r = layMasonryWall(base);
    // 15 courses: over courses 2, 4 ... 14.
    expect(r.jointReinforcement.map((b) => b.onCourse)).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(r.jointReinforcement[0]!.runs).toEqual([[1.5, 238.125]]);
    expect(r.jointReinforcement[0]!.zIn).toBeCloseTo(16.1875, 9);
    const wires = r.parts.filter((p) => p.kind === "joint_reinforcement");
    expect(wires).toHaveLength(14);
    expect((wires[1]!.v1 - wires[0]!.v0) / IN).toBeCloseTo(6, 9);
    expect(wires.flatMap((w) => r.units.filter((u) => overlap(w, u)))).toEqual([]);
  });
  it("stops at an opening and at a movement joint", () => {
    const r = layMasonryWall({ ...base, openings: [opening("w", 47.625, 40.375, 40, 40)], layout: { ...layout, movementJoints: { widthIn: 0.375, at: [160], source: "test", beamBars: "cut" } } });
    const at = (course: number) => r.jointReinforcement.find((b) => b.onCourse === course)!.runs.map(([a, b]) => [Math.round(a * 1000) / 1000, Math.round(b * 1000) / 1000]);
    expect(at(6)).toEqual([[1.5, 46.125], [89.5, 158.125], [161.5, 238.125]]);
    expect(at(2)).toEqual([[1.5, 158.125], [161.5, 238.125]]);
  });
  it("refuses wire the joint can't take, and lengths that can't lap", () => {
    const over = (x: object) => layMasonryWall({ ...base, layout: { ...layout, jointReinforcement: { ...wire, ...x } } });
    for (const x of [{ wireIn: 0.375 }, { widthIn: 7.625 }, { lengthIn: 48, lapIn: 48 }]) { const r = over(x); expect(codes(r)).toContain("joint-wire"); expect(r.jointReinforcement).toEqual([]); expect(r.complete).toBe(false); }
    expect(codes(over({ everyCourses: 15 }))).toContain("joint-wire-none");
  });
  it("lies only between masonry over and under it, clear of openings and joints, in 150 random walls", () => {
    const d = dice(131);
    for (let i = 0; i < 150; i++) {
      const w = plainWall(d);
      const input = { ...w, layout: { ...w.layout, jointReinforcement: { ...wire, widthIn: w.layout.unit.nominalThicknessIn - 2, everyCourses: d.int(1, 3) }, ...(d.chance(0.4) && w.lengthMm > 200 * IN ? { movementJoints: { widthIn: 0.375, rule: { mostIn: 200 }, source: "test", beamBars: "cut" as const } } : {}) } };
      const r = layMasonryWall(input);
      expect(faults(input, r)).toEqual([]);
      const wires = r.parts.filter((p) => p.kind === "joint_reinforcement");
      expect(clashes(wires, 0.01)).toEqual([]);
      for (const x of wires) {
        expect(r.units.filter((u) => overlap(x, u))).toEqual([]);
        expect(input.openings.filter((o) => Math.min(x.u1, o.centerMm + o.widthMm / 2) - Math.max(x.u0, o.centerMm - o.widthMm / 2) > 0.1 && x.z0 < o.sillMm + o.heightMm - 10 && x.z1 > o.sillMm + 10)).toEqual([]);
        expect(r.joints.filter((j) => Math.min(x.u1, j.u1) - Math.max(x.u0, j.u0) > 0.01)).toEqual([]);
        // Units on both sides for its whole length, but for their head joints.
        for (const z of [x.z0 - 0.375 * IN, x.z1 + 0.375 * IN]) {
          const covered = r.units.filter((u) => u.z0 < z && u.z1 > z).reduce((n, u) => n + Math.max(0, Math.min(u.u1, x.u1) - Math.max(u.u0, x.u0)), 0);
          expect(covered).toBeGreaterThan((x.u1 - x.u0) * 0.9);
        }
      }
    }
  });
});
