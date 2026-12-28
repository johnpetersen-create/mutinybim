/** @jest-environment node */
import { DEFAULT_SETTINGS, asElementId, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision, type Vec2 } from "@permitzip/bim-kernel";
import { CIVIL_PLANT_SPREAD_READ, LANDSCAPE_PART_TYPE_ID, SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM, landscapePartType, reviewPlantSpread, type PlantSpreadOptions, type PlantSpreadReview } from "../src";

const FT = 304.8;
const pt = (x: number, y: number): Vec2 => ({ x: x * FT, y: y * FT });

interface Plant { readonly id: string; readonly at: readonly [number, number]; readonly spread?: number; readonly quantity?: number; readonly level?: string; readonly hedge?: boolean }

function site(plants: readonly Plant[], parcels: Readonly<Record<string, readonly Vec2[]>> = {}): ModelState {
  const cmds: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 },
    ...Object.entries(parcels).map(([zoneId, outline]): Command => ({ type: "create_zone", zoneId, name: zoneId, purpose: SITE_LAYOUT_CLASS.parcel, outline: { levelId: "L1", outline: [...outline] } })),
    ...plants.flatMap((p): Command[] => {
      const key = p.hedge ? "clippedHedge" : "royalPalm";
      const values = { ...(p.spread !== undefined ? { [SITE_LAYOUT_PARAM.plantSpreadFt]: p.spread } : {}), ...(p.quantity !== undefined ? { [SITE_LAYOUT_PARAM.plantQuantity]: p.quantity } : {}) };
      return [
        { type: "place_part", partId: p.id, typeId: LANDSCAPE_PART_TYPE_ID[key], partType: landscapePartType(key), levelId: p.level ?? "L1", position: pt(...p.at), mark: p.id.toUpperCase() },
        { type: "set_element_class", elementIds: [p.id], classId: SITE_LAYOUT_CLASS.plant },
        ...(Object.keys(values).length > 0 ? [{ type: "set_element_values", elementIds: [p.id], values } as Command] : []),
      ];
    }),
  ];
  return withUpgradePolicy(() => true, () => cmds.reduce<ModelState>((m, cmd) => {
    const r = executeCommand(m, cmd);
    if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
    return r.model;
  }, { modelId: "plants", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }));
}

function review(model: ModelState, options?: PlantSpreadOptions): PlantSpreadReview {
  const r = reviewPlantSpread(model, options);
  if ("refused" in r) throw new Error(r.refused);
  return r;
}
const LOT = [pt(0, 0), pt(100, 0), pt(100, 100), pt(0, 100)];

describe("plant spread", () => {
  it("tells overlapping, touching and separate spreads apart by radii and centre distance", () => {
    // Radii 10, 10, 5 and 5 ft along one line: 15 apart, 15 apart, 11 apart.
    const r = review(site([{ id: "a", at: [0, 0], spread: 20 }, { id: "b", at: [15, 0], spread: 20 }, { id: "c", at: [30, 0], spread: 10 }, { id: "d", at: [41, 0], spread: 10 }]));
    expect(r.overlaps).toEqual([{ a: "a", b: "b", centresMm: 4572, radiiMm: 6096, overlapMm: 1524 }]);
    expect(r.touching.map((p) => [p.a, p.b])).toEqual([["b", "c"]]);
    expect(r.assessed).toHaveLength(4);
  });

  it("finds a small plant wholly under a large one, whatever stands between them from west to east", () => {
    const r = review(site([{ id: "big", at: [0, 0], spread: 60 }, { id: "mid", at: [-5, 80], spread: 4 }, { id: "small", at: [20, 0], spread: 2 }]));
    expect(r.overlaps.map((p) => [p.a, p.b, Math.round(p.overlapMm / FT)])).toEqual([["big", "small", 11]]);
  });

  it("finds a north-south row across millimetre rounding and checks each selected plant only once", () => {
    const model = site([
      { id: "oak", at: [0, 0], spread: 30 }, { id: "small", at: [0, 4], spread: 4 },
      { id: "next", at: [0, 20 + 2 / FT], spread: 10 }, { id: "far", at: [0, 90], spread: 30 },
    ]);
    const ids = ["oak", "next", "small", "far", "next"];
    const r = review(model, { plantIds: ids });
    expect(r.plants).toBe(4);
    expect(r.overlaps.map((p) => [p.a, p.b])).toEqual([["oak", "small"]]);
    expect(r.touching.map((p) => [p.a, p.b, p.overlapMm])).toEqual([["next", "oak", -2]]);
  });

  it("lists what it can't assess with the reason, and compares it with nothing", () => {
    const model = site([
      { id: "ok", at: [0, 0], spread: 20 }, { id: "none", at: [1, 0] }, { id: "zero", at: [2, 0], spread: 0 },
      { id: "mass", at: [3, 0], spread: 3, quantity: 6 }, { id: "hedge", at: [4, 0], spread: 6, hedge: true }, { id: "one", at: [50, 0], spread: 3, quantity: 1 },
    ]);
    const r = review(model);
    expect(r.unassessed.map((p) => [p.plantId, p.mark, p.reason])).toEqual([["none", "NONE", "no_spread"], ["zero", "ZERO", "bad_spread"], ["mass", "MASS", "several_plants"], ["hedge", "HEDGE", "not_round"]]);
    expect(r.assessed.map((p) => p.plantId)).toEqual(["ok", "one"]);
    expect(r.overlaps).toEqual([]);
    const ok = model.elements["ok"];
    if (ok?.kind !== "part") throw new Error("no plant");
    const demolished = { ...model, elements: { ...model.elements, ok: { ...ok, phaseDemolished: "later" } } };
    expect(review(demolished).unassessed[0]).toMatchObject({ plantId: "ok", reason: "demolished" });
  });

  it("measures a spread past the parcel line, at a corner past two, and one that reaches in from outside", () => {
    const r = review(site([{ id: "in", at: [50, 50], spread: 20 }, { id: "meets", at: [10, 50], spread: 20 }, { id: "side", at: [95, 50], spread: 20 }, { id: "corner", at: [96, 97], spread: 20 }, { id: "out", at: [50, -6], spread: 20 }, { id: "far", at: [50, -60], spread: 20 }], { lot: LOT }));
    expect(r.boundary).toMatchObject({ status: "checked", parcelIds: ["lot"] });
    expect(r.boundary.crossings.map((c) => [c.plantId, c.standsInside, Math.round(c.beyondMm / FT), c.sides])).toEqual([["corner", true, 7, [2, 3]], ["side", true, 5, [2]], ["out", false, 4, [1]]]);
  });

  it("says when there is no parcel, and compares plants only within a level", () => {
    const r = review(site([{ id: "a", at: [0, 0], spread: 20 }, { id: "roof", at: [1, 0], spread: 20, level: "L2" }]));
    expect(r.boundary).toEqual({ status: "no_parcel", parcelIds: [], crossings: [] });
    expect(r.overlaps).toEqual([]);
  });

  it("looks only at the plants and parcels named, and refuses an id that is neither", () => {
    const model = site([{ id: "a", at: [0, 0], spread: 20 }, { id: "b", at: [1, 0], spread: 20 }, { id: "c", at: [2, 0], spread: 20 }], { lot: LOT, lot2: LOT.map((p) => ({ x: p.x + 500 * FT, y: p.y })) });
    expect(review(model, { plantIds: ["a", "c"], parcelIds: ["lot2"] })).toMatchObject({ plants: 2, overlaps: [{ a: "a", b: "c" }], boundary: { parcelIds: ["lot2"], crossings: [] } });
    expect(reviewPlantSpread(model, { plantIds: ["lot"] })).toEqual({ refused: expect.stringMatching(/isn't a plant/) });
    expect(reviewPlantSpread(model, { parcelIds: ["a"] })).toEqual({ refused: expect.stringMatching(/isn't a parcel/) });
  });

  it("refuses a bad input, and a read that didn't take in every plant and parcel", () => {
    const model = site([{ id: "a", at: [0, 0], spread: 20 }]);
    const all = { complete: true, holdsAll: () => true };
    expect(CIVIL_PLANT_SPREAD_READ.run(model, {}, all)).toMatchObject({ plants: 1 });
    expect(CIVIL_PLANT_SPREAD_READ.run(model, { plants: ["a"] }, all)).toHaveProperty("refused");
    expect(CIVIL_PLANT_SPREAD_READ.run(model, {}, { complete: false, holdsAll: (kind: string) => kind === "part" })).toEqual({ refused: expect.stringMatching(/every plant and parcel/) });
  });
});

describe("bounded plant spread reports", () => {
  const base = site([{ id: "tree", at: [0, 0], spread: 10 }], { lot: [pt(0, 0), pt(100, 0), pt(100, 1500), pt(0, 1500)] });
  function grove(count: number, at: (i: number) => Vec2): ModelState {
    const tree = base.elements["tree"];
    if (tree?.kind !== "part") throw new Error("no tree");
    return { ...base, elements: Object.fromEntries(Array.from({ length: count }, (_, i) => {
      const id = asElementId(`tree-${i}`);
      return [id, { ...tree, id, position: at(i) }];
    })) };
  }

  it("refuses the first excess pair including touching plants, without claiming totals", () => {
    // 100 coincident plants give 4,950 overlaps. Each isolated touching pair adds one.
    const at = (i: number) => pt(i < 100 ? 0 : 100 + Math.floor(i / 2) * 30 + (i % 2) * 10, 0);
    const exact = review(grove(200, at));
    expect(exact.overlaps).toHaveLength(4950);
    expect(exact.touching).toHaveLength(50);
    expect(reviewPlantSpread(grove(202, at))).toEqual({ refused: expect.stringMatching(/5000.*plantIds/) });
  });

  it("checks a full sparse row and bounds unfiltered reads", () => {
    const at = (i: number) => pt(0, i * 12);
    expect(review(grove(5000, at))).toMatchObject({ plants: 5000, overlaps: [], touching: [] });
    const large = grove(5001, at);
    expect(reviewPlantSpread(large)).toEqual({ refused: expect.stringMatching(/5000.*plantIds/) });
    expect(review(large, { plantIds: ["tree-1", "tree-2"] }).plants).toBe(2);
  });

  it("bounds parcel crossings before allocating all plant and parcel combinations", () => {
    const lot = base.elements["lot"];
    if (lot?.kind !== "zone") throw new Error("no lot");
    const row = grove(100, (i) => pt(1, 1 + i * 12));
    const lots = Object.fromEntries(Array.from({ length: 51 }, (_, i) => {
      const id = asElementId(`lot-${i}`);
      return [id, { ...lot, id }];
    }));
    const model = { ...row, elements: { ...row.elements, ...lots } };
    expect(reviewPlantSpread(model)).toEqual({ refused: expect.stringMatching(/5000.*parcelIds/) });
    expect(review(model, { parcelIds: ["lot-1"] }).boundary.crossings).toHaveLength(100);
  });
});
