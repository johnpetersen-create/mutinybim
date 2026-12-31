/** @jest-environment node */
import {
  CALC_POINT,
  contribute,
  definePack,
  installedFirstPartyPacks,
  LINT_RULE_POINT,
  PACK_READ_POINT,
  PackSet,
  packFieldRegistry,
  PARAMETER_SET_POINT,
  runPackCalc,
  runPackConformance,
  runPackLint,
} from "@permitzip/bim-pack";
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  type BimElement,
  type Component,
  type Level,
  type ModelState,
  type Opening,
  type ParamValue,
  type Room,
  type Wall,
} from "@permitzip/bim-kernel";
import {
  computeModelInteriorTakeoff,
  interiorIndexOf,
  INTERIOR_CALC_ID,
  INTERIOR_CALCS,
  INTERIOR_LINT,
  INTERIOR_PARAM,
  INTERIOR_PARAMETER_SETS,
  INTERIOR_READ_ID,
  INTERIOR_READS,
  INTERIOR_RULES,
} from "../src/interiors";

const FT = 304.8;
const IN = 25.4;

const testInteriorPack = definePack(
  {
    id: "residential",
    name: "Residential Building (Interiors Test)",
    version: "0.1.0",
    kernel: "^1.45.0",
    requires: [{ id: "architecture", range: "*" }],
    description: "Test wrapper pack bundling residential interiors slice for conformance and integration checks.",
  },
  [
    contribute(PARAMETER_SET_POINT, INTERIOR_PARAMETER_SETS),
    contribute(CALC_POINT, INTERIOR_CALCS),
    contribute(PACK_READ_POINT, INTERIOR_READS),
    contribute(LINT_RULE_POINT, INTERIOR_RULES),
  ],
);

const packSet = PackSet.create([...installedFirstPartyPacks(), testInteriorPack]);

const LEVEL_1: Level = {
  id: asElementId("lv1"),
  kind: "level",
  version: 1,
  authoredRev: {},
  name: "Level 1",
  elevationMm: 0,
};

function makeModel(elements: readonly BimElement[]): ModelState {
  const byId: Record<string, BimElement> = {};
  for (const el of elements) byId[el.id] = el;
  return {
    modelId: "res-interiors-test",
    revision: asRevision(1),
    elements: byId,
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function makeRoom(
  id: string,
  name: string,
  x0Ft: number,
  y0Ft: number,
  x1Ft: number,
  y1Ft: number,
  values: Readonly<Record<string, ParamValue>> = {},
): Room {
  const outline = [
    { x: x0Ft * FT, y: y0Ft * FT },
    { x: x1Ft * FT, y: y0Ft * FT },
    { x: x1Ft * FT, y: y1Ft * FT },
    { x: x0Ft * FT, y: y1Ft * FT },
  ];
  return {
    id: asElementId(id),
    kind: "room",
    classId: "arch.room",
    version: 1,
    authoredRev: {},
    number: id,
    name,
    outline,
    areaSqM: ((x1Ft - x0Ft) * (y1Ft - y0Ft) * FT * FT) / 1e6,
    placement: { kind: "area", levelId: LEVEL_1.id, outline, offsetMm: 0, vertical: "bottom" },
    values,
  };
}

function makeWall(
  id: string,
  x0Mm: number,
  y0Mm: number,
  x1Mm: number,
  y1Mm: number,
  heightMm = 8 * FT,
  thicknessMm = 150,
  values: Readonly<Record<string, ParamValue>> = {},
): Wall {
  return {
    id: asElementId(id),
    kind: "wall",
    classId: "arch.wall",
    version: 1,
    authoredRev: {},
    start: { x: x0Mm, y: y0Mm },
    end: { x: x1Mm, y: y1Mm },
    thickness: thicknessMm,
    height: heightMm,
    wallType: "Interior 2x4",
    placement: {
      kind: "line",
      levelId: LEVEL_1.id,
      start: { x: x0Mm, y: y0Mm },
      end: { x: x1Mm, y: y1Mm },
      startOffsetMm: 0,
      endOffsetMm: 0,
      lateral: "center",
      vertical: "bottom",
    },
    values,
  };
}

function makeOpening(
  id: string,
  hostId: string,
  openingType: "door" | "window",
  offsetMm: number,
  widthMm: number,
  heightMm: number,
  sillMm = 0,
): Opening {
  return {
    id: asElementId(id),
    kind: "opening",
    classId: openingType === "door" ? "arch.door" : "arch.window",
    version: 1,
    authoredRev: {},
    openingType,
    mark: id,
    hostId: asElementId(hostId),
    offset: offsetMm,
    width: widthMm,
    height: heightMm,
    position: { x: offsetMm, y: 0 },
    values: { "opening.sill_mm": sillMm },
  };
}

function makeComponent(
  id: string,
  category: "casework" | "furniture",
  centerXMm: number,
  centerYMm: number,
  widthMm: number,
  depthMm: number,
  rotationDeg = 0,
  values: Readonly<Record<string, ParamValue>> = {},
  heightMm = 900,
): Component {
  return {
    id: asElementId(id),
    kind: "component",
    classId: "arch.component",
    version: 1,
    authoredRev: {},
    category,
    typeName: id,
    position: { x: centerXMm, y: centerYMm },
    size: { x: widthMm, y: depthMm },
    rotationDeg,
    height: heightMm,
    placement: { kind: "point", levelId: LEVEL_1.id, position: { x: centerXMm, y: centerYMm }, offsetMm: 0, rotationDeg },
    values,
  };
}

describe("bim-pack-residential interiors slice", () => {
  it("passes runPackConformance 100% and registers all interior parameters", () => {
    const conformance = runPackConformance(testInteriorPack);
    expect(conformance.problems).toEqual([]);
    expect(conformance.ok).toBe(true);

    const fields = packFieldRegistry(packSet);
    expect(fields.field("arch.room", INTERIOR_PARAM.flooringKind)).toBeDefined();
    expect(fields.field("arch.room", INTERIOR_PARAM.ceilingSlopeFactor)).toBeDefined();
    expect(fields.field("arch.wall", INTERIOR_PARAM.wetWallBackerHeightMm)).toBeDefined();
    expect(fields.field("arch.component", INTERIOR_PARAM.cabinetKind)).toBeDefined();
    expect(fields.field("mep.plumbing_fixture", INTERIOR_PARAM.fixtureKind)).toBeDefined();
    expect(fields.field("gen.generic_model", INTERIOR_PARAM.deductFromFlooring)).toBeDefined();
  });

  it("deducts base cabinets, vanity, and 60x32 tub from net LVP flooring while ignoring wall uppers and freestanding appliances", () => {
    // ADU: Living (12'x16' = 192 ft²), Kitchen (10'x10' = 100 ft²), Bath (6'x8' = 48 ft²); gross = 340 ft².
    const living = makeRoom("living", "Living Room", 0, 0, 12, 16, {
      [INTERIOR_PARAM.flooringKind]: "lvp",
      [INTERIOR_PARAM.flooringWastePct]: 10,
      [INTERIOR_PARAM.flooringCartonAreaFt2]: 20,
    });
    const kitchen = makeRoom("kitchen", "Kitchen", 12, 0, 22, 10, {
      [INTERIOR_PARAM.flooringKind]: "lvp",
      [INTERIOR_PARAM.flooringWastePct]: 10,
      [INTERIOR_PARAM.flooringCartonAreaFt2]: 20,
    });
    const bath = makeRoom("bath", "Bath", 12, 10, 18, 18, {
      [INTERIOR_PARAM.flooringKind]: "lvp",
      [INTERIOR_PARAM.flooringWastePct]: 10,
      [INTERIOR_PARAM.flooringCartonAreaFt2]: 20,
    });

    // Base cabinets: 8' x 2' = 16 ft² (deducted)
    const baseRun = makeComponent("cab_base", "casework", 16 * FT, 1 * FT, 8 * FT, 2 * FT, 0, {
      [INTERIOR_PARAM.cabinetKind]: "base",
      [INTERIOR_PARAM.doorCount]: 4,
      [INTERIOR_PARAM.drawerCount]: 3,
    });
    // Wall upper: 8' x 1' = 8 ft² (NOT deducted)
    const upperRun = makeComponent("cab_upper", "casework", 16 * FT, 0.5 * FT, 8 * FT, 1 * FT, 0, {
      [INTERIOR_PARAM.cabinetKind]: "wall_upper",
      [INTERIOR_PARAM.doorCount]: 4,
      [INTERIOR_PARAM.drawerCount]: 0,
    });
    // Freestanding refrigerator: 3' x 2.5' = 7.5 ft² (NOT deducted)
    const fridge = makeComponent("fridge", "furniture", 20.5 * FT, 1.25 * FT, 3 * FT, 2.5 * FT, 0, {
      [INTERIOR_PARAM.fixtureKind]: "refrigerator",
      [INTERIOR_PARAM.cabinetKind]: "appliance_floor",
    });
    // Vanity: 3' x 1.75' = 5.25 ft² (deducted)
    const vanity = makeComponent("vanity", "casework", 13.5 * FT, 17.125 * FT, 3 * FT, 1.75 * FT, 0, {
      [INTERIOR_PARAM.cabinetKind]: "bath_vanity",
      [INTERIOR_PARAM.doorCount]: 2,
      [INTERIOR_PARAM.drawerCount]: 2,
    });
    // 60" x 32" tub: 5' x (32/12)' = 13.3333... ft² (deducted)
    const tub = makeComponent("tub", "furniture", 14.5 * FT, (10 * FT) + 16 * IN, 60 * IN, 32 * IN, 0, {
      [INTERIOR_PARAM.fixtureKind]: "tub",
    });

    const read = packSet.items(PACK_READ_POINT).find((r) => r.id === INTERIOR_READ_ID);
    expect(read).toBeDefined();

    const modelWithout = makeModel([LEVEL_1, living, kitchen, bath]);
    const resWithout = read?.run(modelWithout, {}) as { totals: { grossFlooringFt2: number; netFlooringFt2: number; deductedFlooringFt2: number } };
    expect(resWithout.totals.grossFlooringFt2).toBeCloseTo(340, 4);
    expect(resWithout.totals.deductedFlooringFt2).toBeCloseTo(0, 4);
    expect(resWithout.totals.netFlooringFt2).toBeCloseTo(340, 4);

    const modelWith = makeModel([LEVEL_1, living, kitchen, bath, baseRun, upperRun, fridge, vanity, tub]);
    const resWith = read?.run(modelWith, {}) as {
      casework: {
        linearFeet: { baseLf: number; upperLf: number; vanityLf: number; applianceLf: number };
        hardware: { doorCount: number; drawerCount: number; pullsAndKnobsCount: number; hingesCount: number; drawerSlidesCount: number };
      };
      totals: { grossFlooringFt2: number; deductedFlooringFt2: number; netFlooringFt2: number; orderFlooringFt2: number; cartonCount: number };
    };

    const expectedDeduct = 16 + 5.25 + (60 * 32) / 144;
    const expectedNet = 340 - expectedDeduct;
    expect(resWith.totals.grossFlooringFt2).toBeCloseTo(340, 4);
    expect(resWith.totals.deductedFlooringFt2).toBeCloseTo(expectedDeduct, 4);
    expect(resWith.totals.netFlooringFt2).toBeCloseTo(expectedNet, 4);
    expect(resWith.totals.orderFlooringFt2).toBeCloseTo(expectedNet * 1.1, 4);
    expect(resWith.totals.cartonCount).toBe(Math.ceil((expectedNet * 1.1) / 20));

    // Hardware: doors = 4 + 4 + 2 = 10; drawers = 3 + 2 = 5
    expect(resWith.casework.linearFeet.baseLf).toBeCloseTo(8, 4);
    expect(resWith.casework.linearFeet.upperLf).toBeCloseTo(8, 4);
    expect(resWith.casework.linearFeet.vanityLf).toBeCloseTo(3, 4);
    expect(resWith.casework.linearFeet.applianceLf).toBeCloseTo(3, 4);
    expect(resWith.casework.hardware).toEqual({
      doorCount: 10,
      drawerCount: 5,
      pullsAndKnobsCount: 15,
      hingesCount: 20,
      drawerSlidesCount: 5,
    });
  });

  it("matches hand calculations for vaulted 5:12 T&G ceiling, wet-wall tub backer, drywall sheets, and paint gallons", () => {
    // 10' x 10' vaulted room (100 ft² flat), 8' walls = 320 ft² gross, one 3'x4' window (12 ft²) -> 308 ft² net wall area.
    const r = makeRoom("vaulted_bath", "Vaulted Bath", 0, 0, 10, 10, {
      [INTERIOR_PARAM.ceilingFinish]: "tongue_and_groove",
      [INTERIOR_PARAM.ceilingSlopeFactor]: 13 / 12,
      [INTERIOR_PARAM.drywallSheetLengthMm]: 3657.6, // 4x12 = 48 ft²
      [INTERIOR_PARAM.paintCoatsPrimer]: 1,
      [INTERIOR_PARAM.paintCoatsFinish]: 2,
      [INTERIOR_PARAM.paintCoverageFt2PerGal]: 350,
      [INTERIOR_PARAM.wetWallBackerHeightMm]: 6 * FT,
    });
    const wSouth = makeWall("w_s", 0, 0, 10 * FT, 0, 8 * FT, 150);
    const wEast = makeWall("w_e", 10 * FT, 0, 10 * FT, 10 * FT, 8 * FT, 150);
    const wNorth = makeWall("w_n", 10 * FT, 10 * FT, 0, 10 * FT, 8 * FT, 150);
    const wWest = makeWall("w_w", 0, 10 * FT, 0, 0, 8 * FT, 150);
    const win = makeOpening("win1", "w_s", "window", 5 * FT, 3 * FT, 4 * FT, 3 * FT);
    // 60" x 32" tub in NW alcove (touching wNorth and wWest, away from wSouth & wEast).
    const tub = makeComponent("alcove_tub", "furniture", 30 * IN, 10 * FT - 16 * IN, 60 * IN, 32 * IN, 0, {
      [INTERIOR_PARAM.fixtureKind]: "tub",
    });

    const read = packSet.items(PACK_READ_POINT).find((item) => item.id === INTERIOR_READ_ID);
    const out = read?.run(makeModel([LEVEL_1, r, wSouth, wEast, wNorth, wWest, win, tub]), {}) as {
      rooms: Array<{
        wallNetAreaFt2: number;
        ceilingEffectiveAreaFt2: number;
        drywallRawAreaFt2: number;
        drywallOrderAreaFt2: number;
        drywallSheets: number;
        tongueAndGrooveRawAreaFt2: number;
        tongueAndGrooveOrderAreaFt2: number;
        wetBackerAreaFt2: number;
        primerGallonsExact: number;
        wallFinishGallonsExact: number;
        ceilingFinishGallonsExact: number;
      }>;
    };
    const rm = out.rooms[0];
    expect(rm).toBeDefined();
    // Net wall = 4 * (10 * 8) - (3 * 4) = 320 - 12 = 308 ft²
    expect(rm?.wallNetAreaFt2).toBeCloseTo(308, 4);
    // Vaulted T&G ceiling: 100 * 13/12 = 108.3333 ft² raw, * 1.10 waste = 119.1667 ft² order
    expect(rm?.ceilingEffectiveAreaFt2).toBeCloseTo(100 * (13 / 12), 4);
    expect(rm?.tongueAndGrooveRawAreaFt2).toBeCloseTo(100 * (13 / 12), 4);
    expect(rm?.tongueAndGrooveOrderAreaFt2).toBeCloseTo(100 * (13 / 12) * 1.1, 4);
    // Drywall excludes T&G ceiling: 308 * 1.10 = 338.8 ft² / 48 ft² per 4x12 sheet -> ceil = 8 sheets
    expect(rm?.drywallRawAreaFt2).toBeCloseTo(308, 4);
    expect(rm?.drywallOrderAreaFt2).toBeCloseTo(338.8, 4);
    expect(rm?.drywallSheets).toBe(8);
    // Wet backer: north wall 5' * 6' = 30 ft² + west wall (32/12)' * 6' = 16 ft² -> 46 ft²
    expect(rm?.wetBackerAreaFt2).toBeCloseTo(46, 4);
    // Paint: primer = 308 * 1 / 350 = 0.88 gal; wall finish = 308 * 2 / 350 = 1.76 gal; ceiling finish = 0 (T&G)
    expect(rm?.primerGallonsExact).toBeCloseTo(308 / 350, 4);
    expect(rm?.wallFinishGallonsExact).toBeCloseTo(616 / 350, 4);
    expect(rm?.ceilingFinishGallonsExact).toBeCloseTo(0, 6);

    // Pure calc worked example through runPackCalc (480 ft² wall + 200 ft² drywall ceiling = 680 ft²)
    const calc = runPackCalc(packSet, {
      calc: INTERIOR_CALC_ID,
      inputs: {
        wall_net_area_ft2: 480,
        ceiling_area_ft2: 200,
        ceiling_finish: "drywall",
        ceiling_slope_factor: 1,
        sheet_size: "4x8",
        waste_pct: 10,
        paint_waste_pct: 0,
        paint_coats_primer: 1,
        paint_coats_finish: 2,
        paint_coverage_ft2_per_gal: 350,
      },
    });
    expect(calc.ok).toBe(true);
    if (calc.ok) {
      const val = (k: string) => calc.run.values.find((v) => v.key === k)?.value;
      // 680 * 1.1 = 748 / 32 = 23.375 -> 24 sheets
      expect(val("drywall_sheets")).toBe(24);
      // 680 / 350 = 1.94 -> 2 gal primer; 480*2/350 = 2.74 -> 3 gal wall; 200*2/350 = 1.14 -> 2 gal ceiling
      expect(val("primer_gal")).toBe(2);
      expect(val("wall_paint_gal")).toBe(3);
      expect(val("ceiling_paint_gal")).toBe(2);
      // Tape: 680/100 * 37 = 251.6 ft -> 2 rolls of 250 ft; compound: 680/1000 * 10 = 6.8 gal -> 2 pails of 4.5 gal
      expect(val("tape_rolls")).toBe(2);
      expect(val("compound_pails")).toBe(2);
    }
  });

  it("refuses malformed read input cleanly", () => {
    const read = packSet.items(PACK_READ_POINT).find((r) => r.id === INTERIOR_READ_ID);
    const bad = read?.run(makeModel([LEVEL_1]), { ceilingSlopeFactor: 0.5, extra: true });
    expect(bad).toMatchObject({ refused: expect.stringContaining("ceilingSlopeFactor") });
  });

  it("flags toilet at 13 in. from vanity and clears at 16 in.; flags front clearance < 21 in. and narrow kitchen aisle", () => {
    // Vanity occupies x = [0, 600], y = [0, 550]; back wall face is at y = 0 (center y = -75, t = 150).
    const backWall = makeWall("w_back", -500, -75, 3000, -75, 8 * FT, 150);
    const vanity = makeComponent("vanity", "casework", 300, 275, 600, 550, 0, {
      [INTERIOR_PARAM.cabinetKind]: "bath_vanity",
    });

    // Toilet centered at x = 600 + 13 in. (13 in. from vanity face), y = 325 (depth 650, rear touches y = 0).
    const toiletBad = makeComponent("wc", "furniture", 600 + 13 * IN, 325, 450, 650, 0, {
      [INTERIOR_PARAM.fixtureKind]: "toilet",
    });
    const findingsBad = runPackLint(makeModel([LEVEL_1, backWall, vanity, toiletBad]), packSet).filter(
      (f) => f.rule === INTERIOR_LINT.bathFixtureClearance,
    );
    expect(findingsBad).toEqual([
      expect.objectContaining({
        rule: INTERIOR_LINT.bathFixtureClearance,
        elementIds: ["vanity", "wc"],
      }),
    ]);

    // Move toilet to 16 in. centerline clearance from vanity face -> clears!
    const toiletGood = makeComponent("wc", "furniture", 600 + 16 * IN, 325, 450, 650, 0, {
      [INTERIOR_PARAM.fixtureKind]: "toilet",
    });
    const findingsGood = runPackLint(makeModel([LEVEL_1, backWall, vanity, toiletGood]), packSet).filter(
      (f) => f.rule === INTERIOR_LINT.bathFixtureClearance,
    );
    expect(findingsGood).toEqual([]);

    // Front wall at y = 650 + 18 in. (< 21 in. clear) -> flags front clearance!
    const frontWall = makeWall("w_front", -500, 650 + 18 * IN + 75, 3000, 650 + 18 * IN + 75, 8 * FT, 150);
    const findingsFront = runPackLint(makeModel([LEVEL_1, backWall, vanity, toiletGood, frontWall]), packSet).filter(
      (f) => f.rule === INTERIOR_LINT.bathFixtureClearance,
    );
    expect(findingsFront).toEqual([
      expect.objectContaining({
        rule: INTERIOR_LINT.bathFixtureClearance,
        elementIds: ["w_front", "wc"],
        message: expect.stringContaining("in front of the bowl"),
      }),
    ]);

    // Kitchen work aisle: base run top face y = 600; island bottom face at y = 600 + 30 in. -> flags!
    const kBase = makeComponent("k_base", "casework", 1500, 300, 3000, 600, 0, {
      [INTERIOR_PARAM.cabinetKind]: "base",
    });
    const kIslandTight = makeComponent("k_island", "casework", 1500, 600 + 30 * IN + 450, 2000, 900, 0, {
      [INTERIOR_PARAM.cabinetKind]: "island_base",
    });
    const aisleTight = runPackLint(makeModel([LEVEL_1, kBase, kIslandTight]), packSet).filter(
      (f) => f.rule === INTERIOR_LINT.kitchenWorkAisle,
    );
    expect(aisleTight).toEqual([
      expect.objectContaining({
        rule: INTERIOR_LINT.kitchenWorkAisle,
        elementIds: ["k_base", "k_island"],
      }),
    ]);

    // Move island to 42 in. work aisle -> clears!
    const kIslandWide = makeComponent("k_island", "casework", 1500, 600 + 42 * IN + 450, 2000, 900, 0, {
      [INTERIOR_PARAM.cabinetKind]: "island_base",
    });
    const aisleWide = runPackLint(makeModel([LEVEL_1, kBase, kIslandWide]), packSet).filter(
      (f) => f.rule === INTERIOR_LINT.kitchenWorkAisle,
    );
    expect(aisleWide).toEqual([]);
  });
});

it("unions overlapping flooring cuts and attributes the wet face to the bathroom alone", () => {
  const bath = makeRoom("bath", "Bath", 0, 0, 10, 10);
  const bed = makeRoom("bed", "Bedroom", 0, -10, 10, 0);
  const wall = makeWall("shared", 0, 0, 10 * FT, 0);
  const tub = makeComponent("tub", "furniture", 5 * FT, FT, 5 * FT, 2 * FT, 0, { [INTERIOR_PARAM.fixtureKind]: "tub" });
  const surround = makeComponent("surround", "casework", 5 * FT, FT, 5 * FT, 2 * FT, 0, { [INTERIOR_PARAM.cabinetKind]: "tub_shower" });
  const model = makeModel([LEVEL_1, bath, bed, wall, tub, surround]);
  const result = computeModelInteriorTakeoff(model.elements);
  const bathroom = result.rooms.find((r) => r.roomId === "bath");
  expect(bathroom?.netFlooringFt2).toBeCloseTo(90);
  expect(bathroom?.wetBackerAreaFt2).toBeCloseTo(30);
  expect(result.rooms.find((r) => r.roomId === "bed")?.wetBackerAreaFt2).toBe(0);
  expect(result.totals.wetBackerAreaFt2).toBeCloseTo(30);
  const index = interiorIndexOf(model.elements);
  expect(index.footprintById.get("tub")?.element).toBe(tub);
  expect(interiorIndexOf(model.elements)).toBe(index);
});

it("uses the whole gable face above the nominal wall height", () => {
  const room = makeRoom("room", "Room", 0, 0, 10, 10);
  const wall = { ...makeWall("gable", 0, 0, 10 * FT, 0), bodyProfile: [
    { atMm: 0, baseMm: 0, topMm: 8 * FT }, { atMm: 5 * FT, baseMm: 0, topMm: 12 * FT },
    { atMm: 10 * FT, baseMm: 0, topMm: 8 * FT },
  ] };
  expect(computeModelInteriorTakeoff(makeModel([LEVEL_1, room, wall]).elements).totals.wallNetAreaFt2).toBeCloseTo(100);
});

it("reports no clearance on a demolished fixture or cabinet, or against demolished work", () => {
  const demolished = { phaseDemolished: "phase-new" };
  const wc = makeComponent("wc", "furniture", 600 + 13 * IN, 325, 450, 650, 0, { [INTERIOR_PARAM.fixtureKind]: "toilet" });
  const vanity = makeComponent("vanity", "casework", 300, 275, 600, 550, 0, { [INTERIOR_PARAM.cabinetKind]: "bath_vanity" });
  const frontWall = makeWall("w_front", -500, 650 + 18 * IN + 75, 3000, 650 + 18 * IN + 75);
  const base = makeComponent("k_base", "casework", 1500, 300, 3000, 600, 0, { [INTERIOR_PARAM.cabinetKind]: "base" });
  const island = makeComponent("k_island", "casework", 1500, 600 + 30 * IN + 450, 2000, 900, 0, { [INTERIOR_PARAM.cabinetKind]: "island_base" });
  const rules: readonly string[] = [INTERIOR_LINT.bathFixtureClearance, INTERIOR_LINT.kitchenWorkAisle];
  const found = (...elements: readonly BimElement[]) =>
    runPackLint(makeModel([LEVEL_1, ...elements]), packSet).filter((f) => rules.includes(f.rule)).map((f) => f.elementIds);

  expect(found(wc, vanity, frontWall)).toHaveLength(2);
  expect(found({ ...wc, ...demolished }, vanity, frontWall)).toEqual([]);
  expect(found(wc, { ...vanity, ...demolished }, { ...frontWall, ...demolished })).toEqual([]);
  expect(found(base, island)).toEqual([["k_base", "k_island"]]);
  expect(found({ ...base, ...demolished }, island)).toEqual([]);
  expect(found(base, { ...island, ...demolished })).toEqual([]);
});
