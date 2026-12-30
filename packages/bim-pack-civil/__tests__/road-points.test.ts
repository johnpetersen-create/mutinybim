/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** #221: points beside a road by station and offset. Expected figures are worked by hand. */
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { bindModelPacks, WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-pack";
import { CIVIL_ROAD_POINTS_READ, roadPoints, type RoadPoints, type RoadPointsInput } from "../src";
import { CIVIL_SET, commit } from "./fixtures/synthetic-site";

const M = 1000;
const LANE = { use: "lane", widthMm: 3500, fallPct: 2, depthMm: 200, materialId: "civil.asphalt_paving" };
const CURB = { use: "curb", widthMm: 150, stepMm: 150, depthMm: 450, materialId: "civil.concrete_sidewalk" };
const WALK = { use: "sidewalk", widthMm: 1850, fallPct: -2, depthMm: 100, materialId: "civil.concrete_sidewalk" };
const line = (id: string, points: readonly (readonly [number, number])[], rise = 0) => ({
  type: "civil.create_alignment", id, name: id, levelId: "lvl", points: points.map(([x, y]) => ({ x: x * M, y: y * M })),
  profile: [{ stationMm: 0, elevationMm: 0 }, { stationMm: 100 * M, elevationMm: rise * M }],
});
const road = (roadId: string, alignmentId: string) => ({ type: "civil.layout_road", roadId, name: roadId.toUpperCase(), alignmentId, left: [LANE, CURB, WALK], right: [LANE, CURB, WALK] });
const LEVEL = { type: "create_level", levelId: "lvl", name: "Site", elevationMm: 10 * M };
/** 100 m east, rising 2 m, with a side road coming in from the south at 50 m. */
const MAIN = [LEVEL, line("main", [[0, 0], [100, 0]], 2), road("m", "main")];
const TEE = [
  { type: "civil.create_alignment", id: "side", name: "side", levelId: "lvl", points: [{ x: 50 * M, y: -40 * M }, { x: 50 * M, y: 0 }], profile: [{ stationMm: 0, elevationMm: M }, { stationMm: 40 * M, elevationMm: M }] },
  road("s", "side"), { type: "civil.layout_junction", junctionId: "j", name: "Tee", throughRoadId: "m", sideRoadId: "s", leftRadiusMm: 6 * M, rightRadiusMm: 6 * M },
];

function model(id: string, ...steps: readonly object[]): ModelState {
  bindModelPacks(id, CIVIL_SET);
  let m: ModelState = { modelId: id, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
  for (const step of steps) m = commit(m, step);
  return m;
}
const ask = (m: ModelState, input: RoadPointsInput) => withModelStatePacks(m, () => roadPoints(m, input));
const points = (m: ModelState, input: RoadPointsInput): RoadPoints["points"] => {
  const out = ask(m, input);
  if ("refused" in out) throw new Error(out.refused);
  return out.points;
};

describe("points beside a road", () => {
  const main = model("points-main", ...MAIN);

  it("gives the place, the way the road runs, and the strip and height there", () => {
    const [walk, lane, past] = points(main, { roadId: "m", at: [{ stationMm: 25 * M, offsetMm: 4575 }, { stationMm: 25 * M, offsetMm: -1750 }, { stationMm: 25 * M, offsetMm: 9 * M }] });
    // 10 m level, 0.5 m up the grade. The lane falls 0.07 m, the curb steps up 0.15, half the walk rises 0.0185.
    expect(walk).toMatchObject({ status: "on_strip", use: "sidewalk", x: 25 * M, y: 4575, headingDeg: 0 });
    expect(walk?.elevationMm).toBeCloseTo(10_598.5, 3);
    expect(lane).toMatchObject({ status: "on_strip", use: "lane", y: -1750 });
    expect(lane?.elevationMm).toBeCloseTo(10_465, 3);
    expect(past).toMatchObject({ status: "off_strips", x: 25 * M, y: 9 * M, stripId: null, elevationMm: null });
  });

  it("spaces points from end to end, and turns with the road", () => {
    expect(points(main, { roadId: "m", along: { offsetMm: 4575, everyMm: 30 * M } }).map((p) => p.stationMm)).toEqual([0, 30 * M, 60 * M, 90 * M]);
    expect(points(main, { roadId: "m", along: { offsetMm: 4575, everyMm: 25 * M } })).toHaveLength(5);
    expect(points(main, { roadId: "m", at: [{ stationMm: 101 * M, offsetMm: 0 }] })).toMatchObject([{ status: "off_road", x: null, headingDeg: null }]);
    const north = model("points-north", LEVEL, line("n", [[5, 0], [5, 100]]), road("n1", "n"));
    const [left] = points(north, { roadId: "n1", at: [{ stationMm: 10 * M, offsetMm: 2 * M }] });
    // Going north, left is west.
    expect([left?.x, left?.y, left?.headingDeg].map((v) => Math.round(v ?? NaN))).toEqual([3 * M, 10 * M, 90]);
  });

  it("stops at the requested station, even with fractional millimetres or a single point", () => {
    const stations = (everyMm: number, toMm: number) => points(main, { roadId: "m", along: { offsetMm: 0, everyMm, fromMm: 0, toMm } }).map((p) => p.stationMm);
    expect(stations(0.5, 0)).toEqual([0]);
    expect(stations(0.1, 0.3)).toEqual([0, 0.1, 0.2, 0.3]);
    expect(stations(1000, 2999.9)).toEqual([0, 1000, 2000]);
    expect(stations(1, 999)).toHaveLength(1000);
    expect(points(main, { roadId: "m", at: [{ stationMm: 100000.1, offsetMm: 0 }] })[0]?.status).toBe("off_road");
  });

  it.each([-1, 1])("uses the inner strip at a shared edge, on side %s", (side) => {
    const at = [3499.9, 3500, 3500.1, 3650, 3650.1, 5500, 5500.1].map((d) => ({ stationMm: 0, offsetMm: d * side }));
    expect(points(main, { roadId: "m", at }).map((p) => p.use)).toEqual(["lane", "lane", "curb", "curb", "sidewalk", "sidewalk", null]);
  });

  it("uses the local tangent and radius on a quarter circle", () => {
    const arc = { ...line("arc", []), points: [{ x: 0, y: 0 }, { x: 100 * M, y: 0, radiusMm: 30 * M }, { x: 100 * M, y: 100 * M }] };
    const m = model("points-arc", LEVEL, arc, road("bend", "arc"));
    const [p] = points(m, { roadId: "bend", at: [{ stationMm: (70 + 30 * Math.PI / 4) * M, offsetMm: 2 * M }] });
    expect(p?.headingDeg).toBeCloseTo(45, 6);
    expect(p?.x).toBeCloseTo((70 + 28 / Math.SQRT2) * M, 4);
    expect(p?.y).toBeCloseTo((30 - 28 / Math.SQRT2) * M, 4);
  });

  it("says where a junction has opened the strip, on its side of the road only", () => {
    const tee = TEE.reduce<ModelState>((m, step) => commit(m, step), main);
    const at = (offsetMm: number) => points(tee, { roadId: "m", at: [40, 41.5, 50, 58.5, 60].map((s) => ({ stationMm: s * M, offsetMm })) }).map((p) => p.status);
    // The corners start 9 m either side of the side road's centreline.
    expect(at(-4575)).toEqual(["on_strip", "in_junction", "in_junction", "in_junction", "on_strip"]);
    expect(at(4575)).toEqual(Array(5).fill("on_strip"));
    expect(points(tee, { roadId: "m", at: [{ stationMm: 50 * M, offsetMm: -4575 }] })).toMatchObject([{ use: "sidewalk", elevationMm: null, x: 50 * M }]);
    // Taking the junction away gives the strip back.
    expect(points(main, { roadId: "m", at: [{ stationMm: 50 * M, offsetMm: -4575 }] })[0]?.status).toBe("on_strip");
  });

  it("follows an edited centreline", () => {
    const moved = commit(main, { type: "move_elements", ids: ["main"], delta: { x: 0, y: 5 * M } });
    expect(points(moved, { roadId: "m", at: [{ stationMm: 25 * M, offsetMm: 4575 }] })[0]).toMatchObject({ y: 9575 });
  });

  it("refuses a road that isn't there, too many points, and a read of half the model", () => {
    expect(ask(main, { roadId: "x", at: [{ stationMm: 0, offsetMm: 0 }] })).toEqual({ refused: "There's no road x in this model." });
    expect(ask(main, { roadId: "m", along: { offsetMm: 0, everyMm: 10 } })).toEqual({ refused: "That's 10001 points. Ask for 1000 or fewer." });
    expect(ask(main, { roadId: "m", along: { offsetMm: 0, everyMm: 10, fromMm: 5, toMm: 1 } })).toEqual({ refused: "The last station comes before the first." });
    expect(ask(main, { roadId: "m", at: Array(1001).fill({ stationMm: 0, offsetMm: 0 }) })).toHaveProperty("refused");
    expect(ask(main, { roadId: "m", along: { everyMm: -1, offsetMm: 0 } })).toHaveProperty("refused");
    const read = (input: unknown, scope: unknown = WHOLE_MODEL_READ_SCOPE) => withModelStatePacks(main, () => CIVIL_ROAD_POINTS_READ.run(main, input, scope as never));
    expect(read({ roadId: "m", along: { offsetMm: 0, everyMm: 0 } })).toEqual({ refused: expect.stringMatching(/a spacing above zero/) });
    expect(read({ roadId: "m", at: [{ stationMm: 0, offsetMm: 0 }] })).toMatchObject({ roadId: "m" });
    expect(read({ roadId: "m", at: [{ stationMm: 0, offsetMm: 0 }] }, { complete: false, holdsAll: (k: string) => k !== "civil.road_junction" })).toEqual({ refused: expect.stringMatching(/^To place points beside a road, include .*junction/) });
  });
});
