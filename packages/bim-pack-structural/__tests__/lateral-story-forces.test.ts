/**
 * @jest-environment node
 *
 * Story forces worked out from stated pressures, weights and coefficients, against hand sums on a 30 ft x 24 ft
 * house: floor at 10 ft, gable roof on plates at 20 ft, its ridge along x and 6 ft up. All values are synthetic.
 */
import { lateralSettingValues, readLateralSettings, storyForces, windFace, withStoryForces, type LateralLoads, type LateralSystemInput, type StoryDiaphragm, type StoryWall } from "../src";

const FT = 304.8;
const rect = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x: x! * FT, y: y! * FT }));
const floor: StoryDiaphragm = { id: "floor", kind: "floor", z: 10 * FT, shape: { outline: rect(0, 0, 30, 24), holes: [] } };
const roof: StoryDiaphragm = { id: "roof", kind: "roof", z: 20 * FT, shape: { outline: rect(0, 0, 30, 24), holes: [] }, topAt: (p) => 20 * FT + 6 * FT * (1 - Math.abs(p.y - 12 * FT) / (12 * FT)) };
const wind: LateralLoads = { wind: { x: { wallPsf: 16, roofPsf: 8 }, y: { wallPsf: 16, roofPsf: 8 }, source: "SYNTHETIC" } };
const seismic: LateralLoads = { seismic: { cs: 0.1, k: 1, floorPsf: 20, roofPsf: 15, source: "SYNTHETIC" } };
const run = (loads: LateralLoads, diaphragms: readonly StoryDiaphragm[] = [floor, roof], walls: readonly StoryWall[] = []) => storyForces({ loads, diaphragms, walls, baseZ: 0 });
const lb = (r: ReturnType<typeof run>, id: string, dir: "x" | "y") => r.forces.find((f) => f.diaphragm === id && f.direction === dir)?.lb ?? NaN;

describe("wind on the projected face", () => {
  it("gives each diaphragm half a story down and half up, and the roof its own height", () => {
    const r = run(wind);
    expect(lb(r, "floor", "y")).toBeCloseTo(30 * 10 * 16, 0);
    expect(lb(r, "roof", "y")).toBeCloseTo(30 * 5 * 16 + 30 * 6 * 8, 0);
    expect(lb(r, "floor", "x")).toBeCloseTo(24 * 10 * 16, 0);
    // The gable end is a triangle.
    expect(lb(r, "roof", "x")).toBeCloseTo(24 * 5 * 16 + 72 * 8, 0);
    expect(r.forces[0]?.how).toMatch(/16 psf on 240 sq ft of wall.*SYNTHETIC/);
  });

  it("measures an upper story over part of the floor only where it stands", () => {
    const half = { ...roof, shape: { outline: rect(0, 0, 15, 24), holes: [] }, topAt: () => 20 * FT };
    const f = windFace(floor, [floor, half], 0, "y");
    expect(f.wall / FT ** 2).toBeCloseTo(30 * 5 + 15 * 5, 0);
  });

  it("says so when the roof isn't listed", () => {
    expect(run(wind, [floor]).findings.map((f) => f.code)).toEqual(["loads-no-roof"]);
  });
});

describe("seismic by weight and height", () => {
  it("shares the base shear, and adds up to it", () => {
    const r = run(seismic);
    expect(lb(r, "floor", "x")).toBeCloseTo(1008, 0);
    expect(lb(r, "roof", "x")).toBeCloseTo(1512, 0);
    expect(lb(r, "floor", "x") + lb(r, "roof", "x")).toBeCloseTo(0.1 * (720 * 20 + 720 * 15), 3);
  });

  it.each([599, 600, 601])("assigns the wall to its own floor %d mm past a shared edge regardless of IDs", (mm) => {
    for (const [west, east] of [["a", "b"], ["b", "a"]] as const) {
      const pair = [{ ...floor, id: west }, { ...floor, id: east, shape: { outline: rect(30, 0, 60, 24), holes: [] } }];
      const wall = { id: "w", at: { x: 30 * FT + mm, y: 12 * FT }, baseZ: 0, topZ: floor.z, areaMm2: 300 * FT ** 2 };
      const loads = { seismic: { ...seismic.seismic!, wallPsf: 10 } };
      const result = run(loads, pair, [wall]);
      expect(lb(result, west, "x")).toBeCloseTo(1440, 3);
      expect(lb(result, east, "x")).toBeCloseTo(1590, 3);
      expect(result.findings.some((f) => f.code === "loads-ambiguous-carrier")).toBe(false);
      const shared = run(loads, pair, [{ ...wall, at: { ...wall.at, x: 30 * FT } }]);
      expect(shared.findings.some((f) => f.code === "loads-ambiguous-carrier")).toBe(true);
      expect(lb(shared, west, "x") + lb(shared, east, "x")).toBeCloseTo(3030, 3);
    }
  });

  it("assigns wall weight at a real diaphragm edge but not in a courtyard or a notch", () => {
    const wall: StoryWall = { id: "w", at: { x: 15 * FT, y: 12 * FT }, baseZ: 0, topZ: floor.z, areaMm2: 300 * FT ** 2 };
    const s = { seismic: { ...seismic.seismic!, wallPsf: 10 } };
    // Both plans remove 100 square feet around the wall centre.
    const courtyard = { ...floor.shape, holes: [rect(10, 7, 20, 17)] };
    const outline = [[0, 0], [30, 0], [30, 9], [10, 9], [10, 14], [30, 14], [30, 24], [0, 24]] as const;
    const notch = { outline: outline.map(([x, y]) => ({ x: x * FT, y: y * FT })), holes: [] };
    for (const shape of [courtyard, notch]) {
      const d = { ...floor, shape };
      expect(lb(run(s, [d], [wall]), "floor", "x")).toBeCloseTo(1240, 3);
      const near = { ...wall, at: { x: 10 * FT + 600, y: 12 * FT } };
      expect(lb(run(s, [d], [near]), "floor", "x")).toBeCloseTo(1390, 3);
    }
  });

  it("puts half a wall's weight at each end, and none of it anywhere else", () => {
    const wall: StoryWall = { id: "w", at: { x: 15 * FT, y: 0 }, baseZ: 0, topZ: 10 * FT, areaMm2: 300 * FT ** 2 };
    const s = { seismic: { ...seismic.seismic!, wallPsf: 10 } };
    const r = run(s, [floor, roof], [wall]);
    // The half at the ground goes into no diaphragm.
    expect(lb(r, "floor", "x") + lb(r, "roof", "x")).toBeCloseTo(0.1 * (25200 + 1500), 3);
    const away = run(s, [floor, roof], [{ ...wall, at: { x: 90 * FT, y: 0 } }]);
    expect(lb(away, "floor", "x") + lb(away, "roof", "x")).toBeCloseTo(2520, 3);
  });
});

describe("in a lateral system's settings", () => {
  const src = "SYNTHETIC";
  const system = (d: LateralSystemInput["diaphragms"][number]["forces"], loads: LateralLoads): LateralSystemInput => ({
    basis: { basis: "asd", source: src }, diaphragms: [{ id: "floor", distribution: "flexible", forces: d }],
    lines: [{ id: "A", direction: "x", supports: "floor", walls: [{ wall: "w", type: "T" }] }], wallTypes: { T: {} }, options: { loads },
  });
  it("refuses a force both stated and worked out", () => {
    expect(lateralSettingValues(system({ x: { wind: { lb: 1, source: src } } }, wind))).toEqual({ refused: expect.stringMatching(/one or the other/) });
    expect(lateralSettingValues(system({ y: { seismic: { lb: 1, source: src } } }, seismic))).toEqual({ refused: expect.stringMatching(/one or the other/) });
  });
  it("keeps the loads, and fills only what was not stated", () => {
    const v = lateralSettingValues(system({ y: { wind: { lb: 777, source: src } } }, { wind: { x: { wallPsf: 16, roofPsf: 8 }, source: src } }));
    if ("refused" in v) throw new Error(v.refused);
    const read = readLateralSettings({ kind: "component", id: "s", values: v.values } as never);
    expect(read.problems).toEqual([]);
    const d = withStoryForces(read.settings, run(read.settings.options.loads!, [floor]).forces).diaphragms[0]!;
    expect(d.forces.x?.wind?.lb).toBe(24 * 5 * 16);
    expect(d.forces.y).toEqual({ wind: { lb: 777, source: src } });
  });
});
