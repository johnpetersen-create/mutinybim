/**
 * Opt-in Showcase viaduct for `@permitzip/bim-pack-bridge`.
 *
 * Returns plain command records (no side effects) that build a synthetic 3-span
 * (120 m) curved viaduct baseline — haunched precast hollow box-girder end spans,
 * a double-composite weathering-steel centre span, battered piers, rock-socketed
 * bored piles, pot bearings, and draped 19-strand post-tensioning tendons — plus
 * named check-scenario elements covering every `bridge.*` lint rule.
 *
 * Every value is synthetic. Check loads, bearing reactions and rock data
 * against the project criteria before use.
 */
import { BRIDGE_COMMAND } from "./ids";

export interface BridgeShowcaseOptions {
  /** The host model level on which bridge elements are placed. The commands do not create a level. */
  readonly levelId: string;
  /** Origin shift in millimetres for the alignment start point. Default `{ x: 0, y: -60_000 }` (clear of the building Showcase). */
  readonly origin?: { readonly x: number; readonly y: number };
  /** Prefix for every element id the commands create. Default `"brg"`. */
  readonly idPrefix?: string;
  /**
   * Include named check-scenario elements that trigger each of the seven `bridge.*` lint rules
   * alongside the clean 3-span viaduct baseline. Default `true`.
   */
  readonly includeCheckScenarios?: boolean;
}

/** Key Showcase elements by suffix: what each demonstrates. */
export const BRIDGE_SHOWCASE_ELEMENTS = {
  "al-main": "3D curved viaduct alignment (40 m tangent -> 40 m clothoid -> 40 m R=800 m arc, parabolic crest, Bloss cant)",
  "deck-span-1": "Span 1 haunched precast hollow box-girder deck (C50/60): clean baseline",
  "deck-span-2": "Span 2 double-composite steel-concrete girder span (S355J2W + C50/60): clean baseline",
  "deck-span-3": "Span 3 haunched precast hollow box-girder deck (C50/60): clean baseline",
  "pier-p1": "Battered concrete pier P1 at Ch 40 m: clean baseline",
  "pier-p2": "Battered concrete pier P2 at Ch 80 m: clean baseline",
  "pile-p1-1": "Ø1500 mm bored pile P1-01 with 4.5 m rock socket and 30 mm eccentricity: clean baseline",
  "brg-p2-w": "Longitudinally guided pot bearing BRG-P2-W with +15 mm temperature preset: clean baseline",
  "pt-span-1": "Draped 19-strand Y1860S7 post-tensioning tendon T1-A: clean baseline",
  "pile-chk-1": "Check scenario pile P-CHK-01: shallow rock socket (1.5 m < 3.0 m), 115 mm eccentricity, and missing ISO 19650 asset data",
  "brg-chk-1": "Check scenario bearing BRG-CHK-01: fixed bearing given a non-zero +25 mm preset offset",
  "pt-chk-1": "Check scenario tendon T-CHK-01: 1800 mm fillet and a separate path with estimated curvature below the 5000 mm minimum",
  "deck-chk-clear": "Check scenario low-clearance approach span: soffit headroom below 5500 mm minimum",
  "deck-chk-camber": "Check scenario composite span: soffit deviates 350 mm from design precamber (limit ±25 mm)",
} as const;

const DEEP_OUTER = [
  { x: -5000, y: -3000 },
  { x: 5000, y: -3000 },
  { x: 5000, y: 0 },
  { x: -5000, y: 0 },
] as const;

const MID_OUTER = [
  { x: -5000, y: -2000 },
  { x: 5000, y: -2000 },
  { x: 5000, y: 0 },
  { x: -5000, y: 0 },
] as const;

const DEEP_HOLE = [
  { x: -3500, y: -2400 },
  { x: 3500, y: -2400 },
  { x: 3500, y: -400 },
  { x: -3500, y: -400 },
] as const;

const MID_HOLE = [
  { x: -3500, y: -1500 },
  { x: 3500, y: -1500 },
  { x: 3500, y: -400 },
  { x: -3500, y: -400 },
] as const;

function rectOutline(cx: number, cy: number, halfX: number, halfY: number): { x: number; y: number }[] {
  return [
    { x: cx - halfX, y: cy - halfY },
    { x: cx + halfX, y: cy - halfY },
    { x: cx + halfX, y: cy + halfY },
    { x: cx - halfX, y: cy + halfY },
  ];
}

/**
 * Builds the ordered list of commands that author the Bridge Showcase viaduct.
 * Every call returns fresh objects so callers cannot mutate shared state.
 */
export function bridgeShowcaseCommands(options: BridgeShowcaseOptions): readonly Record<string, unknown>[] {
  const { levelId } = options;
  const ox = options.origin?.x ?? 0;
  const oy = options.origin?.y ?? -60_000;
  const p = options.idPrefix ?? "brg";
  const includeChecks = options.includeCheckScenarios ?? true;
  const id = (suffix: string) => `${p}-${suffix}`;
  const markTag = p === "brg" ? "" : ` [${p}]`;

  // Curves gently northward (+Y, positive radius) so a second opt-in Showcase placed 20 m south stays well clear.
  const commands: Record<string, unknown>[] = [
    {
      type: BRIDGE_COMMAND.createAlignment,
      id: id("al-main"),
      levelId,
      name: `Curved Viaduct Mainline Ch 12+400${markTag}`,
      startStationMm: 12_400_000,
      railHeadDistanceMm: 1500,
      horizontal: [
        { kind: "line", startPoint: { x: ox, y: oy }, startDirectionRad: 0, lengthMm: 40_000 },
        { kind: "clothoid", startPoint: { x: ox + 40_000, y: oy }, startDirectionRad: 0, lengthMm: 40_000, startRadiusMm: 0, endRadiusMm: 800_000 },
        { kind: "circular_arc", startPoint: { x: ox + 79_993, y: oy + 333 }, startDirectionRad: 0.025, lengthMm: 40_000, startRadiusMm: 800_000, endRadiusMm: 800_000 },
      ],
      vertical: [
        { kind: "parabolic_arc", startDistMm: 0, horizontalLengthMm: 120_000, startHeightMm: 10_000, startGradient: 0.012, endGradient: -0.012 },
      ],
      cant: [
        { kind: "constant_cant", startDistMm: 0, horizontalLengthMm: 40_000, startCantLeftMm: 0, endCantLeftMm: 0, startCantRightMm: 0, endCantRightMm: 0 },
        { kind: "bloss_curve", startDistMm: 40_000, horizontalLengthMm: 40_000, startCantLeftMm: 0, endCantLeftMm: 75, startCantRightMm: 0, endCantRightMm: 0 },
        { kind: "constant_cant", startDistMm: 80_000, horizontalLengthMm: 40_000, startCantLeftMm: 75, endCantLeftMm: 75, startCantRightMm: 0, endCantRightMm: 0 },
      ],
      meta: { assetId: "BRG-SC-AL-001", uniclassCode: "Ci_36_10", requireAssetData: true },
    },
    // Span 1 (0..40 m): haunched precast hollow box-girder deck
    {
      type: BRIDGE_COMMAND.createDeckSegment,
      id: id("deck-span-1"),
      levelId,
      name: `Span 1 Precast Hollow Box Girder${markTag}`,
      alignmentId: id("al-main"),
      profileStations: [
        { distanceAlongMm: 0, outer: [...DEEP_OUTER], holes: [[...DEEP_HOLE]] },
        { distanceAlongMm: 20_000, outer: [...MID_OUTER], holes: [[...MID_HOLE]] },
        { distanceAlongMm: 40_000, outer: [...DEEP_OUTER], holes: [[...DEEP_HOLE]] },
      ],
      stepMm: 5000,
      concreteGrade: "C50/60",
      minClearanceMm: 5500,
      groundReferenceElevationMm: 0,
      meta: { assetId: "BRG-SC-DK-001", uniclassCode: "En_20_10", requireAssetData: true },
    },
    // Span 2 (40..80 m): double-composite weathering-steel + concrete deck
    {
      type: BRIDGE_COMMAND.createCompositeGirder,
      id: id("deck-span-2"),
      levelId,
      name: `Span 2 Double-Composite Girder${markTag}`,
      alignmentId: id("al-main"),
      startDistanceMm: 40_000,
      endDistanceMm: 80_000,
      deckWidthMm: 10_000,
      topSlabThicknessMm: 350,
      girderCount: 2,
      webDepthMm: 2200,
      flangeWidthMm: 800,
      doubleCompositeBottomSlabMm: 250,
      steelGrade: "S355J2W",
      concreteGrade: "C50/60",
      shearStudCount: 1600,
      stiffenerSpacingMm: 2000,
      meta: { assetId: "BRG-SC-DK-002", uniclassCode: "En_20_10", requireAssetData: true },
    },
    // Span 3 (80..120 m): curved haunched precast hollow box-girder deck
    {
      type: BRIDGE_COMMAND.createDeckSegment,
      id: id("deck-span-3"),
      levelId,
      name: `Span 3 Curved Precast Hollow Box Girder${markTag}`,
      alignmentId: id("al-main"),
      profileStations: [
        { distanceAlongMm: 80_000, outer: [...DEEP_OUTER], holes: [[...DEEP_HOLE]] },
        { distanceAlongMm: 100_000, outer: [...MID_OUTER], holes: [[...MID_HOLE]] },
        { distanceAlongMm: 120_000, outer: [...DEEP_OUTER], holes: [[...DEEP_HOLE]] },
      ],
      stepMm: 5000,
      concreteGrade: "C50/60",
      minClearanceMm: 5500,
      groundReferenceElevationMm: 0,
      meta: { assetId: "BRG-SC-DK-003", uniclassCode: "En_20_10", requireAssetData: true },
    },
    // Abutments A0 & A3 and battered piers P1 & P2
    {
      type: BRIDGE_COMMAND.placeSubstructure,
      id: id("abut-a0"),
      levelId,
      name: `Abutment A0${markTag}`,
      role: "abutment",
      baseOutlineMm: rectOutline(ox, oy, 1500, 4800),
      baseZMm: 0,
      topZMm: 6750,
      concreteGrade: "C40/50",
      meta: { assetId: "BRG-SC-AB-000", uniclassCode: "En_20_25", requireAssetData: true },
    },
    {
      type: BRIDGE_COMMAND.placeSubstructure,
      id: id("pier-p1"),
      levelId,
      name: `Battered Pier P1${markTag}`,
      role: "pier",
      baseOutlineMm: rectOutline(ox + 40_000, oy, 1400, 4200),
      topOutlineMm: rectOutline(ox + 40_000, oy, 1100, 3800),
      baseZMm: 0,
      topZMm: 7100,
      concreteGrade: "C40/50",
      meta: { assetId: "BRG-SC-PR-001", uniclassCode: "En_20_25", requireAssetData: true },
    },
    {
      type: BRIDGE_COMMAND.placeSubstructure,
      id: id("pier-p2"),
      levelId,
      name: `Battered Pier P2${markTag}`,
      role: "pier",
      baseOutlineMm: rectOutline(ox + 80_000, oy + 333, 1400, 4200),
      topOutlineMm: rectOutline(ox + 80_000, oy + 333, 1100, 3800),
      baseZMm: 0,
      topZMm: 7100,
      concreteGrade: "C40/50",
      meta: { assetId: "BRG-SC-PR-002", uniclassCode: "En_20_25", requireAssetData: true },
    },
    {
      type: BRIDGE_COMMAND.placeSubstructure,
      id: id("abut-a3"),
      levelId,
      name: `Abutment A3${markTag}`,
      role: "abutment",
      baseOutlineMm: rectOutline(ox + 119_940, oy + 2333, 1500, 4800),
      baseZMm: 0,
      topZMm: 6750,
      concreteGrade: "C40/50",
      meta: { assetId: "BRG-SC-AB-003", uniclassCode: "En_20_25", requireAssetData: true },
    },
    // Four Ø1500 mm rock-socketed bored piles (clean baseline)
    {
      type: BRIDGE_COMMAND.placePile,
      id: id("pile-p1-1"),
      levelId,
      mark: "P1-01",
      pileType: "bored",
      xMm: ox + 40_000,
      yMm: oy - 2200,
      cutOffElevationMm: 0,
      designToeElevationMm: -22_000,
      actualToeElevationMm: -22_500,
      diameterMm: 1500,
      rockheadElevationMm: -18_000,
      requiredRockSocketMm: 4000,
      asBuiltEccentricityMm: 30,
      maxEccentricityMm: 75,
      concreteGrade: "C40/50",
      meta: { assetId: "BRG-SC-PL-101", uniclassCode: "En_20_25", requireAssetData: true },
    },
    {
      type: BRIDGE_COMMAND.placePile,
      id: id("pile-p1-2"),
      levelId,
      mark: "P1-02",
      pileType: "bored",
      xMm: ox + 40_000,
      yMm: oy + 2200,
      cutOffElevationMm: 0,
      designToeElevationMm: -22_000,
      actualToeElevationMm: -22_200,
      diameterMm: 1500,
      rockheadElevationMm: -18_000,
      requiredRockSocketMm: 4000,
      asBuiltEccentricityMm: 25,
      maxEccentricityMm: 75,
      concreteGrade: "C40/50",
      meta: { assetId: "BRG-SC-PL-102", uniclassCode: "En_20_25", requireAssetData: true },
    },
    {
      type: BRIDGE_COMMAND.placePile,
      id: id("pile-p2-1"),
      levelId,
      mark: "P2-01",
      pileType: "bored",
      xMm: ox + 80_000,
      yMm: oy - 1867,
      cutOffElevationMm: 0,
      designToeElevationMm: -22_000,
      actualToeElevationMm: -22_400,
      diameterMm: 1500,
      rockheadElevationMm: -18_000,
      requiredRockSocketMm: 4000,
      asBuiltEccentricityMm: 40,
      maxEccentricityMm: 75,
      concreteGrade: "C40/50",
      meta: { assetId: "BRG-SC-PL-201", uniclassCode: "En_20_25", requireAssetData: true },
    },
    {
      type: BRIDGE_COMMAND.placePile,
      id: id("pile-p2-2"),
      levelId,
      mark: "P2-02",
      pileType: "bored",
      xMm: ox + 80_000,
      yMm: oy + 2533,
      cutOffElevationMm: 0,
      designToeElevationMm: -22_000,
      actualToeElevationMm: -22_100,
      diameterMm: 1500,
      rockheadElevationMm: -18_000,
      requiredRockSocketMm: 4000,
      asBuiltEccentricityMm: 20,
      maxEccentricityMm: 75,
      concreteGrade: "C40/50",
      meta: { assetId: "BRG-SC-PL-202", uniclassCode: "En_20_25", requireAssetData: true },
    },
    // Four structural pot bearings on P1 & P2 (clean baseline)
    {
      type: BRIDGE_COMMAND.placeBearing,
      id: id("brg-p1-w"),
      levelId,
      mark: "BRG-P1-W",
      bearingType: "pot",
      dof: "fixed",
      xMm: ox + 40_000,
      yMm: oy - 2500,
      seatingElevationMm: 7100,
      heightMm: 240,
      widthMm: 950,
      lengthMm: 950,
      designLoadKn: 16_000,
      pierId: id("pier-p1"),
      meta: { assetId: "BRG-SC-BR-101", uniclassCode: "Pr_20_85_07", requireAssetData: true },
    },
    {
      type: BRIDGE_COMMAND.placeBearing,
      id: id("brg-p1-e"),
      levelId,
      mark: "BRG-P1-E",
      bearingType: "pot",
      dof: "transverse_guided",
      xMm: ox + 40_000,
      yMm: oy + 2500,
      seatingElevationMm: 7100,
      heightMm: 240,
      widthMm: 950,
      lengthMm: 950,
      designLoadKn: 16_000,
      maxMovementMm: 60,
      pierId: id("pier-p1"),
      meta: { assetId: "BRG-SC-BR-102", uniclassCode: "Pr_20_85_07", requireAssetData: true },
    },
    {
      type: BRIDGE_COMMAND.placeBearing,
      id: id("brg-p2-w"),
      levelId,
      mark: "BRG-P2-W",
      bearingType: "pot",
      dof: "longitudinal_guided",
      xMm: ox + 80_000,
      yMm: oy - 2167,
      seatingElevationMm: 7100,
      heightMm: 240,
      widthMm: 950,
      lengthMm: 950,
      designLoadKn: 15_200,
      presetOffsetMm: 15,
      maxMovementMm: 80,
      pierId: id("pier-p2"),
      meta: { assetId: "BRG-SC-BR-201", uniclassCode: "Pr_20_85_07", requireAssetData: true },
    },
    {
      type: BRIDGE_COMMAND.placeBearing,
      id: id("brg-p2-e"),
      levelId,
      mark: "BRG-P2-E",
      bearingType: "pot",
      dof: "free",
      xMm: ox + 80_000,
      yMm: oy + 2833,
      seatingElevationMm: 7100,
      heightMm: 240,
      widthMm: 950,
      lengthMm: 950,
      designLoadKn: 15_200,
      presetOffsetMm: 15,
      maxMovementMm: 80,
      pierId: id("pier-p2"),
      meta: { assetId: "BRG-SC-BR-202", uniclassCode: "Pr_20_85_07", requireAssetData: true },
    },
    // Two draped 19-strand Y1860S7 post-tensioning tendons (clean baseline)
    {
      type: BRIDGE_COMMAND.placeTendon,
      id: id("pt-span-1"),
      levelId,
      mark: "T1-A",
      paths: [
        {
          radiusMm: 50,
          pointsMm: [
            { x: ox, y: oy - 3800, z: 9200 },
            { x: ox + 20_000, y: oy - 3800, z: 8300 },
            { x: ox + 40_000, y: oy - 3800, z: 9500 },
          ],
        },
      ],
      nominalDiameterMm: 15.7,
      ductDiameterMm: 100,
      strandCount: 19,
      steelGrade: "Y1860S7",
      jackingForceKn: 3800,
      minBendRadiusMm: 5000,
      hostId: id("deck-span-1"),
      meta: { assetId: "BRG-SC-PT-101", uniclassCode: "Pr_20_85_64", requireAssetData: true },
    },
    {
      type: BRIDGE_COMMAND.placeTendon,
      id: id("pt-span-3"),
      levelId,
      mark: "T3-A",
      paths: [
        {
          radiusMm: 50,
          pointsMm: [
            { x: ox + 80_000, y: oy - 3467, z: 9500 },
            { x: ox + 100_000, y: oy - 2700, z: 8400 },
            { x: ox + 119_940, y: oy - 1467, z: 9200 },
          ],
        },
      ],
      nominalDiameterMm: 15.7,
      ductDiameterMm: 100,
      strandCount: 19,
      steelGrade: "Y1860S7",
      jackingForceKn: 3800,
      minBendRadiusMm: 5000,
      hostId: id("deck-span-3"),
      meta: { assetId: "BRG-SC-PT-301", uniclassCode: "Pr_20_85_64", requireAssetData: true },
    },
  ];

  if (includeChecks) {
    // Intentional check scenarios positioned past Abutment A3 (x + 135 m .. x + 165 m)
    // so every bridge.* lint rule is demonstrated without disturbing the clean 3-span viaduct.
    const cx = ox + 135_000;
    const cy = oy + 2500;
    commands.push(
      {
        type: BRIDGE_COMMAND.createAlignment,
        id: id("al-chk"),
        levelId,
        name: `Check Scenario Approach Alignment${markTag}`,
        horizontal: [{ kind: "line", startPoint: { x: cx, y: cy }, startDirectionRad: 0, lengthMm: 30_000 }],
        vertical: [{ kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 30_000, startHeightMm: 7500, startGradient: 0 }],
      },
      // 1. bridge.pile_rock_socket (shallow socket + excessive eccentricity) + bridge.uniclass_asset_data (missing assetId + bad Uniclass)
      {
        type: BRIDGE_COMMAND.placePile,
        id: id("pile-chk-1"),
        levelId,
        mark: "P-CHK-01",
        pileType: "bored",
        xMm: cx + 5000,
        yMm: cy,
        cutOffElevationMm: 0,
        designToeElevationMm: -21_000,
        actualToeElevationMm: -19_500, // 1.5 m socket into -18 m rockhead (< 3.0 m required)
        diameterMm: 1200,
        rockheadElevationMm: -18_000,
        requiredRockSocketMm: 3000,
        asBuiltEccentricityMm: 115, // > 75 mm tolerance
        maxEccentricityMm: 75,
        meta: { uniclassCode: "BAD_CODE", requireAssetData: true },
      },
      // 2. bridge.bearing_seating_level (fixed bearing with non-zero preset offset)
      {
        type: BRIDGE_COMMAND.placeBearing,
        id: id("brg-chk-1"),
        levelId,
        mark: "BRG-CHK-01",
        bearingType: "pot",
        dof: "fixed",
        xMm: cx + 10_000,
        yMm: cy,
        seatingElevationMm: 5200,
        heightMm: 200,
        widthMm: 800,
        lengthMm: 800,
        presetOffsetMm: 25,
      },
      // 3. bridge.tendon_min_radius (fillet radius below 5000 mm minimum)
      {
        type: BRIDGE_COMMAND.placeTendon,
        id: id("pt-chk-1"),
        levelId,
        mark: "T-CHK-01",
        paths: [
          {
            radiusMm: 50,
            filletRadiusMm: 1800,
            pointsMm: [
              { x: cx, y: cy, z: 7000 },
              { x: cx + 7500, y: cy, z: 6600 },
              { x: cx + 15_000, y: cy, z: 7000 },
            ],
          },
          {
            radiusMm: 50,
            pointsMm: [
              { x: cx, y: cy + 500, z: 7000 },
              { x: cx + 2000, y: cy + 500, z: 6500 },
              { x: cx + 4000, y: cy + 500, z: 7000 },
            ],
          },
        ],
        nominalDiameterMm: 15.7,
        ductDiameterMm: 100,
        strandCount: 19,
        minBendRadiusMm: 5000,
      },
      // 4. bridge.deck_clearance (soffit at 7500 - 3000 = 4500 mm < 5500 mm required headroom)
      {
        type: BRIDGE_COMMAND.createDeckSegment,
        id: id("deck-chk-clear"),
        levelId,
        name: `Check Scenario Low-Clearance Span${markTag}`,
        alignmentId: id("al-chk"),
        profileStations: [
          { distanceAlongMm: 0, outer: [...DEEP_OUTER], holes: [[...DEEP_HOLE]] },
          { distanceAlongMm: 15_000, outer: [...DEEP_OUTER], holes: [[...DEEP_HOLE]] },
        ],
        stepMm: 5000,
        concreteGrade: "C50/60",
        minClearanceMm: 5500,
        groundReferenceElevationMm: 0,
      },
      // 5. bridge.precamber_soffit (actual soffit 7500 - 350 - 2200 - 250 = 4700 mm vs 5050 mm design precamber -> -350 mm deviation)
      {
        type: BRIDGE_COMMAND.createCompositeGirder,
        id: id("deck-chk-camber"),
        levelId,
        name: `Check Scenario Precamber Span${markTag}`,
        alignmentId: id("al-chk"),
        startDistanceMm: 15_000,
        endDistanceMm: 30_000,
        deckWidthMm: 10_000,
        topSlabThicknessMm: 350,
        girderCount: 2,
        webDepthMm: 2200,
        flangeWidthMm: 800,
        doubleCompositeBottomSlabMm: 250,
        designSoffitElevationMm: 5050,
        maxSoffitDeviationMm: 25,
      },
    );
  }

  return commands;
}
