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
  type BimElement,
  type Level,
  type ModelState,
  type Slab,
  type StoredAddOnElement,
  type Vec2,
  type Wall,
} from "@permitzip/bim-kernel";
import {
  ARCH_RAILING_KIND,
  ARCH_STAIR_KIND,
  computeDeckTakeoff,
  DECK_CALCS,
  DECK_FOOTING_CALC_ID,
  DECK_FOOTING_SIZING_EXAMPLE,
  DECK_LINT,
  DECK_PARAM,
  DECK_PARAMETER_SETS,
  DECK_READS,
  DECK_RULES,
  DECK_TAKEOFF_READ_ID,
} from "../src/decks";

const FT = 304.8;
const IN = 25.4;

const testDeckPack = definePack(
  {
    id: "residential",
    name: "Residential Decks Slice",
    version: "0.1.0",
    kernel: "^1.45.0",
    requires: [{ id: "architecture", range: "*" }],
    description: "Test wrapper pack for residential decks, porches, and exterior stairs.",
  },
  [
    contribute(PARAMETER_SET_POINT, DECK_PARAMETER_SETS),
    contribute(CALC_POINT, DECK_CALCS),
    contribute(PACK_READ_POINT, DECK_READS),
    contribute(LINT_RULE_POINT, DECK_RULES),
  ],
);

const packSet = PackSet.create([...installedFirstPartyPacks(), testDeckPack]);

const LEVEL_GRADE: Level = {
  id: asElementId("lv_grade"),
  kind: "level",
  version: 1,
  authoredRev: {},
  name: "Grade",
  elevationMm: 0,
};

const LEVEL_DECK: Level = {
  id: asElementId("lv_deck"),
  kind: "level",
  version: 1,
  authoredRev: {},
  name: "Deck",
  elevationMm: 28 * IN, // 4 risers of 7 in.
};

function rectOutline(widthMm: number, spanMm: number): readonly Vec2[] {
  return [
    { x: 0, y: 0 },
    { x: widthMm, y: 0 },
    { x: widthMm, y: spanMm },
    { x: 0, y: spanMm },
  ];
}

function modelOf(
  elements: readonly BimElement[],
  unitSystem: "imperial" | "metric" = "imperial",
): ModelState {
  return {
    modelId: "deck-test",
    revision: asRevision(1),
    elements: Object.fromEntries(elements.map((e) => [e.id, e])),
    connections: [],
    settings: { ...DEFAULT_SETTINGS, unitSystem },
  };
}

function houseWall(id: string, widthMm: number, heightMm = 9 * FT): Wall {
  return {
    id: asElementId(id),
    kind: "wall",
    classId: "arch.wall",
    version: 1,
    authoredRev: {},
    start: { x: 0, y: 0 },
    end: { x: widthMm, y: 0 },
    thickness: 150,
    height: heightMm,
    wallType: "Exterior 2x6",
    placement: {
      kind: "line",
      levelId: LEVEL_DECK.id,
      start: { x: 0, y: 0 },
      end: { x: widthMm, y: 0 },
      startOffsetMm: 0,
      endOffsetMm: 0,
      lateral: "center",
      vertical: "bottom",
    },
  };
}

function deckSlab(
  id: string,
  widthMm: number,
  spanMm: number,
  values: Readonly<Record<string, string | number | boolean>> = {},
  levelId: string = LEVEL_DECK.id,
  outline: readonly Vec2[] = rectOutline(widthMm, spanMm),
): Slab {
  return {
    id: asElementId(id),
    kind: "slab",
    classId: "arch.slab",
    version: 1,
    authoredRev: {},
    outline,
    thickness: 140,
    placement: { kind: "area", levelId: asElementId(levelId), outline, offsetMm: 0, vertical: "top" },
    values: {
      [DECK_PARAM.isWoodDeck]: true,
      ...values,
    },
  };
}

function stairEl(
  id: string,
  start: Vec2,
  end: Vec2,
  widthMm: number,
  values: Readonly<Record<string, string | number | boolean>> = {},
  options: {
    readonly levelId?: string;
    readonly topLevelId?: string;
    readonly risers?: number;
    readonly arrivalSlabId?: string;
  } = {},
): BimElement {
  const el: StoredAddOnElement<{
    readonly id: string;
    readonly kind: typeof ARCH_STAIR_KIND;
    readonly levelId: string;
    readonly topLevelId?: string;
    readonly start: Vec2;
    readonly end: Vec2;
    readonly widthMm: number;
    readonly risers?: number;
  }> = {
    id: asElementId(id),
    kind: ARCH_STAIR_KIND,
    classId: "arch.stair",
    version: 1,
    authoredRev: {},
    levelId: options.levelId ?? LEVEL_GRADE.id,
    ...(options.topLevelId ? { topLevelId: options.topLevelId } : { topLevelId: LEVEL_DECK.id }),
    start,
    end,
    widthMm,
    ...(options.risers !== undefined ? { risers: options.risers } : {}),
    values: { ...values, ...(options.arrivalSlabId ? { "architecture.arrival_slab": options.arrivalSlabId } : {}) },
  };
  return el;
}

function railingEl(
  id: string,
  points: readonly Vec2[],
  heightMm: number,
  levelId: string = LEVEL_DECK.id,
): BimElement {
  const start = points[0] ?? { x: 0, y: 0 };
  const end = points[points.length - 1] ?? start;
  const el: StoredAddOnElement<{
    readonly id: string;
    readonly kind: typeof ARCH_RAILING_KIND;
    readonly levelId: string;
    readonly start: Vec2;
    readonly end: Vec2;
    readonly points: readonly Vec2[];
    readonly heightMm: number;
  }> = {
    id: asElementId(id),
    kind: ARCH_RAILING_KIND,
    classId: "arch.railing",
    version: 1,
    authoredRev: {},
    levelId,
    start,
    end,
    points,
    heightMm,
    values: { "architecture.railing_height_mm": heightMm },
  };
  return el;
}

const BANNED_RE = /\b(licensed|sealed|certified|by a PE|engineered design required)\b/i;

function buildLedgerCompositeScene(widthFt: number, spanFt: number, stairWidthIn = 48): ModelState {
  const widthMm = widthFt * FT;
  const spanMm = spanFt * FT;
  const deck = deckSlab("deck_1", widthMm, spanMm, {
    [DECK_PARAM.deckAttachment]: "ledger",
    [DECK_PARAM.deckingMaterial]: "composite",
    [DECK_PARAM.deckHeightAboveGradeMm]: 28 * IN,
    [DECK_PARAM.deckJoistSpacingMm]: 16 * IN,
    [DECK_PARAM.deckJoistStockLengthMm]: 16 * FT,
    [DECK_PARAM.deckBeamPlies]: 2,
    [DECK_PARAM.deckFootingDiameterMm]: 16 * IN,
    [DECK_PARAM.deckFootingDepthMm]: 36 * IN,
    [DECK_PARAM.deckingBoardWidthMm]: 5.5 * IN,
    [DECK_PARAM.deckingGapMm]: 0.1875 * IN,
    [DECK_PARAM.deckingStockLengthMm]: 16 * FT,
    [DECK_PARAM.deckingPictureFrame]: true,
    [DECK_PARAM.deckingAngleDeg]: 0,
    [DECK_PARAM.deckWastePct]: 10,
    [DECK_PARAM.ledgerFlashingSpecified]: true,
  });
  const stair = stairEl(
    "stair_1",
    { x: widthMm / 2, y: spanMm + 33 * IN },
    { x: widthMm / 2, y: spanMm },
    stairWidthIn * IN,
    {
      [DECK_PARAM.stairStringerSpacingMm]: 12 * IN,
      [DECK_PARAM.stairTreadBoardsPerStep]: 2,
      "architecture.risers": 4,
      "architecture.tread_depth_mm": 11 * IN,
    },
    { arrivalSlabId: "deck_1" },
  );
  return modelOf([LEVEL_GRADE, LEVEL_DECK, houseWall("w_house", widthMm), deck, stair]);
}

describe("bim-pack-residential decks slice", () => {
  it("passes runPackConformance and registers residential.deck_porch across slab, stair, and roof", () => {
    const conformance = runPackConformance(testDeckPack);
    expect(conformance.problems).toEqual([]);
    expect(conformance.ok).toBe(true);

    const fields = packFieldRegistry(packSet);
    expect(fields.field("arch.slab", DECK_PARAM.isWoodDeck)).toBeDefined();
    expect(fields.field("arch.slab", DECK_PARAM.deckAttachment)).toBeDefined();
    expect(fields.field("arch.slab", DECK_PARAM.deckingPictureFrame)).toBeDefined();
    expect(fields.field("arch.slab", DECK_PARAM.ledgerFlashingSpecified)).toBeDefined();
    expect(fields.field("arch.stair", DECK_PARAM.stairStringerSpacingMm)).toBeDefined();
    expect(fields.field("arch.stair", DECK_PARAM.stairTreadBoardsPerStep)).toBeDefined();
    expect(fields.field("arch.roof", DECK_PARAM.isWoodDeck)).toBeDefined();
    expect(fields.field("arch.roof", DECK_PARAM.deckPostCount)).toBeDefined();
  });

  it("registers residential.deck_takeoff read and refuses invalid inputs", () => {
    const read = packSet.items(PACK_READ_POINT).find((r) => r.id === DECK_TAKEOFF_READ_ID);
    expect(read).toBeDefined();
    const refused = read?.run(modelOf([LEVEL_GRADE]), { joistSpacingMm: -50, unknownFlag: true });
    expect(refused).toMatchObject({ refused: expect.stringContaining("joistSpacingMm") });
    const model = modelOf([LEVEL_GRADE, LEVEL_DECK, deckSlab("deck", 16 * FT, 12 * FT)]);
    expect(read?.run(model, { joistStockLengthMm: 0.01 })).toMatchObject({ refused: expect.stringContaining("stock cuts") });
  });

  it("recomputes joists, hangers, composite cut-stock boards, stringers, and footing CY when resizing 12x16 to 14x20", () => {
    // buildLedgerCompositeScene uses (widthFt along house, spanFt projection) -> 16x12 and 20x14
    const smallModel = buildLedgerCompositeScene(16, 12, 48);
    const largeModel = buildLedgerCompositeScene(20, 14, 60);

    const small = computeDeckTakeoff(smallModel.elements);
    const large = computeDeckTakeoff(largeModel.elements);

    const d1 = small.decks[0];
    const d2 = large.decks[0];
    const s1 = small.stairs[0];
    const s2 = large.stairs[0];
    expect(d1).toBeDefined();
    expect(d2).toBeDefined();
    expect(s1).toBeDefined();
    expect(s2).toBeDefined();

    // 16 ft along house x 12 ft projection = 192 ft² -> 20 ft x 14 ft = 280 ft²
    expect(d1?.areaFt2).toBeCloseTo(192, 1);
    expect(d2?.areaFt2).toBeCloseTo(280, 1);

    // Joists @ 16" o.c.: 16 ft -> 12 bays (11 interior + 2 end rim), 20 ft -> 15 bays (14 interior + 2 end rim)
    expect(d1?.fieldJoistCount).toBe(11);
    expect(d1?.totalJoistCount).toBe(13);
    expect(d1?.joists.stickCount).toBe(11);
    expect(d1?.rimAndLedger.stickCount).toBe(3); // 16 ft band + 12 ft + 12 ft end rims
    expect(d1?.hardware.joistHangerCount).toBe(22);
    expect(d1?.hardware.beamSeatCount).toBe(0);
    expect(d1?.hardware.hurricaneTieCount).toBe(11);
    expect(d1?.pictureFrameBlocking).not.toBeNull();

    expect(d2?.fieldJoistCount).toBe(14);
    expect(d2?.totalJoistCount).toBe(16);
    expect(d2?.joists.stickCount).toBe(14);
    expect(d2?.rimAndLedger.stickCount).toBe(4); // 20 ft band split (16+4) + two 14 ft end rims
    expect(d2?.hardware.joistHangerCount).toBe(28);
    expect(d2?.hardware.beamSeatCount).toBe(0);
    expect(d2?.hardware.hurricaneTieCount).toBe(14);
    expect(d2?.pictureFrameBlocking?.netMm).toBeGreaterThan(d1?.pictureFrameBlocking?.netMm ?? 0);

    // Composite picture-frame border & field cut-stock boards
    expect(d1?.decking.borderBoards?.stickCount).toBe(4); // 16, 16, 12, 12 ft
    expect(d2?.decking.borderBoards?.stickCount).toBe(5); // 20, 20 (16+4 each), 14, 14 ft -> 5 sticks
    expect(d2?.decking.fieldBoards.stickCount).toBeGreaterThan(d1?.decking.fieldBoards.stickCount ?? 0);
    expect(d2?.decking.totalStickCount).toBeGreaterThan(d1?.decking.totalStickCount ?? 0);
    expect(d1?.decking.fieldBoards.least).toBe(true);
    expect(d1?.hardware.hiddenClipCount).toBeGreaterThan(0);
    expect(d2?.hardware.hiddenClipCount).toBeGreaterThan(d1?.hardware.hiddenClipCount ?? 0);

    // Footing volume CY: 3 posts (16 ft / 8 ft + 1) -> 4 posts (20 ft / 8 ft + 1)
    const singlePierCy = (Math.PI * (8 / 12) ** 2 * 3) / 27;
    expect(d1?.posts.count).toBe(3);
    expect(d1?.footings.volumeCy).toBeCloseTo(3 * singlePierCy, 3);
    expect(d2?.posts.count).toBe(4);
    expect(d2?.footings.volumeCy).toBeCloseTo(4 * singlePierCy, 3);
    expect(d2?.footings.bags80Lb).toBeGreaterThan(d1?.footings.bags80Lb ?? 0);

    // Exterior 4-riser stair: 48" @ 12" -> 5 stringers; 60" @ 12" -> 6 stringers
    expect(s1?.risers).toBe(4);
    expect(s1?.treads).toBe(3);
    expect(s1?.stringerCount).toBe(5);
    expect(s2?.stringerCount).toBe(6);
    expect(s1?.stringerLengthMm).toBeCloseTo(Math.hypot(28 * IN, 33 * IN) + 12 * IN, 1);
    expect(s1?.treadBoards.pieces.reduce((n, p) => n + p.count, 0)).toBe(6); // 3 treads * 2 boards
    expect(s1?.riserBoards.pieces.reduce((n, p) => n + p.count, 0)).toBe(4); // 4 risers
    expect(s2?.treadBoards.netMm).toBeGreaterThan(s1?.treadBoards.netMm ?? 0);
  });

  it("handles freestanding decks, slab cutouts, and 45-degree decking angles", () => {
    const fsDeck = deckSlab("deck_fs", 16 * FT, 12 * FT, {
      [DECK_PARAM.deckAttachment]: "freestanding",
      [DECK_PARAM.deckingMaterial]: "wood",
      [DECK_PARAM.deckingAngleDeg]: 45,
      [DECK_PARAM.deckJoistSpacingMm]: 16 * IN,
      [DECK_PARAM.deckFootingDiameterMm]: 16 * IN,
      [DECK_PARAM.deckFootingDepthMm]: 36 * IN,
    });
    const noVoidRes = computeDeckTakeoff(modelOf([LEVEL_DECK, fsDeck]).elements).decks[0];
    expect(noVoidRes?.beam.beamLineCount).toBe(2);
    expect(noVoidRes?.hardware.joistHangerCount).toBe(noVoidRes?.fieldJoistCount);
    expect(noVoidRes?.hardware.beamSeatCount).toBe(noVoidRes?.fieldJoistCount);
    expect(noVoidRes?.hardware.hurricaneTieCount).toBe((noVoidRes?.fieldJoistCount ?? 0) * 2);
    expect(noVoidRes?.hardware.hiddenClipCount).toBe(0);
    expect(noVoidRes?.hardware.deckScrewCount).toBeGreaterThan(0);
    expect(noVoidRes?.posts.count).toBe(6);
    expect(noVoidRes?.decking.angleDeg).toBe(45);
    expect(noVoidRes?.decking.fieldBoards.stickCount).toBeGreaterThan(0);

    const holeRing: readonly Vec2[] = [
      { x: 6 * FT, y: 4 * FT },
      { x: 10 * FT, y: 4 * FT },
      { x: 10 * FT, y: 8 * FT },
      { x: 6 * FT, y: 8 * FT },
    ];
    const holeDeck: Slab = {
      ...fsDeck,
      placement: {
        kind: "area",
        levelId: LEVEL_DECK.id,
        outline: fsDeck.outline,
        holes: [holeRing],
        offsetMm: 0,
        vertical: "top",
      },
    };
    const withHoleRes = computeDeckTakeoff(modelOf([LEVEL_DECK, holeDeck]).elements).decks[0];
    expect(withHoleRes?.holeCount).toBe(1);
    expect(withHoleRes?.areaFt2).toBeCloseTo(176, 1);
    expect(withHoleRes?.decking.fieldBoards.netMm).toBeLessThan(noVoidRes?.decking.fieldBoards.netMm ?? 0);
  });

  it("runs deck_footing_sizing calc accurately and honors snow load over live load", () => {
    const res = runPackCalc(packSet, {
      calc: DECK_FOOTING_CALC_ID,
      inputs: DECK_FOOTING_SIZING_EXAMPLE,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const val = (k: string) => res.run.values.find((v) => v.key === k)?.value;
    expect(val("axial_post_load")).toBe(2400);
    expect(val("required_area")).toBe(1.6);
    expect(val("min_circular_diameter")).toBe(18);
    expect(val("min_square_side")).toBe(16);
    const expectedFt3 = Math.PI * (18 / 24) ** 2 * (42 / 12);
    expect(Number(val("concrete_volume_ft3"))).toBeCloseTo(expectedFt3, 1);
    expect(Number(val("concrete_volume_cy"))).toBeCloseTo(expectedFt3 / 27, 3);
    expect(val("bags_80lb")).toBe(Math.ceil((expectedFt3 * 1.05) / 0.6));

    const combinedText = [
      ...res.run.steps.map((s) => s.detail),
      ...res.run.issues.map((i) => i.message),
    ].join(" ");
    expect(combinedText).not.toMatch(BANNED_RE);

    const snow = runPackCalc(packSet, {
      calc: DECK_FOOTING_CALC_ID,
      inputs: { ...DECK_FOOTING_SIZING_EXAMPLE, snow_load_psf: 70 },
    });
    expect(snow.ok).toBe(true);
    if (!snow.ok) return;
    expect(snow.run.values.find((v) => v.key === "axial_post_load")?.value).toBe(3840);
    expect(snow.run.values.find((v) => v.key === "min_circular_diameter")?.value).toBe(22);
  });

  it("enforces deck_guard_required with stair opening gaps, house wall, and display units", () => {
    const widthMm = 16 * FT;
    const spanMm = 12 * FT;
    const tallDeck = deckSlab("d_tall", widthMm, spanMm, {
      [DECK_PARAM.deckAttachment]: "ledger",
      [DECK_PARAM.deckHeightAboveGradeMm]: 36 * IN,
      [DECK_PARAM.ledgerFlashingSpecified]: true,
    });
    const stair = stairEl(
      "st_guard",
      { x: 8 * FT, y: spanMm + 44 * IN },
      { x: 8 * FT, y: spanMm },
      48 * IN,
      { "architecture.risers": 5, "architecture.tread_depth_mm": 11 * IN },
      { arrivalSlabId: "d_tall" },
    );
    const levelTall: Level = { ...LEVEL_DECK, elevationMm: 36 * IN };

    // Negative: unguarded tall deck (imperial + metric messages)
    const bareModel = modelOf([LEVEL_GRADE, levelTall, houseWall("w_house", widthMm), tallDeck, stair]);
    const bareFindings = withPackSet(packSet, () => runPackLint(bareModel, packSet));
    const guardErr = bareFindings.find((f) => f.rule === DECK_LINT.guardRequired);
    expect(guardErr?.severity).toBe("error");
    expect(guardErr?.message).toContain("3'-0\"");
    expect(guardErr?.message).not.toMatch(BANNED_RE);

    const metricFindings = withPackSet(packSet, () =>
      runPackLint({ ...bareModel, settings: { ...bareModel.settings, unitSystem: "metric" } }, packSet),
    );
    expect(metricFindings.find((f) => f.rule === DECK_LINT.guardRequired)?.message).toContain("914 mm");

    // Negative: undersized 30 in. railing
    const shortRail = railingEl("r_short", [{ x: 0, y: 0 }, { x: 0, y: spanMm }], 30 * IN);
    const shortFindings = withPackSet(packSet, () =>
      runPackLint(modelOf([LEVEL_GRADE, levelTall, houseWall("w_house", widthMm), tallDeck, stair, shortRail]), packSet),
    );
    expect(shortFindings.find((f) => f.rule === DECK_LINT.guardRequired)?.message).toContain("r_short");

    // Positive: 36 in. railings on 3 open sides leaving exact 48" stair gap at x=6..10 ft on outer edge
    const rWest = railingEl("r_w", [{ x: 0, y: 0 }, { x: 0, y: spanMm }], 36 * IN);
    const rEast = railingEl("r_e", [{ x: widthMm, y: 0 }, { x: widthMm, y: spanMm }], 36 * IN);
    const rOuterL = railingEl("r_ol", [{ x: 0, y: spanMm }, { x: 6 * FT, y: spanMm }], 36 * IN);
    const rOuterR = railingEl("r_or", [{ x: 10 * FT, y: spanMm }, { x: widthMm, y: spanMm }], 36 * IN);
    const guardedFindings = withPackSet(packSet, () =>
      runPackLint(modelOf([LEVEL_GRADE, levelTall, houseWall("w_house", widthMm), tallDeck, stair, rWest, rEast, rOuterL, rOuterR]), packSet),
    );
    expect(guardedFindings.filter((f) => f.rule === DECK_LINT.guardRequired)).toEqual([]);

    const atWrongHeight = (wall: Wall, rail: BimElement, flight: BimElement) => runPackLint(
      modelOf([LEVEL_GRADE, levelTall, wall, tallDeck, flight, rail, rEast, rOuterL, rOuterR]), packSet,
    ).filter((f) => f.rule === DECK_LINT.guardRequired);
    const house = houseWall("w_house", widthMm);
    if (rWest.kind !== ARCH_RAILING_KIND) throw new Error("Expected railing");
    const lowRail = { ...rWest, heightMm: 1000, baseOffsetMm: -1000, values: { "architecture.railing_height_mm": 1000 } };
    expect(atWrongHeight(house, lowRail, stair)).toHaveLength(1);
    const highRail = { ...lowRail, baseOffsetMm: 1000 };
    expect(atWrongHeight(house, highRail, stair)).toHaveLength(1);
    if (house.placement?.kind !== "line") throw new Error("Missing test wall placement");
    const highWall = { ...house, placement: { ...house.placement, startOffsetMm: 1500, endOffsetMm: 1500 } };
    expect(atWrongHeight(highWall, rWest, stair)).toHaveLength(1);
    const wrongFlight = { ...stair, topLevelId: LEVEL_GRADE.id };
    expect(atWrongHeight(house, rWest, wrongFlight)).toHaveLength(1);

    // Positive: low deck <= 30 in. needs no guard
    const lowDeck = deckSlab("d_low", widthMm, spanMm, {
      [DECK_PARAM.deckAttachment]: "ledger",
      [DECK_PARAM.deckHeightAboveGradeMm]: 24 * IN,
      [DECK_PARAM.ledgerFlashingSpecified]: true,
    });
    const lowFindings = withPackSet(packSet, () => runPackLint(modelOf([LEVEL_GRADE, LEVEL_DECK, lowDeck]), packSet));
    expect(lowFindings.filter((f) => f.rule === DECK_LINT.guardRequired)).toEqual([]);
  });

  it("enforces deck_ledger_flashing on ledger decks only", () => {
    const missing = deckSlab("d_no_flash", 16 * FT, 12 * FT, {
      [DECK_PARAM.deckAttachment]: "ledger",
    });
    const ok = deckSlab("d_flash", 16 * FT, 12 * FT, {
      [DECK_PARAM.deckAttachment]: "ledger",
      [DECK_PARAM.ledgerFlashingSpecified]: true,
    });
    const free = deckSlab("d_free", 16 * FT, 12 * FT, {
      [DECK_PARAM.deckAttachment]: "freestanding",
    });
    const findings = withPackSet(packSet, () => runPackLint(modelOf([LEVEL_DECK, missing, ok, free]), packSet));
    const flashing = findings.filter((f) => f.rule === DECK_LINT.ledgerFlashing);
    expect(flashing).toHaveLength(1);
    expect(flashing[0]?.elementIds).toContain("d_no_flash");
    expect(flashing[0]?.severity).toBe("warning");
    expect(flashing[0]?.message).not.toMatch(BANNED_RE);
  });

  it("enforces deck_stair_stringers for riser, tread, and composite/stated stringer spacing", () => {
    const compDeck = deckSlab("d_comp", 16 * FT, 12 * FT, {
      [DECK_PARAM.deckingMaterial]: "composite",
      [DECK_PARAM.ledgerFlashingSpecified]: true,
    });
    const badRiser = stairEl(
      "st_riser",
      { x: 25 * FT, y: 0 },
      { x: 25 * FT, y: 30 * IN },
      48 * IN,
      {
        [DECK_PARAM.isWoodDeck]: true,
        [DECK_PARAM.stairStringerSpacingMm]: 16 * IN,
        "architecture.risers": 3, // 28 / 3 = 9.33 in > 7.75 in
        "architecture.tread_depth_mm": 11 * IN,
      },
    );
    const badTread = stairEl(
      "st_tread",
      { x: 30 * FT, y: 0 },
      { x: 30 * FT, y: 27 * IN },
      48 * IN,
      {
        [DECK_PARAM.isWoodDeck]: true,
        "architecture.risers": 4,
        "architecture.tread_depth_mm": 9 * IN, // < 10 in
      },
    );
    const badCompSpacing = stairEl(
      "st_comp_sp",
      { x: 8 * FT, y: 12 * FT + 33 * IN },
      { x: 8 * FT, y: 12 * FT },
      48 * IN,
      {
        [DECK_PARAM.stairStringerSpacingMm]: 16 * IN, // > 12 in composite limit
        "architecture.risers": 4,
        "architecture.tread_depth_mm": 11 * IN,
      },
      { arrivalSlabId: "d_comp" },
    );
    const badStatedSpan = stairEl(
      "st_stated",
      { x: 35 * FT, y: 0 },
      { x: 35 * FT, y: 33 * IN },
      48 * IN,
      {
        [DECK_PARAM.isWoodDeck]: true,
        [DECK_PARAM.stairMaxTreadSpanMm]: 12 * IN,
        [DECK_PARAM.stairStringerSpacingMm]: 14 * IN,
        "architecture.risers": 4,
        "architecture.tread_depth_mm": 11 * IN,
      },
    );
    const goodComp = stairEl(
      "st_ok",
      { x: 2 * FT, y: 12 * FT + 33 * IN },
      { x: 2 * FT, y: 12 * FT },
      48 * IN,
      {
        [DECK_PARAM.deckingMaterial]: "composite",
        [DECK_PARAM.stairStringerSpacingMm]: 12 * IN,
        "architecture.risers": 4,
        "architecture.tread_depth_mm": 11 * IN,
      },
      { arrivalSlabId: "d_comp" },
    );

    const findings = withPackSet(packSet, () =>
      runPackLint(modelOf([LEVEL_GRADE, LEVEL_DECK, compDeck, badRiser, badTread, badCompSpacing, badStatedSpan, goodComp]), packSet),
    );
    const stairErrs = findings.filter((f) => f.rule === DECK_LINT.stairStringers);
    expect(stairErrs).toHaveLength(4);
    expect(stairErrs.some((f) => f.elementIds.includes("st_riser"))).toBe(true);
    expect(stairErrs.some((f) => f.elementIds.includes("st_tread"))).toBe(true);
    expect(stairErrs.some((f) => f.elementIds.includes("st_comp_sp"))).toBe(true);
    expect(stairErrs.some((f) => f.elementIds.includes("st_stated"))).toBe(true);
    expect(stairErrs.some((f) => f.elementIds.includes("st_ok"))).toBe(false);
    for (const err of stairErrs) {
      expect(err.severity).toBe("error");
      expect(err.message).not.toMatch(BANNED_RE);
    }
  });
});

it("covers a final 50 mm strip and refuses a non-advancing board pitch", () => {
  const deck = (width: number) => deckSlab("d", 4000, 3050, {
    [DECK_PARAM.deckingBoardWidthMm]: width, [DECK_PARAM.deckingGapMm]: 0,
  });
  expect(computeDeckTakeoff(modelOf([LEVEL_DECK, deck(150)]).elements).decks[0]?.decking.fieldBoards.netMm).toBe(21 * 4000);
  expect(() => computeDeckTakeoff(modelOf([LEVEL_DECK, deck(0)]).elements)).toThrow(/board width/);
});

it("keeps stringer bays within 406.4 mm and orders the flights separately from the landing", () => {
  const top = { ...LEVEL_DECK, elevationMm: 2100 };
  const flight = (landing: number) => stairEl("stair", { x: 0, y: 0 }, { x: 3800, y: 0 }, 1200, {
    [DECK_PARAM.isWoodDeck]: true, [DECK_PARAM.stairStringerSpacingMm]: 406.4,
    "architecture.landing_depth_mm": landing,
  });
  const takeoff = (depth: number) => computeDeckTakeoff(modelOf([LEVEL_GRADE, top, flight(depth)]).elements).stairs[0];
  expect(takeoff(0)).toMatchObject({ risers: 12, stringerCount: 4 });
  expect(takeoff(1000)).toMatchObject({ treads: 10, risers: 12, treadMm: 280, totalRunMm: 2800, stringerCount: 8 });
});

it("sizes from unrounded bearing area just beyond a 12 inch square", () => {
  const size = (area: number) => {
    const result = runPackCalc(packSet, { calc: DECK_FOOTING_CALC_ID,
      inputs: { tributary_area_ft2: area, soil_bearing_psf: 1500, frost_depth_in: 36 } });
    if (!result.ok) throw new Error("Footing sizing failed");
    return result.run.detail;
  };
  expect(size(30)).toMatchObject({ minSquareSideIn: 12 });
  expect(size(30.001)).toMatchObject({ minSquareSideIn: 13 });
});

const lintOf = (elements: readonly BimElement[]) =>
  withPackSet(packSet, () => runPackLint(modelOf(elements), packSet));

it("counts a wall or railing that runs well past a deck edge, but not one that stops short of it", () => {
  const top = { ...LEVEL_DECK, elevationMm: 36 * IN };
  const outline: readonly Vec2[] = [
    { x: 14 * FT, y: 0 },
    { x: 26 * FT, y: 0 },
    { x: 26 * FT, y: 10 * FT },
    { x: 14 * FT, y: 10 * FT },
  ];
  const deck = deckSlab("d", 12 * FT, 10 * FT, { [DECK_PARAM.deckHeightAboveGradeMm]: 36 * IN }, LEVEL_DECK.id, outline);
  const west = railingEl("r_w", [{ x: 14 * FT, y: 0 }, { x: 14 * FT, y: 10 * FT }], 36 * IN);
  const east = railingEl("r_e", [{ x: 26 * FT, y: 0 }, { x: 26 * FT, y: 10 * FT }], 36 * IN);
  const outer = railingEl("r_o", [{ x: 14 * FT, y: 10 * FT }, { x: 26 * FT, y: 10 * FT }], 36 * IN);
  const longOuter = railingEl("r_o", [{ x: 0, y: 10 * FT }, { x: 40 * FT, y: 10 * FT }], 36 * IN);
  const guard = (wall: Wall, front: BimElement) =>
    lintOf([LEVEL_GRADE, top, wall, deck, west, east, front]).filter((f) => f.rule === DECK_LINT.guardRequired);

  expect(guard(houseWall("w", 40 * FT), outer)).toEqual([]);
  expect(guard(houseWall("w", 40 * FT), longOuter)).toEqual([]);

  // Standard 8 in. residential porch/deck step-down below the interior house floor (rim joist behind step).
  const baseWall = houseWall("w", 40 * FT);
  const stepDownWall: Wall = baseWall.placement?.kind === "line"
    ? { ...baseWall, placement: { ...baseWall.placement, startOffsetMm: 8 * IN, endOffsetMm: 8 * IN } }
    : baseWall;
  expect(guard(stepDownWall, outer)).toEqual([]);

  // Stepped wall profile dropping to 475 mm across part of the deck edge must fail guard screening.
  const lowStepWall: Wall = {
    ...baseWall,
    bodyProfile: [
      { atMm: 0, baseMm: 0, topMm: 9 * FT },
      { atMm: 18 * FT, baseMm: 0, topMm: 9 * FT },
      { atMm: 18 * FT, baseMm: 0, topMm: 475 },
      { atMm: 22 * FT, baseMm: 0, topMm: 475 },
      { atMm: 22 * FT, baseMm: 0, topMm: 9 * FT },
      { atMm: 40 * FT, baseMm: 0, topMm: 9 * FT },
    ],
  };
  expect(guard(lowStepWall, outer)).toHaveLength(1);

  // Unrelated upper-storey wall in plan must not hijack ledger detection on a lower deck.
  const upperLevel: Level = { id: asElementId("lv_upper"), kind: "level", version: 1, authoredRev: {}, name: "Upper", elevationMm: 20 * FT };
  const upperWall: Wall = baseWall.placement?.kind === "line"
    ? { ...baseWall, id: asElementId("w_upper"), start: { x: 14 * FT, y: 0 }, end: { x: 14 * FT, y: 10 * FT }, placement: { ...baseWall.placement, levelId: upperLevel.id, start: { x: 14 * FT, y: 0 }, end: { x: 14 * FT, y: 10 * FT } } }
    : baseWall;
  const withoutUpper = computeDeckTakeoff(modelOf([top, baseWall, deck]).elements).decks[0];
  const withUpper = computeDeckTakeoff(modelOf([top, upperLevel, baseWall, upperWall, deck]).elements).decks[0];
  expect(withUpper?.fieldJoistCount).toBe(withoutUpper?.fieldJoistCount);

  // 3 degrees out of parallel: against the deck, but over 300 mm off its line at the wall's far ends.
  const askew = { ...houseWall("w", 40 * FT), start: { x: 0, y: -1.05 * FT }, end: { x: 40 * FT, y: 1.05 * FT } };
  expect(guard(askew, outer)).toEqual([]);

  const beside = { ...houseWall("w", 40 * FT), start: { x: 30 * FT, y: 0 } };
  const findings = guard(beside, outer);
  expect(findings).toHaveLength(1);
  expect(findings[0]?.message).toContain("12'-0\" (edge 1)");
});

it("checks nothing on a demolished deck and its demolished stair and railings", () => {
  const top = { ...LEVEL_DECK, elevationMm: 36 * IN };
  const parts: readonly BimElement[] = [
    deckSlab("d", 16 * FT, 12 * FT, { [DECK_PARAM.deckHeightAboveGradeMm]: 36 * IN }),
    railingEl("r", [{ x: 0, y: 0 }, { x: 0, y: 12 * FT }], 36 * IN),
    stairEl("st", { x: 8 * FT, y: 12 * FT + 33 * IN }, { x: 8 * FT, y: 12 * FT }, 48 * IN,
      { "architecture.risers": 3, [DECK_PARAM.isWoodDeck]: true }, { arrivalSlabId: "d" }),
  ];
  const rulesFired = (elements: readonly BimElement[]) =>
    lintOf([LEVEL_GRADE, top, ...elements]).map((f) => f.rule)
      .filter((rule) => Object.values<string>(DECK_LINT).includes(rule)).sort();

  expect(rulesFired(parts)).toEqual([DECK_LINT.guardRequired, DECK_LINT.ledgerFlashing, DECK_LINT.stairStringers]);
  expect(rulesFired(parts.map((el) => ({ ...el, phaseDemolished: "phase-new" })))).toEqual([]);
});

it("takes a stair's tread only from the Architecture tread parameter", () => {
  const stair = stairEl("st", { x: 0, y: 0 }, { x: 33 * IN, y: 0 }, 48 * IN, { [DECK_PARAM.isWoodDeck]: true });
  const drifted = { ...stair, treadMm: 500 };
  const takeoff = (el: BimElement) => computeDeckTakeoff(modelOf([LEVEL_GRADE, LEVEL_DECK, el]).elements).stairs;
  expect(takeoff(stair)).toHaveLength(1);
  expect(takeoff(drifted)).toEqual(takeoff(stair));
});

const joistsOf = (outline: readonly Vec2[]) => {
  const deck = deckSlab("d", 0, 0, {}, LEVEL_DECK.id, outline);
  const takeoff = computeDeckTakeoff(modelOf([LEVEL_DECK, houseWall("w", 16 * FT), deck]).elements).decks[0];
  return {
    fieldJoistCount: takeoff?.fieldJoistCount,
    lengthsIn: takeoff?.joists.pieces.flatMap((p) => Array.from({ length: p.count }, () => Math.round((p.lengthMm / IN) * 100) / 100)),
  };
};

it("cuts each joist of an out-of-square deck to its own length, one per joist line", () => {
  // 8 ft ledger, 6 ft deep at one end and 10 ft at the other: 6 ft + half the distance along the ledger.
  expect(joistsOf([{ x: 0, y: 0 }, { x: 96 * IN, y: 0 }, { x: 96 * IN, y: 120 * IN }, { x: 0, y: 72 * IN }]))
    .toEqual({ fieldJoistCount: 5, lengthsIn: [80, 88, 96, 104, 112] });

  // One corner of a 16 ft x 12 ft deck pulled 4.8 in out of square: the same 11 joists as the rectangle.
  const skewed = joistsOf([{ x: 0, y: 0 }, { x: 192 * IN, y: 0 }, { x: 192 * IN, y: 144 * IN }, { x: 0, y: 148.8 * IN }]);
  expect(skewed.fieldJoistCount).toBe(11);
  expect(skewed.lengthsIn).toEqual([148.4, 148, 147.6, 147.2, 146.8, 146.4, 146, 145.6, 145.2, 144.8, 144.4]);
});

it("orders a rotated rectangular deck the same as an axis-aligned one", () => {
  const turn = (p: Vec2): Vec2 => {
    const c = Math.cos(Math.PI / 6);
    const s = Math.sin(Math.PI / 6);
    return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
  };
  const takeoff = (outline: readonly Vec2[]) =>
    computeDeckTakeoff(modelOf([LEVEL_DECK, deckSlab("d", 0, 0, {}, LEVEL_DECK.id, outline)]).elements);
  const square = takeoff(rectOutline(16 * FT, 12 * FT));
  expect(square.decks[0]?.joists.pieces).toEqual([{ key: "d:joist", lengthMm: 3657.6, count: 11 }]);
  expect(takeoff(rectOutline(16 * FT, 12 * FT).map(turn))).toEqual(square);
});

it("frames a freestanding deck square to its square sides, not along its skewed one", () => {
  // The 16.49 ft sloped side is the longest of the four.
  const outline = [{ x: 0, y: 0 }, { x: 16 * FT, y: 0 }, { x: 16 * FT, y: 12 * FT }, { x: 0, y: 16 * FT }];
  const deck = computeDeckTakeoff(modelOf([LEVEL_DECK, deckSlab("d", 0, 0, {}, LEVEL_DECK.id, outline)]).elements).decks[0];
  expect(deck?.fieldJoistCount).toBe(11);
  expect(joistsOf(outline)).toEqual({
    fieldJoistCount: 11,
    lengthsIn: deck?.joists.pieces.flatMap((p) => Array.from({ length: p.count }, () => Math.round((p.lengthMm / IN) * 100) / 100)),
  });
});

it("applies footing minimums before ordering concrete, including the adopted row when given", () => {
  const size = (extra: Record<string, number>) => {
    const result = runPackCalc(packSet, { calc: DECK_FOOTING_CALC_ID, inputs: { tributary_area_ft2: 5, soil_bearing_psf: 3000, frost_depth_in: 0, ...extra } });
    if (!result.ok) throw new Error("missing footing");
    return result.run.detail;
  };
  expect(size({})).toMatchObject({ minSquareSideIn: 7, minCircularDiameterIn: 8, pierHeightIn: 12 });
  expect(size({ min_round_diameter_in: 12, min_square_side_in: 10 })).toMatchObject({ minSquareSideIn: 10, minCircularDiameterIn: 12, concreteVolumeFt3: 0.79 });
});

it("requests the missing grade rather than clearing a wood deck", () => {
  const unknown = deckSlab("unknown", 10 * FT, 10 * FT);
  expect(lintOf([LEVEL_DECK, unknown]).find((f) => f.rule === DECK_LINT.guardRequired)?.message).toContain("not checked");
});
