/**
 * @jest-environment node
 *
 * A sloped ceiling draws as the kernel's one plane, its thickness plumb, as
 * plans, sections and the mesh export have it. The old drawing laid it flat at
 * its stated height, so a vaulted ceiling came out through the roof over it.
 */
import { asCeiling, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision, type Vec2 } from "@permitzip/bim-kernel";
import { solidsTopMm } from "../src/live-view";
import { DEFAULT_ELEVATIONS, elementSolids } from "../src/native-geometry";

const LEVEL = 3000;
const HEIGHT = 2400;
const THICK = 20;
const HOLE = [{ x: 2000, y: 1000 }, { x: 3000, y: 1000 }, { x: 3000, y: 2000 }, { x: 2000, y: 2000 }];
const OUTLINE = [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 4000 }, { x: 0, y: 4000 }];

function model(ceiling: Record<string, unknown>): ModelState {
  let m: ModelState = { modelId: "vault-3d", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands = [
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: LEVEL },
    { type: "create_ceiling", ceilings: [{ ceilingId: "c", levelId: "L2", heightMm: HEIGHT, outline: OUTLINE, ...ceiling }] },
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

/** Heights drawn at a plan corner, mm above project zero, lowest first. */
function heightsAt(m: ModelState, p: Vec2): number[] {
  const out = new Set<number>();
  for (const s of elementSolids(m.elements["c"]!, DEFAULT_ELEVATIONS, m)) {
    const v = s.mesh!.positions;
    for (let i = 0; i < v.length; i += 3) {
      const x = (s.center[0] + v[i]!) * 1000;
      const y = -(s.center[2] + v[i + 2]!) * 1000;
      if (Math.hypot(x - p.x, y - p.y) < 0.5) out.add(Math.round((s.center[1] + v[i + 1]!) * 1000));
    }
  }
  return [...out].sort((a, b) => a - b);
}

describe("a sloped ceiling in 3D", () => {
  // Rises 3 in 12 to the north; the stated height is at the middle of the north edge, so it falls toward the south.
  const vault = { form: "sloped", slope: { directionDeg: 90, pitch: 0.25 }, reference: { x: 4000, y: 4000 }, holes: [HOLE] };

  it("falls from its reference by its pitch, its thickness plumb", () => {
    const m = model(vault);
    const high = LEVEL + HEIGHT;
    const low = high - 4000 * 0.25;
    expect(heightsAt(m, OUTLINE[0]!)).toEqual([low, low + THICK]);
    expect(heightsAt(m, OUTLINE[1]!)).toEqual([low, low + THICK]);
    expect(heightsAt(m, OUTLINE[2]!)).toEqual([high, high + THICK]);
    expect(heightsAt(m, OUTLINE[3]!)).toEqual([high, high + THICK]);
  });

  it("slopes the edges of a hole with the board", () => {
    const m = model(vault);
    const at = (y: number) => LEVEL + HEIGHT - (4000 - y) * 0.25;
    expect(heightsAt(m, HOLE[0]!)).toEqual([at(1000), at(1000) + THICK]);
    expect(heightsAt(m, HOLE[2]!)).toEqual([at(2000), at(2000) + THICK]);
  });

  it("states bounds that hold the whole slope, so zoom to fit and the section box do too", () => {
    const m = model(vault);
    const [s] = elementSolids(m.elements["c"]!, DEFAULT_ELEVATIONS, m);
    expect(s!.size[1] * 1000).toBeCloseTo(1000 + THICK, 3);
    expect(solidsTopMm([s!])).toBeCloseTo(LEVEL + HEIGHT + THICK, 3);
  });

  it("slopes a tilted cloud from its first corner when it names no reference", () => {
    const m = model({ form: "cloud", slope: { directionDeg: 0, pitch: 0.1 } });
    expect(heightsAt(m, OUTLINE[0]!)).toEqual([LEVEL + HEIGHT, LEVEL + HEIGHT + THICK]);
    expect(heightsAt(m, OUTLINE[1]!)).toEqual([LEVEL + HEIGHT + 800, LEVEL + HEIGHT + 800 + THICK]);
  });

  function beneathRoof(form: "shed" | "gable", offset = 2625, rise = 0.25): ModelState {
    const m = model({ form: "soffit" });
    const roof = {
      type: "create_element", elementId: "roof", kind: "architecture.roof", levelId: "L2",
      placement: { kind: "area", outline: [{ x: -500, y: -500 }, { x: 8500, y: -500 }, { x: 8500, y: 4500 }, { x: -500, y: 4500 }] },
      values: { "architecture.roof_form": form, "architecture.base_offset_mm": offset, "architecture.slope_rise": rise, "architecture.slope_direction_deg": 0 },
    } as const;
    const result = withUpgradePolicy(() => true, () => executeCommand(m, roof as unknown as Command));
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  }

  it("ends the vertical skirt at the roof underside across its full thickness", () => {
    const shed = beneathRoof("shed");
    for (const [x, y] of [[-37.5, -37.5], [37.5, 37.5], [7962.5, 37.5], [8037.5, -37.5]] as const) {
      expect(heightsAt(shed, { x, y })).toEqual([LEVEL + HEIGHT, Math.round(5750 + x / 4)]);
    }
  });

  it("fits a close pitched roof with less than 50 mm at the middle", () => {
    // 5425 + 0.004 * (x + 500) is 5443 at the middle. The board top is 5420.
    const shed = beneathRoof("shed", 2425, 0.004);
    expect(heightsAt(shed, { x: -37.5, y: -37.5 })).toEqual([5400, 5427]);
    expect(heightsAt(shed, { x: 8037.5, y: -37.5 })).toEqual([5400, 5459]);
  });

  it("splits the long edge at the ridge of a gable", () => {
    const gable = beneathRoof("gable");
    expect(heightsAt(gable, { x: 4000, y: -37.5 })).toEqual([LEVEL + HEIGHT, 6750]);
    for (const x of [-37.5, 8037.5]) {
      expect(heightsAt(gable, { x, y: -37.5 })).toEqual([LEVEL + HEIGHT, 5741]);
    }
  });

  it("starts a soffit's skirt at its board when a newer file slopes the soffit", () => {
    // Commands refuse a sloped soffit; readers slope any stored slope, so the skirt must follow the board.
    const flat = model({ form: "soffit" });
    const c = asCeiling(flat.elements["c"])!;
    const m: ModelState = { ...flat, elements: { ...flat.elements, c: { ...c, slope: { directionDeg: 90, pitch: 0.1 } } } };
    const [s] = elementSolids(m.elements["c"]!, DEFAULT_ELEVATIONS, m);
    // The north skirt's outer corners lie 37.5 mm past the edge, its underside at the board's plane there.
    const v = s!.mesh!.positions;
    let low = Infinity;
    for (let i = 0; i < v.length; i += 3) if (-(s!.center[2] + v[i + 2]!) * 1000 > 4030) low = Math.min(low, (s!.center[1] + v[i + 1]!) * 1000);
    expect(low).toBeCloseTo(LEVEL + HEIGHT + 4037.5 * 0.1, 1);
  });

  it("keeps a flat ceiling level (control)", () => {
    const m = model({ form: "flat", holes: [HOLE] });
    for (const p of [...OUTLINE, ...HOLE]) expect(heightsAt(m, p)).toEqual([LEVEL + HEIGHT, LEVEL + HEIGHT + THICK]);
  });
});
