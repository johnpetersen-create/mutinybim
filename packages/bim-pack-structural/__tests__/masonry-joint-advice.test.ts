/**
 * @jest-environment node
 */
import { adviseJoints } from "../src/masonry/masonry-joint-advice";
import type { FramingFinding } from "../src/wood-framing/wall-framing-members";

const ask = (more: Partial<Parameters<typeof adviseJoints>[0]> = {}) => {
  const findings: FramingFinding[] = [];
  const a = adviseJoints({ face: [0, 1200], heightIn: 240, joints: [], nominalThicknessIn: 8, halfHigh: false, steelIn2PerFt: 0.026, settled: false, say: (n) => `${n} in`, findings, ...more });
  return { a, codes: findings.map((f) => f.code), text: findings.map((f) => f.message).join(" ") };
};

describe("advice on movement joints", () => {
  it("reads the guide's own worked wall: 20 ft high and 100 ft long takes panels of 25 ft 4 in, not 30 ft", () => {
    const { a, codes } = ask();
    expect(a).toMatchObject({ mostIn: 304, longestIn: 1200, over: [[0, 1200]] });
    expect(codes).toEqual(["joint-advice"]);
  });
  it("goes by height in a low wall, and by the shorter length for thin walls and half-high units", () => {
    expect(ask({ heightIn: 96 }).a.mostIn).toBe(144);
    expect(ask({ nominalThicknessIn: 4 }).a.mostIn).toBe(208);
    expect(ask({ halfHigh: true }).a.mostIn).toBe(208);
  });
  it("says nothing where the joints laid already do it, and names a light wall", () => {
    const joints = [[299.8, 300.2], [599.8, 600.2], [899.8, 900.2]] as const;
    expect(ask({ joints, settled: true }).codes).toEqual([]);
    expect(ask({ joints, settled: true, steelIn2PerFt: 0.02 }).codes).toEqual(["joint-advice-steel"]);
  });
  it("marks a change of height with no joint within 2 ft, and judges by the lowest part", () => {
    const shape = { base: [{ from: -Infinity, to: Infinity, zIn: 0 }], top: [[0, 120], [600, 120], [600, 240], [1200, 240]] as [number, number][] };
    const { a } = ask({ shape });
    expect(a.stepsAt).toEqual([600]);
    expect(a.mostIn).toBe(180);
    expect(ask({ shape, joints: [[609.8, 610.2]] }).a.stepsAt).toEqual([]);
  });
  it("keeps the engineer's joints apart from its advice", () => {
    expect(ask().text).toMatch(/Advice only: nothing is laid for it/);
    expect(ask({ joints: [[599.8, 600.2]], settled: true }).text).toMatch(/Advice only: the joints stated stand/);
  });
});
