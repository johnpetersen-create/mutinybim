/**
 * Opt-in Showcase railway corridor for `@permitzip/bim-pack-rail`.
 *
 * Returns plain command records (no side effects) that build a synthetic 360 m
 * curved electrified high-speed railway corridor baseline — canted UIC60
 * ballasted track, 1:18.5 turnout, four 25 kV AC OLE masts, staggered contact
 * and catenary wire run, ETCS Level 2 balise groups, lineside signal, and a
 * UIC GC kinematic clearance envelope — plus a parallel test siding with named
 * check scenarios covering all four `rail.*` lint rules.
 *
 * Running the returned commands uses `bridge.create_alignment` for the shared
 * 3D alignment element, so hosts should pin `@permitzip/bim-pack-bridge`
 * alongside `@permitzip/bim-pack-rail`. Every value is synthetic and for
 * demonstration only. Verify operating limits against the railway’s requirements.
 */
import { evaluateHorizontalSegment, type HorizontalAlignmentSegment } from "@permitzip/bim-pack/runtime";
import { RAIL_COMMAND } from "./ids";

export interface RailShowcaseOptions {
  /** The host model level on which railway elements are placed. The commands do not create a level. */
  readonly levelId: string;
  /** Origin shift in millimetres for the corridor start point. Default `{ x: 0, y: -140_000 }` (clear of the building and bridge Showcases). */
  readonly origin?: { readonly x: number; readonly y: number };
  /** Prefix for every element id the commands create. Default `"rail"`. */
  readonly idPrefix?: string;
  /**
   * Include named check-scenario elements on a parallel test siding that trigger
   * all four `rail.*` lint rules alongside the clean 360 m mainline. Default `true`.
   */
  readonly includeCheckScenarios?: boolean;
}

/** Key Showcase elements by suffix: what each demonstrates. */
export const RAIL_SHOWCASE_ELEMENTS = {
  "al-up": "3D curved high-speed alignment (120 m tangent -> 120 m clothoid -> 120 m R=2500 m arc, +0.4% grade, Bloss cant to 95 mm)",
  "trk-up": "360 m ballasted UIC60 Up Main track corridor (200 km/h): clean baseline",
  "to-421": "1:18.5 right-hand simple turnout PTS-421 at Ch 42+030: clean baseline",
  "ole-m1": "25 kV AC OLE single mast OLE-42/01 at +3.2 m lateral offset (clear of gauge): clean baseline",
  "ole-wire-1": "25 kV AC staggered contact and catenary wire span (5080 mm height, ±200 mm stagger): clean baseline",
  "sig-bg-1": "ETCS Level 2 balise group BG-4210 at Ch 42+090: clean baseline",
  "sig-main-1": "Lineside colour-light signal SIG-4230 at Ch 42+280: clean baseline",
  "env-gc": "UIC GC kinematic structure-gauge clearance envelope along Up Main: clean baseline",
  "trk-chk-1": "Check scenario tight curve track (V=160 km/h on R=500 m, invalid Uniclass): triggers rail.cant_deficiency and rail.uniclass_asset_data",
  "ole-wire-chk": "Check scenario OLE span (4200 mm height, ±420 mm stagger): triggers rail.ole_stagger_height",
  "ole-mast-chk": "Check scenario OLE mast OLE-CHK-FOUL at +1.1 m offset: fouls siding kinematic gauge (rail.kinematic_clearance)",
} as const;

/**
 * Builds the ordered list of commands that author the Railway Showcase corridor.
 * Every call returns fresh objects so callers cannot mutate shared state.
 */
export function railShowcaseCommands(options: RailShowcaseOptions): readonly Record<string, unknown>[] {
  const { levelId } = options;
  const ox = options.origin?.x ?? 0;
  const oy = options.origin?.y ?? -140_000;
  const p = options.idPrefix ?? "rail";
  const includeChecks = options.includeCheckScenarios ?? true;
  const id = (suffix: string) => `${p}-${suffix}`;
  const markTag = p === "rail" ? "" : ` [${p}]`;

  // Curves gently southward (-Y, negative radius) so a bridge Showcase placed 20 m north diverges away cleanly.
  const transition = {
    kind: "clothoid",
    startPoint: { x: ox + 120_000, y: oy },
    startDirectionRad: 0,
    lengthMm: 120_000,
    startRadiusMm: 0,
    endRadiusMm: -2_500_000,
  } satisfies HorizontalAlignmentSegment;
  // Rounding the join breaks the IFC directrix and invalidates stations along the alignment.
  const arcStart = evaluateHorizontalSegment(transition, transition.lengthMm);
  const commands: Record<string, unknown>[] = [
    {
      type: "bridge.create_alignment",
      id: id("al-up"),
      levelId,
      name: `High-Speed Up Main Corridor Ch 42+000${markTag}`,
      startStationMm: 42_000_000,
      railHeadDistanceMm: 1500,
      horizontal: [
        { kind: "line", startPoint: { x: ox, y: oy }, startDirectionRad: 0, lengthMm: 120_000 },
        transition,
        {
          kind: "circular_arc",
          startPoint: { x: arcStart.x, y: arcStart.y },
          startDirectionRad: arcStart.directionRad,
          lengthMm: 120_000,
          startRadiusMm: transition.endRadiusMm,
          endRadiusMm: transition.endRadiusMm,
        },
      ],
      vertical: [
        { kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 360_000, startHeightMm: 0, startGradient: 0.004 },
      ],
      cant: [
        { kind: "constant_cant", startDistMm: 0, horizontalLengthMm: 120_000, startCantLeftMm: 0, endCantLeftMm: 0, startCantRightMm: 0, endCantRightMm: 0 },
        { kind: "bloss_curve", startDistMm: 120_000, horizontalLengthMm: 120_000, startCantLeftMm: 0, endCantLeftMm: 95, startCantRightMm: 0, endCantRightMm: 0 },
        { kind: "constant_cant", startDistMm: 240_000, horizontalLengthMm: 120_000, startCantLeftMm: 95, endCantLeftMm: 95, startCantRightMm: 0, endCantRightMm: 0 },
      ],
      meta: { assetId: "RL-SC-AL-001", uniclassCode: "Ci_36_10", requireAssetData: true },
    },
    // Clean 360 m Up Main ballasted UIC60 track (V=200 km/h, R=2500 m, D_eq=188.8 mm, cant=95 mm -> I=93.8 mm <= 110 mm)
    {
      type: RAIL_COMMAND.createTrackCorridor,
      id: id("trk-up"),
      levelId,
      name: `Up Main Ballasted Track${markTag}`,
      alignmentId: id("al-up"),
      startDistanceMm: 0,
      endDistanceMm: 360_000,
      gaugeMm: 1435,
      railProfile: "UIC60",
      trackForm: "ballasted",
      designSpeedKmh: 200,
      maxCantDeficiencyMm: 110,
      meta: { assetId: "RL-SC-TRK-001", uniclassCode: "En_80_30", requireAssetData: true },
    },
    // 1:18.5 simple turnout on the tangent approach
    {
      type: RAIL_COMMAND.placeTurnout,
      id: id("to-421"),
      levelId,
      mark: "PTS-421",
      turnoutType: "simple",
      hand: "right",
      frogRatio: "1:18.5",
      divergingRadiusMm: 1_200_000,
      lengthMm: 45_000,
      alignmentId: id("al-up"),
      distanceAlongMm: 30_000,
      meta: { assetId: "RL-SC-TO-421", uniclassCode: "Pr_20_85_92", requireAssetData: true },
    },
    // Four 25 kV AC OLE single masts cleanly outside UIC GC kinematic envelope (+3.2 m lateral offset)
    {
      type: RAIL_COMMAND.placeOleStructure,
      id: id("ole-m1"),
      levelId,
      mark: "OLE-42/01",
      structureType: "single_mast",
      voltageKv: 25,
      mastHeightMm: 7800,
      alignmentId: id("al-up"),
      distanceAlongMm: 40_000,
      offsetLateralMm: 3200,
      meta: { assetId: "RL-SC-OLE-001", uniclassCode: "Ss_70_30_60", requireAssetData: true },
    },
    {
      type: RAIL_COMMAND.placeOleStructure,
      id: id("ole-m2"),
      levelId,
      mark: "OLE-42/02",
      structureType: "single_mast",
      voltageKv: 25,
      mastHeightMm: 7800,
      alignmentId: id("al-up"),
      distanceAlongMm: 130_000,
      offsetLateralMm: 3200,
      meta: { assetId: "RL-SC-OLE-002", uniclassCode: "Ss_70_30_60", requireAssetData: true },
    },
    {
      type: RAIL_COMMAND.placeOleStructure,
      id: id("ole-m3"),
      levelId,
      mark: "OLE-42/03",
      structureType: "single_mast",
      voltageKv: 25,
      mastHeightMm: 7800,
      alignmentId: id("al-up"),
      distanceAlongMm: 220_000,
      offsetLateralMm: 3200,
      meta: { assetId: "RL-SC-OLE-003", uniclassCode: "Ss_70_30_60", requireAssetData: true },
    },
    {
      type: RAIL_COMMAND.placeOleStructure,
      id: id("ole-m4"),
      levelId,
      mark: "OLE-42/04",
      structureType: "single_mast",
      voltageKv: 25,
      mastHeightMm: 7800,
      alignmentId: id("al-up"),
      distanceAlongMm: 310_000,
      offsetLateralMm: 3200,
      meta: { assetId: "RL-SC-OLE-004", uniclassCode: "Ss_70_30_60", requireAssetData: true },
    },
    // 25 kV AC staggered contact and catenary wire span (EN 50119 compliant)
    {
      type: RAIL_COMMAND.createOleWireSpan,
      id: id("ole-wire-1"),
      levelId,
      name: `25kV Wire Run 42${markTag}`,
      alignmentId: id("al-up"),
      startDistanceMm: 0,
      endDistanceMm: 360_000,
      contactHeightMm: 5080,
      systemHeightMm: 1400,
      staggerMm: 200,
      mastSpacingMm: 60_000,
      meta: { assetId: "RL-SC-CAT-001", uniclassCode: "Pr_65_70_58", requireAssetData: true },
    },
    // ETCS Level 2 balise groups & lineside colour-light signal
    {
      type: RAIL_COMMAND.placeSignalingAsset,
      id: id("sig-bg-1"),
      levelId,
      mark: "BG-4210",
      category: "etcs_balise",
      alignmentId: id("al-up"),
      distanceAlongMm: 90_000,
      offsetLateralMm: 0,
      meta: { assetId: "RL-SC-SIG-101", uniclassCode: "Pr_75_70_78", requireAssetData: true },
    },
    {
      type: RAIL_COMMAND.placeSignalingAsset,
      id: id("sig-bg-2"),
      levelId,
      mark: "BG-4220",
      category: "etcs_balise",
      alignmentId: id("al-up"),
      distanceAlongMm: 210_000,
      offsetLateralMm: 0,
      meta: { assetId: "RL-SC-SIG-102", uniclassCode: "Pr_75_70_78", requireAssetData: true },
    },
    {
      type: RAIL_COMMAND.placeSignalingAsset,
      id: id("sig-main-1"),
      levelId,
      mark: "SIG-4230",
      category: "signal",
      aspectOrModel: "4-Aspect LED",
      alignmentId: id("al-up"),
      distanceAlongMm: 280_000,
      offsetLateralMm: 3200,
      meta: { assetId: "RL-SC-SIG-201", uniclassCode: "Pr_75_70_78", requireAssetData: true },
    },
    // UIC GC kinematic structure-gauge clearance envelope along Up Main
    {
      type: RAIL_COMMAND.createClearanceEnvelope,
      id: id("env-gc"),
      levelId,
      name: `UIC GC Up Main Kinematic Gauge${markTag}`,
      alignmentId: id("al-up"),
      startDistanceMm: 0,
      endDistanceMm: 360_000,
      gaugeStandard: "UIC_GC",
      meta: { assetId: "RL-SC-ENV-001", uniclassCode: "En_80_30", requireAssetData: true },
    },
  ];

  if (includeChecks) {
    // Parallel 100 m test siding shifted 30 m south of the clean mainline so check scenarios
    // trigger all four rail.* lint rules without fouling the clean 360 m mainline.
    const sy = oy - 30_000;
    commands.push(
      {
        type: "bridge.create_alignment",
        id: id("al-chk"),
        levelId,
        name: `Check Scenario Tight Curve Siding${markTag}`,
        horizontal: [
          {
            kind: "circular_arc",
            startPoint: { x: ox, y: sy },
            startDirectionRad: 0,
            lengthMm: 100_000,
            startRadiusMm: -500_000,
            endRadiusMm: -500_000,
          },
        ],
        vertical: [
          { kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 100_000, startHeightMm: 0, startGradient: 0 },
        ],
        cant: [
          { kind: "constant_cant", startDistMm: 0, horizontalLengthMm: 100_000, startCantLeftMm: 60, endCantLeftMm: 60, startCantRightMm: 0, endCantRightMm: 0 },
        ],
      },
      // 1 & 2. rail.cant_deficiency (V=160 km/h on R=500 m, applied=60 mm -> I=544 mm >> 110 mm) + rail.uniclass_asset_data
      {
        type: RAIL_COMMAND.createTrackCorridor,
        id: id("trk-chk-1"),
        levelId,
        name: `Check Scenario Overspeed Siding${markTag}`,
        alignmentId: id("al-chk"),
        startDistanceMm: 0,
        endDistanceMm: 100_000,
        designSpeedKmh: 160,
        maxCantDeficiencyMm: 110,
        meta: { uniclassCode: "INVALID", requireAssetData: true },
      },
      // 3. rail.ole_stagger_height (contact wire 4200 mm < 4700 mm and stagger ±420 mm > ±300 mm)
      {
        type: RAIL_COMMAND.createOleWireSpan,
        id: id("ole-wire-chk"),
        levelId,
        name: `Check Scenario Out-of-Envelope OLE${markTag}`,
        alignmentId: id("al-chk"),
        startDistanceMm: 0,
        endDistanceMm: 100_000,
        contactHeightMm: 4200,
        staggerMm: 420,
      },
      // 4. rail.kinematic_clearance (OLE mast placed at +1.1 m lateral offset inside the ~1.87 m UIC GC half-width)
      {
        type: RAIL_COMMAND.createClearanceEnvelope,
        id: id("env-chk"),
        levelId,
        name: `Check Scenario Siding Gauge${markTag}`,
        alignmentId: id("al-chk"),
        startDistanceMm: 0,
        endDistanceMm: 100_000,
        gaugeStandard: "UIC_GC",
      },
      {
        type: RAIL_COMMAND.placeOleStructure,
        id: id("ole-mast-chk"),
        levelId,
        mark: "OLE-CHK-FOUL",
        structureType: "single_mast",
        voltageKv: 25,
        mastHeightMm: 7800,
        alignmentId: id("al-chk"),
        distanceAlongMm: 40_000,
        offsetLateralMm: 1100,
      },
    );
  }

  return commands;
}
