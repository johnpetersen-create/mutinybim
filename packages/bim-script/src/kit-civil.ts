import { areaGround, type CivilAreaGroundReview, type CivilAreaGroundSpec } from "./kit-area-ground";
import { readIrrigationPlan, type IrrigationPlan, type IrrigationPlanSpec } from "./kit-irrigation";
import { ELEMENT_LABEL_MAX_LENGTH, elementsOfKind, explicitGroupMemberIds, isReadonlyArray, optionPieces, type Command, type PackCommand, type Vec2, type ViewElement, type ViewProps } from "@permitzip/bim-kernel";
import { valueBasisProblem } from "@permitzip/bim-kernel/basis";
import { compareMassing, massingCompareReadInput, massingFitReadInput, readMassingFit, type CompareMassingSpec, type MassingComparison, type MassingFit, type MassingFitSpec } from "./kit-massing";
import { type ValueBasisInput } from "./kit-value-basis";
import { type RunResult } from "@permitzip/bim-calc";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { ScriptExportRequest } from "./output";
import { building, equipment, type PlacedPart, type PlanPoint, type WallMountSpec } from "./kit-building";
import {
  checkZoning,
  serializeHeightCapControl,
  serializeSetbackControls,
  zoningEnvelope,
  type CivilEdgeRole,
  type CivilHeightCapControl,
  type CivilSetbackControl,
  type CivilZoningCheck,
  type CivilZoningCheckSpec,
  type CivilZoningEnvelope,
  type CivilZoningEnvelopeSpec,
} from "./civil-zoning-envelope";
import { PLANT_LIST_OPTIONS, type CivilPlantList, type CivilPlantListSpec } from "./civil-plant-list";
import { SLOPE_TIE_IN_OPTIONS, type CivilSlopeTieIn, type CivilSlopeTieInSpec, type SlopeTieIn } from "./civil-slope-tie-in";
import { plantingLayout, type CivilPlantingLayout, type CivilPlantingLayoutSpec } from "./civil-planting";
import { mulchFor, plantingAlong, type CivilMulch, type CivilMulchSpec, type CivilPlantingAlong, type CivilPlantingAlongSpec } from "./civil-planting-path";
import { documents } from "./kit-documents";
import { routes } from "./kit-routes";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { pathReview as reviewPathNetwork, type CivilPathReview, type CivilPathReviewSpec } from "./kit-path-review";
import { lengthOptionIn, refuseExtraUnit } from "./length-option";
import { levelOf } from "./levels";
import {
  CADASTRAL_PARCEL_OPTIONS, CADASTRAL_PARCELS_OPTIONS, CadastralParcelRefusal, reviewParcelFile, reviewParcelsFile,
  type CivilCadastralParcel, type CivilCadastralParcels, type CivilCadastralParcelSpec, type CivilCadastralParcelsSpec,
} from "./civil-parcel-file";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onCompleteWorking, onWorking, onWorkingIfAny, sliceOf, withWorkingEdits } from "./working";
import { placeSoilBoring, readDiggsBorings, reviseSoilBoring, type DiggsBoringsReport, type ReadDiggsSpec, type ReviseSoilBoringSpec, type SoilBoringSpec } from "./kit-soil-borings";
import { layPool, reportPool, type PoolReport, type PoolReportSpec, type PoolSpec } from "./kit-pools";
import { pointsBesideRoad, type RoadPoints, type RoadPointsSpec } from "./kit-road-points";
import { compareRoadWithGround, drawAlignment, gradeRoadSurface, layRoad, reportRoad, type AlignmentSpec, type GradeRoadSpec, type RoadGroundReport, type RoadGroundSpec, type RoadReport, type RoadReportSpec, type RoadSpec, joinRoads, type JunctionSpec, type RoadJunctionReport, type RoadNetwork } from "./kit-roads";
import { createSafetyZone, markSafetyZone, safetyZoneSeries, safetyZones, type CreateSafetyZoneSpec, type CreatedSafetyZone, type MarkSafetyZoneSpec, type SafetyZoneSeries, type SafetyZoneSeriesSpec, type SafetyZoneSet, type SafetyZonesSpec } from "./kit-site-zones";
import {
  sheetPileWall,
  sheetPileWallBlock,
  type CivilSheetPileWallBlock,
  type CivilSheetPileWallBlockSpec,
  type CivilSheetPileWallSpec,
} from "./kit-sheet-pile";
import {
  gravitySewer,
  gravitySewerBlock,
  type CivilGravitySewerBlock,
  type CivilGravitySewerBlockSpec,
  type CivilGravitySewerSpec,
} from "./kit-gravity-sewer";
import {
  placeNarrativeBlock,
  placeStandardDetail,
  standardDetails,
  standardNarratives,
  type CivilPlaceNarrativeBlockOptions,
  type CivilPlaceStandardDetailOptions,
  type CivilPlacedNarrativeBlock,
  type CivilPlacedStandardDetail,
  type CivilSheetPoint,
  type CivilStandardDetailSummary,
  type CivilStandardDetailsFilter,
  type CivilStandardNarrativeSummary,
  type CivilStandardNarrativesFilter,
} from "./kit-civil-library";
import {
  bioretentionBasin,
  bioretentionBasinBlock,
  type CivilBioretentionBasinBlockResult,
  type CivilBioretentionBasinBlockSpec,
  type CivilBioretentionBasinCheckResult,
  type CivilBioretentionBasinSpec,
} from "./kit-bioretention-basin";
import {
  aashtoPavementDesign,
  aashtoPavementDesignBlock,
  type CivilAashtoPavementBlockResult,
  type CivilAashtoPavementResult,
  type CivilAashtoPavementSpec,
} from "./kit-pavement";
import { liftStation } from "./kit-lift-station";
import { roadwaySightDistanceKit } from "./kit-roadway-sight-distance";
export type {
  RoadwayDsdManeuver,
  RoadwayHorizontalCurveResult,
  RoadwayHorizontalCurveSpec,
  RoadwaySightDistanceBlockResult,
  RoadwaySightDistanceCheckResult,
  RoadwaySightDistanceDetail,
  RoadwaySightDistanceSpec,
  RoadwaySightDistanceStatus,
  RoadwayVerticalControllingCriterion,
  RoadwayVerticalCurveKind,
  RoadwayVerticalCurveRegime,
  RoadwayVerticalCurveResult,
  RoadwayVerticalCurveSpec,
} from "./kit-roadway-sight-distance";
import { slopeStabilityKit } from "./kit-slope-stability";
import {
  deepFoundationPile,
  deepFoundationPileBlock,
  type CivilDeepFoundationPileBlock,
  type CivilDeepFoundationPileBlockSpec,
  type CivilDeepFoundationPileSpec,
} from "./kit-deep-foundation-pile";
import {
  weirOrificeSpillway,
  weirOrificeSpillwayBlock,
  type CivilWeirOrificeSpillwayBlock,
  type CivilWeirOrificeSpillwayBlockSpec,
  type CivilWeirOrificeSpillwaySpec,
} from "./kit-weir-orifice-spillway";
import {
  soilConsolidation,
  soilConsolidationBlock,
  type CivilConsolidationRegime,
  type CivilDrainageBoundary,
  type CivilSoilConsolidationBlockResult,
  type CivilSoilConsolidationBlockSpec,
  type CivilSoilConsolidationResult,
  type CivilSoilConsolidationSpec,
  type CivilSoilConsolidationStatus,
  type CivilStressDistributionMethod,
} from "./kit-soil-consolidation";

export type {
  CivilConsolidationRegime,
  CivilDrainageBoundary,
  CivilSoilConsolidationBlockResult,
  CivilSoilConsolidationBlockSpec,
  CivilSoilConsolidationResult,
  CivilSoilConsolidationSpec,
  CivilSoilConsolidationStatus,
  CivilStressDistributionMethod,
};

/**
 * `civil`: site engineering, grading authoring, earthwork, hydrology,
 * FHWA HEC-22 storm hydraulics, inlet capacity, and detention routing helpers.
 *
 * Keeps `@permitzip/bim-script` strictly free of direct pack imports by issuing
 * registered Civil pack commands (`civil.import_landxml_surfaces`,
 * `civil.create_feature_line`, `civil.build_grading_surface`), calcs
 * (`civil.surface_cut_fill`, `civil.earthwork_balance`,
 * `civil.time_of_concentration`, `civil.hec22_hgl`, `civil.inlet_capacity`,
 * `civil.detention_routing`), reads (`civil.storm_network`,
 * `civil.grading_surfaces`, `civil.site_diagnostics`, `civil.storm_hydraulics`,
 * `civil.grading_diagnostics`), and sheet charts (`civil.inlet_capacity_curve`).
 */

const lengthMm = (value: Measure | number, what: string) => Math.round(lengthOptionIn(value, "mm", what) * 1000) / 1000;
const lengthFt = (value: Measure | number, what: string) => lengthOptionIn(value, "ft", what);
const lengthIn = (value: Measure | number, what: string) => lengthOptionIn(value, "in", what);

/** A design storm's options as `civil.design_storm` reads them. */
const designStormInputs = (spec: Partial<CivilDesignStormSpec>) => ({
  ...(spec.durationMin !== undefined ? { duration_min: spec.durationMin } : {}),
  ...(spec.stepMin !== undefined ? { step_min: spec.stepMin } : {}),
  ...(spec.returnPeriodYr !== undefined ? { return_period_yr: spec.returnPeriodYr } : {}),
  ...(spec.depths !== undefined
    ? { depths: spec.depths.map((d) => ({ duration_min: d.durationMin, depth_in: lengthIn(d.depth, `${d.durationMin}-minute rainfall depth`) })) }
    : {}),
});

/** Passes on whatever was given, so the calc refuses a storm with both blocks and a duration. */
const detentionStormInputs = (storm: Partial<CivilDesignStormSpec & CivilStormBlocksSpec>) => ({
  ...designStormInputs(storm),
  ...(storm.blocks !== undefined
    ? { blocks: storm.blocks.map((b, i) => ({ start_min: b.startMin, end_min: b.endMin, depth_in: lengthIn(b.depth, `Storm block ${i + 1} depth`) })) }
    : {}),
});

/** A minimum a check measures against. A damaged one must stop the script: read as zero, it would pass everything. */
function minimumIn(value: Measure | number, unit: "ft" | "in", what: string): number {
  const amount = lengthOptionIn(value, unit, what);
  if (amount < 0) throw new ScriptRunError(`${what} must be a length of zero or more.`);
  return amount;
}

function areaAcres(value: Measure | number, what: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${what} must be a finite number.`);
    return value;
  }
  if (value.kind !== "area") throw new ScriptRunError(`${what} must be an area measure, got ${value.kind}.`);
  return measureIn(value, "acre");
}

function slugId(prefix: string, name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `${prefix}-${slug || "item"}`;
}

export type CivilFeatureLineRole =
  | "building_pad"
  | "curb_top"
  | "curb_bottom"
  | "gutter"
  | "sidewalk"
  | "swale"
  | "retaining_wall_top"
  | "retaining_wall_bottom"
  | "daylight"
  | "breakline"
  | "ada_route"
  | "ada_stall"
  | "ada_ramp"
  | "parcel_boundary"
  | "setback_line"
  | "easement_line"
  | "silt_fence"
  | "super_silt_fence"
  | "diversion_dike"
  | "swept_path"
  | "fire_lane"
  | "parking_striping"
  | "site_fence";

export type CivilSiteZonePurpose =
  | "civil.parcel"
  | "civil.setback"
  | "civil.easement"
  | "civil.parking_bay"
  | "civil.pavement_area"
  | "civil.sidewalk"
  | "civil.open_space"
  | "civil.esc_lod"
  | "civil.esc_stockpile"
  | "civil.esc_seeding_zone"
  | "civil.landscape_bed";

export interface CivilSiteZoneSpec {
  readonly id?: string;
  readonly name: string;
  readonly purpose: CivilSiteZonePurpose;
  readonly level?: string;
  readonly outline: readonly { readonly x: Measure | number; readonly y: Measure | number }[];
  readonly stageId?: string;
  readonly values?: Readonly<Record<string, string | number | boolean>>;
}

export interface CivilSiteStatisticsSpec {
  readonly parcelId?: string;
  readonly maxFar?: number;
  readonly maxImperviousPct?: number;
  readonly minOpenSpacePct?: number;
  readonly parkingRatioPer1000Sf?: number;
  readonly requiredLoadingSpaces?: number;
  readonly iteLandUseCode?: string;
}

export interface CivilEscTakeoffSpec {
  readonly stageId?: string;
  readonly inletProtectionRadiusFt?: number;
  readonly perimeterThresholdSqFt?: number;
}

/** The built-in planting parts (`builtin:civil-…@1`): four palms and three shrubs. */
export type CivilPlantSpecies = "royal_palm" | "sabal_palm" | "foxtail_palm" | "date_palm" | "clipped_hedge" | "ornamental_grass" | "tropical_shrub";
/** The built-in amenity parts: pool furniture, shade and fire. */
export type CivilAmenityItem = "chaise_lounge" | "market_umbrella" | "cabana" | "fire_pit";
/** The built-in dusk lights: emissive accents, not photometric luminaires. */
export type CivilSiteLightItem = "uplight_2700k" | "uplight_3000k" | "string_lights" | "pool_light";

/** Where a site part goes: its level (default "Level 1"), plan point, turn, and optionally the slab or deck it stands on. */
export interface CivilSitePlacement {
  readonly level?: string;
  readonly at: PlanPoint;
  readonly rotationDeg?: number;
  readonly onSlab?: string;
  readonly mark?: string;
  readonly id?: string;
}

export interface CivilPlantSpec extends CivilSitePlacement {
  readonly species: CivilPlantSpecies;
  /** Palms: clear trunk height (royal default 20 ft, sabal and date 15 ft, foxtail 12 ft). */
  readonly trunkHeight?: Measure;
  /** Palms: frond length. */
  readonly frondLength?: Measure;
  /** Shrubs and the hedge: plant height. */
  readonly plantHeight?: Measure;
  /** Hedge: run length and width. */
  readonly length?: Measure;
  readonly width?: Measure;
}

export interface CivilAmenitySpec extends CivilSitePlacement {
  readonly item: CivilAmenityItem;
  /** Market umbrella: open (default) or furled. */
  readonly open?: boolean;
}

export interface CivilScaleFigureSpec extends CivilSitePlacement {
  readonly pose: "standing" | "seated";
}

export interface CivilSiteLightSpec extends Omit<CivilSitePlacement, "at"> {
  readonly item: CivilSiteLightItem;
  /** Plan point; a pool light may give `onWall` instead. */
  readonly at?: PlanPoint;
  /** Pool light: the pool wall it mounts on (`{ wall, along, toward }` or "nearest"). */
  readonly onWall?: WallMountSpec | "nearest";
  /** Mounting height above the level: a pool light's centre (negative: below the deck). */
  readonly height?: Measure;
  /** String lights: span between supports, wire height and mid-span sag. */
  readonly span?: Measure;
  readonly hangHeight?: Measure;
  readonly sag?: Measure;
}

export interface CivilGroundcoverSpec {
  readonly level?: string;
  /** Outline of the planted area. */
  readonly points: readonly PlanPoint[];
  readonly holes?: readonly (readonly PlanPoint[])[];
  /** Planted height above the level (default 6 in.). */
  readonly depth?: Measure;
  /** Height of its top above the level, when the bed is raised or sunk (default its depth: it sits on the level). */
  readonly top?: Measure;
  /** What is planted, written on its mark (`"GC · Asiatic jasmine"`). */
  readonly species?: string;
  readonly mark?: string;
  readonly id?: string;
}

const SITE_PLACEMENT_KEYS = { level: true, at: true, rotationDeg: true, onSlab: true, mark: true, id: true } as const;
const LAND_XML_FILE_OPTIONS = knownOptionKeys<CivilExportLandXmlFileSpec>({
  linearUnit: true, includeSurfaces: true, includeAlignments: true, projectName: true,
  diameterUnit: true, networkIds: true, fileName: true, label: true,
});
const STORM_DEPTH_OPTIONS = knownOptionKeys<NonNullable<CivilDesignStormSpec["depths"]>[number]>({ durationMin: true, depth: true });
const DESIGN_STORM_OPTIONS = knownOptionKeys<CivilDesignStormSpec>({ durationMin: true, stepMin: true, returnPeriodYr: true, depths: true });
const CULVERT_HYDRAULICS_OPTIONS = knownOptionKeys<CivilCulvertHydraulicsSpec>({
  shape: true, barrels: true, diameter: true, span: true, rise: true, entranceType: true, flowCfs: true,
  length: true, inletInvert: true, outletInvert: true, tailwaterDepth: true, roadwayCrestElev: true,
  material: true, manningN: true, manningNSource: true, maxHwToD: true, minFreeboard: true, maxOutletVelocityFps: true,
});
const CULVERT_HYDRAULICS_BLOCK_OPTIONS = knownOptionKeys<CivilCulvertHydraulicsBlockOptions>({ id: true, title: true, mark: true, textSize: true });
const STORM_HYDRAULICS_OPTIONS = knownOptionKeys<CivilStormHydraulicsSpec>({ returnPeriodYr: true, depths: true, useIdf: true, tailwaterElev: true, minFreeboard: true });
const SWEPT_PATH_OPTIONS = knownOptionKeys<CivilSweptPathSpec>({
  vehicle: true, featureLineId: true, centerlineFt: true, clearanceBufferFt: true, terrain: true, stepFt: true,
});
const SITE_DIAGNOSTICS_OPTIONS = knownOptionKeys<CivilSiteDiagnosticsSpec>({ surfaceId: true, minCoverFt: true, minVerticalClearanceIn: true, minHorizontalClearanceFt: true });
const SITE_UTILITIES_OPTIONS = knownOptionKeys<CivilSiteUtilitiesSpec>({ surfaceId: true, waterCover: true, sewerCover: true, stormCover: true, dryCover: true, minHorizontalSep: true, minVerticalSep: true });
const PLANT_SPREAD_OPTIONS = knownOptionKeys<CivilPlantSpreadSpec>({ plantIds: true, parcelIds: true });
const PLANT_OPTIONS = knownOptionKeys<CivilPlantSpec>({ ...SITE_PLACEMENT_KEYS, species: true, trunkHeight: true, frondLength: true, plantHeight: true, length: true, width: true });
const CLEAR_VISION_OPTIONS = knownOptionKeys<CivilClearVisionSpec>({ corner: true, ends: true, band: true, above: true, basis: true, ignore: true });
const AMENITY_OPTIONS = knownOptionKeys<CivilAmenitySpec>({ ...SITE_PLACEMENT_KEYS, item: true, open: true });
const FIGURE_OPTIONS = knownOptionKeys<CivilScaleFigureSpec>({ ...SITE_PLACEMENT_KEYS, pose: true });
const LIGHT_OPTIONS = knownOptionKeys<CivilSiteLightSpec>({ ...SITE_PLACEMENT_KEYS, item: true, onWall: true, height: true, span: true, hangHeight: true, sag: true });
const BUCKET_CUT_OPTIONS = knownOptionKeys<CivilBucketCutSpec>({ surfaceId: true, at: true, width: true, length: true, depth: true, label: true, phaseId: true, haul: true });
const BUCKET_HAUL_OPTIONS = knownOptionKeys<CivilBucketCutSpec["haul"]>({ swellLow: true, swellHigh: true, bankKgPerM3: true, payloadKg: true, bodyM3: true });
const BUCKET_POINT_OPTIONS = knownOptionKeys<PlanPoint>({ x: true, y: true });
const STORM_LAYOUT_OPTIONS = knownOptionKeys<CivilStormLayoutSpec>({ name: true, level: true, idPrefix: true, structures: true, pipes: true });
const STORM_STRUCTURE_OPTIONS = knownOptionKeys<CivilStormLayoutSpec["structures"][number]>({ name: true, kind: true, x: true, y: true, rim: true, width: true, length: true, sump: true, orificeDiameter: true });
const STORM_PIPE_OPTIONS = knownOptionKeys<CivilStormLayoutSpec["pipes"][number]>({ name: true, from: true, to: true, diameter: true, startInvert: true, endInvert: true });
const FIRE_FLOW_OPTIONS = knownOptionKeys<CivilFireFlowSpec>({ areaFt2: true, constructionType: true, constructionFactor: true, sprinklerReductionPct: true, minFireFlowGpm: true });
const UTILITY_USE_OPTIONS = knownOptionKeys<CivilUtilityDemandUseSpec>({ label: true, useType: true, areaFt2: true, occupancyCount: true, rateGpdPerUnit: true, sanitaryReturnFraction: true });
const UTILITY_DEMAND_OPTIONS = knownOptionKeys<CivilUtilityDemandSpec>({ uses: true, readModelSpaces: true, defaultModelUseType: true, waterPeakDayFactor: true, waterPeakHourFactor: true, sanitaryPeakingFactor: true });
const PRESSURE_HYDRAULICS_OPTIONS = knownOptionKeys<CivilPressureHydraulicsSpec>({
  length: true, diameter: true, flowGpm: true, hazenWilliamsC: true, material: true, inletPressurePsi: true, elevationChange: true, fitting: true,
  testPressurePsi: true, soilBearingPsf: true, safetyFactor: true, coverDepth: true, soilUnitWeightPcf: true, soilFrictionAngleDeg: true,
});
const DETENTION_ROUTING_OPTIONS = knownOptionKeys<CivilDetentionRoutingSpec>({ area: true, storm: true, rainfallIn: true, curveNumber: true, tcMin: true, dtMin: true, basin: true, outlets: true });
const DETENTION_STORM_OPTIONS = knownOptionKeys<CivilDesignStormSpec & CivilStormBlocksSpec>({ durationMin: true, stepMin: true, returnPeriodYr: true, depths: true, blocks: true });
const STORM_BLOCK_OPTIONS = knownOptionKeys<CivilStormBlocksSpec["blocks"][number]>({ startMin: true, endMin: true, depth: true });
const GROUNDCOVER_OPTIONS = knownOptionKeys<CivilGroundcoverSpec>({ level: true, points: true, holes: true, depth: true, top: true, species: true, mark: true, id: true });

/** The Civil add-on's landscape library ids (`landscape-library.ts`). Stored in models: never renamed. */
const SITE_PART_TYPE: Readonly<Record<CivilPlantSpecies | CivilAmenityItem | CivilSiteLightItem | "standing_figure" | "seated_figure", string>> = {
  royal_palm: "builtin:civil-royal-palm@1",
  sabal_palm: "builtin:civil-sabal-palm@1",
  foxtail_palm: "builtin:civil-foxtail-palm@1",
  date_palm: "builtin:civil-date-palm@1",
  clipped_hedge: "builtin:civil-clipped-hedge@1",
  ornamental_grass: "builtin:civil-ornamental-grass@1",
  tropical_shrub: "builtin:civil-tropical-shrub@1",
  chaise_lounge: "builtin:civil-chaise-lounge@1",
  market_umbrella: "builtin:civil-market-umbrella@1",
  cabana: "builtin:civil-cabana@1",
  fire_pit: "builtin:civil-fire-pit@1",
  standing_figure: "builtin:civil-scale-figure-standing@1",
  seated_figure: "builtin:civil-scale-figure-seated@1",
  uplight_2700k: "builtin:civil-uplight-2700k@1",
  uplight_3000k: "builtin:civil-uplight-3000k@1",
  string_lights: "builtin:civil-string-lights@1",
  pool_light: "builtin:civil-pool-light@1",
};

function siteType(helper: string, what: string, key: string, allowed: readonly string[]): string {
  if (!allowed.includes(key)) throw new ScriptRunError(`${helper}: ${what} "${String(key)}" isn't one of ${allowed.join(", ")}.`);
  return SITE_PART_TYPE[key as keyof typeof SITE_PART_TYPE];
}

function placeSitePart(ctx: ScriptContext, type: string, spec: Omit<CivilSitePlacement, "at"> & { readonly at?: PlanPoint; readonly onWall?: WallMountSpec | "nearest"; readonly height?: Measure }, values: Record<string, number | boolean>): PlacedPart {
  return equipment.place(ctx, {
    level: spec.level ?? "Level 1",
    type,
    ...(spec.at ? { at: spec.at } : {}),
    ...(spec.rotationDeg !== undefined ? { rotationDeg: spec.rotationDeg } : {}),
    ...(spec.onSlab ? { onSlab: spec.onSlab } : {}),
    ...(spec.onWall ? { onWall: spec.onWall } : {}),
    ...(spec.height ? { height: spec.height } : {}),
    ...(spec.mark ? { mark: spec.mark } : {}),
    ...(spec.id ? { id: spec.id } : {}),
    ...(Object.keys(values).length > 0 ? { values } : {}),
  });
}

function sizeValues(helper: string, pairs: readonly (readonly [string, Measure | undefined, string])[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [param, value, label] of pairs) if (value !== undefined) out[param] = lengthMm(value, `${helper} ${label}`);
  return out;
}

export interface CivilClearVisionFinding {
  readonly id: string;
  readonly kind: string;
  readonly mark: string | null;
  /** `intrudes`: its modeled body is in the band inside the triangle. `may_intrude`: a plant's stored size is. */
  readonly status: "intrudes" | "may_intrude";
  readonly from: "body" | "plant_size" | "ground";
  /** The lowest and highest of it found in the band, mm above the ground there. */
  readonly inBandMm: { readonly bottom: number; readonly top: number };
  /** True when it also stands partly outside the triangle. */
  readonly crossesEdge: boolean;
  /** A place inside the triangle where it is in the band, or the nearest one looked at. */
  readonly at: { readonly xMm: number; readonly yMm: number };
  /** A phase in the model takes it out. */
  readonly demolished: boolean;
}

export type CivilClearVisionGap =
  /** Its height isn't modeled or stored. */
  | "no_height"
  /** A plant tall enough to reach the band with no stored mature spread. */
  | "no_spread"
  /** One element stands for several plants tall enough to reach the band, and where each stands isn't known. */
  | "several_plants"
  /** The surface doesn't cover all of the ground under it. */
  | "no_ground";

export interface CivilClearVisionReview {
  /** `clear` only when nothing was found in the band and nothing over the triangle was left undecided. */
  readonly status: "clear" | "intrusions" | "unresolved";
  readonly basis: string;
  readonly triangleMm: readonly { readonly xMm: number; readonly yMm: number }[];
  readonly bandMm: { readonly bottom: number; readonly top: number };
  readonly findings: readonly CivilClearVisionFinding[];
  readonly unassessed: readonly { readonly id: string; readonly kind: string; readonly mark: string | null; readonly reason: CivilClearVisionGap }[];
  /** Elements whose body couldn't be read, wherever they stand, except a fitting with no shape too far from the triangle for its size to reach it. */
  readonly unread: readonly string[];
  /** Standard trees and shrubs standing outside the triangle with no stored spread, so whether they reach in isn't known. They don't change the status. */
  readonly outsideNoSpread: readonly string[];
  readonly ignored: readonly string[];
}

export interface CivilClearVisionSpec {
  /** The corner the triangle is measured from. */
  readonly corner: PlanPoint;
  /** The far ends of its two legs. */
  readonly ends: readonly [PlanPoint, PlanPoint];
  /** Heights above the ground that must stay clear. */
  readonly band: { readonly bottom: Measure; readonly top: Measure };
  /** What heights are measured from: a grading surface's id, or one elevation above project zero. */
  readonly above: { readonly surface: string } | { readonly elevation: Measure };
  /** Where the triangle and the band come from: the ordinance section, the standard drawing, the engineer's note. */
  readonly basis: string;
  /** Element ids to leave out. They are listed in the result. */
  readonly ignore?: readonly string[];
}

export type CivilPlantSpreadGap =
  /** No "Mature spread" value. */
  | "no_spread"
  /** The value isn't a length greater than zero. */
  | "bad_spread"
  /** One element stands for several plants, so where each one stands isn't known. */
  | "several_plants"
  /** A clipped hedge is a run, not a circle. */
  | "not_round"
  /** Its phase takes it out. */
  | "demolished";

export interface CivilPlantSpreadPair {
  readonly a: string;
  readonly b: string;
  readonly centresMm: number;
  /** The two radii added. */
  readonly radiiMm: number;
  /** How far the spreads run into each other along the line between centres. Zero or slightly either side when touching. */
  readonly overlapMm: number;
}

export interface CivilPlantBoundaryCrossing {
  readonly plantId: string;
  readonly parcelId: string;
  /** False when the plant stands outside the parcel and its spread reaches in. */
  readonly standsInside: boolean;
  readonly radiusMm: number;
  /** From the plant's centre to the nearest point of the parcel line. */
  readonly toBoundaryMm: number;
  /** How far the spread reaches past the line. */
  readonly beyondMm: number;
  /** The parcel's sides it crosses, counted from 1 at the outline's first corner. */
  readonly sides: readonly number[];
}

export interface CivilPlantSpreadReview {
  /** Plants looked at, assessed or not. */
  readonly plants: number;
  readonly assessed: readonly { readonly plantId: string; readonly mark: string | null; readonly spreadMm: number }[];
  readonly unassessed: readonly { readonly plantId: string; readonly mark: string | null; readonly reason: CivilPlantSpreadGap }[];
  /** Pairs on one level whose spreads overlap by more than `touchMm`, widest overlap first. */
  readonly overlaps: readonly CivilPlantSpreadPair[];
  readonly touching: readonly CivilPlantSpreadPair[];
  /** `no_parcel`: the model has no parcel outline, so no crossing could be looked for. */
  readonly boundary: { readonly status: "checked" | "no_parcel"; readonly parcelIds: readonly string[]; readonly crossings: readonly CivilPlantBoundaryCrossing[] };
  readonly touchMm: number;
}

export type { CivilAreaFaceHeights, CivilAreaGroundReview, CivilAreaGroundSpec } from "./kit-area-ground";

export interface CivilPlantSpreadSpec {
  /** Only these plants. Default: every plant. */
  readonly plantIds?: readonly string[];
  /** Only these parcels. Default: every parcel with an outline. */
  readonly parcelIds?: readonly string[];
}

const PLANT_SPECIES: readonly CivilPlantSpecies[] = ["royal_palm", "sabal_palm", "foxtail_palm", "date_palm", "clipped_hedge", "ornamental_grass", "tropical_shrub"];

/** The plant's type id, or a refusal of an option it doesn't take. */
function plantDefinition(helper: string, spec: Omit<CivilPlantSpec, "at">) {
  assertKnownOptions(spec, PLANT_OPTIONS, helper);
  const type = siteType(helper, "species", spec.species, PLANT_SPECIES);
  const palm = spec.species.endsWith("_palm");
  const notTaken: readonly Exclude<keyof CivilPlantSpec, "at">[] = palm ? ["plantHeight", "length", "width"] : spec.species === "clipped_hedge" ? ["trunkHeight", "frondLength"] : ["trunkHeight", "frondLength", "length", "width"];
  const wrong = notTaken.filter((k) => spec[k] !== undefined);
  if (wrong.length > 0) throw new ScriptRunError(`${helper}: a ${spec.species.replace(/_/g, " ")} doesn't take ${wrong.join(" or ")}. Palms take trunkHeight and frondLength; shrubs take plantHeight; the hedge also takes length and width.`);
  const values = sizeValues(helper, [
    ["trunk_height", spec.trunkHeight, "trunkHeight"], ["frond_length", spec.frondLength, "frondLength"],
    ["plant_height", spec.plantHeight, "plantHeight"], ["length", spec.length, "length"], ["width", spec.width, "width"],
  ]);
  if (Object.values(values).some((n) => !Number.isFinite(n) || n <= 0)) throw new ScriptRunError(`${helper}: plant dimensions must be positive.`);
  return { type, values };
}

function placePlant(ctx: ScriptContext, helper: string, spec: CivilPlantSpec, height?: Measure): PlacedPart {
  const { type, values } = plantDefinition(helper, spec);
  return placeSitePart(ctx, type, { ...spec, ...(height ? { height } : {}) }, values);
}

export interface CivilLandscapeSpec {
  readonly minInteriorPct?: number;
  readonly peripheralTreeSpacingFt?: number;
}

/** Only supplied vehicle or project limits are checked. */
export interface CivilSweptPathLimits {
  readonly groundClearanceMm?: number;
  readonly approachAngleDeg?: number;
  readonly departureAngleDeg?: number;
  readonly maxGradePct?: number;
  readonly maxCrossSlopePct?: number;
}
export interface CivilSweptPathTerrain extends CivilSweptPathLimits {
  readonly surfaceId: string;
}
/** Custom read-time vehicle dimensions in feet, steering angle in degrees.
 * Width and wheelbase: 0.1–100 ft. Overhangs: 0–100 ft. Steer: 3–80° inclusive.
 * Trailer kingpin offset is signed (positive forward), ±100 ft.
 * trackWidthFt is the wheel spacing, center to center, from 0.1 ft to the body width.
 * It defaults to 0.88 of the body width. */
export interface CivilDesignVehicleSpec extends CivilSweptPathLimits {
  readonly id: string;
  readonly name: string;
  readonly widthFt: number;
  readonly trackWidthFt?: number;
  readonly wheelbaseFt: number;
  readonly frontOverhangFt: number;
  readonly rearOverhangFt: number;
  readonly maxSteerAngleDeg: number;
  readonly trailer?: {
    readonly kingpinOffsetFt: number;
    readonly wheelbaseFt: number;
    readonly frontOverhangFt: number;
    readonly rearOverhangFt: number;
    readonly widthFt: number;
    readonly trackWidthFt?: number;
  };
}
export interface CivilSweptPathSpec {
  readonly terrain?: CivilSweptPathTerrain;
  readonly vehicle?: "fire_apparatus" | "su_30" | "refuse_truck" | "wb_50" | "wb_67" | CivilDesignVehicleSpec;
  readonly featureLineId?: string;
  readonly centerlineFt?: readonly { readonly xFt: number; readonly yFt: number }[];
  readonly clearanceBufferFt?: number;
  readonly stepFt?: number;
}

export interface CivilSiteComplianceSpec {
  readonly stageId?: string;
  readonly iteLandUseCode?: string;
}

export interface CivilImportLandXmlSpec {
  readonly landXml: string;
  readonly level?: string;
  /** A surface's role by its name. Leave one out and its role is read from its name. */
  readonly roles?: Readonly<Record<string, "existing" | "proposed">>;
}

export interface CivilFeatureLineVertexSpec {
  readonly x: Measure | number;
  readonly y: Measure | number;
  readonly elevation?: Measure | number;
  readonly gradePctFromPrev?: number;
  readonly relativeToSurfaceId?: string;
  readonly offset?: Measure | number;
  readonly label?: string;
}

export interface CivilFeatureLineSpec {
  /** Persist the terrain check for a swept_path line. */
  readonly sweptPathTerrain?: CivilSweptPathTerrain;
  readonly id?: string;
  readonly name: string;
  readonly role: CivilFeatureLineRole;
  readonly closed?: boolean;
  readonly vertices: readonly CivilFeatureLineVertexSpec[];
  readonly site?: string;
  readonly priority?: number;
  readonly crossSlopePct?: number;
  readonly parentFeatureLineId?: string;
  readonly targetSurfaceId?: string;
  readonly stageId?: string;
  readonly level?: string;
}

/** Zoning requirement field names accepted by `civil.setZoningRequirements` and its per-field `valueBasis` map. */
export type CivilZoningRequirementField =
  | "parcelNumber"
  | "zoningDistrict"
  | "deedRef"
  | "maxFar"
  | "maxImperviousPct"
  | "minOpenSpacePct"
  | "maxLotCoveragePct"
  | "iteLandUseCode"
  | "parkingRatioPer1000Sf"
  | "requiredLoadingSpaces"
  | "frontSetback"
  | "sideSetback"
  | "rearSetback"
  | "heightCap"
  | "heightCapBasis"
  | "recordedLotArea";

export interface CivilZoningRequirementsSpec {
  readonly parcelNumber?: string;
  readonly zoningDistrict?: string;
  readonly deedRef?: string;
  readonly maxFar?: number;
  readonly maxImperviousPct?: number;
  readonly minOpenSpacePct?: number;
  readonly maxLotCoveragePct?: number;
  readonly iteLandUseCode?: string;
  readonly parkingRatioPer1000Sf?: number;
  readonly requiredLoadingSpaces?: number;
  readonly frontSetback?: Measure | number;
  readonly sideSetback?: Measure | number;
  readonly rearSetback?: Measure | number;
  readonly heightCap?: Measure;
  readonly heightCapBasis?: string;
  readonly recordedLotArea?: Measure;
  /**
   * Optional shared `ValueBasis` provenance recorded on the parcel (`set_element_basis`):
   * pass one `ValueBasisInput` to apply to every requirement written in this call, or a
   * per-field map (with `null` to clear a field's recorded basis).
   */
  readonly valueBasis?: ValueBasisInput | Readonly<Partial<Record<CivilZoningRequirementField, ValueBasisInput | null>>>;
}

export interface CivilTerrainWallContactSpec {
  readonly id: string;
  readonly wallId: string;
  readonly wallSide: "left" | "right";
  readonly terrainId: string;
  /** The two plan points that end the stretch. It runs between where they fall on the wall. */
  readonly from: PlanPoint;
  readonly to: PlanPoint;
  readonly gradeLineId?: string;
}

export interface CivilGradingSpotSpec {
  readonly id?: string;
  readonly x: Measure | number;
  readonly y: Measure | number;
  readonly elevation: Measure | number;
  readonly priority?: number;
}

export interface CivilSpotElevationSpec {
  readonly id: string;
  /** Finished grade, meet existing, or top of curb. */
  readonly role: "grade" | "meet" | "top_of_curb";
  readonly x: Measure | number;
  readonly y: Measure | number;
  /** Model elevation; the plan prints it on the site's vertical datum. */
  readonly elevation: Measure | number;
  /** Where the elevation came from. */
  readonly basis: "survey" | "design";
  /** Printed code. Absent: FG, ME or TC by role. */
  readonly label?: string;
  readonly level?: string;
}

export interface CivilBucketReplay {
  readonly surfaceId: string;
  /** Length unit for all returned coordinates. Face corners index points from zero. */
  readonly linearUnit: string;
  readonly points: readonly { readonly id: string; readonly easting: number; readonly northing: number; readonly elevation: number }[];
  readonly faces: readonly { readonly a: number; readonly b: number; readonly c: number }[];
}
export interface CivilBucketCutSpec {
  /** A grading surface with the role `proposed`. */
  readonly surfaceId: string;
  /** Centre of the bite. */
  readonly at: PlanPoint;
  /** Along model x. */
  readonly width: Measure | number;
  /** Along model y. */
  readonly length: Measure | number;
  /** At the centre, tapering to zero at the rim. */
  readonly depth: Measure | number;
  /** Your name for this work. Haul totals are grouped by it. */
  readonly label: string;
  /** Leave it out only while New construction is the active phase. */
  readonly phaseId?: string;
  /** Your site's figures. None are assumed. */
  readonly haul: {
    /** Loose volume per in-place volume, 1 to 2. */
    readonly swellLow: number;
    readonly swellHigh: number;
    /** Density in place. */
    readonly bankKgPerM3: number;
    /** What one truck carries, by weight and by volume. */
    readonly payloadKg: number;
    readonly bodyM3: number;
  };
}

export interface CivilBuildGradingSurfaceSpec {
  readonly id?: string;
  readonly name: string;
  readonly role?: "existing" | "proposed" | "unassigned";
  readonly linearUnit?: "ft" | "m" | "mm" | "in";
  /** Omit to use all grading lines (read civil.feature_line), or pass [] for none. */
  readonly featureLineIds?: readonly string[];
  readonly spotPoints?: readonly CivilGradingSpotSpec[];
  /** Spot elevations placed with `civil.spotElevation`; each becomes a TIN vertex. */
  readonly spotElevationIds?: readonly string[];
  readonly padExclusions?: readonly (readonly { readonly x: Measure | number; readonly y: Measure | number }[])[];
  readonly outerBoundary?: readonly { readonly x: Measure | number; readonly y: Measure | number }[];
  readonly hideBoundaries?: readonly (readonly { readonly x: Measure | number; readonly y: Measure | number }[])[];
  readonly compositeBaseSurfaceId?: string;
  readonly level?: string;
}

export interface CivilEarthworkSpec {
  readonly existingId: string;
  readonly proposedId: string;
  readonly topsoilDepth?: Measure | number;
  readonly cutShrinkFactor?: number;
  readonly fillSwellFactor?: number;
  readonly strata?: readonly {
    readonly id?: string;
    readonly name: string;
    readonly depth: Measure | number;
    readonly outline: readonly { readonly x: Measure | number; readonly y: Measure | number }[];
  }[];
  readonly zones?: readonly {
    readonly id: string;
    readonly name: string;
    readonly phase?: string;
    readonly outline: readonly { readonly x: Measure | number; readonly y: Measure | number }[];
  }[];
}

export interface CivilTimeOfConcentrationSpec {
  readonly method: "kirpich" | "tr55";
  readonly length?: Measure | number;
  readonly slopeFtPerFt?: number;
  readonly segments?: readonly Record<string, unknown>[];
  readonly minInletTimeMin?: number;
  readonly returnPeriodYr?: number;
  readonly subareas?: readonly Record<string, unknown>[];
}

export interface CivilStormHydraulicsSpec {
  /** Default 10. Required with `depths`. */
  readonly returnPeriodYr?: number;
  /**
   * The site's own rainfall depths for `returnPeriodYr`, such as NOAA Atlas 14, in place of the built-in made-up table.
   * A pipe whose time of concentration falls outside their durations is refused. A plain number is inches.
   */
  readonly depths?: CivilDesignStormSpec["depths"];
  readonly useIdf?: boolean;
  readonly tailwaterElev?: Measure | number;
  readonly minFreeboard?: Measure | number;
}

export interface CivilHec22SegmentSpec {
  readonly id?: string;
  readonly from: string;
  readonly to: string;
  readonly diameter: Measure | number;
  readonly flowCfs: number;
  readonly length: Measure | number;
  readonly invUpper: Measure | number;
  readonly invLower: Measure | number;
  readonly manningN?: number;
  readonly rimElev?: Measure | number;
  readonly deflectionDeg?: number;
  readonly accessHoleDiam?: Measure | number;
}

export interface CivilHec22Spec {
  readonly segments: readonly CivilHec22SegmentSpec[];
  readonly tailwaterElev?: Measure | number;
  readonly benching?: "flat" | "depressed" | "half" | "full";
  readonly minFreeboard?: Measure | number;
}

export interface CivilInletCapacitySpec {
  readonly placement: "sag" | "on_grade";
  readonly inletType: "grate" | "curb" | "combo";
  readonly flowCfs: number;
  readonly longitudinalSlope?: number;
  readonly crossSlope?: number;
  readonly gutterManningN?: number;
  readonly maxSpread?: Measure | number;
  readonly cloggingFactor?: number;
  readonly grateWidth?: Measure | number;
  readonly grateLength?: Measure | number;
  readonly openAreaFt2?: number;
  readonly perimeter?: Measure | number;
  readonly curbLength?: Measure | number;
  readonly curbHeight?: Measure | number;
  readonly head?: Measure | number;
}

export interface CivilDesignStormSpec {
  readonly durationMin: number;
  /** Block length in whole minutes. Default 5. */
  readonly stepMin?: number;
  /** Reads the pack's synthetic rainfall table. Give this or `depths`. */
  readonly returnPeriodYr?: number;
  /** Published depths for one return period, such as NOAA Atlas 14 at the site. A plain number is inches. */
  readonly depths?: readonly { readonly durationMin: number; readonly depth: Measure | number }[];
}

/** Rain by block, from 0 min, all one length. Dry time is a block with no rain. A plain number is inches. */
export interface CivilStormBlocksSpec {
  readonly blocks: readonly { readonly startMin: number; readonly endMin: number; readonly depth: Measure | number }[];
}

export interface CivilDetentionRoutingSpec {
  readonly area: Measure | number;
  /** Rain that falls over time: what `civil.designStorm` takes, or blocks. Give this or `rainfallIn`. */
  readonly storm?: CivilDesignStormSpec | CivilStormBlocksSpec;
  /** All the rain as a single burst in one time step. Its peak reads far higher than a timed storm's. Give this or `storm`. */
  readonly rainfallIn?: number;
  readonly curveNumber: number;
  readonly tcMin: number;
  /**
   * Time step. For a storm it is, by default, the longest that divides a block evenly and is no longer than 0.133 Tc.
   * One longer than 0.25 of the unit hydrograph's time to peak is warned about. It need not divide the block: no rain is lost.
   */
  readonly dtMin?: number;
  readonly basin: Record<string, unknown>;
  readonly outlets: readonly Record<string, unknown>[];
}

export type CivilCulvertEntranceType =
  | "concrete_square_edge_headwall"
  | "concrete_groove_end_headwall"
  | "concrete_groove_end_projecting"
  | "cmp_headwall"
  | "cmp_mitered_to_slope"
  | "cmp_projecting"
  | "box_wingwall_30_to_75"
  | "box_wingwall_90_headwall"
  | "box_wingwall_parallel";

export interface CivilCulvertHydraulicsSpec {
  readonly shape: "circular" | "box";
  readonly barrels?: number;
  /** Circular culvert diameter (plain number is inches). */
  readonly diameter?: Measure | number;
  /** Box culvert span / width (plain number is feet). */
  readonly span?: Measure | number;
  /** Box culvert rise / height (plain number is feet). */
  readonly rise?: Measure | number;
  readonly entranceType: CivilCulvertEntranceType;
  readonly flowCfs: number;
  /** Culvert barrel length (plain number is feet). */
  readonly length: Measure | number;
  /** Inlet invert elevation (plain number is feet). */
  readonly inletInvert: Measure | number;
  /** Outlet invert elevation (plain number is feet). */
  readonly outletInvert: Measure | number;
  /** Tailwater depth above outlet invert (plain number is feet; default 0). */
  readonly tailwaterDepth?: Measure | number;
  /** Roadway crest elevation for overtopping and freeboard checks (plain number is feet). */
  readonly roadwayCrestElev: Measure | number;
  readonly material?: "concrete" | "cmp" | "hdpe";
  readonly manningN?: number;
  readonly manningNSource?: string;
  readonly maxHwToD?: number;
  /** Minimum required roadway freeboard (plain number is feet; default 1.0 ft). */
  readonly minFreeboard?: Measure | number;
  readonly maxOutletVelocityFps?: number;
}

export interface CivilCulvertHydraulicsBlockOptions {
  readonly id?: string;
  readonly title?: string;
  readonly mark?: string;
  readonly textSize?: Measure;
}

export interface CivilInletChartBoxSpec {
  readonly x: Measure;
  readonly y: Measure;
  readonly width: Measure;
  readonly height: Measure;
}

export interface CivilInletChartOptions {
  readonly id?: string;
  readonly title?: string;
  readonly curveId?: string;
  readonly autoZoom?: boolean;
  readonly maxHeadFt?: number;
  readonly maxFlowCfs?: number;
  readonly designHeadFt?: number;
  readonly designFlowCfs?: number;
}

export interface CivilFireFlowSpec {
  readonly areaFt2: number;
  readonly constructionType?: "IA" | "IB" | "IIA" | "IIB" | "IIIA" | "IIIB" | "IV" | "VA" | "VB";
  readonly constructionFactor?: number;
  readonly sprinklerReductionPct?: number;
  readonly minFireFlowGpm?: number;
}

export interface CivilUtilityDemandUseSpec {
  readonly label?: string;
  readonly useType:
    | "office"
    | "warehouse"
    | "industrial_flex"
    | "retail"
    | "restaurant"
    | "assembly"
    | "residential"
    | "medical";
  readonly areaFt2: number;
  readonly occupancyCount?: number;
  readonly rateGpdPerUnit?: number;
  readonly sanitaryReturnFraction?: number;
}

export interface CivilUtilityDemandSpec {
  readonly uses?: readonly CivilUtilityDemandUseSpec[];
  readonly readModelSpaces?: boolean;
  readonly defaultModelUseType?: CivilUtilityDemandUseSpec["useType"];
  readonly waterPeakDayFactor?: number;
  readonly waterPeakHourFactor?: number;
  readonly sanitaryPeakingFactor?: number;
}

export interface CivilPressureHydraulicsSpec {
  readonly length: Measure | number;
  readonly diameter: Measure | number;
  readonly flowGpm: number;
  readonly hazenWilliamsC?: number;
  readonly material?: string;
  readonly inletPressurePsi?: number;
  readonly elevationChange?: Measure | number;
  readonly fitting?: "dead_end" | "tee" | "bend_90" | "bend_45" | "bend_22_5" | "bend_11_25";
  readonly testPressurePsi?: number;
  readonly soilBearingPsf?: number;
  readonly safetyFactor?: number;
  readonly coverDepth?: Measure | number;
  readonly soilUnitWeightPcf?: number;
  readonly soilFrictionAngleDeg?: number;
}

export interface CivilSanitaryHydraulicsSpec {
  readonly diameter: Measure | number;
  readonly slopePct: number;
  readonly peakFlowGpm?: number;
  readonly peakFlowCfs?: number;
  readonly manningN?: number;
  readonly material?: string;
  readonly pipeRole?: "main" | "lateral";
}

export interface CivilSiteDiagnosticsSpec {
  readonly surfaceId?: string;
  readonly minCoverFt?: number;
  readonly minVerticalClearanceIn?: number;
  readonly minHorizontalClearanceFt?: number;
}

export interface CivilSiteUtilitiesSpec {
  readonly surfaceId?: string;
  readonly waterCover?: Measure | number;
  readonly sewerCover?: Measure | number;
  readonly stormCover?: Measure | number;
  readonly dryCover?: Measure | number;
  readonly minHorizontalSep?: Measure | number;
  readonly minVerticalSep?: Measure | number;
}

export interface CivilStormLayoutSpec {
  readonly name: string;
  readonly level?: string;
  readonly idPrefix?: string;
  readonly structures: readonly {
    readonly name: string;
    readonly kind: "catchBasin" | "manhole" | "tee" | "chamber" | "outfall";
    readonly x: Measure | number;
    readonly y: Measure | number;
    readonly rim: Measure | number;
    readonly width: Measure | number;
    readonly length?: Measure | number;
    readonly sump?: Measure | number;
    readonly orificeDiameter?: Measure | number;
  }[];
  readonly pipes: readonly {
    readonly name: string;
    readonly from: string;
    readonly to: string;
    readonly diameter: Measure | number;
    readonly startInvert: Measure | number;
    readonly endInvert: Measure | number;
  }[];
}

export interface CivilImportLandXmlPipeNetworksSpec {
  readonly landXml: string;
  readonly level?: string;
  readonly idPrefix?: string;
  readonly includeAlignments?: boolean;
}

export interface CivilExportLandXmlSpec {
  readonly linearUnit?: "foot" | "meter";
  readonly includeSurfaces?: boolean;
  readonly includeAlignments?: boolean;
  readonly projectName?: string;
}

export interface CivilExportLandXmlFileSpec extends CivilExportLandXmlSpec {
  /** Pipe diameter unit (`"inch"` default for imperial, `"millimeter"` default for metric). */
  readonly diameterUnit?: "inch" | "millimeter" | "foot" | "meter";
  /** Optional list of civil pipe network system IDs to include. */
  readonly networkIds?: readonly string[];
  /** Optional download file name (`.xml` appended if omitted). */
  readonly fileName?: string;
  /** Optional label shown in `exported_files`. */
  readonly label?: string;
}

/** The civil plan graphics a floor/site plan draws (`view.props.civilSite`), as `civil.setSitePlanGraphics` sets them. */
export const CIVIL_SITE_PLAN_MODES = ["off", "site_plan", "grading", "esc", "landscaping", "utilities", "photometrics"] as const;
export type CivilSitePlanMode = (typeof CIVIL_SITE_PLAN_MODES)[number];

export interface CivilSitePlanGraphicsSpec {
  /**
   * What the plan draws: `"site_plan"` (C-100 parcel bearings, setbacks, easements, parking striping, swept path),
   * `"grading"` (contours, FFE and elevation datum note), `"esc"`, `"landscaping"`, `"utilities"`,
   * `"photometrics"` (halftoned civil context), or `"off"`. Absent: keeps the view's current mode.
   */
  readonly mode?: CivilSitePlanMode;
  /**
   * Mask the building interior with a white fill and bold footprint, titled with the selected finished floor when given. Default true.
   * On a site plan the title prints the gross floor area, as `civil.site_statistics` counts it: the floors in use, not a roof
   * deck over them or a pad at a door. A slab with a room, a space or a storey of wall on it is always a floor.
   */
  readonly maskBuildingInterior?: boolean;
  /** Draw parcel boundary bearing/distance labels (`L1..Ln`) on the plan (site_plan). Default true. */
  readonly showMetesAndBounds?: boolean;
  /** Draw 9'×18' parking stall striping and ADA aisles in parking bays (site_plan). Default true. */
  readonly showParkingStriping?: boolean;
  /** Show swept paths by default on site plans. On grading plans, opt in to saved terrain checks. */
  readonly showSweptPath?: boolean;
  /** Grading plan: draw the live ponding result for this proposed surface; null clears it. */
  readonly pondingSurfaceId?: string | null;
  /** E&SC: show only this construction stage's BMPs (`construction_stage` id). */
  readonly escStageId?: string;
  /** Draw the compact legend (and, on grading, the elevation datum note). Default true. */
  readonly showLegend?: boolean;
  /**
   * `"datum"`: contours, spot grades and FFE print in the site's vertical datum (`building.setSiteCrs`
   * `verticalDatum` + `projectBaseElevation`), e.g. `FFE 115.00' NAVD88`. `"project"` (default): project elevations.
   */
  readonly elevations?: "datum" | "project";
  /** Flat slab whose top is the finished floor. Omit to keep the current selection or pass null to clear it. */
  readonly finishedFloorSlabId?: string | null;
  /** Draw zone fills and shading. Default true. */
  readonly showFills?: boolean;
  /** Draw zone outlines, the parcel boundary included. Default true. */
  readonly showOutlines?: boolean;
  /** Draw zone hatching (easements, planting beds, stockpiles). Default true. */
  readonly showHatching?: boolean;
  /** Draw the overlay's zone labels and bearings. Default true. */
  readonly showZoneLabels?: boolean;
  /**
   * One zone's own colour (`#rrggbb`) and outline pen, by zone id. Beats the view's category colour and pen for
   * its class. Replaces the view's whole map; `{}` clears it.
   */
  readonly zoneStyles?: Readonly<Record<string, { readonly colour?: string; readonly weight?: "thin" | "medium" | "wide" | "heavy" }>>;
  /** Live derived buildable-envelope overlay drawn on site plans from per-edge setbacks and optional height cap. */
  readonly zoningEnvelope?: {
    readonly parcelId: string;
    readonly edges: readonly CivilEdgeRole[];
    readonly setbacks: { readonly front?: CivilSetbackControl; readonly side?: CivilSetbackControl; readonly rear?: CivilSetbackControl };
    readonly heightCap?: CivilHeightCapControl;
    readonly showEdgeLabels?: boolean;
  };
}

const CIVIL_SITE_PLAN_KEYS = ["mode", "maskBuildingInterior", "showMetesAndBounds", "showParkingStriping", "showSweptPath", "pondingSurfaceId", "escStageId", "showLegend", "elevations", "finishedFloorSlabId", "showFills", "showOutlines", "showHatching", "showZoneLabels", "zoneStyles", "zoningEnvelope"] as const;
const ZONING_REQUIREMENTS_OPTIONS = knownOptionKeys<CivilZoningRequirementsSpec>({
  parcelNumber: true, zoningDistrict: true, deedRef: true, maxFar: true, maxImperviousPct: true, minOpenSpacePct: true,
  maxLotCoveragePct: true, iteLandUseCode: true, parkingRatioPer1000Sf: true, requiredLoadingSpaces: true,
  frontSetback: true, sideSetback: true, rearSetback: true, heightCap: true, heightCapBasis: true, recordedLotArea: true,
  valueBasis: true,
});
const ZONING_REQUIREMENT_PARAM_KEY: Readonly<Record<CivilZoningRequirementField, string>> = {
  parcelNumber: "civil.parcel_number",
  zoningDistrict: "civil.zoning_district",
  deedRef: "civil.deed_ref",
  maxFar: "civil.max_far",
  maxImperviousPct: "civil.max_impervious_pct",
  minOpenSpacePct: "civil.min_open_space_pct",
  maxLotCoveragePct: "civil.max_lot_coverage_pct",
  iteLandUseCode: "civil.ite_land_use_code",
  parkingRatioPer1000Sf: "civil.parking_ratio_per_1000sf",
  requiredLoadingSpaces: "civil.required_loading_spaces",
  frontSetback: "civil.front_setback_mm",
  sideSetback: "civil.side_setback_mm",
  rearSetback: "civil.rear_setback_mm",
  heightCap: "civil.height_cap_mm",
  heightCapBasis: "civil.height_cap_basis",
  recordedLotArea: "civil.recorded_lot_area_mm2",
};
const ZONING_REQUIREMENT_FIELD_KEYS = knownOptionKeys<Record<CivilZoningRequirementField, true>>({
  parcelNumber: true, zoningDistrict: true, deedRef: true, maxFar: true, maxImperviousPct: true, minOpenSpacePct: true,
  maxLotCoveragePct: true, iteLandUseCode: true, parkingRatioPer1000Sf: true, requiredLoadingSpaces: true,
  frontSetback: true, sideSetback: true, rearSetback: true, heightCap: true, heightCapBasis: true, recordedLotArea: true,
});

/** A hash of the exact native record visible to this script. It does not sign it or assert authorship. */
export interface CivilSiteEvidencePin { readonly id: string; readonly sha256: string }

/** What `civil.utilityGroundProfile` samples: one grading surface above 1 to 16 straight pipes. */
export interface CivilUtilityGroundProfileSpec {
  /** The grading surface's id (`gs-…`). No other surface is used, even where this one has a gap. */
  readonly surface: string;
  /** Straight pipe run segment ids, 1 to 16, each once. */
  readonly segments: readonly string[];
  /** Most distance between stations (50 mm to 100 m). A bare number is mm. Stations fall evenly, both ends included. */
  readonly spacing: Measure | number;
  /** A stated vertical uncertainty of the ground, either side. Absent: unknown, not zero, and no cover range is given. */
  readonly verticalUncertainty?: Measure | number;
}

/** One sampled station. Elevations are model elevations in mm. */
export interface CivilGroundProfileStation {
  /** Start a new ground line here when the interval crosses missing or conflicting terrain. */
  readonly breakBefore?: true;
  readonly stationMm: number;
  readonly pointMm: { readonly x: number; readonly y: number };
  /** Null where the surface has no face. */
  readonly groundMm: number | null;
  readonly crownMm: number;
  readonly invertMm: number;
  /** Ground minus crown at this station only, or null without ground. */
  readonly coverMm: number | null;
  readonly coverRangeMm: { readonly low: number; readonly high: number } | null;
}

export type CivilGroundProfileSegment =
  | {
      readonly id: string;
      readonly state: "not_read";
      readonly reason: "not_found" | "not_a_straight_pipe" | "no_level" | "outer_diameter_unknown" | "half_recorded_inverts" | "no_plan_length";
      readonly message: string;
    }
  | {
      readonly id: string;
      readonly state: "read";
      readonly lengthMm: number;
      readonly outerDiameterMm: number;
      readonly diameterBasis: "recorded_outer_diameter" | "pipe_table";
      readonly invertBasis: "recorded_inverts" | "pipe_geometry";
      readonly samples: readonly CivilGroundProfileStation[];
      readonly coverage: { readonly requested: number; readonly known: number; readonly missingStationsMm: readonly number[] };
    };

const GROUND_PROFILE_OPTIONS = knownOptionKeys<CivilUtilityGroundProfileSpec>({ surface: true, segments: true, spacing: true, verticalUncertainty: true });

export interface CivilUtilityGroundProfile {
  readonly surfaceId: string;
  readonly spacingMm: number;
  readonly verticalUncertaintyMm: number | null;
  readonly segments: readonly CivilGroundProfileSegment[];
  /** Sampled stations are not continuous ground and not a minimum-cover decision. */
  readonly note: string;
}

/** One pipe bound to one CAD layer for `civil.reviewCadUtilityRevision`. */
export interface CivilCadUtilityBinding {
  /** A straight pipe run segment id. Each pipe once. */
  readonly segment: string;
  /** The CAD layer that holds exactly one 3D line for this pipe in each revision. Matched without case. Each layer once. */
  readonly layer: string;
  /** What the line's height marks: the pipe's invert, its centreline, or its outside crown. */
  readonly z: "invert" | "centerline" | "crown";
}

/** What `civil.reviewCadUtilityRevision` compares: two linked CAD revisions, one grading surface, 1 to 16 pipes. */
export interface CivilCadUtilityRevisionSpec {
  /** The earlier linked DWG or DXF (`documents.linkCad` id). */
  readonly before: string;
  /** The later linked DWG or DXF. */
  readonly after: string;
  /** The grading surface's id (`gs-…`), for cover at the ends. */
  readonly surface: string;
  /** The drawings' unit, stated. Each drawing must be linked in it, and a file header that names another unit is refused. */
  readonly unit: "mm" | "cm" | "m" | "in" | "ft";
  readonly bindings: readonly CivilCadUtilityBinding[];
}

/** One revision's line for a pipe. Elevations are model elevations in mm; pairs are [pipe start, pipe end]. */
export type CivilCadRevisionLine =
  | { readonly state: "not_read"; readonly reason: "no_line" | "several_lines" | "flat_line" | "cannot_orient"; readonly lines: number; readonly message: string }
  | {
      readonly state: "read";
      /** True when the line was drawn from the pipe's end towards its start. */
      readonly reversed: boolean;
      readonly endsMm: readonly [{ readonly x: number; readonly y: number }, { readonly x: number; readonly y: number }];
      readonly invertsMm: readonly [number, number];
      /** Rise over run from start to end. Negative falls towards the pipe's end. */
      readonly slope: number;
      /** Plan distance from each saved pipe end to the matched line end. */
      readonly planShiftMm: readonly [number, number];
      /** This line's invert minus the saved pipe's. */
      readonly invertShiftMm: readonly [number, number];
      /** Ground minus outside crown at each line end, or null where the surface has no face. */
      readonly endCoverMm: readonly [number | null, number | null];
    };

export type CivilCadRevisionRow =
  | {
      readonly segment: string; readonly layer: string; readonly z: CivilCadUtilityBinding["z"];
      readonly state: "not_read";
      readonly reason: "not_found" | "not_a_straight_pipe" | "no_level" | "outer_diameter_unknown" | "half_recorded_inverts" | "no_plan_length";
      readonly message: string;
    }
  | {
      readonly segment: string; readonly layer: string; readonly z: CivilCadUtilityBinding["z"];
      readonly state: "read";
      readonly outerDiameterMm: number;
      readonly saved: {
        readonly invertBasis: "recorded_inverts" | "pipe_geometry";
        readonly invertsMm: readonly [number, number];
        readonly slope: number;
        readonly endCoverMm: readonly [number | null, number | null];
      };
      readonly before: CivilCadRevisionLine;
      readonly after: CivilCadRevisionLine;
      /** After minus before, at the pipe's start and end, when both revisions were read. */
      readonly revisionInvertShiftMm: readonly [number, number] | null;
    };

export interface CivilCadUtilityRevision {
  readonly before: { readonly underlayId: string; readonly name: string; readonly version: number };
  readonly after: { readonly underlayId: string; readonly name: string; readonly version: number };
  readonly surfaceId: string;
  readonly unit: CivilCadUtilityRevisionSpec["unit"];
  readonly rows: readonly CivilCadRevisionRow[];
  /** A read: nothing is changed or connected. */
  readonly note: string;
}

const CAD_REVISION_OPTIONS = knownOptionKeys<CivilCadUtilityRevisionSpec>({ before: true, after: true, surface: true, unit: true, bindings: true });
const CAD_BINDING_OPTIONS = knownOptionKeys<CivilCadUtilityBinding>({ segment: true, layer: true, z: true });

/** What `civil.regradeToCadSurvey` re-grades: one pipe, bound to one layer of one linked CAD survey. */
export interface CivilCadSurveyRegradeSpec extends CivilCadUtilityBinding {
  /** The linked DWG or DXF survey to grade to (`documents.linkCad` id), usually the later revision. */
  readonly drawing: string;
  /** The drawing's unit, stated, as for `civil.reviewCadUtilityRevision`. */
  readonly unit: CivilCadUtilityRevisionSpec["unit"];
  /** A surveyed end within this of the saved invert is the end held. Default 3 mm, at most 100 mm. */
  readonly tolerance?: Measure;
  /** How far in plan the surveyed line's ends may sit from the pipe's. Default 100 mm, at most 5 m. */
  readonly planTolerance?: Measure;
}

interface CivilCadSurveyCompared {
  readonly segment: string;
  readonly layer: string;
  readonly z: CivilCadUtilityBinding["z"];
  readonly drawing: { readonly underlayId: string; readonly name: string; readonly version: number };
  readonly unit: CivilCadUtilityRevisionSpec["unit"];
  readonly toleranceMm: number;
  readonly planToleranceMm: number;
  /** [pipe start, pipe end], model elevations in mm. */
  readonly savedInvertsMm: readonly [number, number];
  readonly surveyInvertsMm: readonly [number, number];
  /** Surveyed minus saved. */
  readonly invertShiftMm: readonly [number, number];
  readonly planShiftMm: readonly [number, number];
  readonly reversed: boolean;
  /** Rise over run from start to end. Negative falls towards the end. */
  readonly savedSlope: number;
  readonly surveySlope: number;
  readonly message: string;
}

interface CivilCadSurveyRegradeStep {
  /** The end whose surveyed invert already matches: it keeps its height. */
  readonly hold: "start" | "end";
  /** The end the pipe drains towards. */
  readonly downstream: "start" | "end";
  /** `routes.slope`'s `keep` for this hold. */
  readonly keep: "downstream" | "upstream";
  /** Fall over the saved plan length that lands the moving end on the surveyed invert. */
  readonly fallMm: number;
  readonly planLengthMm: number;
  /** Inverts after the re-grade: the held end as saved, the moving end as surveyed. */
  readonly targetInvertsMm: readonly [number, number];
}

/** What `civil.regradeToCadSurvey` did. `graded` lists the pieces `routes.slope` re-graded: none when the pipe already matches. */
export type CivilCadSurveyRegrade =
  | (CivilCadSurveyCompared & { readonly state: "matches"; readonly graded: readonly string[] })
  | (CivilCadSurveyCompared & CivilCadSurveyRegradeStep & { readonly state: "regrade"; readonly graded: readonly string[] });

type CadSurveyRegradePlan =
  | { readonly state: "refused"; readonly reason: string; readonly message: string }
  | (CivilCadSurveyCompared & { readonly state: "matches" })
  | (CivilCadSurveyCompared & CivilCadSurveyRegradeStep & { readonly state: "regrade" });

const CAD_REGRADE_OPTIONS = knownOptionKeys<CivilCadSurveyRegradeSpec>({ segment: true, layer: true, z: true, drawing: true, unit: true, tolerance: true, planTolerance: true });

/** Optional model-space offset applied to surveyed CAD pipe endpoints. Bare numbers are mm. */
export interface CivilCadSurveyOffsetSpec {
  readonly x?: Measure | number;
  readonly y?: Measure | number;
  readonly z?: Measure | number;
}

/** What `civil.addCadSurveyPipe` places: one new straight site pipe from a 3D CAD layer line, copying a named existing site pipe. */
export interface CivilCadSurveyNewPipeSpec {
  /** The linked DWG or DXF underlay (`documents.linkCad` id). */
  readonly underlay: string;
  /** The drawing's unit, stated, as for `civil.reviewCadUtilityRevision`. */
  readonly unit: CivilCadUtilityRevisionSpec["unit"];
  /** Optional model-space offset applied to both endpoints (defaults to zero). Bare numbers are mm. */
  readonly offset?: CivilCadSurveyOffsetSpec;
  /** The CAD layer holding exactly one 3D line for the new pipe. Matched without case. */
  readonly layer: string;
  /** What the line's height marks: the pipe's invert, its centreline, or its outside crown. */
  readonly z: CivilCadUtilityBinding["z"];
  /** Named existing straight water, sanitary, or storm pipe id whose size, material, service/system, level and OD are copied. */
  readonly templateSegment: string;
  /** Optional id for the new pipe segment. Absent: a fresh deterministic id. */
  readonly id?: string;
}

/** What `civil.addCadSurveyPipe` placed. Both ends are always left unconnected. */
export interface CivilCadSurveyNewPipe {
  readonly state: "add";
  readonly segmentId: string;
  readonly underlay: { readonly underlayId: string; readonly name: string; readonly version: number };
  readonly unit: CivilCadUtilityRevisionSpec["unit"];
  readonly layer: string;
  readonly z: CivilCadUtilityBinding["z"];
  readonly templateSegmentId: string;
  readonly offsetMm: { readonly xMm: number; readonly yMm: number; readonly zMm: number };
  readonly template: {
    readonly segmentId: string;
    readonly systemId: string;
    readonly systemKind: string;
    readonly systemName: string;
    readonly levelId: string;
    readonly size: { readonly shape: "pipe"; readonly nominalMm: number; readonly material: string; readonly materialId?: string; readonly spec?: string };
    readonly outerDiameterMm: number;
    readonly diameterBasis: "recorded_outer_diameter" | "pipe_table";
  };
  /** Level-relative centreline endpoints in mm on the template pipe's level. */
  readonly startMm: { readonly x: number; readonly y: number; readonly z: number };
  readonly endMm: { readonly x: number; readonly y: number; readonly z: number };
  /** Recorded start and end invert elevations (model elevation, mm). */
  readonly invertsMm: readonly [number, number];
  readonly planLengthMm: number;
  readonly slope: number;
  readonly connected: false;
  readonly message: string;
}

type CadSurveyNewPipePlan =
  | { readonly state: "refused"; readonly reason: string; readonly message: string }
  | Omit<CivilCadSurveyNewPipe, "segmentId"> & { readonly segmentId?: string };

/** One named open end of a straight site pipe for `civil.joinCadSurveyPipe`. */
export interface CivilCadSurveyJoinEndSpec {
  readonly segment: string;
  readonly end: "start" | "end";
}

/** What `civil.joinCadSurveyPipe` joins: two named open ends that already meet, face each other, and match in service/system and size. */
export interface CivilCadSurveyJoinSpec {
  /** The surveyed pipe's named open end. */
  readonly from: CivilCadSurveyJoinEndSpec;
  /** The existing site pipe's named open end. */
  readonly to: CivilCadSurveyJoinEndSpec;
  /** Maximum 3D distance between the ends. Defaults to the model's connector tolerance and cannot exceed it. Bare numbers are mm. */
  readonly tolerance?: Measure | number;
}

/** What `civil.joinCadSurveyPipe` joined via `connect_runs`. */
export interface CivilCadSurveyJoin {
  readonly state: "join";
  readonly from: { readonly segmentId: string; readonly end: "start" | "end" };
  readonly to: { readonly segmentId: string; readonly end: "start" | "end" };
  readonly toleranceMm: number;
  readonly systemId: string;
  readonly systemKind: string;
  readonly systemName: string;
  readonly size: { readonly shape: "pipe"; readonly nominalMm: number; readonly material: string; readonly materialId?: string; readonly spec?: string };
  readonly gapMm: number;
  readonly angleOffDeg: number;
  readonly connected: true;
  readonly message: string;
}

type CadSurveyJoinPlan =
  | { readonly state: "refused"; readonly reason: string; readonly message: string }
  | Omit<CivilCadSurveyJoin, "connected">;

const CAD_NEW_PIPE_OPTIONS = knownOptionKeys<CivilCadSurveyNewPipeSpec>({ underlay: true, unit: true, offset: true, layer: true, z: true, templateSegment: true, id: true });
const CAD_OFFSET_OPTIONS = knownOptionKeys<CivilCadSurveyOffsetSpec>({ x: true, y: true, z: true });
const CAD_JOIN_OPTIONS = knownOptionKeys<CivilCadSurveyJoinSpec>({ from: true, to: true, tolerance: true });
const CAD_JOIN_END_OPTIONS = knownOptionKeys<CivilCadSurveyJoinEndSpec>({ segment: true, end: true });

type SiteRuleBasis = { readonly id: string; readonly basis: string };
export type CivilSiteConstraint = SiteRuleBasis & (
  | { readonly kind: "elevation"; readonly surface: CivilSiteEvidencePin; readonly at: { readonly x: Measure; readonly y: Measure }; readonly minimum: Measure; readonly maximum: Measure }
  | { readonly kind: "parcel_footprint"; readonly parcel: CivilSiteEvidencePin; readonly footprint: CivilSiteEvidencePin }
  | { readonly kind: "phase_footprint"; readonly parcel: CivilSiteEvidencePin; readonly footprint: CivilSiteEvidencePin; readonly limit: CivilSiteEvidencePin; readonly stage: CivilSiteEvidencePin }
  | { readonly kind: "access_grade"; readonly line: CivilSiteEvidencePin; readonly maxGradePct: number; readonly maxCrossSlopePct: number }
  | { readonly kind: "drainage_grade"; readonly line: CivilSiteEvidencePin; readonly minFallPct: number }
  | { readonly kind: "sampled_utility_cover"; readonly surface: CivilSiteEvidencePin; readonly segment: CivilSiteEvidencePin; readonly level: CivilSiteEvidencePin; readonly system: CivilSiteEvidencePin; readonly minimum: Measure; readonly step: Measure }
  | { readonly kind: "external_evidence"; readonly role: "foundation_ground_and_reactions" | "roof_loads_and_clearance" | "utility_owner_approval"; readonly reference: string }
);

export interface CivilSiteConstraintsSpec {
  readonly site: CivilSiteEvidencePin;
  readonly datum: string;
  readonly rules: readonly CivilSiteConstraint[];
}

export interface CivilSiteConstraintsReport {
  readonly schema: "civil-site-constraints/1";
  readonly modelId: string;
  readonly revision: number;
  readonly site: CivilSiteEvidencePin;
  readonly datum: string;
  readonly rows: readonly {
    readonly criterion: SiteRuleBasis & { readonly kind: CivilSiteConstraint["kind"] };
    readonly status: "meets" | "does_not_meet" | "unresolved";
    readonly message: string;
    readonly measurements?: Readonly<Record<string, number>>;
  }[];
  readonly counts: { readonly meets: number; readonly doesNotMeet: number; readonly unresolved: number };
  /** Canonical checksum of the report without this field, not a signature or approval. */
  readonly sha256: string;
}

/** Where a stated control comes from. Only `verified: true` counts as checked against the code; anything else leaves the study `not_checked`. */
export interface CivilYieldSource {
  readonly source: string;
  readonly verified?: boolean;
}

/** A stated control: its value, or `none: true` when the code has no such control. Both carry their source. */
export type CivilYieldControl<T> = (CivilYieldSource & { readonly value: T }) | (CivilYieldSource & { readonly none: true });

/** One unit type in a site yield study's `unitMix`: its name, net rentable area, share of units (shares sum to 1), and optional per-type parking ratio. */
export interface CivilYieldUnitTypeSpec {
  readonly name: string;
  /** Net rentable area of one unit of this type (an area measure). */
  readonly area: Measure;
  /** Target share of units, strictly greater than 0 and at most 1. Shares across `unitMix` must sum to 1.0. */
  readonly share: number;
  /** Optional parking stalls required per unit of this type (supply either once at top level or on every entry of `unitMix`, not both). */
  readonly parkingPerUnit?: number;
}

/** One upper-storey step-back tier for `civil.yieldStudy`. Supply exactly one of `inset`, `footprintFactor`, or `maxFootprint`. */
export interface CivilYieldStepBackSpec {
  /** First storey where this step-back applies (integer 2 or higher). */
  readonly fromStorey: number;
  /** Uniform inward inset from the base buildable footprint (length measure). */
  readonly inset?: Measure;
  /** Fraction of the base buildable footprint (more than 0 and at most 1). */
  readonly footprintFactor?: number;
  /** Maximum gross floorplate area for this tier (area measure). */
  readonly maxFootprint?: Measure;
  /** Optional source or code basis for this step-back rule. */
  readonly source?: string;
}

/** Derived buildable footprint from parcel setbacks (the same inputs `civil.zoningEnvelope` takes), in place of a drawn setback zone. */
export interface CivilYieldEnvelopeSpec {
  /** One role per parcel edge, in outline order: edge 0 runs from the parcel's first point to its second. */
  readonly edges?: readonly CivilEdgeRole[];
  /** Setback for each role used by `edges`, with its source or `{ fromParcel: true }`. */
  readonly setbacks?: { readonly front?: CivilSetbackControl; readonly side?: CivilSetbackControl; readonly rear?: CivilSetbackControl };
}

export interface CivilYieldStudySpec {
  /** "imperial" (sf, ft) or "metric" (m², m) for the worked steps. Figures come back as measures either way. */
  readonly display: "imperial" | "metric";
  /** The zoning controls, each with its source. Each one is needed: a missing one gives `not_checked` naming it. */
  readonly controls?: {
    readonly maxHeight?: CivilYieldSource & { readonly value: Measure };
    /** A FAR value, `{ none: true }`, or `{ fromParcel: true }` to use the FAR stored on the parcel by `civil.setZoningRequirements`. */
    readonly maxFar?: CivilYieldControl<number> | (Partial<CivilYieldSource> & { readonly fromParcel: true });
    /** Lot coverage limit in percent of the parcel area. */
    readonly maxCoveragePct?: CivilYieldControl<number>;
  };
  /** Floor-to-floor heights: the ground storey and the typical storeys above it. */
  readonly floorToFloor?: { readonly ground?: Measure; readonly typical?: Measure };
  /** Net-to-gross efficiency, more than 0 and at most 1. */
  readonly efficiency?: number;
  /** Average unit size (an area measure). Supply either `unitSize` or `unitMix`, not both. */
  readonly unitSize?: Measure;
  /** Explicit unit mix in place of one average unit size (shares must be positive and sum to 1.0). Supply either `unitSize` or `unitMix`, not both. */
  readonly unitMix?: readonly CivilYieldUnitTypeSpec[];
  /** Optional upper-storey step-backs reducing floorplates above lower storeys (by uniform `inset`, `footprintFactor`, or `maxFootprint`). */
  readonly stepBacks?: readonly CivilYieldStepBackSpec[];
  /** Parking stalls per unit. Optional: without it (and without per-type ratios in `unitMix`) stalls are not worked (null), never zero. */
  readonly parkingPerUnit?: number;
  /** The setback zone to use as the buildable footprint, when the parcel holds more than one or the script doesn't read every zone. Mutually exclusive with `envelope`. */
  readonly buildableZone?: string;
  /** Derive the buildable footprint from parcel setbacks (via `civil.zoningEnvelope`) instead of reading a drawn setback zone. Mutually exclusive with `buildableZone`. */
  readonly envelope?: CivilYieldEnvelopeSpec;
  /** Where the floor-to-floor, efficiency, unit size/mix, step-back and parking assumptions come from, shown on each step. */
  readonly basis?: string;
}

export type CivilYieldBindingControl = "far" | "height" | "coverage" | "setbacks";

export type CivilYieldFootprintSource =
  | { readonly kind: "drawn_setback_zone"; readonly zoneId: string; readonly zoneName: string | null; readonly source: string }
  | { readonly kind: "derived_setbacks"; readonly geometry: "exact" | "approximate" | null; readonly source: string };

export interface CivilYieldUnitMixRow {
  readonly name: string;
  readonly area: Measure;
  readonly targetShare: number;
  readonly actualShare: number;
  readonly units: number;
  readonly allocatedArea: Measure;
  readonly parkingPerUnit: number | null;
  /** Exact parking demand for this unit type (`units × parkingPerUnit`), or null when no parking ratio is supplied. */
  readonly stalls: number | null;
}

export interface CivilYieldStoreyRow {
  readonly storey: number;
  readonly elevationFrom: Measure;
  readonly floorToFloor: Measure;
  readonly stepBack: string | null;
  readonly buildableFootprint: Measure;
  readonly envelopeGross: Measure;
  readonly grossArea: Measure;
  readonly netArea: Measure;
  readonly binding: readonly CivilYieldBindingControl[];
}

export interface CivilYieldStudy {
  readonly schema: "civil-site-yield/1";
  readonly parcelId: string;
  readonly parcelName: string | null;
  readonly buildableZoneId: string | null;
  /** Where the buildable footprint came from: a drawn setback zone or derived parcel setbacks. */
  readonly footprintSource: CivilYieldFootprintSource | null;
  /** `computed`: all inputs given and every control verified. `not_checked`: an input is missing (no figures) or a control is unverified (figures shown). `blocked`: no parcel or buildable footprint in the model, or an inset fails. */
  readonly state: "computed" | "not_checked" | "blocked";
  readonly reasons: readonly string[];
  readonly missing: readonly string[];
  readonly unverified: readonly string[];
  readonly display: "imperial" | "metric";
  readonly storeys: number | null;
  readonly parcelArea: Measure | null;
  readonly buildableFootprint: Measure | null;
  readonly footprintPerStorey: Measure | null;
  readonly envelopeGross: Measure | null;
  readonly farCap: Measure | null;
  readonly grossArea: Measure | null;
  readonly netArea: Measure | null;
  /** Weighted average unit area (`unitSize` in single-unit mode, or `sum(share × area)` for `unitMix`). */
  readonly weightedAverageUnitSize: Measure | null;
  /** Unallocated net rentable area left after reconciling whole unit counts. */
  readonly residualNetArea: Measure | null;
  readonly units: number | null;
  readonly stalls: number | null;
  /** Per-type unit counts and parking demand when `unitMix` is supplied; null otherwise. */
  readonly unitMixBreakdown: readonly CivilYieldUnitMixRow[] | null;
  /** Per-storey gross, net, step-back and binding summary when computed; null when stopped or blocked. */
  readonly storeyBreakdown: readonly CivilYieldStoreyRow[] | null;
  readonly binding: readonly CivilYieldBindingControl[] | null;
  readonly bindingMessage: string | null;
  readonly controls: readonly { readonly control: "height" | "far" | "coverage"; readonly label: string; readonly value: string; readonly source: string; readonly verified: boolean }[];
  readonly steps: readonly { readonly label: string; readonly value: string; readonly source: string }[];
}

interface SiteYieldReadUnitMixRow {
  readonly name: string; readonly areaMm2: number; readonly targetShare: number; readonly actualShare: number;
  readonly units: number; readonly allocatedAreaMm2: number; readonly parkingPerUnit: number | null; readonly stalls: number | null;
}

interface SiteYieldReadStoreyRow {
  readonly storey: number; readonly elevationFromMm: number; readonly floorToFloorMm: number; readonly stepBack: string | null;
  readonly buildableFootprintMm2: number; readonly envelopeGrossMm2: number; readonly grossAreaMm2: number; readonly netAreaMm2: number;
  readonly binding: readonly CivilYieldBindingControl[];
}

interface SiteYieldReadResult extends Omit<
  CivilYieldStudy,
  "parcelArea" | "buildableFootprint" | "footprintPerStorey" | "envelopeGross" | "farCap" | "grossArea" | "netArea"
  | "weightedAverageUnitSize" | "residualNetArea" | "unitMixBreakdown" | "storeyBreakdown"
> {
  readonly parcelAreaMm2: number | null;
  readonly buildableFootprintMm2: number | null;
  readonly footprintPerStoreyMm2: number | null;
  readonly envelopeGrossMm2: number | null;
  readonly farCapMm2: number | null;
  readonly grossAreaMm2: number | null;
  readonly netAreaMm2: number | null;
  readonly weightedAverageUnitSizeMm2: number | null;
  readonly residualNetAreaMm2: number | null;
  readonly unitMixBreakdown: readonly SiteYieldReadUnitMixRow[] | null;
  readonly storeyBreakdown: readonly SiteYieldReadStoreyRow[] | null;
}

/** Where a street extract came from. All three are printed with the streets. */
export interface CivilStreetSource {
  /** The credit the source asks for. OpenStreetMap: "© OpenStreetMap contributors". */
  readonly attribution: string;
  /** Its license. OpenStreetMap: "ODbL 1.0". */
  readonly license: string;
  /** The day the data was exported, YYYY-MM-DD. */
  readonly extractedOn: string;
}

export interface CivilStreetReferenceSpec {
  readonly id: string;
  readonly name: string;
  /** An OpenStreetMap export as GeoJSON: its text, or the parsed object. Nothing is downloaded. */
  readonly geoJson: string | object;
  readonly source: CivilStreetSource;
  /** Streets are cut to a circle this far around the site's base point. At most 2 km. */
  readonly radius: Measure;
  /** Only these `highway` values, such as "primary" or "residential". Leave out for every built one. */
  readonly roadClasses?: readonly string[];
  readonly level?: string;
  /** Put this extract in place of the one with the same id. */
  readonly replace?: boolean;
}

export interface CivilReferenceStreet {
  /** The way in the source, such as "way/123". */
  readonly sourceId: string;
  /** Null when the source gives no name. */
  readonly name: string | null;
  /** The `highway` value in the source. */
  readonly roadClass: string;
  readonly length: Measure;
  /** The parts inside the circle, as plan points. No elevations: the source has none for this site. */
  readonly paths: readonly (readonly PlanPoint[])[];
}

export interface CivilStreetReference {
  readonly id: string;
  readonly name: string;
  readonly source: CivilStreetSource;
  readonly radius: Measure;
  /** "site_changed": the site's location, true north or base point has changed since. Import the streets again. */
  readonly status: "current" | "site_changed";
  /** Always false. A street reference is someone else's map. */
  readonly surveyed: false;
  readonly placedWith: { readonly latitudeDeg: number; readonly longitudeDeg: number; readonly trueNorthDeg: number; readonly basePoint: PlanPoint };
  /** The most the flat map can shift a point inside the circle. The source's own error is not known. */
  readonly flatMapError: Measure;
  readonly streets: readonly CivilReferenceStreet[];
  /** What in the file was not placed, by reason. */
  readonly leftOut: { readonly outside: number; readonly notBuilt: number; readonly otherClass: number; readonly noId: number; readonly unreadable: number };
}

interface StreetReferenceReadRow {
  readonly id: string; readonly name: string; readonly source: CivilStreetSource; readonly radiusMm: number;
  readonly status: "current" | "site_changed"; readonly flatMapErrorMm: number; readonly leftOut: CivilStreetReference["leftOut"];
  readonly placedWith: { readonly latitudeDeg: number; readonly longitudeDeg: number; readonly trueNorthDeg: number; readonly basePointMm: { readonly x: number; readonly y: number } };
  readonly streets: readonly { readonly sourceId: string; readonly name?: string; readonly roadClass: string; readonly paths: readonly (readonly { readonly x: number; readonly y: number }[])[] }[];
}

const STREET_REFERENCE_OPTIONS = knownOptionKeys<CivilStreetReferenceSpec>({
  id: true, name: true, geoJson: true, source: true, radius: true, roadClasses: true, level: true, replace: true,
});
const STREET_REFERENCE_BLOCK_OPTIONS = knownOptionKeys<NonNullable<Parameters<typeof civil.placeStreetReference>[4]>>({ id: true, title: true, textSize: true });

/** Which feature lines to read: omit for every feature line in the model, or pass [] for none. */
export interface CivilFeatureLineExchangeSpec {
  readonly featureLineIds?: readonly string[];
}

/** One feature line as an IFC file states it. Points are in project coordinates, z above project zero. */
export type CivilFeatureLineExchangeLine =
  | {
    readonly id: string; readonly name: string; readonly role: string; readonly closed: boolean;
    /** True: the file writes it as a 3D polyline (IfcPolyline, Axis / Curve3D), placed in its storey. */
    readonly curve: true;
    /** The curve's points in order, a closed line ending on its first point, repeated points left out. */
    readonly points: readonly { readonly x: Measure; readonly y: Measure; readonly z: Measure }[];
    readonly length: Measure; readonly low: Measure; readonly high: Measure;
  }
  | {
    readonly id: string; readonly name: string | null; readonly role: string | null; readonly closed: boolean | null;
    /** False for an omitted selection or a live feature line written without geometry. See reason. */
    readonly curve: false;
    readonly reason: string;
  };

export interface CivilFeatureLineExchange {
  readonly lines: readonly CivilFeatureLineExchangeLine[];
  readonly curves: number;
  /** Live feature lines exported without curve geometry. */
  readonly withoutCurve: number;
  /** Distinct requested IDs that do not identify a live feature line. */
  readonly notWritten: number;
}

interface FeatureLineExchangeReadRow {
  readonly id: string; readonly name: string | null; readonly role: string | null; readonly closed: boolean | null; readonly curve: boolean;
  readonly reason?: string; readonly pointsMm?: readonly { readonly x: number; readonly y: number; readonly z: number }[];
  readonly lengthMm?: number; readonly lowMm?: number; readonly highMm?: number;
}

const FEATURE_LINE_EXCHANGE_OPTIONS = knownOptionKeys<CivilFeatureLineExchangeSpec>({ featureLineIds: true });
const FEATURE_LINE_EXCHANGE_BLOCK_OPTIONS = knownOptionKeys<NonNullable<Parameters<typeof civil.placeFeatureLineExchange>[3]>>({ featureLineIds: true, id: true, title: true, textSize: true });

function featureLineIdsIn(ids: unknown, fn: string): readonly string[] | undefined {
  if (ids === undefined) return undefined;
  const invalid = () => new ScriptRunError(`${fn}: featureLineIds must be a list of feature line ids, or [] for none.`);
  if (!Array.isArray(ids)) throw invalid();
  const normalized: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string" || id.trim() === "") throw invalid();
    normalized.push(id.trim());
  }
  return normalized;
}

/** Options for `civil.yieldMassing`: how to group, tag, and level the generated reviewable block massing. */
export interface CivilYieldMassingOptions {
  /** Group id for the massing's slabs. Made if absent; refused if it already holds elements. Default: a deterministic fresh id. */
  readonly group?: string;
  /** Display name for the massing group (and label prefix for levels and slabs). Default: parcel name + " yield massing". */
  readonly groupName?: string;
  /** Base level (id or unique name) where storey 1 starts. Default: the parcel zone's own level. */
  readonly level?: string;
  /** Default visibility when the group is created ("hide" keeps a study massing out of other views). Default "show". */
  readonly visibility?: "show" | "halftone" | "hide";
  /** Occupancy tag (`struct.occupancy`) written on floor slabs (what `cost.proForma` reads). Default `"residential"`. */
  readonly use?: string;
  /** Optional occupancy tag for storey 1 (e.g. `"retail"` for a mixed-use ground floor). Default: same as `use`. */
  readonly groundUse?: string;
  /** Floor and roof slab thickness. Default 300 mm. */
  readonly thickness?: Measure;
  /** Add a roof slab (`struct.roof_ordinary`, sets height without adding floor area). Default true. */
  readonly roof?: boolean;
  /** Height of storey 1's top above the base level. Default 0. */
  readonly baseOffset?: Measure;
  /** Optional target gross floor area passed through to `civil.massingFit`. */
  readonly target?: Measure;
}

/** One storey slab staged by `civil.yieldMassing`. */
export interface CivilYieldMassingStorey {
  readonly storey: number;
  readonly levelId: string;
  readonly slabId: string;
  readonly elevation: Measure;
  readonly floorToFloor: Measure;
  readonly use: string;
  readonly stepBack: string | null;
  readonly targetArea: Measure;
  readonly actualArea: Measure;
}

/** Reviewable block massing staged by `civil.yieldMassing`, verified by `civil.massingFit`. */
export interface CivilYieldMassing {
  /** The exact site yield study (`civil.yieldStudy`) this massing was built from. */
  readonly study: CivilYieldStudy;
  /** Element group holding every floor slab and the roof slab (pass directly to `civil.massingFit` or `civil.compareMassing`). */
  readonly groupId: string;
  readonly groupName: string;
  /** Levels reused or created for the storeys (and roof), bottom to top, deduplicated. */
  readonly levelIds: readonly string[];
  /** Floor slab ids, bottom to top. */
  readonly floorSlabIds: readonly string[];
  /** Roof slab id (`struct.roof_ordinary`), or null when `roof: false`. */
  readonly roofSlabId: string | null;
  /** Number of floor storeys built (may be fewer than `study.storeys` when FAR caps area below the height cap). */
  readonly storeysBuilt: number;
  /** Total height from storey 1 top to roof top (or top floor top when `roof: false`). */
  readonly height: Measure;
  /** Sum of the built floor slabs' plan areas. */
  readonly grossArea: Measure;
  readonly floors: readonly CivilYieldMassingStorey[];
  /** Live `civil.massingFit` verification of the generated group against the parcel's zoning envelope. */
  readonly fit: MassingFit;
}

interface SiteYieldMassingPlanStoreyRead {
  readonly storey: number;
  readonly elevationFromMm: number;
  readonly floorToFloorMm: number;
  readonly stepBack: string | null;
  readonly outline: readonly Vec2[];
  readonly targetAreaMm2: number;
  readonly actualAreaMm2: number;
}

type SiteYieldMassingPlanRead =
  | { readonly state: "refused"; readonly study: SiteYieldReadResult; readonly reasons: readonly string[] }
  | {
    readonly state: "ready";
    readonly study: SiteYieldReadResult;
    readonly parcelLevelId: string | null;
    readonly maxHeightMm: number;
    readonly storeys: readonly SiteYieldMassingPlanStoreyRead[];
    readonly roof: { readonly outline: readonly Vec2[]; readonly offsetMm: number };
  };

const YIELD_MASSING_OPTIONS = knownOptionKeys<CivilYieldMassingOptions>({
  group: true, groupName: true, level: true, visibility: true, use: true, groundUse: true, thickness: true, roof: true, baseOffset: true, target: true,
});
const YIELD_ROOF_USE_PREFIX = "struct.roof";
const YIELD_ROOF_USE = `${YIELD_ROOF_USE_PREFIX}_ordinary`;

function yieldStudyOut(out: SiteYieldReadResult): CivilYieldStudy {
  const {
    parcelAreaMm2, buildableFootprintMm2, footprintPerStoreyMm2, envelopeGrossMm2, farCapMm2, grossAreaMm2, netAreaMm2,
    weightedAverageUnitSizeMm2, residualNetAreaMm2, unitMixBreakdown, storeyBreakdown, ...rest
  } = out;
  return {
    ...rest,
    parcelArea: yieldArea(parcelAreaMm2), buildableFootprint: yieldArea(buildableFootprintMm2), footprintPerStorey: yieldArea(footprintPerStoreyMm2),
    envelopeGross: yieldArea(envelopeGrossMm2), farCap: yieldArea(farCapMm2), grossArea: yieldArea(grossAreaMm2), netArea: yieldArea(netAreaMm2),
    weightedAverageUnitSize: yieldArea(weightedAverageUnitSizeMm2), residualNetArea: yieldArea(residualNetAreaMm2),
    unitMixBreakdown: unitMixBreakdown === null ? null : unitMixBreakdown.map((u) => ({
      name: u.name, area: measure("area", u.areaMm2, "mm2"), targetShare: u.targetShare, actualShare: u.actualShare,
      units: u.units, allocatedArea: measure("area", u.allocatedAreaMm2, "mm2"), parkingPerUnit: u.parkingPerUnit, stalls: u.stalls,
    })),
    storeyBreakdown: storeyBreakdown === null ? null : storeyBreakdown.map((s) => ({
      storey: s.storey, elevationFrom: measure("length", s.elevationFromMm, "mm"), floorToFloor: measure("length", s.floorToFloorMm, "mm"),
      stepBack: s.stepBack, buildableFootprint: measure("area", s.buildableFootprintMm2, "mm2"),
      envelopeGross: measure("area", s.envelopeGrossMm2, "mm2"), grossArea: measure("area", s.grossAreaMm2, "mm2"),
      netArea: measure("area", s.netAreaMm2, "mm2"), binding: s.binding,
    })),
  };
}

const YIELD_BLOCK_OPTIONS = knownOptionKeys<NonNullable<Parameters<typeof civil.placeYieldStudy>[5]>>({ id: true, title: true, textSize: true });
const YIELD_CONTROLS = knownOptionKeys<NonNullable<CivilYieldStudySpec["controls"]>>({ maxHeight: true, maxFar: true, maxCoveragePct: true });
const YIELD_FLOORS = knownOptionKeys<NonNullable<CivilYieldStudySpec["floorToFloor"]>>({ ground: true, typical: true });
const YIELD_UNIT_MIX_OPTIONS = knownOptionKeys<CivilYieldUnitTypeSpec>({ name: true, area: true, share: true, parkingPerUnit: true });
const YIELD_STEP_BACK_OPTIONS = knownOptionKeys<CivilYieldStepBackSpec>({ fromStorey: true, inset: true, footprintFactor: true, maxFootprint: true, source: true });
const YIELD_ENVELOPE_OPTIONS = knownOptionKeys<CivilYieldEnvelopeSpec>({ edges: true, setbacks: true });
const YIELD_SETBACK_ROLES = knownOptionKeys<NonNullable<CivilYieldEnvelopeSpec["setbacks"]>>({ front: true, side: true, rear: true });
const YIELD_OPTIONS = knownOptionKeys<CivilYieldStudySpec>({
  display: true, controls: true, floorToFloor: true, efficiency: true, unitSize: true, unitMix: true, stepBacks: true,
  parkingPerUnit: true, buildableZone: true, envelope: true, basis: true,
});

function yieldLength(value: Measure, what: string, fn = "civil.yieldStudy"): number {
  if (value?.kind !== "length") throw new ScriptRunError(`${fn}: ${what} must be a length measure such as units.ft(10.5).`);
  refuseExtraUnit(value, `${fn}: ${what}`);
  return measureIn(value, "mm");
}

function yieldArea(mm2: number | null): Measure | null {
  return mm2 === null ? null : measure("area", mm2, "mm2");
}

function yieldAreaIn(value: Measure, what: string, fn: string): number {
  if (value?.kind !== "area") throw new ScriptRunError(`${fn}: ${what} must be an area measure such as units.of("area", 850, "ft2").`);
  return measureIn(value, "mm2");
}

/** The `civil.site_yield_study` read's input, as `civil.yieldStudy` sends it and a yield sheet stores it (lengths in mm, areas in mm²). */
interface YieldReadInput {
  readonly parcelId: string;
  readonly display: "imperial" | "metric";
  readonly buildableZoneId?: string;
  readonly envelope?: {
    readonly edges?: readonly CivilEdgeRole[];
    readonly setbacks?: Readonly<Record<string, unknown>>;
  };
  readonly basis?: string;
  readonly controls: {
    readonly maxHeightMm?: CivilYieldSource & { readonly value: number };
    readonly maxFar?: NonNullable<CivilYieldStudySpec["controls"]>["maxFar"];
    readonly maxCoveragePct?: CivilYieldControl<number>;
  };
  readonly floorToFloor: { readonly groundMm?: number; readonly typicalMm?: number };
  readonly efficiency?: number;
  readonly unitSizeMm2?: number;
  readonly unitMix?: readonly { readonly name: string; readonly areaMm2: number; readonly share: number; readonly parkingPerUnit?: number }[];
  readonly stepBacks?: readonly { readonly fromStorey: number; readonly insetMm?: number; readonly footprintFactor?: number; readonly maxFootprintMm2?: number; readonly source?: string }[];
  readonly parkingPerUnit?: number;
}

function yieldReadInput(parcelId: string, spec: CivilYieldStudySpec, fn: string): YieldReadInput {
  assertKnownOptions(spec, YIELD_OPTIONS, fn);
  const c = spec.controls;
  if (c) assertKnownOptions(c, YIELD_CONTROLS, `${fn} controls`);
  if (spec.floorToFloor) assertKnownOptions(spec.floorToFloor, YIELD_FLOORS, `${fn} floorToFloor`);
  const height = c?.maxHeight;
  const length = (value: Measure, what: string) => yieldLength(value, what, fn);
  const unitSize = spec.unitSize;
  const unitSizeMm2 = unitSize !== undefined ? yieldAreaIn(unitSize, "unitSize", fn) : undefined;

  let unitMix: YieldReadInput["unitMix"];
  if (spec.unitMix !== undefined) {
    if (!isReadonlyArray(spec.unitMix)) throw new ScriptRunError(`${fn}: unitMix must be a list of { name, area, share } entries.`);
    unitMix = spec.unitMix.map((entry, i) => {
      if (!entry || typeof entry !== "object") throw new ScriptRunError(`${fn}: unitMix[${i}] must be { name, area, share }.`);
      assertKnownOptions(entry, YIELD_UNIT_MIX_OPTIONS, `${fn} unitMix[${i}]`);
      return {
        name: entry.name,
        areaMm2: yieldAreaIn(entry.area, `unitMix[${i}].area`, fn),
        share: entry.share,
        ...(entry.parkingPerUnit !== undefined ? { parkingPerUnit: entry.parkingPerUnit } : {}),
      };
    });
  }

  let stepBacks: YieldReadInput["stepBacks"];
  if (spec.stepBacks !== undefined) {
    if (!isReadonlyArray(spec.stepBacks)) throw new ScriptRunError(`${fn}: stepBacks must be a list of { fromStorey, inset | footprintFactor | maxFootprint } entries.`);
    stepBacks = spec.stepBacks.map((sb, i) => {
      if (!sb || typeof sb !== "object") throw new ScriptRunError(`${fn}: stepBacks[${i}] must be an object.`);
      assertKnownOptions(sb, YIELD_STEP_BACK_OPTIONS, `${fn} stepBacks[${i}]`);
      return {
        fromStorey: sb.fromStorey,
        ...(sb.inset !== undefined ? { insetMm: length(sb.inset, `stepBacks[${i}].inset`) } : {}),
        ...(sb.footprintFactor !== undefined ? { footprintFactor: sb.footprintFactor } : {}),
        ...(sb.maxFootprint !== undefined ? { maxFootprintMm2: yieldAreaIn(sb.maxFootprint, `stepBacks[${i}].maxFootprint`, fn) } : {}),
        ...(sb.source !== undefined ? { source: sb.source } : {}),
      };
    });
  }

  let envelope: YieldReadInput["envelope"];
  if (spec.envelope !== undefined) {
    if (!spec.envelope || typeof spec.envelope !== "object") throw new ScriptRunError(`${fn}: envelope must be { edges, setbacks }.`);
    assertKnownOptions(spec.envelope, YIELD_ENVELOPE_OPTIONS, `${fn} envelope`);
    if (spec.envelope.setbacks) assertKnownOptions(spec.envelope.setbacks, YIELD_SETBACK_ROLES, `${fn} envelope.setbacks`);
    const setbacks: Record<string, unknown> = {};
    for (const [role, s] of Object.entries(spec.envelope.setbacks ?? {}) as [CivilEdgeRole, CivilSetbackControl | undefined][]) {
      if (s === undefined) continue;
      if ("fromParcel" in s) {
        setbacks[role] = s;
        continue;
      }
      const { value, ...rest } = s;
      setbacks[role] = { ...rest, valueMm: length(value, `envelope.setbacks.${role}.value`) };
    }
    envelope = {
      ...(spec.envelope.edges !== undefined ? { edges: spec.envelope.edges } : {}),
      ...(spec.envelope.setbacks !== undefined ? { setbacks } : {}),
    };
  }

  return {
    parcelId,
    display: spec.display,
    ...(spec.buildableZone !== undefined ? { buildableZoneId: spec.buildableZone } : {}),
    ...(envelope !== undefined ? { envelope } : {}),
    ...(spec.basis !== undefined ? { basis: spec.basis } : {}),
    controls: {
      ...(height !== undefined ? { maxHeightMm: { ...height, value: length(height.value, "controls.maxHeight.value") } } : {}),
      ...(c?.maxFar !== undefined ? { maxFar: c.maxFar } : {}),
      ...(c?.maxCoveragePct !== undefined ? { maxCoveragePct: c.maxCoveragePct } : {}),
    },
    floorToFloor: {
      ...(spec.floorToFloor?.ground !== undefined ? { groundMm: length(spec.floorToFloor.ground, "floorToFloor.ground") } : {}),
      ...(spec.floorToFloor?.typical !== undefined ? { typicalMm: length(spec.floorToFloor.typical, "floorToFloor.typical") } : {}),
    },
    ...(spec.efficiency !== undefined ? { efficiency: spec.efficiency } : {}),
    ...(unitSizeMm2 !== undefined ? { unitSizeMm2 } : {}),
    ...(unitMix !== undefined ? { unitMix } : {}),
    ...(stepBacks !== undefined ? { stepBacks } : {}),
    ...(spec.parkingPerUnit !== undefined ? { parkingPerUnit: spec.parkingPerUnit } : {}),
  };
}

/**
 * The flat block options a live yield sheet (`civil.site_yield_study` calculation block) stores for a read input.
 * Block options are flat strings, numbers and booleans; the civil add-on reads them back into the same input.
 */
function yieldSheetOptions(input: YieldReadInput): Record<string, string | number | boolean> {
  const o: Record<string, string | number | boolean> = { display: input.display };
  if (input.buildableZoneId !== undefined) o.buildableZoneId = input.buildableZoneId;
  if (input.basis !== undefined) o.basis = input.basis;
  const { maxHeightMm, maxFar, maxCoveragePct } = input.controls;
  if (maxHeightMm) {
    o.maxHeightMm = maxHeightMm.value;
    o.maxHeightSource = maxHeightMm.source;
    if (maxHeightMm.verified !== undefined) o.maxHeightVerified = maxHeightMm.verified;
  }
  if (maxFar) {
    o.maxFar = "fromParcel" in maxFar ? "parcel" : "none" in maxFar ? "none" : maxFar.value;
    if (maxFar.source !== undefined) o.maxFarSource = maxFar.source;
    if (maxFar.verified !== undefined) o.maxFarVerified = maxFar.verified;
  }
  if (maxCoveragePct) {
    o.maxCoveragePct = "none" in maxCoveragePct ? "none" : maxCoveragePct.value;
    o.maxCoverageSource = maxCoveragePct.source;
    if (maxCoveragePct.verified !== undefined) o.maxCoverageVerified = maxCoveragePct.verified;
  }
  if (input.floorToFloor.groundMm !== undefined) o.groundMm = input.floorToFloor.groundMm;
  if (input.floorToFloor.typicalMm !== undefined) o.typicalMm = input.floorToFloor.typicalMm;
  if (input.efficiency !== undefined) o.efficiency = input.efficiency;
  if (input.unitSizeMm2 !== undefined) o.unitSizeMm2 = input.unitSizeMm2;
  if (input.parkingPerUnit !== undefined) o.parkingPerUnit = input.parkingPerUnit;
  if (input.unitMix !== undefined) Object.assign(o, optionPieces("unitMix_", JSON.stringify(input.unitMix)));
  if (input.stepBacks !== undefined) Object.assign(o, optionPieces("stepBacks_", JSON.stringify(input.stepBacks)));
  if (input.envelope !== undefined) Object.assign(o, optionPieces("envelope_", JSON.stringify(input.envelope)));
  return o;
}

function evidenceLength(value: Measure, what: string): number {
  if (value?.kind !== "length") throw new ScriptRunError(what + " must be a length measure.");
  refuseExtraUnit(value, what);
  return measureIn(value, "mm");
}

function siteConstraintIn(rule: CivilSiteConstraint) {
  switch (rule.kind) {
    case "elevation": {
      const { at, minimum, maximum, ...basis } = rule;
      return { ...basis, xMm: evidenceLength(at.x, "Model X"), yMm: evidenceLength(at.y, "Model Y"),
        minMm: evidenceLength(minimum, "Minimum shared elevation"), maxMm: evidenceLength(maximum, "Maximum shared elevation") };
    }
    case "sampled_utility_cover": {
      const { minimum, step, ...basis } = rule;
      return { ...basis, minimumMm: evidenceLength(minimum, "Minimum pipe cover"), stepMm: evidenceLength(step, "Cover sample step") };
    }
    default:
      return rule;
  }
}

function culvertHydraulicsInputOf(spec: CivilCulvertHydraulicsSpec): Record<string, string | number> {
  return {
    shape: spec.shape,
    ...(spec.barrels !== undefined ? { barrels: spec.barrels } : {}),
    ...(spec.diameter !== undefined ? { diameter_in: lengthIn(spec.diameter, "Culvert diameter") } : {}),
    ...(spec.span !== undefined ? { span_ft: lengthFt(spec.span, "Box culvert span") } : {}),
    ...(spec.rise !== undefined ? { rise_ft: lengthFt(spec.rise, "Box culvert rise") } : {}),
    entrance_type: spec.entranceType,
    flow_cfs: spec.flowCfs,
    length_ft: lengthFt(spec.length, "Culvert length"),
    inlet_invert_ft: lengthFt(spec.inletInvert, "Inlet invert elevation"),
    outlet_invert_ft: lengthFt(spec.outletInvert, "Outlet invert elevation"),
    ...(spec.tailwaterDepth !== undefined ? { tailwater_depth_ft: lengthFt(spec.tailwaterDepth, "Tailwater depth") } : {}),
    roadway_crest_elev_ft: lengthFt(spec.roadwayCrestElev, "Roadway crest elevation"),
    ...(spec.material !== undefined ? { material: spec.material } : {}),
    ...(spec.manningN !== undefined ? { manning_n: spec.manningN } : {}),
    ...(spec.manningNSource !== undefined ? { manning_n_source: spec.manningNSource } : {}),
    ...(spec.maxHwToD !== undefined ? { max_hw_to_d: spec.maxHwToD } : {}),
    ...(spec.minFreeboard !== undefined ? { min_freeboard_ft: lengthFt(spec.minFreeboard, "Minimum roadway freeboard") } : {}),
    ...(spec.maxOutletVelocityFps !== undefined ? { max_outlet_velocity_fps: spec.maxOutletVelocityFps } : {}),
  };
}

export const civil = {
  /**
   * Site safety zones for a worker or equipment tracking system: every zone, space or slab marked with
   * `site_safety.zone` (restricted, hazard, muster, level_boundary), plus optional unguarded fall-hazard
   * edges (`fallHazards: { guardHeight, minDrop, ... }`) as linear `kind: "hazard"` zones (`LineString` in
   * GeoJSON), with its outlines/polylines, its elevation range, its time window and where it is in the saved
   * survey system. Write them with `documents.exportModel(ctx, { format: "site-zones-geojson", zones })`.
   */
  safetyZones(ctx: ScriptContext, spec: SafetyZonesSpec = {}): SafetyZoneSet {
    return safetyZones(ctx, spec);
  },
  /**
   * The site safety zones in force period by period, as the 4D schedule plans them: a new period each day a
   * zone's window opens or closes or a construction stage is planned to start or finish. Each period lists the
   * stages on site and the zones in force; give a period to `documents.exportModel` as `zones` for its file.
   */
  safetyZoneSeries(ctx: ScriptContext, spec: SafetyZoneSeriesSpec = {}): SafetyZoneSeries {
    return safetyZoneSeries(ctx, spec);
  },
  /** Mark zones, spaces or slabs as site safety zones, with an optional time window or a construction stage to follow. A different kind, window or stage already stored is refused unless `replace: true`. */
  markSafetyZone(ctx: ScriptContext, spec: MarkSafetyZoneSpec): readonly string[] {
    return markSafetyZone(ctx, spec);
  },
  /**
   * Create an operational site-safety zone (`exclusion`, `pedestrian_route`, `swing_sector`, `fall_zone`, or
   * `reversing_path`) with an active time window or linked 4D construction stage, audience rules (`machines`,
   * `people`, or a named role such as `signaller` as `exclude`, `warn`, or `permit`), and an optional motion
   * trigger (`always`, `moving`, `slewing`, `reversing`). Checked against moves by `checks.safetyZones` and
   * exported to IFC 4.3 as `IfcSpatialZone` + `Pset_Risk` + `IfcTask`/`IfcTaskTime`.
   */
  createSafetyZone(ctx: ScriptContext, spec: CreateSafetyZoneSpec): CreatedSafetyZone {
    return createSafetyZone(ctx, spec);
  },
  /** Lay out straight RCP reaches at surveyed coordinates. Elevations use the model datum, bare lengths are mm. */
  layoutStorm(ctx: ScriptContext, spec: CivilStormLayoutSpec): void {
    assertKnownOptions(spec, STORM_LAYOUT_OPTIONS, "civil.layoutStorm");
    for (const s of spec.structures) assertKnownOptions(s, STORM_STRUCTURE_OPTIONS, "civil.layoutStorm structure");
    for (const p of spec.pipes) assertKnownOptions(p, STORM_PIPE_OPTIONS, "civil.layoutStorm pipe");
    ctx.edit({
      type: "civil.layout_storm",
      name: spec.name,
      ...(spec.level !== undefined ? { levelId: levelOf(ctx, spec.level) } : {}),
      ...(spec.idPrefix !== undefined ? { idPrefix: spec.idPrefix } : {}),
      structures: spec.structures.map(s => ({
        name: s.name, kind: s.kind, x: lengthMm(s.x, "Easting"), y: lengthMm(s.y, "Northing"),
        width: lengthMm(s.width, "Structure width"), rim: lengthMm(s.rim, "Rim elevation"),
        ...(s.length !== undefined ? { length: lengthMm(s.length, "Structure length") } : {}),
        ...(s.sump !== undefined ? { sump: lengthMm(s.sump, "Sump elevation") } : {}),
        ...(s.orificeDiameter !== undefined ? { orificeDiameter: lengthMm(s.orificeDiameter, "Orifice diameter") } : {}),
      })),
      pipes: spec.pipes.map(p => ({
        name: p.name, from: p.from, to: p.to, diameter: lengthMm(p.diameter, "Pipe diameter"),
        startInvert: lengthMm(p.startInvert, "Upstream invert"), endInvert: lengthMm(p.endInvert, "Downstream invert"),
      })),
    } as PackCommand);
  },

  /** Imports LandXML 1.2 TIN surfaces into the model as `civil.grading_surface` elements. */
  importLandXml(ctx: ScriptContext, spec: CivilImportLandXmlSpec): void {
    const levelId = spec.level !== undefined ? levelOf(ctx, spec.level) : undefined;
    ctx.edit({
      type: "civil.import_landxml_surfaces",
      landXml: spec.landXml,
      ...(levelId !== undefined ? { levelId } : {}),
      ...(spec.roles !== undefined ? { roles: spec.roles } : {}),
    });
  },

  /** Authors a 3D grading feature line (`civil.feature_line`) with elevation, grade-from-previous, or surface-relative vertices; returns its element id. */
  featureLine(ctx: ScriptContext, spec: CivilFeatureLineSpec): string {
    const id = spec.id ?? slugId("fl", spec.name);
    const levelId = spec.level !== undefined ? levelOf(ctx, spec.level) : undefined;
    const vertices = spec.vertices.map((v, i) => ({
      xMm: lengthMm(v.x, `Feature line ${spec.name} vertex ${i + 1} x`),
      yMm: lengthMm(v.y, `Feature line ${spec.name} vertex ${i + 1} y`),
      ...(v.elevation !== undefined ? { elevationMm: lengthMm(v.elevation, `Feature line ${spec.name} vertex ${i + 1} elevation`) } : {}),
      ...(v.gradePctFromPrev !== undefined ? { gradePctFromPrev: v.gradePctFromPrev } : {}),
      ...(v.relativeToSurfaceId !== undefined ? { relativeToSurfaceId: v.relativeToSurfaceId } : {}),
      ...(v.offset !== undefined ? { offsetMm: lengthMm(v.offset, `Feature line ${spec.name} vertex ${i + 1} offset`) } : {}),
      ...(v.label !== undefined ? { label: v.label } : {}),
    }));
    ctx.edit({
      type: "civil.create_feature_line",
      id,
      name: spec.name,
      role: spec.role,
      ...(spec.closed !== undefined ? { closed: spec.closed } : {}),
      vertices,
      ...(spec.site !== undefined ? { site: spec.site } : {}),
      ...(spec.priority !== undefined ? { priority: spec.priority } : {}),
      ...(spec.crossSlopePct !== undefined ? { crossSlopePct: spec.crossSlopePct } : {}),
      ...(spec.parentFeatureLineId !== undefined ? { parentFeatureLineId: spec.parentFeatureLineId } : {}),
      ...(spec.sweptPathTerrain !== undefined ? { sweptPathTerrain: spec.sweptPathTerrain } : {}),
      ...(spec.targetSurfaceId !== undefined ? { targetSurfaceId: spec.targetSurfaceId } : {}),
      ...(spec.stageId !== undefined ? { stageId: spec.stageId } : {}),
      ...(levelId !== undefined ? { levelId } : {}),
    });
    return id;
  },

  /** Places a spot elevation (`civil.spot_elevation`): a grade, meet or top-of-curb point a TIN can take as a vertex; returns its id. */
  spotElevation(ctx: ScriptContext, spec: CivilSpotElevationSpec): string {
    const id = spec.id.trim();
    const levelId = spec.level !== undefined ? levelOf(ctx, spec.level) : undefined;
    ctx.edit({
      type: "civil.create_spot_elevation",
      id,
      role: spec.role,
      xMm: lengthMm(spec.x, `Spot elevation ${id} x`),
      yMm: lengthMm(spec.y, `Spot elevation ${id} y`),
      elevationMm: lengthMm(spec.elevation, `Spot elevation ${id} elevation`),
      basis: spec.basis,
      ...(spec.label !== undefined ? { label: spec.label } : {}),
      ...(levelId !== undefined ? { levelId } : {}),
    });
    return id;
  },

  /** Rebuild the terrain from an uncut snapshot and the saved cuts on its current grading surface. */
  replayBucketCuts(ctx: ScriptContext, original: object): CivilBucketReplay {
    return ctx.read<CivilBucketReplay>("civil.replay_bucket_cuts", original);
  },

  /** Cuts one bucket bite out of a proposed grading surface (`civil.bucket_cut`). Refused over missing ground, a pipe, a pipe fitting or a part that takes a pipe. */
  bucketCut(ctx: ScriptContext, spec: CivilBucketCutSpec): void {
    assertKnownOptions(spec, BUCKET_CUT_OPTIONS, "civil.bucketCut");
    if (spec.at) assertKnownOptions(spec.at, BUCKET_POINT_OPTIONS, "civil.bucketCut at");
    if (spec.haul) assertKnownOptions(spec.haul, BUCKET_HAUL_OPTIONS, "civil.bucketCut haul");
    const slice = sliceOf(ctx);
    if (slice?.areaOnly) throw new ScriptReadError("civil.bucketCut stops at pipes, and only one level or zone was read. Run the script again without a level or zone.");
    const unread = slice ? ["run_segment", "run_fitting", "part"].filter((kind) => !sliceHoldsAll(slice, kind)) : [];
    if (unread.length > 0) throw new ScriptReadError(`civil.bucketCut stops at pipes, and this script doesn't read them all. Add ${unread.map((kind) => `"${kind}"`).join(", ")} to reads.kinds.`);
    const ground = onWorking(ctx, "civil.bucketCut", (model) => model.elements[spec.surfaceId]);
    if (!ground) throw new ScriptRunError(`There's no grading surface ${spec.surfaceId} in what this script reads.`);
    ctx.edit({
      type: "civil.bucket_cut",
      surfaceId: spec.surfaceId, expectedVersion: ground.version, label: spec.label,
      ...(spec.phaseId !== undefined ? { phaseId: spec.phaseId } : {}),
      eastMm: lengthMm(spec.at.x, "Bucket cut x"), northMm: lengthMm(spec.at.y, "Bucket cut y"),
      widthMm: lengthMm(spec.width, "Bucket cut width"), lengthMm: lengthMm(spec.length, "Bucket cut length"), depthMm: lengthMm(spec.depth, "Bucket cut depth"),
      haul: spec.haul,
    });
  },

  /** Names the terrain expected at one face of a wall, between two plan points along it. */
  terrainWallContact(ctx: ScriptContext, spec: CivilTerrainWallContactSpec): string {
    const id = spec.id.trim();
    const point = (at: PlanPoint, what: string) => ({ xMm: lengthMm(at.x, `${what} x`), yMm: lengthMm(at.y, `${what} y`) });
    ctx.edit({
      type: "civil.create_terrain_wall_contact",
      id, wallId: spec.wallId, wallSide: spec.wallSide, terrainId: spec.terrainId,
      from: point(spec.from, "Wall contact start"), to: point(spec.to, "Wall contact end"),
      ...(spec.gradeLineId !== undefined ? { gradeLineId: spec.gradeLineId } : {}),
    });
    return id;
  },

  /** Reads the contact and optional design-height findings for one declared stretch. */
  terrainWallFindings(ctx: ScriptContext, id: string, tolerance: Measure): unknown {
    return ctx.read("civil.terrain_wall_findings", { id, toleranceMm: lengthMm(tolerance, "Wall contact tolerance") });
  },

  /** Triangulates feature lines and spot elevations into a Constrained Delaunay TIN (`civil.grading_surface`) with optional pad exclusions and surface compositing; returns its element id. An existing-ground surface (`role: "existing"`) is created in the first phase. What is built flush with a surface shows over it in 3D views and stills. */
  buildGradingSurface(ctx: ScriptContext, spec: CivilBuildGradingSurfaceSpec): string {
    // An implicit selection is repeated against the full model at apply.
    // A partial read cannot promise that the preview saw the same breaklines.
    const slice = sliceOf(ctx);
    if (spec.featureLineIds === undefined && slice && !sliceHoldsAll(slice, "civil.feature_line")) {
      if (slice.areaOnly) throw new ScriptRunError("To grade from all feature lines, run without a level or zone filter. Otherwise supply featureLineIds, or [] for none.");
      throw new ScriptRunError('To grade from all feature lines, add "civil.feature_line" to reads.kinds. Otherwise supply featureLineIds, or [] for none.');
    }
    const id = spec.id ?? slugId("gs", spec.name);
    const levelId = spec.level !== undefined ? levelOf(ctx, spec.level) : undefined;
    const mapPoly = (pts: readonly { readonly x: Measure | number; readonly y: Measure | number }[], label: string) =>
      pts.map((p, i) => ({ x: lengthMm(p.x, `${label} vertex ${i + 1} x`), y: lengthMm(p.y, `${label} vertex ${i + 1} y`) }));
    ctx.edit({
      type: "civil.build_grading_surface",
      id,
      name: spec.name,
      ...(spec.role !== undefined ? { role: spec.role } : {}),
      ...(spec.linearUnit !== undefined ? { linearUnit: spec.linearUnit } : {}),
      ...(spec.featureLineIds !== undefined ? { featureLineIds: [...spec.featureLineIds] } : {}),
      ...(spec.spotPoints !== undefined
        ? {
            spotPoints: spec.spotPoints.map((p, i) => ({
              ...(p.id !== undefined ? { id: p.id } : {}),
              xMm: lengthMm(p.x, `Spot point ${i + 1} x`),
              yMm: lengthMm(p.y, `Spot point ${i + 1} y`),
              elevationMm: lengthMm(p.elevation, `Spot point ${i + 1} elevation`),
              ...(p.priority !== undefined ? { priority: p.priority } : {}),
            })),
          }
        : {}),
      ...(spec.spotElevationIds !== undefined ? { spotElevationIds: [...spec.spotElevationIds] } : {}),
      ...(spec.padExclusions !== undefined ? { padExclusions: spec.padExclusions.map((poly, i) => mapPoly(poly, `Pad exclusion ${i + 1}`)) } : {}),
      ...(spec.outerBoundary !== undefined ? { outerBoundary: mapPoly(spec.outerBoundary, "Outer boundary") } : {}),
      ...(spec.hideBoundaries !== undefined ? { hideBoundaries: spec.hideBoundaries.map((poly, i) => mapPoly(poly, `Hide boundary ${i + 1}`)) } : {}),
      ...(spec.compositeBaseSurfaceId !== undefined ? { compositeBaseSurfaceId: spec.compositeBaseSurfaceId } : {}),
      ...(levelId !== undefined ? { levelId } : {}),
    });
    return id;
  },

  /**
   * Runs cut and fill slopes out from a graded edge to a surface and says where each one lands, how far out, and which
   * never land. `draw: true` also draws the daylight line. It changes no surface: build one from the edge and the
   * daylight line with `buildGradingSurface`, then compare it with the ground with `earthwork`.
   */
  slopeTieIn(ctx: ScriptContext, spec: CivilSlopeTieInSpec): CivilSlopeTieIn {
    assertKnownOptions(spec, SLOPE_TIE_IN_OPTIONS, "civil.slopeTieIn");
    const found = ctx.read<SlopeTieIn>("civil.slope_tie_in", {
      lineId: spec.line, surfaceId: spec.surface, side: spec.side, cutRun: spec.cutSlope, fillRun: spec.fillSlope,
      maxDistanceMm: lengthMm(spec.maxDistance, "Maximum distance"), ...(spec.spacing !== undefined ? { everyMm: lengthMm(spec.spacing, "Spacing") } : {}),
    });
    const result = { ...found, createdIds: [] };
    if (!spec.draw) return result;
    const stop = found.problems.find((p) => p.problem === "slopes_cross" || p.problem === "line_out_of_date");
    if (stop) throw new ScriptRunError(`civil.slopeTieIn: no daylight line was drawn. ${stop.message}`);
    if (found.drawnIds.length > 0) return result;
    if (found.runs.length === 0) throw new ScriptRunError("civil.slopeTieIn: no daylight line was drawn, because no two slopes next to each other land.");
    const name = spec.name ?? `${found.lineName} daylight`;
    const createdIds = found.runs.map((run, i) => civil.featureLine(ctx, {
      id: ctx.id("daylight"), name: found.runs.length > 1 ? `${name} ${i + 1}` : name, role: "daylight", closed: run.closed, parentFeatureLineId: found.lineId, targetSurfaceId: found.surfaceId,
      vertices: run.points.map((p) => ({ x: measure("length", p.x, "mm"), y: measure("length", p.y, "mm"), elevation: measure("length", p.z, "mm") })), ...(spec.level !== undefined ? { level: spec.level } : {}),
    }));
    return { ...result, createdIds };
  },

  /** Computes prismoidal cut/fill earthwork balance (`civil.earthwork_balance`) with optional topsoil strip, shrink/swell factors, subgrade strata, and phase/zone breakdowns. */
  earthwork(ctx: ScriptContext, spec: CivilEarthworkSpec): RunResult {
    const inputs: Record<string, unknown> = {
      existingId: spec.existingId,
      proposedId: spec.proposedId,
      ...(spec.topsoilDepth !== undefined ? { topsoil_depth_in: lengthIn(spec.topsoilDepth, "Topsoil depth") } : {}),
      ...(spec.cutShrinkFactor !== undefined ? { cut_shrink_factor: spec.cutShrinkFactor } : {}),
      ...(spec.fillSwellFactor !== undefined ? { fill_swell_factor: spec.fillSwellFactor } : {}),
      ...(spec.strata !== undefined
        ? {
            strata: spec.strata.map((s) => ({
              ...(s.id !== undefined ? { id: s.id } : {}),
              name: s.name,
              depth_in: lengthIn(s.depth, `Stratum ${s.name} depth`),
              outline_mm: s.outline.map((p, i) => ({ x: lengthMm(p.x, `Stratum ${s.name} x ${i + 1}`), y: lengthMm(p.y, `Stratum ${s.name} y ${i + 1}`) })),
            })),
          }
        : {}),
      ...(spec.zones !== undefined
        ? {
            zones: spec.zones.map((z) => ({
              id: z.id,
              name: z.name,
              ...(z.phase !== undefined ? { phase: z.phase } : {}),
              outline_mm: z.outline.map((p, i) => ({ x: lengthMm(p.x, `Zone ${z.name} x ${i + 1}`), y: lengthMm(p.y, `Zone ${z.name} y ${i + 1}`) })),
            })),
          }
        : {}),
    };
    return ctx.calc({ calc: "civil.earthwork_balance", inputs });
  },

  /**
   * Reads feature lines, live grading spot/slope annotations (count, `spot_labels`, `elevation_datum`), and
   * grading/ADA compliance findings (`civil.grading_diagnostics`). Request `elevations: "datum"` to read
   * spots in a tied vertical datum. Existing reads use project elevations.
   */
  gradingDiagnostics(ctx: ScriptContext, options: { readonly surfaceId?: string; readonly elevations?: "datum" | "project"; readonly minPondingDepthMm?: number } = {}): unknown {
    if (options.elevations !== undefined && options.elevations !== "datum" && options.elevations !== "project") throw new ScriptRunError('civil.gradingDiagnostics: elevations must be "datum" or "project".');
    if (options.minPondingDepthMm !== undefined && (!Number.isFinite(options.minPondingDepthMm) || options.minPondingDepthMm < 0)) throw new ScriptRunError("civil.gradingDiagnostics: minPondingDepthMm must be a finite non-negative number.");
    return ctx.read("civil.grading_diagnostics", options);
  },

  /** Computes catchment Time of Concentration (Kirpich or TR-55), optional IDF intensity lookup, and optional composite runoff coefficient C (`civil.time_of_concentration`). */
  timeOfConcentration(ctx: ScriptContext, spec: CivilTimeOfConcentrationSpec): RunResult {
    const inputs: Record<string, unknown> = {
      method: spec.method,
      ...(spec.length !== undefined ? { length_ft: lengthFt(spec.length, "Flow length") } : {}),
      ...(spec.slopeFtPerFt !== undefined ? { slope_ft_per_ft: spec.slopeFtPerFt } : {}),
      ...(spec.segments !== undefined ? { segments: spec.segments } : {}),
      ...(spec.minInletTimeMin !== undefined ? { min_inlet_time_min: spec.minInletTimeMin } : {}),
      ...(spec.returnPeriodYr !== undefined ? { return_period_yr: spec.returnPeriodYr } : {}),
      ...(spec.subareas !== undefined ? { subareas: spec.subareas } : {}),
    };
    return ctx.calc({ calc: "civil.time_of_concentration", inputs });
  },

  /** Reads live 19-column Rational/IDF pipe capacity and 17-column FHWA HEC-22 HGL/EGL backwater results (`civil.storm_hydraulics`). `rainfall` says which rain it used. */
  stormHydraulics(ctx: ScriptContext, options: CivilStormHydraulicsSpec = {}): unknown {
    assertKnownOptions(options, STORM_HYDRAULICS_OPTIONS, "civil.stormHydraulics");
    for (const d of options.depths ?? []) assertKnownOptions(d, STORM_DEPTH_OPTIONS, "civil.stormHydraulics rainfall depth");
    return ctx.read("civil.storm_hydraulics", {
      ...(options.returnPeriodYr !== undefined ? { returnPeriodYr: options.returnPeriodYr } : {}),
      ...(options.depths !== undefined
        ? { depths: options.depths.map((d) => ({ durationMin: d.durationMin, depthIn: lengthIn(d.depth, `${d.durationMin}-minute rainfall depth`) })) }
        : {}),
      ...(options.useIdf !== undefined ? { useIdf: options.useIdf } : {}),
      ...(options.tailwaterElev !== undefined ? { tailwaterElevFt: lengthFt(options.tailwaterElev, "Tailwater elevation") } : {}),
      ...(options.minFreeboard !== undefined ? { minFreeboardFt: lengthFt(options.minFreeboard, "Minimum freeboard") } : {}),
    });
  },

  /** Runs a standalone FHWA HEC-22 HGL/EGL backwater calculation across ordered storm pipe segments (`civil.hec22_hgl`). */
  hec22Hgl(ctx: ScriptContext, spec: CivilHec22Spec): RunResult {
    return ctx.calc({
      calc: "civil.hec22_hgl",
      inputs: {
        segments: spec.segments.map((s, i) => ({
          struct_id: s.from,
          diameter_in: lengthIn(s.diameter, `Segment ${i + 1} diameter`),
          flow_cfs: s.flowCfs,
          length_ft: lengthFt(s.length, `Segment ${i + 1} length`),
          inv_upper_ft: lengthFt(s.invUpper, `Segment ${i + 1} upper invert`),
          inv_lower_ft: lengthFt(s.invLower, `Segment ${i + 1} lower invert`),
          ...(s.manningN !== undefined ? { manning_n: s.manningN } : {}),
          ...(s.rimElev !== undefined ? { rim_elev_ft: lengthFt(s.rimElev, `Segment ${i + 1} rim elevation`) } : {}),
          ...(s.deflectionDeg !== undefined ? { deflection_deg: s.deflectionDeg } : {}),
          ...(s.accessHoleDiam !== undefined ? { access_hole_diam_ft: lengthFt(s.accessHoleDiam, `Segment ${i + 1} access hole diameter`) } : {}),
        })),
        ...(spec.tailwaterElev !== undefined ? { tailwater_elev_ft: lengthFt(spec.tailwaterElev, "Tailwater elevation") } : {}),
        ...(spec.benching !== undefined ? { benching: spec.benching } : {}),
        ...(spec.minFreeboard !== undefined ? { min_freeboard_ft: lengthFt(spec.minFreeboard, "Minimum freeboard") } : {}),
      },
    });
  },

  /** Evaluates FHWA HEC-22 grate, curb-opening, or combination inlet capture, bypass, gutter spread, and sag ponding depth (`civil.inlet_capacity`). */
  inletCapacity(ctx: ScriptContext, spec: CivilInletCapacitySpec): RunResult {
    return ctx.calc({
      calc: "civil.inlet_capacity",
      inputs: {
        placement: spec.placement,
        inlet_type: spec.inletType,
        flow_cfs: spec.flowCfs,
        ...(spec.longitudinalSlope !== undefined ? { longitudinal_slope: spec.longitudinalSlope } : {}),
        ...(spec.crossSlope !== undefined ? { cross_slope: spec.crossSlope } : {}),
        ...(spec.gutterManningN !== undefined ? { gutter_manning_n: spec.gutterManningN } : {}),
        ...(spec.maxSpread !== undefined ? { max_spread_ft: lengthFt(spec.maxSpread, "Max spread") } : {}),
        ...(spec.cloggingFactor !== undefined ? { clogging_factor: spec.cloggingFactor } : {}),
        ...(spec.grateWidth !== undefined ? { grate_width_ft: lengthFt(spec.grateWidth, "Grate width") } : {}),
        ...(spec.grateLength !== undefined ? { grate_length_ft: lengthFt(spec.grateLength, "Grate length") } : {}),
        ...(spec.openAreaFt2 !== undefined ? { open_area_ft2: spec.openAreaFt2 } : {}),
        ...(spec.perimeter !== undefined ? { perimeter_ft: lengthFt(spec.perimeter, "Inlet perimeter") } : {}),
        ...(spec.curbLength !== undefined ? { curb_length_ft: lengthFt(spec.curbLength, "Curb opening length") } : {}),
        ...(spec.curbHeight !== undefined ? { curb_height_ft: lengthFt(spec.curbHeight, "Curb opening height") } : {}),
        ...(spec.head !== undefined ? { head_ft: lengthFt(spec.head, "Ponding head") } : {}),
      },
    });
  },

  /**
   * Builds an alternating-block design storm from rainfall depths by duration (`civil.design_storm`), so every
   * shorter duration inside it holds its published depth.
   * To run it into a basin, give the same spec to `civil.detentionRouting` as `storm`, not its total depth.
   */
  designStorm(ctx: ScriptContext, spec: CivilDesignStormSpec): RunResult {
    assertKnownOptions(spec, DESIGN_STORM_OPTIONS, "civil.designStorm");
    for (const d of spec.depths ?? []) assertKnownOptions(d, STORM_DEPTH_OPTIONS, "civil.designStorm rainfall depth");
    return ctx.calc({
      calc: "civil.design_storm",
      inputs: designStormInputs(spec),
    });
  },

  /**
   * Runs TR-55 CN runoff and Modified Puls detention pond or underground chamber routing (`civil.detention_routing`).
   * Give `storm` to let the rain fall over time. `rainfallIn` drops it all in one burst. Give an existing and a proposed
   * site the same kind of rain, as a burst's peak and a timed storm's aren't comparable. Returns a failed run if the
   * routing step leaves the modeled storage range.
   */
  detentionRouting(ctx: ScriptContext, spec: CivilDetentionRoutingSpec): RunResult {
    assertKnownOptions(spec, DETENTION_ROUTING_OPTIONS, "civil.detentionRouting");
    const storm: Partial<CivilDesignStormSpec & CivilStormBlocksSpec> | undefined = spec.storm;
    if (storm) {
      assertKnownOptions(storm, DETENTION_STORM_OPTIONS, "civil.detentionRouting storm");
      for (const d of storm.depths ?? []) assertKnownOptions(d, STORM_DEPTH_OPTIONS, "civil.detentionRouting storm rainfall depth");
      for (const b of storm.blocks ?? []) assertKnownOptions(b, STORM_BLOCK_OPTIONS, "civil.detentionRouting storm block");
    }
    return ctx.calc({
      calc: "civil.detention_routing",
      inputs: {
        area_acres: areaAcres(spec.area, "Drainage area"),
        ...(spec.rainfallIn !== undefined ? { rainfall_in: spec.rainfallIn } : {}),
        ...(storm !== undefined ? { storm: detentionStormInputs(storm) } : {}),
        curve_number: spec.curveNumber,
        tc_min: spec.tcMin,
        ...(spec.dtMin !== undefined ? { dt_min: spec.dtMin } : {}),
        basin: spec.basin,
        outlets: spec.outlets,
      },
    });
  },

  /** Runs FHWA HDS-5 circular or box culvert inlet/outlet control headwater, HW/D, roadway overtopping/freeboard, and outlet velocity calculation (`civil.culvert_hydraulics`). */
  culvertHydraulics(ctx: ScriptContext, spec: CivilCulvertHydraulicsSpec): RunResult {
    assertKnownOptions(spec, CULVERT_HYDRAULICS_OPTIONS, "civil.culvertHydraulics");
    return ctx.calc({
      calc: "civil.culvert_hydraulics",
      inputs: culvertHydraulicsInputOf(spec),
    });
  },

  /** Places a live FHWA HDS-5 culvert hydraulics calculation block (`civil.culvert_hydraulics`) on `sheet` at top-left paper position `at`. Returns the block's id. */
  placeCulvertHydraulics(
    ctx: ScriptContext,
    sheet: string,
    at: { readonly x: Measure; readonly y: Measure },
    spec: CivilCulvertHydraulicsSpec,
    options: CivilCulvertHydraulicsBlockOptions = {},
  ): string {
    assertKnownOptions(options, CULVERT_HYDRAULICS_BLOCK_OPTIONS, "civil.placeCulvertHydraulics options");
    assertKnownOptions(spec, CULVERT_HYDRAULICS_OPTIONS, "civil.placeCulvertHydraulics");
    const inputs = culvertHydraulicsInputOf(spec);
    return documents.placeCalcBlock(ctx, sheet, "civil.culvert_hydraulics", at, {
      title: options.title ?? (options.mark ? `CULVERT HYDRAULICS - ${options.mark}` : "CULVERT HYDRAULICS (FHWA HDS-5)"),
      caption: options.mark ? `Culvert hydraulics (${options.mark})` : "Culvert hydraulics (FHWA HDS-5)",
      options: {
        ...inputs,
        ...(options.mark !== undefined ? { mark: options.mark } : {}),
      },
      ...(options.id !== undefined ? { id: options.id } : {}),
      ...(options.textSize !== undefined ? { textSize: options.textSize } : {}),
    });
  },

  /** Reads storm network runoff, pipe capacities, and upstream/downstream trace (`civil.storm_network`). */
  stormNetwork(ctx: ScriptContext, options: { readonly elementId?: string } = {}): unknown {
    return ctx.read("civil.storm_network", options);
  },

  /** Reads pipe cover depths and 3D utility crossing clearances (`civil.site_diagnostics`). */
  siteDiagnostics(ctx: ScriptContext, options: CivilSiteDiagnosticsSpec = {}): unknown {
    assertKnownOptions(options, SITE_DIAGNOSTICS_OPTIONS, "civil.siteDiagnostics");
    const { surfaceId, minCoverFt, minVerticalClearanceIn, minHorizontalClearanceFt } = options;
    return ctx.read("civil.site_diagnostics", { surfaceId, minCoverFt, minVerticalClearanceIn, minHorizontalClearanceFt });
  },

  /**
   * Ground, crown and invert at even stations along chosen straight pipes, from one grading surface
   * (`civil.utility_ground_profile`). Recorded inverts at both ends win over the pipe's geometry. A pipe with one
   * recorded invert, an unknown outside diameter or no level is listed as not read, with the reason. Ground is null
   * where the surface has no face. Feed the stations to `documents.profileView`. Samples are not a minimum-cover check.
   */
  utilityGroundProfile(ctx: ScriptContext, spec: CivilUtilityGroundProfileSpec): CivilUtilityGroundProfile {
    assertKnownOptions(spec, GROUND_PROFILE_OPTIONS, "civil.utilityGroundProfile");
    return ctx.read("civil.utility_ground_profile", {
      surfaceId: spec.surface,
      segmentIds: [...spec.segments],
      spacingMm: lengthMm(spec.spacing, "Station spacing"),
      ...(spec.verticalUncertainty === undefined ? {} : { verticalUncertaintyMm: lengthMm(spec.verticalUncertainty, "Vertical uncertainty") }),
    });
  },

  /**
   * Compares saved straight site pipes with a revised CAD utility survey (`civil.cad_utility_revision`). Each binding names
   * one pipe, one layer that holds exactly one 3D line for it in each of two linked drawings, and what the line's height
   * marks. For each pipe: the saved end inverts, each revision's end inverts matched to the pipe's ends, plan and invert
   * shift at each end, signed slope, and cover at the two ends. A read: nothing is changed or connected. It refuses in words
   * a layer with no line or several, a 2D line, a line it can't orient, and a unit that isn't stated or doesn't match.
   */
  reviewCadUtilityRevision(ctx: ScriptContext, spec: CivilCadUtilityRevisionSpec): CivilCadUtilityRevision {
    const helper = "civil.reviewCadUtilityRevision";
    assertKnownOptions(spec, CAD_REVISION_OPTIONS, helper);
    if (!isReadonlyArray(spec.bindings)) throw new ScriptRunError(`${helper} needs bindings: one { segment, layer, z } per pipe.`);
    for (const binding of spec.bindings) assertKnownOptions(binding, CAD_BINDING_OPTIONS, `${helper} binding`);
    return ctx.read("civil.cad_utility_revision", {
      beforeId: spec.before,
      afterId: spec.after,
      surfaceId: spec.surface,
      ...(spec.unit === undefined ? {} : { unit: spec.unit }),
      bindings: spec.bindings.map((b) => ({ segmentId: b.segment, layer: b.layer, z: b.z })),
    });
  },

  /**
   * Re-grades one saved straight site pipe to its line in a linked CAD survey (`civil.cad_survey_regrade`, then
   * `routes.slope`). The binding is the one `civil.reviewCadUtilityRevision` reads: one layer with one 3D line, and what
   * its height marks. The end whose surveyed invert is within `tolerance` of the saved one keeps its height; the other
   * end moves to the surveyed invert, and what is joined beyond it follows as `routes.slope` moves it. Plan position is
   * kept. It refuses in words, changing nothing, when both ends moved, the survey drains the other way or is level, the
   * line sits further than `planTolerance` from the pipe in plan, the pipe has recorded inverts, or the review would not
   * read the line. One pipe per call; preview it, then apply. Reads: `run_segment`, `drawing_underlay`, `levels`.
   */
  regradeToCadSurvey(ctx: ScriptContext, spec: CivilCadSurveyRegradeSpec): CivilCadSurveyRegrade {
    const helper = "civil.regradeToCadSurvey";
    assertKnownOptions(spec, CAD_REGRADE_OPTIONS, helper);
    const plan = ctx.read<CadSurveyRegradePlan>("civil.cad_survey_regrade", {
      drawingId: spec.drawing,
      ...(spec.unit === undefined ? {} : { unit: spec.unit }),
      segmentId: spec.segment,
      layer: spec.layer,
      z: spec.z,
      ...(spec.tolerance === undefined ? {} : { toleranceMm: lengthMm(spec.tolerance, `${helper} tolerance`) }),
      ...(spec.planTolerance === undefined ? {} : { planToleranceMm: lengthMm(spec.planTolerance, `${helper} planTolerance`) }),
    });
    if (plan.state === "refused") throw new ScriptRunError(`${helper}: ${plan.message}`);
    if (plan.state === "matches") return { ...plan, graded: [] };
    const graded = routes.slope(ctx, {
      segments: [plan.segment],
      slope: { rise: measure("length", plan.fallMm, "mm"), per: measure("length", plan.planLengthMm, "mm") },
      toward: plan.downstream,
      keep: plan.keep,
    });
    if (graded.length) return { ...plan, graded };
    // A long pipe can miss its shot even if the ordinary per-foot slope
    // comparison sees no change. Submit the same single-piece command and
    // let the kernel apply its connector and system rules before reporting it.
    ctx.edit({
      type: "set_slope", segmentId: plan.segment, keep: plan.keep,
      inPerFt: (plan.fallMm / plan.planLengthMm) * 12,
      flow: plan.downstream === "end" ? "toward_end" : "toward_start",
    });
    return { ...plan, graded: [plan.segment] };
  },

  /**
   * Adds one new straight site pipe from a single 3D line on a named layer in a linked CAD survey
   * (`civil.cad_survey_new_pipe`, then `civil.add_cad_survey_pipe`). Copies size, material, service/system,
   * level, and outside diameter from a named existing water, sanitary, or storm pipe (`templateSegment`) —
   * never guessed. Converts `invert`, `centerline`, or `crown` heights to centerline endpoints using the
   * template's OD, records start and end inverts (`gravity.start_invert_mm` / `gravity.end_invert_mm`),
   * and always leaves both ends unconnected. Refuses in words missing or doubled layers, 2D lines, unstated
   * units, zero-length lines, or a missing/non-site-pipe template. Preview it, then apply.
   * Reads: `run_segment`, `mep_system`, `drawing_underlay`, `levels`.
   */
  addCadSurveyPipe(ctx: ScriptContext, spec: CivilCadSurveyNewPipeSpec): CivilCadSurveyNewPipe {
    const helper = "civil.addCadSurveyPipe";
    assertKnownOptions(spec, CAD_NEW_PIPE_OPTIONS, helper);
    const offset = spec.offset === undefined ? undefined : (() => {
      assertKnownOptions(spec.offset, CAD_OFFSET_OPTIONS, `${helper} offset`);
      return {
        xMm: spec.offset.x === undefined ? 0 : lengthMm(spec.offset.x, `${helper} offset.x`),
        yMm: spec.offset.y === undefined ? 0 : lengthMm(spec.offset.y, `${helper} offset.y`),
        zMm: spec.offset.z === undefined ? 0 : lengthMm(spec.offset.z, `${helper} offset.z`),
      };
    })();
    const segmentId = spec.id ?? ctx.id("pipe");
    const plan = ctx.read<CadSurveyNewPipePlan>("civil.cad_survey_new_pipe", {
      underlayId: spec.underlay,
      ...(spec.unit === undefined ? {} : { unit: spec.unit }),
      layer: spec.layer,
      z: spec.z,
      templateSegmentId: spec.templateSegment,
      ...(offset !== undefined ? { offset } : {}),
      segmentId,
    });
    if (plan.state === "refused") throw new ScriptRunError(`${helper}: ${plan.message}`);
    ctx.edit({
      type: "civil.add_cad_survey_pipe",
      segmentId,
      underlayId: spec.underlay,
      unit: spec.unit,
      layer: spec.layer,
      z: spec.z,
      templateSegmentId: spec.templateSegment,
      ...(offset !== undefined ? { offset } : {}),
    });
    return { ...plan, segmentId, connected: false };
  },

  /**
   * Joins one named open end of a surveyed site pipe to one named open end of an existing site pipe
   * (`civil.cad_survey_join`, then `connect_runs`). Succeeds only when both ends are currently open,
   * both pipes share the same compatible service/system and matching pipe size, and the two ends already
   * meet within tolerance and face each other (collinear). Never auto-routes or jumps across a gap.
   * Refuses in words whenever ends are already connected, do not meet, do not face each other, or mismatch
   * in size or service. Preview it, then apply. Reads: `run_segment`, `mep_system`, `levels`.
   */
  joinCadSurveyPipe(ctx: ScriptContext, spec: CivilCadSurveyJoinSpec): CivilCadSurveyJoin {
    const helper = "civil.joinCadSurveyPipe";
    assertKnownOptions(spec, CAD_JOIN_OPTIONS, helper);
    if (!spec.from || typeof spec.from !== "object" || Array.isArray(spec.from)) {
      throw new ScriptRunError(`${helper} needs from: { segment, end }.`);
    }
    if (!spec.to || typeof spec.to !== "object" || Array.isArray(spec.to)) {
      throw new ScriptRunError(`${helper} needs to: { segment, end }.`);
    }
    assertKnownOptions(spec.from, CAD_JOIN_END_OPTIONS, `${helper} from`);
    assertKnownOptions(spec.to, CAD_JOIN_END_OPTIONS, `${helper} to`);
    const toleranceMm = spec.tolerance === undefined ? undefined : lengthMm(spec.tolerance, `${helper} tolerance`);
    if (toleranceMm !== undefined && toleranceMm < 0) {
      throw new ScriptRunError(`${helper} tolerance must be a length of zero or more.`);
    }
    const plan = ctx.read<CadSurveyJoinPlan>("civil.cad_survey_join", {
      fromSegmentId: spec.from.segment,
      fromEnd: spec.from.end,
      toSegmentId: spec.to.segment,
      toEnd: spec.to.end,
      ...(toleranceMm !== undefined ? { toleranceMm } : {}),
    });
    if (plan.state === "refused") throw new ScriptRunError(`${helper}: ${plan.message}`);
    ctx.edit({
      type: "connect_runs",
      a: { elementId: plan.from.segmentId, port: plan.from.end },
      b: { elementId: plan.to.segmentId, port: plan.to.end },
    } satisfies Command);
    return { ...plan, connected: true };
  },

  /** Capture exact native-record ids and SHA-256 pins in input order. Missing or omitted slice records return null. */
  siteEvidencePins(ctx: ScriptContext, ids: readonly string[]): readonly (CivilSiteEvidencePin | null)[] {
    return ctx.read("civil.site_evidence_pins", ids);
  },

  /** Compare native evidence to exact supplied site criteria. A match is not engineering sign-off. */
  siteConstraints(ctx: ScriptContext, spec: CivilSiteConstraintsSpec): CivilSiteConstraintsReport {
    return ctx.read("civil.site_constraints", { ...spec, rules: spec.rules.map(siteConstraintIn) });
  },

  /**
   * Draws a stationed centreline (`civil.alignment`): straights and tangent curves on a level, with a height profile.
   * `civil.road` lays strips along it. Returns its id.
   */
  alignment(ctx: ScriptContext, spec: AlignmentSpec): string {
    return drawAlignment(ctx, spec);
  },

  /**
   * Lays a road along a centreline from a list of strips on each side. Each strip is an element with its own material
   * and quantities, and its shape is worked out from the centreline each time. Returns the road's id.
   */
  road(ctx: ScriptContext, spec: RoadSpec): string {
    return layRoad(ctx, spec);
  },

  /** A road's lengths, areas, volumes and cross-section heights, and what is missing or can't be drawn. Edits nothing. */
  roadReport(ctx: ScriptContext, spec: RoadReportSpec): RoadReport {
    return reportRoad(ctx, spec);
  },

  /**
   * Plan points beside a road at stations and offsets, for signs, lights, trees and sight triangles: where each is, the
   * way the road runs, and the strip and height there. A strip a junction has opened says so. Edits nothing.
   */
  roadPoints(ctx: ScriptContext, spec: RoadPointsSpec): RoadPoints {
    return pointsBesideRoad(ctx, spec);
  },

  /** A road's cut and fill against a grading surface, at each station and in all, with its side slopes if you give them. Edits nothing. */
  roadGround(ctx: ScriptContext, spec: RoadGroundSpec): RoadGroundReport {
    return compareRoadWithGround(ctx, spec);
  },

  /**
   * Makes a proposed grading surface from a road: the underside of its layers, or its finished top, with side slopes out
   * to the ground. It remembers its road and ground, and a model check says when it no longer fits them. Returns its id.
   */
  gradeRoad(ctx: ScriptContext, spec: GradeRoadSpec): string {
    return gradeRoadSurface(ctx, spec);
  },

  /**
   * Lays out a pool from its outline, depths, steps, finishes, coping and deck. Each part is an element with its own
   * material and quantities, worked out from the pool each time. Returns the pool's id.
   */
  pool(ctx: ScriptContext, spec: PoolSpec): string {
    return layPool(ctx, spec);
  },

  /**
   * Places a soil boring as it was logged: layers, samples, every water reading and its collar's datum. Sections draw it at
   * its real place and read its cover from the proposed ground. Needs the `@permitzip/bim-pack-geotech` add-on on the model.
   * Returns the boring's id.
   */
  soilBoring(ctx: ScriptContext, spec: SoilBoringSpec): string {
    return placeSoilBoring(ctx, spec);
  },

  /** Replaces the whole log of a soil boring, which keeps its place. Needs the `@permitzip/bim-pack-geotech` add-on on the model. */
  reviseSoilBoring(ctx: ScriptContext, spec: ReviseSoilBoringSpec): void {
    reviseSoilBoring(ctx, spec);
  },

  /**
   * Reads the boreholes in the text of a DIGGS file, each as a log for `civil.soilBoring` or with what stops it. Units and
   * datums stay as written, and `notes` and `notRead` say what was left out. Edits nothing. Needs the
   * `@permitzip/bim-pack-geotech` add-on on the model.
   */
  readDiggs(ctx: ScriptContext, spec: ReadDiggsSpec): DiggsBoringsReport {
    return readDiggsBorings(ctx, spec);
  },

  /** A pool's depths, water, inside faces, steps, coping and deck, and what is missing. Edits nothing. */
  poolReport(ctx: ScriptContext, spec: PoolReportSpec): PoolReport {
    return reportPool(ctx, spec);
  },

  /**
   * Joins a side road to a through road with a radius at each corner. The curb and sidewalk open and turn the corner, the
   * side road stops at its mouth, and the mouth is paved. Follows both roads when they move. Returns the junction's id.
   */
  junction(ctx: ScriptContext, spec: JunctionSpec): string {
    return joinRoads(ctx, spec);
  },

  /** Where a junction's roads meet, its corners, its areas and volumes, and what is wrong with it. Edits nothing. */
  junctionReport(ctx: ScriptContext, junction: string): RoadJunctionReport {
    return ctx.read<RoadJunctionReport>("civil.junction_report", { junctionId: junction });
  },

  /** Every road as stretches between junctions and ends, and the roads that meet with no junction. Edits nothing. */
  roadNetwork(ctx: ScriptContext): RoadNetwork {
    return ctx.read<RoadNetwork>("civil.road_network", {});
  },

  /**
   * Site yield study: the most gross floor area, net area, units and stalls the parcel's zoning envelope allows,
   * with every step and its source. The buildable footprint comes from either the setback zone drawn inside the parcel
   * or derived parcel setbacks (`envelope`, via `civil.zoningEnvelope`). Storeys fit under the height cap, with
   * optional upper-storey `stepBacks` (inward `inset`, `footprintFactor`, or `maxFootprint`), each storey capped by
   * lot coverage if smaller, then FAR caps the total. Supply either one average `unitSize` or an explicit `unitMix`
   * (with shares summing to 1.0 and optional per-type `parkingPerUnit`). Every control is stated with its source;
   * nothing is assumed. A missing input gives `not_checked` naming it, with no figures; an unverified control or
   * setback gives `not_checked` with the figures. Writes nothing.
   */
  yieldStudy(ctx: ScriptContext, parcelId: string, spec: CivilYieldStudySpec): CivilYieldStudy {
    return yieldStudyOut(ctx.read<SiteYieldReadResult>("civil.site_yield_study", yieldReadInput(parcelId, spec, "civil.yieldStudy")));
  },

  /**
   * Turns a parcel's site yield study into a reviewable block massing staged as ordinary model edits: levels (reusing
   * existing matching elevations or creating new storey levels), one floor slab per active storey tagged with its
   * occupancy (`struct.occupancy`, readable by `cost.proForma`), and a roof slab (`struct.roof_ordinary`), grouped
   * under one named element group ready for `civil.massingFit` and `civil.compareMassing`.
   *
   * Single source of truth: runs the exact `civil.yieldStudy` calculation first — never duplicating zoning, step-back,
   * coverage, FAR, or storey-height math. Fail-closed: if the study is blocked, has missing controls/assumptions, or
   * produces zero storeys or zero floor area, refuses cleanly with the study's exact reasons and stages zero elements.
   * Every generated storey polygon stays strictly inside the parcel's buildable setback boundary and within the storey
   * below it, and the returned `fit` runs `civil.massingFit` directly on the staged group.
   */
  yieldMassing(
    ctx: ScriptContext,
    parcelId: string,
    spec: CivilYieldStudySpec,
    options: CivilYieldMassingOptions = {},
  ): CivilYieldMassing {
    const fn = "civil.yieldMassing";
    if (options !== undefined && (!options || typeof options !== "object" || Array.isArray(options))) {
      throw new ScriptRunError(`${fn}: options must be an object.`);
    }
    assertKnownOptions(options ?? {}, YIELD_MASSING_OPTIONS, fn);
    const readInput = yieldReadInput(parcelId, spec, fn);

    const thicknessMm = options.thickness === undefined ? 300 : yieldLength(options.thickness, "thickness", fn);
    if (thicknessMm <= 0) throw new ScriptRunError(`${fn}: thickness must be more than zero.`);
    const baseOffsetMm = options.baseOffset === undefined ? 0 : yieldLength(options.baseOffset, "baseOffset", fn);
    if (options.target !== undefined) yieldAreaIn(options.target, "target", fn);
    if (options.roof !== undefined && typeof options.roof !== "boolean") throw new ScriptRunError(`${fn}: roof must be true or false.`);
    if (options.visibility !== undefined && options.visibility !== "show" && options.visibility !== "halftone" && options.visibility !== "hide") {
      throw new ScriptRunError(`${fn}: visibility must be "show", "halftone", or "hide".`);
    }
    if (options.groupName !== undefined && typeof options.groupName !== "string") throw new ScriptRunError(`${fn}: groupName must be text.`);

    const validateUse = (raw: string | undefined, fallback: string, label: string): string => {
      const value = raw === undefined ? fallback : raw;
      if (typeof value !== "string" || value.trim() === "" || value.length > 120) {
        throw new ScriptRunError(`${fn}: ${label} must be non-empty text, at most 120 characters.`);
      }
      const trimmed = value.trim();
      if (trimmed.startsWith(YIELD_ROOF_USE_PREFIX)) {
        throw new ScriptRunError(`${fn}: ${label} cannot start with "${YIELD_ROOF_USE_PREFIX}", which is reserved for roofs. The roof slab is added automatically unless roof is false.`);
      }
      return trimmed;
    };
    const use = validateUse(options.use, "residential", "use");
    const groundUse = validateUse(options.groundUse, use, "groundUse");

    if (options.group !== undefined && (typeof options.group !== "string" || options.group.trim() === "")) {
      throw new ScriptRunError(`${fn}: group must be a non-empty group id.`);
    }
    const groupId = options.group?.trim() ?? ctx.id("group");

    // Run the single-source-of-truth yield study + polygon planner BEFORE staging any edits.
    const plan = ctx.read<SiteYieldMassingPlanRead>("civil.site_yield_massing_plan", readInput);
    if (plan.state === "refused") {
      throw new ScriptRunError(`${fn}: ${plan.reasons.join(" ")}`);
    }

    for (const s of plan.storeys) {
      if (s.floorToFloorMm <= thicknessMm) {
        throw new ScriptRunError(`${fn}: slab thickness must be less than storey ${s.storey}'s floor-to-floor height.`);
      }
    }

    // Resolve the base level before writing anything.
    const baseLevelId = options.level !== undefined
      ? levelOf(ctx, options.level, `${fn}: the level`)
      : plan.parcelLevelId !== null
        ? levelOf(ctx, plan.parcelLevelId, `${fn}: the parcel's level`)
        : (() => { throw new ScriptRunError(`${fn}: pass level (a level id or name) for storey 1.`); })();
    const baseLevelEl = onWorkingIfAny(ctx, (model) => model.elements[baseLevelId]);
    if (baseLevelEl?.kind !== "level") {
      throw new ScriptRunError(`${fn}: level "${baseLevelId}" isn't in the script's reads. Set reads.levels to true.`);
    }
    const baseElevMm = baseLevelEl.elevationMm + baseOffsetMm;

    // Never add to or overwrite a group that already holds elements.
    const existingGroupKind = onWorkingIfAny(ctx, (model) => model.elements[groupId]?.kind);
    if (existingGroupKind && existingGroupKind !== "organization") {
      throw new ScriptRunError(`${fn}: "${groupId}" is a ${existingGroupKind}, not a group. Pick a new group id.`);
    }
    if (existingGroupKind) {
      const count = onCompleteWorking(ctx, fn, (model) => [...explicitGroupMemberIds(model.elements, groupId)].length);
      if (count > 0) {
        throw new ScriptRunError(`${fn}: group "${groupId}" already holds ${count} element${count === 1 ? "" : "s"}. Pick a new group id, or delete what is there first.`);
      }
    }

    const defaultName = plan.study.parcelName ? `${plan.study.parcelName} yield massing` : `${parcelId} yield massing`;
    const groupLabel = (options.groupName?.trim() || defaultName).slice(0, 80);
    const includeRoof = options.roof !== false;

    return withWorkingEdits(ctx, fn, () => {
      if (!existingGroupKind) {
        ctx.edit({
          type: "create_group",
          groupId,
          name: groupLabel,
          ...(options.visibility !== undefined ? { defaultVisibility: options.visibility } : {}),
        });
      }

      // Track existing and newly staged levels so matching elevations reuse levels and new names never collide.
      const knownLevels: { readonly id: string; readonly name: string; readonly elevationMm: number }[] = [];
      const usedNames = new Set<string>();
      onWorking(ctx, fn, (model) => {
        for (const el of elementsOfKind(model.elements, "level")) {
          knownLevels.push({ id: el.id, name: el.name, elevationMm: el.elevationMm });
          usedNames.add(el.name.toLowerCase());
        }
      });

      const uniqueLevelName = (preferred: string): string => {
        if (!usedNames.has(preferred.toLowerCase())) {
          usedNames.add(preferred.toLowerCase());
          return preferred;
        }
        for (let k = 2; ; k++) {
          const candidate = `${preferred} (${k})`;
          if (!usedNames.has(candidate.toLowerCase())) {
            usedNames.add(candidate.toLowerCase());
            return candidate;
          }
        }
      };

      const levelIds: string[] = [];
      const recordLevel = (id: string) => {
        if (!levelIds.includes(id)) levelIds.push(id);
      };

      const ensureLevel = (targetElevMm: number, preferredName: string, buildingStory: boolean): { readonly id: string; readonly elevationMm: number } => {
        const roundedElev = Math.round(targetElevMm * 1000) / 1000;
        const match = knownLevels.find((l) => Math.abs(l.elevationMm - roundedElev) <= 0.001);
        if (match) {
          recordLevel(match.id);
          return { id: match.id, elevationMm: match.elevationMm };
        }
        const levelId = ctx.id("level");
        const name = uniqueLevelName(preferredName);
        ctx.edit({ type: "create_level", levelId, name, elevationMm: roundedElev, buildingStory });
        knownLevels.push({ id: levelId, name, elevationMm: roundedElev });
        recordLevel(levelId);
        return { id: levelId, elevationMm: roundedElev };
      };

      const slabLabel = (storey: number, occ: string): string => {
        const prefix = `${groupLabel}: storey ${storey} (`;
        const space = ELEMENT_LABEL_MAX_LENGTH - prefix.length - 1;
        return prefix + (occ.length > space ? occ.slice(0, Math.max(0, space - 1)) + "…" : occ) + ")";
      };

      const floorSlabIds: string[] = [];
      const floors: CivilYieldMassingStorey[] = [];
      let grossAreaMm2 = 0;
      let firstFloorTopMm = baseElevMm;
      let topFloorTopMm = baseElevMm;

      for (const s of plan.storeys) {
        const storeyUse = s.storey === 1 ? groundUse : use;
        const targetElevMm = baseElevMm + s.elevationFromMm;
        const lvl = ensureLevel(targetElevMm, `${groupLabel} — Level ${s.storey}`, true);
        const slabId = ctx.id("slab");
        ctx.edit({
          type: "create_element",
          elementId: slabId,
          levelId: lvl.id,
          kind: "slab",
          placement: { kind: "area", outline: s.outline.map((p) => ({ x: p.x, y: p.y })) },
          baseOffsetMm: 0,
          size: { thicknessMm },
          values: { "struct.occupancy": storeyUse },
          label: slabLabel(s.storey, storeyUse),
        });
        floorSlabIds.push(slabId);
        grossAreaMm2 += s.actualAreaMm2;
        if (s.storey === plan.storeys[0]?.storey) firstFloorTopMm = lvl.elevationMm;
        topFloorTopMm = lvl.elevationMm;
        floors.push({
          storey: s.storey,
          levelId: lvl.id,
          slabId,
          elevation: measure("length", lvl.elevationMm, "mm"),
          floorToFloor: measure("length", s.floorToFloorMm, "mm"),
          use: storeyUse,
          stepBack: s.stepBack,
          targetArea: measure("area", s.targetAreaMm2, "mm2"),
          actualArea: measure("area", s.actualAreaMm2, "mm2"),
        });
      }

      let roofSlabId: string | null = null;
      let highestTopMm = topFloorTopMm;
      if (includeRoof) {
        // Clamp rounded roof elevation so 0.0005 mm rounding never nudges an exact-cap roof past maxHeight.
        const rawRoofElevMm = baseElevMm + plan.roof.offsetMm;
        const maxTopMm = firstFloorTopMm + plan.maxHeightMm;
        const clampedRoofElevMm = Math.round(rawRoofElevMm * 1000) / 1000 > maxTopMm
          ? Math.floor(maxTopMm * 1000) / 1000
          : rawRoofElevMm;
        const roofLvl = ensureLevel(clampedRoofElevMm, `${groupLabel} — Roof`, false);
        roofSlabId = ctx.id("slab");
        ctx.edit({
          type: "create_element",
          elementId: roofSlabId,
          levelId: roofLvl.id,
          kind: "slab",
          placement: { kind: "area", outline: plan.roof.outline.map((p) => ({ x: p.x, y: p.y })) },
          baseOffsetMm: 0,
          size: { thicknessMm },
          values: { "struct.occupancy": YIELD_ROOF_USE },
          label: `${groupLabel}: roof`.slice(0, ELEMENT_LABEL_MAX_LENGTH),
        });
        highestTopMm = roofLvl.elevationMm;
      }

      ctx.edit({
        type: "assign_elements_to_group",
        groupId,
        ids: roofSlabId ? [...floorSlabIds, roofSlabId] : floorSlabIds,
      });

      const fit = readMassingFit(ctx, parcelId, {
        group: groupId,
        ...(spec.controls !== undefined ? { controls: spec.controls } : {}),
        ...(spec.buildableZone !== undefined ? { buildableZone: spec.buildableZone } : {}),
        ...(spec.envelope !== undefined ? { envelope: spec.envelope } : {}),
        display: spec.display,
        ...(options.target !== undefined ? { target: options.target } : {}),
      }, fn);

      return {
        study: yieldStudyOut(plan.study),
        groupId,
        groupName: groupLabel,
        levelIds,
        floorSlabIds,
        roofSlabId,
        storeysBuilt: floorSlabIds.length,
        height: measure("length", highestTopMm - firstFloorTopMm, "mm"),
        grossArea: measure("area", grossAreaMm2, "mm2"),
        floors,
        fit,
      };
    });
  },

  /**
   * Places the yield study on a sheet as a live calculation block (`civil.site_yield_study`): the controls with their
   * sources, every step, the binding control and the result. The block stores the parcel and the stated controls and
   * assumptions, never the figures: each time the sheet draws or prints it works the same read as `civil.yieldStudy`
   * on the model as it is, so an edit to the parcel, its stored FAR or its setback zone, or an undo, shows on the sheet.
   * `at` is the block's top-left corner on the sheet. Returns the block's id.
   */
  placeYieldStudy(
    ctx: ScriptContext,
    sheet: string,
    at: { readonly x: Measure; readonly y: Measure },
    parcelId: string,
    spec: CivilYieldStudySpec,
    options: { readonly id?: string; readonly title?: string; readonly textSize?: Measure } = {},
  ): string {
    assertKnownOptions(options, YIELD_BLOCK_OPTIONS, "civil.placeYieldStudy");
    const input = yieldReadInput(parcelId, spec, "civil.placeYieldStudy");
    return documents.placeCalcBlock(ctx, sheet, "civil.site_yield_study", at, {
      subjectId: parcelId,
      title: options.title ?? "SITE YIELD STUDY",
      caption: `Site yield study, ${parcelId}`,
      options: yieldSheetOptions(input),
      ...(options.id !== undefined ? { id: options.id } : {}),
      ...(options.textSize !== undefined ? { textSize: options.textSize } : {}),
    });
  },

  /**
   * Zoning envelope: the buildable footprint and optional 3D envelope prism a parcel's setbacks and height cap leave,
   * derived from the parcel outline. Give each parcel edge a role (front, side or rear, in outline order) and each role
   * a setback with its source, or `fromParcel: true` to read stored values (unit-neutral mm or legacy ft). Supplying
   * `heightCap` (with explicit `basis` such as `"grade"` or `"datum"`) derives `envelope3d` (`baseElevation`,
   * `topElevation`, `heightCap`, `maxEnvelopeVolume`, and 3D prism faces). A convex parcel's footprint is exact; a
   * concave one's is flagged `approximate: true`. Unset controls report `not_set` (never a silent default); unverified
   * controls stay `not_checked` (never `pass`). Writes nothing.
   */
  zoningEnvelope(ctx: ScriptContext, parcelId: string, spec: CivilZoningEnvelopeSpec): CivilZoningEnvelope {
    return zoningEnvelope(ctx, parcelId, spec);
  },

  /**
   * Checks a parcel's real modeled building(s) — or a specific massing option group (`spec.group`) — against the
   * **derived** buildable footprint and 3D height cap (not only a hand-drawn setback zone): setback encroachments
   * (vertices, regions, and area outside the derived footprint), building height vs `heightCap` (naming the explicit
   * height datum/basis), lot coverage vs `maxLotCoverage` (reporting both drawn and recorded lot areas and stating
   * which one ratios use), and FAR vs `maxFar`. Every control row carries `{ control, value, limit, source, verified,
   * result }` where `result` is strictly `"pass" | "fail" | "not_checked" | "not_set"` (never `"pass"` when unverified
   * or unset). Needs `"zone"` and `"slab"` in `reads.kinds` (plus `"wall"` and `"architecture.roof"` for roof/wall
   * height, and `"organization"` when checking `spec.group`). Writes nothing.
   */
  checkZoning(ctx: ScriptContext, parcelId: string, spec: CivilZoningCheckSpec): CivilZoningCheck {
    return checkZoning(ctx, parcelId, spec);
  },

  /**
   * Massing fit: one massing option, the slabs in `spec.group`, against the parcel's zoning envelope, the same one
   * `civil.yieldStudy` reads. Checks every floor is inside the setback zone, the top (lowest floor to highest slab)
   * under the height cap, the footprint under the coverage cap and the gross area under the FAR cap, and reports each
   * breach with by how much and where (the floor outside the setbacks as plan pieces). A slab with use
   * `struct.roof*` is the roof: it sets the top and is not floor area. A control not stated leaves its check open, so
   * the envelope is "unknown" unless another check fails; a slab that can't be measured is named, not dropped. Needs
   * every slab and zone in the script's reads (a level- or zone-limited read is refused). Writes nothing.
   */
  massingFit(ctx: ScriptContext, parcelId: string, spec: MassingFitSpec): MassingFit {
    return readMassingFit(ctx, parcelId, spec, "civil.massingFit");
  },

  /**
   * Places one option's massing fit on a sheet as a live calculation block (`civil.massing_fit`): storeys, height,
   * footprint, gross area against the target, each envelope check and every breach. The block stores the group, the
   * parcel and the stated controls, never the figures: each time the sheet draws or prints it checks the option again,
   * so moving, adding or deleting a floor, editing the parcel or setback zone, or an undo, shows on the sheet. Returns
   * the block's id.
   */
  placeMassingFit(
    ctx: ScriptContext,
    sheet: string,
    at: { readonly x: Measure; readonly y: Measure },
    parcelId: string,
    spec: MassingFitSpec,
    options: { readonly id?: string; readonly title?: string; readonly textSize?: Measure } = {},
  ): string {
    assertKnownOptions(options, YIELD_BLOCK_OPTIONS, "civil.placeMassingFit");
    const input = massingFitReadInput(ctx, parcelId, spec, "civil.placeMassingFit");
    const flat = yieldSheetOptions({
      parcelId, display: input.display, controls: input.controls ?? {}, floorToFloor: {},
      ...(input.buildableZoneId !== undefined ? { buildableZoneId: input.buildableZoneId } : {}),
      ...(input.envelope !== undefined ? { envelope: input.envelope } : {}),
    });
    return documents.placeCalcBlock(ctx, sheet, "civil.massing_fit", at, {
      subjectId: input.groupId,
      title: options.title ?? "MASSING FIT",
      caption: `Massing fit, ${input.groupId} on ${parcelId}`,
      options: { ...flat, parcelId, ...(input.targetGrossMm2 !== undefined ? { targetGrossMm2: input.targetGrossMm2 } : {}) },
      ...(options.id !== undefined ? { id: options.id } : {}),
      ...(options.textSize !== undefined ? { textSize: options.textSize } : {}),
    });
  },

  /**
   * Massing options side by side: one to six options on one parcel, each the slabs in a group of its own (what
   * `building.stackFloors` writes), in one read and one table. Each row is the option's own `civil.massingFit` against
   * the same parcel, setback zone and controls, on the same model revision: gross floor area, storeys, height, lot
   * coverage (footprint over the parcel's area), pass or fail in the envelope and the worst breach (the one furthest
   * over its own limit). Units and cost come from `cost.proForma` on each option's group when you pass `proForma` with
   * your own assumptions; otherwise, or when the option has no modelled units or priced floor area, they read "not
   * available" with the reason, never zero. There is no ranking and no score. Writes nothing.
   */
  compareMassing(ctx: ScriptContext, parcelId: string, spec: CompareMassingSpec): MassingComparison {
    return compareMassing(ctx, parcelId, spec, "civil.compareMassing");
  },

  /**
   * Places the massing comparison on a sheet as one live table (`civil.massing_compare` calculation block): a row per
   * option with gross area, storeys, height, lot coverage, pass or fail and the worst breach, then every breach and
   * every open check. The block stores the parcel, the groups and the stated controls, never the figures, so an edit to
   * any option's slabs, the parcel or its setback zone, or an undo, shows the next time the sheet draws or prints.
   * Units and cost read "not available" on a sheet: pro forma assumptions are a script's own and are not stored there.
   * Returns the block's id.
   */
  placeMassingComparison(
    ctx: ScriptContext,
    sheet: string,
    at: { readonly x: Measure; readonly y: Measure },
    parcelId: string,
    spec: Omit<CompareMassingSpec, "proForma">,
    options: { readonly id?: string; readonly title?: string; readonly textSize?: Measure } = {},
  ): string {
    assertKnownOptions(options, YIELD_BLOCK_OPTIONS, "civil.placeMassingComparison");
    if (spec && typeof spec === "object" && "proForma" in spec) throw new ScriptRunError("civil.placeMassingComparison: a sheet doesn't store pro forma assumptions. Leave proForma out; read units and cost with civil.compareMassing.");
    const input = massingCompareReadInput(ctx, parcelId, spec, "civil.placeMassingComparison");
    const flat = yieldSheetOptions({
      parcelId, display: input.display, controls: input.controls ?? {}, floorToFloor: {},
      ...(input.buildableZoneId !== undefined ? { buildableZoneId: input.buildableZoneId } : {}),
      ...(input.envelope !== undefined ? { envelope: input.envelope } : {}),
    });
    const groups = Object.fromEntries(input.groupIds.map((g, i) => [`group${i + 1}`, g]));
    return documents.placeCalcBlock(ctx, sheet, "civil.massing_compare", at, {
      subjectId: parcelId,
      title: options.title ?? "MASSING OPTIONS COMPARED",
      caption: `Massing options compared on ${parcelId}`,
      options: { ...flat, ...groups, ...(input.targetGrossMm2 !== undefined ? { targetGrossMm2: input.targetGrossMm2 } : {}) },
      ...(options.id !== undefined ? { id: options.id } : {}),
      ...(options.textSize !== undefined ? { textSize: options.textSize } : {}),
    });
  },

  /**
   * Which grading feature lines an IFC export writes as true 3D curves, with each curve's points, and why any line has
   * none. It reads the same face the export writes from, so the answer and the file agree point for point. A line's
   * points count only when each height is stated (an elevation, a grade from the point before, a height between two
   * stated ones, or a surface that reaches it); a line with a point the plan only fills in to draw it, or with fewer
   * than two distinct points, has no curve, and the reason names the point. Omit `featureLineIds` for every feature
   * line (read "civil.feature_line" in reads.kinds, with no level or zone filter), or pass [] for none. A named id not
   * in the model comes back without a curve, saying so. Writes nothing.
   */
  featureLineExchange(ctx: ScriptContext, spec: CivilFeatureLineExchangeSpec = {}): CivilFeatureLineExchange {
    assertKnownOptions(spec, FEATURE_LINE_EXCHANGE_OPTIONS, "civil.featureLineExchange");
    const ids = featureLineIdsIn(spec.featureLineIds, "civil.featureLineExchange");
    const out = ctx.read<{ readonly lines: readonly FeatureLineExchangeReadRow[]; readonly curves: number; readonly withoutCurve: number; readonly notWritten: number }>(
      "civil.feature_line_exchange", ids === undefined ? {} : { featureLineIds: ids });
    const len = (mm: number) => measure("length", mm, "mm");
    return {
      curves: out.curves,
      withoutCurve: out.withoutCurve,
      notWritten: out.notWritten,
      lines: out.lines.map((l): CivilFeatureLineExchangeLine => (l.curve && l.pointsMm && l.name !== null && l.role !== null && l.closed !== null
        ? {
          id: l.id, name: l.name, role: l.role, closed: l.closed, curve: true,
          points: l.pointsMm.map((p) => ({ x: len(p.x), y: len(p.y), z: len(p.z) })),
          length: len(l.lengthMm ?? 0), low: len(l.lowMm ?? 0), high: len(l.highMm ?? 0),
        }
        : { id: l.id, name: l.name, role: l.role, closed: l.closed, curve: false, reason: l.reason ?? "" })),
    };
  },

  /**
   * Places a live table of feature lines as an IFC file states them (`civil.feature_line_exchange`): each line written
   * as a 3D curve with its points, low and high heights and 3D length, and each line without one with the reason. The
   * block stores only which lines to list, never the figures: each time the sheet draws or prints it reads them again,
   * so an edit to a line or a surface it sits on, a deletion, or an undo shows on the sheet. Omit `featureLineIds` for
   * every feature line, or pass [] for none. `at` is the block's top-left corner on the sheet. Returns the block's id.
   */
  placeFeatureLineExchange(
    ctx: ScriptContext,
    sheet: string,
    at: { readonly x: Measure; readonly y: Measure },
    options: { readonly featureLineIds?: readonly string[]; readonly id?: string; readonly title?: string; readonly textSize?: Measure } = {},
  ): string {
    assertKnownOptions(options, FEATURE_LINE_EXCHANGE_BLOCK_OPTIONS, "civil.placeFeatureLineExchange");
    const ids = featureLineIdsIn(options.featureLineIds, "civil.placeFeatureLineExchange");
    return documents.placeCalcBlock(ctx, sheet, "civil.feature_line_exchange", at, {
      title: options.title ?? "FEATURE LINES IN AN IFC FILE",
      caption: "Feature lines in an IFC file",
      ...(ids !== undefined ? { options: optionPieces("featureLineIds", JSON.stringify(ids)) } : {}),
      ...(options.id !== undefined ? { id: options.id } : {}),
      ...(options.textSize !== undefined ? { textSize: options.textSize } : {}),
    });
  },

  /**
   * Places the street centerlines of an OpenStreetMap GeoJSON export as reference linework (`civil.street_reference`),
   * laid out from the site's latitude, longitude and true north and cut to a circle about its base point. It keeps each
   * way's number, name and class with the credit, license and date you give, and prints the credit on civil plans. It is
   * never a survey: it has no widths or elevations, a grading surface can't use it, and an IFC file leaves it out. A
   * street that is proposed, under construction or gone is left out and counted. Reads the file only. Nothing is
   * downloaded. Returns its element id.
   */
  importStreetReference(ctx: ScriptContext, spec: CivilStreetReferenceSpec): string {
    assertKnownOptions(spec, STREET_REFERENCE_OPTIONS, "civil.importStreetReference");
    const id = spec.id.trim();
    ctx.edit({
      type: "civil.import_street_reference",
      id, name: spec.name,
      geoJson: typeof spec.geoJson === "string" ? spec.geoJson : JSON.stringify(spec.geoJson),
      source: { attribution: spec.source.attribution, license: spec.source.license, extractedOn: spec.source.extractedOn },
      radiusMm: lengthMm(spec.radius, "Street reference radius"),
      ...(spec.roadClasses !== undefined ? { roadClasses: [...spec.roadClasses] } : {}),
      ...(spec.level !== undefined ? { levelId: levelOf(ctx, spec.level) } : {}),
      ...(spec.replace !== undefined ? { replace: spec.replace } : {}),
    } as PackCommand);
    return id;
  },

  /**
   * Reads every street reference: its streets as plan points, where they came from, what was left out, and whether the
   * site's location has changed since. Read "civil.street_reference" and "site" in reads.kinds. Writes nothing.
   */
  streetReferences(ctx: ScriptContext): readonly CivilStreetReference[] {
    const len = (mm: number) => measure("length", mm, "mm");
    const at = (p: { readonly x: number; readonly y: number }): PlanPoint => ({ x: len(p.x), y: len(p.y) });
    return ctx.read<readonly StreetReferenceReadRow[]>("civil.street_references", {}).map((r) => ({
      id: r.id, name: r.name, source: r.source, radius: len(r.radiusMm), status: r.status, surveyed: false,
      placedWith: { latitudeDeg: r.placedWith.latitudeDeg, longitudeDeg: r.placedWith.longitudeDeg, trueNorthDeg: r.placedWith.trueNorthDeg, basePoint: at(r.placedWith.basePointMm) },
      flatMapError: len(r.flatMapErrorMm),
      streets: r.streets.map((s) => ({
        sourceId: s.sourceId, name: s.name ?? null, roadClass: s.roadClass, paths: s.paths.map((path) => path.map(at)),
        length: len(s.paths.reduce((sum, path) => path.reduce((n, p, i) => {
          const q = path[i - 1];
          return q ? n + Math.hypot(p.x - q.x, p.y - q.y) : n;
        }, sum), 0)),
      })),
      leftOut: r.leftOut,
    }));
  },

  /**
   * Places a live table of one street reference on a sheet (`civil.street_reference`): the credit, license, date and
   * placement, whether the site has moved since, and each street with its source number. `at` is the block's top-left
   * corner on the sheet. Returns the block's id.
   */
  placeStreetReference(
    ctx: ScriptContext,
    sheet: string,
    at: { readonly x: Measure; readonly y: Measure },
    referenceId: string,
    options: { readonly id?: string; readonly title?: string; readonly textSize?: Measure } = {},
  ): string {
    assertKnownOptions(options, STREET_REFERENCE_BLOCK_OPTIONS, "civil.placeStreetReference");
    return documents.placeCalcBlock(ctx, sheet, "civil.street_reference", at, {
      title: options.title ?? "STREET REFERENCE",
      caption: "Street reference",
      options: { referenceId },
      ...(options.id !== undefined ? { id: options.id } : {}),
      ...(options.textSize !== undefined ? { textSize: options.textSize } : {}),
    });
  },

  /** Places the live HEC-22 Inlet Capacity Curve sheet chart (`civil.inlet_capacity_curve`) onto `sheet`. */
  placeInletChart(
    ctx: ScriptContext,
    sheet: string,
    box: CivilInletChartBoxSpec,
    options: CivilInletChartOptions = {},
  ): string {
    const params: Record<string, string | number | boolean> = {};
    if (options.curveId !== undefined) params.curveId = options.curveId;
    if (options.autoZoom !== undefined) params.autoZoom = options.autoZoom;
    if (options.maxHeadFt !== undefined) params.maxHeadFt = options.maxHeadFt;
    if (options.maxFlowCfs !== undefined) params.maxFlowCfs = options.maxFlowCfs;
    if (options.designHeadFt !== undefined) params.designHeadFt = options.designHeadFt;
    if (options.designFlowCfs !== undefined) params.designFlowCfs = options.designFlowCfs;
    return documents.placeChart(ctx, sheet, "civil.inlet_capacity_curve", box, {
      ...(options.id !== undefined ? { id: options.id } : {}),
      ...(options.title !== undefined ? { title: options.title } : {}),
      ...(Object.keys(params).length > 0 ? { params } : {}),
    });
  },

  /** Computes ISO / IFC Appendix B required fire flow, duration, and storage volume (`civil.fire_flow`). */
  fireFlow(ctx: ScriptContext, spec: CivilFireFlowSpec): RunResult {
    assertKnownOptions(spec, FIRE_FLOW_OPTIONS, "civil.fireFlow");
    return ctx.calc({
      calc: "civil.fire_flow",
      inputs: {
        area_ft2: spec.areaFt2,
        ...(spec.constructionType !== undefined ? { construction_type: spec.constructionType } : {}),
        ...(spec.constructionFactor !== undefined ? { construction_factor: spec.constructionFactor } : {}),
        ...(spec.sprinklerReductionPct !== undefined ? { sprinkler_reduction_pct: spec.sprinklerReductionPct } : {}),
        ...(spec.minFireFlowGpm !== undefined ? { min_fire_flow_gpm: spec.minFireFlowGpm } : {}),
      },
    });
  },

  /** Computes potable water average/peak-day/peak-hour and sanitary average/peak GPD demand (`civil.utility_demand`). */
  utilityDemand(ctx: ScriptContext, spec: CivilUtilityDemandSpec): RunResult {
    assertKnownOptions(spec, UTILITY_DEMAND_OPTIONS, "civil.utilityDemand");
    const uses = spec.uses === undefined ? undefined : spec.uses.map((u) => {
      assertKnownOptions(u, UTILITY_USE_OPTIONS, "civil.utilityDemand use");
      return {
        ...(u.label !== undefined ? { label: u.label } : {}),
        use_type: u.useType,
        area_ft2: u.areaFt2,
        ...(u.occupancyCount !== undefined ? { occupancy_count: u.occupancyCount } : {}),
        ...(u.rateGpdPerUnit !== undefined ? { rate_gpd_per_unit: u.rateGpdPerUnit } : {}),
        ...(u.sanitaryReturnFraction !== undefined ? { sanitary_return_fraction: u.sanitaryReturnFraction } : {}),
      };
    });
    return ctx.calc({
      calc: "civil.utility_demand",
      inputs: {
        ...(uses !== undefined ? { uses } : {}),
        ...(spec.readModelSpaces !== undefined ? { read_model_spaces: spec.readModelSpaces } : {}),
        ...(spec.defaultModelUseType !== undefined ? { default_model_use_type: spec.defaultModelUseType } : {}),
        ...(spec.waterPeakDayFactor !== undefined ? { water_peak_day_factor: spec.waterPeakDayFactor } : {}),
        ...(spec.waterPeakHourFactor !== undefined ? { water_peak_hour_factor: spec.waterPeakHourFactor } : {}),
        ...(spec.sanitaryPeakingFactor !== undefined ? { sanitary_peaking_factor: spec.sanitaryPeakingFactor } : {}),
      },
    });
  },

  /** Computes Hazen-Williams pressurized main head loss, velocity, residual pressure, and AWWA M41 thrust restraint (`civil.pressure_hydraulics`). */
  pressureHydraulics(ctx: ScriptContext, spec: CivilPressureHydraulicsSpec): RunResult {
    assertKnownOptions(spec, PRESSURE_HYDRAULICS_OPTIONS, "civil.pressureHydraulics");
    return ctx.calc({
      calc: "civil.pressure_hydraulics",
      inputs: {
        length_ft: lengthFt(spec.length, "Pipe length"),
        diameter_in: lengthIn(spec.diameter, "Pipe diameter"),
        flow_gpm: spec.flowGpm,
        ...(spec.hazenWilliamsC !== undefined ? { hazen_williams_c: spec.hazenWilliamsC } : {}),
        ...(spec.material !== undefined ? { material: spec.material } : {}),
        ...(spec.inletPressurePsi !== undefined ? { inlet_pressure_psi: spec.inletPressurePsi } : {}),
        ...(spec.elevationChange !== undefined ? { elevation_change_ft: lengthFt(spec.elevationChange, "Elevation change") } : {}),
        ...(spec.fitting !== undefined ? { fitting: spec.fitting } : {}),
        ...(spec.testPressurePsi !== undefined ? { test_pressure_psi: spec.testPressurePsi } : {}),
        ...(spec.soilBearingPsf !== undefined ? { soil_bearing_psf: spec.soilBearingPsf } : {}),
        ...(spec.safetyFactor !== undefined ? { safety_factor: spec.safetyFactor } : {}),
        ...(spec.coverDepth !== undefined ? { cover_depth_ft: lengthFt(spec.coverDepth, "Cover depth") } : {}),
        ...(spec.soilUnitWeightPcf !== undefined ? { soil_unit_weight_pcf: spec.soilUnitWeightPcf } : {}),
        ...(spec.soilFrictionAngleDeg !== undefined ? { soil_friction_angle_deg: spec.soilFrictionAngleDeg } : {}),
      },
    });
  },

  /** Checks gravity sanitary sewer Ten States minimum slope, Manning partial-flow depth ratio d/D, and self-cleansing velocity (`civil.sanitary_hydraulics`). */
  sanitaryHydraulics(ctx: ScriptContext, spec: CivilSanitaryHydraulicsSpec): RunResult {
    return ctx.calc({
      calc: "civil.sanitary_hydraulics",
      inputs: {
        diameter_in: lengthIn(spec.diameter, "Sanitary pipe diameter"),
        slope_pct: spec.slopePct,
        ...(spec.peakFlowGpm !== undefined ? { peak_flow_gpm: spec.peakFlowGpm } : {}),
        ...(spec.peakFlowCfs !== undefined ? { peak_flow_cfs: spec.peakFlowCfs } : {}),
        ...(spec.manningN !== undefined ? { manning_n: spec.manningN } : {}),
        ...(spec.material !== undefined ? { material: spec.material } : {}),
        ...(spec.pipeRole !== undefined ? { pipe_role: spec.pipeRole } : {}),
      },
    });
  },

  /** Reads site utility pipes, appurtenances, cover checks, water-sewer separation crossings, building handoffs, and quantity takeoffs (`civil.site_utilities`). */
  siteUtilities(ctx: ScriptContext, options: CivilSiteUtilitiesSpec = {}): unknown {
    assertKnownOptions(options, SITE_UTILITIES_OPTIONS, "civil.siteUtilities");
    return ctx.read("civil.site_utilities", {
      ...(options.surfaceId !== undefined ? { surfaceId: options.surfaceId } : {}),
      ...(options.waterCover !== undefined ? { minWaterCoverFt: minimumIn(options.waterCover, "ft", "civil.siteUtilities waterCover") } : {}),
      ...(options.sewerCover !== undefined ? { minSanitaryCoverFt: minimumIn(options.sewerCover, "ft", "civil.siteUtilities sewerCover") } : {}),
      ...(options.stormCover !== undefined ? { minStormCoverFt: minimumIn(options.stormCover, "ft", "civil.siteUtilities stormCover") } : {}),
      ...(options.dryCover !== undefined ? { minDryUtilityCoverFt: minimumIn(options.dryCover, "ft", "civil.siteUtilities dryCover") } : {}),
      ...(options.minHorizontalSep !== undefined ? { minHorizontalSeparationFt: minimumIn(options.minHorizontalSep, "ft", "civil.siteUtilities minHorizontalSep") } : {}),
      ...(options.minVerticalSep !== undefined ? { minVerticalSeparationIn: minimumIn(options.minVerticalSep, "in", "civil.siteUtilities minVerticalSep") } : {}),
    });
  },

  /** Imports LandXML 1.2 `<PipeNetworks>` (and optional `<Alignments>`) into native civil utility systems, structures, and pipe runs (`civil.import_landxml_pipe_networks`). */
  importLandXmlPipeNetworks(ctx: ScriptContext, spec: CivilImportLandXmlPipeNetworksSpec): void {
    const levelId = spec.level !== undefined ? levelOf(ctx, spec.level) : undefined;
    ctx.edit({
      type: "civil.import_landxml_pipe_networks",
      landXml: spec.landXml,
      ...(levelId !== undefined ? { levelId } : {}),
      ...(spec.idPrefix !== undefined ? { idPrefix: spec.idPrefix } : {}),
      ...(spec.includeAlignments !== undefined ? { includeAlignments: spec.includeAlignments } : {}),
    });
  },

  /** Exports native civil pipe networks, structures, grading TIN surfaces, and alignments to a LandXML 1.2 XML document (`civil.export_landxml`). */
  exportLandXml(ctx: ScriptContext, options: CivilExportLandXmlSpec = {}): unknown {
    return ctx.read("civil.export_landxml", options);
  },

  /**
   * Queues a downloadable LandXML 1.2 `.xml` file export (`target: "landxml"`) through
   * `EXPORT_TARGET_POINT` so the host writes the saved model's grading surfaces,
   * alignments, and civil pipe networks as a file in `exported_files`.
   */
  exportLandXmlFile(ctx: ScriptContext, spec: CivilExportLandXmlFileSpec = {}): ScriptExportRequest {
    assertKnownOptions(spec, LAND_XML_FILE_OPTIONS, "civil.exportLandXmlFile");
    const options: Record<string, unknown> = {
      ...(spec.linearUnit !== undefined ? { linearUnit: spec.linearUnit } : {}),
      ...(spec.diameterUnit !== undefined ? { diameterUnit: spec.diameterUnit } : {}),
      ...(spec.includeSurfaces !== undefined ? { includeSurfaces: spec.includeSurfaces } : {}),
      ...(spec.includeAlignments !== undefined ? { includeAlignments: spec.includeAlignments } : {}),
      ...(spec.networkIds !== undefined ? { networkIds: [...spec.networkIds] } : {}),
      ...(spec.projectName !== undefined ? { projectName: spec.projectName } : {}),
    };
    return documents.exportModel(ctx, {
      format: "landxml",
      scope: "model",
      label: spec.label?.trim() || "LandXML 1.2 export",
      ...(spec.fileName !== undefined ? { fileName: spec.fileName } : {}),
      ...(Object.keys(options).length > 0 ? { options } : {}),
    });
  },

  /** Creates a civil site-plan, zoning, easement, parking, E&SC, or landscape zone on a level with optional parameters and construction stage. Parcel, setback and easement zones are site context, created in the first phase. */
  siteZone(ctx: ScriptContext, spec: CivilSiteZoneSpec): string {
    const levelId = levelOf(ctx, spec.level ?? "Level 1");
    const zoneId = spec.id ?? slugId("zone", spec.name);
    const outline = spec.outline.map((pt, i) => ({
      x: lengthMm(pt.x, `Zone "${spec.name}" vertex ${i + 1} x`),
      y: lengthMm(pt.y, `Zone "${spec.name}" vertex ${i + 1} y`),
    }));
    ctx.edit({
      type: "create_zone",
      zoneId,
      name: spec.name,
      purpose: spec.purpose,
      outline: { levelId, outline },
    } satisfies Command);
    if (spec.values && Object.keys(spec.values).length > 0) {
      ctx.edit({
        type: "set_element_values",
        elementIds: [zoneId],
        values: spec.values,
      } satisfies Command);
    }
    if (spec.stageId) {
      ctx.edit({
        type: "set_construction_stage",
        elementIds: [zoneId],
        stageId: spec.stageId,
      } satisfies Command);
    }
    return zoneId;
  },

  /** Computes live Site Statistics, Zoning Compliance (FAR/impervious/open-space), Metes-and-Bounds, Parking/2010 ADA §208.2, and ITE Trip Generation (`civil.site_statistics`). A warning names each zoning limit nobody set, where a built-in value stands in. */
  siteStatistics(ctx: ScriptContext, options: CivilSiteStatisticsSpec = {}): RunResult {
    return ctx.calc({
      calc: "civil.site_statistics",
      inputs: {
        ...(options.parcelId !== undefined ? { parcelId: options.parcelId } : {}),
        ...(options.maxFar !== undefined ? { maxFar: options.maxFar } : {}),
        ...(options.maxImperviousPct !== undefined ? { maxImperviousPct: options.maxImperviousPct } : {}),
        ...(options.minOpenSpacePct !== undefined ? { minOpenSpacePct: options.minOpenSpacePct } : {}),
        ...(options.parkingRatioPer1000Sf !== undefined ? { parkingRatioPer1000Sf: options.parkingRatioPer1000Sf } : {}),
        ...(options.requiredLoadingSpaces !== undefined ? { requiredLoadingSpaces: options.requiredLoadingSpaces } : {}),
        ...(options.iteLandUseCode !== undefined ? { iteLandUseCode: options.iteLandUseCode } : {}),
      },
    });
  },

  /** Computes phased Erosion & Sediment Control (E&SC) BMP quantities, USDA soils summary, and inlet protection compliance (`civil.esc_quantities`). */
  escTakeoff(ctx: ScriptContext, options: CivilEscTakeoffSpec = {}): RunResult {
    return ctx.calc({
      calc: "civil.esc_quantities",
      inputs: {
        ...(options.stageId !== undefined ? { stageId: options.stageId } : {}),
        ...(options.inletProtectionRadiusFt !== undefined ? { inletProtectionRadiusFt: options.inletProtectionRadiusFt } : {}),
        ...(options.perimeterThresholdSqFt !== undefined ? { perimeterThresholdSqFt: options.perimeterThresholdSqFt } : {}),
      },
    });
  },

  /** Computes live Plant Schedule quantities and interior/peripheral parking lot landscaping compliance (`civil.landscape_compliance`). */
  landscapeCompliance(ctx: ScriptContext, options: CivilLandscapeSpec = {}): RunResult {
    return ctx.calc({
      calc: "civil.landscape_compliance",
      inputs: {
        ...(options.minInteriorPct !== undefined ? { minInteriorPct: options.minInteriorPct } : {}),
        ...(options.peripheralTreeSpacingFt !== undefined ? { peripheralTreeSpacingFt: options.peripheralTreeSpacingFt } : {}),
      },
    });
  },

  /**
   * Reviews a network of walks: which ends join, which are loose, where walks cross, how steep the ground is along and
   * across each straight length, and where a walk has no ground or no paving under it. Limits are yours, with their
   * source. Paving comes back with its area and volume. Declare reads: { all: true }. Changes nothing.
   */
  pathReview(ctx: ScriptContext, spec: CivilPathReviewSpec): CivilPathReview {
    return reviewPathNetwork(ctx, spec);
  },

  /**
   * What stands in a clear-vision triangle at a corner, in the band of heights that must stay clear. You give the
   * triangle, the band and where they come from: it knows no ordinance and works out no sight distance. A modeled
   * body intrudes; a plant's stored height and spread may intrude. What can't be decided is listed, and the result
   * is `clear` only when nothing is. Declare reads: { all: true }. Changes nothing.
   */
  clearVision(ctx: ScriptContext, spec: CivilClearVisionSpec): CivilClearVisionReview {
    const helper = "civil.clearVision";
    assertKnownOptions(spec, CLEAR_VISION_OPTIONS, helper);
    if (!Array.isArray(spec.ends) || spec.ends.length !== 2) throw new ScriptRunError(`${helper} needs ends: the far end of each of the triangle's two legs.`);
    if (typeof spec.basis !== "string" || spec.basis.trim() === "") throw new ScriptRunError(`${helper} needs basis: where the triangle and the band come from.`);
    const at = (p: PlanPoint, what: string) => ({ xMm: lengthMm(p.x, `${helper} ${what} x`), yMm: lengthMm(p.y, `${helper} ${what} y`) });
    return ctx.read<CivilClearVisionReview>("civil.clear_vision", {
      corner: at(spec.corner, "corner"),
      ends: spec.ends.map((p, i) => at(p, `end ${i + 1}`)),
      band: { bottomMm: lengthMm(spec.band.bottom, `${helper} band bottom`), topMm: lengthMm(spec.band.top, `${helper} band top`) },
      above: "surface" in spec.above ? { surfaceId: spec.above.surface } : { elevationMm: lengthMm(spec.above.elevation, `${helper} elevation`) },
      basis: spec.basis,
      ...(spec.ignore ? { ignore: spec.ignore } : {}),
    });
  },

  /**
   * Where plants' stored "Mature spread (ft)" circles overlap each other or cross a parcel line. A plant with no
   * spread of its own is listed as unassessed, never guessed. It reports what the layout does; whether an overlap
   * matters is the designer's call. Changes nothing.
   */
  plantSpread(ctx: ScriptContext, spec: CivilPlantSpreadSpec = {}): CivilPlantSpreadReview {
    assertKnownOptions(spec, PLANT_SPREAD_OPTIONS, "civil.plantSpread");
    return ctx.read<CivilPlantSpreadReview>("civil.plant_spread", spec);
  },

  /**
   * How a flat area, such as `civil.groundcover`, sits on a terrain surface: how much has ground under it, that ground's
   * area in plan and on the slope, where ground is missing, and how far the top and underside are above or below it.
   * The area stays flat. Changes nothing.
   */
  areaGround(ctx: ScriptContext, spec: CivilAreaGroundSpec): CivilAreaGroundReview {
    return areaGround(ctx, spec);
  },

  /**
   * An irrigation plan from the pipes and parts in the model and the product figures you state: what each valve feeds,
   * each zone's flow, where the throw lands, the controller's times, and pipes too near what you name. Changes nothing.
   */
  irrigationPlan(ctx: ScriptContext, spec: IrrigationPlanSpec): IrrigationPlan {
    return readIrrigationPlan(ctx, spec);
  },

  /** Runs kinematic swept-path analysis for a preset or custom vehicle (`civil.swept_path`). */
  sweptPath(ctx: ScriptContext, spec: CivilSweptPathSpec = {}): RunResult {
    assertKnownOptions(spec, SWEPT_PATH_OPTIONS, "civil.sweptPath");
    return ctx.calc({
      calc: "civil.swept_path",
      inputs: {
        ...(spec.vehicle !== undefined ? { vehicle: spec.vehicle } : {}),
        ...(spec.featureLineId !== undefined ? { featureLineId: spec.featureLineId } : {}),
        ...(spec.centerlineFt !== undefined ? { centerlineFt: spec.centerlineFt } : {}),
        ...(spec.clearanceBufferFt !== undefined ? { clearanceBufferFt: spec.clearanceBufferFt } : {}),
        ...(spec.terrain !== undefined ? { terrain: spec.terrain } : {}),
        ...(spec.stepFt !== undefined ? { stepFt: spec.stepFt } : {}),
      },
    });
  },

  /** Configures municipal zoning controls (district, max FAR, max impervious %, min open space %, max lot coverage %, setbacks, height cap + basis, recorded lot area, parking ratio, ITE code) on a parcel zone. Stores unit-neutral mm/mm² values alongside legacy feet setback fields for backward compatibility. */
  setZoningRequirements(ctx: ScriptContext, parcelId: string, spec: CivilZoningRequirementsSpec): void {
    assertKnownOptions(spec, ZONING_REQUIREMENTS_OPTIONS, "civil.setZoningRequirements");
    const values: Record<string, string | number> = {};
    const writtenFields: CivilZoningRequirementField[] = [];
    const setField = (field: CivilZoningRequirementField, key: string, value: string | number) => {
      values[key] = value;
      if (!writtenFields.includes(field)) writtenFields.push(field);
    };
    if (spec.parcelNumber !== undefined) setField("parcelNumber", "civil.parcel_number", spec.parcelNumber);
    if (spec.zoningDistrict !== undefined) setField("zoningDistrict", "civil.zoning_district", spec.zoningDistrict);
    if (spec.deedRef !== undefined) setField("deedRef", "civil.deed_ref", spec.deedRef);
    if (spec.maxFar !== undefined) setField("maxFar", "civil.max_far", spec.maxFar);
    if (spec.maxImperviousPct !== undefined) setField("maxImperviousPct", "civil.max_impervious_pct", spec.maxImperviousPct);
    if (spec.minOpenSpacePct !== undefined) setField("minOpenSpacePct", "civil.min_open_space_pct", spec.minOpenSpacePct);
    if (spec.maxLotCoveragePct !== undefined) setField("maxLotCoveragePct", "civil.max_lot_coverage_pct", spec.maxLotCoveragePct);
    if (spec.iteLandUseCode !== undefined) setField("iteLandUseCode", "civil.ite_land_use_code", spec.iteLandUseCode);
    if (spec.parkingRatioPer1000Sf !== undefined) setField("parkingRatioPer1000Sf", "civil.parking_ratio_per_1000sf", spec.parkingRatioPer1000Sf);
    if (spec.requiredLoadingSpaces !== undefined) setField("requiredLoadingSpaces", "civil.required_loading_spaces", spec.requiredLoadingSpaces);
    if (spec.frontSetback !== undefined) {
      values["civil.front_setback_ft"] = lengthFt(spec.frontSetback, "Front setback");
      setField("frontSetback", "civil.front_setback_mm", lengthMm(spec.frontSetback, "Front setback"));
    }
    if (spec.sideSetback !== undefined) {
      values["civil.side_setback_ft"] = lengthFt(spec.sideSetback, "Side setback");
      setField("sideSetback", "civil.side_setback_mm", lengthMm(spec.sideSetback, "Side setback"));
    }
    if (spec.rearSetback !== undefined) {
      values["civil.rear_setback_ft"] = lengthFt(spec.rearSetback, "Rear setback");
      setField("rearSetback", "civil.rear_setback_mm", lengthMm(spec.rearSetback, "Rear setback"));
    }
    if (spec.heightCap !== undefined) {
      refuseExtraUnit(spec.heightCap, "Height cap");
      if (spec.heightCap.kind !== "length") throw new ScriptRunError("civil.setZoningRequirements: heightCap must be a length measure such as units.ft(35) or units.m(12).");
      setField("heightCap", "civil.height_cap_mm", lengthMm(spec.heightCap, "Height cap"));
    }
    if (spec.heightCapBasis !== undefined) setField("heightCapBasis", "civil.height_cap_basis", spec.heightCapBasis);
    if (spec.recordedLotArea !== undefined) {
      refuseExtraUnit(spec.recordedLotArea, "Recorded lot area");
      if (spec.recordedLotArea.kind !== "area") throw new ScriptRunError('civil.setZoningRequirements: recordedLotArea must be an area measure such as units.of("area", 42000, "ft2").');
      const mm2 = measureIn(spec.recordedLotArea, "mm2");
      if (!Number.isFinite(mm2) || mm2 <= 0) throw new ScriptRunError("civil.setZoningRequirements: recordedLotArea must be a positive area measure.");
      setField("recordedLotArea", "civil.recorded_lot_area_mm2", mm2);
    }

    const basisWrites: { readonly key: string; readonly basis: ValueBasisInput | null }[] = [];
    if (spec.valueBasis !== undefined) {
      const vb = spec.valueBasis;
      if (!vb || typeof vb !== "object" || Array.isArray(vb)) {
        throw new ScriptRunError("civil.setZoningRequirements: valueBasis must be a ValueBasis object ({ maturity, source?, confidence?, at? }) or a per-field map.");
      }
      if ("maturity" in vb) {
        const problem = onWorking(ctx, "civil.setZoningRequirements", () => valueBasisProblem(vb));
        if (problem) throw new ScriptRunError(`civil.setZoningRequirements: valueBasis: ${problem}`);
        if (writtenFields.length === 0) {
          throw new ScriptRunError('civil.setZoningRequirements: a single valueBasis applies to the requirement fields written in this call; supply at least one requirement field or pass a per-field map like { maxFar: { maturity: "measured" } }.');
        }
        const single = vb as ValueBasisInput;
        for (const field of writtenFields) {
          basisWrites.push({ key: ZONING_REQUIREMENT_PARAM_KEY[field], basis: single });
        }
      } else {
        assertKnownOptions(vb, ZONING_REQUIREMENT_FIELD_KEYS, "civil.setZoningRequirements valueBasis");
        for (const [field, entry] of Object.entries(vb) as [CivilZoningRequirementField, ValueBasisInput | null | undefined][]) {
          if (entry === undefined) continue;
          if (entry !== null) {
            const problem = onWorking(ctx, "civil.setZoningRequirements", () => valueBasisProblem(entry));
            if (problem) throw new ScriptRunError(`civil.setZoningRequirements: valueBasis.${field}: ${problem}`);
          }
          basisWrites.push({ key: ZONING_REQUIREMENT_PARAM_KEY[field], basis: entry });
        }
      }
    }

    if (Object.keys(values).length > 0) {
      ctx.edit({
        type: "set_element_values",
        elementIds: [parcelId],
        values,
      } satisfies Command);
    }
    for (const write of basisWrites) {
      ctx.edit({
        type: "set_element_basis",
        elementId: parcelId,
        key: write.key,
        basis: write.basis,
      } satisfies Command);
    }
  },

  /**
   * Sets a floor/site plan view's civil plan graphics (`view.props.civilSite`): the overlay mode (site plan,
   * grading, E&SC, landscaping, utilities, photometrics), its switches, and whether elevations print in the
   * site's vertical datum. Merges with what the view already has; returns the view's id. `view` is a plan
   * view's id or name (create one with `documents.planView`).
   */
  setSitePlanGraphics(ctx: ScriptContext, view: string, spec: CivilSitePlanGraphicsSpec): string {
    const unknown = Object.keys(spec).filter((k) => !(CIVIL_SITE_PLAN_KEYS as readonly string[]).includes(k));
    if (unknown.length > 0) throw new ScriptRunError(`civil.setSitePlanGraphics: unknown option ${unknown.map((k) => `"${k}"`).join(", ")}. Known: ${CIVIL_SITE_PLAN_KEYS.join(", ")}.`);
    if (spec.mode !== undefined && !(CIVIL_SITE_PLAN_MODES as readonly string[]).includes(spec.mode)) {
      throw new ScriptRunError(`civil.setSitePlanGraphics: mode "${String(spec.mode)}" isn't one of ${CIVIL_SITE_PLAN_MODES.join(", ")}.`);
    }
    if (spec.elevations !== undefined && spec.elevations !== "datum" && spec.elevations !== "project") {
      throw new ScriptRunError(`civil.setSitePlanGraphics: elevations must be "datum" or "project", got "${String(spec.elevations)}".`);
    }
    const target = onWorking(ctx, "civil.setSitePlanGraphics", (model) => {
      const direct = model.elements[view];
      const key = view.trim().toLowerCase();
      const matches = direct?.kind === "view"
        ? (direct.deleted ? [] : [direct])
        : Object.values(model.elements).filter((e): e is ViewElement => e.kind === "view" && !e.deleted && e.name.trim().toLowerCase() === key);
      if (matches.length > 1) throw new ScriptRunError(`civil.setSitePlanGraphics: more than one view named "${view}". Give its id.`);
      const found = matches[0];
      if (!found) throw new ScriptRunError(`civil.setSitePlanGraphics: no view "${view}" in what the script reads (give its id, or add "view" to reads.kinds).`);
      if (found.viewType !== "floor_plan") throw new ScriptRunError(`civil.setSitePlanGraphics: "${found.name}" is a ${found.viewType.replace(/_/g, " ")}; civil site graphics draw on floor/site plans.`);
      return found;
    });
    const current = ((target.props as { readonly civilSite?: Record<string, unknown> } | undefined)?.civilSite ?? {}) as Record<string, unknown>;
    const next: Record<string, unknown> = { ...current };
    for (const k of CIVIL_SITE_PLAN_KEYS) {
      if (spec[k] === undefined) continue;
      if (k === "zoningEnvelope" && spec.zoningEnvelope) {
        const ze = spec.zoningEnvelope;
        next.zoningEnvelope = {
          parcelId: ze.parcelId,
          edges: ze.edges,
          setbacks: serializeSetbackControls(ze.setbacks, "civil.setSitePlanGraphics zoningEnvelope"),
          ...(ze.heightCap !== undefined ? { heightCap: serializeHeightCapControl(ze.heightCap, "civil.setSitePlanGraphics zoningEnvelope") } : {}),
          ...(ze.showEdgeLabels !== undefined ? { showEdgeLabels: ze.showEdgeLabels } : {}),
        };
      } else {
        next[k] = spec[k];
      }
    }
    if (next.mode === undefined) throw new ScriptRunError(`civil.setSitePlanGraphics: "${target.name}" has no civil graphics yet; give a mode ("site_plan", "grading", "esc", …).`);
    ctx.edit({ type: "set_view_properties", viewId: target.id, props: { civilSite: next } as ViewProps });
    return target.id;
  },

  /**
   * Places a built-in planting part: a royal, sabal, foxtail or Medjool date palm (clear `trunkHeight`,
   * `frondLength`), a clipped hedge (`length`, `width`, `plantHeight`), a clumping ornamental grass or a
   * tropical broadleaf shrub (`plantHeight`). True-size plan symbol; stands on the level or `onSlab`.
   */
  plant(ctx: ScriptContext, spec: CivilPlantSpec): PlacedPart {
    return placePlant(ctx, "civil.plant", spec);
  },

  /**
   * Reads one parcel boundary from a GeoJSON or WKT file in the saved site's projected CRS and places it in the model
   * through the site frame (base point, true north, linear unit and grid scale). Reports corners, area, perimeter and the
   * grid and model coordinates; with `compareZoneId`, both the farthest corner gap (`maxGapMm`) and exact edge-to-edge
   * gap (`maxEdgeGapMm`) to a parcel already drawn, classifying tolerance by `maxEdgeGapMm`. Refuses a file in
   * another CRS (nothing is reprojected), more than one feature, holes, a self-crossing ring and files over 1 MiB or
   * 1000 corners. With `keepOnLevel` it proposes one `civil.parcel` zone, saved only when the person applies the run;
   * without it nothing is written. A reference, not a survey. Async: await it.
   */
  async reviewCadastralParcel(ctx: ScriptContext, spec: CivilCadastralParcelSpec): Promise<CivilCadastralParcel> {
    const fn = "civil.reviewCadastralParcel";
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptRunError(`${fn} needs a parcel options object.`);
    assertKnownOptions(spec, CADASTRAL_PARCEL_OPTIONS, fn);
    if (typeof spec.text !== "string" || typeof spec.fileName !== "string" || typeof spec.crsCode !== "string") {
      throw new ScriptRunError(`${fn} needs { text, fileName, crsCode }: the file's text, its name and its EPSG code.`);
    }
    const levelId = spec.keepOnLevel !== undefined ? levelOf(ctx, spec.keepOnLevel) : undefined;
    const toleranceMm = spec.tolerance !== undefined ? lengthMm(spec.tolerance, `${fn} tolerance`) : undefined;
    const model = onCompleteWorking(ctx, fn, (m) => m);
    let review: CivilCadastralParcel;
    try {
      review = await reviewParcelFile(model, spec, {
        ...(toleranceMm !== undefined ? { toleranceMm } : {}),
        ...(levelId !== undefined ? { levelId } : {}),
        zoneId: spec.zoneId ?? (levelId !== undefined ? ctx.id("parcel") : ""),
      });
    } catch (error) {
      if (error instanceof CadastralParcelRefusal) throw new ScriptRunError(`${fn}: ${error.message}`);
      throw error;
    }
    if (review.proposedZone) ctx.edit(review.proposedZone);
    return review;
  },

  /**
   * Read every parcel in one GeoJSON FeatureCollection, WKT GEOMETRYCOLLECTION, WKT MULTIPOLYGON or WKT file with one
   * POLYGON per line, in the saved site's projected CRS, for lot consolidation. Each parcel is placed through the site
   * frame and reported on its own: read, with corners, area and perimeter, or turned away with the reason (holes, a
   * self-crossing ring, not a polygon). Detects pairwise interior overlaps between read parcels (reporting indices,
   * labels and overlap area in m² and ft² without subtracting from parcel areas) and optionally compares against
   * existing `civil.parcel` zones via `compareZoneIds` or `compareExistingParcels` without overwriting them. A problem
   * with the whole file (size, format, CRS) refuses the run. At most 1 MiB, 200 parcels and 10,000 corners. With
   * `keepOnLevel` it proposes one `civil.parcel` zone per parcel, only when every parcel was read, saved only when the
   * person applies the run. A reference, not a survey. Async: await it.
   */
  async reviewCadastralParcels(ctx: ScriptContext, spec: CivilCadastralParcelsSpec): Promise<CivilCadastralParcels> {
    const fn = "civil.reviewCadastralParcels";
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptRunError(`${fn} needs a parcels options object.`);
    assertKnownOptions(spec, CADASTRAL_PARCELS_OPTIONS, fn);
    if (typeof spec.text !== "string" || typeof spec.fileName !== "string" || typeof spec.crsCode !== "string") {
      throw new ScriptRunError(`${fn} needs { text, fileName, crsCode }: the file's text, its name and its EPSG code.`);
    }
    if (spec.compareExistingParcels !== undefined && typeof spec.compareExistingParcels !== "boolean") {
      throw new ScriptRunError(`${fn}: compareExistingParcels must be true or false.`);
    }
    if (spec.compareZoneIds !== undefined && !Array.isArray(spec.compareZoneIds)) {
      throw new ScriptRunError(`${fn}: compareZoneIds must be a list of zone IDs.`);
    }
    const levelId = spec.keepOnLevel !== undefined ? levelOf(ctx, spec.keepOnLevel) : undefined;
    const toleranceMm = spec.tolerance !== undefined ? lengthMm(spec.tolerance, `${fn} tolerance`) : undefined;
    const model = onCompleteWorking(ctx, fn, (m) => m);
    let review: CivilCadastralParcels;
    try {
      review = await reviewParcelsFile(model, spec, {
        ...(toleranceMm !== undefined ? { toleranceMm } : {}),
        ...(levelId !== undefined ? { levelId } : {}),
        newZoneId: () => ctx.id("parcel"),
      });
    } catch (error) {
      if (error instanceof CadastralParcelRefusal) throw new ScriptRunError(`${fn}: ${error.message}`);
      throw error;
    }
    for (const parcel of review.parcels) if (parcel.proposedZone) ctx.edit(parcel.proposedZone);
    return review;
  },

  /**
   * Count the placed plants by key, species and size, with the plants and beds behind each count, and list what is
   * missing, doubled or different from `expected`. Changes nothing. Needs every part, zone and slab in the reads.
   */
  plantList(ctx: ScriptContext, spec: CivilPlantListSpec = {}): CivilPlantList {
    assertKnownOptions(spec, PLANT_LIST_OPTIONS, "civil.plantList");
    return ctx.read<CivilPlantList>("civil.plant_list", { ...(spec.beds ? { bedIds: spec.beds } : {}), ...(spec.expected ? { expected: spec.expected } : {}) });
  },

  /**
   * Fills one bed (a landscape bed zone, or a slab such as `groundcover`) with one plant, or a `mix` by weight, at a set spacing, on a
   * square or triangular pattern, clear of the bed's edge, its holes and any `exclusions`. By default it only
   * returns the places; `create: true` places them with `plant` and adds them to the plant schedule. Running it
   * again places nothing twice: a place with a plant closer than one spacing minus twice the scatter distance (zero by default) is reported as taken. `scatter` moves
   * each plant off the grid by a seed, the same way every time.
   */
  plantingLayout(ctx: ScriptContext, spec: CivilPlantingLayoutSpec): CivilPlantingLayout {
    return plantingLayout(ctx, spec, {
      typeId: (plant) => plantDefinition("civil.plantingLayout", plant).type,
      plantTypes: new Set(PLANT_SPECIES.map((s) => SITE_PART_TYPE[s])),
      plant: (plant, height) => placePlant(ctx, "civil.plantingLayout", plant, height),
    });
  },

  /**
   * Plants beside a path at a set spacing, on one side or both, standing on the level or on a surface such as the ground.
   * By default it only returns the places; `create: true` plants them. A place with no ground under it, in an exclusion,
   * or where a bend brings the path or the last plant too close, is reported and left empty. Run it again and nothing is
   * planted twice. If someone has moved one of its plants, or the path or ground has changed under them, it refuses.
   */
  plantingAlong(ctx: ScriptContext, spec: CivilPlantingAlongSpec): CivilPlantingAlong {
    return plantingAlong(ctx, spec, {
      typeId: (plant) => plantDefinition("civil.plantingAlong", plant).type,
      plantTypes: new Set(PLANT_SPECIES.map((s) => SITE_PART_TYPE[s])),
      plant: (plant, height) => placePlant(ctx, "civil.plantingAlong", plant, height),
    });
  },
  /** How much mulch beds take at the depth you give: plan area, less a slab's holes, times depth. Changes nothing. */
  mulch(ctx: ScriptContext, spec: CivilMulchSpec): CivilMulch {
    return mulchFor(ctx, spec);
  },

  /** Places a built-in amenity: a sling chaise lounge, a 9 ft market umbrella (`open: false` furls it), a 10 ft freestanding cabana, or a round fire pit inside a curved bench (open toward −Y; its fire glows). */
  amenity(ctx: ScriptContext, spec: CivilAmenitySpec): PlacedPart {
    const helper = "civil.amenity";
    assertKnownOptions(spec, AMENITY_OPTIONS, helper);
    const type = siteType(helper, "item", spec.item, ["chaise_lounge", "market_umbrella", "cabana", "fire_pit"]);
    if (spec.open !== undefined && spec.item !== "market_umbrella") throw new ScriptRunError(`${helper}: only a market umbrella opens and closes.`);
    return placeSitePart(ctx, type, spec, spec.open !== undefined ? { open: spec.open } : {});
  },

  /** Places a scale figure: a standing adult 1750 mm tall, or a seated one whose hips sit on an 18 in. (457 mm) seat (put it on a bench or chair). Both face −Y. */
  scaleFigure(ctx: ScriptContext, spec: CivilScaleFigureSpec): PlacedPart {
    const helper = "civil.scaleFigure";
    assertKnownOptions(spec, FIGURE_OPTIONS, helper);
    if (spec.pose !== "standing" && spec.pose !== "seated") throw new ScriptRunError(`${helper}: pose is "standing" or "seated", not "${String(spec.pose)}".`);
    return placeSitePart(ctx, SITE_PART_TYPE[`${spec.pose}_figure`], spec, {});
  },

  /**
   * Places a dusk light whose lens glows with an emissive material: an in-grade uplight at 2700K or 3000K,
   * a festoon of string lights (`span`, `hangHeight`, `sag`), or a surface-mount pool light on a pool wall (`onWall`,
   * `height` below the deck). Visual accents for renders, not photometric luminaires.
   */
  siteLight(ctx: ScriptContext, spec: CivilSiteLightSpec): PlacedPart {
    const helper = "civil.siteLight";
    assertKnownOptions(spec, LIGHT_OPTIONS, helper);
    const type = siteType(helper, "item", spec.item, ["uplight_2700k", "uplight_3000k", "string_lights", "pool_light"]);
    if (spec.onWall !== undefined && spec.item !== "pool_light") throw new ScriptRunError(`${helper}: only a pool light mounts on a wall.`);
    const festoon = [spec.span, spec.hangHeight, spec.sag].some((v) => v !== undefined);
    if (festoon && spec.item !== "string_lights") throw new ScriptRunError(`${helper}: span, hangHeight and sag are for string lights.`);
    if (!spec.at && !spec.onWall) throw new ScriptRunError(`${helper} needs \`at\`${spec.item === "pool_light" ? " or `onWall`" : ""}.`);
    return placeSitePart(ctx, type, spec, sizeValues(helper, [["span", spec.span, "span"], ["hang_height", spec.hangHeight, "hangHeight"], ["sag", spec.sag, "sag"]]));
  },

  /**
   * A groundcover planting as an area fill: a site surface (`civil.site_surface`) of `civil.groundcover`,
   * `depth` thick (default 6 in.) and sitting on the level unless `top` says otherwise. Plans hatch it; 3D
   * draws it as low foliage. Returns its id.
   */
  groundcover(ctx: ScriptContext, spec: CivilGroundcoverSpec): string {
    const helper = "civil.groundcover";
    assertKnownOptions(spec, GROUNDCOVER_OPTIONS, helper);
    if (!Array.isArray(spec.points) || spec.points.length < 3) throw new ScriptRunError(`${helper} needs an outline of at least 3 points.`);
    const depth = spec.depth ?? measure("length", 6, "in");
    if (lengthMm(depth, `${helper} depth`) <= 0) throw new ScriptRunError(`${helper}: depth must be more than zero.`);
    const mark = spec.mark ?? (spec.species ? `GC · ${spec.species}` : "GROUNDCOVER");
    return building.floor(ctx, {
      level: spec.level ?? "Level 1",
      points: spec.points,
      ...(spec.holes ? { holes: spec.holes } : {}),
      classId: "civil.site_surface",
      material: "civil.groundcover",
      thickness: depth,
      baseOffset: spec.top ?? depth,
      mark,
      ...(spec.id ? { id: spec.id } : {}),
    });
  },

  /** Reads combined live commercial site compliance (zoning/FAR/open-space/parking/ADA/ITE trips, phased E&SC, landscaping) via `civil.site_compliance`. */
  siteCompliance(ctx: ScriptContext, options: CivilSiteComplianceSpec = {}): unknown {
    return ctx.read("civil.site_compliance", options);
  },

  /** Lists/filters available versioned parametric civil standard details (pavement, curb & gutter, sidewalk, dumpster pad, bollard, ADA sign, hydrant/valve box, utility trench, cleanout, E&SC silt fence / construction entrance / inlet protection). Pure read. */
  standardDetails(spec?: CivilStandardDetailsFilter): readonly CivilStandardDetailSummary[] {
    return standardDetails(spec);
  },

  /** Places a parameterized, vector-clean civil standard detail onto a sheet at top-left paper position `at`, creating a linked civil detail view and viewport. */
  placeStandardDetail(
    ctx: ScriptContext,
    sheet: string,
    at: CivilSheetPoint,
    detailId: string,
    options?: CivilPlaceStandardDetailOptions,
  ): CivilPlacedStandardDetail {
    return placeStandardDetail(ctx, sheet, at, detailId, options);
  },

  /** Lists/filters structured civil narrative & specification table templates (general construction notes, utility notes, E&SC sequence, seeding schedule, certification/approval block). Pure read. */
  standardNarratives(spec?: CivilStandardNarrativesFilter): readonly CivilStandardNarrativeSummary[] {
    return standardNarratives(spec);
  },

  /** Places a structured civil narrative or specification table block onto a sheet at top-left paper position `at`, binding live site model quantities (disturbed area, pipe lengths, silt fence, etc.) or `"not modeled"` when absent. */
  placeNarrativeBlock(
    ctx: ScriptContext,
    sheet: string,
    at: CivilSheetPoint,
    narrativeId: string,
    options?: CivilPlaceNarrativeBlockOptions,
  ): CivilPlacedNarrativeBlock {
    return placeNarrativeBlock(ctx, sheet, at, narrativeId, options);
  },

  /** Runs USACE EM 1110-2-2504 / USS Steel Sheet Piling Design Manual cantilever or anchored (free-earth support) sheet pile wall embedment, bending moment, tieback force, section modulus, and hydraulic piping calculation (`civil.sheet_pile_wall`). Read-only. */
  sheetPileWall(ctx: ScriptContext, spec: CivilSheetPileWallSpec): RunResult {
    return sheetPileWall(ctx, spec);
  },

  /** Builds a live USACE EM 1110-2-2504 sheet pile wall calculation sheet block payload (`{ template: "civil.sheet_pile_wall", options }`) for `documents.placeCalcBlock`. */
  sheetPileWallBlock(spec: CivilSheetPileWallBlockSpec): CivilSheetPileWallBlock {
    return sheetPileWallBlock(spec);
  },

  /**
   * Sizes or checks a stormwater bioretention cell, rain garden, or infiltration basin
   * per CWP / Maryland & Virginia Stormwater Manuals (Simple Method WQv) and FHWA HEC-22
   * (Modified Darcy filtration, native subsoil draindown, perforated underdrain Manning
   * capacity, emergency overflow weir, and seasonal high groundwater separation). Read-only.
   */
  bioretentionBasin(ctx: ScriptContext, spec: CivilBioretentionBasinSpec): CivilBioretentionBasinCheckResult {
    return bioretentionBasin(ctx, spec);
  },

  /**
   * Validates stormwater bioretention / infiltration basin inputs and builds flat live
   * sheet block options (`template: "civil.bioretention_basin"`) ready for
   * `documents.placeCalcBlock`.
   */
  bioretentionBasinBlock(spec: CivilBioretentionBasinBlockSpec): CivilBioretentionBasinBlockResult {
    return bioretentionBasinBlock(spec);
  },

  /**
   * Computes AASHTO 1993 flexible (HMA) or rigid (JPCP) pavement thickness design
   * (`civil.aashto_pavement_design`): cumulative design 18-kip ESALs (direct or compound
   * traffic growth), reliability normal deviate ZR, required structural number SN_req with
   * layered SN / base-subbase protection / Table 3.1 minimum thickness checks (flexible),
   * or required PCC slab thickness D_req with ESAL capacity, JPCP joint spacing, and dowel
   * bar guidance (rigid). Read-only.
   */
  aashtoPavementDesign(ctx: ScriptContext, spec: CivilAashtoPavementSpec): CivilAashtoPavementResult {
    return aashtoPavementDesign(ctx, spec);
  },

  /**
   * Builds a live `civil.aashto_pavement_design` calculation sheet block spec (`{ template, options }`)
   * ready for `documents.placeCalcBlock(ctx, sheet, block.template, at, { options: block.options })`.
   */
  aashtoPavementDesignBlock(spec: CivilAashtoPavementSpec): CivilAashtoPavementBlockResult {
    return aashtoPavementDesignBlock(spec);
  },
  ...liftStation,
  ...roadwaySightDistanceKit,
  ...slopeStabilityKit,
  /**
   * FHWA GEC-10 (Drilled Shafts) / FHWA GEC-12 (Driven Piles) & AASHTO LRFD
   * §10.7–10.8 axial compression, uplift, negative skin friction (downdrag),
   * and pile group capacity across 1–10 soil or rock strata. Edits nothing.
   * Needs `civil.deep_foundation_pile` in `reads.calc`.
   */
  deepFoundationPile(ctx: ScriptContext, spec: CivilDeepFoundationPileSpec): RunResult {
    return deepFoundationPile(ctx, spec);
  },

  /**
   * Live FHWA GEC-10/12 deep foundation axial capacity calculation sheet block
   * (`civil.deep_foundation_pile`) ready to hand to `documents.placeCalcBlock`.
   */
  deepFoundationPileBlock(spec: CivilDeepFoundationPileBlockSpec): CivilDeepFoundationPileBlock {
    return deepFoundationPileBlock(spec);
  },

  /**
   * USBR Design of Small Dams / FHWA HDS-4 / HEC-22 hydraulic weir, orifice,
   * and multi-stage outlet spillway rating curve and freeboard check. Edits
   * nothing. Needs `civil.weir_orifice_spillway` in `reads.calc`.
   */
  weirOrificeSpillway(ctx: ScriptContext, spec: CivilWeirOrificeSpillwaySpec): RunResult {
    return weirOrificeSpillway(ctx, spec);
  },

  /**
   * Live USBR / FHWA HDS-4 hydraulic weir, orifice, and outlet spillway rating
   * curve calculation sheet block (`civil.weir_orifice_spillway`) ready for
   * `documents.placeCalcBlock`.
   */
  weirOrificeSpillwayBlock(spec: CivilWeirOrificeSpillwayBlockSpec): CivilWeirOrificeSpillwayBlock {
    return weirOrificeSpillwayBlock(spec);
  },

  /** Evaluates Terzaghi 1D primary consolidation settlement (NC / OC elastic / OC yielding), Boussinesq or 2:1 stress distribution, Skempton-Bjerrum mu correction, exact time-rate (Tv, U, t50, t90), secondary compression creep, and preload/surcharge status per USACE EM 1110-1-1904 & FHWA GEC-5 via `civil.soil_consolidation`. Read-only. */
  soilConsolidation(ctx: ScriptContext, spec: CivilSoilConsolidationSpec): CivilSoilConsolidationResult {
    return soilConsolidation(ctx, spec);
  },

  /** Evaluates `civil.soil_consolidation` and places a live calculation sheet block on `spec.sheet` at `spec.at`, returning the block id, encoded options, and computed consolidation result. */
  soilConsolidationBlock(ctx: ScriptContext, spec: CivilSoilConsolidationBlockSpec): CivilSoilConsolidationBlockResult {
    return soilConsolidationBlock(ctx, spec);
  },

  /** Runs Ten States Standards Ch. 30 & ASCE MOP 60 / WEF FD-5 sanitary gravity sewer sizing, Harmon peaking, exact circular partial-flow Manning hydraulics, self-cleansing velocity, boundary tractive force, minimum slope, cover, and drop manhole check (`civil.gravity_sewer`). Read-only. */
  gravitySewer(ctx: ScriptContext, spec: CivilGravitySewerSpec): RunResult {
    return gravitySewer(ctx, spec);
  },

  /** Builds a live Ten States / ASCE MOP 60 sanitary gravity sewer sizing calculation sheet block payload (`{ template: "civil.gravity_sewer", options }`) for `documents.placeCalcBlock`. */
  gravitySewerBlock(spec: CivilGravitySewerBlockSpec): CivilGravitySewerBlock {
    return gravitySewerBlock(spec);
  },
};
