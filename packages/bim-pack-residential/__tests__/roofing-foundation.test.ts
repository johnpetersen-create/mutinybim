/** @jest-environment node */
import {
  CALC_POINT,
  contribute,
  definePack,
  installedFirstPartyPacks,
  LINT_RULE_POINT,
  PACK_READ_POINT,
  packFieldRegistry,
  PackSet,
  PARAMETER_SET_POINT,
  runPackCalc,
  runPackConformance,
  runPackLint,
  withPackSet,
} from "@permitzip/bim-pack";
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  HOST_VOID_POINT,
  ELEMENT_KIND_POINT,
  type BimElement,
  type Component,
  type Level,
  type ModelState,
  type Slab,
  type Vec2,
  type Wall,
} from "@permitzip/bim-kernel";
import {
  ARCH_ROOF_KIND,
  computeRoofingAndFoundationTakeoff,
  ROOF_FOUNDATION_CALC,
  ROOF_FOUNDATION_CALCS,
  ROOF_FOUNDATION_LINT,
  ROOF_FOUNDATION_PARAM,
  ROOF_FOUNDATION_PARAMETER_SETS,
  ROOF_FOUNDATION_READ,
  ROOF_FOUNDATION_READS,
  ROOF_FOUNDATION_RULES,
  type RoofingAndFoundationTakeoff,
} from "../src/roofing-foundation";

const FT = 304.8;
const IN = 25.4;

const testRoofFoundPack = definePack(
  {
    id: "residential",
    name: "Residential Building (Roofing & Foundation Slice Test)",
    version: "0.1.0",
    kernel: "^1.45.0",
    requires: [{ id: "architecture", range: "*" }],
    description: "Test harness pack wrapping Slice 4 roofing, crawlspace hardware, and flatwork exports.",
  },
  [
    contribute(PARAMETER_SET_POINT, ROOF_FOUNDATION_PARAMETER_SETS),
    contribute(CALC_POINT, ROOF_FOUNDATION_CALCS),
    contribute(PACK_READ_POINT, ROOF_FOUNDATION_READS),
    contribute(LINT_RULE_POINT, ROOF_FOUNDATION_RULES),
  ],
);

const packSet = PackSet.create([...installedFirstPartyPacks(), testRoofFoundPack]);

const LEVEL: Level = {
  id: asElementId("lv1"),
  kind: "level",
  version: 1,
  authoredRev: {},
  name: "Level 1",
  elevationMm: 0,
};

const ROOF_LEVEL: Level = {
  id: asElementId("lv_roof"),
  kind: "level",
  version: 1,
  authoredRev: {},
  name: "Roof",
  elevationMm: 9 * FT,
};

function modelOf(list: readonly BimElement[]): ModelState {
  const elements: Record<string, BimElement> = {};
  for (const el of list) elements[el.id] = el;
  return {
    modelId: "roof-foundation-test",
    revision: asRevision(1),
    elements,
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function rect(x0: number, y0: number, x1: number, y1: number): readonly Vec2[] {
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

function roofElement(
  id: string,
  outline: readonly Vec2[],
  opts: {
    readonly form: "flat" | "shed" | "gable" | "hip";
    readonly slope?: { readonly directionDeg: number; readonly rise: number };
    readonly holes?: readonly (readonly Vec2[])[];
    readonly values?: Readonly<Record<string, string | number | boolean>>;
  },
): BimElement {
  return {
    id: asElementId(id),
    kind: ARCH_ROOF_KIND,
    classId: "arch.roof",
    version: 1,
    authoredRev: {},
    levelId: ROOF_LEVEL.id,
    outline,
    ...(opts.holes ? { holes: opts.holes } : {}),
    thicknessMm: 250,
    baseOffsetMm: 0,
    form: opts.form,
    ...(opts.slope ? { slope: opts.slope } : {}),
    placement: {
      kind: "area",
      levelId: ROOF_LEVEL.id,
      outline,
      offsetMm: 0,
      vertical: "bottom",
    },
    ...(opts.values ? { values: opts.values } : {}),
  } as BimElement;
}

function slabElement(
  id: string,
  outline: readonly Vec2[],
  thicknessMm: number,
  values: Readonly<Record<string, string | number | boolean>>,
): Slab {
  return {
    id: asElementId(id),
    kind: "slab",
    classId: "arch.slab",
    version: 1,
    authoredRev: {},
    outline,
    thickness: thicknessMm,
    placement: {
      kind: "area",
      levelId: LEVEL.id,
      outline,
      offsetMm: 0,
      vertical: "top",
    },
    values,
  };
}

function wallElement(
  id: string,
  start: Vec2,
  end: Vec2,
  values: Readonly<Record<string, string | number | boolean>>,
): Wall {
  return {
    id: asElementId(id),
    kind: "wall",
    classId: "arch.wall",
    version: 1,
    authoredRev: {},
    start,
    end,
    thickness: 200,
    height: 2 * FT,
    wallType: "Stem Wall 8in",
    placement: {
      kind: "line",
      levelId: LEVEL.id,
      start,
      end,
      startOffsetMm: 0,
      endOffsetMm: 0,
      lateral: "center",
      vertical: "bottom",
    },
    values,
  };
}

function ventComponent(
  id: string,
  position: Vec2,
  values: Readonly<Record<string, string | number | boolean>>,
): Component {
  return {
    id: asElementId(id),
    kind: "component",
    classId: "arch.component",
    version: 1,
    authoredRev: {},
    category: "fixture",
    typeName: "Crawlspace Foundation Vent",
    position,
    size: { x: 16 * IN, y: 8 * IN },
    rotationDeg: 0,
    placement: { kind: "point", levelId: LEVEL.id, position, offsetMm: 0, rotationDeg: 0 },
    values,
  };
}

function runTakeoffRead(model: ModelState, input?: unknown): RoofingAndFoundationTakeoff {
  const read = packSet
    .items(PACK_READ_POINT)
    .find((r) => r.id === ROOF_FOUNDATION_READ.roofingAndFoundationTakeoff);
  expect(read).toBeDefined();
  const result = withPackSet(packSet, () => read!.run(model, input));
  expect(result).not.toHaveProperty("refused");
  return result as RoofingAndFoundationTakeoff;
}

describe("Slice 4: roofing accessories, crawlspace hardware and flatwork", () => {
  it("passes runPackConformance with zero problems and registers parameter sets", () => {
    const conformance = runPackConformance(testRoofFoundPack);
    expect(conformance.problems).toEqual([]);
    expect(conformance.ok).toBe(true);

    const fields = packFieldRegistry(packSet);
    expect(fields.field("arch.roof", ROOF_FOUNDATION_PARAM.roofingKind)).toBeDefined();
    expect(fields.field("arch.roof", ROOF_FOUNDATION_PARAM.dripEdgeStockLengthMm)).toBeDefined();
    expect(fields.field("arch.roof", ROOF_FOUNDATION_PARAM.skylightFlashingKits)).toBeDefined();
    expect(fields.field("arch.slab", ROOF_FOUNDATION_PARAM.foundationSpaceKind)).toBeDefined();
    expect(fields.field("arch.wall", ROOF_FOUNDATION_PARAM.sillAnchorSpacingMm)).toBeDefined();
    expect(fields.field("arch.component", ROOF_FOUNDATION_PARAM.crawlVentCountInstalled)).toBeDefined();
  });

  it("refuses malformed read input cleanly", () => {
    const read = packSet
      .items(PACK_READ_POINT)
      .find((r) => r.id === ROOF_FOUNDATION_READ.roofingAndFoundationTakeoff);
    const bad = withPackSet(packSet, () => read!.run(modelOf([LEVEL]), { roofingWastePct: -5, badKey: true }));
    expect(bad).toMatchObject({ refused: expect.stringContaining("roofingWastePct") });
  });

  it("computes exact 3D sloped area, rake lengths, drip edge, underlayment and 2 skylight kits on a 5:12 gable roof", () => {
    const skylight1 = rect(4 * FT, 6 * FT, 4 * FT + 22.5 * IN, 10 * FT); // 22.5" x 48"
    const skylight2 = rect(16 * FT, 14 * FT, 16 * FT + 22.5 * IN, 18 * FT); // 22.5" x 48"
    const roof = roofElement("r_main", rect(0, 0, 24 * FT, 28 * FT), {
      form: "gable",
      slope: { directionDeg: 0, rise: 5 / 12 },
      holes: [skylight1, skylight2],
      values: {
        [ROOF_FOUNDATION_PARAM.roofingKind]: "architectural_shingle",
        [ROOF_FOUNDATION_PARAM.shingleBundlesPerSquare]: 3,
        [ROOF_FOUNDATION_PARAM.roofingWastePct]: 0,
        [ROOF_FOUNDATION_PARAM.underlaymentRollWidthMm]: 48 * IN,
        [ROOF_FOUNDATION_PARAM.underlaymentRollLengthMm]: 100 * FT,
        [ROOF_FOUNDATION_PARAM.underlaymentLapMm]: 4 * IN,
        [ROOF_FOUNDATION_PARAM.iceWaterEaveCourses]: 1,
        [ROOF_FOUNDATION_PARAM.dripEdgeStockLengthMm]: 10 * FT,
        [ROOF_FOUNDATION_PARAM.dripEdgeLapMm]: 3 * IN,
        [ROOF_FOUNDATION_PARAM.ridgeVentEnabled]: true,
      },
    });

    const takeoff = runTakeoffRead(modelOf([LEVEL, ROOF_LEVEL, roof]));
    expect(takeoff.roofs).toHaveLength(1);
    const r = takeoff.roofs[0]!;

    // Horizontal projection = 24*28 = 672 ft²; 2 skylights = 2 * (22.5*48/144) = 15 ft²; net plan = 657 ft².
    // 5:12 slope factor = 13/12 => net 3D sloped = 657 * 13/12 = 711.75 ft².
    expect(r.grossPlanAreaFt2).toBeCloseTo(672, 2);
    expect(r.holePlanAreaFt2).toBeCloseTo(15, 2);
    expect(r.netPlanAreaFt2).toBeCloseTo(657, 2);
    expect(r.slopeFactorWeighted).toBeCloseTo(13 / 12, 4);
    expect(r.grossSlopedAreaFt2).toBeCloseTo(728, 2);
    expect(r.netSlopedAreaFt2).toBeCloseTo(711.75, 2);

    // 2 eaves @ 28' = 56 LF; 1 ridge @ 28' = 28 LF; 4 sloped rakes @ 13' = 52 LF.
    expect(r.edgesLf.eaveLf).toBeCloseTo(56, 2);
    expect(r.edgesLf.ridgeLf).toBeCloseTo(28, 2);
    expect(r.edgesLf.rakeLf).toBeCloseTo(52, 2);
    expect(r.edgesLf.hipLf).toBeCloseTo(0, 2);
    expect(r.edgesLf.valleyLf).toBeCloseTo(0, 2);

    // Shingles: 7.1175 sq * 3 bundles/sq = 21.3525 => 22 bundles.
    expect(r.squares).toBeCloseTo(7.1175, 4);
    expect(r.shingleBundles).toBe(22);
    expect(r.starterStripLf).toBeCloseTo(108, 2);
    expect(r.ridgeVentLf).toBeCloseTo(28, 2);

    // Drip edge: 10 ft stick with 3 in. lap => 117 in. eff.
    // Eave (28' = 336"): 1 + ceil(216/117) = 3 sticks * 2 = 6 sticks.
    // Rake (13' = 156"): 1 + ceil(36/117) = 2 sticks * 4 = 8 sticks.
    expect(r.dripEdge.eaveSticks).toBe(6);
    expect(r.dripEdge.rakeSticks).toBe(8);
    expect(r.dripEdge.totalSticks).toBe(14);

    // Underlayment: H = 13' = 156", W = 48", lap = 4" (eff 44") => 1 + ceil(108/44) = 4 courses/half.
    // 4 courses * 28' * 2 halves = 224 LF => ceil(224/100) = 3 rolls.
    expect(r.underlayment.coursesTotal).toBe(8);
    expect(r.underlayment.linearMm / FT).toBeCloseTo(224, 2);
    expect(r.underlayment.rollCount).toBe(3);

    // Exactly 2 skylight curb flashing kits derived from the 2 roof holes.
    expect(r.skylightOpeningCount).toBe(2);
    expect(r.skylightFlashingKits).toBe(2);
  });

  it("supports standing-seam metal panel counts and classifies hip roof edges in 3D", () => {
    const hipRoof = roofElement("r_hip", rect(0, 0, 20 * FT, 30 * FT), {
      form: "hip",
      slope: { directionDeg: 0, rise: 6 / 12 },
      values: {
        [ROOF_FOUNDATION_PARAM.roofingKind]: "standing_seam_metal",
        [ROOF_FOUNDATION_PARAM.standingSeamCoverageWidthMm]: 16 * IN,
      },
    });
    const takeoff = runTakeoffRead(modelOf([LEVEL, ROOF_LEVEL, hipRoof]));
    const r = takeoff.roofs[0]!;
    expect(r.roofingKind).toBe("standing_seam_metal");
    expect(r.shingleBundles).toBeNull();
    expect(r.standingSeamPanelCount).toBeGreaterThan(0);
    expect(r.edgesLf.eaveLf).toBeCloseTo(100, 1);
    expect(r.edgesLf.ridgeLf).toBeCloseTo(10, 1);
    expect(r.edgesLf.hipLf).toBeGreaterThan(0);
    expect(r.edgesLf.rakeLf).toBeCloseTo(0, 1);
  });

  it("computes exact 24' x 28' crawlspace anchor bolts (22), rebar sticks with splices (18), vapor barrier, drain pipe and R408 vents", () => {
    const crawlSlab = slabElement("s_crawl", rect(0, 0, 24 * FT, 28 * FT), 4 * IN, {
      [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "crawlspace",
      [ROOF_FOUNDATION_PARAM.vaporBarrierRollAreaFt2]: 1000,
      [ROOF_FOUNDATION_PARAM.vaporBarrierLapMm]: 12 * IN,
      [ROOF_FOUNDATION_PARAM.vaporBarrierStemTurnupMm]: 6 * IN,
      [ROOF_FOUNDATION_PARAM.crawlHasClass1VaporRetarder]: true,
      [ROOF_FOUNDATION_PARAM.crawlVentNetFreeAreaIn2]: 50,
      [ROOF_FOUNDATION_PARAM.crawlVentCountInstalled]: 2,
      [ROOF_FOUNDATION_PARAM.perimeterDrainPipeStockMm]: 10 * FT,
    });

    const commonWallValues = {
      [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "crawlspace",
      [ROOF_FOUNDATION_PARAM.sillAnchorSpacingMm]: 6 * FT,
      [ROOF_FOUNDATION_PARAM.sillAnchorEndOffsetMm]: 12 * IN,
      [ROOF_FOUNDATION_PARAM.sillSealerRollLengthMm]: 50 * FT,
      [ROOF_FOUNDATION_PARAM.continuousRebarRuns]: 3,
      [ROOF_FOUNDATION_PARAM.rebarStockLengthMm]: 20 * FT,
      [ROOF_FOUNDATION_PARAM.rebarLapSpliceMm]: 24 * IN,
    };

    const wS = wallElement("w_s", { x: 0, y: 0 }, { x: 24 * FT, y: 0 }, commonWallValues);
    const wE = wallElement("w_e", { x: 24 * FT, y: 0 }, { x: 24 * FT, y: 28 * FT }, commonWallValues);
    const wN = wallElement("w_n", { x: 24 * FT, y: 28 * FT }, { x: 0, y: 28 * FT }, commonWallValues);
    const wW = wallElement("w_w", { x: 0, y: 28 * FT }, { x: 0, y: 0 }, commonWallValues);

    const takeoff = runTakeoffRead(modelOf([LEVEL, crawlSlab, wS, wE, wN, wW]));
    const hw = takeoff.foundationHardware!;
    expect(hw.cornerCount).toBe(4);
    expect(hw.totalWallLengthLf).toBeCloseTo(104, 2);

    // 24' walls: clear 22' / 6' => ceil(3.67)=4 => 5 bolts each (10).
    // 28' walls: clear 26' / 6' => ceil(4.33)=5 => 6 bolts each (12). Total = 22 bolts & washers.
    expect(hw.anchorBolts.totalBoltCount).toBe(22);
    expect(hw.anchorBolts.plateWasher3x3Count).toBe(22);
    expect(hw.sillSealer.rollCount).toBe(3);

    // 3 continuous runs * 104' perimeter, 20' stick with 2' splice (18' eff):
    // 1 + ceil((104 - 20)/18) = 6 bars/run => 18 sticks, 15 splices.
    expect(hw.rebar.barsPerRun).toBe(6);
    expect(hw.rebar.splicesPerRun).toBe(5);
    expect(hw.rebar.totalSticks).toBe(18);
    expect(hw.rebar.totalSplices).toBe(15);

    const cs = takeoff.crawlspaces[0]!;
    expect(cs.footprintAreaFt2).toBeCloseTo(672, 2);
    expect(cs.perimeterLf).toBeCloseTo(104, 2);
    // 24' short span / 10' sheet with 1' lap (9' eff) => 3 courses * 10' * 28' = 840 ft² + 52 ft² turnup = 892 ft².
    expect(cs.vaporBarrier.courses).toBe(3);
    expect(cs.vaporBarrier.footprintCoverageFt2).toBeCloseTo(840, 2);
    expect(cs.vaporBarrier.turnupAreaFt2).toBeCloseTo(52, 2);
    expect(cs.vaporBarrier.totalAreaFt2).toBeCloseTo(892, 2);
    expect(cs.vaporBarrier.rollCount).toBe(1);
    expect(cs.drainPipeSticks).toBe(11);

    // With Class I vapor retarder => 1:1500 => 672/1500 = 0.448 ft² = 64.51 in² => min 2 vents.
    expect(cs.ventilation?.governingRatio).toBe("1:1500");
    expect(cs.ventilation?.requiredNfaFt2).toBeCloseTo(0.448, 3);
    expect(cs.ventilation?.requiredNfaIn2).toBeCloseTo(64.51, 2);
    expect(cs.ventilation?.minVentCount).toBe(2);
    expect(cs.ventilation?.status).toBe("pass");

    // Check R408 calc without Class I vapor retarder => 1:150 => 4.48 ft² = 645.12 in² => 13 vents at 50 in².
    const unretarded = runPackCalc(packSet, {
      calc: ROOF_FOUNDATION_CALC.crawlspaceVentilationR408,
      inputs: {
        crawlspace_area_ft2: 672,
        class_1_vapor_retarder: false,
        vent_net_free_area_in2: 50,
        vent_count_installed: 4,
      },
    });
    expect(unretarded.ok).toBe(true);
    if (unretarded.ok) {
      expect(unretarded.run.values.find((v) => v.key === "status")?.value).toBe("fail");
      expect(unretarded.run.values.find((v) => v.key === "governing_ratio")?.value).toBe("1:150");
      expect(unretarded.run.values.find((v) => v.key === "required_nfa_in2")?.value).toBeCloseTo(645.12, 2);
      expect(unretarded.run.values.find((v) => v.key === "min_vent_count")?.value).toBe(13);
    }
  });

  it("computes exterior flatwork concrete CY, crushed base CY/tons, and sawcut control joint LF", () => {
    const driveway = slabElement("s_drive", rect(0, 0, 20 * FT, 24 * FT), 4 * IN, {
      [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "flatwork",
      [ROOF_FOUNDATION_PARAM.flatworkBaseGravelDepthMm]: 4 * IN,
      [ROOF_FOUNDATION_PARAM.flatworkControlJointSpacingMm]: 8 * FT,
    });
    const takeoff = runTakeoffRead(modelOf([LEVEL, driveway]));
    expect(takeoff.flatwork).toHaveLength(1);
    const fw = takeoff.flatwork[0]!;
    expect(fw.netAreaFt2).toBeCloseTo(480, 2);
    expect(fw.netConcreteCy).toBeCloseTo(5.93, 2);
    expect(fw.orderConcreteCy).toBeCloseTo(6.22, 2);
    expect(fw.baseGravelCy).toBeCloseTo(5.93, 2);
    expect(fw.baseGravelTons).toBeCloseTo(8.0, 2);
    // 24' has 2 interior cuts of 20' (40 LF) + 20' has 2 interior cuts of 24' (48 LF) = 88 LF.
    expect(fw.controlJointLf).toBeCloseTo(88, 2);
  });

  it("enforces crawlspace_ventilation and sill_anchor_spacing lint rules", () => {
    const badCrawlNoRetarder = slabElement("s_bad_nfa", rect(0, 0, 24 * FT, 28 * FT), 4 * IN, {
      [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "crawlspace",
      [ROOF_FOUNDATION_PARAM.crawlHasClass1VaporRetarder]: false,
      [ROOF_FOUNDATION_PARAM.crawlVentNetFreeAreaIn2]: 50,
      [ROOF_FOUNDATION_PARAM.crawlVentCountInstalled]: 4,
    });
    const badCrossVent = slabElement("s_bad_cross", rect(30 * FT, 0, 54 * FT, 28 * FT), 4 * IN, {
      [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "crawlspace",
      [ROOF_FOUNDATION_PARAM.crawlHasClass1VaporRetarder]: true,
      [ROOF_FOUNDATION_PARAM.crawlVentNetFreeAreaIn2]: 100,
      [ROOF_FOUNDATION_PARAM.crawlVentCountInstalled]: 1,
    });
    const unstatedVent = slabElement("s_unstated", rect(60 * FT, 0, 84 * FT, 28 * FT), 4 * IN, {
      [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "crawlspace",
      [ROOF_FOUNDATION_PARAM.crawlHasClass1VaporRetarder]: true,
      [ROOF_FOUNDATION_PARAM.crawlVentNetFreeAreaIn2]: 50,
    });
    const badWall = wallElement("w_bad_anchor", { x: 0, y: 0 }, { x: 24 * FT, y: 0 }, {
      [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "crawlspace",
      [ROOF_FOUNDATION_PARAM.sillAnchorSpacingMm]: 7 * FT,
      [ROOF_FOUNDATION_PARAM.sillAnchorEndOffsetMm]: 18 * IN,
    });
    const okWall = wallElement("w_ok_anchor", { x: 0, y: 28 * FT }, { x: 24 * FT, y: 28 * FT }, {
      [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "crawlspace",
      [ROOF_FOUNDATION_PARAM.sillAnchorSpacingMm]: 6 * FT,
      [ROOF_FOUNDATION_PARAM.sillAnchorEndOffsetMm]: 12 * IN,
    });

    const m = modelOf([LEVEL, badCrawlNoRetarder, badCrossVent, unstatedVent, badWall, okWall]);
    const findings = withPackSet(packSet, () => runPackLint(m, packSet));

    const ventFindings = findings.filter((f) => f.rule === ROOF_FOUNDATION_LINT.crawlspaceVentilation);
    expect(ventFindings.some((f) => f.elementIds.includes("s_bad_nfa") && f.severity === "error" && f.message.includes("1:150"))).toBe(true);
    expect(ventFindings.some((f) => f.elementIds.includes("s_bad_cross") && f.severity === "error" && f.message.includes("cross-ventilation"))).toBe(true);
    expect(ventFindings.some((f) => f.elementIds.includes("s_unstated") && f.severity === "warning")).toBe(true);

    const anchorFindings = findings.filter((f) => f.rule === ROOF_FOUNDATION_LINT.sillAnchorSpacing);
    expect(anchorFindings).toHaveLength(1);
    expect(anchorFindings[0]?.elementIds).toEqual(["w_bad_anchor"]);
    expect(anchorFindings[0]?.message).toContain("spacing");
    expect(anchorFindings[0]?.message).toContain("end offset");

    // Verify component-modeled vents satisfy a crawlspace slab when explicit count is omitted.
    const compModel = modelOf([
      LEVEL,
      unstatedVent,
      ventComponent("v1", { x: 60 * FT, y: 10 * FT }, {
        [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "crawlspace",
        [ROOF_FOUNDATION_PARAM.crawlVentNetFreeAreaIn2]: 50,
      }),
      ventComponent("v2", { x: 84 * FT, y: 10 * FT }, {
        [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "crawlspace",
        [ROOF_FOUNDATION_PARAM.crawlVentNetFreeAreaIn2]: 50,
      }),
    ]);
    const compFindings = withPackSet(packSet, () => runPackLint(compModel, packSet));
    expect(compFindings.filter((f) => f.rule === ROOF_FOUNDATION_LINT.crawlspaceVentilation)).toHaveLength(0);
  });
});

it("treats a shed's high edge as perimeter and rejects stepped or flat slope changes as creases", () => {
  const shed = roofElement("shed", rect(0, 0, 20 * FT, 10 * FT), { form: "shed", slope: { directionDeg: 90, rise: 0.5 } });
  const result = runTakeoffRead(modelOf([ROOF_LEVEL, shed])).roofs[0];
  expect(result).toMatchObject({ edgesLf: { highLf: 20, ridgeLf: 0, eaveLf: 20 }, ridgeHipCapLf: 0, ridgeVentLf: 0, ridgeHipCapBundles: 0 });
  expect(result?.edgesLf.rakeLf).toBeCloseTo(2 * Math.hypot(10, 5), 2);
  const zone = (x: number, end: number, directionDeg: number, rise: number) => ({ outline: rect(x, 0, end, 6000), directionDeg, rise });
  const pair = (split: number, left: number, right: number, slope: number) => {
    const roof = { ...roofElement("roof", rect(0, 0, 10000, 6000), { form: "flat" }),
      zones: [zone(0, split, left, 0.02), zone(split, 10000, right, slope)] };
    return runTakeoffRead(modelOf([ROOF_LEVEL, roof])).roofs[0]?.edgesMm;
  };
  expect(pair(4000, 0, 180, 0.02)?.ridgeMm).toBe(0);
  expect(pair(5000, 0, 180, 0.02)?.ridgeMm).toBe(6000);
  expect(pair(5000, 180, 0, 0)?.valleyMm).toBe(0);
  expect(pair(5000, 180, 0, 0.02)?.valleyMm).toBe(6000);
});

it("subtracts native placement holes from flatwork and crawlspace ventilation area", () => {
  const cut = (kind: string) => {
    const slab = slabElement(kind, rect(0, 0, 12 * FT, 10 * FT), 4 * IN, { [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: kind });
    if (slab.placement?.kind !== "area") throw new Error("Missing slab placement");
    return { ...slab, placement: { ...slab.placement, holes: [rect(FT, FT, 6 * FT, 6 * FT)] } };
  };
  const result = runTakeoffRead(modelOf([LEVEL, cut("crawlspace"), cut("flatwork")]));
  expect(result.crawlspaces[0]).toMatchObject({ footprintAreaFt2: 95, ventilation: { requiredNfaIn2: 91.2 } });
  expect(result.flatwork[0]?.netAreaFt2).toBe(95);
});

it("rechecks hosted shaft edits in scoped lint just as in full lint", () => {
  const shafts = definePack({ id: "probe", name: "Test shafts", version: "1.0.0", kernel: "^1.45.0" }, [
    contribute(ELEMENT_KIND_POINT, [{ kind: "probe.shaft", label: "Shaft", nature: "physical" }]),
    contribute(HOST_VOID_POINT, [{
      kind: "probe.shaft", label: "Shaft", hostKinds: ["slab"],
      voidOf: (el, host) => ({ elementId: el.id, hostId: host.id, role: "open",
        profile: rect(FT, FT, (el.version === 1 ? 6 : 2) * FT, 6 * FT) }),
    }]),
  ]);
  const set = PackSet.create([...installedFirstPartyPacks(), testRoofFoundPack, shafts]);
  const slab = slabElement("crawl", rect(0, 0, 12 * FT, 10 * FT), 4 * IN, {
    [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "crawlspace", [ROOF_FOUNDATION_PARAM.crawlVentCountInstalled]: 2,
  });
  const scene = (version: number) => {
    const shaft = { kind: "probe.shaft", id: asElementId("cut"), version, authoredRev: {}, hostId: slab.id };
    return modelOf([LEVEL, slab, shaft as BimElement]);
  };
  const lint = (version: number, ids?: string[]) => runPackLint(scene(version), set, ids ? { ids } : {})
    .filter((f) => f.rule === ROOF_FOUNDATION_LINT.crawlspaceVentilation);
  expect(withPackSet(set, () => computeRoofingAndFoundationTakeoff(scene(1).elements)).crawlspaces[0]?.footprintAreaFt2).toBe(95);
  expect(lint(1)).toEqual([]);
  expect(lint(2)).toMatchObject([{ severity: "error", elementIds: ["crawl"] }]);
  expect(lint(2, ["cut"])).toEqual(lint(2));
});

it("assigns component vents to a single footprint and sums their actual free areas", () => {
  const crawl = (id: string, x: number) => slabElement(id, rect(x, 0, x + 10 * FT, 10 * FT), 4 * IN,
    { [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "crawlspace" });
  const vent = (id: string, x: number, nfa: number) => ventComponent(id, { x, y: 3 * FT }, {
    [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "crawlspace", [ROOF_FOUNDATION_PARAM.crawlVentNetFreeAreaIn2]: nfa,
  });
  const scene = (nfa: number) => modelOf([LEVEL, crawl("first", 0), crawl("second", 20 * FT),
    vent("left", 0, 20), vent("right", 10 * FT, nfa)]);
  const [first, second] = runTakeoffRead(scene(20)).crawlspaces;
  expect(first?.ventilation).toMatchObject({ installedVentCount: 2, installedNfaIn2: 40, status: "fail" });
  expect(second?.ventilation?.installedVentCount).toBeNull();
  expect(runTakeoffRead(scene(80)).crawlspaces[0]?.ventilation).toMatchObject({ installedNfaIn2: 100, status: "pass" });
  expect(runPackLint(scene(20), packSet).filter((f) => f.rule === ROOF_FOUNDATION_LINT.crawlspaceVentilation))
    .toEqual(expect.arrayContaining([expect.objectContaining({ elementIds: ["first"], severity: "error" }),
      expect.objectContaining({ elementIds: ["second"], severity: "warning" })]));
});

it("keeps zero and three reinforcement runs independent of wall ID order", () => {
  const bars = (a: string, b: string) => runTakeoffRead(modelOf([LEVEL,
    wallElement(a, { x: 0, y: 0 }, { x: 12 * FT, y: 0 }, { [ROOF_FOUNDATION_PARAM.continuousRebarRuns]: 0 }),
    wallElement(b, { x: 0, y: 5 * FT }, { x: 12 * FT, y: 5 * FT }, { [ROOF_FOUNDATION_PARAM.continuousRebarRuns]: 3 }),
  ])).foundationHardware?.rebar.totalSticks;
  expect(bars("a", "b")).toBe(3);
  expect(bars("b", "a")).toBe(3);
});

it("checks sill anchors at the top of a standing foundation wall, and not of a demolished one", () => {
  const stem = wallElement("stem", { x: 0, y: 0 }, { x: 24 * FT, y: 0 }, { [ROOF_FOUNDATION_PARAM.sillAnchorSpacingMm]: 7 * FT });
  const found = (w: Wall) => runPackLint(modelOf([{ ...LEVEL, elevationMm: 10 * FT }, w]), packSet)
    .filter((f) => f.rule === ROOF_FOUNDATION_LINT.sillAnchorSpacing);
  expect(found(stem)).toMatchObject([{ elementIds: ["stem"], at: { z_ft: 12 } }]);
  expect(found({ ...stem, phaseDemolished: "phase-new" })).toEqual([]);
});

it("splits eave and valley runs at a retained skylight, not at a demolished one", () => {
  const eaveHole = rect(-FT, 12 * FT, FT, 16 * FT);
  const valleyHole = rect(4500, 2500, 5500, 3500);
  const skylights = definePack({ id: "probe", name: "Test skylights", version: "1.0.0", kernel: "^1.45.0" }, [
    contribute(ELEMENT_KIND_POINT, [{ kind: "probe.skylight", label: "Skylight", nature: "physical" }]),
    contribute(HOST_VOID_POINT, [{
      kind: "probe.skylight", label: "Skylight", hostKinds: [ARCH_ROOF_KIND],
      voidOf: (el, host) => ({ elementId: el.id, hostId: host.id, role: "open", profile: host.id === "eaves" ? eaveHole : valleyHole }),
    }]),
  ]);
  const set = PackSet.create([...installedFirstPartyPacks(), testRoofFoundPack, skylights]);
  const gable = roofElement("eaves", rect(0, 0, 24 * FT, 28 * FT), {
    form: "gable", slope: { directionDeg: 0, rise: 5 / 12 }, values: { [ROOF_FOUNDATION_PARAM.dripEdgeStockLengthMm]: 10 * FT },
  });
  const zone = (x: number, end: number, directionDeg: number) => ({ outline: rect(x, 0, end, 6000), directionDeg, rise: 0.02 });
  const butterfly = { ...roofElement("valley", rect(0, 0, 10000, 6000), { form: "flat" }), zones: [zone(0, 5000, 180), zone(5000, 10000, 0)] };
  const measure = (roof: BimElement, demolished: boolean) => {
    const skylight = { kind: "probe.skylight", id: asElementId("sky"), version: 1, authoredRev: {}, hostId: roof.id,
      ...(demolished ? { phaseDemolished: "phase-new" } : {}) };
    const model = modelOf([ROOF_LEVEL, roof, skylight as BimElement]);
    return withPackSet(set, () => computeRoofingAndFoundationTakeoff(model.elements, { valleyFlashingStockLengthMm: 6096 })).roofs[0];
  };

  expect(measure(gable, false)).toMatchObject({ skylightOpeningCount: 1, edgesLf: { eaveLf: 52 }, dripEdge: { eaveSticks: 7 } });
  expect(measure(gable, true)).toMatchObject({ skylightOpeningCount: 0, edgesLf: { eaveLf: 56 }, dripEdge: { eaveSticks: 6 } });
  expect(measure(butterfly, false)).toMatchObject({ edgesMm: { valleyMm: 5000 }, valleyFlashingSticks: 2 });
  expect(measure(butterfly, true)).toMatchObject({ edgesMm: { valleyMm: 6000 }, valleyFlashingSticks: 1 });
});

it("flags missing anchor dimensions for foundation walls only", () => {
  const check = (values: Record<string, string | number>) => runPackLint(modelOf([LEVEL,
    wallElement("stem", { x: 0, y: 0 }, { x: 12 * FT, y: 0 }, values)]), packSet).filter((f) => f.rule === ROOF_FOUNDATION_LINT.sillAnchorSpacing);
  expect(check({})).toEqual([]);
  expect(check({ [ROOF_FOUNDATION_PARAM.foundationSpaceKind]: "basement" })[0]?.message).toContain("not checked");
  expect(check({ [ROOF_FOUNDATION_PARAM.sillAnchorSpacingMm]: 5 * FT })[0]?.message).toContain("end offset not checked");
});
