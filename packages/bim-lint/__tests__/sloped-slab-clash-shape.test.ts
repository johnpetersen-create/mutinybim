/**
 * @jest-environment node
 *
 * A sloped floor's clash body (a parking ramp, #1208) is the kernel's one
 * plane with a plumb thickness: a duct just under its high end clashes,
 * the same duct under a flat slab at the level does not. The old body lay
 * flat at the level.
 */
import { DEFAULT_SETTINGS, executeCommand, slabTopAt, withUpgradePolicy, type Command, type ModelState, type Revision, type Slab } from "@permitzip/bim-kernel";
import { elementShape } from "../src";

const RAMP = 18000;
const RISE = RAMP * 0.05;

function slab(slope: boolean): { model: ModelState; slab: Slab } {
  let m: ModelState = { modelId: "ramp-clash", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    {
      type: "create_element", elementId: "top", levelId: "L1", kind: "slab", size: { thicknessMm: 75 }, baseOffsetMm: 75,
      placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: RAMP, y: 0 }, { x: RAMP, y: 7000 }, { x: 0, y: 7000 }], ...(slope ? { slope: { directionDeg: 0, rise: 0.05 } } : {}) },
    },
  ] as unknown as Command[];
  withUpgradePolicy(() => true, () => {
    for (const c of commands) {
      const r = executeCommand(m, c);
      if (!r.ok) throw new Error(r.error.message);
      m = r.model;
    }
  });
  return { model: m, slab: m.elements["top"] as Slab };
}

describe("a sloped floor's clash body", () => {
  it("follows the plane: its box spans the rise, each corner at its own height", () => {
    const { model, slab: s } = slab(true);
    const shape = elementShape(model.elements, s, () => null)!;
    expect(shape.box.min.z).toBeCloseTo(0, 6);
    expect(shape.box.max.z).toBeCloseTo(75 + RISE, 6);
    const pts = shape.pieces().flatMap((p) => p.points);
    const highTop = Math.max(...pts.filter((q) => q.x === RAMP).map((q) => q.z));
    const lowTop = Math.max(...pts.filter((q) => q.x === 0).map((q) => q.z));
    expect(highTop).toBeCloseTo(slabTopAt(s, { x: RAMP, y: 0 }), 6);
    expect(lowTop).toBeCloseTo(75, 6);
  });
  it("a flat floor raised off its level keeps one level body (control)", () => {
    const { model, slab: s } = slab(false);
    const shape = elementShape(model.elements, s, () => null)!;
    expect([shape.box.min.z, shape.box.max.z]).toEqual([0, 75]);
  });
});
