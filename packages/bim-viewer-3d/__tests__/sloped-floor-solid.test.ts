/**
 * @jest-environment node
 *
 * A sloped floor (a parking ramp, #1208) draws as the kernel's one plane: its
 * top rises from its low edge and its underside follows, so the body is as
 * thick everywhere. The old drawing laid it flat at its offset.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_ELEVATIONS, elementSolids } from "../src/native-geometry";

const RAMP = 18000;
const RISE = RAMP * 0.05;

function model(slope: boolean): ModelState {
  let m: ModelState = { modelId: "ramp-3d", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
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
  return m;
}

/** The lowest and highest scene-up coordinate of the slab's solids, in mm. */
function heights(m: ModelState): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of elementSolids(m.elements["top"]!, DEFAULT_ELEVATIONS, m)) {
    if (s.mesh) {
      for (let i = 1; i < s.mesh.positions.length; i += 3) {
        const y = (s.center[1] + s.mesh.positions[i]!) * 1000;
        lo = Math.min(lo, y);
        hi = Math.max(hi, y);
      }
    } else {
      lo = Math.min(lo, (s.center[1] - s.size[1] / 2) * 1000);
      hi = Math.max(hi, (s.center[1] + s.size[1] / 2) * 1000);
    }
  }
  return [Math.round(lo) + 0, Math.round(hi) + 0];
}

describe("a sloped floor in 3D", () => {
  it("rises from its low edge by the slope, its thickness plumb", () => {
    expect(heights(model(true))).toEqual([0, Math.round(75 + RISE)]);
  });
  it("a flat floor raised off its level stays a level slab (control)", () => {
    expect(heights(model(false))).toEqual([0, 75]);
  });
});
