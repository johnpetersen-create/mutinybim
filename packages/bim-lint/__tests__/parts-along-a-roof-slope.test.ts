// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A part that lies along a roof's slope, in the roof's thickness, doesn't come through the roof. The check read the
 * part's lowest point against the roof at the part's middle, so a valley flashing was a hard clash with both roofs it
 * weathers. What does go below a roof's underside is still one, on one slope and where two roofs meet.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withUpgradePolicy, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { config, engineFor, Model } from "./fixtures";

installFirstPartyAddOns();

type Point = readonly [number, number, number];
type Geometry = PartTypeDefinition["geometry"];

const SIDE = 6000;
const RISE = 0.5;
const THICK = 200;
/** The two roofs meet on the line x = y. Along it, the underside is this far above the level at `x`. */
const under = (x: number) => x * RISE;

/** `valley`: both roofs rise away from the line they meet on. `ridge`: both fall away from it. `slope`: one roof, rising along x = y. */
const PLACES = ["slope", "valley", "ridge"] as const;
type Place = (typeof PLACES)[number];

function roofed(place: Place | "eave"): Model {
  const m = new Model();
  const roof = (id: string, outline: readonly (readonly [number, number])[], toward: number, rise = RISE) => withUpgradePolicy(() => true, () => m.ok({
    type: "create_element", kind: "architecture.roof", elementId: id, levelId: "lvl-roof",
    placement: { kind: "area", outline: outline.map(([x, y]) => ({ x, y })) }, size: { thicknessMm: THICK },
    values: { "architecture.roof_form": "shed", "architecture.slope_rise": rise, "architecture.slope_direction_deg": toward },
  }));
  const upper = [[0, 0], [SIDE, SIDE], [0, SIDE]] as const, lower = [[0, 0], [SIDE, 0], [SIDE, SIDE]] as const;
  if (place === "slope") roof("a", [[0, 0], [SIDE, 0], [SIDE, SIDE], [0, SIDE]], 45, RISE / Math.SQRT2);
  else if (place === "eave") roof("a", [[0, 0], [SIDE, 0], [SIDE, SIDE], [0, SIDE]], 90);
  else {
    roof("a", upper, place === "valley" ? 90 : 0);
    roof("b", lower, place === "valley" ? 0 : 90);
  }
  return m;
}

/** A part at x = y = `at`, its own zero `above` the roof's underside there. */
function clashes(m: Model, geometry: Geometry, at: number, above: number, category: PartTypeDefinition["category"] = "generic"): readonly string[] {
  m.ok({
    type: "place_part", partId: "part", typeId: "test:part", levelId: "lvl-roof", position: { x: at, y: at }, offsetMm: under(at) + above, mark: "P-1",
    partType: {
      familyName: "Part", typeName: "Test", category, typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry,
      symbol: [{ kind: "rect", center: [0, 0], size: [100, 100] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
    },
  } as Command);
  return engineFor(m.head).check({ config: config({ ruleset: "issue" }), onlyRules: ["clash-hard", "clash-soft"] })
    .map((f) => `${f.rule} ${f.elementIds.filter((id) => id !== "part").join()}`).sort();
}
const hardWith = (place: Place) => (place === "slope" ? ["clash-hard a"] : ["clash-hard a", "clash-hard b"]);

/** Which way a line up the slope along x = y runs, `drop` of extra fall for each mm of plan. */
const along = (drop = 0): Point => [1, 1, RISE + drop * Math.SQRT2];
/** How far the roofs rise or fall square to that line, for each mm out from it. */
const CROSS = { slope: 0, valley: 1, ridge: -1 };

/** A sheet bent to lie on both roofs, 600 mm wide: two wings, up the slope for 5 m. */
function bentSheet(place: Place, gauge = 1): Geometry {
  const lean = (CROSS[place] * RISE * Math.cos(Math.atan(RISE / Math.SQRT2))) / Math.SQRT2;
  return ([-300, 300] as const).map((out) => ({
    kind: "oriented_extrusion" as const, axis: [...along()] as [number, number, number], z: 0, height: 5000,
    profile: out < 0 ? [[out, -out * lean], [0, 0], [0, gauge], [out, -out * lean + gauge]] : [[0, 0], [out, out * lean], [out, out * lean + gauge], [0, gauge]],
  }));
}
const rod = (axis: Point, height: number, half = 40): Geometry => [{
  kind: "oriented_extrusion", axis: [...axis] as [number, number, number], z: 0, height, profile: [[-half, -half], [half, -half], [half, half], [-half, half]],
}];

describe.each(PLACES)("a part along a roof (%s)", (place) => {
  it.each([5, 100, 190])("clears a bent sheet that lies %d mm up in the roof's thickness", (above) => {
    expect(clashes(roofed(place), bentSheet(place), 500, above)).toEqual([]);
  });

  it("still reports an exhaust fan that starts under the slope", () => {
    expect(clashes(roofed(place), [{ kind: "box", center: [0, 0, 450], size: [600, 600, 900] }], 3000, -400, "mechanical_equipment")).toEqual(hardWith(place));
  });

  it("still reports a pipe riser through it, drawn as a part or as a run", () => {
    expect(clashes(roofed(place), [{ kind: "cylinder", center: [0, 0, 750], radius: 50, height: 1500, axis: "z" }], 3000, -700)).toEqual(hardWith(place));
    const m = roofed(place);
    m.ok({
      type: "route_run", idPrefix: "vent", levelId: "lvl-roof", domain: "pipe", size: { shape: "pipe", nominalMm: 76.2, material: "copper" }, system: { id: "v", kind: "vent", name: "Vent" },
      elevationMm: under(3000) - 700, points: [{ x: 3000, y: 3000 }, { x: 3000, y: 3000, elevationMm: under(3000) + 900 }],
    } as Command);
    expect(engineFor(m.head).check({ config: config({ ruleset: "issue" }), onlyRules: ["clash-hard"] })).toHaveLength(hardWith(place).length);
  });

  it("still reports a pipe that runs in the roof and dips out of its underside at one end only", () => {
    // Its low end is at the bottom: it falls 200 mm more than the roof over 4 m, from inside the thickness to under it.
    const falls = (belowAtEnd: number) => clashes(roofed(place), rod(along(0.05), 4000), 1000, 40 / Math.cos(Math.atan(RISE)) - belowAtEnd);
    expect(falls(60)).toEqual(hardWith(place));
    expect(falls(-40)).toEqual([]);
  });

  it("reports a dip however narrow, once it is past the tolerance", () => {
    const tab = (drop: number): Geometry => [...bentSheet(place), { kind: "box", center: [1501.5, 1501.5, under(1501.5) - drop / 2], size: [3, 3, drop] }];
    expect(clashes(roofed(place), tab(130), 500, 100)).toEqual(hardWith(place));
    expect(clashes(roofed(place), tab(105), 500, 100)).toEqual([]);
  });
});

describe("where a roof ends", () => {
  it("clears an eave flashing that hangs past the roof's edge, and reports one that reaches under it", () => {
    // The eave is at y = 0: there the roof is 200 mm thick from the level up.
    const flashing = (legAt: number): Geometry => [
      { kind: "box", center: [1500, 60, 219.5], size: [3000, 122, 1] },
      { kind: "box", center: [1500, legAt, 10], size: [3000, 1, 420] },
    ];
    expect(clashes(roofed("eave"), flashing(-0.6), 0, 0)).toEqual([]);
    expect(clashes(roofed("eave"), flashing(60), 0, 0)).toEqual(["clash-hard a"]);
  });

  it("reports what passes down through an opening too small for it", () => {
    const m = roofed("slope");
    withUpgradePolicy(() => true, () => m.ok({ type: "set_element_placement", elementId: "a", placement: { kind: "area", levelId: "lvl-roof", offsetMm: 0, vertical: "bottom", outline: [{ x: 0, y: 0 }, { x: SIDE, y: 0 }, { x: SIDE, y: SIDE }, { x: 0, y: SIDE }], holes: [[{ x: 2800, y: 2800 }, { x: 3200, y: 2800 }, { x: 3200, y: 3200 }, { x: 2800, y: 3200 }]] } } as Command));
    // Its collar meets the roof beside the opening, and only its throat goes under.
    const hood: Geometry = [{ kind: "box", center: [0, 0, 150], size: [600, 600, 20] }, { kind: "box", center: [0, 0, 0], size: [200, 200, 1200] }];
    expect(clashes(m, hood, 3000, 0)).toEqual(["clash-hard a"]);
  });
});

test("a high-side support cuts through the slope even when the whole part's center is above it", () => {
  // The roof top at the middle is 200 mm above datum and 700 mm under the uphill leg.
  const support = (foot: number): Geometry => [
    { kind: "box", center: [0, 0, 1000], size: [200, 2200, 100] },
    { kind: "box", center: [0, 1000, (foot + 950) / 2], size: [200, 200, 950 - foot] },
  ];
  // Even if its foot sits exactly at the datum under the crossbar center, it is offset uphill.
  expect(clashes(roofed("eave"), support(0), 3000, 0)).toEqual(["clash-hard a"]);
  expect(clashes(roofed("eave"), support(250), 3000, 0)).toEqual(["clash-hard a"]);
  expect(clashes(roofed("eave"), support(590), 3000, 0)).toEqual([]);
});

test("a downhill post can pierce both faces below the center elevation, but a hanger stays clear", () => {
  const post = (top: number): Geometry => [
    { kind: "box", center: [0, 0, -1000], size: [200, 2200, 100] },
    { kind: "box", center: [0, -1000, (top - 950) / 2], size: [200, 200, top + 950] },
  ];
  expect(clashes(roofed("eave"), post(-200), 3000, 0)).toEqual(["clash-hard a"]);
  expect(clashes(roofed("eave"), post(-410), 3000, 0)).toEqual([]);
});

test("a flat curb or a unit's legs seated in a slope stand on it, though their uphill side is under its underside", () => {
  // The roof is 200 mm thick and rises 500 mm from the part's middle to its uphill side.
  const curb: Geometry = ([[0, -1000, 2200, 200], [0, 1000, 2200, 200], [-1000, 0, 200, 1800], [1000, 0, 200, 1800]] as const)
    .map(([x, y, w, d]) => ({ kind: "box", center: [x, y, 400], size: [w, d, 800] }));
  const legs: Geometry = ([[-1000, -1000], [1000, -1000], [1000, 1000], [-1000, 1000]] as const).map(([x, y]) => ({ kind: "box", center: [x, y, 400], size: [100, 100, 800] }));
  // A unit wider than the curb or legs under it, and a sign on a post with a wide base plate.
  const unit: Geometry = [{ kind: "box", center: [0, 0, 1200], size: [2800, 2800, 800] }];
  const sign: Geometry = [
    { kind: "box", center: [0, 0, 6], size: [1000, 1000, 12] },
    { kind: "box", center: [0, 0, 606], size: [600, 600, 1188] },
    { kind: "box", center: [0, 0, 1250], size: [1500, 1500, 100] },
  ];
  for (const part of [curb, legs, [...curb, ...unit], [...legs, ...unit], sign]) {
    // At the roof's underside (its level's datum), in its thickness, on its deck, and coming up through it.
    for (const above of [0, 100, 200, 215]) expect(clashes(roofed("eave"), part, 3000, above)).toEqual([]);
    expect(clashes(roofed("eave"), part, 3000, -300)).toEqual(["clash-hard a"]);
  }
  // A leg that starts at a height of its own is read where it is.
  const uphill = (foot: number): Geometry => [...legs.slice(0, 2), { kind: "box", center: [0, 1000, (foot + 1800) / 2], size: [100, 100, 1800 - foot] }];
  expect(clashes(roofed("eave"), uphill(200), 3000, -500)).toEqual(["clash-hard a"]);
  expect(clashes(roofed("eave"), uphill(990), 3000, -500)).toEqual([]);
});
