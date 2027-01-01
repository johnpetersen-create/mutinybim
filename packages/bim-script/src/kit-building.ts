import { moistAirInputKJPerKg } from "./moist-air-input";
import { SECTIONAL_TRACK, SWEEP_WALL_BINDING_KEY, encodeSweepWallBinding, sweepWallFrame, type SweepWallBinding, sectionalDoorCommands, sprinkleredDecision, type SprinkleredSpec } from "@permitzip/bim-pack-architecture";
import { readSprinklered } from "./sprinklered";
/** A roof of several pitches for building.roof. Rises are per unit run (12 in 12 is 1); lengths are in plan. */
export type RoofShapeSpec =
  | { readonly form: "gambrel"; readonly directionDeg: number; readonly lowerRise: number; readonly upperRise: number; readonly breakIn: Measure }
  | { readonly form: "mansard"; readonly lowerRise: number; readonly upperRise: number; readonly breakIn: Measure }
  | { readonly form: "dutch_hip"; readonly directionDeg: number; readonly rise: number; readonly gabletIn: Measure }
  | { readonly form: "hip"; readonly rises: readonly (number | null)[] }
  | { readonly form: "arched"; readonly directionDeg: number; readonly height: Measure; readonly segments: number };
const roofShapeOf = (s: RoofShapeSpec): RoofShape =>
  s.form === "gambrel" ? { form: s.form, directionDeg: s.directionDeg, lowerRise: s.lowerRise, upperRise: s.upperRise, breakMm: mm(s.breakIn, "The break") }
    : s.form === "mansard" ? { form: s.form, lowerRise: s.lowerRise, upperRise: s.upperRise, breakMm: mm(s.breakIn, "The break") }
      : s.form === "dutch_hip" ? { form: s.form, directionDeg: s.directionDeg, rise: s.rise, gabletMm: mm(s.gabletIn, "The gablet") }
        : s.form === "arched" ? { form: s.form, directionDeg: s.directionDeg, riseMm: mm(s.height, "The arch's height"), segments: s.segments } : s;
export type { SprinklerEvidenceState, SprinkleredReport, SprinkleredSpec } from "@permitzip/bim-pack-architecture";
import {
  STAIR_TREAD_KEY, STAIR_TREAD_FROM_RUN_KEY, asRoof, roofShapeZones, type RoofShape, roofHolesCommand, encodeRailingPath, encodeSweepPoints,
  INSULATION_THICKNESS, TRIM_PROFILE_SHAPES, trimProfileSection, type TrimProfileShape, RAFTER_INSULATION_KIND, RAILING_PATH_KEY, RAILING_PATH_MAX_POINTS,
  railingPathClosed, railingPathForDrawing, railingPlacementEnd, SWEEP_SECTION_MAX_LENGTH,
  detectRafterInsulationBays,
  type DetectedRafterBay, type ExcludedRafterNote, type RafterBayBoundary, type RafterBayBoundarySource, type RafterBayPlacementInput,
  type RafterBayPlanPoint, type RafterBayReviewCode, type RafterBayReviewReason, type RafterBayStatus, type RafterInsulationBaysPreview,
} from "@permitzip/bim-pack-architecture";
export type {
  DetectedRafterBay, ExcludedRafterNote, RafterBayBoundary, RafterBayBoundarySource, RafterBayPlacementInput,
  RafterBayPlanPoint, RafterBayReviewCode, RafterBayReviewReason, RafterBayStatus, RafterInsulationBaysPreview,
};
import type { Point3Spec } from "./kit-documents";
import { measurePoints, isReadonlyArray, componentBaseMm, outlineCcw, readSlabEdgeThickenings, PARAM_TEXT_DEFAULT_MAX, SWEEP_PATH_MAX_POINTS, SWEEP_SECTION_MAX_CORNERS, signedPolygonArea, memberSectionOutline, elementPlacementOf, isBuildingStoryLevel, measuredPlanRings, polygonAreaAndCentroid, roundBore, storedComponentHeightMm, toBinding, withLineBase, withLineTop, type LineBase, type LinePlacement, type LineTop, withMovedLineEnd, distanceToOutline, pointInOutline, segmentSpansInOutline, type SimilarDetails, type SimilarSpaces } from "@permitzip/bim-kernel";
import { storeyWallFacePartCopy } from "./storey-wall-face-part-copy";
import { buttFooting as buttFootingImpl, unbuttFooting as unbuttFootingImpl, type ButtFootingResult, type ButtFootingSpec, type UnbuttFootingResult, type UnbuttFootingSpec } from "./kit-footing-butt";
import { assignFoundationType as assignFoundationTypeImpl, duplicateFoundationType as duplicateFoundationTypeImpl, foundationType as foundationTypeImpl, previewFoundationTypes as previewFoundationTypesImpl, renameFoundationType as renameFoundationTypeImpl, type FoundationTypeSpec } from "./kit-foundation-types";
import { placeWoodTrusses as placeWoodTrussesImpl, setWoodTrussData as setWoodTrussDataImpl, steelTruss as steelTrussImpl, type SteelTrussSpec, woodTruss as woodTrussImpl, woodTrussData as woodTrussDataImpl, type PlaceWoodTrussesSpec, type WoodTrussInfo, type WoodTrussRecord, type WoodTrussSpec } from "./kit-wood-truss";
import type { WoodTrussData } from "@permitzip/bim-pack-structural";
import { lookInside as lookInsideImpl, type LookInsideResult, type LookInsideSpec } from "./kit-look-inside";
import { changeHollowMetalWall, hollowMetalFrameWalls as hollowMetalFrameWallsImpl, hollowMetalFrameInputs as hollowMetalFrameInputsImpl, hollowMetalFrame as hollowMetalFrameImpl, type HollowMetalFrameInfo, type HollowMetalFrameSpec, type HollowMetalWallFrameInfo } from "./kit-hollow-metal";
import { removeWallRecess as removeWallRecessImpl, wallRecess as wallRecessImpl, wallRecesses as wallRecessesImpl, type WallRecessesRead, type WallRecessSpec } from "./kit-wall-recess";
export type { WallRecessesRead, WallRecessSpec } from "./kit-wall-recess";
import {
  applyMemberJoint as applyMemberJointImpl,
  memberJoint as memberJointImpl,
  previewMemberJoint as previewMemberJointImpl,
  setColumnHeadCut as setColumnHeadCutImpl,
  verifyMemberJoint as verifyMemberJointImpl,
} from "./kit-member-joint";
export type {
  ColumnHeadCutSpec,
  MemberJointContactSummary,
  MemberJointModelNotchSpec,
  MemberJointModelSpec,
  MemberJointNotchSpec,
  MemberJointPreview,
  MemberJointSpec,
  SetColumnHeadCutSpec,
  VerifyMemberJointOptions,
} from "./kit-member-joint";
import { alignWall as alignWallImpl, type AlignWallSpec, stemWall as stemWallImpl, stemWallRun as stemWallRunImpl, setWallSupport as setWallSupportImpl, wallSupport as wallSupportImpl, type SetWallSupportSpec, type StemWallRunSpec, type StemWallSpec } from "./kit-stem-walls";
import {
  compareScanProgress as compareScanProgressImpl,
  compareScanToModel as compareScanToModelImpl,
  fitHorizontalPlanes as fitHorizontalPlanesImpl,
  fitWallOpenings as fitWallOpeningsImpl,
  fitWalls as fitWallsImpl,
  scanDeviation as scanDeviationImpl,
  scanLinks as scanLinksImpl,
  scanSlice as scanSliceImpl,
  type CompareScanProgressReport,
  type CompareScanProgressSpec,
  type CompareScanToModelReport,
  type CompareScanToModelSpec,
  type FitHorizontalPlanesSpec,
  type FitWallOpeningsSpec,
  type FitWallsSpec,
  type HorizontalPlaneCandidate,
  type ScanDeviationReport,
  type ScanDeviationSpec,
  type ScanLinkRead,
  type ScanSlice,
  type WallCandidate,
  type WallOpeningsReport,
} from "./kit-scan";
import { joinFootings as joinFootingsImpl, type JoinFootingsResult, type JoinFootingsSpec } from "./kit-footing-join";
import { footingStep as footingStepImpl, type FootingStepResult, type FootingStepSpec } from "./kit-footing-step";
import { drawCountertop, reportCountertops, type CountertopReportSpec, type CountertopSpec } from "./kit-countertop";
import { classificationOf, type ClassificationRead } from "./kit-classification";
import type { CountertopReport } from "@permitzip/bim-pack-architecture";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { refuseExtraUnit, refuseLabel } from "./length-option";
import {
  activeClassRegistry,
  classSolidsOf,
  type OpenMotion,
  BOUNDING_ELEMENT_POINT,
  quantityValues,
  ELEMENT_BOUNDARY_CONDITION_KEY,
  unpairedFloorCategory,
  ELEMENT_TYPES_FEATURE,
  ELEMENTS_CREATE_LONG_VALUES_FEATURE,
  ELEMENTS_CREATE_POLYLINE_FEATURE,
  GRIDS_ARC_FEATURE,
  HOST_VOID_POINT,
  slabCutKinds,
  LOCKABLE_CATEGORIES,
  MATERIAL_ID_KEY,
  MATERIAL_LAYER_SET_KEY,
  OPENING_CUT_KEYS,
  OPENING_COMBINE_KEY,
  OPENING_PAST_TOP_KEY,
  OPENING_SHAPE_KEY,
  OPENING_SILL_KEY,
  hollowRectangleSection,
  hostLineOf,
  hostVoidsOf,
  openingCutOf,
  openingBottomOffsetMm,
  openingRunsPastTop,
  openingSillMm,
  sillFromLevel,
  PARTS_PACK_VALUES_FEATURE,
  SPACES_PARAMETER_RATES_FEATURE,
  TILE_2FT_MM,
  TILE_4FT_MM,
  addTotals,
  allMaterials,
  asElementId,
  assemblyMissingLayerWords,
  assemblyThermalSummary,
  readMaterialLayerSet,
  bagFromTotals,
  builtinPartType,
  canonicalJson,
  builtinPartTypes,
  supersededBuiltinPartTypes,
  ceilingGrid,
  ceilingGridCellCenter,
  assetDatumCommands,
  compareAssetBases,
  generateAssetBasis,
  connectionTypeOf,
  elementTypeSize,
  elementTypeValue,
  elementValueSource,
  elementsOfKind,
  occupancyOf,
  executeCommand,
  extractModelAnalyticalBoundaries,
  openingFaceElevations,
  unfilledExteriorOpenings,
  extractSpaceAnalyticalBoundaries,
  floorAreaBudgetProblem,
  floorRoomCoverage,
  nativeLevelCoverage,
  type NativeLevelCoverage,
  type NativeLevelCoverageRequest,
  isCoreElement,
  isLockableCategory,
  fineLengthText,
  lengthText,
  loadPointQuantities,
  loadTemplates as readLoadTemplates,
  loadValueOf,
  isStudSpaceLayer,
  layerSetIn,
  layerSetOf,
  layerFitOf,
  MATERIAL_EXTERIOR_SIDE_KEY,
  materialIn,
  projectMaterials,
  modelSpaceLocator,
  nearestLockableCategory,
  wallFaceSearch,
  snapToLinkedWallFace,
  type LinkedWallSegment,
  organizationOf,
  isOrganized,
  laterPhaseWork,
  laterPhaseWorkWarning,
  phaseStatusAt,
  parseThermalTextValue,
  mountCarrier,
  partBaseMm,
  partOnPartFrame,
  partOnPartRef,
  planLevelSync,
  positionOnNewLevel,
  previewCreationPhase,
  previewDemolitionPhase,
  previewInstanceField,
  previewGroupAssignment,
  previewWallGapRepair,
  querySurfaceElevation,
  resolveLoadTemplate,
  reviewNativeSubsystem,
  reviewNativeSubsystemAssembly,
  type NativeSubsystemAssembly,
  type NativeSubsystemAssemblyReceipt,
  siteBarometricPressurePa,
  siteElevationMm,
  siteOf,
  siteCrsWouldChange,
  SITE_ID,
  sha256HexOf,
  starterConnectionType,
  standsOnRow,
  starterElementType,
  starterTypeRecord,
  surfacesAt,
  unitSystemOf,
  isWallEndSide,
  linkedWallFrame,
  withLinkedWallMount,
  wallFaceFrame,
  wallFaceSideToward,
  wallStationOf,
  type WallFaceSide,
  ZERO_TOTALS,
  type AnalyticalSurface,
  type AssemblyThermalSummary,
  type AssetDesignBasis,
  type Ceiling,
  type CeilingGrid,
  type BimElement,
  type Vec2,
  type Command,
  type FloorAreaBudgetInput,
  type FloorRoomCoverage,
  type FloorRoomCoverageMode,
  type GroupAssignmentReview,
  type PhaseFieldReview,
  type InstanceFieldReview,
  type FieldReviewValue,
  type LevelSyncPlan,
  type LoadAnchor,
  type LoadService,
  type LoadTemplateItem,
  type LockableCategory,
  type ModelState,
  type Opening,
  type PhaseStatus,
  type MaterialLayerSet,
  type NativeSubsystemReceipt,
  type NativeSubsystemRecipe,
  type ParsedThermalValue,
  type PartHost,
  type LinkedWallHost,
  type OccupantsBasis,
  type PinnedSpaceUse,
  type SpaceOccupancy,
  type QuantityBag,
  type SiteCrs,
  type SiteLinearUnit,
  type SurfaceSample,
  type ReflexVertex,
  type ShadingOmission,
  type SiteClimateRef,
  type SiteDesignCondition,
  type SiteLocation,
  type SpaceAnalyticalBoundaries,
  type SurfacesAtResult,
  type SyncStorey,
  type VerticalVoidLink,
  type UnitSystem,
  type Wall,
  type WallGapRepairPreview,
} from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import {
  DOOR_HANDING_KEY, DOOR_OPERATION_KEY, DOOR_POCKET_KEY, DOOR_SWING_KEY, POCKET_OPERATIONS, flipDoorOperation, resolveDoorSide,
  newCasedOpeningValues, GLAZED_LEAF_KEY, GLAZING_DIVIDERS_KEY,
  BOTTOM_RAIL_KEY, doorLeafSizeProblem, doorLeafSizes, encodeGlazingDividers, LEAF_SIZE_KEYS, leafDoorOf, leafSizeProblem, STILE_KEY,
  doorHandoverReview, type DoorHandoverRead, hasLeafSizes, isCurtainWall, curtainWallPanels, type CurtainWallPanels, type CurtainWallPanelsProblem, ratedOpenings, type RatedOpenings, type RatedOpeningsRow, roomFinishSchedule, type RoomFinishSchedule, mullionValues, readGlazingDividers, resolveDoorOperation, type GlazingDividers, type LeafSize, type LeafSizes, type MullionSettings,
} from "@permitzip/bim-pack-architecture";
import { STRUCT_STEM_WALL_CLASS, STRUCT_WALL_CLASS, WALL_FC_KEY, WALL_MARK_KEY, WALL_MATERIAL_ID, WALL_REINF_NOTES_KEY, type SupportStatus, hasKeySide, KEY_SIDE_KEY, KEY_SIDES, type KeySide, SLAB_TYPE_KEYS, METAL_DECK_CLASS, deckOf, DECK_STATEMENTS, deckSpanCommand, deckStatement, notDeckReason, type DeckStatement, N_PER_KIP, straightBarMat, type RebarMatSpec, FOOTING_OUTLINE_KEY, outlineChords, outlineCornersText, outlineProblem, BLOCKOUTS_KEY, blockoutsProblem, doubleTeeOfWidth, encodeBlockouts, isPrecastSection, memberSectionById, parseBlockouts, parseHssDesignation, precastSectionOf, SECTION_DEFINITION_KEY, sectionDefinitionText, sectionProblem, statedSectionNamed, STRUCTURAL_MATERIAL, type Blockout, type MemberSection, type PrecastSection, type WideFlangeDefinition } from "@permitzip/bim-pack-structural";
import { elementRatings } from "@permitzip/bim-kernel/rated-routes";
import { pinSpaceUse, pinnedUseForCommand } from "@permitzip/bim-calc";
import { resolveSurfaceThermalAssembly, type AssemblySurface } from "@permitzip/bim-pack-thermal";
import { emergencyModeOnEnable } from "@permitzip/bim-pack-electrical";
import { spaceUseCatalog, spaceUseRateTargets } from "@permitzip/bim-library";
import { convert, isKind, measure, measureIn, qty, to as qtyIn, unitAllowed, type Measure, type UnitCode, type UnitFor } from "@permitzip/bim-units";
import { placeAssetMembers, regenerateAssetMembers, type AssetEnvelopeReferenceOnly, type AssetEnvelopeWallReferenceOnly } from "./asset-basis-placement";
import { ScriptRunError, type ScriptContext } from "./context";
import { setValueBasis, valueBasisResult } from "./kit-value-basis";
import { similarSpaces, type SimilarSpacesSpec } from "./kit-similar-spaces";
export type { SimilarSpacesSpec } from "./kit-similar-spaces";
import { similarDetails, type SimilarDetailsSpec } from "./kit-similar-details";
export type { SimilarDetailsSpec } from "./kit-similar-details";
import { chunkElementIds, editElementValues } from "./output";
import { glazingMaterialValue } from "./kit-material-spec";
import { reviewSpaceRegionEditCarry, spaceRegionEditBasis, type SpaceRegionEditBasis, type SpaceRegionEditCarry } from "./kit-space-edit-carry";
export type { SpaceRegionEditBasis, SpaceRegionEditCarry } from "./kit-space-edit-carry";
import { readCampusDisciplineHandoff } from "./kit-campus-disciplines";
import { copyToLevels } from "./kit-level-copy";
import { thermalShellFromLink } from "./kit-thermal-shell";
export type { ThermalShellDrop, ThermalShellFromLinkSpec, ThermalShellLinkedInput, ThermalShellOpening, ThermalShellOpeningInput, ThermalShellResult, ThermalShellSpace, ThermalShellSpaceInput, ThermalShellSummary, ThermalShellWall, ThermalShellWallInput } from "./kit-thermal-shell";
export type { CampusDisciplineHandoff, CampusDisciplineHandoffResult, CampusMemberCheck, CampusZoneCheck } from "./kit-campus-disciplines";
import { readCampusFootprints, scaffoldCampus } from "./kit-campus";
export type { CampusFootprint, CampusFootprintReview, CampusScaffold, CampusFootprintReviewResult, CampusScaffoldResult } from "./kit-campus";
import { existingLevel, levelOf } from "./levels";
import { passageBottleneckEvidence } from "./passage-evidence";
import { foundationAnchors } from "./kit-foundation-anchors";
import { massing } from "./kit-massing";
import { materialFlow } from "./kit-material-flow";
import { roofInterface } from "./kit-roof-interface";
import { foundationHandoff } from "./kit-foundation-handoff";
import { measurePathOfTravel, pathOfTravel, pathOfTravelInPhases } from "./kit-path-of-travel";
import { daylight } from "./kit-daylight";
import { roomConstraints } from "./kit-room-constraints";
import { checkLayout } from "./kit-room-layout";
import { proposeLayout } from "./kit-propose-layout";
import { furnitureList } from "./kit-furniture-list";
import { sunHours } from "./kit-sun-hours";
import { ffeFinishLegend, ffeSchedule, ffeValues } from "./kit-ffe";
import { roomProgramComparison, spaceAdjacency } from "./kit-room-program";
import { turningSpace } from "./kit-turning-space";
import { addSurveyBenchmark, compareBenchmarksTerrain, reviewSurveyControl } from "./kit-survey-control";
import { compareMaterialFlowAlternatives } from "./kit-material-flow-alternatives";
export type { CopyTargetSpec, CopyToLevelsResult, CopyToLevelsSpec, LevelCopyResult } from "./kit-level-copy";
export type { MaterialFlowAlternativesSpec, MaterialFlowAlternativesReview } from "./kit-material-flow-alternatives";
import { ScriptReadError, sliceHoldsAll, unreadLinksWords } from "./slice";
import { makeCompartment, reportCompartments, type CompartmentReportSpec, type CompartmentSpec } from "./kit-compartments";
import type { CompartmentReport } from "@permitzip/bim-pack-architecture";
import { readEgressRoutes, type EgressRoutesSpec } from "./kit-egress-routes";
import type { EgressReport } from "@permitzip/bim-pack-architecture";
import { readWetAreas, type WetAreasSpec } from "./kit-wet-areas";
import { readRatedCrossings, type RatedCrossingSpec } from "./kit-rated-crossings";
import { placeServicePenetration, readServicePenetrations, type ServicePenetrationPlaced, type ServicePenetrationSchedule, type ServicePenetrationScheduleSpec, type ServicePenetrationSpec } from "./kit-penetrations";
import type { RatedCrossingReport, WetAreaReport } from "@permitzip/bim-pack-architecture";
import { zoneCeilingAssembly, type ZoneCeilingAssemblyReport, type ZoneCeilingAssemblySpec } from "./zone-ceiling-assembly";
import { compareWallAlternatives, type WallAlternativesResult, type WallAlternativesSpec } from "./wall-alternatives";
import { previewSpaceDelete, type SpaceDeletePreview } from "./space-delete-preview";
export type { SpaceImpact } from "./space-impact";
export type { SpaceDeleteEffect, SpaceDeleteIdList, SpaceDeletePreview, SpaceDeleteReference, SpaceDeleteRelationship } from "./space-delete-preview";
import { previewSpaceRejoin, type SpaceRejoinReview, type SpaceRejoinSnapshot, type SpaceRejoinSpec } from "./space-rejoin-review";
import { hasSliceFeature, mayBeScriptContext, onCompleteWorking, onUneditedInput, onWorking, onWorkingIfAny, reportKeys, sliceOf, withWorkingEdits } from "./working";
import { units } from "./define";
import { partTypeRef } from "./part-type-ref";
import { readRoomAssembly, type RoomAssemblyReport, type RoomAssemblySpec } from "./room-assembly";
export type { RoomAssemblyFinish, RoomAssemblyLayer, RoomAssemblyLayers, RoomAssemblyOrigin, RoomAssemblyReport, RoomAssemblySpec, RoomAssemblySurface, RoomAssemblyUnavailable, RoomAssemblyValue } from "./room-assembly";
import { prepareHostedFinish, type HostedFinishSpec, type HostedFinishResult } from "./hosted-finish";
import { readHostReview, type HostReview, type HostReviewSpec } from "./kit-host-review";
export type { HostReview, HostReviewItem, HostReviewSpec, HostReviewStatus } from "./kit-host-review";
export type { HostedFinishReceipt, HostedFinishResult, HostedFinishSpec } from "./hosted-finish";
import { placeValueRefusal } from "./place-values";

export type { WallAlternativeBase, WallAlternativeCheck, WallAlternativeDraft, WallAlternativeEvidence, WallAlternativeRow, WallAlternativesResult, WallAlternativesSpec } from "./wall-alternatives";
export type { NativeSubsystemRecipe, NativeSubsystemReceipt } from "@permitzip/bim-kernel";
export type { CurtainWallPanels, DoorHandoverRead, DoorHandoverWall, GlazingDividers, RatedOpenings, RatedOpeningsRow, RoomFinish, RoomFinishRow, RoomFinishSchedule } from "@permitzip/bim-pack-architecture";

export type { PassageBottleneckEvidence, PassageBottleneckSpec, PassageSection, PassageSectionEvidence } from "./passage-evidence";

/**
 * `building` and `equipment`: the kit's helpers for the building and what
 * sits in it. Each builds one of the kernel's own commands and sends it
 * through `ctx.edit`, so the kernel (and the model's add-ons) decide it and
 * every refusal is the kernel's sentence. Kinds are the registry's ids
 * ("wall", "door", "slab"); nothing here names a trade.
 */

type CreateElements = Extract<Command, { type: "create_elements" }>;
type CreateHosted = Extract<Command, { type: "create_hosted" }>;
type CreateSpace = Extract<Command, { type: "create_space" }>;
type EditRoom = Extract<Command, { type: "edit_room" }>;
type EditSpace = Extract<Command, { type: "edit_space" }>;
type RedrawSpacesInRegion = Extract<Command, { type: "redraw_spaces_in_region" }>;
type CreateElement = Extract<Command, { type: "create_element" }>;
type PlacePart = Extract<Command, { type: "place_part" }>;
type SetPartType = Extract<Command, { type: "set_part_type" }>;
type CreateLevel = Extract<Command, { type: "create_level" }>;
type SpaceInWalls = Extract<Command, { type: "place_space_in_walls" }>;
type CreateCeiling = Extract<Command, { type: "create_ceiling" }>;
type ElementSize = NonNullable<CreateElements["size"]>;
type Values = NonNullable<CreateElements["values"]>;

/** A plan point, as lengths. */
export interface FloorOpeningSpec {
  readonly floor: string;
  /** The corners of an opening of any shape, in order. Give it alone, in place of a center and a size. */
  readonly points?: readonly PlanPoint[];
  readonly center?: PlanPoint;
  readonly diameter?: Measure;
  readonly width?: Measure;
  readonly depth?: Measure;
}
const FLOOR_CUT_KEYS = knownOptionKeys<FloorOpeningSpec>({ floor: true, points: true, center: true, diameter: true, width: true, depth: true });
/** `building.roofOpening`: the same cut, through a roof. */
export type RoofOpeningSpec = Omit<FloorOpeningSpec, "floor"> & { readonly roof: string };
const ROOF_CUT_KEYS = knownOptionKeys<RoofOpeningSpec>({ roof: true, points: true, center: true, diameter: true, width: true, depth: true });
/** `building.removeOpening`: the floor or roof, and a plan point in the opening to close. */
export interface RemoveOpeningSpec {
  readonly host: string;
  readonly at: PlanPoint;
}
const REMOVE_OPENING_KEYS = knownOptionKeys<RemoveOpeningSpec>({ host: true, at: true });

/** The plan ring of one opening through a floor or a roof, mm. */
function openingRing(spec: Omit<FloorOpeningSpec, "floor">): { x: number; y: number }[] {
  if (spec.points !== undefined) {
    if (spec.center !== undefined || spec.diameter !== undefined || spec.width !== undefined || spec.depth !== undefined) throw new Error("Give the opening's points alone, or a center with a diameter or a width and depth.");
    return spec.points.map((p, i) => planMm(p, `Opening corner ${i + 1}`));
  }
  if (spec.center === undefined) throw new Error("Give the opening's center and size, or its points.");
  const { x, y } = planMm(spec.center, "Opening center");
  const half = (value: Measure, label: string) => {
    const n = mm(value, label);
    if (!Number.isFinite(n) || n <= 0) throw new Error(label + " must be positive.");
    return n / 2;
  };
  if (spec.diameter !== undefined && spec.width === undefined && spec.depth === undefined) return roundBore({ x, y }, mm(spec.diameter, "Diameter"));
  if (spec.diameter !== undefined || spec.width === undefined || spec.depth === undefined) throw new Error("Specify diameter or both width and depth.");
  const a = half(spec.width, "Width"), b = half(spec.depth, "Depth");
  return [{ x: x-a, y: y-b }, { x: x+a, y: y-b }, { x: x+a, y: y+b }, { x: x-a, y: y+b }];
}

/** A floor slab's or a roof's openings, and the one command that gives it others. Its slope, thickness and id stay. */
function openingHost(el: BimElement): { readonly holes: readonly (readonly Vec2[])[]; withHoles(holes: readonly (readonly Vec2[])[]): Command } | null {
  const roof = asRoof(el);
  if (roof) return { holes: roof.holes ?? [], withHoles: (holes) => roofHolesCommand(roof, holes) };
  const placement = el.kind === "slab" && el.placement?.kind === "area" ? el.placement : null;
  if (!placement) return null;
  return { holes: placement.holes ?? [], withHoles: (holes) => ({ type: "set_element_placement", elementId: el.id, placement: { ...placement, outline: [...placement.outline], holes: holes.map((hole) => [...hole]) } }) };
}

/** The elements whose own opening in this host a plan point is in (a door in a wall, a skylight in a roof), by mark and id. */
function hostedOpeningsAt(elements: ModelState["elements"], host: BimElement, at: Vec2): string[] {
  const line = hostLineOf(host, elements);
  const [dx, dy] = line ? [line.end.x - line.start.x, line.end.y - line.start.y] : [0, 0];
  const run = Math.hypot(dx, dy);
  const along = line && ((at.x - line.start.x) * dx + (at.y - line.start.y) * dy) / run;
  // Beside the wall, not in it: a hosted opening is as deep as its host. 1 mm for whole-millimetre points.
  if (line && Math.abs((at.x - line.start.x) * dy - (at.y - line.start.y) * dx) / run > line.widthMm / 2 + 1) return [];
  return hostVoidsOf(elements, host.id).flatMap(({ elementId, profile }) => {
    const xs = profile.map((p) => p.x);
    // On a line host the profile runs along it and up, so a plan point says only how far along.
    if (along === null ? !pointInOutline(at, profile) : along < Math.min(...xs) || along > Math.max(...xs)) return [];
    const el = elements[elementId];
    const mark = el && "mark" in el && typeof el.mark === "string" ? el.mark.trim() : "";
    return [`${el?.kind === "opening" ? el.openingType : "element"} ${mark ? `${mark} (${elementId})` : elementId}`];
  });
}

/** Overall size and a point inside each opening where possible, at most ten. */
function openingList(holes: readonly (readonly Vec2[])[], intro: string): string {
  if (holes.length === 0) return "It has none.";
  const each = holes.slice(0, 10).map((hole) => {
    const xs = hole.map((p) => p.x), ys = hole.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].map(Math.round) as [number, number, number, number];
    const size = `${x1 - x0} x ${y1 - y0}`;
    const y = Math.round((y0 + y1) / 2), middle = Math.round((x0 + x1) / 2);
    // A second cut may sit in the notch of this one. Never suggest its point for closing this cut.
    const inside = (x: number) => pointInOutline({ x, y }, hole) && distanceToOutline({ x, y }, hole) > 1e-6;
    if (inside(middle)) return `${size} centered at (${middle}, ${y})`;
    const widest = segmentSpansInOutline(hole, { x: x0, y }, { x: x1, y })
      .sort(([a, b], [c, d]) => (d - c) - (b - a))[0];
    if (!widest) return size;
    const x = Math.round(x0 + (widest[0] + widest[1]) / 2);
    return inside(x) ? `${size} containing (${x}, ${y})` : size;
  });
  return `${intro} ${each.join("; ")}${holes.length > each.length ? `; and ${holes.length - each.length} more` : ""}, in mm.`;
}

/**
 * A slab's (or ceiling's, room's, any area element's) plan area, read with its
 * holes. A slab keeps its holes in `placement.holes`, not beside `outline`, so
 * summing `outline` alone counts every stairwell and shaft as floor.
 */
export interface PlanAreaRead {
  readonly elementId: string;
  readonly kind: string;
  /** Outline corners in plan, mm. */
  readonly outline: readonly { readonly x: number; readonly y: number }[];
  /** Each hole's corners in plan, mm (stairwells, shafts, floor openings). Empty when it has none. */
  readonly holes: readonly (readonly { readonly x: number; readonly y: number }[])[];
  /** The outline's area, holes and all. */
  readonly grossArea: Measure;
  /** The area the holes take out. */
  readonly holesArea: Measure;
  /** Net plan area. On a slope the surface area differs. */
  readonly netArea: Measure;
}

export interface PlanPoint {
  readonly x: Measure;
  readonly y: Measure;
}

/** `building.slabEdge`: a turned-down or thickened edge on a slab. */
export interface SlabEdgeSpec {
  /** Names it on the slab (letters, digits, `_ . -`, at most 40). Saying a name the slab already has changes that one. Default: a fresh id. */
  readonly id?: string;
  /** The first outline edge it follows, counted from 0 as the outline was drawn (edge i runs from outline point i to the next). Not needed when changing a thickening that exists. */
  readonly edge?: number;
  /** How many contiguous edges from `edge`; default 1. A run mitres at each corner it turns, convex or reflex. */
  readonly edges?: number;
  /** How far it reaches in from the slab's edge. */
  readonly width: Measure;
  /** How far it hangs below the slab's underside. */
  readonly depth: Measure;
  /** `rectangular` (default) or `tapered`: narrowing to `bottomWidth` at its bottom. */
  readonly profile?: "rectangular" | "tapered";
  readonly bottomWidth?: Measure;
}
const SLAB_EDGE_KEYS = knownOptionKeys<SlabEdgeSpec>({ id: true, edge: true, edges: true, width: true, depth: true, profile: true, bottomWidth: true });

/** `building.slabEdges`: one slab's outline edges and the turned-down edges on it. */
export interface SlabEdgesRead {
  readonly slabId: string;
  /** The outline's edges as stored: edge i runs from `from` to `to`. */
  readonly edges: readonly { readonly edge: number; readonly from: { readonly x: number; readonly y: number }; readonly to: { readonly x: number; readonly y: number }; readonly length: Measure }[];
  readonly thickenings: readonly {
    readonly id: string;
    readonly profile: "rectangular" | "tapered";
    readonly width: Measure;
    readonly depth: Measure;
    readonly bottomWidth?: Measure;
    /** `bound`: it draws and is measured. `unresolved`: its edge is gone from the outline. `invalid`: it no longer fits (too wide now, or it overlaps another). */
    readonly state: "bound" | "unresolved" | "invalid";
    readonly reason?: string;
    /** Outline edges it follows now, as stored (bound only). */
    readonly edges: readonly number[];
    /** Its concrete below the slab's underside (bound only; 0 otherwise). */
    readonly volume: Measure;
  }[];
  /** The slab's own volume: plan area (holes out) × thickness. Never includes a turned-down edge. */
  readonly slabVolume: Measure;
  /** The turned-down edges' concrete alone, a share of the element's `qto.volume` (`qto.volume_edge_thickening`). */
  readonly thickeningVolume: Measure;
  /** Slab plus turned-down edges, the element's `qto.volume`; the two never overlap, so nothing is counted twice. */
  readonly totalVolume: Measure;
}

export type { NativeLevelCoverageRequest, NativeLevelCoverageSelection, NativeLevelCoverage, NativeLevelCoverageRow } from "@permitzip/bim-kernel";
export interface SavedLevelCoverageSpec extends NativeLevelCoverageRequest {
  readonly expected?: { readonly modelId: string; readonly revision: number };
}
export type SavedLevelCoverage = NativeLevelCoverage & { readonly snapshot: { readonly modelId: string; readonly revision: number } };

function mm(m: Measure, what: string): number {
  if (m.kind !== "length") throw new Error(`${what} is a length; the value given is a ${m.kind}.`);
  refuseExtraUnit(m, what);
  return Math.round(measureIn(m, "mm") * 1000) / 1000;
}

/** A vertical snap plane defined by two points on one level. */
export interface ReferencePlaneSpec {
  readonly level: string;
  readonly from: PlanPoint;
  readonly to: PlanPoint;
  readonly name?: string;
  readonly id?: string;
}

/** The circular arc a ring grid line is drawn on: degrees counter-clockwise from east (+x). */
export interface GridArcSpec {
  readonly center: PlanPoint;
  readonly radius: Measure;
  /** Where it starts, and where a full ring's bubble sits. Default 0, due east. */
  readonly startDeg?: number;
  /** How far round it runs, from 1 to 360 either way (negative: clockwise). Default 360, a full circle. */
  readonly sweepDeg?: number;
}

/** One grid line: straight (`from`, `to`) or on an `arc`. */
export type GridSpec = {
  readonly level: string;
  /** Absent: the next of its series. Lines up the plan take numbers; lines across it, and arcs, take letters. */
  readonly label?: string;
  readonly id?: string;
} & ({ readonly from: PlanPoint; readonly to: PlanPoint; readonly arc?: undefined } | { readonly arc: GridArcSpec; readonly from?: undefined; readonly to?: undefined });

function ksi(m: Measure, what: string): number {
  if (m.kind !== "stress") throw new Error(`${what} is a stress; the value given is a ${m.kind}.`);
  const v = measureIn(m, "ksi");
  if (!(Number.isFinite(v) && v > 0)) throw new Error(`${what} must be a finite number greater than zero.`);
  return Math.round(v * 1000) / 1000;
}

function planMm(p: PlanPoint, what: string): { x: number; y: number } {
  return { x: mm(p.x, `${what} x`), y: mm(p.y, `${what} y`) };
}

/** Convert hole corners once at the script boundary. The kernel checks the rings. */
function planHoles(holes: readonly (readonly PlanPoint[])[] | undefined, label: string) {
  return holes === undefined ? {} : {
    holes: holes.map((ring, i) => ring.map((p, j) => planMm(p, `${label} ${i + 1} corner ${j + 1}`))),
  };
}

/**
 * A wide flange the catalogue has no row for, given with its own published dimensions wherever a kit function takes a
 * section name: `building.column`, `building.beam` and `building.setSection`. The member is drawn, tagged, scheduled,
 * weighed and exported from these numbers as it would be from a catalogue row.
 */
export interface WideFlangeSpec {
  /** Its designation as the drawing or table writes it. Not one the catalogue has: those are given by name alone. */
  readonly name: string;
  readonly depth: Measure;
  readonly flangeWidth: Measure;
  readonly webThickness: Measure;
  readonly flangeThickness: Measure;
  /** Published weight per length (`units.of("line_load", 40, "plf")`). A table in kg/m: multiply by 9.80665 for N/m. */
  readonly weight: Measure;
  /** Published area (`units.of("area", …, "in2")`). Without it the takeoff's steel volume is the drawn plates', without fillets. */
  readonly area?: Measure;
  /** Published strong-axis moment of inertia (`units.of("second_moment_of_area", …, "in4")`). Without it no deflection is worked out. */
  readonly ix?: Measure;
  /** Published strong-axis elastic section modulus (`units.of("section_modulus", …, "in3")`). */
  readonly sx?: Measure;
  /** Where the numbers were read: the handbook with its edition and page, or the drawing. */
  readonly source: string;
}

const WIDE_FLANGE_OPTIONS = knownOptionKeys<WideFlangeSpec>({
  name: true, depth: true, flangeWidth: true, webThickness: true, flangeThickness: true, weight: true, area: true, ix: true, sx: true, source: true,
});

/** A section given with its own dimensions, checked, and the text stored beside its name; refused in words. */
function ownWideFlange(ctx: ScriptContext, fn: string, spec: WideFlangeSpec): { readonly section: MemberSection; readonly definition: string } {
  assertKnownOptions(spec, WIDE_FLANGE_OPTIONS, `${fn} section`);
  if (typeof spec.name !== "string" || typeof spec.source !== "string") throw new ScriptRunError(`building.${fn}: a section given with its own dimensions needs its name and its source in words.`);
  const read = <K extends "length" | "line_load" | "area" | "second_moment_of_area" | "section_modulus">(key: keyof WideFlangeSpec, kind: K, unit: UnitFor<K>, example: string) => {
    const m = spec[key];
    if (m === undefined || typeof m === "string") throw new ScriptRunError(`building.${fn}: "${spec.name}" is missing its ${key}. Give the published value (${example}).`);
    if (m.kind !== kind) throw new ScriptRunError(`building.${fn}: "${spec.name}"'s ${key} is a ${kind.replace(/_/g, " ")} (${example}); the value given is a ${m.kind}.`);
    if (kind === "length") refuseExtraUnit(m, `building.${fn}: "${spec.name}"'s ${key}`);
    return qty(kind, measureIn(m, unit), unit);
  };
  const def: WideFlangeDefinition = {
    name: spec.name,
    depth: read("depth", "length", "mm", "units.in(…)"),
    flangeWidth: read("flangeWidth", "length", "mm", "units.in(…)"),
    webThickness: read("webThickness", "length", "mm", "units.in(…)"),
    flangeThickness: read("flangeThickness", "length", "mm", "units.in(…)"),
    weight: read("weight", "line_load", "N/m", 'units.of("line_load", …, "plf")'),
    ...(spec.area === undefined ? {} : { area: read("area", "area", "mm2", 'units.of("area", …, "in2")') }),
    ...(spec.ix === undefined ? {} : { ix: read("ix", "second_moment_of_area", "mm4", 'units.of("second_moment_of_area", …, "in4")') }),
    ...(spec.sx === undefined ? {} : { sx: read("sx", "section_modulus", "mm3", 'units.of("section_modulus", …, "in3")') }),
    source: spec.source,
  };
  const stored = sectionDefinitionText(def, onWorkingIfAny(ctx, unitSystemOf));
  if ("problem" in stored) throw new ScriptRunError(`building.${fn}: ${stored.problem}.`);
  const section = statedSectionNamed(spec.name, stored.text);
  if (!section) throw new ScriptRunError(`building.${fn}: "${spec.name}"'s dimensions can't be stored as a section.`);
  return { section, definition: stored.text };
}

/** The section a member's `section` gives: a catalogue row by name, or a wide flange with its own dimensions; refused in words that list the families when neither catalogue has the name. */
function memberSection(ctx: ScriptContext, section: string | WideFlangeSpec, member: "beam" | "column", spec: { readonly width?: Measure; readonly depth?: Measure; readonly outline?: unknown; readonly classId?: string; readonly values?: Readonly<Record<string, unknown>> }): { readonly section: MemberSection; readonly definition?: string } {
  if (spec.values?.[SECTION_DEFINITION_KEY] !== undefined) throw new ScriptRunError(`building.${member}: give a section's own dimensions as section, an object with its name, so they can be checked.`);
  if (typeof section === "object" && section !== null) {
    const own = ownWideFlange(ctx, member, section);
    if (spec.width !== undefined || spec.depth !== undefined || spec.outline !== undefined) throw new ScriptRunError(`building.${member}: ${own.section.id}'s own dimensions set its shape; leave width, depth and outline out.`);
    if (spec.classId !== undefined && spec.classId !== `struct.${member}_steel`) throw new ScriptRunError(`building.${member}: ${own.section.id} is a steel wide flange and needs class struct.${member}_steel.`);
    return own;
  }
  const problem = typeof section === "string" ? sectionProblem(section, member) : `the section must be a designation such as "W16X26" or "12DT30", or a wide flange with its own dimensions`;
  const found = problem === null ? memberSectionById(section) : null;
  if (!found) throw new ScriptRunError(`building.${member}: ${problem ?? `"${section}" isn't in the Structural catalogue.`}`);
  return { section: found };
}

/** The rectangle stored for a precast member, or a steel one given with its own dimensions: its overall section, for readers that only know width × depth. */
function sectionBox(given: { readonly section: MemberSection; readonly definition?: string } | null): { readonly width: Measure; readonly depth: Measure } | null {
  if (!given) return null;
  const sec = given.section;
  const width = isPrecastSection(sec) ? sec.width : given.definition !== undefined ? sec.flangeWidth : null;
  return width === null ? null : { width: measure("length", qtyIn(width, "mm"), "mm"), depth: measure("length", qtyIn(sec.depth, "mm"), "mm") };
}

/**
 * Avoid storing a second, contradictory section for readers of the member's
 * dimensions. A double tee's `width` is its flange width (cut down or cast
 * wider, the stems where they are): the sized tee is returned, or the width
 * is refused in words.
 */
function checkPrecastSize(ctx: ScriptContext, section: MemberSection | null, spec: { readonly width?: Measure; readonly depth?: Measure; readonly classId?: string }): PrecastSection | null {
  if (!isPrecastSection(section)) return null;
  const expected = `struct.${section.member}_precast`;
  if (spec.classId !== undefined && spec.classId !== expected) throw new ScriptRunError(`building.${section.member}: ${section.id} needs class ${expected}.`);
  let sized: PrecastSection = section;
  if (section.family === "double_tee" && spec.width !== undefined) {
    const tee = doubleTeeOfWidth(section, mm(spec.width, "Flange width"), onWorkingIfAny(ctx, unitSystemOf));
    if (typeof tee === "string") throw new ScriptRunError(`building.beam: ${tee}`);
    sized = tee;
  }
  for (const key of ["width", "depth"] as const) {
    const input = spec[key];
    if (input !== undefined && mm(input, key) !== mm(measure("length", qtyIn(sized[key], "mm"), "mm"), key)) {
      throw new ScriptRunError(`building.${section.member}: ${section.id} sets its own ${key}. Omit ${key} or use the catalogue dimension.`);
    }
  }
  return sized;
}

/**
 * A blockout in a precast beam: a rectangular cut down through its whole
 * section from one side face, `along` the member from its start to the
 * blockout's centre, `length` along it and `depth` in from that side's
 * outermost face (a double tee's flange edge). `side` is the member's left
 * or right looking from its start to its end.
 */
export interface BeamBlockout {
  readonly along: Measure;
  readonly side: "left" | "right";
  readonly length: Measure;
  readonly depth: Measure;
}

const BLOCKOUT_KEYS = new Set(["along", "side", "length", "depth"]);

/** Script blockouts as stored ones (mm), refusing a misspelt or missing key in words. */
function blockoutsMm(fn: string, list: readonly BeamBlockout[]): Blockout[] {
  if (!isReadonlyArray(list)) throw new ScriptRunError(`${fn}: give blockouts as a list of { along, side, length, depth }.`);
  return list.map((b, i) => {
    if (!b || typeof b !== "object") throw new ScriptRunError(`${fn}: blockout ${i + 1} must be { along, side, length, depth }.`);
    const unknown = Object.keys(b).filter((k) => !BLOCKOUT_KEYS.has(k));
    if (unknown.length > 0) throw new ScriptRunError(`${fn}: blockout ${i + 1} has no option ${unknown.map((k) => `"${k}"`).join(", ")}. Use along, side, length and depth.`);
    if (b.side !== "left" && b.side !== "right") throw new ScriptRunError(`${fn}: blockout ${i + 1}'s side must be "left" or "right" (looking from the beam's start to its end).`);
    for (const key of ["along", "length", "depth"] as const) if (b[key] === undefined) throw new ScriptRunError(`${fn}: blockout ${i + 1} needs ${key}.`);
    return { alongMm: mm(b.along, `Blockout ${i + 1} along`), side: b.side, lengthMm: mm(b.length, `Blockout ${i + 1} length`), depthMm: mm(b.depth, `Blockout ${i + 1} depth`) };
  });
}

/** The blockouts as stored text for a precast beam of section `sec` and plan length `lengthMm`, or a refusal in words. */
function encodedBlockouts(ctx: ScriptContext, fn: string, sec: PrecastSection | null, lengthMm: number, list: readonly BeamBlockout[], name: string): string {
  const mmList = blockoutsMm(fn, list);
  if (!sec || sec.member !== "beam") throw new ScriptRunError(`${fn}: only a precast beam takes blockouts. Give it a precast section such as "12DT34", "IT32/20" or "SP72/8".`);
  const problem = blockoutsProblem(sec, lengthMm, mmList, onWorkingIfAny(ctx, unitSystemOf), name);
  if (problem) throw new ScriptRunError(`${fn}: ${problem}`);
  return encodeBlockouts(mmList);
}

/** A precast beam by id with its section and plan length, or a refusal in words. */
function precastBeam(ctx: ScriptContext, fn: string, beamId: string) {
  const el = ctx.model.get(beamId);
  if (el.kind !== "beam" || el.classId !== "struct.beam_precast") throw new ScriptRunError(`${fn}: ${beamId} isn't a precast beam (class struct.beam_precast).`);
  if (memberSectionOutline(el)) throw new ScriptRunError(`${fn}: ${beamId} has its own section outline. Only a catalogue precast beam takes blockouts.`);
  const sec = onWorking(ctx, fn, ({ elements }) => precastSectionOf(elements, el));
  const name = typeof el.values?.["mark"] === "string" && el.values["mark"].trim() ? el.values["mark"].trim() : beamId;
  return { el, sec, lengthMm: Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y), name };
}

/** A floor's slope as the kernel stores it (`rise` per unit run toward `directionDeg`), or an error in words. A zero pitch is a flat floor. */
function floorSlope(slope: { readonly directionDeg: number; readonly pitch: number }): { readonly directionDeg: number; readonly rise: number } | undefined {
  const { directionDeg, pitch } = slope;
  if (typeof directionDeg !== "number" || !Number.isFinite(directionDeg)) throw new Error("A floor slope needs directionDeg: the direction it rises toward, in degrees counter-clockwise from east (90 rises toward north).");
  if (typeof pitch !== "number" || !Number.isFinite(pitch)) throw new Error("A floor slope needs pitch: its rise over run (0.05 is a 5% ramp).");
  if (pitch < 0) throw new Error(`A floor slope's pitch is how much it rises toward directionDeg, so it can't be negative (${pitch}); turn the direction around (${(((directionDeg + 180) % 360) + 360) % 360}°) instead.`);
  if (pitch > 1) throw new Error(`A floor rising ${Math.round(pitch * 1000) / 10}% is steeper than 45° (pitch 1); a pitch is rise over run, so a 5% ramp is 0.05.`);
  return pitch === 0 ? undefined : { directionDeg, rise: pitch };
}

function sizeMm(size: { readonly thickness?: Measure; readonly height?: Measure; readonly width?: Measure; readonly depth?: Measure } | undefined): ElementSize | undefined {
  if (!size) return undefined;
  const out: { thicknessMm?: number; heightMm?: number; widthMm?: number; depthMm?: number } = {};
  if (size.thickness) out.thicknessMm = mm(size.thickness, "Thickness");
  if (size.height) out.heightMm = mm(size.height, "Height");
  if (size.width) out.widthMm = mm(size.width, "Width");
  if (size.depth) out.depthMm = mm(size.depth, "Depth");
  return Object.keys(out).length > 0 ? out : undefined;
}

/** A chain of elements the kernel drew: `<prefix>-1`, `<prefix>-2`, … one per leg. */
export interface ChainHandle {
  readonly prefix: string;
  /** The n-th element of the chain (from 1). */
  element(n: number): string;
  readonly command: CreateElements;
}

/** A surface a wall's top runs to, as a script says it. */
export type TopSurface = "structure above" | "ceiling" | "roof";

/**
 * Where a wall's top is: up to a level (and an offset above it, negative
 * below), or to a surface over it (the underside of the slab above, a
 * ceiling, a roof, sloped with it), optionally offset. Its height then
 * follows it.
 */
export type WallTop = { readonly level: string; readonly offset?: Measure } | TopSurface | { readonly to: TopSurface; readonly elementId?: string; readonly offset?: Measure };

/** Where a wall's base is: on its level raised by an offset, or on the top of the slab under it ("slab below"), optionally offset. */
export type WallBase = { readonly offset: Measure; /** The end's own offset, for a base that slopes along the wall (a dormer's cheek). `building.setWallBase` only. */ readonly endOffset?: Measure } | "slab below" | { readonly to: "slab below"; readonly offset?: Measure };

/** A reusable wall type. Its thickness applies when the wall has no size override. */
export interface WallTypeSpec {
  readonly id?: string;
  readonly name: string;
  readonly thickness?: Measure;
  readonly values?: Readonly<Record<string, string | number | boolean>>;
}

/** A shared roof assembly (`building.roofType`): its name, the thickness a roof of it is drawn at, and values its roofs inherit. */
export interface RoofTypeSpec {
  readonly id?: string;
  readonly name: string;
  readonly thickness?: Measure;
  readonly values?: Readonly<Record<string, string | number | boolean>>;
}

export interface ChainSpec {
  readonly level: string;
  readonly points: readonly PlanPoint[];
  /** Back to the first point (a closed outline: four walls of a room, a slab's edge). */
  readonly closed?: boolean;
  /** A type the model or the firm library has (its id); absent: the kind's default type. */
  readonly typeId?: string;
  readonly thickness?: Measure;
  /** A fixed height. Leave it out with `top` or `topLevel`. */
  readonly height?: Measure;
  /** Walls: where the top runs to (a level, the structure above, a ceiling, a roof). Absent: `topLevel`, else `height`. */
  readonly top?: WallTop;
  /** Walls: where the base stands. Absent: on `level`. */
  readonly base?: WallBase;
  /** The level the top runs up to (its id), the same as `top: { level }`: the height follows that level and the base level when either moves. Not with `height`. */
  readonly topLevel?: string;
  /** With `topLevel`: how far above (negative: below) that level the top stops. */
  readonly topOffset?: Measure;
  /** Optional registered material id (from `building.materials()`), stored as `values["material.id"]`. */
  readonly material?: string;
  /** A class the kind can take, such as `struct.wall` for a structural concrete wall; absent: recognized from the kind and values (an architectural wall). */
  readonly classId?: string;
  readonly values?: Values;
  /** Each wall in the run stores this label as its mark (`values.mark`) for tags and schedules. */
  readonly label?: string;
  /** Ids start with this: `<id>-1`, `<id>-2`…, each at most 200 characters whole, so leave room for the last `-<n>`; absent: a fresh id from the run's seed. */
  readonly id?: string;
}

const SURFACE_TO = { "structure above": "structure", ceiling: "ceiling", roof: "roof" } as const;
type SurfaceBindingFields = NonNullable<CreateElements["topSurface"]>;

const TOP_WORDS = `"structure above", "ceiling", "roof", { level, offset } or { to, elementId, offset }`;
const BASE_WORDS = `{ offset }, "slab below" or { to: "slab below", offset }`;
const TOP_LEVEL_KEYS = new Set(["level", "offset"]);
const TOP_SURFACE_KEYS = new Set(["to", "elementId", "offset"]);
const BASE_OFFSET_KEYS = new Set(["offset", "endOffset"]);
const BASE_SURFACE_KEYS = new Set(["to", "offset"]);

const said = (v: unknown): string => (typeof v === "string" ? `"${v}"` : JSON.stringify(v) ?? String(v));
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** An optional offset as mm; refused in words when it isn't a length. */
function offsetMmOf(given: unknown, what: string): number | undefined {
  if (given === undefined) return undefined;
  // Read once, so the length that is checked is the one that is used.
  const { kind, value } = isRecord(given) ? given : {};
  if (!isRecord(given) || typeof kind !== "string" || !isKind(kind) || typeof value !== "number") throw new ScriptRunError(`${what} is a length (units.in(-2), units.mm(150)); ${said(given)} isn't one.`);
  if (kind === "length") refuseLabel(given, what);
  return mm({ kind, value }, what);
}

function surfaceTo(given: unknown): SurfaceBindingFields["to"] | null {
  return typeof given === "string" && Object.hasOwn(SURFACE_TO, given) ? SURFACE_TO[given as TopSurface] : null;
}

function onlyKeys(spec: Record<string, unknown>, allowed: ReadonlySet<string>, what: string, words: string): void {
  const extra = Object.keys(spec).filter((k) => !allowed.has(k));
  if (extra.length > 0) throw new ScriptRunError(`${what} takes ${[...allowed].join(", ")}; ${extra.map((k) => `"${k}"`).join(", ")} isn't one of them. ${what} is ${words}.`);
}

/** A wall's top (`WallTop`) as the kernel's fields: a level and its offset, or a surface. Refused in words when it is neither. */
function topFields(ctx: ScriptContext, top: WallTop): { readonly topLevelId: string; readonly topOffsetMm?: number } | { readonly topSurface: SurfaceBindingFields } {
  if (typeof top === "string") {
    const to = surfaceTo(top);
    if (!to) throw new ScriptRunError(`A wall's top is ${TOP_WORDS}; ${said(top)} isn't one.`);
    return { topSurface: { to } };
  }
  if (!isRecord(top)) throw new ScriptRunError(`A wall's top is ${TOP_WORDS}; ${said(top)} isn't one.`);
  if ("level" in top) {
    onlyKeys(top, TOP_LEVEL_KEYS, "A top up to a level", TOP_WORDS);
    if (typeof top.level !== "string" || top.level.trim() === "") throw new ScriptRunError(`A top up to a level names the level (its id or its name); ${said(top.level)} isn't one.`);
    const offsetMm = offsetMmOf(top.offset, "A top offset");
    return { topLevelId: levelOf(ctx, top.level, "The top level"), ...(offsetMm !== undefined ? { topOffsetMm: offsetMm } : {}) };
  }
  if ("to" in top) {
    onlyKeys(top, TOP_SURFACE_KEYS, "A top on a surface", TOP_WORDS);
    const to = surfaceTo(top.to);
    if (!to) throw new ScriptRunError(`A wall's top runs to "structure above", "ceiling" or "roof"; ${said(top.to)} isn't one.`);
    if (top.elementId !== undefined && (typeof top.elementId !== "string" || top.elementId === "")) throw new ScriptRunError(`A top's elementId is the id of one slab, ceiling or roof; ${said(top.elementId)} isn't one.`);
    const offsetMm = offsetMmOf(top.offset, "A top offset");
    return { topSurface: { to, ...(top.elementId ? { elementId: top.elementId } : {}), ...(offsetMm !== undefined ? { offsetMm } : {}) } };
  }
  throw new ScriptRunError(`A wall's top is ${TOP_WORDS}; ${said(top)} isn't one.`);
}

/** A wall's base (`WallBase`) as the kernel's fields: an offset above its level, or the slab below. Refused in words when it is neither. */
function baseFields(base: WallBase): { readonly baseOffsetMm: number; readonly endOffsetMm?: number } | { readonly baseSurface: SurfaceBindingFields } {
  if (base === "slab below") return { baseSurface: { to: "floor" } };
  if (!isRecord(base)) throw new ScriptRunError(`A wall's base is ${BASE_WORDS}; ${said(base)} isn't one.`);
  if ("to" in base) {
    onlyKeys(base, BASE_SURFACE_KEYS, "A base on the slab below", BASE_WORDS);
    if (base.to !== "slab below") throw new ScriptRunError(`A wall's base stands on "slab below"; ${said(base.to)} isn't one. For a base above its level give { offset }.`);
    const offsetMm = offsetMmOf(base.offset, "A base offset");
    return { baseSurface: { to: "floor", ...(offsetMm !== undefined ? { offsetMm } : {}) } };
  }
  if ("offset" in base) {
    onlyKeys(base, BASE_OFFSET_KEYS, "A base above its level", BASE_WORDS);
    const offsetMm = offsetMmOf(base.offset, "A base offset");
    if (offsetMm === undefined) throw new ScriptRunError(`A base above its level gives its offset (units.mm(0) for on the level); none was given.`);
    const endOffsetMm = offsetMmOf(base.endOffset, "A base's end offset");
    return { baseOffsetMm: offsetMm, ...(endOffsetMm !== undefined ? { endOffsetMm } : {}) };
  }
  throw new ScriptRunError(`A wall's base is ${BASE_WORDS}; ${said(base)} isn't one.`);
}

/** A chain's top and base as the kernel's command fields. */
function boundsOf(ctx: ScriptContext, spec: ChainSpec): Pick<CreateElements, "topLevelId" | "topOffsetMm" | "topSurface" | "baseSurface" | "baseOffsetMm"> {
  const top = spec.top ?? (spec.topLevel ? { level: spec.topLevel, ...(spec.topOffset ? { offset: spec.topOffset } : {}) } : undefined);
  if (isRecord(spec.base) && "endOffset" in spec.base) throw new ScriptRunError("Draw the wall with a level base, then slope it with building.setWallBase(ctx, id, { offset, endOffset }).");
  return { ...(top !== undefined ? topFields(ctx, top) : {}), ...(spec.base !== undefined ? baseFields(spec.base) : {}) };
}

/**
 * Each named wall's line placement, read from the script's working model and
 * checked before anything is staged: an id that isn't there or isn't a wall,
 * and a wall that isn't a straight line on a level, are refused in words.
 */
function wallLines(ctx: ScriptContext, helper: string, wallIds: string | readonly string[]): readonly { readonly id: string; readonly line: LinePlacement }[] {
  const ids = [...new Set(typeof wallIds === "string" ? [wallIds] : [...wallIds])];
  if (ids.length === 0) throw new ScriptRunError(`${helper} needs at least one wall id.`);
  return onWorking(ctx, helper, (model) =>
    ids.map((id) => {
      if (typeof id !== "string" || id === "") throw new ScriptRunError(`${helper} takes wall ids; ${said(id)} isn't one.`);
      const el = model.elements[id];
      if (!el) throw new ScriptRunError(`"${id}" isn't in the script's model. Check the id, and include "wall" in reads.kinds.`);
      if (el.kind !== "wall") {
        const kind = el.kind.replace(/[._]/g, " ");
        throw new ScriptRunError(`"${id}" is ${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind}, not a wall; ${helper} changes walls only.`);
      }
      // Its placement as the flat fields have it (an older peer's move included), so nothing but the top or base changes.
      const view = elementPlacementOf(model.elements, el);
      if (view && view.placement.kind !== "line") throw new ScriptRunError(`"${id}" is drawn along a ${view.placement.kind === "path" ? "curved path" : view.placement.kind}, not a straight line; ${helper} changes straight walls only.`);
      if (!view?.levelKnown || view.placement.kind !== "line") throw new ScriptRunError(`"${id}" has no level the script can read to measure its top and base from. Bring levels into the script (reads.levels), or move the wall onto a level first.`);
      return { id, line: view.placement };
    }),
  );
}

function chain(ctx: ScriptContext, kind: string, spec: ChainSpec): ChainHandle {
  if (spec.topOffset && !spec.topLevel) throw new Error("A top offset needs the level the top runs up to; give topLevel too.");
  if (spec.top !== undefined && spec.topLevel !== undefined) throw new Error("Give a wall either top or topLevel, not both.");
  if ((spec.top !== undefined || spec.topLevel !== undefined) && spec.height !== undefined) throw new Error("Give a wall either a height or a top, not both.");
  const size = sizeMm({ thickness: spec.thickness, height: spec.height });
  const mergedValues = spec.material || spec.values ? { ...(spec.values ?? {}), ...(spec.material ? { [MATERIAL_ID_KEY]: spec.material } : {}) } : undefined;
  const command: CreateElements = {
    type: "create_elements",
    idPrefix: spec.id ?? ctx.id(kind),
    levelId: levelOf(ctx, spec.level),
    kind,
    points: spec.points.map((p, i) => planMm(p, `Point ${i + 1}`)),
    ...(spec.closed ? { closed: true } : {}),
    ...(spec.typeId ? { typeId: spec.typeId } : {}),
    ...(spec.classId ? { classId: spec.classId } : {}),
    ...(size ? { size } : {}),
    ...boundsOf(ctx, spec),
    ...(mergedValues ? { values: mergedValues } : {}),
    ...(spec.label ? { label: spec.label } : {}),
  };
  ctx.edit(command);
  return { prefix: command.idPrefix, element: (n) => `${command.idPrefix}-${n}`, command };
}

/** One wall from `from` to `to`, its top and base as `building.walls` takes them. */
export interface WallSpec extends Omit<ChainSpec, "points" | "closed"> {
  readonly from: PlanPoint;
  readonly to: PlanPoint;
}

/**
 * One structural concrete wall (`struct.wall`) or stem wall (`struct.stem_wall`) drawn by its two ends, the same wall as
 * `building.wall` with a structural class and the values the engineer types. Standing it on a footing is
 * `building.stemWall` (placed over the footing) or `building.setWallSupport` (records one afterward).
 */
export interface StructuralWallSpec extends Omit<WallSpec, "classId"> {
  /** `wall` (default): a structural concrete wall. `stem`: a concrete stem wall. */
  readonly kind?: "wall" | "stem";
  readonly mark?: string;
  /** The engineer's concrete strength, a stress such as units.of("stress", 4000, "psi"). Stored as given; nothing is checked against it. */
  readonly fc?: Measure;
  /** The engineer's own reinforcement note, as typed. Never filled in for you. */
  readonly reinforcementNotes?: string;
}

/** IFC4 door operation enums plus friendly lowercase aliases accepted by `building.door`. */
export type DoorOperation =
  | "SINGLE_SWING_LEFT"
  | "SINGLE_SWING_RIGHT"
  | "DOUBLE_DOOR_SINGLE_SWING"
  | "DOUBLE_SWING_LEFT"
  | "DOUBLE_SWING_RIGHT"
  | "DOUBLE_DOOR_DOUBLE_SWING"
  | "SLIDING_TO_LEFT"
  | "SLIDING_TO_RIGHT"
  | "DOUBLE_DOOR_SLIDING"
  | "FOLDING_TO_LEFT"
  | "FOLDING_TO_RIGHT"
  | "DOUBLE_DOOR_FOLDING"
  | "REVOLVING"
  | "ROLLINGUP"
  | "SWING_FIXED_LEFT"
  | "SWING_FIXED_RIGHT"
  | "USERDEFINED"
  | "NOTDEFINED"
  | "single_left"
  | "single_right"
  | "double"
  | "double_swing"
  | "double_acting_left"
  | "double_acting_right"
  | "double_acting_pair"
  | "sliding_left"
  | "sliding_right"
  | "sliding_double"
  | "folding_left"
  | "folding_right"
  | "folding_double"
  | "bifold_left"
  | "bifold_right"
  | "bifold_double"
  | "overhead"
  | "rolling"
  | "revolving"
  | "swing_fixed_left"
  | "swing_fixed_right";

export type DoorSwing = "inward" | "outward" | "INWARD" | "OUTWARD";
export type DoorHanding = "LH" | "RH" | "LHR" | "RHR";

/** IFC4 window partitioning enums plus friendly lowercase aliases accepted by `building.window`. */
export type WindowPartitioning =
  | "SINGLE_PANEL"
  | "DOUBLE_PANEL_VERTICAL"
  | "DOUBLE_PANEL_HORIZONTAL"
  | "TRIPLE_PANEL_VERTICAL"
  | "TRIPLE_PANEL_HORIZONTAL"
  | "TRIPLE_PANEL_BOTTOM"
  | "TRIPLE_PANEL_TOP"
  | "TRIPLE_PANEL_LEFT"
  | "TRIPLE_PANEL_RIGHT"
  | "USERDEFINED"
  | "NOTDEFINED"
  | "single"
  | "double_vertical"
  | "double_hung"
  | "double_horizontal"
  | "triple_vertical"
  | "triple_horizontal"
  | "triple_bottom"
  | "triple_top"
  | "triple_left"
  | "triple_right";

const DOOR_OPERATION_MAP: Readonly<Record<string, string>> = {
  SINGLE_SWING_LEFT: "SINGLE_SWING_LEFT",
  SINGLE_SWING_RIGHT: "SINGLE_SWING_RIGHT",
  DOUBLE_DOOR_SINGLE_SWING: "DOUBLE_DOOR_SINGLE_SWING",
  DOUBLE_SWING_LEFT: "DOUBLE_SWING_LEFT",
  DOUBLE_SWING_RIGHT: "DOUBLE_SWING_RIGHT",
  DOUBLE_DOOR_DOUBLE_SWING: "DOUBLE_DOOR_DOUBLE_SWING",
  SLIDING_TO_LEFT: "SLIDING_TO_LEFT",
  SLIDING_TO_RIGHT: "SLIDING_TO_RIGHT",
  DOUBLE_DOOR_SLIDING: "DOUBLE_DOOR_SLIDING",
  FOLDING_TO_LEFT: "FOLDING_TO_LEFT",
  FOLDING_TO_RIGHT: "FOLDING_TO_RIGHT",
  DOUBLE_DOOR_FOLDING: "DOUBLE_DOOR_FOLDING",
  REVOLVING: "REVOLVING",
  ROLLINGUP: "ROLLINGUP",
  SWING_FIXED_LEFT: "SWING_FIXED_LEFT",
  SWING_FIXED_RIGHT: "SWING_FIXED_RIGHT",
  USERDEFINED: "USERDEFINED",
  NOTDEFINED: "NOTDEFINED",
  single_left: "SINGLE_SWING_LEFT",
  single_right: "SINGLE_SWING_RIGHT",
  double: "DOUBLE_DOOR_SINGLE_SWING",
  double_swing: "DOUBLE_DOOR_SINGLE_SWING",
  double_acting_left: "DOUBLE_SWING_LEFT",
  double_acting_right: "DOUBLE_SWING_RIGHT",
  double_acting_pair: "DOUBLE_DOOR_DOUBLE_SWING",
  sliding_left: "SLIDING_TO_LEFT",
  sliding_right: "SLIDING_TO_RIGHT",
  sliding_double: "DOUBLE_DOOR_SLIDING",
  folding_left: "FOLDING_TO_LEFT",
  folding_right: "FOLDING_TO_RIGHT",
  folding_double: "DOUBLE_DOOR_FOLDING",
  bifold_left: "FOLDING_TO_LEFT",
  bifold_right: "FOLDING_TO_RIGHT",
  bifold_double: "DOUBLE_DOOR_FOLDING",
  overhead: "ROLLINGUP",
  rolling: "ROLLINGUP",
  revolving: "REVOLVING",
  swing_fixed_left: "SWING_FIXED_LEFT",
  swing_fixed_right: "SWING_FIXED_RIGHT",
};

const WINDOW_PARTITIONING_MAP: Readonly<Record<string, string>> = {
  SINGLE_PANEL: "SINGLE_PANEL",
  DOUBLE_PANEL_VERTICAL: "DOUBLE_PANEL_VERTICAL",
  DOUBLE_PANEL_HORIZONTAL: "DOUBLE_PANEL_HORIZONTAL",
  TRIPLE_PANEL_VERTICAL: "TRIPLE_PANEL_VERTICAL",
  TRIPLE_PANEL_HORIZONTAL: "TRIPLE_PANEL_HORIZONTAL",
  TRIPLE_PANEL_BOTTOM: "TRIPLE_PANEL_BOTTOM",
  TRIPLE_PANEL_TOP: "TRIPLE_PANEL_TOP",
  TRIPLE_PANEL_LEFT: "TRIPLE_PANEL_LEFT",
  TRIPLE_PANEL_RIGHT: "TRIPLE_PANEL_RIGHT",
  USERDEFINED: "USERDEFINED",
  NOTDEFINED: "NOTDEFINED",
  single: "SINGLE_PANEL",
  double_vertical: "DOUBLE_PANEL_VERTICAL",
  double_hung: "DOUBLE_PANEL_HORIZONTAL",
  double_horizontal: "DOUBLE_PANEL_HORIZONTAL",
  triple_vertical: "TRIPLE_PANEL_VERTICAL",
  triple_horizontal: "TRIPLE_PANEL_HORIZONTAL",
  triple_bottom: "TRIPLE_PANEL_BOTTOM",
  triple_top: "TRIPLE_PANEL_TOP",
  triple_left: "TRIPLE_PANEL_LEFT",
  triple_right: "TRIPLE_PANEL_RIGHT",
};

function normalizeDoorOperation(op: string): string {
  const mapped = DOOR_OPERATION_MAP[op] ?? DOOR_OPERATION_MAP[op.toUpperCase()] ?? DOOR_OPERATION_MAP[op.toLowerCase()];
  if (!mapped) throw new Error(`Unknown door operation "${op}". Use an IFC4 operation (e.g. SINGLE_SWING_LEFT, SINGLE_SWING_RIGHT, DOUBLE_DOOR_SINGLE_SWING, DOUBLE_SWING_LEFT, SLIDING_TO_LEFT, DOUBLE_DOOR_SLIDING, FOLDING_TO_LEFT, DOUBLE_DOOR_FOLDING, ROLLINGUP, REVOLVING, SWING_FIXED_LEFT) or alias (single_left, single_right, double, sliding_left, overhead, revolving).`);
  return mapped;
}

function normalizeWindowPartitioning(part: string): string {
  const mapped = WINDOW_PARTITIONING_MAP[part] ?? WINDOW_PARTITIONING_MAP[part.toUpperCase()] ?? WINDOW_PARTITIONING_MAP[part.toLowerCase()];
  if (!mapped) throw new Error(`Unknown window partitioning "${part}". Use SINGLE_PANEL, DOUBLE_PANEL_VERTICAL, DOUBLE_PANEL_HORIZONTAL, TRIPLE_PANEL_VERTICAL, etc. (or aliases single, double_vertical, double_hung, triple_vertical).`);
  return mapped;
}

export interface OpeningSpec {
  /** The wall it sits in. */
  readonly wall: string;
  /** Distance along the wall from its start to the opening's centre. */
  readonly along: Measure;
  readonly width?: Measure;
  readonly height?: Measure;
  /** How high its bottom sits above the base of its wall (a window's sill), or above the wall's level with `sillFrom: "level"`; refused where the opening would leave the wall. */
  readonly sill?: Measure;
  /**
   * What `sill` is measured from: `"wall_base"` (the default) or `"level"`. They differ on a wall that starts above or
   * below its level: 900 mm above the level is 1500 mm above a base 600 mm below it. The sill is stored from the base.
   */
  readonly sillFrom?: SillFrom;
  /** Which face it opens to: 1 or -1 (the wall's left or right, looking from its start). */
  readonly side?: 1 | -1;
  readonly typeId?: string;
  readonly mark?: string;
  /** Optional registered material id (from `building.materials()`), stored as `values["material.id"]`. */
  readonly material?: string;
  /** Optional frame depth across the host wall (`architecture.frame_depth`); defaults to host wall thickness. */
  readonly frameDepth?: Measure;
  /** Whether the opening is in the exterior envelope (`architecture.is_external`). */
  readonly external?: boolean;
  /**
   * How far the hole it cuts in the wall reaches past it on each side: toward the wall's start and end, below its
   * bottom and above its head (a frame or fitting gap around a leaf). The door or window keeps its own size; omit for
   * a hole its own size.
   */
  readonly hole?: OpeningHoleReach;
  readonly values?: Values;
  readonly id?: string;
}

/** What a sill is measured from: the base of its wall at the opening's centre, or the wall's level (heights of pipe and equipment are from the level too). */
export type SillFrom = "wall_base" | "level";

/** How far a hole reaches past the door or window in it, on each side. Each is 0 or more; an omitted side is 0. */
export interface OpeningHoleReach {
  readonly start?: Measure;
  readonly end?: Measure;
  readonly below?: Measure;
  readonly above?: Measure;
}

/** The hole a door, window or opening cuts, and how far it reaches past it, mm. */
export interface OpeningHole {
  /** Its reach past the opening on each side (0 where none is set). */
  readonly reach: { readonly start: number; readonly end: number; readonly below: number; readonly above: number };
  /** The opening's own size. */
  readonly width: number;
  readonly height: number;
  /** The hole: along the wall from its start, and above the wall's base. */
  readonly from: number;
  readonly to: number;
  readonly bottom: number;
  readonly top: number;
}

const HOLE_SIDES = ["start", "end", "below", "above"] as const;
const HOLE_OPTIONS = knownOptionKeys<OpeningHoleReach>({ start: true, end: true, below: true, above: true });

/** The values that give a hole this reach; a side not given is cleared when `clear` is set, else left out. */
function holeValues(ctx: ScriptContext, reach: OpeningHoleReach, clear = false): Record<string, number | null> {
  assertKnownOptions(reach, HOLE_OPTIONS, "hole");
  const out: Record<string, number | null> = {};
  for (const side of HOLE_SIDES) {
    const v = reach[side];
    if (v === undefined) {
      if (clear) out[OPENING_CUT_KEYS[side]] = null;
      continue;
    }
    const n = mm(v, `The hole's reach ${side === "start" ? "toward the wall's start" : side === "end" ? "toward the wall's end" : side}`);
    if (!(n >= 0)) throw new Error(`The hole's reach must be 0 or more on each side. The ${side} reach is ${fineLengthText(n, onWorkingIfAny(ctx, unitSystemOf))}.`);
    out[OPENING_CUT_KEYS[side]] = n > 0 ? n : null;
  }
  return out;
}

/** What a door and a window share: panes. */
interface GlazedSpec {
  /** Material of the glass (`values["material.glazing_id"]`), beside the frame's `material`: one of category `"glazing"`, such as `"architecture.clear_glazing"`, or the model's own. Omit: the type's, then the storefront's it stands in, else the usual glass. */
  readonly glazingMaterial?: string;
}

export interface DoorSpec extends OpeningSpec, GlazedSpec {
  /** A framed glass pane in a single swing leaf. Omit to use the door type, false for a solid leaf. */
  readonly glazedLeaf?: boolean;
  /** Opaque bars across a glazed leaf. Positions are fractions of the clear opening from the bottom and wall-start edges. */
  readonly glazingDividers?: GlazingDividers;
  /** Height of the rail under the glass of a glazed or sliding door. Left out: the door type's, else 120 mm. */
  readonly bottomRail?: Measure;
  /** Width of the uprights beside the glass of a glazed or sliding door, and height of the rail over it. Left out: the door type's, else 60 mm. */
  readonly stile?: Measure;
  /** Door operation type (IFC4 enum or alias, e.g. `"SINGLE_SWING_RIGHT"`, `"DOUBLE_DOOR_SINGLE_SWING"`, `"SLIDING_TO_LEFT"`, `"ROLLINGUP"`, `"REVOLVING"`, `"SWING_FIXED_LEFT"`, or `"double"`, `"overhead"`). */
  readonly operation?: DoorOperation;
  /** Convenience hinge side (`"left"` or `"right"`): picks `SINGLE_SWING_LEFT` / `SINGLE_SWING_RIGHT` when `operation` is omitted, or swaps left/right on a handed operation. */
  readonly hinge?: "left" | "right";
  /** Swing direction (`"inward"` → side `1` / wall left face, `"outward"` → side `-1` / wall right face); explicit `side` wins if both are given. */
  readonly swing?: DoorSwing;
  /** Standard US hardware handing (`"LH"`, `"RH"`, `"LHR"`, `"RHR"`): sets `architecture.door_handing` and defaults hinge + swing side when `operation` / `side` are omitted. */
  readonly handing?: DoorHanding;
  /** Optional fire-protection rating (e.g. `"20 min"`, `"45 min"`, `"90 min"`), stored as `arch.fire_rating`; a door schedule shows it as the `fire_rating` column. */
  readonly fireRating?: string;
  /** A pocket door: the leaf slides into the wall (`architecture.door_pocket`). Slides left unless `operation` or `hinge: "right"` says otherwise; only sliding operations take it. */
  readonly pocket?: boolean;
}

/** A storefront's mullions. Leave a setting out to keep it; null clears it, so the wall follows its type, then the usual frame. */
export interface MullionSpec {
  /** The widest a bay may be; the bays between openings are even. Not with `positions`: to replace a wall's own, give `positions: null` too. */
  readonly spacing?: Measure | null;
  /** The face width of every mullion, track and rail. */
  readonly width?: Measure | null;
  /** Each mullion's centre from the wall's start. The ends, and each side of a door or window, always have one. */
  readonly positions?: readonly Measure[] | null;
  /** Each transom bar's centre above the wall's base; `[]` for none. */
  readonly transoms?: readonly Measure[] | null;
}

const MULLION_OPTIONS = knownOptionKeys<MullionSpec>({ spacing: true, width: true, positions: true, transoms: true });

function mullionValuesOf(spec: MullionSpec, units?: UnitSystem): Record<string, string | number | null> {
  assertKnownOptions(spec, MULLION_OPTIONS, "mullion");
  const one = (v: Measure | null | undefined, what: string) => (v ? mm(v, what) : v);
  const list = (v: readonly Measure[] | null | undefined, what: string) => (v ? v.map((m) => mm(m, what)) : v);
  const settings: MullionSettings = {
    spacingMm: one(spec.spacing, "Mullion spacing"), widthMm: one(spec.width, "Mullion width"),
    positionsMm: list(spec.positions, "Mullion position"), transomsMm: list(spec.transoms, "Transom height"),
  };
  return mullionValues(settings, units);
}

/** A generic sectional overhead door type and its fixed planning clearances. */
export interface SectionalDoorSpec extends OpeningSpec {
  /** Optional new type record id when `typeId` is not an existing sectional-door type. */
  readonly newTypeId?: string;
  /** Required for standard and high lift. Straight vertical tracks have no bend. */
  readonly trackRadiusIn?: 12 | 15;
  /** Nominal channel width on vertical tracks, usually 2 or 3 inches. Defaults to 3 inches. */
  readonly trackSize?: Measure;
  readonly liftType: "standard" | "high_lift" | "vertical_lift";
  /** High-lift doors only: how far the vertical track continues above the head before it curves. */
  readonly highLift?: Measure;
  readonly sections?: number;
  readonly operator?: "trolley" | "jackshaft" | "manual";
  readonly operatorSide?: "left" | "right";
}

/** Sectional (`ohdoor.sectional`) or rolling coiling (`ohdoor.rolling`) overhead door authored with the `@permitzip/bim-pack-ohdoor` add-on. */
export interface OverheadDoorSpec extends OpeningSpec {
  readonly kind: "sectional" | "rolling";
  /** Optional new type record id when `typeId` is not an existing overhead-door type. */
  readonly newTypeId?: string;
  /** Sectional lift arrangement: standard, high_lift, vertical_lift or follow_roof. */
  readonly liftType?: "standard" | "high_lift" | "vertical_lift" | "follow_roof";
  /** Sectional track channel size (default 2 in. / 51 mm standard, 3 in. / 76 mm high/vertical/follow-roof). */
  readonly trackSize?: Measure;
  /** Sectional curve radius (default 15 in. / 381 mm). */
  readonly trackRadius?: Measure;
  /** Vertical track rise above the head before the bend (high_lift and follow_roof). */
  readonly highLift?: Measure;
  /** Upward roof pitch angle in degrees (1–45) for follow_roof lift. */
  readonly roofPitchDeg?: number;
  /** Number of horizontal sectional door panels (1–32). */
  readonly sections?: number;
  /** Torsion shaft & springs location (front_header or rear_torsion). */
  readonly springMount?: "front_header" | "rear_torsion";
  /** Rolling door coil hood height above the opening head. */
  readonly hoodHeight?: Measure;
  /** Rolling door coil hood projection into the room from the inside wall face. */
  readonly hoodDepth?: Measure;
  /** Rolling door jamb guide width outside the clear opening. */
  readonly guideWidth?: Measure;
  /** Rolling door jamb guide projection from the inside wall face. */
  readonly guideDepth?: Measure;
  /** Rolling door nominal curtain slat height. */
  readonly slatHeight?: Measure;
  /** Operator drive: manual, trolley (sectional), jackshaft, or chain_hoist (rolling). */
  readonly operator?: "manual" | "trolley" | "jackshaft" | "chain_hoist";
  /** Jamb side for jackshaft or chain_hoist operator and its service zone. */
  readonly operatorSide?: "left" | "right";
  /** Optional motor supply voltage (V), phase ("1" | "3"), power (HP), or apparent power (VA). */
  readonly operatorVoltageV?: number;
  readonly operatorPhase?: "1" | "3";
  readonly operatorHp?: number;
  readonly operatorVa?: number;
  /** Optional overrides for generic planning clearance zones. */
  readonly headroom?: Measure;
  readonly backroom?: Measure;
  readonly sideroomLeft?: Measure;
  readonly sideroomRight?: Measure;
  readonly operatorService?: Measure;
  /** Optional basis/submittal note overriding the generic planning disclaimer. */
  readonly planningBasis?: string;
}

export interface WindowSpec extends OpeningSpec, GlazedSpec {
  /** Window sash/panel partitioning (IFC4 enum or alias, e.g. `"DOUBLE_PANEL_HORIZONTAL"`, `"TRIPLE_PANEL_VERTICAL"`, or `"double_hung"`, `"double_vertical"`). */
  readonly partitioning?: WindowPartitioning;
}

/** A value key that names a sill but isn't `opening.sill_mm`, the one sill the hole, 3D, energy and daylight read. */
const NOT_THE_SILL_KEY = /(^|[._])sill_height(_mm)?$/i;

/** Refuse a sill given under a key no reader takes: the opening would stand at its type's sill or 900 mm instead. */
function refuseOtherSillKeys(values: Values | undefined): void {
  for (const key of Object.keys(values ?? {})) {
    if (NOT_THE_SILL_KEY.test(key)) {
      throw new Error(`No reader of a sill takes "${key}": the opening would stand at its type's sill, else 900 mm. Give \`sill\` instead (stored as "${OPENING_SILL_KEY}"), or change it later with building.setOpeningSill.`);
    }
  }
}

function checkSillFrom(from: SillFrom | undefined): void {
  if (from !== undefined && from !== "wall_base" && from !== "level") throw new Error(`sillFrom is "wall_base" or "level", not "${String(from)}".`);
}

/** A sill above the wall's level as the stored one, above the wall's base where the opening stands. */
function sillAboveLevel(ctx: ScriptContext, call: string, wallId: string, opening: Omit<Parameters<typeof sillFromLevel>[1], "what">, what: string, sillMm: number): number {
  return onWorking(ctx, call, (model) => {
    const wall = model.elements[wallId];
    if (wall?.kind !== "wall") throw new Error(`Only a wall has a base to measure from its level; ${wallId} is ${wall ? `a ${wall.kind.replace(/_/g, " ")}` : "not in what this script reads"}.`);
    const answer = sillFromLevel(wall, { ...opening, what }, sillMm, unitSystemOf(model));
    if ("problem" in answer) throw new Error(`${answer.problem}.`);
    return answer.sillMm;
  });
}

function storedSill(ctx: ScriptContext, openingType: string, spec: OpeningSpec, extraValues: Values | undefined): number {
  const sillMm = mm(spec.sill as Measure, "Sill height");
  if (spec.sillFrom !== "level") return sillMm;
  const size = sizeMm({ width: spec.width, height: spec.height });
  const type = spec.typeId ? onWorking(ctx, "sillFrom", (model) => model.elements[spec.typeId ?? ""]) : undefined;
  const typed = type?.kind === "element_type" ? type.size : undefined;
  const widthMm = size?.widthMm ?? typed?.widthMm;
  const heightMm = size?.heightMm ?? typed?.heightMm;
  if (widthMm === undefined || heightMm === undefined) throw new Error('Give the width and height with `sillFrom: "level"`, so the opening can be checked against its wall.');
  const pastTop = { ...spec.values, ...extraValues }[OPENING_PAST_TOP_KEY] === true;
  return sillAboveLevel(ctx, "sillFrom", spec.wall, { offsetMm: mm(spec.along, "Distance along the wall"), widthMm, heightMm, pastTop }, openingType.replace(/_/g, " "), sillMm);
}

function opening(ctx: ScriptContext, openingType: string, spec: OpeningSpec, extraValues?: Values, resolvedSide?: 1 | -1): string {
  const command = openingCommand(ctx, openingType, spec, extraValues, resolvedSide);
  ctx.edit(command);
  return command.elementId;
}

function openingCommand(ctx: ScriptContext, openingType: string, spec: OpeningSpec, extraValues?: Values, resolvedSide?: 1 | -1): CreateHosted {
  refuseOtherSillKeys(spec.values);
  checkSillFrom(spec.sillFrom);
  if (spec.sillFrom !== undefined && spec.sill === undefined) throw new Error("`sillFrom` says what `sill` is measured from; give both.");
  const size = sizeMm({ width: spec.width, height: spec.height });
  const merged: Record<string, string | number | boolean> = {
    ...(spec.values ?? {}),
    ...(extraValues ?? {}),
    ...(spec.sill ? { [OPENING_SILL_KEY]: storedSill(ctx, openingType, spec, extraValues) } : {}),
    ...(spec.material ? { [MATERIAL_ID_KEY]: spec.material } : {}),
    ...(spec.frameDepth ? { "architecture.frame_depth": mm(spec.frameDepth, "Frame depth") } : {}),
    ...(spec.external !== undefined ? { "architecture.is_external": spec.external } : {}),
  };
  if (spec.hole) for (const [k, v] of Object.entries(holeValues(ctx, spec.hole))) if (v !== null) merged[k] = v;
  const side = resolvedSide ?? spec.side ?? 1;
  return {
    type: "create_hosted",
    elementId: spec.id ?? ctx.id(openingType),
    kind: "opening",
    openingType,
    hostId: spec.wall,
    s: mm(spec.along, "Distance along the wall"),
    side,
    ...(spec.typeId ? { typeId: spec.typeId } : {}),
    ...(spec.mark ? { mark: spec.mark } : {}),
    ...(Object.keys(merged).length > 0 ? { values: merged } : {}),
    ...(size ? { size } : {}),
  };
}

function isGlazedSwing(glazed: unknown, operation: unknown): boolean {
  const op = typeof operation === "string" ? operation.trim().toUpperCase() : "";
  return glazed === true && (!op || op === "SINGLE_SWING_LEFT" || op === "SINGLE_SWING_RIGHT");
}

function requireGlazedSwing(glazed: unknown, operation: unknown): void {
  if (!isGlazedSwing(glazed, operation)) {
    throw new Error("Use glazingDividers on a left or right single swing door with glazedLeaf set to true.");
  }
}

function checkInheritedDividers(value: unknown, width: number, height: number, leaf: LeafSizes): void {
  if (value !== undefined && !readGlazingDividers(value, width, height, leaf)) {
    throw new Error("The type's dividers do not fit this door. Set new positions or use {} for a single pane.");
  }
}

function glazedDoor(ctx: ScriptContext, doorId: string) {
  const door = ctx.model.get(doorId);
  if (door.kind !== "opening" || door.openingType !== "door") throw new Error(`${doorId} is not a door.`);
  return onWorking(ctx, "building.glazingDividers", ({ elements }) => {
    requireGlazedSwing(elementTypeValue(elements, door, GLAZED_LEAF_KEY), resolveDoorOperation(door, elements));
    return { width: door.width, height: door.height, leaf: doorLeafSizes(door, elements), source: elementValueSource(elements, door, GLAZING_DIVIDERS_KEY) };
  });
}

const LEAF_SIZE_OPTIONS = {
  bottomRailMm: { option: "bottomRail", what: "Bottom rail height" },
  stileMm: { option: "stile", what: "Stile width" },
} as const satisfies Record<LeafSize, { readonly option: keyof DoorSpec; readonly what: string }>;

/** A door as `create_hosted` will store it, with the model it goes in, so a new door is read exactly as a drawn one is. Null without a width, which the kernel refuses. */
function newDoor({ elements }: ModelState, spec: DoorSpec, extra: Values): { readonly door: Opening; readonly elements: ModelState["elements"] } | null {
  const saved = spec.typeId === undefined ? undefined : elements[spec.typeId];
  const starter = spec.typeId === undefined || saved ? null : starterElementType(spec.typeId);
  const type = starter ? starterTypeRecord(starter) : saved?.kind === "element_type" ? saved : undefined;
  const size = elementTypeSize(type);
  const width = spec.width ? mm(spec.width, "Width") : size?.widthMm;
  if (width === undefined) return null;
  const door: Opening = {
    id: asElementId(spec.id ?? "new-door"), version: 0, authoredRev: {}, kind: "opening", openingType: "door", mark: "",
    hostId: asElementId(spec.wall), offset: 0, position: { x: 0, y: 0 },
    width, height: spec.height ? mm(spec.height, "Height") : size?.heightMm ?? 2134,
    ...(type ? { typeId: type.id } : {}),
    values: { ...(spec.values ?? {}), ...extra },
  };
  return { door, elements: starter && type ? { ...elements, [type.id]: type } : elements };
}

/** The leaf sizes and divided glass a new door stores, each checked on the door it makes. Throws, in words, when one can't be drawn. */
function newLeafValues(model: ModelState, spec: DoorSpec, extra: Values): Values {
  const asks = spec.stile !== undefined || spec.bottomRail !== undefined || spec.glazingDividers !== undefined;
  const made = newDoor(model, spec, extra);
  if (!made) {
    if (asks) throw new Error("Give the door's width or use a sized door type.");
    return {};
  }
  const { door, elements } = made;
  const operation = resolveDoorOperation(door, elements);
  if (spec.glazedLeaf !== undefined && !operation.includes("SWING")) {
    throw new Error("Use glazedLeaf on a door that swings, single or double. Leave it out for other operations.");
  }
  const units = unitSystemOf(model);
  const own: Partial<Record<LeafSize, number>> = {
    ...(spec.stile === undefined ? {} : { stileMm: mm(spec.stile, LEAF_SIZE_OPTIONS.stileMm.what) }),
    ...(spec.bottomRail === undefined ? {} : { bottomRailMm: mm(spec.bottomRail, LEAF_SIZE_OPTIONS.bottomRailMm.what) }),
  };
  // The two share the leaf's height, so each is checked beside the other as the door will have it, not as its type does.
  const asked = { ...doorLeafSizes(door, elements), ...own };
  const out: Record<string, string | number | boolean> = {};
  for (const which of ["stileMm", "bottomRailMm"] as const) {
    const sizeMm = own[which];
    if (sizeMm === undefined) continue;
    const { option } = LEAF_SIZE_OPTIONS[which];
    if (!hasLeafSizes(door, elements)) throw new Error(`Use ${option} on a door with a glazed leaf, or a sliding door. Set glazedLeaf to true, or leave ${option} out.`);
    const problem = leafSizeProblem(which, sizeMm, asked, leafDoorOf(door, elements), units);
    if (problem) throw new Error(problem);
    out[LEAF_SIZE_KEYS[which]] = sizeMm;
  }
  const leaf = doorLeafSizes(door, elements, own);
  const glazed = elementTypeValue(elements, door, GLAZED_LEAF_KEY);
  const inherited = elementTypeValue(elements, door, GLAZING_DIVIDERS_KEY);
  if (spec.glazingDividers !== undefined) {
    requireGlazedSwing(glazed, operation);
    out[GLAZING_DIVIDERS_KEY] = encodeGlazingDividers(spec.glazingDividers, door.width, door.height, units, leaf);
  } else if (inherited !== undefined && isGlazedSwing(glazed, operation)) checkInheritedDividers(inherited, door.width, door.height, leaf);
  return out;
}

function readLeafSize(ctx: ScriptContext, fn: string, doorId: string, which: LeafSize): number {
  const door = ctx.model.get(doorId);
  return onWorking(ctx, fn, ({ elements }) => {
    if (door.kind !== "opening" || door.openingType !== "door" || !hasLeafSizes(door, elements)) throw new Error(`${doorId} is not a door with a glazed leaf, or a sliding door.`);
    return doorLeafSizes(door, elements)[which];
  });
}

/** Set or clear one leaf size on doors and door types, once every door it reaches is known to hold it. */
function writeLeafSize(ctx: ScriptContext, fn: string, ids: string | readonly string[], which: LeafSize, size: Measure | null): void {
  const elementIds = typeof ids === "string" ? [ids] : [...ids];
  const key = LEAF_SIZE_KEYS[which];
  const sizeMm = size === null ? null : mm(size, LEAF_SIZE_OPTIONS[which].what);
  onWorking(ctx, fn, (model) => {
    const units = unitSystemOf(model);
    const refuse = (id: string, problem: string | null) => {
      if (problem) throw new ScriptRunError(`"${id}": ${problem}`);
    };
    const checkDoor = (door: BimElement, to: number) => refuse(door.id, doorLeafSizeProblem(door, model.elements, which, to, units));
    // What a door is drawn with once its own size is cleared, or its type's is.
    const cleared = (door: BimElement, typeValue: unknown) => doorLeafSizes(door, model.elements, { [which]: typeValue })[which];
    for (const id of elementIds) {
      const el = model.elements[id];
      if (!el) throw new ScriptRunError(`"${id}" isn't in the script's model. Check the id, and include "opening" or "element_type" in reads.kinds.`);
      if (el.kind !== "element_type") {
        // Clearing is always allowed on a door whose leaf is solid now.
        if (sizeMm !== null) checkDoor(el, sizeMm);
        else if (el.kind === "opening" && hasLeafSizes(el, model.elements)) checkDoor(el, cleared(el, elementValueSource(model.elements, el, key).typeValue));
        continue;
      }
      if (el.forKinds && !el.forKinds.includes("opening")) throw new ScriptRunError(`"${id}" is not a door type.`);
      if (sizeMm !== null) {
        refuse(id, leafSizeProblem(which, sizeMm, doorLeafSizes(el, model.elements), leafDoorOf(el, model.elements), units));
      }
      for (const door of Object.values(model.elements)) {
        if (door.kind !== "opening" || door.typeId !== id || !hasLeafSizes(door, model.elements)) continue;
        if (elementValueSource(model.elements, door, key).from !== "instance") checkDoor(door, sizeMm ?? cleared(door, undefined));
      }
    }
  });
  if (elementIds.length > 0) editElementValues(ctx, elementIds, { [key]: sizeMm });
}

function resolveDoorSpecValues(ctx: ScriptContext, spec: DoorSpec): { readonly values: Values; readonly side: 1 | -1 } {
  const extra: Record<string, string | number | boolean> = {};
  let op = spec.operation ? normalizeDoorOperation(spec.operation) : spec.pocket ? "SLIDING_TO_LEFT" : undefined;
  if (spec.hinge) {
    if (!op) op = spec.hinge === "right" ? "SINGLE_SWING_RIGHT" : "SINGLE_SWING_LEFT";
    else if (op.endsWith(spec.hinge === "right" ? "_LEFT" : "_RIGHT")) op = flipDoorOperation(op) ?? op;
  }
  const handing = spec.handing ? spec.handing.toUpperCase() as DoorHanding : undefined;
  if (handing) {
    extra["architecture.door_handing"] = handing;
    if (!op) op = handing === "RH" || handing === "RHR" ? "SINGLE_SWING_RIGHT" : "SINGLE_SWING_LEFT";
  }
  if (spec.pocket) {
    if (!op || !POCKET_OPERATIONS.includes(op)) throw new Error(`A pocket door slides into its wall; ${op} doesn't slide. Use operation "sliding_left", "sliding_right" or "sliding_double", or leave it out.`);
  }
  if (spec.pocket !== undefined) extra[DOOR_POCKET_KEY] = spec.pocket;
  if (op) extra[DOOR_OPERATION_KEY] = op;
  if (spec.glazedLeaf !== undefined) extra[GLAZED_LEAF_KEY] = spec.glazedLeaf;
  if (spec.values?.[GLAZING_DIVIDERS_KEY] !== undefined) throw new Error("Set glazingDividers directly on the door so its panes can be checked.");
  if (spec.values?.[BOTTOM_RAIL_KEY] !== undefined) throw new Error("Set bottomRail directly on the door so it can be checked.");
  if (spec.values?.[STILE_KEY] !== undefined) throw new Error("Set stile directly on the door so it can be checked.");
  if (spec.glazedLeaf !== undefined || spec.glazingDividers !== undefined || spec.bottomRail !== undefined || spec.stile !== undefined || spec.typeId !== undefined) {
    Object.assign(extra, onWorking(ctx, "building.door", (model) => newLeafValues(model, spec, extra)));
  }
  const swingUpper = spec.swing ? spec.swing.toUpperCase() : undefined;
  if (swingUpper === "INWARD" || swingUpper === "OUTWARD") extra["architecture.door_swing"] = swingUpper;
  if (spec.fireRating !== undefined) extra["arch.fire_rating"] = spec.fireRating;
  if (spec.glazingMaterial !== undefined) Object.assign(extra, glazingMaterialValue(ctx, spec.glazingMaterial, "building.door"));

  // Explicit `side` wins over `swing` and `handing`.
  const side: 1 | -1 =
    spec.side ??
    (swingUpper === "OUTWARD" ? -1 : swingUpper === "INWARD" ? 1 : handing === "LHR" || handing === "RHR" ? -1 : 1);
  if (spec.side !== undefined && (swingUpper !== undefined || handing !== undefined)) {
    extra["host.side"] = spec.side;
  }
  return { values: extra, side };
}

/** Space use: either a catalog id/name (`"office_space"`, `"conference_meeting"`) or an explicit pinned space use. */
export type SpaceUseInput = string | PinnedSpaceUse;

/** Rows of a schedule (a finish or door schedule read from a specification) to join to the model by mark. */
export interface ScheduleMatchSpec {
  /** Limit both sides of the comparison to a known set of model elements. */
  readonly elementIds?: readonly string[];
  /** One object per schedule row, in printed order; cell values are text or numbers. */
  readonly rows: readonly Readonly<Record<string, string | number | null | undefined>>[];
  /** The column that holds each row's mark: a room number for rooms and spaces, a door or window mark for openings. */
  readonly key: string;
  /** What the rows describe: rooms or spaces (matched on their number), or openings (matched on their mark). */
  readonly to: "room" | "space" | "opening";
}

/** How schedule rows and model elements matched, both ways. Rows are numbered from 1, as printed. Marks match without case or surrounding spaces. */
export interface ScheduleMatch {
  readonly to: "room" | "space" | "opening";
  readonly key: string;
  readonly rowCount: number;
  /** Rooms, spaces or openings the script reads. */
  readonly elementCount: number;
  readonly matched: readonly { readonly row: number; readonly mark: string; readonly elementIds: readonly string[] }[];
  /** Rows whose mark names nothing in the model, or that have no mark. */
  readonly unmatchedRows: readonly { readonly row: number; readonly mark: string; readonly reason: "no_element" | "no_mark" }[];
  /** Rooms, spaces or openings no row names. */
  readonly unscheduled: readonly { readonly elementId: string; readonly mark: string }[];
  /** A mark more than one row gives. */
  readonly duplicateRows: readonly { readonly mark: string; readonly rows: readonly number[] }[];
  /** A mark more than one element in the model carries. */
  readonly duplicateMarks: readonly { readonly mark: string; readonly elementIds: readonly string[] }[];
  /** The reconciliation in one or two plain sentences. */
  readonly summary: string;
}

const SCHEDULE_MATCH_OPTIONS = knownOptionKeys<ScheduleMatchSpec>({ elementIds: true, rows: true, key: true, to: true });

function matchScheduleRows(ctx: ScriptContext, spec: ScheduleMatchSpec): ScheduleMatch {
  assertKnownOptions(spec, SCHEDULE_MATCH_OPTIONS, "matchSchedule");
  if (spec.to !== "room" && spec.to !== "space" && spec.to !== "opening") throw new ScriptRunError(`matchSchedule joins rows to "room", "space" or "opening", not ${JSON.stringify(spec.to)}.`);
  const rows = spec.rows;
  if (!Array.isArray(spec.rows)) throw new ScriptRunError("matchSchedule needs rows: one object per schedule row.");
  if (typeof spec.key !== "string" || !spec.key.trim()) throw new ScriptRunError("matchSchedule needs key: the column that holds each row's mark.");
  const norm = (text: string): string => text.trim().toLowerCase();
  const markOf = (el: { readonly id: string }): string => {
    const raw = spec.to !== "opening" ? (el as { readonly number?: unknown }).number : (el as { readonly mark?: unknown }).mark;
    return typeof raw === "string" ? raw.trim() : "";
  };
  const ids = spec.elementIds;
  if (ids !== undefined && (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !id.trim()))) {
    throw new ScriptRunError("matchSchedule needs elementIds to be an array of model identifiers.");
  }
  const scope = ids === undefined ? undefined : new Set(ids);
  const elements = ctx.model.ofKind(spec.to).filter((el) => !scope || scope.has(el.id));
  if (scope && elements.length !== scope.size) throw new ScriptRunError("matchSchedule could not read every selected " + spec.to + ". Check elementIds and the script reads.");
  const byMark = new Map<string, { mark: string; ids: string[] }>();
  for (const el of elements) {
    const mark = markOf(el);
    if (!mark) continue;
    const entry = byMark.get(norm(mark)) ?? { mark, ids: [] };
    entry.ids.push(el.id);
    byMark.set(norm(mark), entry);
  }
  const matched: { row: number; mark: string; elementIds: readonly string[] }[] = [];
  const unmatchedRows: { row: number; mark: string; reason: "no_element" | "no_mark" }[] = [];
  const rowsByMark = new Map<string, { mark: string; rows: number[] }>();
  for (let i = 0; i < rows.length; i++) {
    const row = i + 1;
    if (!Object.prototype.hasOwnProperty.call(rows, i)) throw new ScriptRunError(`matchSchedule is missing row ${row}. Supply an object for every row, even if its mark is blank.`);
    const cells = rows[i];
    const value = cells && Object.prototype.hasOwnProperty.call(cells, spec.key) ? cells[spec.key] : undefined;
    const mark = value === null || value === undefined ? "" : String(value).trim();
    if (!mark) { unmatchedRows.push({ row, mark: "", reason: "no_mark" }); continue; }
    const seen = rowsByMark.get(norm(mark)) ?? { mark, rows: [] };
    seen.rows.push(row);
    rowsByMark.set(norm(mark), seen);
    const hit = byMark.get(norm(mark));
    if (hit) matched.push({ row, mark, elementIds: hit.ids });
    else unmatchedRows.push({ row, mark, reason: "no_element" });
  }
  const unscheduled = elements
    .filter((el) => !rowsByMark.has(norm(markOf(el))))
    .map((el) => ({ elementId: el.id, mark: markOf(el) }));
  const duplicateRows = [...rowsByMark.values()].filter((d) => d.rows.length > 1).map((d) => ({ mark: d.mark, rows: d.rows }));
  const duplicateMarks = [...byMark.values()].filter((d) => d.ids.length > 1).map((d) => ({ mark: d.mark, elementIds: d.ids }));
  const noun = spec.to;
  const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
  const marks = (list: readonly string[]): string => (list.length > 0 ? ` (${list.slice(0, 10).join(", ")}${list.length > 10 ? ", ..." : ""})` : "");
  const missing = unmatchedRows.filter((r) => r.reason === "no_element");
  const blank = unmatchedRows.length - missing.length;
  const parts = [`${matched.length} of ${plural(spec.rows.length, "row")} match ${noun === "opening" ? "an opening" : `a ${noun}`}.`];
  if (missing.length) parts.push(`${plural(missing.length, "row")} ${missing.length === 1 ? "names" : "name"} no ${noun} in the ${scope ? "selection" : "model"}${marks(missing.map((r) => r.mark))}.`);
  if (blank) parts.push(`${plural(blank, "row")} ${blank === 1 ? "has" : "have"} no ${spec.key}.`);
  if (unscheduled.length) parts.push(`${plural(unscheduled.length, noun)} ${unscheduled.length === 1 ? "has" : "have"} no row${marks(unscheduled.map((u) => u.mark || u.elementId))}.`);
  if (duplicateRows.length) parts.push(`${plural(duplicateRows.length, "mark")} ${duplicateRows.length === 1 ? "is" : "are"} on more than one row${marks(duplicateRows.map((d) => d.mark))}.`);
  if (duplicateMarks.length) parts.push(`${plural(duplicateMarks.length, "mark")} ${duplicateMarks.length === 1 ? "is" : "are"} on more than one ${noun}${marks(duplicateMarks.map((d) => d.mark))}.`);
  return { to: spec.to, key: spec.key, rowCount: spec.rows.length, elementCount: elements.length, matched, unmatchedRows, unscheduled, duplicateRows, duplicateMarks, summary: parts.join(" ") };
}

export interface SpaceUseSummary {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly occupantsPer1000Ft2?: number;
  /** ASHRAE 90.1 lighting power density (W/ft²) from the active space-use catalog, when defined. */
  readonly lpdWPerFt2?: number;
  /** Thermal plug / equipment load density (W/ft²) from the active space-use catalog, when defined. */
  readonly plugLoadWPerFt2?: number;
  /** Outdoor air per person (Rp), cfm per person, when the use has one. */
  readonly outdoorAirCfmPerPerson?: number;
  /** Outdoor air per floor area (Ra), cfm per ft², when the use has one. */
  readonly outdoorAirCfmPerFt2?: number;
  /** Required exhaust, cfm per ft² of floor, when the use has one. */
  readonly exhaustCfmPerFt2?: number;
  /** The most of a supply airstream shared with other rooms that may be air from this use (0: none), with its reason and clause. */
  readonly recirculation?: { readonly maxSupplyFraction: number; readonly why: string; readonly cite: string };
  /** The clause its ventilation rates come from, as a determination cites it: "IMC 2021 Table 403.3.1.1 (Education: Art classroom) (not verified)". */
  readonly ventilationCite?: string;
  /** What the row says about itself (per-fixture exhaust, hood sizing), when it says anything. */
  readonly note?: string;
}

export interface SpaceSpec {
  readonly level: string;
  readonly number: string;
  readonly name: string;
  /** One ring with no holes. Omit for an undrawn space, or use `building.spaceInWalls` to trace a room. */
  readonly outline?: readonly PlanPoint[];
  readonly ceilingHeight?: Measure;
  readonly occupants?: number;
  /** Why `occupants` stands instead of the use's table count: who said so, the reason, and any approval. */
  readonly occupantsBasis?: OccupantsBasis;
  /** Built-in/pack space-use id (`"office_space"`, `"conference_meeting"`, …) or explicit `PinnedSpaceUse`. */
  readonly use?: SpaceUseInput;
  readonly id?: string;
}

export interface SpaceRegionRedraw {
  readonly levelId: string;
  readonly region: { readonly min: PlanPoint; readonly max: PlanPoint };
  readonly keepSpaceIds: readonly string[];
  readonly spaces: readonly { readonly spaceId: string; readonly outline: readonly PlanPoint[] }[];
  /** Stage a native edit in the current preview only. Default: report without edits. */
  readonly stage?: boolean;
}

export type SpaceRegionReview =
  | { readonly state: "refused"; readonly reason: string; readonly elementIds: readonly string[] }
  | { readonly state: "reviewed" | "staged"; readonly baseRevision: number; readonly changedIds: readonly string[]; readonly keptIds: readonly string[] };

/** Generate placements for one drawn space without redesigning its shape. */
export interface SpaceRegionLayout {
  readonly levelId: string;
  readonly region: SpaceRegionRedraw["region"];
  readonly moveSpaceId: string;
  readonly keepSpaceIds: readonly string[];
  /** Carry reviewer-selected changes to saved kept rooms into the next layout. */
  readonly carry?: SpaceRegionEditCarry;
  /** Copy the selection from a prior report to stage one option for approval. */
  readonly stage?: { readonly id: string; readonly inputDigest: string };
}

export interface SpaceRegionLayoutOption {
  readonly id: string;
  readonly min: PlanPoint;
  readonly max: PlanPoint;
}

export type SpaceRegionLayoutReport =
  | { readonly state: "refused"; readonly reason: string; readonly elementIds: readonly string[] }
  | { readonly state: "reviewed" | "staged"; readonly policy: "rectangular-anchors-v1"; readonly modelId: string; readonly baseRevision: number;
    readonly inputDigest: string; readonly moveSpaceId: string; readonly keptIds: readonly string[]; readonly options: readonly SpaceRegionLayoutOption[];
    readonly rejected: readonly { readonly id: string; readonly reason: string }[]; readonly selectedId?: string;
    readonly editBasis?: SpaceRegionEditBasis;
    readonly carried?: { readonly adoptedSpaceIds: readonly string[]; readonly fromRevision: number; readonly toRevision: number } };

export interface RoomEditSpec {
  /** New room number (trimmed; empty string clears the number). Omit to keep the current number. */
  readonly number?: string;
  /** New room name (trimmed, non-empty). Omit to keep the current name. */
  readonly name?: string;
}

export interface SpaceEditSpec {
  /** With a complete read, recover the boundary of an unsplit room using its saved seed. */
  readonly retrace?: true;
  readonly number?: string;
  readonly name?: string;
  readonly level?: string;
  readonly outline?: readonly PlanPoint[];
  /** Space-use id/name, explicit `PinnedSpaceUse`, or `null` to clear. */
  readonly use?: SpaceUseInput | null;
  /** Explicit occupant count, or `null` to fall back to the space use's default density. */
  readonly occupants?: number | null;
  /**
   * Why the typed count stands: its source, the justification, where it is written down, and any approval. `null` clears
   * it. A new count without one drops the old reason, and clearing the count clears both.
   */
  readonly occupantsBasis?: OccupantsBasis | null;
  readonly ceilingHeight?: Measure | null;
  readonly slabToSlab?: Measure | null;
  readonly note?: string | null;
}

export interface LevelSpec {
  readonly name: string;
  /** Its height above the project's zero. */
  readonly elevation: Measure;
  /** True for an occupied building story, false for a ceiling/roof/parapet datum reference. */
  readonly buildingStory?: boolean;
  readonly id?: string;
}

export interface SpaceInWallsSpec {
  readonly level: string;
  /** A point inside the room: the kernel traces the walls around it. */
  readonly inside: PlanPoint;
  readonly number?: string;
  readonly name?: string;
  /** Built-in/pack space-use id (`"office_space"`, `"conference_meeting"`, …) or explicit `PinnedSpaceUse`. */
  readonly use?: SpaceUseInput;
  /** Explicit occupant count override (applied right after tracing the walls). */
  readonly occupants?: number;
  /** Why `occupants` stands instead of the use's table count. */
  readonly occupantsBasis?: OccupantsBasis;
  readonly id?: string;
}

function resolveSpaceUse(ctx: ScriptContext, input: SpaceUseInput): PinnedSpaceUse {
  const allowParamRates = hasSliceFeature(ctx, SPACES_PARAMETER_RATES_FEATURE);
  if (typeof input !== "string") {
    if (!allowParamRates && input.parameterRates) {
      const { parameterRates: _drop, ...rest } = input;
      return rest;
    }
    return input;
  }
  const key = input.trim().toLowerCase();
  const catalog = onWorkingIfAny(ctx, () => spaceUseCatalog().catalog) ?? spaceUseCatalog().catalog;
  const row = catalog.rows.find((r) => r.id.toLowerCase() === key) ?? catalog.rows.find((r) => r.name.toLowerCase() === key);
  if (!row) {
    throw new ScriptRunError(
      `No space use "${input}". Available: ${catalog.rows.map((r) => r.id).join(", ")}.`,
    );
  }
  const targets = onWorkingIfAny(ctx, () => spaceUseRateTargets()) ?? spaceUseRateTargets();
  const pinned = pinSpaceUse(catalog.libraryId, row, targets);
  if (typeof pinned === "string") throw new ScriptRunError(pinned);
  const cmd = pinnedUseForCommand(pinned);
  if (!allowParamRates && cmd.parameterRates) {
    const { parameterRates: _drop, ...rest } = cmd;
    return rest;
  }
  return cmd;
}

/** Where to look: an element (a part's base), or a point on a level. */
export type SurfacesTargetSpec =
  | { readonly element: string }
  | { readonly at: { readonly x: Measure; readonly y: Measure }; readonly level?: string; readonly elevation?: Measure };

/** A linked model's storeys (from the host, or the script's own values) to match the model's levels to. */
export interface LevelSyncSpec {
  /** The linked model's id. */
  readonly reference: string;
  readonly storeys: readonly { readonly storeyId: string; readonly name: string; readonly elevation: Measure; readonly levelId?: string }[];
}

function storeysOf(ctx: ScriptContext, spec: LevelSyncSpec): SyncStorey[] {
  return spec.storeys.map((s) => ({ storeyId: s.storeyId, name: s.name, elevationMm: mm(s.elevation, `Storey ${s.name} elevation`), levelId: s.levelId ?? ctx.id("level") }));
}

/** Real-scale ACT ceiling tile grid definition: exact 2'×4' / 2'×2' preset or custom tile dimensions, with anchor origin and rotation. */
export type CeilingGridSpec =
  | {
      /** Standard imperial tile pitch: `"2x4"` (48"×24" = 1219.2×609.6 mm) or `"2x2"` (24"×24" = 609.6×609.6 mm). */
      readonly preset: "2x4" | "2x2";
      readonly origin?: PlanPoint;
      readonly rotationDeg?: number;
    }
  | {
      readonly preset?: undefined;
      /** Tile pitch along local X (e.g. `units.ft(4)` for a 2'×4' tile or `units.ft(2)` for 2'×2'). */
      readonly spacingX: Measure;
      /** Tile pitch along local Y (e.g. `units.ft(2)`). */
      readonly spacingY: Measure;
      readonly origin?: PlanPoint;
      readonly rotationDeg?: number;
    };

const CEILING_GRID_PRESET_OPTIONS = knownOptionKeys<Extract<CeilingGridSpec, { readonly preset: string }>>({ preset: true, origin: true, rotationDeg: true });
const CEILING_GRID_OPTIONS = knownOptionKeys<Extract<CeilingGridSpec, { readonly spacingX: Measure }>>({ preset: true, spacingX: true, spacingY: true, origin: true, rotationDeg: true });

function ceilingGridMm(spec: CeilingGridSpec): CeilingGrid {
  assertKnownOptions(spec, spec.preset ? CEILING_GRID_PRESET_OPTIONS : CEILING_GRID_OPTIONS, "ceiling grid");
  const spacingXMm = "preset" in spec && spec.preset ? (spec.preset === "2x4" ? TILE_4FT_MM : TILE_2FT_MM) : mm((spec as { spacingX: Measure }).spacingX, "Ceiling grid spacingX");
  const spacingYMm = "preset" in spec && spec.preset ? TILE_2FT_MM : mm((spec as { spacingY: Measure }).spacingY, "Ceiling grid spacingY");
  return {
    spacingXMm,
    spacingYMm,
    ...(spec.origin ? { origin: planMm(spec.origin, "Ceiling grid origin") } : {}),
    ...(spec.rotationDeg !== undefined ? { rotationDeg: spec.rotationDeg } : {}),
  };
}

/** A ceiling: its outline on plan and its height above the level. */
export interface CeilingSpec {
  /** The level it is on: its id, or the name of exactly one level the script read. */
  readonly level: string;
  /** Corners in order (either direction). */
  readonly outline: readonly PlanPoint[];
  /** Height of its underside above the level (where it is measured on a sloped one: `reference`, else the first corner). */
  readonly height: Measure;
  /** How thick it is, up from its underside. Absent: its type's thickness, else drawn 20 mm thick. */
  readonly thickness?: Measure;
  /** The space it is in (its id); absent: in none (a canopy, an open area). */
  readonly space?: string;
  /** Openings cut out of it, each an outline. Small holes can be below the room area minimum. */
  readonly holes?: readonly (readonly PlanPoint[])[];
  /** A sloped ceiling: the direction it rises toward (degrees counter-clockwise from east) and its rise over run (0.25 is 3 in 12). */
  readonly slope?: { readonly directionDeg: number; readonly pitch: number };
  /** Where `height` is measured on a sloped ceiling. */
  readonly reference?: PlanPoint;
  /** Ceiling form: flat (drop/ACT), sloped, floating acoustic cloud, soffit, or open_to_structure. */
  readonly form?: "flat" | "sloped" | "cloud" | "soffit" | "open_to_structure";
  /** Explicit real-scale ACT ceiling tile grid (`{ preset: "2x4" | "2x2" }` or custom `spacingX`/`spacingY`, `origin`, `rotationDeg`). */
  readonly grid?: CeilingGridSpec;
  /** A ceiling type the model has (what it is made of: an acoustic tile, gypsum board). */
  readonly typeId?: string;
  /** Registered material id (from `building.materials()`), e.g. `"architecture.act_ceiling"` or `"architecture.gypsum_partition"`. */
  readonly material?: string;
  readonly id?: string;
}

/** The kinds that bound rooms in the add-ons in force (walls, separation lines, an add-on's partitions) the script neither read nor drew, when nothing that bounds rooms is in its model; else null. */
function unreadBounding(ctx: ScriptContext): readonly { readonly kind: string; readonly label: string }[] | null {
  return (
    onWorkingIfAny(ctx, (model) => {
      const rows = activePackSet().items(BOUNDING_ELEMENT_POINT);
      const kinds = new Set(rows.map((r) => r.kind));
      for (const id in model.elements) if (kinds.has(model.elements[id]?.kind ?? "")) return null;
      const unread = rows.filter((r) => {
        try {
          ctx.model.ofKind(r.kind);
          return false;
        } catch (err) {
          if (err instanceof ScriptReadError) return true;
          throw err;
        }
      });
      return unread.length > 0 ? unread.map((r) => ({ kind: r.kind, label: r.label })) : null;
    }) ?? null
  );
}

export interface RoomSpec {
  readonly level: string;
  readonly number: string;
  readonly name: string;
  /** Floor to ceiling. If omitted, IFC uses the next storey or reports an assumed height. */
  readonly height?: Measure;
  /** Corners in order (either direction), on wall centrelines or faces. */
  readonly outline: readonly PlanPoint[];
  readonly id?: string;
}

/** A survey benchmark recorded on the project site CRS. */
export interface SiteBenchmarkSpec {
  readonly id: string;
  readonly name: string;
  readonly elevation: Measure;
  readonly easting?: Measure;
  readonly northing?: Measure;
  readonly description?: string;
}

/** Projected coordinate reference system, horizontal/vertical datum, linear unit, grid factor, and benchmarks on the site. */
export interface SiteCrsSpec {
  readonly crsCode?: string;
  readonly crsLabel?: string;
  readonly horizontalDatum?: string;
  readonly verticalDatum?: string;
  readonly linearUnit?: SiteLinearUnit;
  readonly gridScaleFactor?: number;
  readonly benchmarks?: readonly SiteBenchmarkSpec[];
  /**
   * Project zero's elevation in the vertical datum: `ft(15)` with
   * `verticalDatum: "NAVD88"` makes project zero read 15.00' NAVD88, so
   * views set to datum elevations print contours, spot grades and FFE in NAVD88.
   * Benchmarks record surveyed monuments; they don't move project zero.
   * Moves the project vertically on the site (`set_project_origin`,
   * `relocate_project`); model coordinates and the site's easting and
   * northing stay put.
   */
  readonly projectBaseElevation?: Measure;
}

/** Query elevation and slope at a plan point across registered terrain/grading surfaces. */
export interface SurfaceElevationSpec {
  readonly x: Measure;
  readonly y: Measure;
  readonly elementId?: string;
  readonly kinds?: readonly string[];
  readonly pick?: "highest" | "lowest" | "first";
}

const TRIM_PROFILE_OPTIONS = knownOptionKeys<{ readonly projection?: Measure; readonly height?: Measure }>({ projection: true, height: true });

/** Compile-time checked option allow-lists so misspelled keys in variable/spread specs fail loudly. */
const LEVEL_OPTIONS = knownOptionKeys<LevelSpec>({ name: true, elevation: true, buildingStory: true, id: true });
const SPACE_IN_WALLS_OPTIONS = knownOptionKeys<SpaceInWallsSpec>({ level: true, inside: true, number: true, name: true, use: true, occupants: true, occupantsBasis: true, id: true });
const CHAIN_OPTIONS = knownOptionKeys<ChainSpec>({ level: true, points: true, closed: true, typeId: true, thickness: true, height: true, top: true, base: true, topLevel: true, topOffset: true, material: true, classId: true, values: true, label: true, id: true });
const ROOM_EDIT_OPTIONS = knownOptionKeys<RoomEditSpec>({ number: true, name: true });
const SPACE_EDIT_OPTIONS = knownOptionKeys<SpaceEditSpec>({ retrace: true, number: true, name: true, level: true, outline: true, use: true, occupants: true, occupantsBasis: true, ceilingHeight: true, slabToSlab: true, note: true });
const WALL_OPTIONS = knownOptionKeys<WallSpec>({ level: true, from: true, to: true, typeId: true, thickness: true, height: true, top: true, base: true, topLevel: true, topOffset: true, material: true, classId: true, values: true, label: true, id: true });
const STRUCTURAL_WALL_OPTIONS = knownOptionKeys<StructuralWallSpec>({ level: true, from: true, to: true, typeId: true, thickness: true, height: true, top: true, base: true, topLevel: true, topOffset: true, material: true, values: true, label: true, id: true, kind: true, mark: true, fc: true, reinforcementNotes: true });
const REFERENCE_PLANE_OPTIONS = knownOptionKeys<ReferencePlaneSpec>({ level: true, from: true, to: true, name: true, id: true });
const GRID_OPTIONS = knownOptionKeys<Parameters<typeof building.grid>[1]>({ level: true, from: true, to: true, label: true, id: true, arc: true });
const GRID_ARC_OPTIONS = knownOptionKeys<GridArcSpec>({ center: true, radius: true, startDeg: true, sweepDeg: true });
const STAIR_OPTIONS = knownOptionKeys<Parameters<typeof building.stair>[1]>({
  level: true, from: true, to: true, width: true, topLevel: true, entrySlabId: true, arrivalSlabId: true,
  entryExempt: true, arrivalExempt: true, risers: true,
  flightRisers: true, flight1Risers: true, form: true, turn: true,
  tread: true, landingDepth: true, wellGap: true, material: true, id: true,
});
export interface StairLandingSpec {
  /** Native floor/landing slab expected at the first flight's lower entry, or `null` to clear. */
  readonly entrySlabId?: string | null;
  /** Native floor/landing slab expected at the last flight's upper exit, or `null` to clear. */
  readonly arrivalSlabId?: string | null;
  /** Explicitly exempt the lower entry from landing continuity checks (`true` or a reason string), or `false`/`null` to clear. */
  readonly entryExempt?: boolean | string | null;
  /** Explicitly exempt the upper exit from landing continuity checks (`true` or a reason string), or `false`/`null` to clear. */
  readonly arrivalExempt?: boolean | string | null;
}
const STAIR_LANDING_OPTIONS = knownOptionKeys<StairLandingSpec>({
  entrySlabId: true, arrivalSlabId: true, entryExempt: true, arrivalExempt: true,
});
const WALL_TYPE_OPTIONS = knownOptionKeys<WallTypeSpec>({ id: true, name: true, thickness: true, values: true });
const ROOF_TYPE_OPTIONS = knownOptionKeys<RoofTypeSpec>({ id: true, name: true, thickness: true, values: true });
const ROOM_OPTIONS = knownOptionKeys<RoomSpec>({ level: true, height: true, number: true, name: true, outline: true, id: true });
/** building.floorRoomCoverage's fourth argument as an object: the mode, and an optional area budget (targets per room and a reserve). */
export interface FloorRoomCoverageOptions { readonly mode?: FloorRoomCoverageMode; readonly budget?: FloorAreaBudgetInput }
const FLOOR_ROOM_COVERAGE_OPTIONS = knownOptionKeys<FloorRoomCoverageOptions>({ mode: true, budget: true });
const SPACE_OPTIONS = knownOptionKeys<SpaceSpec>({ level: true, number: true, name: true, outline: true, ceilingHeight: true, occupants: true, occupantsBasis: true, use: true, id: true });
const CEILING_OPTIONS = knownOptionKeys<CeilingSpec>({ level: true, outline: true, height: true, thickness: true, space: true, holes: true, slope: true, reference: true, form: true, grid: true, typeId: true, material: true, id: true });
const ASSET_BASIS_OPTIONS = knownOptionKeys<Parameters<typeof building.placeAssetBasis>[2]>({ level: true, reviewedSha256: true, previous: true, locked: true });
const WALL_GAP_OPTIONS = knownOptionKeys<Parameters<typeof building.wallGapRepairPreview>[1]>({ level: true, inside: true });
const FLOOR_OPTIONS = knownOptionKeys<Parameters<typeof building.floor>[1]>({ level: true, points: true, holes: true, typeId: true, classId: true, thickness: true, height: true, baseOffset: true, slope: true, spanDirectionDeg: true, material: true, occupancy: true, values: true, mark: true, label: true, id: true });
const ROOF_OPTIONS = knownOptionKeys<Parameters<typeof building.roof>[1]>({ level: true, points: true, holes: true, form: true, shape: true, slopeRise: true, slopeDirectionDeg: true, zones: true, typeId: true, classId: true, thickness: true, height: true, baseOffset: true, material: true, values: true, label: true, id: true });
const RAILING_OPTIONS = knownOptionKeys<Parameters<typeof building.railing>[1]>({ level: true, from: true, to: true, points: true, closed: true, height: true, style: true, postSpacing: true, balusterSpacing: true, handrail: true, baseOffset: true, material: true, id: true });
const COLUMN_OPTIONS = knownOptionKeys<Parameters<typeof building.column>[1]>({ level: true, at: true, width: true, depth: true, height: true, topLevel: true, topOffset: true, baseOffset: true, rotationDeg: true, typeId: true, classId: true, section: true, grade: true, mark: true, columnMaterial: true, material: true, outline: true, sectionHole: true, values: true, id: true });
const BEAM_OPTIONS = knownOptionKeys<Parameters<typeof building.beam>[1]>({ level: true, from: true, to: true, width: true, depth: true, section: true, grade: true, elasticModulus: true, camber: true, mark: true, baseOffset: true, startOffset: true, endOffset: true, startCutDeg: true, endCutDeg: true, blockouts: true, typeId: true, classId: true, material: true, outline: true, sectionHole: true, label: true, values: true, id: true });
const BEAM_END_CUTS_OPTIONS = knownOptionKeys<Parameters<typeof building.setBeamEndCuts>[2]>({ startCutDeg: true, endCutDeg: true });
const FOOTING_OPTIONS = knownOptionKeys<Parameters<typeof building.footing>[1]>({ level: true, at: true, width: true, depth: true, outline: true, thickness: true, rotationDeg: true, baseOffset: true, mark: true, label: true, typeId: true, classId: true, material: true, values: true, id: true });
const PILE_OPTIONS = knownOptionKeys<Parameters<typeof building.pile>[1]>({ level: true, at: true, diameter: true, length: true, baseOffset: true, mark: true, label: true, typeId: true, material: true, values: true, id: true });
const PEDESTAL_OPTIONS = knownOptionKeys<Parameters<typeof building.pedestal>[1]>({ level: true, at: true, width: true, depth: true, height: true, shape: true, rotationDeg: true, baseOffset: true, mark: true, label: true, typeId: true, material: true, values: true, id: true });
const FURNITURE_OPTIONS = knownOptionKeys<Parameters<typeof building.furniture>[1]>({ level: true, at: true, width: true, depth: true, height: true, baseOffset: true, category: true, rotationDeg: true, label: true, typeId: true, values: true, id: true });
const STEM_WALL_OPTIONS = knownOptionKeys<StemWallSpec>({ footing: true, thickness: true, height: true, topElevation: true, align: true, offset: true, from: true, to: true, associative: true, kind: true, mark: true, fc: true, reinforcementNotes: true, label: true, id: true });
const STEM_WALL_RUN_OPTIONS = knownOptionKeys<StemWallRunSpec>({ footings: true, closed: true, thickness: true, height: true, topElevation: true, align: true, offset: true, associative: true, kind: true, mark: true, fc: true, reinforcementNotes: true, label: true, id: true });
/** The glass a storefront's frame holds, for `building.curtainWallPanels`. */
export interface CurtainWallPanelsSpec {
  /** How far the glass runs into the frame at each edge, from the frame's maker. Left out, only clear sizes are given. */
  readonly glassBite?: Measure;
}
const CURTAIN_WALL_PANELS_OPTIONS = knownOptionKeys<CurtainWallPanelsSpec>({ glassBite: true });
const CURTAIN_WALL_PANELS_REFUSED: Record<CurtainWallPanelsProblem, string> = {
  not_a_curtain_wall: "is not a storefront or curtain wall. Make one with building.curtainWall.",
  sloped_or_stepped: "has a base or top that slopes or steps, so its panes are not all rectangles.",
  no_layout: "is too short to frame.",
  overlapping_glass: "has panes that would overlap with this glass bite. Check the bite or omit it for clear sizes only.",
  opening_not_known: "has a door or window whose size or place isn't known.",
};
const CURTAIN_WALL_OPTIONS = knownOptionKeys<Parameters<typeof building.curtainWall>[1]>({ level: true, from: true, to: true, typeId: true, thickness: true, height: true, top: true, base: true, topLevel: true, topOffset: true, material: true, classId: true, values: true, label: true, id: true, mullionMaterial: true, glazingMaterial: true, mullions: true });
/** Rough cut dimensions include the jambs and head. */
export interface CasedOpeningSpec extends OpeningSpec {
  readonly width: Measure;
  readonly height: Measure;
}
/** A section's corners, the first one repeated last not counted again (a sweep's section is closed either way). */
function sweepSectionCorners(section: readonly { readonly x: number; readonly y: number }[]): number {
  const first = section[0];
  const last = section[section.length - 1];
  return section.length > 3 && first && last && first.x === last.x && first.y === last.y ? section.length - 1 : section.length;
}
const MAT_KEYS = knownOptionKeys<RebarMatSpec & { level: string }>({
  level: true, at: true, xLength: true, yLength: true, xCount: true, yCount: true, diameter: true, spacing: true,
  bottomCenter: true, lower: true, clearGap: true, mark: true,
});
const SWEEP_OPTIONS = knownOptionKeys<Parameters<typeof building.sweep>[1]>({ level: true, points: true, closed: true, section: true, side: true, base: true, material: true, mark: true, id: true });
const SWEEP_ALONG_WALL_OPTIONS = knownOptionKeys<Parameters<typeof building.sweepAlongWall>[2]>({ section: true, side: true, height: true, extend: true, material: true, mark: true, id: true });
const OPENING_KEYS = {
  wall: true, along: true, width: true, height: true, sill: true, sillFrom: true, side: true, hole: true,
  typeId: true, mark: true, material: true, frameDepth: true, external: true, values: true, id: true,
} as const satisfies Record<keyof OpeningSpec, true>;
const CASED_OPENING_OPTIONS = knownOptionKeys<CasedOpeningSpec>(OPENING_KEYS);
const DOOR_OPTIONS = knownOptionKeys<DoorSpec>({
  ...OPENING_KEYS, operation: true, hinge: true, swing: true,
  handing: true, fireRating: true, pocket: true, glazedLeaf: true, glazingDividers: true, bottomRail: true, stile: true, glazingMaterial: true,
});
const SECTIONAL_DOOR_OPTIONS = knownOptionKeys<SectionalDoorSpec>({
  ...OPENING_KEYS, newTypeId: true, trackRadiusIn: true, trackSize: true, liftType: true, highLift: true,
  sections: true, operator: true, operatorSide: true,
});
const OVERHEAD_DOOR_OPTIONS = knownOptionKeys<OverheadDoorSpec>({
  ...OPENING_KEYS,
  kind: true, newTypeId: true, liftType: true, trackSize: true, trackRadius: true, highLift: true,
  roofPitchDeg: true, sections: true, springMount: true, hoodHeight: true, hoodDepth: true,
  guideWidth: true, guideDepth: true, slatHeight: true, operator: true, operatorSide: true,
  operatorVoltageV: true, operatorPhase: true, operatorHp: true, operatorVa: true,
  headroom: true, backroom: true, sideroomLeft: true, sideroomRight: true, operatorService: true,
  planningBasis: true,
});
const WINDOW_OPTIONS = knownOptionKeys<WindowSpec>({ ...OPENING_KEYS, partitioning: true, glazingMaterial: true });
export interface WallOpeningSpec extends OpeningSpec {
  /** Round through-bore. Give this instead of width and height. Sill is the bottom tangent. */
  readonly diameter?: Measure;
  /** It may run past the top of the wall: only the wall that is there is cut. Its bottom still has to be in the wall. Default false, and one that would is refused. */
  readonly pastTop?: boolean;
  /** A name shared with the plain openings in this wall it may run into. Each keeps its own size and mark, and the wall is cut once. */
  readonly combine?: string;
}
const WALL_OPENING_OPTIONS = knownOptionKeys<WallOpeningSpec>({ diameter: true, pastTop: true, combine: true, ...OPENING_KEYS });
interface SetPartHostSpec { readonly parts: string | PlacedPart | readonly (string | PlacedPart)[]; readonly onSlab: string | null; readonly curb?: Measure | null }
/** The kit accepts a single placement result, an id, or a list mixing the two. */
function placedPartIds(parts: SetPartHostSpec["parts"]): string[] {
  if (typeof parts === "string") return [parts];
  if ("id" in parts) return [parts.id];
  return parts.map(part => typeof part === "string" ? part : part.id);
}
const SET_HOST_OPTIONS = knownOptionKeys<SetPartHostSpec>({ parts: true, onSlab: true, curb: true });
const PLACE_OPTIONS = knownOptionKeys<PlaceSpec>({
  level: true, type: true, definition: true, at: true, height: true, rotationDeg: true, mark: true,
  values: true, onSlab: true, curb: true, onWall: true, onLinkedWall: true, onBeam: true, onPart: true, onPointComponent: true, mount: true, zone: true, discipline: true, id: true,
});

/** `equipment.setClass`: the parts (or the part type whose placed parts) take the class; null clears it. */
export interface SetPartClassSpec {
  /** Placed parts, by id or as `equipment.place` returned them. */
  readonly parts?: string | PlacedPart | readonly (string | PlacedPart)[];
  /** A part type: every part of it placed so far takes the class. */
  readonly type?: string;
  /** A class id the model knows (`"struct.framing_part"`: building structure; `"struct.cast_in_part"`: steel cast in concrete, shown in a section that cuts it; `"arch.roof_part"`: goes with the roof), or null to clear the part's own class. */
  readonly classId: string | null;
}
const SET_PART_CLASS_OPTIONS = knownOptionKeys<SetPartClassSpec>({ parts: true, type: true, classId: true });

/** `equipment.setDiscipline`: the parts, and the trade they belong to. */
export interface SetPartDisciplineSpec {
  /** The placed parts: ids, or what `equipment.place` returned. */
  readonly parts: string | PlacedPart | readonly (string | PlacedPart)[];
  /** `"plumbing"`, `"mechanical"`, … or null for the discipline the part's category gives it. */
  readonly discipline: string | null;
}
const SET_PART_DISCIPLINE_OPTIONS = knownOptionKeys<SetPartDisciplineSpec>({ parts: true, discipline: true });

/** `equipment.changeLevel`: the parts, the level they go to, what stays the same, and the slab or roof they stand on there. */
export interface ChangeLevelSpec {
  /** The placed parts: ids, or what `equipment.place` returned. */
  readonly parts: string | PlacedPart | readonly (string | PlacedPart)[];
  /** The level they go to: its id, or the name of exactly one level the script read. */
  readonly level: string;
  /** "offset" (default): the same height above the new level. "elevation": the same elevation in the building. */
  readonly keep?: "offset" | "elevation";
  /** The slab or roof each stands on at the new level (null: none). Left out: its host is kept and checked. */
  readonly onSlab?: string | null;
}

/** Where `equipment.changeLevel` put each part, read before the edit. */
export interface ChangedLevel {
  readonly levelId: string;
  readonly keep: "offset" | "elevation";
  /** Each part: the level it came from, its height above the new level and its elevation there, mm. */
  readonly parts: readonly { readonly id: string; readonly fromLevelId: string; readonly offsetMm: number; readonly elevationMm: number }[];
}

const CHANGE_LEVEL_OPTIONS = knownOptionKeys<ChangeLevelSpec>({ parts: true, level: true, keep: true, onSlab: true });

function stairSlabValue<K extends "architecture.entry_slab" | "architecture.arrival_slab", T extends string | null>(ctx: ScriptContext, key: K, slabId: T) {
  const slice = sliceOf(ctx);
  const label = key === "architecture.entry_slab" ? "entry" : "arrival";
  if (slabId !== null && slice && !sliceHoldsAll(slice, "slab") && !ctx.model.find(slabId)) {
    throw new ScriptReadError(`The ${label} slab ${slabId} is outside this read or missing. Add its id to reads.ids or "slab" to reads.kinds.`);
  }
  return { [key]: slabId } as Record<K, T>;
}

function stairExemptValue(key: "architecture.entry_slab_exempt" | "architecture.arrival_slab_exempt", value: boolean | string | null) {
  if (value === null || value === false) return { [key]: null };
  if (value === true) return { [key]: true };
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) throw new Error(`${key} must be true, false, or a non-empty exemption reason.`);
    if (trimmed.length > 200) throw new Error(`${key} exemption reason must be at most 200 characters.`);
    return { [key]: trimmed };
  }
  throw new Error(`${key} must be true, false, or a non-empty exemption reason.`);
}

function arrivalSlabValue<T extends string | null>(ctx: ScriptContext, slabId: T) {
  return stairSlabValue(ctx, "architecture.arrival_slab", slabId);
}

export interface RafterInsulationBaysSpec {
  readonly roof: string;
  readonly facetIndex?: number;
  readonly rafters?: readonly string[];
  readonly startEdge?: readonly [PlanPoint, PlanPoint];
  readonly endEdge?: readonly [PlanPoint, PlanPoint];
}

const INSULATION_OPTIONS = knownOptionKeys<Parameters<typeof building.rafterInsulation>[1]>({
  id: true, roof: true, facetIndex: true, rafters: true, startEdge: true, endEdge: true, material: true, thickness: true,
});

const RAFTER_BAYS_OPTIONS = knownOptionKeys<RafterInsulationBaysSpec>({
  roof: true, facetIndex: true, rafters: true, startEdge: true, endEdge: true,
});

function checkInsulationReads(ctx: ScriptContext, includeInsulationKind = false): void {
  const slice = sliceOf(ctx);
  if (slice && !slice.complete) {
    const cutters = activePackSet().items(HOST_VOID_POINT).filter(row => row.hostKinds.includes("architecture.roof"));
    const required = ["beam", "element_type", "level", ...(includeInsulationKind ? [RAFTER_INSULATION_KIND] : []), ...cutters.map(row => row.kind)];
    const missing = required.filter(kind => !sliceHoldsAll(slice, kind));
    if (missing.length) throw new ScriptReadError(`Include ${missing.join(", ")} in reads.kinds to check the roof and framing.`);
  }
}

function insulationThickness(ctx: ScriptContext, thickness: Measure) {
  checkInsulationReads(ctx);
  if (!thickness) throw new Error("Give the insulation thickness perpendicular to the roof.");
  return { [INSULATION_THICKNESS]: mm(thickness, "Insulation thickness") };
}

/** `building.createPhase`: a construction phase and where it goes in time. */
export interface PhaseSpec {
  readonly name: string;
  /** The phase it comes right after (id or name); null: first; absent: last. */
  readonly after?: string | null;
  /** Default `phase-<name>`. */
  readonly id?: string;
}

function phaseSlug(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `phase-${slug || "new"}`;
}

/** A phase name or position depends on the project's complete phase order, even for one wall. */
function withPhaseOrder<T>(ctx: ScriptContext, helper: string, read: (model: ModelState) => T): T {
  return onWorking(ctx, helper, (model) => {
    const slice = sliceOf(ctx);
    if (!slice || !sliceHoldsAll(slice, "organization")) {
      throw new ScriptReadError(`${helper} needs the saved phase order. Include "organization" in reads.kinds along with the elements to check.`);
    }
    return read(model);
  });
}

/** A live phase by id, else by name (case-insensitive); refused in words, listing the phases, when neither matches. */
function phaseIdIn(model: ModelState, ref: string): string {
  const org = organizationOf(model);
  if (org.phaseIndex.has(ref)) return ref;
  const low = ref.trim().toLowerCase();
  const byName = org.phases.find((p) => p.entry.name.trim().toLowerCase() === low);
  if (byName) return byName.id;
  throw new ScriptRunError(`There is no phase "${ref}". The phases, in order: ${org.phases.map((p) => `${p.entry.name} (${p.id})`).join(", ")}. Read them with reads: { kinds: ["organization"] } or { all: true }.`);
}

type ScriptAssemblyLayer = { readonly materialId: string; readonly thickness: Measure };
type AssemblyThermalOptions = {
  readonly includeAirFilms?: boolean;
  /** Stop the script when the assembly has a layer without thermal data, or no layer thicker than 0 mm, instead of returning null R and U. */
  readonly requireComplete?: boolean;
};

/** Refuses an assembly `building.assemblyThermal` can't rate, naming every layer at fault. */
function refuseIncompleteAssembly(summary: AssemblyThermalSummary, readsProject: boolean): void {
  if (summary.totalThicknessMm === 0) {
    throw new ScriptRunError("building.assemblyThermal: the assembly has no layer thicker than 0 mm, so it has no R-value of its own. Supply at least one.");
  }
  if (summary.missingLayers.length === 0) return;
  const needsCtx = !readsProject && summary.missingLayers.some((m) => m.missing === "material" && m.materialId.startsWith("project."));
  throw new ScriptRunError(
    `building.assemblyThermal: incomplete assembly, no R-value or U-value: ${summary.missingLayers.map(assemblyMissingLayerWords).join("; ")}. ` +
      (needsCtx
        ? "To read the model's own project.… materials, pass ctx first: building.assemblyThermal(ctx, layers, opts)."
        : "building.materials(ctx) lists each material's thermalConductivityWPerMK."),
  );
}

/** `building.assemblyThermal`: layers alone (add-on materials), or the script's ctx first with layers or a layer set id. */
interface AssemblyThermalFn {
  (layers: readonly ScriptAssemblyLayer[], opts?: AssemblyThermalOptions): AssemblyThermalSummary;
  (ctx: ScriptContext, layersOrLayerSetId: readonly ScriptAssemblyLayer[] | string, opts?: AssemblyThermalOptions): AssemblyThermalSummary;
}

function assemblyThermal(
  first: ScriptContext | readonly ScriptAssemblyLayer[],
  second?: readonly ScriptAssemblyLayer[] | string | AssemblyThermalOptions,
  third?: AssemblyThermalOptions,
): AssemblyThermalSummary {
  const withCtx = !Array.isArray(first) && mayBeScriptContext(first);
  const ctx = withCtx ? (first as ScriptContext) : undefined;
  const subject = withCtx ? second : first;
  const opts = (withCtx ? third : second) as AssemblyThermalOptions | undefined;
  const elements = ctx ? onWorkingIfAny(ctx, (model) => model.elements) : undefined;
  const thermalOpts = { ...(opts?.includeAirFilms !== undefined ? { includeAirFilms: opts.includeAirFilms } : {}), ...(elements ? { elements } : {}) };
  let assembly: MaterialLayerSet;
  if (typeof subject === "string") {
    const set = ctx ? (onWorkingIfAny(ctx, (model) => layerSetIn(model.elements, subject)) ?? layerSetIn(undefined, subject)) : layerSetIn(undefined, subject);
    if (!set) {
      throw new ScriptRunError(`building.assemblyThermal: unknown layer set "${subject}". List them with rendering.layerSets(ctx); save one with rendering.defineLayerSet(ctx, …).`);
    }
    assembly = set;
  } else if (Array.isArray(subject)) {
    const layers = (subject as readonly ScriptAssemblyLayer[]).map((l, i) => ({ materialId: l.materialId, thicknessMm: mm(l.thickness, `Layer ${i + 1} thickness`) }));
    assembly = { id: "script-assembly", layers };
  } else {
    throw new ScriptRunError("building.assemblyThermal takes layers ([{ materialId, thickness }]), or ctx then layers or a layer set id.");
  }
  // A negative thickness would otherwise disappear from the thermal sum.
  if (opts?.requireComplete && assembly.layers.length > 0) {
    const checked = readMaterialLayerSet(assembly);
    if (!checked.ok) throw new ScriptRunError(`building.assemblyThermal: ${checked.reason}.`);
  }
  const summary = assemblyThermalSummary(assembly, thermalOpts);
  if (opts?.requireComplete) refuseIncompleteAssembly(summary, elements !== undefined);
  return summary;
}

/** What a steel beam prints on a framing plan, as `building.annotateBeam` takes it. */
export interface BeamAnnotationSpec {
  /** Kips at the start end; null clears it (unknown, never zero). */
  readonly reactionStart?: number | null;
  readonly reactionEnd?: number | null;
  /** Where the reactions came from. Kept in the model, never printed. */
  readonly reactionSource?: string | null;
  readonly studs?: number | null;
  /** Printed `C=3/4"`; null clears it. */
  readonly camber?: Measure | null;
  readonly gradeNote?: string | null;
  readonly startConnection?: "moment" | "shear" | null;
  readonly endConnection?: "moment" | "shear" | null;
  readonly tosReference?: string | null;
}
const BEAM_ANNOTATION_OPTIONS: ReadonlySet<string> = new Set(["reactionStart", "reactionEnd", "reactionSource", "studs", "camber", "gradeNote", "startConnection", "endConnection", "tosReference"]);

/** What a steel column prints on a framing plan, as `building.annotateColumn` takes it. */
export interface ColumnAnnotationSpec {
  readonly footing?: string | null;
  readonly basePlate?: string | null;
  readonly basePlateSize?: string | null;
  readonly note?: string | null;
  readonly gradeNote?: string | null;
}
/** Which way a structural deck runs and what its tag says, as `building.annotateDeck` takes it. */
export interface DeckAnnotationSpec {
  /**
   * Say what an ordinary slab is, so its deck can be noted. `roof_deck` or `floor_deck`: bare steel deck, which changes
   * its class. `slab_on_deck`: a concrete slab cast on metal deck, which stays the slab it is. Refused where the slab's
   * own material, layers or bars say otherwise. Nothing is ever taken to be a deck without it.
   */
  readonly as?: DeckStatement;
  /** The way the deck spans, degrees: 0 left to right on the plan, 90 up it. Its supports and loads follow. */
  readonly spanDirectionDeg?: number;
  readonly profile?: string | null;
  readonly gauge?: string | null;
  readonly deckType?: string | null;
  /** The sheet its general notes are on. */
  readonly reference?: string | null;
  readonly instructions?: string | null;
  /** The deck's own weight and what it always carries, lb per sq ft. Both count as dead load. */
  readonly selfWeightPsf?: number | null;
  readonly superimposedDeadPsf?: number | null;
  /** The allowable total uniform load, lb per sq ft, and the span it is for, from the maker's table. */
  readonly allowableLoadPsf?: number | null;
  readonly maxSpan?: Measure | null;
  /** The table those came from. Without it the deck is reported as not checked. */
  readonly capacitySource?: string | null;
}
/** A bare steel deck over an area, as `building.metalDeck` takes it. */
export interface MetalDeckSpec extends Omit<DeckAnnotationSpec, "spanDirectionDeg" | "as"> {
  readonly level: string;
  readonly points: readonly PlanPoint[];
  readonly holes?: readonly (readonly PlanPoint[])[];
  /** The way it spans, degrees: 0 left to right on the plan, 90 up it. */
  readonly spanDirectionDeg: number;
  /** The deck's depth; 1 1/2 in. without one. */
  readonly depth?: Measure;
  /** The use its live load comes from, e.g. `struct.roof_ordinary`. */
  readonly occupancy?: string;
  readonly baseOffset?: Measure;
  readonly id?: string;
  readonly mark?: string;
}
/** How a concrete slab's plan note reads, as `building.annotateSlab` takes it. */
export interface SlabAnnotationSpec {
  /** `full` (the default), `short` (thickness and reinforcement alone) or `mark` (the slab type's mark, for a legend). */
  readonly tag?: "full" | "short" | "mark";
  readonly barSize?: string | null;
  readonly barSpacing?: Measure | null;
  readonly barDirection?: "EW" | "N-S" | "E-W" | null;
  readonly barLayer?: "top" | "bottom" | "both" | null;
  /** The sheet the general notes are on. */
  readonly reference?: string | null;
  /** Your own wording after the reinforcement, in place of the standard one. */
  readonly notes?: string | null;
  readonly instructions?: string | null;
  /** Whether it bears on the ground; null goes back to what the model shows. */
  readonly onGrade?: boolean | null;
}
const SLAB_ANNOTATION_OPTIONS: ReadonlySet<string> = new Set(["tag", "barSize", "barSpacing", "barDirection", "barLayer", "reference", "notes", "instructions", "onGrade"]);
const DECK_ANNOTATION_OPTIONS: ReadonlySet<string> = new Set(["as", "spanDirectionDeg", "profile", "gauge", "deckType", "reference", "instructions", "selfWeightPsf", "superimposedDeadPsf", "allowableLoadPsf", "maxSpan", "capacitySource"]);
const METAL_DECK_OPTIONS = knownOptionKeys<MetalDeckSpec>({ level: true, points: true, holes: true, spanDirectionDeg: true, depth: true, occupancy: true, baseOffset: true, id: true, mark: true, profile: true, gauge: true, deckType: true, reference: true, instructions: true, selfWeightPsf: true, superimposedDeadPsf: true, allowableLoadPsf: true, maxSpan: true, capacitySource: true });
const COLUMN_ANNOTATION_OPTIONS: ReadonlySet<string> = new Set(["footing", "basePlate", "basePlateSize", "note", "gradeNote"]);

const GROUP_REVIEW_OPTIONS = knownOptionKeys<{ ids: readonly string[]; group: string }>({ ids: true, group: true });
const PHASE_REVIEW_OPTIONS = knownOptionKeys<{ ids: readonly string[]; phase: string | null }>({ ids: true, phase: true });
const FIELD_REVIEW_OPTIONS = knownOptionKeys<{ ids: readonly string[]; field: string; value: FieldReviewValue }>({ ids: true, field: true, value: true });

function reviewScopeIssue(ctx: ScriptContext): string | null {
  const slice = sliceOf(ctx);
  if (slice?.areaOnly) return "Review the whole model without a level or zone filter so all selected elements and locks are visible.";
  return slice?.complete === true ? null : "Include all model kinds (set reads: { all: true }) so the review sees phase order and the current group, category and element locks.";
}

export type { ValueBasisInput, ValueBasisResult, ValueBasisWrite, ValueRef } from "./kit-value-basis";
const PHASE_OPTIONS = knownOptionKeys<PhaseSpec>({ name: true, after: true, id: true });
const SET_PHASES_OPTIONS = knownOptionKeys<Parameters<typeof building.setPhases>[2]>({ created: true, demolished: true });
const MOVE_WALL_OPTIONS = knownOptionKeys<NonNullable<Parameters<typeof building.moveWall>[3]>>({ disjoin: true });
const SET_SECTION_OPTIONS = knownOptionKeys<NonNullable<Parameters<typeof building.setSection>[3]>>({ width: true });
const HEAD_CONTACT_OPTIONS = knownOptionKeys<Parameters<typeof building.columnHeadContact>[1]>({ columnId: true, targetId: true, clearance: true, id: true });
const SITE_CRS_OPTIONS = knownOptionKeys<SiteCrsSpec>({
  crsCode: true, crsLabel: true, horizontalDatum: true, verticalDatum: true, linearUnit: true, gridScaleFactor: true, benchmarks: true,
  projectBaseElevation: true,
});
const BENCHMARK_OPTIONS = knownOptionKeys<SiteBenchmarkSpec>({ id: true, name: true, elevation: true, easting: true, northing: true, description: true });
const SITE_LOCATION_OPTIONS = knownOptionKeys<SetSiteLocationSpec>({ location: true, climate: true, designConditions: true });
const LOCATION_OPTIONS = knownOptionKeys<SiteLocationSpec>({ latitudeDeg: true, longitudeDeg: true, elevation: true, timeZoneOffsetHours: true, label: true });
const DESIGN_CONDITION_OPTIONS = knownOptionKeys<SiteDesignConditionSpec>({
  id: true, label: true, season: true, basis: true, dryBulb: true, wetBulb: true, dewPoint: true, enthalpy: true, enthalpyBtuLb: true,
  relativeHumidity: true, dailyRange: true, month: true, day: true, windSpeed: true, windDirectionDeg: true, skyClearness: true,
});
const TILE_CENTER_OPTIONS = knownOptionKeys<NonNullable<Parameters<typeof building.ceilingTileCenter>[3]>>({ deviceWidth: true, deviceDepth: true });
const LOAD_TEMPLATE_OPTIONS = knownOptionKeys<LoadTemplateSpec>({ key: true, name: true, description: true, items: true, sourceGroupId: true, replaces: true });
const LOAD_TEMPLATE_ITEM_OPTIONS = knownOptionKeys<LoadTemplateItemSpec>({ connectionType: true, count: true, service: true, label: true, values: true });
const PLACE_LOADS_OPTIONS = knownOptionKeys<PlaceTemplateLoadsSpec>({ template: true, instances: true });
const LOAD_INSTANCE_OPTIONS = knownOptionKeys<TemplateLoadInstanceSpec>({
  id: true, anchor: true, service: true, count: true, servedBy: true, values: true, mark: true, note: true,
});
type LoadAnchorOf<K extends TemplateLoadAnchorSpec["kind"]> = Extract<TemplateLoadAnchorSpec, { readonly kind: K }>;
const LOAD_ANCHOR_OPTIONS = {
  none: knownOptionKeys<LoadAnchorOf<"none">>({ kind: true }),
  space: knownOptionKeys<LoadAnchorOf<"space">>({ kind: true, space: true }),
  zone: knownOptionKeys<LoadAnchorOf<"zone">>({ kind: true, zone: true }),
  run_end: knownOptionKeys<LoadAnchorOf<"run_end">>({ kind: true, hostId: true, port: true }),
  point: knownOptionKeys<LoadAnchorOf<"point">>({ kind: true, level: true, at: true }),
  part: knownOptionKeys<LoadAnchorOf<"part">>({ kind: true, partId: true, connector: true }),
};
/** An anchor whose options are checked, with the kind they were checked for. Placing uses that kind, so it is read only once. */
type CheckedAnchor = { [K in TemplateLoadAnchorSpec["kind"]]: { readonly kind: K; readonly spec: LoadAnchorOf<K> } }[TemplateLoadAnchorSpec["kind"]];
function checkedAnchor(anchor: TemplateLoadAnchorSpec): CheckedAnchor {
  const label = "placeTemplateLoads anchor";
  if (typeof anchor !== "object") throw new ScriptRunError(`building.placeTemplateLoads: an anchor is an object with a kind, such as { kind: "none" }; got ${JSON.stringify(anchor)}.`);
  const kind = anchor.kind;
  // A list such as ["none"] would pass as the name "none".
  if (typeof kind !== "string" || !Object.hasOwn(LOAD_ANCHOR_OPTIONS, kind)) {
    // A misspelt `kind` is named like any other option.
    assertKnownOptions(anchor, new Set(Object.values(LOAD_ANCHOR_OPTIONS).flatMap((keys) => [...keys])), label);
    throw new ScriptRunError(`building.placeTemplateLoads: an anchor's kind must be one of ${Object.keys(LOAD_ANCHOR_OPTIONS).join(", ")}; got ${typeof kind === "string" ? JSON.stringify(kind) : "something other than text"}.`);
  }
  assertKnownOptions(anchor, LOAD_ANCHOR_OPTIONS[kind], label);
  return { kind, spec: anchor } as CheckedAnchor;
}

export const building = {
  /**
   * Record where one value (`key`, as the record stores it: `height`, `architecture.risers`) or a whole record came
   * from: a registered rung (`assumed`, `rule_of_thumb`, `calculated`, `measured`, `field_verified` …), an optional
   * source (person, agent, calc, vendor_doc, survey, lidar, old_drawings) with a reference, a confidence and a time.
   * `basis: null` clears that entry only. Stages `set_element_basis`, refused where the model server is older.
   */
  setValueBasis,
  /**
   * Work out a value from model inputs (`{ elementId, key }`) and earlier results, and return it with every input's
   * basis, the weakest rung, the placeholders (`assumed`) it depends on, what is not recorded, and a summary in words.
   * A measured value on a placeholder record still names the placeholder. Writes nothing.
   */
  valueBasisResult,
  /** Record the flag and its evidence together. Replacing an existing decision requires its exact id. */
  setSprinklered(ctx: ScriptContext, spec: SprinkleredSpec, replaceId?: string): string {
    const current = readSprinklered(ctx);
    if (current.status === "conflict") throw new ScriptRunError("Resolve the conflicting sprinklered decisions before recording another.");
    if ((current.determinationId ?? undefined) !== replaceId) {
      throw new ScriptRunError("Read checks.sprinklered and pass the current determinationId to replace an existing decision.");
    }
    const decision = sprinkleredDecision(spec);
    return replaceId
      ? ctx.decisions.supersede({ determinationId: replaceId, ...decision })
      : ctx.decisions.record(decision);
  },
  /** Review or stage one type-default mounted part on a different native storey wall. */
  storeyWallFacePartCopy,
  /**
   * An element's classification codes: its own, then its type's for every system it doesn't code itself, each with
   * `from` (instance or type), the list's name and version, and the code's title only when a loaded list holds it.
   * IFC keeps the type's codes on its type object even when the instance has its own override. Set codes
   * with ctx.edit({ type: "set_classification", elementIds, system, code }). Reads the model only.
   */
  classification(ctx: ScriptContext, elementId: string): ClassificationRead {
    return classificationOf(ctx, elementId);
  },
  /** Read the exact native delete outcome and known direct relationships without deleting anything. */
  previewSpaceDelete(ctx: ScriptContext, spaceId: string, expected?: SpaceRejoinSnapshot): SpaceDeletePreview {
    return previewSpaceDelete(ctx, spaceId, expected);
  },
  /** Measure only explicitly selected saved native levels; no current script edits. */
  levelAreaCoverage(ctx: ScriptContext, input: SavedLevelCoverageSpec): SavedLevelCoverage {
    return onWorking(ctx, "building.levelAreaCoverage", (model) => {
      const slice = onUneditedInput(ctx, "building.levelAreaCoverage", (saved, source) => saved === model ? source : undefined);
      const snapshot = { modelId: model.modelId, revision: model.revision };
      if (!slice || slice.modelId !== snapshot.modelId || slice.revision !== snapshot.revision) {
        return { state: "not_checked", reason: "Read a saved model without proposing edits in the same script.", ids: [], snapshot };
      }
      if (input.expected && (input.expected.modelId !== snapshot.modelId || input.expected.revision !== snapshot.revision)) {
        return { state: "not_checked", reason: "The model or saved revision changed. Select the level evidence again.", ids: [], snapshot };
      }
      // Match ctx.model.levels() declarations even when IDs happen to cover this snapshot.
      if (!sliceHoldsAll({ reads: slice.reads }, "level")) {
        return { state: "not_checked", reason: "The native levels are not in this read. Add reads.levels.", ids: [], snapshot };
      }
      return { ...nativeLevelCoverage((id) => ctx.model.find(id), ctx.model.levels().filter((el) => el.kind === "level"), input), snapshot };
    });
  },

  /** Copies parts, runs, fittings (hosted taps included) and ceilings or soffits to other levels as one edit: typical floors. Links inside the set are rewired; links leaving it are reported as open ends. */
  copyToLevels,
  /** A linked model's walls, exterior doors and windows, rooms, floor and roof on one level, drawn as native analytical stand-ins (`analytical.stand_in`) so loads and the energy model have a closed shell. Reports what it left out, merged, moved and could not close. */
  thermalShellFromLink,
  readCampusFootprints,
  scaffoldCampus,
  readCampusDisciplineHandoff,
  /** Review named handling routes and equipment against saved plan footprints. */
  materialFlow,
  /** Rooftop equipment & roof interface handoff on a saved revision: net roof plan area minus openings, reservations, equipment footprints, curb/penetration status, and pinned mass or weight. Read-only. */
  roofInterface,
  /** Pad, anchor & foundation interface handoff on a saved revision: modeled pads, anchor assemblies & offsets, site coordinates only when CRS + vertical datum are defined, signed reactions, and basis gaps. Read-only. */
  foundationHandoff,
  /** Routes a person can take across one level past what stands there, each checked exactly: length, narrowest width and what bounds it. Read-only. */
  pathOfTravel,
  pathOfTravelInPhases,
  /** Measures a route you give across one level with the same exact check: length, narrowest width, doors passed, and every leg that hits something. Read-only. */
  measurePathOfTravel,
  /** What a layout in one room works round: outline, doors with their swings and clear paths, windows, what stands on the floor, and keep-clear zones with what stands in each. Read-only. */
  roomConstraints,
  checkLayout,
  /** Finds places for stated items in one room that leave their clear floor open, or says what stopped it. Read-only: place the pieces you accept with building.furniture. */
  proposeLayout,
  furnitureList,
  sunHours,
  /** Checks FF&E values (tag, vendor, item code, finish, fabric, the vendor's size, lead time and source) and keys them by parameter, to store on a furniture element type or placed library part. */
  ffeValues,
  /** The FF&E schedule of furniture and placed FF&E library parts: one row per item with sourceKind, quantity, inferred rooms, values, lead time and long-lead status, blanks counted. Read-only. */
  ffeSchedule,
  /** Unique stated finishes aggregated across scheduled FF&E items (furniture and placed library parts), with vendors, tags, item codes, rooms, quantities and missing-finish warnings. Read-only. */
  ffeFinishLegend,
  /** For named pairs of spaces, what lies between them on plan and whether a door or open opening crosses it, checked as required, preferred or prohibited. Read-only. */
  spaceAdjacency,
  /** Counts and measures the supplied spaces per space use against a brief's counts and areas. Read-only. */
  roomProgramComparison,
  turningSpace,
  /** Daylight factor and illuminance per room on a workplane grid, overcast or sunny from the site and a date and time; rooms it can't study listed with why. Read-only. */
  daylight,
  compareMaterialFlowAlternatives,
  /**
   * Checked dimensions, axis slopes, rectangular 3D members and section intersections. No model edit.
   * Optional `envelopes` outline floors and flat, shed or multi-plane covers by grid-station corners; each section
   * then lists where it crosses them (`envelopeCuts`, one run per plane of a multi-plane cover). Optional
   * `envelopeWalls` declare perimeter or selected edge walls along declared envelope outlines (standing on a floor
   * top or explicit base, and rising to a height, elevation, or declared cover underside); each section then lists
   * where it crosses or runs along them (`envelopeWallCuts`). A concave cover, a notched plane, planes that meet at
   * a step, or a provisional entry stays reference only.
   */
  previewAssetBasis(basis: AssetDesignBasis) {
    return generateAssetBasis(basis);
  },
  /** Compare revisions of one design basis by stable ID. A registered frame change is reported separately. */
  compareAssetBases(previous: AssetDesignBasis, revised: AssetDesignBasis) {
    return compareAssetBases(previous, revised);
  },
  /**
   * Author fresh native datum lines, specified 3D member candidates, a native slab or flat or shed roof
   * for each placeable envelope (one roof per plane of a multi-plane cover such as a gable or hip), and native walls
   * along declared envelope edges (bound to a cover's underside when `top: { cover }` is used, so shed slopes and
   * gable peaks follow the roof; heights from model zero, stored as offsets from `level`); no approval of engineering.
   * Roofs need the Architecture pack. Reference-only envelopes and walls come back in `envelopeReferenceOnly` and
   * `wallReferenceOnly` with the reason. With `previous` (the basis placed earlier), regenerate only the changed
   * members in place under their stable IDs. `locked` IDs, such as a frame or annex, must come through unchanged or
   * nothing is staged.
   */
  placeAssetBasis(ctx: ScriptContext, basis: AssetDesignBasis, spec: {
    readonly level: string; readonly reviewedSha256: string; readonly previous?: AssetDesignBasis; readonly locked?: readonly string[];
  }) {
    assertKnownOptions(spec, ASSET_BASIS_OPTIONS, "placeAssetBasis");
    const proof = generateAssetBasis(basis);
    if (proof.sha256 !== spec.reviewedSha256) throw new ScriptRunError("The design basis changed since review. Preview the new revision before placing datum lines.");
    if (spec.previous) {
      const members = regenerateAssetMembers(ctx, generateAssetBasis(spec.previous), proof, levelOf(ctx, spec.level), spec.locked);
      return { gridIds: [] as string[], placed: [] as string[], envelopes: [] as string[], envelopeReferenceOnly: [] as AssetEnvelopeReferenceOnly[], walls: [] as string[], wallReferenceOnly: [] as AssetEnvelopeWallReferenceOnly[], ...members, proof };
    }
    const levelId = levelOf(ctx, spec.level);
    const grids = assetDatumCommands(proof, levelId);
    return { gridIds: grids.map((grid) => grid.elementId), ...placeAssetMembers(ctx, proof, levelId, grids), regenerated: [] as string[], retained: [] as string[], locked: [] as string[], changed: [] as string[], proof };
  },
  /** Sets the model's display unit system (`"imperial"` or `"metric"`). No-op when the model already uses `unitSystem`; otherwise emits `set_model_unit_system`. */
  setUnitSystem(ctx: ScriptContext, unitSystem: "imperial" | "metric"): void {
    if (unitSystem !== "imperial" && unitSystem !== "metric") {
      throw new ScriptRunError(`Unknown unitSystem "${String(unitSystem)}". Expected "imperial" or "metric".`);
    }
    const current = onWorkingIfAny(ctx, (model) => unitSystemOf(model)) ?? "imperial";
    if (current === unitSystem) return;
    ctx.edit({ type: "set_model_unit_system", expected: current, unitSystem });
  },
  /** Sets projected CRS, horizontal/vertical datum, linear unit (`m`, `ft`, `ftUS`), grid scale factor, and survey benchmarks on the project site. Pass `null` to clear. */
  setSiteCrs(ctx: ScriptContext, spec: SiteCrsSpec | null): void {
    if (spec === null) {
      ctx.edit({ type: "set_site_crs", crs: null });
      return;
    }
    assertKnownOptions(spec, SITE_CRS_OPTIONS, "setSiteCrs");
    const crs: SiteCrs = {
      ...(spec.crsCode !== undefined ? { crsCode: spec.crsCode } : {}),
      ...(spec.crsLabel !== undefined ? { crsLabel: spec.crsLabel } : {}),
      ...(spec.horizontalDatum !== undefined ? { horizontalDatum: spec.horizontalDatum } : {}),
      ...(spec.verticalDatum !== undefined ? { verticalDatum: spec.verticalDatum } : {}),
      ...(spec.linearUnit !== undefined ? { linearUnit: spec.linearUnit } : {}),
      ...(spec.gridScaleFactor !== undefined ? { gridScaleFactor: spec.gridScaleFactor } : {}),
      ...(spec.benchmarks !== undefined
        ? {
            benchmarks: spec.benchmarks.map((b) => {
              assertKnownOptions(b, BENCHMARK_OPTIONS, "setSiteCrs benchmark");
              return {
                id: b.id,
                name: b.name,
                elevationMm: mm(b.elevation, `Benchmark ${b.name} elevation`),
                ...(b.easting !== undefined ? { eastingMm: mm(b.easting, `Benchmark ${b.name} easting`) } : {}),
                ...(b.northing !== undefined ? { northingMm: mm(b.northing, `Benchmark ${b.name} northing`) } : {}),
                ...(b.description !== undefined ? { description: b.description } : {}),
              };
            }),
          }
        : {}),
    };
    if (spec.projectBaseElevation === undefined) {
      ctx.edit({ type: "set_site_crs", crs });
      return;
    }
    const site = onWorking(ctx, "building.setSiteCrs", (model) => {
      const slice = sliceOf(ctx);
      if (slice && !sliceHoldsAll(slice, "site") && !model.elements[SITE_ID] && spec.verticalDatum) {
        throw new ScriptReadError('building.setSiteCrs needs the site to set projectBaseElevation. Add "site" to reads.kinds.');
      }
      return siteOf(model);
    });
    const datum = spec.verticalDatum ?? site.crs?.verticalDatum;
    if (!datum?.trim() || /[\r\n]/.test(datum)) throw new ScriptRunError("building.setSiteCrs: projectBaseElevation needs a verticalDatum.");
    // set_project_origin takes the shared elevation of the base point. The
    // point may have been moved vertically away from project zero.
    const elevation = mm(spec.projectBaseElevation, "Project zero elevation") + site.basePoint.z;
    if (!Number.isFinite(elevation)) throw new ScriptRunError("building.setSiteCrs: projectBaseElevation must be finite.");
    if (siteCrsWouldChange(site.crs, crs)) ctx.edit({ type: "set_site_crs", crs });
    if (Math.abs(site.basePointShared.elevation - elevation) > 1e-6) {
      ctx.edit({ type: "set_project_origin", mode: "relocate_project", shared: { ...site.basePointShared, elevation } });
    }
  },
  /** Compares a received survey control list (CSV) with the site's saved benchmarks: matches, differs, new_point or not_comparable per point. Read only. */
  reviewSurveyControl,
  /** Stages one benchmark from a new_point row of reviewSurveyControl, keeping the site's frame and other benchmarks. */
  addSurveyBenchmark,
  /** Reads a terrain surface at each saved site benchmark: agrees, differs, or not_comparable with the reason. Never compares two height datums. Read only. */
  compareBenchmarksWithTerrain: compareBenchmarksTerrain,
  /** Reads the project site's projected CRS, datum, grid scale factor, and benchmarks (`null` if unset). */
  siteCrs(ctx: ScriptContext): SiteCrs | null {
    return onWorking(ctx, "building.siteCrs", (model) => siteOf(model).crs ?? null);
  },
  /** Samples elevation and slope at `(x, y)` on registered terrain/grading surfaces (`null` outside coverage). */
  surfaceElevation(ctx: ScriptContext, spec: SurfaceElevationSpec): SurfaceSample | null {
    const xMm = mm(spec.x, "Surface query x");
    const yMm = mm(spec.y, "Surface query y");
    return onWorking(ctx, "building.surfaceElevation", (model) =>
      querySurfaceElevation(model.elements, xMm, yMm, {
        ...(spec.elementId !== undefined ? { elementId: asElementId(spec.elementId) } : {}),
        ...(spec.kinds !== undefined ? { kinds: spec.kinds } : {}),
        ...(spec.pick !== undefined ? { pick: spec.pick } : {}),
      }),
    );
  },
  /** A room (number, name, outline) on a level, as the architect's room: what receptacle spacing, room schedules and room templates read. Returns its id. */
  room(ctx: ScriptContext, spec: RoomSpec): string {
    assertKnownOptions(spec, ROOM_OPTIONS, "room");
    const roomId = spec.id ?? ctx.id("room");
    ctx.edit({
      type: "add_architecture", levelId: levelOf(ctx, spec.level), walls: [], openings: [], casework: [],
      rooms: [{
        roomId, number: spec.number, name: spec.name,
        outline: spec.outline.map((p, i) => planMm(p, `Room corner ${i + 1}`)),
        ...(spec.height !== undefined ? { heightMm: mm(spec.height, "Room height") } : {}),
      }],
    });
    return roomId;
  },
  /** Changes an existing room's number, name, or both in place, keeping its id, outline, tags, and history. Call multiple times in one script to renumber or swap rooms in one atomic step and one undo. */
  editRoom(ctx: ScriptContext, roomId: string, changes: RoomEditSpec): void {
    assertKnownOptions(changes, ROOM_EDIT_OPTIONS, "editRoom");
    const command: EditRoom = {
      type: "edit_room",
      roomId,
      ...(changes.number !== undefined ? { number: changes.number } : {}),
      ...(changes.name !== undefined ? { name: changes.name } : {}),
    };
    ctx.edit(command);
  },
  /**
   * Read only. Finds unclaimed/overlapping plan area on one slab of any straight-edged outline (notched, with openings, diagonal or sloped), considering only the supplied rooms.
   * Mode `"horizontal_contact"` counts a room only when its modeled floor is at the slab's flat top, on any level.
   * With `budget: { targets: [{ roomId, area }], reserve? }`, also sets the slab's net plan area against each room's target and the reserve.
   */
  floorRoomCoverage(ctx: ScriptContext, slabId: string, roomIds: readonly string[], options?: FloorRoomCoverageMode | FloorRoomCoverageOptions): FloorRoomCoverage {
    let mode: unknown = "plan";
    let budget: FloorAreaBudgetInput | undefined;
    if (typeof options === "string") mode = options;
    else if (options !== undefined) {
      if (!isRecord(options)) throw new ScriptRunError('building.floorRoomCoverage: give a mode string or an object with a mode.');
      assertKnownOptions(options, FLOOR_ROOM_COVERAGE_OPTIONS, "floorRoomCoverage");
      const { mode: requested = "plan" } = options;
      mode = requested;
      if (options.budget !== undefined) {
        const problem = floorAreaBudgetProblem(options.budget);
        if (problem) throw new ScriptRunError(`building.floorRoomCoverage budget: ${problem} For example { targets: [{ roomId: "sp-204", area: units.of("area", 78, "ft2") }], reserve: units.of("area", 4, "ft2") }.`);
        budget = options.budget as FloorAreaBudgetInput; // Its shape was just checked.
      }
    }
    if (mode !== "plan" && mode !== "horizontal_contact") {
      throw new ScriptRunError(`building.floorRoomCoverage: mode must be "plan" or "horizontal_contact", not ${JSON.stringify(mode)}.`);
    }
    const slice = sliceOf(ctx);
    if (!slice || (!slice.reads.levels && !slice.reads.all)) {
      return { status: "not_checked", slabId, reason: "Set reads.levels to true so room and slab levels can be compared.", excluded: [] };
    }
    return onWorking(ctx, "building.floorRoomCoverage", (model) => {
      // A cut hosted on the slab changes its floor. Its record must be in the read to be seen.
      const missing = slabCutKinds().filter((kind) => !sliceHoldsAll(slice, kind));
      if (missing.length) {
        return { status: "not_checked", slabId, reason: `Add ${missing.join(", ")} to reads.kinds, or use reads.all, so cuts hosted on the slab are seen.`, excluded: [] };
      }
      return floorRoomCoverage(model.elements, slabId, roomIds, ctx.model.levels().filter((el) => el.kind === "level"), mode, unitSystemOf(model), budget);
    });
  },
  /** Traces one space's values and named native section surfaces at a probe point, without editing. */
  roomAssemblyProvenance(ctx: ScriptContext, spec: RoomAssemblySpec): RoomAssemblyReport {
    const point = planMm(spec.at, "Room assembly probe");
    return onWorking(ctx, "building.roomAssemblyProvenance", (model) => readRoomAssembly(model.elements, spec, point, sliceOf(ctx)?.complete === true));
  },
  /**
   * The floor or roof under an element or point, the ceiling and roof over
   * it, and the structure above, each with its height (mm) and where it came
   * from. Reads both this model's surfaces and any linked sources attached to the run.
   */
  surfacesAt(ctx: ScriptContext, target: SurfacesTargetSpec): Extract<SurfacesAtResult, { ok: true }> {
    const linked = sliceOf(ctx)?.linkedSources ?? [];
    const result = onWorking(ctx, "building.surfacesAt", (model) =>
      surfacesAt(
        model,
        "element" in target
          ? { elementId: asElementId(target.element) }
          : { point: planMm(target.at, "Point"), ...(target.level ? { levelId: asElementId(levelOf(ctx, target.level)) } : {}), ...(target.elevation ? { elevationMm: mm(target.elevation, "Elevation") } : {}) },
        linked,
      ),
    );
    if (!result.ok) throw new ScriptRunError(result.reason);
    const unread = unreadLinksWords(sliceOf(ctx)?.linkedUnread);
    return unread ? { ...result, notes: [...result.notes, unread] } : result;
  },
  /** What syncing levels to these storeys would do (add, update, match, unchanged), without changing anything. */
  levelSyncPlan(ctx: ScriptContext, spec: LevelSyncSpec): LevelSyncPlan {
    const storeys = storeysOf(ctx, spec);
    return onWorking(ctx, "building.levelSyncPlan", (model) => planLevelSync(model, spec.reference, storeys));
  },
  /**
   * Adds a construction phase right after another (`after`: its id or name; null: first; absent: last) and returns its id
   * (`id`, default `phase-<name>`). When it lands before phases that already hold work, the preview says so in a report:
   * a view set to it won't draw that work, and anything that already exists belongs in an earlier phase (`building.setPhases`).
   * Site context the add-ons mark as existing conditions (a parcel, setback or easement zone, an existing-ground surface) is
   * created in the first phase already, so it stays visible in every phase after.
   */
  createPhase(ctx: ScriptContext, spec: PhaseSpec): string {
    assertKnownOptions(spec, PHASE_OPTIONS, "createPhase");
    const id = spec.id ?? phaseSlug(spec.name);
    // The preview counts work in every later phase. Check completeness before staging the edit.
    const after = onCompleteWorking(ctx, "building.createPhase", (model) =>
      spec.after === undefined || spec.after === null ? spec.after : phaseIdIn(model, spec.after),
    );
    ctx.edit({ type: "create_phase", phaseId: id, name: spec.name, ...(after !== undefined ? { after } : {}) });
    const hidden = onWorking(ctx, "building.createPhase", (model) => {
      const org = organizationOf(model);
      const at = org.phaseIndex.get(id) ?? -1;
      const self = org.phases[at];
      if (!self) return null;
      const earlier = org.phases[at - 1];
      return laterPhaseWorkWarning(spec.name, laterPhaseWork(model, org, id, self.entry.order), earlier ? { id: earlier.id, name: earlier.entry.name } : undefined);
    });
    if (hidden) ctx.report(`Phase "${spec.name}": work its views won't draw`, hidden);
    return id;
  },
  /**
   * Sets the phase elements are created in and, optionally, demolished in (phase ids or names; `demolished: null` clears it),
   * as one set_element_phases edit. A demolition before creation is refused in words.
   */
  setPhases(ctx: ScriptContext, ids: readonly string[], spec: { readonly created?: string; readonly demolished?: string | null }): void {
    assertKnownOptions(spec, SET_PHASES_OPTIONS, "setPhases");
    const [created, demolished] = withPhaseOrder(ctx, "building.setPhases", (model) => [
      spec.created === undefined ? undefined : phaseIdIn(model, spec.created),
      spec.demolished === undefined || spec.demolished === null ? spec.demolished : phaseIdIn(model, spec.demolished),
    ] as const);
    if (created === undefined && demolished === undefined) throw new ScriptRunError("building.setPhases: give created, demolished or both.");
    ctx.edit({ type: "set_element_phases", ids: [...ids], ...(created !== undefined ? { phaseCreated: created } : {}), ...(demolished !== undefined ? { phaseDemolished: demolished } : {}) });
  },
  /**
   * Where each element stands as of one phase (id or name), as a view set to that phase sees it: "new", "existing",
   * "demolished", "temporary" (created and demolished in it), "future" (created later: not drawn) or "gone" (demolished
   * earlier: not drawn). Ids that aren't organized model elements (views, levels, sheets) are left out. Reads only.
   */
  phaseStatus(ctx: ScriptContext, ids: readonly string[], phase: string): Readonly<Record<string, PhaseStatus | "future" | "gone">> {
    return withPhaseOrder(ctx, "building.phaseStatus", (model) => {
      const org = organizationOf(model);
      const at = org.phaseIndex.get(phaseIdIn(model, phase)) ?? 0;
      const out: Record<string, PhaseStatus | "future" | "gone"> = {};
      for (const id of ids) {
        const el = model.elements[id];
        if (!el) throw new ScriptRunError(`building.phaseStatus: ${id} isn't in what the script reads.`);
        if (isOrganized(el)) out[id] = phaseStatusAt(org, el, at);
      }
      return out;
    });
  },
  /** One review of assigning the eligible selected ids to one existing group; does not write. */
  groupAssignmentReview(ctx: ScriptContext, spec: { readonly ids: readonly string[]; readonly group: string }): GroupAssignmentReview {
    assertKnownOptions(spec, GROUP_REVIEW_OPTIONS, "building.groupAssignmentReview");
    const issue = reviewScopeIssue(ctx);
    if (issue) return { ok: false, message: issue };
    return onWorking(ctx, "building.groupAssignmentReview", (model) => previewGroupAssignment(model, spec.ids, spec.group));
  },
  /** One review of changing only Built in on the selected ids: a row and reason for each, and a set_element_phases command for the eligible ones. Does not write. */
  creationPhaseReview(ctx: ScriptContext, spec: { readonly ids: readonly string[]; readonly phase: string }): PhaseFieldReview {
    assertKnownOptions(spec, PHASE_REVIEW_OPTIONS, "building.creationPhaseReview");
    const issue = reviewScopeIssue(ctx);
    if (issue) return { ok: false, message: issue };
    return onWorking(ctx, "building.creationPhaseReview", (model) => previewCreationPhase(model, spec.ids, spec.phase));
  },
  /** One review of setting, or with null clearing, only Demolished in on the selected ids. Does not write. */
  demolitionPhaseReview(ctx: ScriptContext, spec: { readonly ids: readonly string[]; readonly phase: string | null }): PhaseFieldReview {
    assertKnownOptions(spec, PHASE_REVIEW_OPTIONS, "building.demolitionPhaseReview");
    const issue = reviewScopeIssue(ctx);
    if (issue) return { ok: false, message: issue };
    return onWorking(ctx, "building.demolitionPhaseReview", (model) => previewDemolitionPhase(model, spec.ids, spec.phase));
  },
  /**
   * One review of setting, or with null clearing, one registered instance field on up to 64 selected ids: a row and
   * reason for each, and one set_element_values command for the eligible ones, checked to change only that field. Does not write.
   */
  bulkParameterReview(ctx: ScriptContext, spec: { readonly ids: readonly string[]; readonly field: string; readonly value: string | boolean | Measure | null }): InstanceFieldReview {
    assertKnownOptions(spec, FIELD_REVIEW_OPTIONS, "building.bulkParameterReview");
    const issue = reviewScopeIssue(ctx);
    if (issue) return { ok: false, message: issue };
    return onWorking(ctx, "building.bulkParameterReview", (model) => previewInstanceField(model, spec.ids, spec.field, spec.value));
  },
  /** Makes the model's levels match the storeys, as one edit (levels are matched by name and height first). */
  syncLevels(ctx: ScriptContext, spec: LevelSyncSpec): void {
    ctx.edit({ type: "sync_levels", referenceId: spec.reference, storeys: storeysOf(ctx, spec) });
  },

  /** A level at an elevation; returns its id. A level the script read with this name at this elevation is used as it is (a new model starts with "Level 1"). */
  level(ctx: ScriptContext, spec: LevelSpec): string {
    assertKnownOptions(spec, LEVEL_OPTIONS, "level");
    const elevationMm = mm(spec.elevation, "Elevation");
    const existing = existingLevel(ctx, spec.name, elevationMm, spec.id);
    if (existing) return existing;
    const command: CreateLevel = {
      type: "create_level",
      levelId: spec.id ?? ctx.id("level"),
      name: spec.name,
      elevationMm,
      ...(spec.buildingStory !== undefined ? { buildingStory: spec.buildingStory } : {}),
    };
    ctx.edit(command);
    return command.levelId;
  },
  /**
   * Marks a level a building story (true) or a reference datum (false: a
   * ceiling, beam underside, top of steel, roof bearing), over what its name
   * says; null goes back to reading it from the name. Risers routed after this
   * are cut, and their pieces filed, at building stories only, so a branch can
   * be tapped right next to a datum line.
   */
  setBuildingStory(ctx: ScriptContext, level: string, buildingStory: boolean | null): void {
    if (buildingStory !== null && typeof buildingStory !== "boolean") throw new ScriptRunError("building.setBuildingStory takes true (a building story), false (a datum) or null (read it from the level's name).");
    ctx.edit({ type: "update_level", levelId: levelOf(ctx, level), buildingStory });
  },
  /** Whether a level is a building story: its own `buildingStory` when set, else what its name says ("U.S. 4TH FLOOR BEAM", "T.O. STEEL", "Ceiling" are datums). Read the levels (`reads.levels`). */
  isBuildingStory(ctx: ScriptContext, level: string): boolean {
    const id = levelOf(ctx, level);
    const el = ctx.model.find(id);
    if (el?.kind !== "level") throw new ScriptRunError(`building.isBuildingStory: "${level}" isn't a level this script read. Set reads.levels to true.`);
    return isBuildingStoryLevel(el);
  },
  /** A room found from the walls around a point; the kernel refuses an open room in words. Returns the space's id. */
  spaceInWalls(ctx: ScriptContext, spec: SpaceInWallsSpec): string {
    assertKnownOptions(spec, SPACE_IN_WALLS_OPTIONS, "spaceInWalls");
    const unread = unreadBounding(ctx);
    if (unread) {
      const [first] = unread;
      throw new ScriptRunError(
        `building.spaceInWalls traces what bounds the room around the point, but you didn't read ${unread.map((r) => `${r.label.toLowerCase()}s`).join(" or ")}, so this run has none. Add "${first?.kind ?? "wall"}" to reads.kinds${unread.length > 1 ? ` (and ${unread.slice(1).map((r) => `"${r.kind}"`).join(", ")} if those bound it)` : ""}, or draw the walls in the script first.`,
      );
    }
    const use = spec.use !== undefined ? resolveSpaceUse(ctx, spec.use) : undefined;
    const command: SpaceInWalls = {
      type: "place_space_in_walls",
      spaceId: spec.id ?? ctx.id("space"),
      levelId: levelOf(ctx, spec.level),
      seed: planMm(spec.inside, "Point inside the room"),
      ...(spec.number ? { number: spec.number } : {}),
      ...(spec.name ? { name: spec.name } : {}),
      ...(use ? { use } : {}),
    };
    ctx.edit(command);
    if (spec.occupants !== undefined || spec.occupantsBasis !== undefined) {
      ctx.edit({
        type: "edit_space",
        spaceId: command.spaceId,
        ...(spec.occupants !== undefined ? { occupants: spec.occupants } : {}),
        ...(spec.occupantsBasis !== undefined ? { occupantsBasis: spec.occupantsBasis } : {}),
      });
    }
    return command.spaceId;
  },
  /** Names a compartment and puts the rooms you list in it. Returns its id. */
  compartment(ctx: ScriptContext, spec: CompartmentSpec): string {
    return makeCompartment(ctx, spec);
  },
  /** Each compartment's rooms, the walls, doors and windows round them with their fire ratings, and what is beyond. Edits nothing. */
  compartmentReport(ctx: ScriptContext, spec: CompartmentReportSpec = {}): CompartmentReport {
    return reportCompartments(ctx, spec);
  },
  /** Walks ways out that you name stop by stop, stairs included, and measures each or says what is in the way. Edits nothing. */
  egressRoutes(ctx: ScriptContext, spec: EgressRoutesSpec): EgressReport {
    return readEgressRoutes(ctx, spec);
  },
  /** Where the walls and floor of each wet area you name have a membrane, how much has none, and what to look at yourself. Edits nothing. */
  wetAreas(ctx: ScriptContext, spec: WetAreasSpec): WetAreaReport {
    return readWetAreas(ctx, spec);
  },
  /** What goes through each fire-rated wall and floor, and the firestop note typed for it. Edits nothing. */
  ratedCrossings(ctx: ScriptContext, spec: RatedCrossingSpec = {}): RatedCrossingReport {
    return readRatedCrossings(ctx, spec);
  },
  /**
   * Cut a service penetration in a wall, floor slab, or roof where a straight run passes through it, sized to the
   * run's outer envelope (product OD, insulation, and skew across the host thickness) plus clearance on every side.
   * Delegates to `building.wallOpening`, `building.floorOpening`, or `building.roofOpening`.
   */
  penetration(ctx: ScriptContext, spec: ServicePenetrationSpec): ServicePenetrationPlaced {
    return placeServicePenetration(ctx, spec, {
      wallOpening: (c, s) => building.wallOpening(c, s),
      floorOpening: (c, s) => building.floorOpening(c, s),
      roofOpening: (c, s) => building.roofOpening(c, s),
    });
  },
  /** Read-only schedule of every straight service run crossing a wall, floor slab, or roof (rated and unrated), grouped by host. */
  penetrations(ctx: ScriptContext, spec: ServicePenetrationScheduleSpec = {}): ServicePenetrationSchedule {
    return readServicePenetrations(ctx, spec);
  },
  /** One short straight wall extension that closes the room at the point, or why none can be offered. Never writes. */
  wallGapRepairPreview(ctx: ScriptContext, spec: Pick<SpaceInWallsSpec, "level" | "inside">): WallGapRepairPreview {
    assertKnownOptions(spec, WALL_GAP_OPTIONS, "wallGapRepairPreview");
    // A partial slice could hide a second candidate, a hosted opening or a
    // room that opens when the wall moves. Don't infer uniqueness from it.
    if (sliceOf(ctx)?.complete !== true) {
      return { ok: false, message: "This run reads only part of the model. Set reads: { all: true } so all model elements and connections are included before checking for a wall-gap repair." };
    }
    return onWorking(ctx, "building.wallGapRepairPreview", (model) => previewWallGapRepair(model, asElementId(levelOf(ctx, spec.level)), planMm(spec.inside, "Point inside the room")));
  },
  /** Walls along the points (one wall per leg). `closed` joins the last point to the first; `top` runs their tops to a level, the structure above, a ceiling or a roof, `base` stands them on the slab below. */
  walls(ctx: ScriptContext, spec: ChainSpec): ChainHandle {
    assertKnownOptions(spec, CHAIN_OPTIONS, "walls");
    return chain(ctx, "wall", spec);
  },
  /** One wall from `from` to `to`; returns its id. `top` and `base` as for `walls`. */
  wall(ctx: ScriptContext, spec: WallSpec): string {
    assertKnownOptions(spec, WALL_OPTIONS, "wall");
    const { from, to, ...rest } = spec;
    return chain(ctx, "wall", { ...rest, points: [from, to] }).element(1);
  },
  /** A structural concrete wall or stem wall from `from` to `to`: `building.wall` with a structural class, concrete material and the mark, f'c and reinforcement note you type. Returns its id. */
  structuralWall(ctx: ScriptContext, spec: StructuralWallSpec): string {
    assertKnownOptions(spec, STRUCTURAL_WALL_OPTIONS, "structuralWall");
    const { kind, mark, fc, reinforcementNotes, values, material, ...rest } = spec;
    let fcPsi: number | undefined;
    if (fc !== undefined) {
      if (fc.kind !== "stress") throw new Error(`fc is a stress (units.of("stress", 4000, "psi")); the value given is a ${fc.kind}.`);
      fcPsi = Math.round(measureIn(fc, "psi") * 100) / 100;
      if (!(fcPsi > 0)) throw new Error("fc must be greater than zero.");
    }
    const structural: Record<string, string | number | boolean> = {
      ...(mark !== undefined && mark.trim() !== "" ? { [WALL_MARK_KEY]: mark.trim() } : {}),
      ...(fcPsi !== undefined ? { [WALL_FC_KEY]: fcPsi } : {}),
      ...(reinforcementNotes !== undefined && reinforcementNotes.trim() !== "" ? { [WALL_REINF_NOTES_KEY]: reinforcementNotes.trim() } : {}),
    };
    return building.wall(ctx, { ...rest, material: material ?? WALL_MATERIAL_ID, classId: kind === "stem" ? STRUCT_STEM_WALL_CLASS : STRUCT_WALL_CLASS, values: { ...(values ?? {}), ...structural } });
  },
  /**
   * A prefabricated wood truss (metal connector plates) from its shop drawing, as one part type per mark; returns the type,
   * its cut members and what to check. Give a `configuration` (king_post, fink, howe, mono, scissor, attic, parallel_chord)
   * with span, pitch and heel, or the drawing's own `points`, `chords` and `webs`. Plates, reactions, uplift and loads are
   * stored as the supplier gives them, never calculated. Place it with `building.placeWoodTrusses`.
   */
  woodTruss(ctx: ScriptContext, spec: WoodTrussSpec): WoodTrussInfo {
    return woodTrussImpl(ctx, spec);
  },
  /**
   * A prefabricated cold-formed steel truss from its shop drawing: as `woodTruss`, with `sections` (C-section designations)
   * in place of lumber and no connector plates. Place it with `building.placeWoodTrusses`, then check its fit and stated
   * loads with `structural.steelRoof` or `structural.steelFloor`.
   */
  steelTruss(ctx: ScriptContext, spec: SteelTrussSpec): WoodTrussInfo {
    return steelTrussImpl(ctx, spec);
  },
  /** Places a run of one truss, wood or steel, at a spacing, its seat `height` over the level. Returns the ids in order; each truss is an ordinary part to move, copy or delete. */
  placeWoodTrusses(ctx: ScriptContext, spec: PlaceWoodTrussesSpec): readonly string[] {
    return placeWoodTrussesImpl(ctx, spec);
  },
  /** Everything stored for a wood or steel truss, by its type or a placed truss. */
  woodTrussData(ctx: ScriptContext, id: string): WoodTrussRecord {
    return woodTrussDataImpl(ctx, id);
  },
  /** Saves a changed copy of `woodTrussData(…).data`: the type and every placed truss are cut again. */
  setWoodTrussData(ctx: ScriptContext, id: string, data: WoodTrussData): WoodTrussInfo {
    return setWoodTrussDataImpl(ctx, id, data);
  },
  /**
   * A pressed-steel door frame and its leaf, worked from the wall's thickness and the hand: the opening that swings, the
   * same frame drawn apart, and each piece of steel flat with its holes and bend lines. Place them with `equipment.place`.
   * Call it again with the same `id` to change every one placed. Sizes are typical, to check with the shop.
   */
  hollowMetalFrame(ctx: ScriptContext, spec: HollowMetalFrameSpec): HollowMetalFrameInfo {
    return hollowMetalFrameImpl(ctx, spec);
  },
  /** Read a frame by its opening type id. Null when the saved inputs cannot be reproduced by `hollowMetalFrame`. */
  hollowMetalFrameInputs(ctx: ScriptContext, id: string): HollowMetalFrameSpec | null {
    return hollowMetalFrameInputsImpl(ctx, id);
  },
  /** Find every physical host and its same-thickness endpoint-connected walls, without edits. Requires a complete model. */
  hollowMetalFrameWalls(ctx: ScriptContext, partId: string): { readonly hostIds: readonly string[]; readonly joinedIds: readonly string[] } {
    return hollowMetalFrameWallsImpl(ctx, partId);
  },
  /** Change the wall, the hollow metal frames in it and their shop drawing. Requires a complete model. */
  hollowMetalWallChange(ctx: ScriptContext, wallId: string, thickness: Measure): readonly HollowMetalWallFrameInfo[] {
    return changeHollowMetalWall(ctx, wallId, thickness);
  },
  /**
   * A concrete stem wall over a continuous footing: it runs along the footing, its base at the footing's top, `thickness`
   * and `height` (or `topElevation`) as you give them, `align` center, left or right across the footing. Associative by
   * default (the base follows the footing's top); `associative: false` keeps the wall's own elevation and records the
   * footing. Never moves or resizes the footing. A pad, polygon or square footing is refused with the way out (give `from`
   * and `to`). `kind: "structural"` makes a structural concrete wall instead of a stem wall. Returns the wall's id.
   */
  stemWall(ctx: ScriptContext, spec: StemWallSpec): string {
    assertKnownOptions(spec, STEM_WALL_OPTIONS, "stemWall");
    return stemWallImpl(ctx, spec);
  },
  /** A connected run of stem walls over consecutive footings (`closed` for a perimeter): neighbours end where their centerlines cross, so corners are one joined corner. Returns the wall ids in order. */
  stemWallRun(ctx: ScriptContext, spec: StemWallRunSpec): readonly string[] {
    assertKnownOptions(spec, STEM_WALL_RUN_OPTIONS, "stemWallRun");
    return stemWallRunImpl(ctx, spec);
  },
  /** Stand a structural wall on a footing (associative or fixed), or free it with `footing: null` (it stays exactly where it is). Returns its support status. */
  setWallSupport(ctx: ScriptContext, spec: SetWallSupportSpec): SupportStatus {
    return setWallSupportImpl(ctx, spec);
  },
  /** Move a structural wall across its footing: `align` center/left/right, or `offset` any distance from the footing's centerline that keeps it over the footing. Length and base are kept. Returns its support status. */
  alignWall(ctx: ScriptContext, spec: AlignWallSpec): SupportStatus {
    return alignWallImpl(ctx, spec);
  },
  /**
   * The point clouds the host links to the model, without their points: the file's digest and format, the unit and
   * placement the person stated, any coordinate system the file cites (never interpreted) and the run's sample size.
   * Needs `reads: { pointClouds: true }`.
   */
  scanLinks(ctx: ScriptContext): readonly ScanLinkRead[] {
    return scanLinksImpl(ctx);
  },
  /** A horizontal cut through a linked point cloud at `at` (above `level` when given), `thickness` thick (default 50 mm). */
  scanSlice(ctx: ScriptContext, spec: { readonly link: string; readonly at: Measure; readonly thickness?: Measure; readonly level?: string }): ScanSlice {
    return scanSliceImpl(ctx, spec);
  },
  /**
   * Straight wall candidates fitted to a cut, longest first: centre line, thickness, residual and confidence. Proposes
   * only; place the ones the person accepts with `building.wall`.
   */
  fitWalls(ctx: ScriptContext, slice: ScanSlice, spec?: FitWallsSpec): readonly WallCandidate[] {
    return fitWallsImpl(ctx, slice, spec);
  },
  /**
   * Candidate horizontal planes (floors, ceilings, horizontal slabs) fitted from a linked point cloud, lowest first.
   * Each candidate carries elevation, residual, footprint outline ready for `building.floor` / `building.ceiling`,
   * area, confidence and suggested role (`"floor"`, `"ceiling"`, or `"horizontal"`). Read-only: never mutates the model.
   */
  fitHorizontalPlanes(ctx: ScriptContext, spec: FitHorizontalPlanesSpec): readonly HorizontalPlaneCandidate[] {
    return fitHorizontalPlanesImpl(ctx, spec);
  },
  /**
   * Candidate door, window and cased openings fitted from gaps in a wall's scan points. Reports horizontal scan
   * coverage and unmeasured spans explicitly so unmeasured ends are never mistaken for openings. Read-only.
   */
  fitWallOpenings(ctx: ScriptContext, spec: FitWallOpeningsSpec): WallOpeningsReport {
    return fitWallOpeningsImpl(ctx, spec);
  },
  /** Mean, 95th percentile and largest distance of each wall's faces from the linked scan, against a tolerance. */
  scanDeviation(ctx: ScriptContext, spec: ScanDeviationSpec): ScanDeviationReport {
    return scanDeviationImpl(ctx, spec);
  },
  /**
   * Compare a linked as-built point cloud against modeled walls, slabs, and ceilings: classifies each element as
   * `"matches"`, `"out_of_tolerance"`, or `"unverified"` (never falsely `"missing"`), surfaces strong unmodeled scan
   * planes, and attaches #2261 recorded reasons (or `"no recorded reason"`) onto out-of-tolerance elements. Read-only.
   */
  compareScanToModel(ctx: ScriptContext, spec: CompareScanToModelSpec): CompareScanToModelReport {
    return compareScanToModelImpl(ctx, spec);
  },
  /**
   * Compare two dated linked point-cloud scans (`beforeScan` and `afterScan`) over the same modeled walls, slabs, and
   * ceilings: classifies each element honestly (`newly_present`, `newly_present_out_of_tolerance`, `already_present`,
   * `still_absent`, `removed_or_occluded`), preserves #2261 recorded reasons, rolls up by construction stage, and
   * emits reviewable `proposedStatusUpdates` without ever writing `installStatus`. Read-only.
   */
  compareScanProgress(ctx: ScriptContext, spec: CompareScanProgressSpec): CompareScanProgressReport {
    return compareScanProgressImpl(ctx, spec);
  },
  /** How a structural wall stands against its footing: ok, moved, stale, off_footing, broken (footing deleted), incompatible or unlinked, with the reason. */
  wallSupport(ctx: ScriptContext, wallId: string): SupportStatus {
    return wallSupportImpl(ctx, wallId);
  },
  /** Append a through-hole to a slab, preserving all previous voids and its identity. */
  floorOpening(ctx: ScriptContext, spec: FloorOpeningSpec): string {
    assertKnownOptions(spec, FLOOR_CUT_KEYS, "floorOpening");
    const floor = ctx.model.get(spec.floor);
    if (asRoof(floor)) throw new Error(`${spec.floor} is a roof. Cut it with building.roofOpening.`);
    const host = openingHost(floor);
    if (!host) throw new Error("Expected a floor slab.");
    ctx.edit(host.withHoles([...host.holes, openingRing(spec)]));
    return floor.id;
  },
  /** Append a plumb through-hole to a roof of any form, preserving its slope, all previous openings and its identity. */
  roofOpening(ctx: ScriptContext, spec: RoofOpeningSpec): string {
    assertKnownOptions(spec, ROOF_CUT_KEYS, "roofOpening");
    const el = ctx.model.get(spec.roof);
    const host = asRoof(el) && openingHost(el);
    if (!host) throw new Error(el.kind === "slab" ? `${spec.roof} is a slab. Cut it with building.floorOpening.` : `${spec.roof} is a ${el.kind}. Give the id of a roof drawn with building.roof.`);
    ctx.edit(host.withHoles([...host.holes, openingRing(spec)]));
    return el.id;
  },
  /** Close the one opening of a floor slab or a roof that a plan point is in. The others stay. `building.planArea` lists them. */
  removeOpening(ctx: ScriptContext, spec: RemoveOpeningSpec): string {
    assertKnownOptions(spec, REMOVE_OPENING_KEYS, "removeOpening");
    const el = ctx.model.get(spec.host);
    const at = planMm(spec.at, "Point");
    const where = `(${Math.round(at.x)}, ${Math.round(at.y)}) mm`;
    const hosted = onWorking(ctx, "building.removeOpening", (model) => hostedOpeningsAt(model.elements, el, at));
    if (hosted.length > 0) throw new Error(`The opening in ${spec.host} at ${where} belongs to ${hosted.join(" and ")}. Delete or move that element, and its opening goes with it.`);
    const host = openingHost(el);
    if (!host) throw new Error(`${spec.host} is a ${el.kind}. Give the id of a floor slab or a roof.`);
    const hit = host.holes.flatMap((hole, i) => (pointInOutline(at, hole) ? [i] : []));
    if (hit.length === 0) throw new Error(`No opening in ${spec.host} is at ${where}. ${openingList(host.holes, "It has")}`);
    if (hit.length > 1) throw new Error(`${hit.length} openings in ${spec.host} are at ${where}: give a point that only one of them is over. ${openingList(hit.map((i) => host.holes[i] as readonly Vec2[]), "They are")}`);
    ctx.edit(host.withHoles(host.holes.filter((_, i) => i !== hit[0])));
    return el.id;
  },
  /**
   * A turned-down or thickened edge on a slab: concrete `width` wide inside its edge, hanging `depth` below its underside
   * (`profile: "tapered"` narrows it to `bottomWidth` at the bottom). Name the first outline `edge` (and `edges` to follow
   * more than one, mitred at each corner, convex or reflex); say the same `id` again to change it. The slab's thickness and outline
   * are untouched, so thermal and structural readers of them see no change; its `qto.volume` gains the edge concrete and
   * `qto.volume_edge_thickening` reports it alone. Refused: a width or depth of 0 or less (or over 5 m), a taper that isn't
   * narrower at the bottom, a band too wide for its edge (it would close up, cross the slab's other edges or reach a hole) and
   * one that overlaps another. Edits to the slab's outline carry it; if its edge is cut away it stays on the slab, unbound and
   * unmeasured, until the edge returns or `building.removeSlabEdge` removes it. Returns its id.
   */
  slabEdge(ctx: ScriptContext, slabId: string, spec: SlabEdgeSpec): string {
    assertKnownOptions(spec, SLAB_EDGE_KEYS, "slabEdge");
    const slab = ctx.model.get(slabId);
    if (slab.kind !== "slab") throw new ScriptRunError(`${slabId} is a ${String(slab.kind)}; building.slabEdge turns down the edges of a slab.`);
    const id = spec.id ?? ctx.id("slab-edge");
    ctx.edit({
      type: "set_slab_edge_thickening",
      slabId,
      thickeningId: id,
      thickening: {
        ...(spec.edge !== undefined ? { edge: spec.edge } : {}),
        ...(spec.edges !== undefined ? { edgeCount: spec.edges } : {}),
        widthMm: mm(spec.width, "Width"),
        depthMm: mm(spec.depth, "Depth"),
        ...(spec.profile ? { profile: spec.profile } : {}),
        ...(spec.bottomWidth ? { bottomWidthMm: mm(spec.bottomWidth, "Bottom width") } : {}),
      },
    });
    return id;
  },
  /** Remove one turned-down edge from a slab (an unbound one too). */
  removeSlabEdge(ctx: ScriptContext, slabId: string, id: string): void {
    ctx.edit({ type: "set_slab_edge_thickening", slabId, thickeningId: id, thickening: null });
  },
  /**
   * Read only. A slab's outline edges as stored (so `building.slabEdge` can name one), its turned-down edges with
   * whether each is bound, and the concrete: the slab's own, the edges' alone, and the total the takeoff reads.
   */
  slabEdges(ctx: ScriptContext, slabId: string): SlabEdgesRead {
    const slab = ctx.model.get(slabId);
    if (slab.kind !== "slab") throw new ScriptRunError(`${slabId} is a ${String(slab.kind)}; building.slabEdges reads a slab.`);
    const m3 = (v: number): Measure => measure("volume", v, "m3");
    const len = (v: number): Measure => measure("length", v, "mm");
    const n = slab.outline.length;
    const ccw = outlineCcw(slab.outline);
    const reversed = ccw.length === n && n > 0 && ccw[0] !== slab.outline[0];
    // A counter-clockwise outline edge as the stored edge it is: a clockwise outline is walked backwards.
    const stored = (e: number): number => (reversed ? (((n - 2 - e) % n) + n) % n : e);
    const read = readSlabEdgeThickenings(slab, onWorkingIfAny(ctx, unitSystemOf) ?? "imperial");
    const rows = slab.outline.map((from, edge) => {
      const to = slab.outline[(edge + 1) % n];
      if (!to) throw new ScriptRunError(`Slab ${slab.id}'s outline is missing a corner.`);
      return { edge, from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, length: len(Math.hypot(to.x - from.x, to.y - from.y)) };
    });
    const rings = measuredPlanRings(slab);
    const slabVolume = rings ? (rings.netAreaMm2 * slab.thickness) / 1e9 : 0;
    const thickenings: SlabEdgesRead["thickenings"][number][] = (slab.edgeThickenings ?? []).map((t) => {
      const bound = read.resolved.find((r) => r.thickening.id === t.id);
      const dormant = read.dormant.find((d) => d.thickening.id === t.id);
      return {
        id: t.id,
        profile: t.profile,
        width: len(t.widthMm),
        depth: len(t.depthMm),
        ...(t.bottomWidthMm !== undefined ? { bottomWidth: len(t.bottomWidthMm) } : {}),
        state: bound ? "bound" : dormant?.state ?? "unresolved",
        ...(dormant ? { reason: dormant.reason } : {}),
        edges: bound ? bound.edges.map(stored).sort((a, b) => a - b) : [],
        volume: m3(bound?.volumeM3 ?? 0),
      };
    });
    return { slabId, edges: rows, thickenings, slabVolume: m3(slabVolume), thickeningVolume: m3(read.volumeM3), totalVolume: m3(slabVolume + read.volumeM3) };
  },
  /**
   * Read only. An area element's outline, its holes and its gross, hole and net
   * plan areas (area measures; `units.in_(a.netArea, "ft2")`). Use it to total
   * floor area: a slab's holes are in `placement.holes`, not beside `outline`.
   */
  planArea(ctx: ScriptContext, elementId: string): PlanAreaRead {
    const el = ctx.model.get(elementId);
    const rings = measuredPlanRings(el);
    if (!rings) throw new Error(`${elementId} is a ${String(el.kind)} with no plan outline or invalid holes. building.planArea reads slabs, ceilings, rooms and other elements drawn as an area`);
    const m2 = (mm2: number): Measure => measure("area", mm2 / 1e6, "m2");
    const gross = Math.abs(polygonAreaAndCentroid(rings.outline).areaMm2);
    const net = rings.netAreaMm2;
    const copy = (ring: readonly { readonly x: number; readonly y: number }[]) => ring.map((p) => ({ x: p.x, y: p.y }));
    return {
      elementId,
      kind: String(el.kind),
      outline: copy(rings.outline),
      holes: rings.holes.map(copy),
      grossArea: m2(gross),
      holesArea: m2(Math.max(0, gross - net)),
      netArea: m2(net),
    };
  },
  /** A floor or structural deck slab with this outline (and optional stairwell/atrium `holes`, one-way `spanDirectionDeg`, and live-load `occupancy`); returns its id. A sloped floor (a parking ramp, a topping over sloped double tees): `slope: { directionDeg, pitch }`, rising `pitch` (0.05 is 5%) toward `directionDeg` from its low edge, where `baseOffset` is measured. */
  floor(
    ctx: ScriptContext,
    spec: Omit<ChainSpec, "closed" | "topLevel" | "topOffset" | "top" | "base"> & {
      readonly holes?: readonly (readonly PlanPoint[])[];
      readonly spanDirectionDeg?: number;
      /** Its top's height above the level; on a sloped floor, along its low edge. */
      readonly baseOffset?: Measure;
      /** A sloped floor: the direction it rises toward (degrees counter-clockwise from east) and its rise over run (0.05 is a 5% ramp; at most 1). */
      readonly slope?: { readonly directionDeg: number; readonly pitch: number };
      readonly classId?: string;
      readonly occupancy?: string;
      readonly mark?: string;
    },
  ): string {
    assertKnownOptions(spec, FLOOR_OPTIONS, "floor");
    const size = sizeMm({ thickness: spec.thickness });
    const slope = spec.slope ? floorSlope(spec.slope) : undefined;
    const mergedValues =
      spec.material || spec.values || spec.occupancy || spec.mark
        ? {
            ...(spec.values ?? {}),
            ...(spec.material ? { [MATERIAL_ID_KEY]: spec.material } : {}),
            ...(spec.occupancy ? { "struct.occupancy": spec.occupancy } : {}),
            ...(spec.mark ? { mark: spec.mark } : {}),
          }
        : undefined;
    const command: CreateElement = {
      type: "create_element",
      elementId: spec.id ?? ctx.id("slab"),
      levelId: levelOf(ctx, spec.level),
      kind: "slab",
      placement: {
        kind: "area",
        outline: spec.points.map((p, i) => planMm(p, `Outline point ${i + 1}`)),
        ...planHoles(spec.holes, "Slab hole"),
        ...(spec.spanDirectionDeg !== undefined ? { spanDirectionDeg: spec.spanDirectionDeg } : {}),
        ...(slope ? { slope } : {}),
      },
      ...(spec.classId ? { classId: spec.classId } : {}),
      ...(spec.typeId ? { typeId: spec.typeId } : {}),
      ...(spec.baseOffset ? { baseOffsetMm: mm(spec.baseOffset, "Slab offset") } : {}),
      ...(size ? { size } : {}),
      ...(mergedValues ? { values: mergedValues } : {}),
      ...(spec.label ? { label: spec.label } : {}),
    };
    ctx.edit(command);
    return command.elementId;
  },
  /** A reusable type for building.wall, building.walls and building.setType. */
  wallType(ctx: ScriptContext, spec: WallTypeSpec): string {
    assertKnownOptions(spec, WALL_TYPE_OPTIONS, "wallType");
    const typeId = spec.id ?? ctx.id("wall-type");
    ctx.edit({
      type: "create_element_type",
      typeId,
      name: spec.name,
      forKinds: ["wall"],
      ...(spec.thickness !== undefined ? { size: { thicknessMm: mm(spec.thickness, "Wall type thickness") } } : {}),
      ...(spec.values ? { values: { ...spec.values } } : {}),
    });
    return typeId;
  },
  /** A shared roof assembly for building.roof and building.setType; returns its type id. */
  roofType(ctx: ScriptContext, spec: RoofTypeSpec): string {
    assertKnownOptions(spec, ROOF_TYPE_OPTIONS, "roofType");
    const typeId = spec.id ?? ctx.id("roof-type");
    ctx.edit({
      type: "create_element_type",
      typeId,
      name: spec.name,
      forKinds: ["architecture.roof"],
      ...(spec.thickness !== undefined ? { size: { thicknessMm: mm(spec.thickness, "Roof type thickness") } } : {}),
      ...(spec.values ? { values: { ...spec.values } } : {}),
    });
    return typeId;
  },
  /** A flat, shed, gable or hip roof (`architecture.roof`), or with `shape` a gambrel, mansard, Dutch hip, hip with its own pitch on each edge, or arched roof; returns its id. */
  roof(
    ctx: ScriptContext,
    spec: Omit<ChainSpec, "closed" | "topLevel" | "topOffset" | "top" | "base"> & {
      /** Openings through a roof of any form, each a ring of corners in plan strictly inside the outline. Cut a roof already drawn with `building.roofOpening`. */
      readonly holes?: readonly (readonly PlanPoint[])[];
      readonly form?: "flat" | "shed" | "gable" | "hip";
      readonly slopeRise?: number;
      readonly slopeDirectionDeg?: number;
      readonly baseOffset?: Measure;
      /** Slope zones that tile the outline, each its own plane rising `slopeRise` toward `slopeDirectionDeg` from its low corner (a roof falling to drains). `above` is that corner's height over the roof's base, for a roof of any planes. */
      readonly zones?: readonly { readonly points: readonly PlanPoint[]; readonly slopeRise: number; readonly slopeDirectionDeg: number; readonly above?: Measure }[];
      /** A shape of several pitches, stored as the planes it makes. Rises are per unit run; directions point uphill from the first eave. */
      readonly shape?: RoofShapeSpec;
    },
  ): string {
    assertKnownOptions(spec, ROOF_OPTIONS, "roof");
    const size = sizeMm({ thickness: spec.thickness });
    // One value per zone (a value holds at most 400 characters): architecture.slope_zone_1, _2, ...
    if (spec.shape && (spec.zones || spec.form || spec.slopeRise !== undefined || spec.slopeDirectionDeg !== undefined)) throw new Error("building.roof: shape states its own pitches; leave out form, slopeRise, slopeDirectionDeg and zones.");
    const shaped = spec.shape ? roofShapeZones(spec.points.map((p, i) => planMm(p, `Outline point ${i + 1}`)), roofShapeOf(spec.shape), onWorkingIfAny(ctx, unitSystemOf)) : null;
    if (shaped && "refused" in shaped) throw new Error(`building.roof: ${shaped.refused}`);
    const r3 = (v: number) => Math.round(v * 1000) / 1000;
    const zones = shaped
      ? Object.fromEntries(shaped.zones.map((z, i) => [`architecture.slope_zone_${i + 1}`, JSON.stringify({ outline: z.outline.map((p) => [r3(p.x), r3(p.y)]), rise: z.rise, directionDeg: z.directionDeg, aboveMm: r3(z.aboveMm ?? 0), ...(z.step ? { step: true } : {}) })]))
      : spec.zones
      ? Object.fromEntries(spec.zones.map((z, i) => [`architecture.slope_zone_${i + 1}`, JSON.stringify({ outline: z.points.map((p, j) => { const q = planMm(p, `Slope zone ${i + 1} corner ${j + 1}`); return [q.x, q.y]; }), rise: z.slopeRise, directionDeg: z.slopeDirectionDeg, ...(z.above ? { aboveMm: mm(z.above, `Slope zone ${i + 1} height`) } : {}) })]))
      : undefined;
    const mergedValues =
      spec.material || spec.values || spec.form || spec.slopeRise !== undefined || spec.slopeDirectionDeg !== undefined || spec.baseOffset !== undefined || zones
        ? {
            ...(spec.values ?? {}),
            ...(spec.material ? { [MATERIAL_ID_KEY]: spec.material } : {}),
            ...(spec.form ? { "architecture.roof_form": spec.form.toLowerCase() } : {}),
            ...(spec.slopeRise !== undefined ? { "architecture.slope_rise": spec.slopeRise } : {}),
            ...(spec.slopeDirectionDeg !== undefined ? { "architecture.slope_direction_deg": spec.slopeDirectionDeg } : {}),
            ...(spec.baseOffset !== undefined ? { "architecture.base_offset_mm": mm(spec.baseOffset, "Roof base offset") } : {}),
            ...(zones ?? {}),
          }
        : undefined;
    const command: CreateElement = {
      type: "create_element",
      elementId: spec.id ?? ctx.id("roof"),
      levelId: levelOf(ctx, spec.level),
      kind: "architecture.roof",
      placement: {
        kind: "area",
        outline: spec.points.map((p, i) => planMm(p, `Outline point ${i + 1}`)),
        ...planHoles(spec.holes, "Roof hole"),
      },
      ...(spec.typeId ? { typeId: spec.typeId } : {}),
      ...(size ? { size } : {}),
      ...(mergedValues ? { values: mergedValues } : {}),
      ...(spec.label ? { label: spec.label } : {}),
    };
    ctx.edit(command);
    return command.elementId;
  },
  /** One clear rafter bay with plumb ends. Edges are pairs of plan points on the inner rafter faces. */
  rafterInsulation(ctx: ScriptContext, spec: {
    readonly id?: string;
    readonly roof: string;
    readonly facetIndex?: number;
    readonly rafters: readonly [string, string];
    readonly startEdge: readonly [PlanPoint, PlanPoint];
    readonly endEdge: readonly [PlanPoint, PlanPoint];
    readonly material: string;
    readonly thickness: Measure;
  }): string {
    assertKnownOptions(spec, INSULATION_OPTIONS, "rafterInsulation");
    const roof = spec.roof && asRoof(ctx.model.get(spec.roof));
    if (!roof) throw new Error("Give a roof id for the insulation.");
    if (!Array.isArray(spec.rafters) || spec.rafters.length !== 2 || spec.rafters.some(id => typeof id !== "string" || !id))
      throw new Error("Give two rafter ids.");
    const edge = (pair: readonly [PlanPoint, PlanPoint], label: string) => {
      if (!Array.isArray(pair) || pair.length !== 2 || !pair[0]?.x || !pair[0]?.y || !pair[1]?.x || !pair[1]?.y)
        throw new Error(`Give two plan points for the ${label} edge.`);
      return pair.map(p => planMm(p, label + " edge"));
    };
    const outline = [...edge(spec.startEdge, "start"), ...edge(spec.endEdge, "end").reverse()];
    if (!spec.material) throw new Error("Give an insulation material id.");
    const elementId = spec.id ?? ctx.id("insulation");
    ctx.edit({
      type: "create_element", kind: RAFTER_INSULATION_KIND, elementId, levelId: roof.levelId,
      placement: { kind: "area", outline },
      values: {
        "architecture.roof_id": spec.roof, "architecture.rafter_a": spec.rafters[0], "architecture.rafter_b": spec.rafters[1],
        ...(spec.facetIndex !== undefined ? { "architecture.facet_index": spec.facetIndex } : {}),
        [MATERIAL_ID_KEY]: spec.material, ...insulationThickness(ctx, spec.thickness),
      },
    });
    return elementId;
  },
  /** Resize the field along the roof normal, keeping its underside in place. */
  setRafterInsulationThickness(ctx: ScriptContext, elementId: string, thickness: Measure): void {
    const kind: string = ctx.model.get(elementId).kind;
    if (kind !== RAFTER_INSULATION_KIND) throw new Error(`${elementId} is not a rafter insulation field.`);
    ctx.edit({ type: "set_element_values", elementIds: [elementId], values: insulationThickness(ctx, thickness) });
  },
  /** Read-only preview of candidate insulation bays between straight parallel rafters on one planar roof face. */
  rafterInsulationBays(ctx: ScriptContext, spec: RafterInsulationBaysSpec): RafterInsulationBaysPreview {
    assertKnownOptions(spec, RAFTER_BAYS_OPTIONS, "rafterInsulationBays");
    checkInsulationReads(ctx, true);
    if (typeof spec.roof !== "string" || !spec.roof) throw new Error("Give a roof id to detect insulation bays.");
    if (spec.rafters !== undefined) {
      const rawRafters: unknown = spec.rafters;
      if (!Array.isArray(rawRafters) || rawRafters.some(id => typeof id !== "string" || !id)) {
        throw new Error("Give rafter ids as a list of non-empty strings.");
      }
    }
    const edgeToMm = (pair: readonly [PlanPoint, PlanPoint] | undefined, label: string): readonly [{ x: number; y: number }, { x: number; y: number }] | undefined => {
      if (pair === undefined) return undefined;
      const raw: unknown = pair;
      if (!Array.isArray(raw) || raw.length !== 2 || !pair[0]?.x || !pair[0]?.y || !pair[1]?.x || !pair[1]?.y) {
        throw new Error(`Give two plan points for the ${label} edge.`);
      }
      return [planMm(pair[0], `${label} edge`), planMm(pair[1], `${label} edge`)];
    };
    const startEdge = edgeToMm(spec.startEdge, "start");
    const endEdge = edgeToMm(spec.endEdge, "end");
    return onWorking(ctx, "building.rafterInsulationBays", (model) => detectRafterInsulationBays(model.elements, {
      roof: spec.roof,
      ...(spec.facetIndex !== undefined ? { facetIndex: spec.facetIndex } : {}),
      ...(spec.rafters !== undefined ? { rafters: spec.rafters } : {}),
      ...(startEdge ? { startEdge } : {}),
      ...(endEdge ? { endEdge } : {}),
    }));
  },
  /** A stair (`architecture.stair`) rising to `topLevel` or the next level, drawn at the sizes given: nothing is stretched to a code minimum (`checks.buildingCode` reports what falls short). `from` to `to` is the run: Flight 1 of an L or U, the whole run of a straight stair. With `tread`, `to` sets only the direction. Use `arrivalSlabId` to check the actual exit against a floor. Returns the stair id. */
  stair(
    ctx: ScriptContext,
    spec: {
      readonly level: string;
      readonly from: PlanPoint;
      readonly to: PlanPoint;
      readonly width?: Measure;
      readonly topLevel?: string;
      /** Expect the first flight's entry to meet the top of this native slab. Does not adjust the stair or the slab. */
      readonly entrySlabId?: string;
      /** Expect the last flight's exit to meet the top of this native slab. Does not adjust the stair or the slab. */
      readonly arrivalSlabId?: string;
      /** Explicitly exempt the lower entry from landing continuity checks (`true` or a reason string). */
      readonly entryExempt?: boolean | string;
      /** Explicitly exempt the upper exit from landing continuity checks (`true` or a reason string). */
      readonly arrivalExempt?: boolean | string;
      readonly risers?: number;
      /** Explicit two-flight riser split `[flight1, flight2]` (e.g. `[14, 9]`); sets total risers and Flight 1 risers together. */
      readonly flightRisers?: readonly [number, number];
      /** Risers in Flight 1 for a two-flight stair; Flight 2 takes the remainder. */
      readonly flight1Risers?: number;
      /** Tread depth of every flight. Left out: what the run from `from` to `to` leaves each tread. */
      readonly tread?: Measure;
      readonly form?: "straight" | "l_shape" | "u_shape";
      readonly turn?: "left" | "right";
      /** Depth of the landing between two flights, along Flight 1. Left out: the stair's width, at least 1,120 mm. */
      readonly landingDepth?: Measure;
      /** Clear gap between the two flights of a U: the width between walls less both flights. Left out: 150 mm. */
      readonly wellGap?: Measure;
      readonly material?: string;
      readonly id?: string;
    },
  ): string {
    assertKnownOptions(spec, STAIR_OPTIONS, "stair");
    const size = sizeMm({ width: spec.width });
    const landingDepthMm = spec.landingDepth !== undefined ? mm(spec.landingDepth, "Stair landing depth") : undefined;
    const wellGapMm = spec.wellGap !== undefined ? mm(spec.wellGap, "Stair well gap") : undefined;
    const treadMm = spec.tread !== undefined ? mm(spec.tread, "Stair tread") : undefined;
    let totalRisers = spec.risers;
    let flight1Risers = spec.flight1Risers;
    const pair = spec.flightRisers;
    if (pair !== undefined) {
      if (!Array.isArray(pair) || pair.length !== 2) {
        throw new Error("Stair flightRisers needs exactly two counts, one for each flight (e.g. [14, 9])");
      }
      const r1 = pair[0];
      const r2 = pair[1];
      if (!Number.isInteger(r1) || !Number.isInteger(r2) || r1 < 2 || r2 < 2) {
        throw new Error("Stair flightRisers must be two whole numbers of at least 2 (e.g. [14, 9])");
      }
      if (totalRisers !== undefined && totalRisers !== r1 + r2) {
        throw new Error(`Stair risers (${totalRisers}) does not match flightRisers sum (${r1} + ${r2} = ${r1 + r2})`);
      }
      if (flight1Risers !== undefined && flight1Risers !== r1) {
        throw new Error(`Stair flight1Risers (${flight1Risers}) conflicts with flightRisers[0] (${r1})`);
      }
      totalRisers = r1 + r2;
      flight1Risers = r1;
    }
    const values = {
      // A script gives sizes, so its stair is drawn at them: the tread named, or the one the run leaves.
      ...(treadMm !== undefined ? { [STAIR_TREAD_KEY]: treadMm } : { [STAIR_TREAD_FROM_RUN_KEY]: true }),
      ...(spec.topLevel ? { "architecture.top_level": levelOf(ctx, spec.topLevel) } : {}),
      ...(spec.entrySlabId !== undefined ? stairSlabValue(ctx, "architecture.entry_slab", spec.entrySlabId) : {}),
      ...(spec.arrivalSlabId !== undefined ? arrivalSlabValue(ctx, spec.arrivalSlabId) : {}),
      ...(spec.entryExempt !== undefined && spec.entryExempt !== false ? stairExemptValue("architecture.entry_slab_exempt", spec.entryExempt) : {}),
      ...(spec.arrivalExempt !== undefined && spec.arrivalExempt !== false ? stairExemptValue("architecture.arrival_slab_exempt", spec.arrivalExempt) : {}),
      ...(totalRisers !== undefined ? { "architecture.risers": totalRisers } : {}),
      ...(flight1Risers !== undefined ? { "architecture.flight1_risers": flight1Risers } : {}),
      ...(spec.form ? { "architecture.stair_form": spec.form.toLowerCase() } : {}),
      ...(spec.turn ? { "architecture.stair_turn": spec.turn.toLowerCase() } : {}),
      ...(landingDepthMm !== undefined ? { "architecture.landing_depth_mm": landingDepthMm } : {}),
      ...(wellGapMm !== undefined ? { "architecture.well_gap_mm": wellGapMm } : {}),
      ...(spec.material ? { [MATERIAL_ID_KEY]: spec.material } : {}),
    };
    const command: CreateElement = {
      type: "create_element",
      elementId: spec.id ?? ctx.id("stair"),
      levelId: levelOf(ctx, spec.level),
      kind: "architecture.stair",
      placement: { kind: "line", start: planMm(spec.from, "Stair foot"), end: planMm(spec.to, "Stair top") },
      ...(size ? { size } : {}),
      values,
    };
    ctx.edit(command);
    return command.elementId;
  },
  /** Set or change the native slab expected at a stair's upper exit. Pass null to clear the expectation. */
  setStairArrival(ctx: ScriptContext, stairId: string, slabId: string | null): void {
    const kind: string = ctx.model.get(stairId).kind;
    if (kind !== "architecture.stair") throw new Error(`${stairId} is not a native stair.`);
    ctx.edit({ type: "set_element_values", elementIds: [stairId], values: arrivalSlabValue(ctx, slabId) });
  },
  /** Set, change, or clear the lower entry and/or upper exit walking surface bindings and explicit exemptions on a native stair. */
  setStairLanding(ctx: ScriptContext, stairId: string, spec: StairLandingSpec): void {
    assertKnownOptions(spec, STAIR_LANDING_OPTIONS, "building.setStairLanding");
    const kind: string = ctx.model.get(stairId).kind;
    if (kind !== "architecture.stair") throw new Error(`${stairId} is not a native stair.`);
    const values: Record<string, string | boolean | null> = {};
    if (spec.entrySlabId !== undefined) Object.assign(values, stairSlabValue(ctx, "architecture.entry_slab", spec.entrySlabId));
    if (spec.arrivalSlabId !== undefined) Object.assign(values, stairSlabValue(ctx, "architecture.arrival_slab", spec.arrivalSlabId));
    if (spec.entryExempt !== undefined) Object.assign(values, stairExemptValue("architecture.entry_slab_exempt", spec.entryExempt));
    if (spec.arrivalExempt !== undefined) Object.assign(values, stairExemptValue("architecture.arrival_slab_exempt", spec.arrivalExempt));
    if (Object.keys(values).length === 0) {
      throw new Error("building.setStairLanding needs at least one of entrySlabId, arrivalSlabId, entryExempt, or arrivalExempt.");
    }
    ctx.edit({ type: "set_element_values", elementIds: [stairId], values });
  },
  /**
   * A guardrail or handrail (`architecture.railing` → `IfcRailing`) along a straight segment (`from` → `to`) or
   * continuous polyline (`points`); defaults to 42" IBC commercial height; returns its id. `closed: true` (or a last
   * point equal to the first) runs it on round to its first point as one continuous loop, a post at every corner.
   * The path takes up to 512 points (`RAILING_PATH_MAX_POINTS`), sent as plan geometry (a `polyline` placement), so a
   * guard round a curved balcony or a fountain drawn as a ring of many sides is one railing with no joints.
   */
  railing(
    ctx: ScriptContext,
    spec: {
      readonly level: string;
      readonly from?: PlanPoint;
      readonly to?: PlanPoint;
      readonly points?: readonly PlanPoint[];
      readonly closed?: boolean;
      readonly height?: Measure;
      readonly style?: "glass" | "picket" | "cable" | "horizontal_bar" | "solid";
      readonly postSpacing?: Measure;
      readonly balusterSpacing?: Measure;
      readonly handrail?: boolean;
      readonly baseOffset?: Measure;
      readonly material?: string;
      readonly id?: string;
    },
  ): string {
    assertKnownOptions(spec, RAILING_OPTIONS, "railing");
    const given = spec.points && spec.points.length >= 2 ? spec.points.map((p, i) => planMm(p, `Railing point ${i + 1}`)) : null;
    if (spec.closed === true && !given) throw new Error("building.railing: closed: true needs points, the corners of the loop in order");
    const poly = given ? railingPathForDrawing(given, spec.closed) : null;
    const start = poly ? poly[0] ?? null : spec.from ? planMm(spec.from, "Railing start") : null;
    const end = poly ? railingPlacementEnd(poly) : spec.to ? planMm(spec.to, "Railing end") : null;
    if (!start || !end) {
      throw new Error("building.railing requires either { from, to } or { points } with at least 2 points");
    }
    const closed = poly !== null && railingPathClosed(poly);
    const corners = poly ? (closed ? poly.slice(0, -1) : poly) : null;
    if (corners && corners.length > RAILING_PATH_MAX_POINTS) throw new ScriptRunError(`building.railing: the path has ${corners.length} points; give at most ${RAILING_PATH_MAX_POINTS}.`);
    // A path through more than two points goes as plan geometry (a polyline placement) wherever the model server takes
    // it; an older one takes it as text in a value, which holds at most 400 characters.
    const asPolyline = corners !== null && poly !== null && poly.length > 2 && hasSliceFeature(ctx, ELEMENTS_CREATE_POLYLINE_FEATURE);
    const pathText = !asPolyline && poly && poly.length > 2 ? encodeRailingPath(poly) : null;
    if (corners && pathText !== null && pathText.length > PARAM_TEXT_DEFAULT_MAX) {
      throw new ScriptRunError(`building.railing: the model server this model is open on is an older version that takes a railing's path as text of at most ${PARAM_TEXT_DEFAULT_MAX} characters, and this path of ${corners.length} points needs ${pathText.length}. Try again once the server is updated.`);
    }
    const heightMm = spec.height !== undefined ? mm(spec.height, "Railing height") : undefined;
    const postSpacingMm = spec.postSpacing !== undefined ? mm(spec.postSpacing, "Railing post spacing") : undefined;
    const balusterSpacingMm = spec.balusterSpacing !== undefined ? mm(spec.balusterSpacing, "Railing baluster spacing") : undefined;
    const baseOffsetMm = spec.baseOffset !== undefined ? mm(spec.baseOffset, "Railing base offset") : undefined;
    const mergedValues = {
      ...(spec.style ? { "architecture.railing_style": spec.style } : {}),
      ...(heightMm !== undefined ? { "architecture.railing_height_mm": heightMm } : {}),
      ...(postSpacingMm !== undefined ? { "architecture.post_spacing_mm": postSpacingMm } : {}),
      ...(balusterSpacingMm !== undefined ? { "architecture.baluster_spacing_mm": balusterSpacingMm } : {}),
      ...(spec.handrail !== undefined ? { "architecture.rail_handrail": spec.handrail } : {}),
      ...(baseOffsetMm !== undefined ? { "architecture.base_offset_mm": baseOffsetMm } : {}),
      ...(pathText !== null ? { [RAILING_PATH_KEY]: pathText } : {}),
      ...(spec.material ? { [MATERIAL_ID_KEY]: spec.material } : {}),
    };
    const command: CreateElement = {
      type: "create_element",
      elementId: spec.id ?? ctx.id("railing"),
      levelId: levelOf(ctx, spec.level),
      kind: "architecture.railing",
      placement: asPolyline && corners ? { kind: "polyline", points: [...corners], ...(closed ? { closed: true } : {}) } : { kind: "line", start, end },
      ...(heightMm !== undefined ? { size: { heightMm } } : {}),
      ...(Object.keys(mergedValues).length > 0 ? { values: mergedValues } : {}),
    };
    ctx.edit(command);
    return command.elementId;
  },
  /**
   * A section for `building.sweep` / `building.sweepAlongWall`, as plan points (`x` out from the face or path, `y`
   * up): `"cornice"` (a cove and corona hanging below its line, default 12 in. out and 12 in. tall), `"band"` (a
   * band course with a weathered top, 4 x 10 in.), `"sill"` (a sloped sill, 3 x 3 in.) or `"half_round"` (a ridge
   * cap or barrel roll centred on its line, 5 in. radius). `projection` and `height` resize it.
   */
  trimProfile(shape: TrimProfileShape, spec: { readonly projection?: Measure; readonly height?: Measure } = {}): PlanPoint[] {
    assertKnownOptions(spec, TRIM_PROFILE_OPTIONS, "trimProfile");
    if (!(TRIM_PROFILE_SHAPES as readonly string[]).includes(shape)) throw new ScriptRunError(`building.trimProfile: "${String(shape)}" isn't a profile; use ${TRIM_PROFILE_SHAPES.map((k) => `"${k}"`).join(", ")}, or give building.sweep your own section.`);
    const p = spec.projection !== undefined ? mm(spec.projection, "Profile projection") : undefined;
    const h = spec.height !== undefined ? mm(spec.height, "Profile height") : undefined;
    if ((p !== undefined && !(p > 0)) || (h !== undefined && !(h > 0))) throw new ScriptRunError("building.trimProfile: projection and height must be more than zero.");
    return trimProfileSection(shape, p, h).map(({ x, y }) => ({ x: measure("length", x, "mm"), y: measure("length", y, "mm") }));
  },
  /**
   * A profile swept along a plan path (`architecture.sweep` → `IfcCovering` MOLDING): a cornice or band course round a
   * building, a sill, a ridge cap; returns its id. `section` is one closed outline (`x` out from the path, `y` up from
   * it; `building.trimProfile` makes the usual ones). `side` is where `x` points: `"left"` of travel (default) or
   * `"right"`, or for a closed loop `"outside"` / `"inside"`. `base` is the path's height above the level. Corners are
   * mitred; `closed: true` (or the first point repeated last) runs round with no ends. The path takes up to 512 points
   * (`SWEEP_PATH_MAX_POINTS`), sent as plan geometry (a `polyline` placement), so a cornice round a ring of many corners
   * is one sweep with no joints. The section takes up to 128 corners (`SWEEP_SECTION_MAX_CORNERS`): a round bead or a
   * torus drawn with 96 to 128 corners is one section (`elements:create_long_values`; an older model server takes about
   * 30 to 40).
   */
  sweep(
    ctx: ScriptContext,
    spec: {
      readonly level: string;
      readonly points: readonly PlanPoint[];
      readonly closed?: boolean;
      readonly section: readonly PlanPoint[];
      readonly side?: "left" | "right" | "outside" | "inside";
      readonly base?: Measure;
      readonly material?: string;
      readonly mark?: string;
      readonly id?: string;
    },
  ): string {
    assertKnownOptions(spec, SWEEP_OPTIONS, "sweep");
    if (!isReadonlyArray(spec.points) || spec.points.length < 2) throw new ScriptRunError("building.sweep: give points, at least two plan points along the path.");
    if (!isReadonlyArray(spec.section) || spec.section.length < 3) throw new ScriptRunError("building.sweep: give section, at least three corners (x out from the path, y up), or use building.trimProfile.");
    let path = spec.points.map((p, i) => planMm(p, `Sweep point ${i + 1}`));
    const first = path[0], last = path[path.length - 1];
    if (!first || !last) throw new ScriptRunError("building.sweep: the path is missing a point.");
    const repeated = path.length > 2 && Math.abs(first.x - last.x) < 0.05 && Math.abs(first.y - last.y) < 0.05;
    if (spec.closed === false && repeated) throw new ScriptRunError("building.sweep: the last point is the first, which closes the loop. Remove the last point or pass closed: true.");
    const closed = spec.closed === true || repeated;
    if (closed && !repeated) path = [...path, first];
    if (closed && path.length < 4) throw new ScriptRunError("building.sweep: a closed sweep needs at least three different corners.");
    const side = spec.side ?? "left";
    if (!["left", "right", "outside", "inside"].includes(side)) throw new ScriptRunError(`building.sweep: side is "left", "right", "outside" or "inside", not "${String(side)}".`);
    if ((side === "outside" || side === "inside") && !closed) throw new ScriptRunError(`building.sweep: side "${side}" needs a closed loop; use "left" or "right" of travel for an open path.`);
    // The stored section's x is to the left of travel. A loop drawn counter-clockwise has its outside on the right.
    const ccw = closed && signedPolygonArea(path.slice(0, -1)) > 0;
    const mirror = side === "right" || (side === "outside" && ccw) || (side === "inside" && closed && !ccw);
    const section = spec.section.map((p, i) => planMm(p, `Section corner ${i + 1}`)).map((p) => (mirror ? { x: -p.x, y: p.y } : p));
    const baseMm = spec.base !== undefined ? mm(spec.base, "Sweep base") : 0;
    const corners = closed ? path.slice(0, -1) : path;
    const end = corners[corners.length - 1];
    if (!end) throw new ScriptRunError("building.sweep: the path is missing a point.");
    if (corners.length > SWEEP_PATH_MAX_POINTS) throw new ScriptRunError(`building.sweep: the path has ${corners.length} points; give at most ${SWEEP_PATH_MAX_POINTS}.`);
    // A path through more than two points goes as plan geometry (a polyline placement) wherever the model server takes
    // it; an older one takes it as text in a value, which holds at most 400 characters.
    const asPolyline = path.length > 2 && hasSliceFeature(ctx, ELEMENTS_CREATE_POLYLINE_FEATURE);
    const pathText = asPolyline ? null : encodeRailingPath(path);
    if (pathText !== null && pathText.length > PARAM_TEXT_DEFAULT_MAX) {
      throw new ScriptRunError(`building.sweep: the model server this model is open on is an older version that takes a sweep's path as text of at most ${PARAM_TEXT_DEFAULT_MAX} characters, and this path of ${corners.length} points needs ${pathText.length}. Try again once the server is updated.`);
    }
    // The section travels as text in a value the sweep declares long enough for its 128 corners
    // (`elements:create_long_values`); an older model server takes 400 characters, about 30 to 40 corners.
    const sectionCorners = sweepSectionCorners(section);
    if (sectionCorners > SWEEP_SECTION_MAX_CORNERS) throw new ScriptRunError(`building.sweep: the section has ${sectionCorners} corners; give at most ${SWEEP_SECTION_MAX_CORNERS}.`);
    const fine = encodeSweepPoints(section);
    // An older server keeps 0.1 mm whatever it is sent, so a section that fits there only at 0.1 mm still goes.
    const sectionText = fine.length > PARAM_TEXT_DEFAULT_MAX && !hasSliceFeature(ctx, ELEMENTS_CREATE_LONG_VALUES_FEATURE) ? encodeRailingPath(section) : fine;
    if (sectionText.length > PARAM_TEXT_DEFAULT_MAX && !hasSliceFeature(ctx, ELEMENTS_CREATE_LONG_VALUES_FEATURE)) {
      throw new ScriptRunError(`building.sweep: the model server this model is open on is an older version that takes a sweep's section as text of at most ${PARAM_TEXT_DEFAULT_MAX} characters (about 30 to 40 corners), and this section of ${sectionCorners} corners needs ${sectionText.length} characters. Try again once the server is updated, or draw the section with fewer corners.`);
    }
    if (sectionText.length > SWEEP_SECTION_MAX_LENGTH) {
      throw new ScriptRunError(`building.sweep: the section's ${sectionCorners} corners take ${sectionText.length} characters as text, and a sweep's section holds at most ${SWEEP_SECTION_MAX_LENGTH}; keep every corner within 20 m of the path.`);
    }
    const command: CreateElement = {
      type: "create_element",
      elementId: spec.id ?? ctx.id("sweep"),
      levelId: levelOf(ctx, spec.level),
      kind: "architecture.sweep",
      placement: asPolyline
        ? { kind: "polyline", points: corners, ...(closed ? { closed: true } : {}) }
        : { kind: "line", start: first, end },
      values: {
        ...(pathText !== null ? { "architecture.sweep_path": pathText } : {}),
        "architecture.sweep_section": sectionText,
        ...(baseMm !== 0 ? { "architecture.base_offset_mm": baseMm } : {}),
        ...(spec.material ? { [MATERIAL_ID_KEY]: spec.material } : {}),
        ...(spec.mark ? { mark: spec.mark } : {}),
      },
    };
    ctx.edit(command);
    return command.elementId;
  },
  /**
   * `building.sweep` along one face of a straight wall, from its start to its end: a band course, a sill line or a
   * cornice on one facade; returns its id. `side` is the wall's face (`"left"` / `"right"` of its start → end, or
   * `"exterior"`, the face its `material.exterior_side` names). `height` is the path's height above the wall's base;
   * absent, its top (a cornice under the eave). `extend` runs it past both ends (to meet a return).
   */
  sweepAlongWall(
    ctx: ScriptContext,
    wallId: string,
    spec: {
      readonly section: readonly PlanPoint[];
      readonly side: "left" | "right" | "exterior";
      readonly height?: Measure;
      readonly extend?: Measure;
      readonly material?: string;
      readonly mark?: string;
      readonly id?: string;
    },
  ): string {
    assertKnownOptions(spec, SWEEP_ALONG_WALL_OPTIONS, "sweepAlongWall");
    const binding: SweepWallBinding = {
      wallId, side: spec.side,
      heightMm: spec.height === undefined ? null : mm(spec.height, "Sweep height"),
      extendMm: spec.extend === undefined ? 0 : mm(spec.extend, "Sweep extension"),
    };
    const encoded = encodeSweepWallBinding(binding);
    if (encoded.length > PARAM_TEXT_DEFAULT_MAX) throw new ScriptRunError("building.sweepAlongWall: the wall reference is too long to store.");
    const frame = onWorking(ctx, "building.sweepAlongWall", (model) => sweepWallFrame(model.elements, binding));
    if (frame.status !== "ready") throw new ScriptRunError(`building.sweepAlongWall: ${frame.reason}`);
    const id = building.sweep(ctx, {
      level: frame.levelId,
      points: frame.points.map(p => ({ x: measure("length", p.x, "mm"), y: measure("length", p.y, "mm") })),
      section: spec.section, side: frame.side, base: measure("length", frame.baseMm, "mm"),
      ...(spec.material ? { material: spec.material } : {}),
      ...(spec.mark ? { mark: spec.mark } : {}),
      ...(spec.id ? { id: spec.id } : {}),
    });
    // Keep the placement instructions with the sweep so the check can compare them with the wall later.
    ctx.edit({ type: "set_element_values", elementIds: [id], values: { [SWEEP_WALL_BINDING_KEY]: encoded } });
    return id;
  },
  /** A level-local snap line for a face or offset. The returned id can also host a linked drawing. */
  referencePlane(ctx: ScriptContext, spec: ReferencePlaneSpec): string {
    assertKnownOptions(spec, REFERENCE_PLANE_OPTIONS, "building.referencePlane");
    const elementId = spec.id ?? ctx.id("plane");
    ctx.edit({
      type: "create_element", kind: "reference_plane", elementId, levelId: levelOf(ctx, spec.level),
      placement: { kind: "line", start: planMm(spec.from, "Reference plane start"), end: planMm(spec.to, "Reference plane end") },
      ...(spec.name !== undefined ? { label: spec.name } : {}),
    });
    return elementId;
  },
  /**
   * A structural column grid line (`grid`, e.g. `1`, `A`) shown as a vertical 3D datum across every plan, RCP, and building section; returns its id.
   * Straight `from` one point `to` another, or on a circular `arc`: a ring grid line of a round building, a full circle unless `sweepDeg` is given.
   */
  grid(ctx: ScriptContext, spec: GridSpec): string {
    assertKnownOptions(spec, GRID_OPTIONS, "grid");
    if (spec.arc) assertKnownOptions(spec.arc, GRID_ARC_OPTIONS, "grid arc");
    const { arc, from, to } = spec;
    const placement = arc && !from && !to
      ? { kind: "arc" as const, center: planMm(arc.center, "Grid arc centre"), radiusMm: mm(arc.radius, "Grid arc radius"), startAngleDeg: arc.startDeg ?? 0, sweepDeg: arc.sweepDeg ?? 360 }
      : from && to && !arc
        ? { kind: "line" as const, start: planMm(from, "Grid start"), end: planMm(to, "Grid end") }
        : null;
    if (!placement) throw new ScriptRunError("building.grid: give a straight grid line's `from` and `to`, or a ring's `arc`, not both.");
    // An older server would keep the straight line between the arc's ends, so it is never sent one.
    if (arc && onWorkingIfAny(ctx, () => true) && !hasSliceFeature(ctx, GRIDS_ARC_FEATURE)) throw new ScriptRunError("building.grid: a grid line can't be drawn on an arc yet, because the model server this model is open on is an older version. Try again once the server is updated.");
    const command: CreateElement = {
      type: "create_element",
      elementId: spec.id ?? ctx.id("grid"),
      levelId: levelOf(ctx, spec.level),
      kind: "grid",
      placement,
      ...(spec.label ? { label: spec.label } : {}),
    };
    ctx.edit(command);
    return command.elementId;
  },
  /** A structural or architectural column at a plan point with fixed `height` or level-tied `topLevel`/`topOffset`, optional wide-flange or precast (`PC24X24`) `section`; returns its id. An unknown section is refused; a wide flange the catalogue lacks is given with its own dimensions (`WideFlangeSpec`). */
  column(
    ctx: ScriptContext,
    spec: {
      readonly level: string;
      readonly at: PlanPoint;
      readonly width?: Measure;
      readonly depth?: Measure;
      readonly height?: Measure;
      readonly topLevel?: string;
      readonly topOffset?: Measure;
      readonly baseOffset?: Measure;
      readonly rotationDeg?: number;
      readonly typeId?: string;
      readonly classId?: string;
      /** A catalogue designation, or a wide flange the catalogue lacks with its own published dimensions. */
      readonly section?: string | WideFlangeSpec;
      readonly grade?: string;
      readonly mark?: string;
      readonly columnMaterial?: string;
      readonly material?: string;
      /**
       * Its own plan section, one closed outer ring (an H or a cruciform), in its turned axes around `at`.
       * Its box is its width and depth (leave those out). Drawn, cut, measured and exported as that outline.
       */
      readonly outline?: readonly PlanPoint[];
      /** One void strictly inside the outline, in the same section coordinates. */
      readonly sectionHole?: readonly PlanPoint[];
      readonly values?: Readonly<Record<string, number | string | boolean>>;
      readonly id?: string;
    },
  ): string {
    assertKnownOptions(spec, COLUMN_OPTIONS, "column");
    const tube = typeof spec.section === "string" ? parseHssDesignation(spec.section) : null;
    if (tube) {
      if (tube.shape !== "HSS_RECT") throw new ScriptRunError("building.column: a tube must be square or rectangular.");
      if (spec.classId !== undefined && spec.classId !== "struct.column_steel") throw new ScriptRunError("building.column: a tube needs class struct.column_steel.");
      if (spec.width !== undefined || spec.depth !== undefined || spec.outline !== undefined || spec.values?.[SECTION_DEFINITION_KEY] !== undefined) throw new ScriptRunError("building.column: the tube sets its own dimensions. Leave width, depth, outline and section definition out.");
    }
    const given = !tube && spec.section !== undefined ? memberSection(ctx, spec.section, "column", spec) : null;
    const sec = given?.section ?? null;
    if (spec.sectionHole && !spec.outline) throw new ScriptRunError("building.column: a sectionHole requires its outer outline.");
    if (spec.outline && (spec.width !== undefined || spec.depth !== undefined)) throw new ScriptRunError("building.column: an outline sets the column's width and depth; leave width and depth out.");
    checkPrecastSize(ctx, sec, spec);
    const precast = isPrecastSection(sec) ? sec : null;
    const box = tube ? { width: measure("length", tube.bf, "in"), depth: measure("length", tube.d, "in") } : sectionBox(given);
    const designation = tube?.designation ?? sec?.id;
    const size = sizeMm({
      width: spec.width ?? box?.width,
      depth: spec.depth ?? box?.depth,
      height: spec.height,
    });
    const material = spec.material ?? (precast ? STRUCTURAL_MATERIAL.precastConcrete : undefined);
    const mergedValues =
      material || spec.values || designation || spec.grade || spec.mark
        ? {
            ...(spec.values ?? {}),
            ...(material ? { [MATERIAL_ID_KEY]: material } : {}),
            ...(designation ? { "struct.section": designation } : {}),
            ...(given?.definition !== undefined ? { [SECTION_DEFINITION_KEY]: given.definition } : {}),
            ...(spec.grade ? { "struct.grade": spec.grade } : {}),
            ...(spec.mark ? { mark: spec.mark } : {}),
          }
        : undefined;
    const command: CreateElement = {
      type: "create_element",
      elementId: spec.id ?? ctx.id("col"),
      levelId: levelOf(ctx, spec.level),
      kind: "column",
      placement: {
        kind: "point",
        position: planMm(spec.at, "Column point"),
        ...(spec.rotationDeg !== undefined ? { rotationDeg: spec.rotationDeg } : {}),
      },
      ...(spec.classId ? { classId: spec.classId } : designation ? { classId: precast ? "struct.column_precast" : "struct.column_steel" } : {}),
      ...(spec.typeId ? { typeId: spec.typeId } : {}),
      ...(spec.columnMaterial ? { material: spec.columnMaterial } : designation ? { material: precast ? "concrete" : "steel" } : {}),
      ...(size ? { size } : {}),
      ...(spec.topLevel ? { topLevelId: levelOf(ctx, spec.topLevel, "The top level") } : {}),
      ...(spec.topOffset ? { topOffsetMm: mm(spec.topOffset, "Top offset") } : {}),
      ...(spec.baseOffset ? { baseOffsetMm: mm(spec.baseOffset, "Base offset") } : {}),
      ...(spec.outline ? { sectionOutline: spec.outline.map((q, i) => planMm(q, `Column outline corner ${i + 1}`)) } : {}),
      ...(spec.sectionHole ? { sectionHole: spec.sectionHole.map((q, i) => planMm(q, `Column void corner ${i + 1}`)) } : {}),
      ...(mergedValues ? { values: mergedValues } : {}),
    };
    ctx.edit(command);
    return command.elementId;
  },
  /**
   * Spread the returned outline and sectionHole into a beam or column. Square
   * corners model the stated wall without inferring a design thickness or mass.
   */
  hollowRectangle(
    _ctx: ScriptContext,
    spec: { readonly for: "beam" | "column"; readonly width: Measure; readonly depth: Measure; readonly wall: Measure },
  ): { readonly outline: readonly PlanPoint[]; readonly sectionHole: readonly PlanPoint[] } {
    if (spec.for !== "beam" && spec.for !== "column") throw new ScriptRunError("building.hollowRectangle: choose a beam or column.");
    const profile = hollowRectangleSection({
      widthMm: mm(spec.width, "Tube width"),
      depthMm: mm(spec.depth, "Tube depth"),
      wallMm: mm(spec.wall, "Tube wall"),
      verticalDatum: spec.for === "beam" ? "top" : "center",
    });
    if (!profile) throw new ScriptRunError("building.hollowRectangle: use positive dimensions with a wall less than half the smaller outside dimension.");
    const point = ({ x, y }: { x: number; y: number }): PlanPoint => ({ x: measure("length", x, "mm"), y: measure("length", y, "mm") });
    return { outline: profile.outline.map(point), sectionHole: profile.sectionHole.map(point) };
  },
  /** Declare contact over a column's entire head. Neither member is moved or cut. */
  columnHeadContact(ctx: ScriptContext, spec: { readonly columnId: string; readonly targetId: string; readonly clearance?: Measure; readonly id?: string }): string {
    assertKnownOptions(spec, HEAD_CONTACT_OPTIONS, "columnHeadContact");
    const id = (spec.id ?? ctx.id("contact")).trim();
    ctx.edit({
      type: "struct.create_column_head_contact", id, columnId: spec.columnId, targetId: spec.targetId,
      ...(spec.clearance !== undefined && { clearanceMm: mm(spec.clearance, "Column head clearance") }),
    } satisfies Command);
    return id;
  },
  /** Explicitly define a bearing, notch, deliberate clearance or connector joint between two named members. Never infers a joint from proximity. */
  memberJoint: memberJointImpl,
  /** Verify the full contact footprint of an explicitly defined member joint without modifying the model. */
  verifyMemberJoint: verifyMemberJointImpl,
  /** Preview explicit bevel or shoulder-notch geometry for a named joint without modifying the model. */
  previewMemberJoint: previewMemberJointImpl,
  /** Apply the explicitly selected bevel or shoulder-notch geometry (`set_column_head_cut`) so Coordination, 3D views and IFC export use the same solid. */
  applyMemberJoint: applyMemberJointImpl,
  /** Directly set or clear an explicit bevel or shoulder-notch cut on a rectangular vertical column head. */
  setColumnHeadCut: setColumnHeadCutImpl,
  /** A structural beam from `from` to `to` (top aligned to `level` + optional `baseOffset`), with optional rectangular `width`/`depth`, AISC `section` or precast concrete `section` (`12DT30`, field-topped `12DT34+3`, `IT32/20`, `L32/20`, `RB36/24`, `SP72/8`; a double tee's `width` is its flange width), `grade`, `elasticModulus` (E), `camber`, and `mark`; returns its id. An unknown section is refused; a wide flange the catalogue lacks is given with its own dimensions (`WideFlangeSpec`). A sloped beam (a parking ramp's double tee): `startOffset` and `endOffset`, each end's top above the level (ends plumb, depth vertical, at most 45°). Its own section (an angle, a lintel, an I from a file): `outline`, across its line (x to its left looking from `from` to `to`, y up, its top placed on the line); it sets the width and depth. */
  beam(
    ctx: ScriptContext,
    spec: {
      readonly level: string;
      readonly from: PlanPoint;
      readonly to: PlanPoint;
      readonly width?: Measure;
      readonly depth?: Measure;
      /** A catalogue designation, or a wide flange the catalogue lacks with its own published dimensions. */
      readonly section?: string | WideFlangeSpec;
      readonly grade?: string;
      readonly elasticModulus?: Measure;
      readonly camber?: Measure;
      readonly mark?: string;
      readonly baseOffset?: Measure;
      /** A sloped beam: its start's top above the level (the same as `baseOffset`; give one or the other). */
      readonly startOffset?: Measure;
      /** A sloped beam: its end's top above the level. Absent: level with the start. */
      readonly endOffset?: Measure;
      /** Plan mitre angle at the start end, degrees from square ([-60, 60]; 0 or absent: square). For rectangular beams only. */
      readonly startCutDeg?: number;
      /** Plan mitre angle at the end, degrees from square ([-60, 60]; 0 or absent: square). For rectangular beams only. */
      readonly endCutDeg?: number;
      /** A precast beam's blockouts (a double tee's flange cut round a column at a tee joint); see `building.setBeamBlockouts`. */
      readonly blockouts?: readonly BeamBlockout[];
      readonly typeId?: string;
      readonly classId?: string;
      readonly material?: string;
      /**
       * Its own section, one closed outer ring, across its line: `x` to its left looking from `from` to
       * `to`, `y` up. Its top is placed on the line, at whatever height it was drawn (top at 0 is usual). Its box is its width and depth (leave those out).
       * Drawn, cut, measured and exported as that outline.
       */
      readonly outline?: readonly PlanPoint[];
      /** One void strictly inside the outline, in the same section coordinates. */
      readonly sectionHole?: readonly PlanPoint[];
      /** Its section's name as written (`L4X3X3/8`), shown in its tag and Properties when `section` names no catalogue row. */
      readonly label?: string;
      readonly values?: Readonly<Record<string, number | string | boolean>>;
      readonly id?: string;
    },
  ): string {
    assertKnownOptions(spec, BEAM_OPTIONS, "beam");
    if (spec.sectionHole && !spec.outline) throw new ScriptRunError("building.beam: a sectionHole requires its outer outline.");
    if (spec.outline && (spec.width !== undefined || spec.depth !== undefined)) throw new ScriptRunError("building.beam: an outline sets the beam's width and depth; leave width and depth out.");
    if (spec.values?.["struct.flange_width"] !== undefined) throw new ScriptRunError("building.beam: set a double tee's flange width with width and section so its dimensions can be checked.");
    if (spec.values?.[BLOCKOUTS_KEY] !== undefined) throw new ScriptRunError("building.beam: give a precast beam's blockouts as blockouts so they can be checked against it.");
    const given = spec.section !== undefined ? memberSection(ctx, spec.section, "beam", spec) : null;
    const sec = given?.section ?? null;
    const precast = checkPrecastSize(ctx, sec, spec);
    // A double tee at other than its nominal width keeps the width as its flange width.
    const flangeWidthMm = precast && precast.family === "double_tee" && precast !== sec ? mm(measure("length", qtyIn(precast.width, "mm"), "mm"), "Flange width") : undefined;
    const material = spec.material ?? (precast ? STRUCTURAL_MATERIAL.precastConcrete : undefined);
    if (spec.baseOffset !== undefined && spec.startOffset !== undefined) throw new Error("Give the beam's start height as baseOffset or startOffset, not both.");
    const startOffset = spec.startOffset ?? spec.baseOffset;
    const startOffsetMm = startOffset !== undefined ? mm(startOffset, "Beam start offset") : undefined;
    const endOffsetMm = spec.endOffset !== undefined ? mm(spec.endOffset, "Beam end offset") : undefined;
    let blockouts: string | undefined;
    if (spec.blockouts !== undefined && spec.blockouts.length > 0) {
      if (spec.outline) throw new ScriptRunError("building.beam: only a catalogue precast beam takes blockouts. Leave outline out.");
      const from = planMm(spec.from, "Beam start");
      const to = planMm(spec.to, "Beam end");
      blockouts = encodedBlockouts(ctx, "building.beam", precast, Math.hypot(to.x - from.x, to.y - from.y), spec.blockouts, spec.mark?.trim() || "the beam");
    }
    const mergedValues =
      material || spec.values || sec || spec.grade || spec.elasticModulus || spec.camber || spec.mark
        ? {
            ...(spec.values ?? {}),
            ...(material ? { [MATERIAL_ID_KEY]: material } : {}),
            ...(sec ? { "struct.section": sec.id } : {}),
            ...(given?.definition !== undefined ? { [SECTION_DEFINITION_KEY]: given.definition } : {}),
            ...(flangeWidthMm !== undefined ? { "struct.flange_width": flangeWidthMm } : {}),
            ...(spec.grade ? { "struct.grade": spec.grade } : {}),
            ...(spec.elasticModulus ? { "struct.elastic_modulus": ksi(spec.elasticModulus, "Elastic modulus (E)") } : {}),
            ...(spec.camber ? quantityValues("struct.camber", mm(spec.camber, "Beam camber"), "mm") : {}),
            ...(spec.mark ? { mark: spec.mark } : {}),
            ...(blockouts !== undefined ? { [BLOCKOUTS_KEY]: blockouts } : {}),
          }
        : undefined;
    const box = sectionBox(given && precast ? { section: precast } : given);
    const width = spec.width ?? box?.width;
    const depth = spec.depth ?? box?.depth;
    const size =
      width !== undefined || depth !== undefined
        ? {
            ...(width !== undefined ? { widthMm: mm(width, "Beam width") } : {}),
            ...(depth !== undefined ? { depthMm: mm(depth, "Beam depth") } : {}),
          }
        : undefined;
    const command: CreateElement = {
      type: "create_element",
      elementId: spec.id ?? ctx.id("beam"),
      levelId: levelOf(ctx, spec.level),
      kind: "beam",
      placement: { kind: "line", start: planMm(spec.from, "Beam start"), end: planMm(spec.to, "Beam end") },
      ...(spec.classId ? { classId: spec.classId } : sec ? { classId: precast ? "struct.beam_precast" : "struct.beam_steel" } : {}),
      ...(spec.typeId ? { typeId: spec.typeId } : {}),
      ...(sec ? { label: sec.id } : spec.label ? { label: spec.label } : {}),
      ...(startOffsetMm !== undefined ? { baseOffsetMm: startOffsetMm } : {}),
      ...(endOffsetMm !== undefined && endOffsetMm !== (startOffsetMm ?? 0) ? { endOffsetMm } : {}),
      ...(spec.startCutDeg !== undefined ? { startCutDeg: spec.startCutDeg } : {}),
      ...(spec.endCutDeg !== undefined ? { endCutDeg: spec.endCutDeg } : {}),
      ...(size && !spec.outline ? { size } : {}),
      ...(spec.outline ? { sectionOutline: spec.outline.map((q, i) => planMm(q, `Beam outline corner ${i + 1}`)) } : {}),
      ...(spec.sectionHole ? { sectionHole: spec.sectionHole.map((q, i) => planMm(q, `Beam void corner ${i + 1}`)) } : {}),
      ...(mergedValues ? { values: mergedValues } : {}),
    };
    ctx.edit(command);
    return command.elementId;
  },
  /** Set or clear (`null` or `0`) plan mitre end-cut angles (`startCutDeg` / `endCutDeg`, degrees from square, [-60, 60]) on one or more rectangular beams. */
  setBeamEndCuts(
    ctx: ScriptContext,
    beamIds: string | readonly string[],
    spec: { readonly startCutDeg?: number | null; readonly endCutDeg?: number | null },
  ): void {
    assertKnownOptions(spec, BEAM_END_CUTS_OPTIONS, "setBeamEndCuts");
    const ids: string[] = typeof beamIds === "string" ? [beamIds] : [...beamIds];
    ctx.edit({
      type: "set_beam_end_cuts",
      elementIds: ids,
      ...(spec.startCutDeg !== undefined ? { startCutDeg: spec.startCutDeg } : {}),
      ...(spec.endCutDeg !== undefined ? { endCutDeg: spec.endCutDeg } : {}),
    } as Command);
  },
  /**
   * A precast beam's blockouts, as `building.beam` and `building.setBeamBlockouts`
   * take them; `[]` when it has none. Include the beam in reads.
   * A stored list that no longer fits the beam (it was shortened past one) is
   * refused in words: set them again.
   */
  beamBlockouts(ctx: ScriptContext, beamId: string): BeamBlockout[] {
    const { el, sec, lengthMm, name } = precastBeam(ctx, "building.beamBlockouts", beamId);
    const value = el.values?.[BLOCKOUTS_KEY];
    if (value === undefined) return [];
    const list = parseBlockouts(value);
    const problem = !list ? "its stored blockouts aren't a list of blockouts" : sec ? blockoutsProblem(sec, lengthMm, list, onWorkingIfAny(ctx, unitSystemOf), name) : "it has no precast section";
    if (!list || problem) throw new ScriptRunError(`building.beamBlockouts: ${name}'s blockouts no longer fit it (${problem}), so it is drawn whole. Set them again with building.setBeamBlockouts.`);
    return list.map((b) => ({ along: measure("length", b.alongMm, "mm"), side: b.side, length: measure("length", b.lengthMm, "mm"), depth: measure("length", b.depthMm, "mm") }));
  },
  /**
   * Replace a precast beam's blockouts, or clear them with `[]` or null.
   * Each is a rectangular cut down through the whole section from one side
   * face: `along` the beam from its start to the blockout's centre, `length`
   * along it, `depth` in from that side's outermost face (a double tee's
   * flange edge), `side` "left" or "right" looking from its start to its end.
   * A column rising through the joint between two double tees: block out each
   * tee's flange round it and the structure check reads no clash. Refused in
   * words: one that falls outside the beam, cuts a stem (or the web) away
   * entirely or cuts the beam through, two overlapping on one side, more than 6.
   */
  setBeamBlockouts(ctx: ScriptContext, beamId: string, blockouts: readonly BeamBlockout[] | null): void {
    const { sec, lengthMm, name } = precastBeam(ctx, "building.setBeamBlockouts", beamId);
    const value = blockouts === null || (Array.isArray(blockouts) && blockouts.length === 0) ? null : encodedBlockouts(ctx, "building.setBeamBlockouts", sec, lengthMm, blockouts, name);
    ctx.edit({ type: "set_element_values", elementIds: [beamId], values: { [BLOCKOUTS_KEY]: value } });
  },
  /**
   * Set what steel beams print on a framing plan, each value the member's own and none calculated: `reactionStart` and
   * `reactionEnd` in kips (a number you know, from your own check or a verified analysis; null clears it, unknown is not
   * zero), `reactionSource` (where they came from, kept in the model and never printed), `studs` (a whole number above
   * zero, or null), `camber` (a length, or null for none), `gradeNote` (typed text such as "65 KSI", not the engineering grade), `startConnection` and
   * `endConnection` ("moment" draws the filled triangle at that end; "shear" or null draws none), and `tosReference`
   * (the id of the reference TOS the beam is measured from, for a beam on a boundary between regions). Only the keys
   * you give change. Values another peer cannot store are refused in words by the kernel.
   */
  annotateBeam(ctx: ScriptContext, beamIds: string | readonly string[], spec: BeamAnnotationSpec): void {
    const ids = typeof beamIds === "string" ? [beamIds] : [...beamIds];
    if (ids.length === 0) throw new ScriptRunError("building.annotateBeam: name the beams to annotate.");
    for (const id of ids) {
      const el = ctx.model.find(id);
      if (el && el.kind !== "beam") throw new ScriptRunError(`building.annotateBeam: ${id} is a ${el.kind.replace(/_/g, " ")}, not a beam.`);
    }
    assertKnownOptions(spec, BEAM_ANNOTATION_OPTIONS, "annotateBeam");
    const values: Record<string, string | number | null> = {};
    const kips = (v: number | null | undefined, key: string, what: string) => {
      if (v === undefined) return;
      if (v !== null && (!Number.isFinite(v) || v < 0)) throw new ScriptRunError(`building.annotateBeam: ${what} is a number of kips, zero or more, or null when it is not known.`);
      values[key] = v === null ? null : Math.round(v * N_PER_KIP * 1000) / 1000;
    };
    kips(spec.reactionStart, "struct.reaction_start", "reactionStart");
    kips(spec.reactionEnd, "struct.reaction_end", "reactionEnd");
    if (spec.reactionSource !== undefined) values["struct.reaction_source"] = spec.reactionSource === null || spec.reactionSource.trim() === "" ? null : spec.reactionSource.trim();
    if (spec.studs !== undefined) {
      if (spec.studs !== null && (!Number.isInteger(spec.studs) || spec.studs <= 0)) throw new ScriptRunError("building.annotateBeam: studs is a whole number above zero, or null when unspecified.");
      values["struct.stud_count"] = spec.studs;
    }
    if (spec.camber !== undefined) {
      const camberMm = spec.camber === null ? 0 : mm(spec.camber, "Beam camber");
      if (camberMm < 0) throw new ScriptRunError("building.annotateBeam: camber is zero or more, or null for none.");
      for (const [key, v] of Object.entries(quantityValues("struct.camber", camberMm, "mm"))) values[key] = spec.camber === null ? null : (v as string | number);
    }
    if (spec.gradeNote !== undefined) values["struct.grade_note"] = spec.gradeNote === null || spec.gradeNote.trim() === "" ? null : spec.gradeNote.trim();
    for (const [key, v, what] of [["struct.connection_start", spec.startConnection, "startConnection"], ["struct.connection_end", spec.endConnection, "endConnection"]] as const) {
      if (v === undefined) continue;
      if (v !== null && v !== "moment" && v !== "shear") throw new ScriptRunError(`building.annotateBeam: ${what} is "moment", "shear" or null.`);
      values[key] = v;
    }
    if (spec.tosReference !== undefined) values["struct.tos_reference"] = spec.tosReference === null || spec.tosReference.trim() === "" ? null : spec.tosReference.trim();
    if (Object.keys(values).length === 0) throw new ScriptRunError("building.annotateBeam: give at least one of reactionStart, reactionEnd, reactionSource, studs, camber, gradeNote, startConnection, endConnection, tosReference.");
    editElementValues(ctx, ids, values);
  },
  /**
   * Set what steel columns print on a framing plan, each value typed by you: `footing` (the id of the footing the
   * annotation reads, for a column over two footings; null goes back to the one directly under it), `basePlate` (a mark
   * such as "BP1"), `basePlateSize`, `gradeNote` (such as "65 KSI", printed after the base plate: `BP9 - 65 KSI`) and
   * `note` (a further comment there). The footing prints its own key. A null or empty value clears it.
   */
  annotateColumn(ctx: ScriptContext, columnIds: string | readonly string[], spec: ColumnAnnotationSpec): void {
    const ids = typeof columnIds === "string" ? [columnIds] : [...columnIds];
    if (ids.length === 0) throw new ScriptRunError("building.annotateColumn: name the columns to annotate.");
    for (const id of ids) {
      const el = ctx.model.find(id);
      if (el && el.kind !== "column") throw new ScriptRunError(`building.annotateColumn: ${id} is a ${el.kind.replace(/_/g, " ")}, not a column.`);
    }
    assertKnownOptions(spec, COLUMN_ANNOTATION_OPTIONS, "annotateColumn");
    const values: Record<string, string | null> = {};
    const text = (v: string | null | undefined, key: string) => {
      if (v !== undefined) values[key] = v === null || v.trim() === "" ? null : v.trim();
    };
    text(spec.footing, "struct.footing");
    text(spec.basePlate, "struct.base_plate");
    text(spec.basePlateSize, "struct.base_plate_size");
    text(spec.note, "struct.base_note");
    text(spec.gradeNote, "struct.grade_note");
    if (Object.keys(values).length === 0) throw new ScriptRunError("building.annotateColumn: give at least one of footing, basePlate, basePlateSize, note, gradeNote.");
    editElementValues(ctx, ids, values);
  },
  /**
   * Turn the plan keys of columns and foundations: `side` is `up_left`, `up_right`, `down_left` or `down_right`. The
   * leader turns and its words stay readable. A plan already turns a leader that would run into another key, so this is
   * for the ones you want elsewhere; null goes back to automatic.
   */
  turnKey(ctx: ScriptContext, ids: string | readonly string[], side: KeySide | null): void {
    const list = typeof ids === "string" ? [ids] : [...ids];
    if (list.length === 0) throw new ScriptRunError("building.turnKey: name the columns or foundations whose keys to turn.");
    if (side !== null && !KEY_SIDES.includes(side)) throw new ScriptRunError(`building.turnKey: side is ${KEY_SIDES.map((s) => `"${s}"`).join(", ")} or null.`);
    for (const id of list) {
      const el = ctx.model.find(id);
      if (el && !hasKeySide(el)) throw new ScriptRunError(`building.turnKey: ${id} is a ${el.kind.replace(/_/g, " ")}, not a column or a foundation.`);
    }
    editElementValues(ctx, list, { [KEY_SIDE_KEY]: side });
  },
  /**
   * Set how concrete slabs are noted on a structural plan. `tag` picks the form: `full` prints the thickness, the
   * reinforcement, subgrade, the general notes sheet and the vapor retarder; `short` prints `5" SLAB ON GRADE REINF WITH
   * #4 AT 12" OC EA WAY TOP.`; `mark` prints the slab type's mark. Reinforcement is what you enter; until `barSize` and
   * `barSpacing` are both set the note shows a blank line for it. Takes slabs or slab types; null clears a value.
   */
  annotateSlab(ctx: ScriptContext, slabIds: string | readonly string[], spec: SlabAnnotationSpec): void {
    assertKnownOptions(spec, SLAB_ANNOTATION_OPTIONS, "annotateSlab");
    const ids = typeof slabIds === "string" ? [slabIds] : [...slabIds];
    if (ids.length === 0) throw new ScriptRunError("building.annotateSlab: name the slabs or slab types to annotate.");
    for (const id of ids) {
      const el = ctx.model.find(id);
      if (el && el.kind !== "slab" && (el.kind !== "element_type" || (el.forKinds && !el.forKinds.includes("slab")))) throw new ScriptRunError(`building.annotateSlab: ${id} is a ${el.kind.replace(/_/g, " ")}, not a slab or a slab type.`);
    }
    const values: Record<string, string | number | null> = {};
    const one = (v: string | null | undefined, key: string, what: string, allowed?: readonly string[]) => {
      if (v === undefined) return;
      if (v !== null && allowed && !allowed.includes(v)) throw new ScriptRunError(`building.annotateSlab: ${what} is ${allowed.map((a) => `"${a}"`).join(", ")} or null.`);
      values[key] = v === null || v.trim() === "" ? null : v.trim();
    };
    if (spec.tag !== undefined) {
      if (!["full", "short", "mark"].includes(spec.tag)) throw new ScriptRunError('building.annotateSlab: tag is "full", "short" or "mark".');
      values[SLAB_TYPE_KEYS.annotation] = spec.tag === "full" ? "note" : spec.tag;
    }
    one(spec.barSize, SLAB_TYPE_KEYS.rebarSize, "barSize");
    one(spec.barDirection, SLAB_TYPE_KEYS.rebarDirection, "barDirection", ["EW", "N-S", "E-W"]);
    one(spec.barLayer, SLAB_TYPE_KEYS.rebarLayer, "barLayer", ["top", "bottom", "both"]);
    one(spec.reference, SLAB_TYPE_KEYS.reference, "reference");
    one(spec.notes, SLAB_TYPE_KEYS.notes, "notes");
    one(spec.instructions, SLAB_TYPE_KEYS.customNote, "instructions");
    if (spec.barSpacing !== undefined) {
      const spacing = spec.barSpacing === null ? null : mm(spec.barSpacing, "Bar spacing");
      if (spacing !== null && spacing <= 0) throw new ScriptRunError("building.annotateSlab: barSpacing is above zero, or null.");
      values[SLAB_TYPE_KEYS.rebarSpacingMm] = spacing;
    }
    if (spec.onGrade !== undefined) values[SLAB_TYPE_KEYS.onGrade] = spec.onGrade === null ? null : spec.onGrade ? "yes" : "no";
    if (Object.keys(values).length === 0) throw new ScriptRunError("building.annotateSlab: give at least one of tag, barSize, barSpacing, barDirection, barLayer, reference, notes, instructions, onGrade.");
    editElementValues(ctx, ids, values);
  },
  /**
   * Turn structural decks and set what their tag says. `spanDirectionDeg` is the way a deck runs and spans: its plan
   * symbol's lines and the load path both follow it. `profile` (`1.5B`), `gauge` (`22`), `deckType` (`TYPE "B"`),
   * `reference` (the sheet its general notes are on) and `instructions` print as typed; null clears one. A bare deck with
   * none of them prints no tag. An ordinary slab is refused, because nothing says it is a deck: `as` says so.
   */
  annotateDeck(ctx: ScriptContext, deckIds: string | readonly string[], spec: DeckAnnotationSpec): void {
    const ids = typeof deckIds === "string" ? [deckIds] : [...deckIds];
    if (ids.length === 0) throw new ScriptRunError("building.annotateDeck: name the decks to annotate.");
    assertKnownOptions(spec, DECK_ANNOTATION_OPTIONS, "annotateDeck");
    const values: Record<string, string | number | null> = {};
    for (const [key, v] of [["profile", spec.profile], ["gauge", spec.gauge], ["type", spec.deckType], ["reference", spec.reference], ["instructions", spec.instructions], ["capacity_source", spec.capacitySource]] as const) {
      if (v !== undefined) values[`struct.deck_${key}`] = v === null || v.trim() === "" ? null : v.trim();
    }
    for (const [key, v, name] of [["self_weight", spec.selfWeightPsf, "selfWeightPsf"], ["superimposed_dead", spec.superimposedDeadPsf, "superimposedDeadPsf"], ["allowable_load", spec.allowableLoadPsf, "allowableLoadPsf"]] as const) {
      if (v === undefined) continue;
      if (v !== null && (!Number.isFinite(v) || v < 0)) throw new ScriptRunError(`building.annotateDeck: ${name} is zero or more, in pounds per square foot, or null.`);
      values[`struct.deck_${key}`] = v;
    }
    if (spec.maxSpan !== undefined) {
      const span = spec.maxSpan === null ? null : mm(spec.maxSpan, "Maximum span");
      if (span !== null && span <= 0) throw new ScriptRunError("building.annotateDeck: maxSpan is above zero, or null.");
      values["struct.deck_max_span"] = span;
    }
    const deg = spec.spanDirectionDeg;
    const as = spec.as;
    if (as !== undefined && !DECK_STATEMENTS.includes(as)) throw new ScriptRunError(`building.annotateDeck: as is ${DECK_STATEMENTS.map((k) => `"${k}"`).join(", ")}.`);
    if (as === undefined && deg === undefined && Object.keys(values).length === 0) throw new ScriptRunError("building.annotateDeck: give at least one of as, spanDirectionDeg, profile, gauge, deckType, reference, instructions, selfWeightPsf, superimposedDeadPsf, allowableLoadPsf, maxSpan, capacitySource.");
    if (deg !== undefined && (!Number.isFinite(deg) || Math.abs(deg) > 360)) throw new ScriptRunError("building.annotateDeck: spanDirectionDeg is a number of degrees from -360 to 360.");
    withWorkingEdits(ctx, "building.annotateDeck", () => {
      for (const id of ids) {
        if (as !== undefined) {
          const said = onWorking(ctx, "building.annotateDeck", (model) => deckStatement(model.elements, model.elements[id], as));
          if ("refused" in said) throw new ScriptRunError(`building.annotateDeck: ${id} ${said.refused}${/say it is a slab on deck/.test(said.refused) ? ' (as: "slab_on_deck")' : ""}.`);
          if (said.command) ctx.edit(said.command);
        }
        const el = as === undefined ? ctx.model.find(id) : onWorking(ctx, "building.annotateDeck", (model) => model.elements[id]);
        if (el && !deckOf(el)) {
          const why = onWorking(ctx, "building.annotateDeck", (model) => notDeckReason(model.elements, model.elements[id] ?? el));
          throw new ScriptRunError(`building.annotateDeck: ${id} ${why}.${el.kind === "slab" ? ' Say what it is and this will note it: as: "slab_on_deck" for concrete on metal deck, which stays a slab, or as: "roof_deck" or "floor_deck" for bare steel deck. For an ordinary slab, use building.annotateSlab.' : ""}`);
        }
        if (deg === undefined) continue;
        const turn = deckSpanCommand(el, deg);
        if (!turn) throw new ScriptRunError(`building.annotateDeck: ${id} isn't in what this script read, so it can't be turned. Include slabs in the script's reads.`);
        ctx.edit(turn);
      }
      if (Object.keys(values).length > 0) editElementValues(ctx, ids, values);
    });
  },
  /**
   * A bare steel deck over an area, on a roof, a floor or a canopy: its own element (`struct.metal_deck`), not a slab.
   * It spans along `spanDirectionDeg` between the beams square to it and hands its loads to them, and on to girders,
   * columns and footings. Weights, allowable load and span are what the engineer enters from the maker's table.
   * Check them with `structural.metalDeckChecks`. Returns its id.
   */
  metalDeck(ctx: ScriptContext, spec: MetalDeckSpec): string {
    assertKnownOptions(spec, METAL_DECK_OPTIONS, "metalDeck");
    if (!Number.isFinite(spec.spanDirectionDeg)) throw new ScriptRunError("building.metalDeck: give spanDirectionDeg, the way the deck spans.");
    const { level, points, holes, spanDirectionDeg, depth, occupancy, baseOffset, id, mark, ...tag } = spec;
    const deck = building.floor(ctx, {
      level, points, spanDirectionDeg, classId: METAL_DECK_CLASS, thickness: depth ?? units.in(1.5),
      ...(holes ? { holes } : {}), ...(occupancy ? { occupancy } : {}), ...(baseOffset ? { baseOffset } : {}), ...(id ? { id } : {}), ...(mark ? { mark } : {}),
    });
    if (Object.keys(tag).length > 0) building.annotateDeck(ctx, deck, tag);
    return deck;
  },
  /**
   * Re-section columns or beams in place (`section`: `PC24X36`, `W8X31`, `IT42/24`, `12DT34`): each is redrawn from
   * the catalogue in the same edit (a precast member's box, a steel member's flange width by depth, a beam's section
   * name) and keeps its id, placement, mark, phase and construction stage. An unknown section, a beam section on a
   * column, or steel on a precast member (or precast on a steel one) is refused in words listing what it can take.
   * A double tee keeps its flange width when given another tee, or takes `width`; any other section drops it.
   * A wide flange the catalogue lacks is given with its own published dimensions (`WideFlangeSpec`).
   */
  setSection(ctx: ScriptContext, memberIds: string | readonly string[], section: string | WideFlangeSpec, opts: { readonly width?: Measure } = {}): void {
    assertKnownOptions(opts, SET_SECTION_OPTIONS, "setSection");
    const ids = typeof memberIds === "string" ? [memberIds] : [...memberIds];
    if (ids.length === 0) throw new ScriptRunError("building.setSection: name the columns or beams to re-section.");
    const own = typeof section === "object" && section !== null ? ownWideFlange(ctx, "setSection", section) : null;
    const tube = typeof section === "string" ? parseHssDesignation(section) : null;
    const sec = own ? own.section : typeof section === "string" ? memberSectionById(section) : null;
    for (const id of ids) {
      const el = ctx.model.find(id);
      if (el && el.kind !== "column" && el.kind !== "beam") throw new ScriptRunError(`building.setSection: ${id} is a ${el.kind.replace(/_/g, " ")}, not a column or beam.`);
      const member = el?.kind === "beam" || el?.kind === "column" ? el.kind : isPrecastSection(sec) ? sec.member : "column";
      if (own && el?.classId === `struct.${member}_precast`) throw new ScriptRunError(`building.setSection: ${id} is a precast concrete ${member}, and ${own.section.id} is a steel section.`);
      if (tube && (tube.shape !== "HSS_RECT" || member !== "column" || (el?.classId && el.classId !== "struct.column_steel"))) throw new ScriptRunError(`building.setSection: ${id}: a square or rectangular tube needs a steel column.`);
      const problem = own || tube ? null : typeof section === "string" ? sectionProblem(section, member) : `the section must be a designation such as "PC24X36" or "W16X26"`;
      if (problem) throw new ScriptRunError(`building.setSection: ${id}: ${problem}`);
    }
    const designation = tube?.designation ?? sec?.id;
    if (!designation) throw new ScriptRunError(`building.setSection: "${section}" isn't a section in the Structural catalogue.`);
    const tee = isPrecastSection(sec) && sec.family === "double_tee";
    if (opts.width !== undefined && !tee) throw new ScriptRunError(`building.setSection: ${designation} isn't a double tee, so it takes no flange width; leave width out.`);
    editElementValues(ctx, ids, {
      "struct.section": designation,
      // Dimensions of its own go in with the name; a catalogue section drops any it had.
      [SECTION_DEFINITION_KEY]: own ? own.definition : null,
      ...(opts.width !== undefined ? { "struct.flange_width": mm(opts.width, "Flange width") } : tee ? {} : { "struct.flange_width": null }),
    });
  },
  /** Straight reinforcing bars along X and Y, without sizing, cover or development checks. */
  rebarMat(ctx: ScriptContext, spec: RebarMatSpec & { readonly level: string }): string[] {
    assertKnownOptions(spec, MAT_KEYS, "rebarMat");
    const bars = straightBarMat(levelOf(ctx, spec.level), spec, () => ctx.id("rebar"));
    for (const bar of bars) ctx.edit(bar);
    return bars.map(bar => bar.elementId);
  },
  /** A concrete pad footing (`struct.footing_pad`) centered at `at` below `level` (plus optional `baseOffset`); returns its id. */
  footing(
    ctx: ScriptContext,
    spec: {
      readonly level: string;
      readonly at: PlanPoint;
      /** The rectangle's width; with `outline` it is not needed (the footing's size is the outline's bounding box). */
      readonly width?: Measure;
      readonly depth?: Measure;
      /** A simple polygon footprint (concave allowed) as corners relative to `at`, in the footing's frame, before `rotationDeg`. */
      readonly outline?: readonly (PlanPoint & { /** The edge from this corner to the next is an arc: the tangent of a quarter of its angle, positive turning left. */ readonly bulge?: number })[];
      readonly thickness?: Measure;
      readonly rotationDeg?: number;
      readonly baseOffset?: Measure;
      readonly mark?: string;
      readonly label?: string;
      readonly typeId?: string;
      readonly classId?: string;
      readonly material?: string;
      readonly values?: Readonly<Record<string, number | string | boolean>>;
      readonly id?: string;
    },
  ): string {
    assertKnownOptions(spec, FOOTING_OPTIONS, "footing");
    let outlineValue: string | undefined;
    let size: ElementSize | undefined;
    if (spec.outline) {
      if (spec.width !== undefined || spec.depth !== undefined) throw new Error("A footing with an outline takes its size from the outline. Leave width and depth out.");
      const corners = spec.outline.map((p, i) => ({ x: mm(p.x, `Footing outline corner ${i + 1} x`), y: mm(p.y, `Footing outline corner ${i + 1} y`), ...(p.bulge ? { bulge: p.bulge } : {}) }));
      if (corners.some((c) => "bulge" in c && !(Math.abs(c.bulge ?? 0) <= 1))) throw new Error("A footing outline's bulge is at most 1 either way, a half circle.");
      const chords = outlineChords(corners), problem = outlineProblem(chords);
      if (problem) throw new Error(`This footing outline can't be used: ${problem}. Give 3 or more corners of a simple polygon (no crossing edges, no repeated corners, some area).`);
      outlineValue = outlineCornersText(corners);
      const xs = chords.map((c) => c.x);
      const ys = chords.map((c) => c.y);
      size = { widthMm: Math.max(...xs) - Math.min(...xs), depthMm: Math.max(...ys) - Math.min(...ys) };
    } else {
      if (spec.width === undefined) throw new Error("A footing needs a width, or an outline of corners.");
      size = sizeMm({ width: spec.width, depth: spec.depth ?? spec.width });
    }
    const mergedValues =
      spec.material || spec.values || spec.thickness || spec.mark || outlineValue
        ? {
            ...(spec.values ?? {}),
            ...(outlineValue ? { [FOOTING_OUTLINE_KEY]: outlineValue } : {}),
            ...(spec.material ? { [MATERIAL_ID_KEY]: spec.material } : {}),
            ...(spec.thickness ? { "struct.footing_thickness_mm": mm(spec.thickness, "Footing thickness") } : {}),
            ...(spec.mark ? { mark: spec.mark } : {}),
          }
        : undefined;
    const command: CreateElement = {
      type: "create_element",
      elementId: spec.id ?? ctx.id("ftg"),
      levelId: levelOf(ctx, spec.level),
      kind: "component",
      category: "footing",
      classId: spec.classId ?? "struct.footing_pad",
      placement: {
        kind: "point",
        position: planMm(spec.at, "Footing point"),
        ...(spec.rotationDeg !== undefined ? { rotationDeg: spec.rotationDeg } : {}),
      },
      ...(spec.typeId ? { typeId: spec.typeId } : {}),
      ...(spec.label ? { label: spec.label } : {}),
      ...(spec.baseOffset ? { baseOffsetMm: mm(spec.baseOffset, "Footing offset") } : {}),
      ...(size ? { size } : {}),
      ...(mergedValues ? { values: mergedValues } : {}),
    };
    ctx.edit(command);
    return command.elementId;
  },
  /**
   * Join two or more footings into one whose footprint is the exact union of theirs (concave and L shapes kept, never a bounding
   * rectangle). An explicit operation: nothing is merged because footings overlap. Tops, bottoms and thickness must match within
   * `tolerance` (default 1 mm); a class, type or material difference refuses unless `onConflict: "keepSurvivor"`; tags or
   * dimensions on a footing that goes away refuse unless `annotations: "drop"`. The survivor (the first, or `survivor`) keeps its
   * id, mark, tags and the columns that bear on it; the others are deleted and their marks recorded in `struct.footing_joined_from`.
   * Returns the survivor's id, the absorbed ids, the exact area and the concrete volume counted once.
   */
  /** A foundation construction type (pad, continuous, pile cap, pedestal or pier): its mark, size and reinforcement as typed. One schedule row per type; footings that name it print its mark. Returns its id and mark. */
  foundationType(ctx: ScriptContext, spec: FoundationTypeSpec): { readonly id: string; readonly mark: string } {
    return foundationTypeImpl(ctx, spec);
  },
  /** Assigns a foundation type to footings, pedestals or piers. Geometry is not changed. */
  assignFoundationType(ctx: ScriptContext, elementIds: string | readonly string[], typeId: string): void {
    assignFoundationTypeImpl(ctx, elementIds, typeId);
  },
  /** A copy of a foundation type under the next alternate mark (F5.0 to F5.0A). */
  duplicateFoundationType(ctx: ScriptContext, typeId: string): { readonly id: string; readonly mark: string } {
    return duplicateFoundationTypeImpl(ctx, typeId);
  },
  /** Renames a foundation type's mark; its tags follow. */
  renameFoundationType(ctx: ScriptContext, typeId: string, mark: string): void {
    renameFoundationTypeImpl(ctx, typeId, mark);
  },
  /** Preview of the types an older model would get from its untyped footings and piers. Changes nothing. */
  previewFoundationTypes(ctx: ScriptContext) {
    return previewFoundationTypesImpl(ctx);
  },
  joinFootings(ctx: ScriptContext, spec: JoinFootingsSpec): JoinFootingsResult {
    return joinFootingsImpl(ctx, spec);
  },
  /**
   * A continuous footing whose top of footing steps, built as the typical footing step is drawn: the higher footing's bottom
   * drops in stages (at most 2 ft each, two by default) toward the riser and meets the lower footing's bottom; each drop is at
   * least twice a drop from the next, and the last is at least 8 in. back from the riser; the rise is a whole number of 8 in.
   * masonry courses. A value that would break one of these is refused with the limit named. Makes two footings: the higher one
   * (with a stepped bottom, as `joinFootings` makes) and the lower one. A drafting standard, not a code, bearing or frost check.
   */
  footingStep(ctx: ScriptContext, spec: FootingStepSpec): FootingStepResult {
    return footingStepImpl(ctx, spec, { footing: building.footing });
  },
  /**
   * Link a strip footing to the pad footings it runs into (`struct.footing_butts_to`): an explicit, reversible
   * association, not a merge. Each footing keeps its own id, type, mark, tags and schedule row; the strip's body and
   * concrete leave out the part under each pad (counted once, in the pad) and keep any part deeper than the pad's
   * bottom. Editing a pad moves the strip's end. Tops must match within `tolerance` (default 1 mm, at most 50 mm);
   * outlines must be convex and not stepped; no chains. States nothing about structural continuity. Returns the strip,
   * every pad it now butts to, and its own area and concrete after the pads are taken out.
   */
  buttFooting(ctx: ScriptContext, spec: ButtFootingSpec): ButtFootingResult {
    return buttFootingImpl(ctx, spec);
  },
  /** Release a strip footing from some or all of the pads it butts to; it is drawn and counted whole again. */
  unbuttFooting(ctx: ScriptContext, spec: UnbuttFootingSpec): UnbuttFootingResult {
    return unbuttFootingImpl(ctx, spec);
  },
  /** A round pile (`struct.pile`) of `diameter`, its top at `level` (plus optional `baseOffset`), running down by `length`; returns its id. */
  pile(
    ctx: ScriptContext,
    spec: {
      readonly level: string;
      readonly at: PlanPoint;
      readonly diameter: Measure;
      readonly length?: Measure;
      readonly baseOffset?: Measure;
      readonly mark?: string;
      readonly label?: string;
      readonly typeId?: string;
      readonly material?: string;
      readonly values?: Readonly<Record<string, number | string | boolean>>;
      readonly id?: string;
    },
  ): string {
    assertKnownOptions(spec, PILE_OPTIONS, "pile");
    const diameterMm = mm(spec.diameter, "Pile diameter");
    if (!(diameterMm > 0)) throw new Error("Pile diameter must be more than zero. Give the pile's width across, for example units.in(16).");
    const lengthMm = spec.length !== undefined ? mm(spec.length, "Pile length") : undefined;
    const stated = lengthMm ?? spec.values?.["struct.pile_length_mm"];
    const type = stated === undefined && spec.typeId ? ctx.model.get(spec.typeId) : undefined;
    const effective = stated ?? (type?.kind === "element_type" ? type.values?.["struct.pile_length_mm"] : undefined);
    if (typeof effective !== "number" || !Number.isFinite(effective) || effective <= 0) {
      throw new Error("Pile length must be more than zero. Give the length from its top to its tip, for example units.ft(30), or set it on the pile type.");
    }
    const mergedValues =
      spec.material || spec.values || lengthMm !== undefined || spec.mark
        ? {
            ...(spec.values ?? {}),
            ...(spec.material ? { [MATERIAL_ID_KEY]: spec.material } : {}),
            ...(lengthMm !== undefined ? { "struct.pile_length_mm": lengthMm } : {}),
            ...(spec.mark ? { mark: spec.mark } : {}),
          }
        : undefined;
    const command: CreateElement = {
      type: "create_element",
      elementId: spec.id ?? ctx.id("pile"),
      levelId: levelOf(ctx, spec.level),
      kind: "component",
      category: "pile",
      classId: "struct.pile",
      placement: { kind: "point", position: planMm(spec.at, "Pile point") },
      ...(spec.typeId ? { typeId: spec.typeId } : {}),
      ...(spec.label ? { label: spec.label } : {}),
      ...(spec.baseOffset ? { baseOffsetMm: mm(spec.baseOffset, "Pile offset") } : {}),
      size: { widthMm: diameterMm, depthMm: diameterMm },
      ...(mergedValues ? { values: mergedValues } : {}),
    };
    ctx.edit(command);
    return command.elementId;
  },
  /**
   * A concrete foundation pedestal or pier (`struct.pedestal`) centred at `at` on `level`: `width` by `depth` (turned
   * by `rotationDeg`) or, with `shape: "round"`, a circle of `width` as diameter. Its bottom is at `level` plus
   * `baseOffset` (the top of the footing it stands on) and it rises by `height`; returns its id. A pedestal is not a
   * footing and not a superstructure column: footing and column schedules leave it out, and a column whose base meets
   * its top bears on it, its load passing on to the footing under it.
   */
  pedestal(
    ctx: ScriptContext,
    spec: {
      readonly level: string;
      readonly at: PlanPoint;
      readonly width: Measure;
      readonly depth?: Measure;
      readonly height: Measure;
      readonly shape?: "rectangular" | "round";
      readonly rotationDeg?: number;
      readonly baseOffset?: Measure;
      readonly mark?: string;
      readonly label?: string;
      readonly typeId?: string;
      readonly material?: string;
      readonly values?: Readonly<Record<string, number | string | boolean>>;
      readonly id?: string;
    },
  ): string {
    assertKnownOptions(spec, PEDESTAL_OPTIONS, "pedestal");
    const widthMm = mm(spec.width, "Pedestal width");
    const heightMm = mm(spec.height, "Pedestal height");
    if (!(widthMm > 0)) throw new Error("Pedestal width must be more than zero. Give the width across, for example units.in(24).");
    if (!(heightMm > 0)) throw new Error("Pedestal height must be more than zero. Give the height from its bottom to its top, for example units.in(30).");
    if (spec.shape !== undefined && spec.shape !== "rectangular" && spec.shape !== "round") throw new Error('Pedestal shape must be "rectangular" or "round".');
    const round = spec.shape === "round";
    if (round && spec.depth !== undefined && Math.abs(mm(spec.depth, "Pedestal depth") - widthMm) > 0.05) throw new Error("A round pedestal takes its width as its diameter. Leave depth out, or make it the same.");
    const depthMm = round || spec.depth === undefined ? widthMm : mm(spec.depth, "Pedestal depth");
    if (!(depthMm > 0)) throw new Error("Pedestal depth must be more than zero. Give the depth across, for example units.in(24).");
    const command: CreateElement = {
      type: "create_element",
      elementId: spec.id ?? ctx.id("ped"),
      levelId: levelOf(ctx, spec.level),
      kind: "component",
      category: "pedestal",
      classId: "struct.pedestal",
      placement: { kind: "point", position: planMm(spec.at, "Pedestal point"), ...(spec.rotationDeg !== undefined && !round ? { rotationDeg: spec.rotationDeg } : {}) },
      ...(spec.typeId ? { typeId: spec.typeId } : {}),
      ...(spec.label ? { label: spec.label } : {}),
      ...(spec.baseOffset ? { baseOffsetMm: mm(spec.baseOffset, "Pedestal offset") } : {}),
      size: { widthMm, depthMm },
      values: {
        ...(spec.values ?? {}),
        ...(spec.material ? { [MATERIAL_ID_KEY]: spec.material } : {}),
        ...(spec.mark ? { mark: spec.mark } : {}),
        "struct.pedestal_height_mm": heightMm,
        ...(round ? { "struct.pedestal_shape": "round" } : {}),
      },
    };
    ctx.edit(command);
    return command.elementId;
  },
  /**
   * Draws a countertop with its cutouts, over one straight run of cabinets or from its own corners. It is an element of
   * its own, not a floor. Returns its id.
   */
  countertop(ctx: ScriptContext, spec: CountertopSpec): string {
    return drawCountertop(ctx, spec);
  },

  /** Each countertop's size, the casework under it, what stands in its cutouts, and what doesn't fit. Edits nothing. */
  countertopReport(ctx: ScriptContext, spec: CountertopReportSpec = {}): readonly CountertopReport[] {
    return reportCountertops(ctx, spec);
  },

  /**
   * A piece of furniture or casework: a box `width` by `depth` centred at `at` on `level`, `height` tall from
   * `baseOffset` above the floor (an upper cabinet starts above it); returns its id. Without `height` it is drawn
   * at its category's usual height (furniture 760 mm, casework 900 mm).
   */
  furniture(
    ctx: ScriptContext,
    spec: {
      readonly level: string;
      readonly at: PlanPoint;
      readonly width: Measure;
      readonly depth?: Measure;
      readonly height?: Measure;
      readonly baseOffset?: Measure;
      readonly category?: "furniture" | "casework";
      readonly rotationDeg?: number;
      readonly label?: string;
      readonly typeId?: string;
      readonly values?: Readonly<Record<string, number | string | boolean>>;
      readonly id?: string;
    },
  ): string {
    assertKnownOptions(spec, FURNITURE_OPTIONS, "furniture");
    const size = sizeMm({ width: spec.width, depth: spec.depth ?? spec.width, height: spec.height });
    const command: CreateElement = {
      type: "create_element",
      elementId: spec.id ?? ctx.id(spec.category === "casework" ? "case" : "furn"),
      levelId: levelOf(ctx, spec.level),
      kind: "component",
      category: spec.category ?? "furniture",
      placement: {
        kind: "point",
        position: planMm(spec.at, "Furniture point"),
        ...(spec.rotationDeg !== undefined ? { rotationDeg: spec.rotationDeg } : {}),
      },
      ...(spec.typeId ? { typeId: spec.typeId } : {}),
      ...(spec.label ? { label: spec.label } : {}),
      ...(spec.baseOffset ? { baseOffsetMm: mm(spec.baseOffset, "Furniture base offset") } : {}),
      ...(size ? { size } : {}),
      ...(spec.values ? { values: spec.values } : {}),
    };
    ctx.edit(command);
    return command.elementId;
  },
  /**
   * Set a piece of furniture's or casework's own height, from its base; its base and plan box stay. Reads the
   * piece from the working model (bring `component` in `reads.kinds`).
   */
  setFurnitureHeight(ctx: ScriptContext, componentId: string, height: Measure): void {
    const heightMm = mm(height, "Furniture height");
    const placement = onWorking(ctx, "building.setFurnitureHeight", (model) => {
      const el = model.elements[componentId];
      if (el?.kind !== "component") throw new ScriptRunError(`"${componentId}" isn't a piece of furniture or casework in the script slice. Include "component" in reads.kinds.`);
      const view = elementPlacementOf(model.elements, el);
      if (!view?.levelKnown || view.placement.kind !== "point") throw new ScriptRunError(`"${componentId}" isn't on a level the script can read. Bring levels into the script (reads.levels).`);
      // A piece with no height of its own stands on its floor, as it is drawn: keep it there.
      return storedComponentHeightMm(el) === null ? { ...view.placement, offsetMm: componentBaseMm(el) } : view.placement;
    });
    ctx.edit({ type: "set_element_placement", elementId: componentId, placement, heightMm });
  },
  /** Sets an existing ceiling's thickness, up from its underside (its height stays where it is); `null` takes its own thickness away, so it is drawn 20 mm thick. */
  setCeilingThickness(ctx: ScriptContext, ceilingId: string, thickness: Measure | null): void {
    ctx.edit({ type: "edit_ceiling", ceilingId, thicknessMm: thickness === null ? null : mm(thickness, "Ceiling thickness") });
  },
  /**
   * Move the tops of existing walls: up to a level (and an offset above it, negative below), or to the
   * underside of the slab above ("structure above"), a ceiling or a roof, optionally one element's and offset;
   * the same `top` `building.walls` takes. Each wall keeps its ends, base, thickness, type, values and openings;
   * its height then follows its new top. One `set_element_placement` per wall, all in the script's one undo
   * step. Refused in words, before anything changes: an id that isn't a wall, a curved wall, and a top that
   * isn't one of those. Bring the walls (and, for a surface, the slabs, ceilings or roofs) in `reads.kinds`.
   */
  setWallTop(ctx: ScriptContext, wallIds: string | readonly string[], top: WallTop): void {
    const fields = topFields(ctx, top);
    const next: LineTop = "topSurface" in fields ? { surface: toBinding(fields.topSurface) } : { topLevelId: asElementId(fields.topLevelId), ...(fields.topOffsetMm !== undefined ? { offsetMm: fields.topOffsetMm } : {}) };
    for (const { id, line } of wallLines(ctx, "building.setWallTop", wallIds)) {
      ctx.edit({ type: "set_element_placement", elementId: id, placement: withLineTop(line, next) });
    }
  },
  /**
   * Move the bases of existing walls: on their level raised by an offset (both ends; negative: below it), or
   * on the top of the slab under them ("slab below"), optionally offset; the same `base` `building.walls`
   * takes. Each wall keeps its ends, top, thickness, type, values and openings. A wall whose top follows a
   * level or a surface keeps that top and changes height; one with a set height keeps its height, so its top
   * moves with its base. Refused in words as `setWallTop` is.
   */
  setWallBase(ctx: ScriptContext, wallIds: string | readonly string[], base: WallBase): void {
    const fields = baseFields(base);
    const next: LineBase = "baseSurface" in fields ? { surface: toBinding(fields.baseSurface) } : { offsetMm: fields.baseOffsetMm, ...(fields.endOffsetMm !== undefined ? { endOffsetMm: fields.endOffsetMm } : {}) };
    for (const { id, line } of wallLines(ctx, "building.setWallBase", wallIds)) {
      ctx.edit({ type: "set_element_placement", elementId: id, placement: withLineBase(line, next) });
    }
  },
  /** A glazed architectural storefront / curtain wall from `from` to `to`; returns its id. It frames the doors and windows hosted in it: mullions at each jamb, a bar at each head and raised sill. */
  curtainWall(ctx: ScriptContext, spec: WallSpec & { readonly mullionMaterial?: string; readonly glazingMaterial?: string; readonly mullions?: MullionSpec }): string {
    assertKnownOptions(spec, CURTAIN_WALL_OPTIONS, "curtainWall");
    const { from, to, values, material, mullionMaterial, glazingMaterial, mullions, ...rest } = spec;
    const framing = Object.entries(mullions ? mullionValuesOf(mullions, onWorking(ctx, "building.curtainWall", unitSystemOf)) : {}).flatMap(([k, v]) => (v === null ? [] : [[k, v] as const]));
    return chain(ctx, "wall", {
      ...rest,
      points: [from, to],
      material: material ?? "architecture.curtain_wall_glass",
      values: {
        ...(values ?? {}),
        "architecture.wall_function": "CURTAIN",
        ...(mullionMaterial ? { "architecture.mullion_material": mullionMaterial } : {}),
        ...(glazingMaterial !== undefined ? glazingMaterialValue(ctx, glazingMaterial, "building.curtainWall") : {}),
        ...Object.fromEntries(framing),
      },
    }).element(1);
  },
  /**
   * Set how storefronts are framed: mullion spacing or exact positions, face width and transom heights. Give wall ids,
   * wall type ids (every storefront of the type follows) or both. A wall's own setting beats its type's.
   */
  setMullions(ctx: ScriptContext, ids: string | readonly string[], spec: MullionSpec): void {
    const elementIds = typeof ids === "string" ? [ids] : [...ids];
    const values = onWorking(ctx, "building.setMullions", (model) => {
      for (const id of elementIds) {
        const el = model.elements[id];
        if (!el) throw new ScriptRunError(`"${id}" isn't in the script's model. Check the id, and include "wall" or "element_type" in reads.kinds.`);
        const takesThem = el.kind === "element_type" ? !el.forKinds || el.forKinds.includes("wall") : isCurtainWall(el, model.elements);
        if (!takesThem) throw new ScriptRunError(`"${id}" is not a storefront or a wall type. Make the wall with building.curtainWall.`);
      }
      return mullionValuesOf(spec, unitSystemOf(model));
    });
    if (elementIds.length > 0 && Object.keys(values).length > 0) editElementValues(ctx, elementIds, values);
  },
  /**
   * The panes of one storefront by size, and its bars: each pane's clear width and height between the bars, how many
   * there are of each size and where, and the length of uprights and rails. Give `glassBite` for the glass sizes too.
   * It reads the layout every view draws. Lengths are mm and areas m². Edits nothing. Needs the complete model.
   */
  curtainWallPanels(ctx: ScriptContext, wallId: string, spec: CurtainWallPanelsSpec = {}): CurtainWallPanels {
    const helper = "building.curtainWallPanels";
    assertKnownOptions(spec, CURTAIN_WALL_PANELS_OPTIONS, helper);
    const bite = spec.glassBite === undefined ? undefined : mm(spec.glassBite, "Glass bite");
    if (bite !== undefined && !(bite >= 0 && bite <= 100)) throw new ScriptRunError(`${helper}: glassBite must be from 0 to 100 mm at each edge.`);
    return onCompleteWorking(ctx, helper, (model) => {
      const wall = model.elements[wallId];
      if (!wall) throw new ScriptRunError(`${helper}: no element "${wallId}" in the model.`);
      const found = curtainWallPanels(model.elements, wall, bite === undefined ? {} : { glassBiteMm: bite });
      if ("problem" in found) throw new ScriptRunError(`${helper}: "${wallId}" ${CURTAIN_WALL_PANELS_REFUSED[found.problem]}`);
      return found;
    });
  },
  /** Move a wall by a plan delta, carrying joined walls and collinear slab/ceiling/roof edges unless `disjoin: true`. */
  moveWall(ctx: ScriptContext, wallId: string, delta: PlanPoint, opts?: { readonly disjoin?: boolean }): void {
    if (opts) assertKnownOptions(opts, MOVE_WALL_OPTIONS, "moveWall");
    ctx.edit({ type: "move_wall", wallId, delta: planMm(delta, "Delta"), ...(opts?.disjoin ? { disjoin: true } : {}) });
  },
  /** Compares two proposed edits on the same saved input snapshot without staging either. */
  compareWallAlternatives(ctx: ScriptContext, spec: WallAlternativesSpec): WallAlternativesResult {
    return compareWallAlternatives(ctx, spec);
  },
  /** Resize about the existing centre station and sill. Give both dimensions for a round opening. */
  resizeOpening(ctx: ScriptContext, openingId: string, size: { readonly width?: Measure; readonly height?: Measure }): void {
    ctx.edit({
      type: "set_opening_size", elementIds: [openingId],
      ...(size.width !== undefined ? { widthMm: mm(size.width, "Opening width") } : {}),
      ...(size.height !== undefined ? { heightMm: mm(size.height, "Opening height") } : {}),
    });
  },
  /**
   * Slide a door, window or plain opening along its host wall by a plan delta (without moving the host wall). A plain opening can go
   * right up to either end. A door or window stops 50 mm short, unless it is asked to land exactly at the end or already stood nearer.
   */
  moveOpening(ctx: ScriptContext, openingId: string, delta: PlanPoint): void {
    ctx.edit({ type: "move_elements", ids: [openingId], delta: planMm(delta, "Opening delta") });
  },
  /**
   * Record the intended counterpart of a wall end. Pass null to clear that end's attachment.
   * The attachment stays with the named end: set it again after placing a wall with its start and end swapped.
   */
  setWallEndAttachment(
    ctx: ScriptContext, wallId: string, end: "start" | "end",
    target: { readonly wallId: string; readonly part: "start" | "end" | "face" } | null,
  ): void {
    ctx.edit({ type: "set_wall_end_attachment", wallId, end, target });
  },
  /**
   * Stretch or shorten one end of a straight beam to `to` in plan. The other end, the section, material, roll and both end heights
   * (offsets) stay as they are, so a sloped beam keeps its slope's offsets. This is what dragging a beam's end grip in the plan
   * does. Snapping to a column or another beam is a choice of `to`; it records no connection. Refused in words: an id that is
   * not a beam, a curved beam, and an end moved onto the other end (no length).
   */
  moveBeamEnd(ctx: ScriptContext, beamId: string, end: "start" | "end", to: PlanPoint): void {
    const target = planMm(to, "Beam end");
    const line = onWorking(ctx, "building.moveBeamEnd", (model) => {
      const el = model.elements[beamId];
      if (!el) throw new ScriptRunError(`"${beamId}" isn't in the script's model. Check the id, and include "beam" in reads.kinds.`);
      if (el.kind !== "beam") throw new ScriptRunError(`"${beamId}" is ${/^[aeiou]/.test(el.kind) ? "an" : "a"} ${el.kind.replace(/[._]/g, " ")}, not a beam; building.moveBeamEnd changes beams only.`);
      const view = elementPlacementOf(model.elements, el);
      if (!view || view.placement.kind !== "line") throw new ScriptRunError(`"${beamId}" is not a straight beam; building.moveBeamEnd changes straight beams only.`);
      if (!view.levelKnown) throw new ScriptRunError(`"${beamId}" has no level the script can read. Bring levels into the script (reads.levels).`);
      return view.placement;
    });
    const placement = withMovedLineEnd(line, end, target);
    if (typeof placement === "string") throw new ScriptRunError(`building.moveBeamEnd: ${placement}`);
    ctx.edit({ type: "set_element_placement", elementId: beamId, placement });
  },
  /**
   * Move whole beams, columns and footings by a plan delta, as dragging them in the editor does: both ends of a beam go together,
   * and levels, heights, section, material and values stay. Footings anchored to a moved column follow it. Beams and unanchored
   * footings that merely meet a moved column stay where they are: name them too to carry them. A locked element refuses the
   * whole move.
   */
  moveMembers(ctx: ScriptContext, ids: string | readonly string[], delta: PlanPoint): void {
    ctx.edit({ type: "move_elements", ids: typeof ids === "string" ? [ids] : [...ids], delta: planMm(delta, "Delta") });
  },
  /**
   * Move a whole slab without drawing it again: across by `by`, up or down by `rise` (negative lowers), or both. Its holes, slope
   * and turned-down edges go with it, and it keeps its id, thickness, area and values. Parts standing on it follow, with what is
   * mounted on them and their connected runs. Walls bound to its surface are measured again where it lands. Refused in words, and
   * nothing moves, when a wall would lose the surface it is tied to, a connected run can't follow, or something is locked.
   * Pipes and ducts that only pass through a hole stay: check clashes after.
   */
  moveSlab(ctx: ScriptContext, slabId: string, move: { readonly by?: PlanPoint; readonly rise?: Measure }): void {
    if (!move.by && !move.rise) throw new ScriptRunError("building.moveSlab needs `by`, `rise` or both: how far across, and how far up or down.");
    onWorking(ctx, "building.moveSlab", (model) => {
      const el = model.elements[slabId];
      if (!el) throw new ScriptRunError(`"${slabId}" isn't in the script's model. Check the id, and include "slab" in reads.kinds.`);
      if (el.kind !== "slab") throw new ScriptRunError(`"${slabId}" is ${/^[aeiou]/.test(el.kind) ? "an" : "a"} ${el.kind.replace(/[._]/g, " ")}, not a slab; building.moveSlab moves slabs only.`);
    });
    const dzMm = move.rise ? mm(move.rise, "Rise") : 0;
    ctx.edit({ type: "move_elements", ids: [slabId], delta: move.by ? planMm(move.by, "By") : { x: 0, y: 0 }, ...(dzMm !== 0 ? { dzMm } : {}) });
  },
  /**
   * Copy beams, columns, footings and parts by a plan delta, as Copy and Paste in the editor do; returns the new ids in the order
   * given. A copy keeps its level, heights, section, material and values and starts unlocked with no mark and no IFC identity.
   * A reference or anchor between two copied elements joins their copies; one to an element left behind is dropped.
   */
  copyMembers(ctx: ScriptContext, ids: string | readonly string[], delta: PlanPoint): string[] {
    const from = typeof ids === "string" ? [ids] : [...ids];
    const newIds = from.map(() => ctx.id("copy"));
    ctx.edit({ type: "copy_elements", ids: from, newIds, delta: planMm(delta, "Delta") });
    return newIds;
  },
  /** Stretch or move one end of a wall (or any joinable line) to `to`, carrying joined ends unless `disjoin: true`. */
  moveWallEnd(ctx: ScriptContext, wallId: string, end: "start" | "end", to: PlanPoint, opts?: { readonly disjoin?: boolean }): void {
    if (opts) assertKnownOptions(opts, MOVE_WALL_OPTIONS, "moveWallEnd");
    ctx.edit({ type: "move_line_end", elementId: wallId, end, to: planMm(to, "Wall end"), ...(opts?.disjoin ? { disjoin: true } : {}) });
  },
  /**
   * Every material registered in the active add-ons (`kernel.material`), including visual and building-envelope thermal-mass properties.
   * Pass the script's `ctx` to list the model's own materials too (`rendering.defineMaterial`), after the add-ons'.
   */
  materials(ctx?: ScriptContext): readonly {
    readonly id: string;
    readonly name: string;
    readonly category?: string;
    readonly color: string;
    readonly pattern?: string;
    readonly thermalConductivityWPerMK?: number;
    readonly densityKgPerM3?: number;
    readonly specificHeatJPerKgK?: number;
    readonly shgc?: number;
  }[] {
    const list = ctx !== undefined && mayBeScriptContext(ctx)
      ? (onWorkingIfAny(ctx, (model) => [...allMaterials(), ...projectMaterials(model)]) ?? allMaterials())
      : allMaterials();
    return list.map((m) => ({
      id: m.id,
      name: m.name,
      ...(m.category ? { category: m.category } : {}),
      color: m.color,
      ...(m.pattern ? { pattern: m.pattern } : {}),
      ...(m.thermalConductivityWPerMK !== undefined ? { thermalConductivityWPerMK: m.thermalConductivityWPerMK } : {}),
      ...(m.densityKgPerM3 !== undefined ? { densityKgPerM3: m.densityKgPerM3 } : {}),
      ...(m.specificHeatJPerKgK !== undefined ? { specificHeatJPerKgK: m.specificHeatJPerKgK } : {}),
      ...(m.shgc !== undefined ? { shgc: m.shgc } : {}),
    }));
  },
  /**
   * Compute steady-state ISO 6946 / ASHRAE R-value and U-value of a layered wall/roof/floor assembly from material conductivities.
   *
   * `building.assemblyThermal(layers, opts)` reads the add-ons' materials. `building.assemblyThermal(ctx, layers, opts)` also reads
   * the model's own (`project.…`), and `building.assemblyThermal(ctx, "project.stucco_cmu_ci")` reads a saved layer set by id.
   *
   * A layer without a conductivity gives null R and U and is named in `missingLayers`. `{ requireComplete: true }` stops the script instead.
   */
  assemblyThermal: assemblyThermal as AssemblyThermalFn,
  /**
   * Inspects the resolved envelope assembly & thermal metadata of a wall, slab,
   * roof, ceiling, opening, or `element_type` in the working model: authored
   * U-factor / R-value / SHGC (element overriding type), assigned material
   * thermal-mass properties (conductivity, density, specific heat), layer-set
   * reference, explicit boundary-condition override (`boundary.condition`), and
   * any incomplete or legacy-text fields that need authoring before EnergyPlus.
   */
  inspectAssembly(ctx: ScriptContext, elementOrTypeId: string): AssemblyThermalInspection {
    return onWorking(ctx, "building.inspectAssembly", (model) => {
      const el = model.elements[elementOrTypeId];
      if (!el || ("deleted" in el && el.deleted)) {
        throw new ScriptRunError(
          `Element or type "${elementOrTypeId}" not found in the script slice. Include its kind (and "element_type") in reads.kinds.`,
        );
      }
      const elVals = "values" in el && el.values ? (el.values as Readonly<Record<string, unknown>>) : undefined;
      const typeId = "typeId" in el && typeof el.typeId === "string" ? el.typeId : undefined;
      const typeEl = typeId ? model.elements[typeId] : undefined;
      const typeVals = typeEl && "values" in typeEl && typeEl.values ? (typeEl.values as Readonly<Record<string, unknown>>) : undefined;

      const pickVal = (...keys: readonly string[]): { readonly value: unknown; readonly from: "element" | "type" | "none" } => {
        for (const k of keys) {
          if (elVals && elVals[k] !== undefined && elVals[k] !== null && elVals[k] !== "") {
            return { value: elVals[k], from: "element" };
          }
        }
        for (const k of keys) {
          if (typeVals && typeVals[k] !== undefined && typeVals[k] !== null && typeVals[k] !== "") {
            return { value: typeVals[k], from: "type" };
          }
        }
        return { value: undefined, from: "none" };
      };

      const rawU = pickVal("architecture.thermal_transmittance", "thermal.u_value", "u_value");
      const rawR = pickVal("architecture.r_value", "thermal.r_value", "r_value");
      const rawShgc = pickVal("architecture.shgc", "thermal.shgc", "shgc");
      const uValue = parseThermalTextValue(rawU.value, "u_value");
      const rValue = parseThermalTextValue(rawR.value, "r_value");
      const shgc = parseThermalTextValue(rawShgc.value, "shgc");

      const matPick = pickVal(MATERIAL_ID_KEY);
      const materialId = typeof matPick.value === "string" ? matPick.value : undefined;
      const matDef = materialId ? (materialIn(model.elements, materialId) ?? undefined) : undefined;
      const layerSetPick = pickVal(MATERIAL_LAYER_SET_KEY);
      const materialLayerSetId = typeof layerSetPick.value === "string" ? layerSetPick.value : undefined;
      // Use the same slab value as space boundaries. An empty string is
      // stored on the instance. Only removing it restores the type value.
      const condition = el.kind === "slab"
        ? elementTypeValue(model.elements, el, ELEMENT_BOUNDARY_CONDITION_KEY)
        : pickVal(ELEMENT_BOUNDARY_CONDITION_KEY).value;
      const boundaryCondition = typeof condition === "string" ? condition : undefined;

      const thicknessCandidate =
        ("thickness" in el && typeof el.thickness === "number" ? el.thickness : undefined) ??
        ("thicknessMm" in el && typeof el.thicknessMm === "number" ? el.thicknessMm : undefined) ??
        (typeof pickVal("thicknessMm", "thickness_mm", "architecture.thickness_mm", "wall.thickness", "slab.thickness", "roof.thickness").value === "number"
          ? (pickVal("thicknessMm", "thickness_mm", "architecture.thickness_mm", "wall.thickness", "slab.thickness", "roof.thickness").value as number)
          : undefined);

      const isGlazedOpening = el.kind === "opening" && el.openingType !== "door" && el.openingType !== "opening" && el.openingType !== "cased_opening";
      const incompleteFields: string[] = [];
      if (uValue.needsUpgrade) incompleteFields.push("uValue (legacy text — upgrade to numeric SI)");
      if (rValue.needsUpgrade) incompleteFields.push("rValue (legacy text — upgrade to numeric SI)");
      if (shgc.needsUpgrade) incompleteFields.push("shgc (legacy text — upgrade to numeric)");
      const layerSet = materialLayerSetId ? layerSetIn(model.elements, materialLayerSetId) : undefined;
      const layerSetThermal = layerSet ? assemblyThermalSummary(layerSet, { elements: model.elements }) : undefined;
      const hasAuthoredUR = uValue.parsedNumericSi !== undefined || rValue.parsedNumericSi !== undefined;
      if (materialLayerSetId && !layerSet) {
        incompleteFields.push(`material.layer_set ${materialLayerSetId} is not registered by any active add-on`);
      }
      for (const m of layerSetThermal?.missingLayers ?? []) {
        incompleteFields.push(`material.layer_set ${materialLayerSetId}: ${assemblyMissingLayerWords(m)}`);
      }
      layerSet?.layers.forEach((l, i) => {
        const m = l.thicknessMm > 0 ? materialIn(model.elements, l.materialId) : undefined;
        if (m?.thermalConductivityWPerMK !== undefined && (m.densityKgPerM3 === undefined || m.specificHeatJPerKgK === undefined)) {
          incompleteFields.push(`material.layer_set ${materialLayerSetId}: layer ${i + 1} ${l.materialId} has no density/specific heat (modelled without mass)`);
        }
      });
      if (isGlazedOpening) {
        if (uValue.parsedNumericSi === undefined) incompleteFields.push("uValue (using ASHRAE default)");
        if (shgc.parsedNumericSi === undefined) incompleteFields.push("shgc (using ASHRAE default)");
      } else if (materialLayerSetId && (!layerSetThermal || !layerSetThermal.complete) && !hasAuthoredUR) {
        incompleteFields.push("uValue/rValue (the layer set cannot give one, so the ASHRAE default is used)");
      } else if (
        !hasAuthoredUR &&
        !materialLayerSetId &&
        !(matDef?.thermalConductivityWPerMK && thicknessCandidate && thicknessCandidate > 0)
      ) {
        incompleteFields.push("uValue/rValue or thermal material + thickness (using ASHRAE default)");
      }
      if (!materialLayerSetId && matDef && (matDef.densityKgPerM3 === undefined || matDef.specificHeatJPerKgK === undefined)) {
        incompleteFields.push("material thermal mass (densityKgPerM3 / specificHeatJPerKgK missing — compiles as Material:NoMass)");
      }

      // What EnergyPlus would get for this assembly, by the compiler's own precedence.
      let effective: AssemblyThermalInspection["effective"];
      if (!isGlazedOpening && el.kind !== "opening") {
        const forKind = el.kind === "element_type" ? (el.forKinds?.[0] ?? "wall") : el.kind;
        const classId = "classId" in el && typeof el.classId === "string" ? el.classId : "";
        const category: AnalyticalSurface["category"] =
          forKind === "wall" ? "exterior_wall" : forKind === "ceiling" ? "ceiling" : forKind === "slab" && !classId.includes("roof") ? unpairedFloorCategory(true, boundaryCondition) : "roof";
        const probe: AssemblySurface = {
          id: `inspect:${el.id}`,
          category,
          sourceElementId: el.id,
          ...(materialLayerSetId ? { materialLayerSetId } : {}),
          ...(uValue.parsedNumericSi !== undefined ? { uValue } : {}),
          ...(rValue.parsedNumericSi !== undefined ? { rValue } : {}),
        };
        const resolved = resolveSurfaceThermalAssembly(model, probe);
        if (resolved.layerSetIssue && !resolved.layerSetMissing) incompleteFields.push(resolved.layerSetIssue);
        const source: NonNullable<AssemblyThermalInspection["effective"]>["source"] =
          resolved.thermalMassMode === "default"
            ? "default"
            : resolved.layerSetId && !resolved.authoredTarget
              ? "layer_set"
              : hasAuthoredUR
                ? "authored"
                : "material";
        effective = {
          source,
          constructionName: resolved.constructionName,
          uValueWPerM2K: resolved.uValueWPerM2K,
          rSiM2KPerW: resolved.totalRSiM2KPerW,
          heatCapacityJPerM2K: resolved.heatCapacityJPerM2K,
          warnings: resolved.warnings,
        };
      }

      const name =
        ("name" in el && typeof el.name === "string" && el.name.trim()) ||
        ("label" in el && typeof el.label === "string" && el.label.trim()) ||
        el.id;
      const typeName =
        typeEl && "name" in typeEl && typeof typeEl.name === "string" && typeEl.name.trim()
          ? typeEl.name.trim()
          : undefined;

      return {
        elementId: el.id,
        kind: el.kind,
        name,
        ...(typeId ? { typeId } : {}),
        ...(typeName ? { typeName } : {}),
        ...(thicknessCandidate !== undefined ? { thicknessMm: thicknessCandidate } : {}),
        ...(materialId ? { materialId } : {}),
        ...(matDef
          ? {
              material: {
                id: matDef.id,
                name: matDef.name,
                ...(matDef.category ? { category: matDef.category } : {}),
                ...(matDef.thermalConductivityWPerMK !== undefined ? { thermalConductivityWPerMK: matDef.thermalConductivityWPerMK } : {}),
                ...(matDef.densityKgPerM3 !== undefined ? { densityKgPerM3: matDef.densityKgPerM3 } : {}),
                ...(matDef.specificHeatJPerKgK !== undefined ? { specificHeatJPerKgK: matDef.specificHeatJPerKgK } : {}),
                ...(matDef.shgc !== undefined ? { shgc: matDef.shgc } : {}),
              },
            }
          : {}),
        ...(materialLayerSetId ? { materialLayerSetId } : {}),
        ...(layerSetThermal ? { layerSetThermal } : {}),
        ...(boundaryCondition ? { boundaryCondition } : {}),
        uValue,
        rValue,
        shgc,
        ...(effective ? { effective } : {}),
        incompleteFields,
      };
    });
  },
  /**
   * A wall's, slab's or roof's material layers, exterior (or top) layer first: each layer's material, its colour,
   * thickness and function, the face its first layer is on (a wall's `material.exterior_side`), and whether the layers add up to
   * its thickness within the IFC import's tolerance (10 mm, or 2 % of a thicker element). `fits` is the check an IFC
   * import makes before bringing a file's layers in, and an IFC export makes before saying where they lie. Its own
   * layer set, else its type's. Null when it names none.
   */
  layers(ctx: ScriptContext, elementId: string): ElementLayers | null {
    return onWorking(ctx, "building.layers", (model) => {
      const el = model.elements[elementId];
      if (!el || ("deleted" in el && el.deleted)) {
        throw new ScriptRunError(`Element "${elementId}" not found in the script slice. Include its kind (and "element_type") in reads.kinds.`);
      }
      const set = layerSetOf(model.elements, el);
      const fit = layerFitOf(model.elements, el);
      if (!set || !fit) return null;
      const totalMm = Math.round(fit.layersMm * 100) / 100;
      const side = elementTypeValue(model.elements, el, MATERIAL_EXTERIOR_SIDE_KEY);
      return {
        layerSet: set.id,
        name: set.name ?? null,
        layers: set.layers.map((l) => {
          const material = materialIn(model.elements, l.materialId);
          return { materialId: l.materialId, material: material?.name ?? null, color: material?.color ?? null, opacity: material ? (material.opacity ?? 1) : null, thicknessMm: l.thicknessMm, function: l.function ?? null, studSpace: isStudSpaceLayer(model.elements, l) };
        }),
        exteriorSide: side === "left" || side === "right" ? side : null,
        totalMm,
        thicknessMm: fit.bodyMm,
        toleranceMm: fit.toleranceMm,
        fits: fit.fits,
      };
    });
  },
  /**
   * What is inside a wall, floor or ceiling at one place: the layers with their thicknesses, the framing, pipes, ducts
   * and conduit in a round window there, and everything a line through its middle crosses. Only what the model holds:
   * `members: []` is "no framing modeled here", and `layersMissing` says why an element's layers can't be placed.
   * The same answer a person gets holding 3 in a walk. Needs `reads: { all: true }`.
   */
  lookInside(ctx: ScriptContext, spec: LookInsideSpec): LookInsideResult {
    return lookInsideImpl(ctx, spec);
  },
  /** Three lengths between model points, using the same calculation as run ends and Walk. */
  measureDistance(from: Point3Spec, to: Point3Spec): { length: Measure; horizontal: Measure; height: Measure } {
    const point = (p: Point3Spec) => ({ x: mm(p.x, "X"), y: mm(p.y, "Y"), z: mm(p.z, "Elevation") });
    const reading = measurePoints(point(from), point(to));
    if (!reading) throw new Error("Choose two points with finite coordinates.");
    const length = (value: typeof reading.distance) => measure("length", qtyIn(value, "mm"), "mm");
    return { length: length(reading.distance), horizontal: length(reading.inPlan), height: length(reading.elevationDifference) };
  },
  /** Assign a registered material id (`building.materials()`) to one or more elements, or take it off with null. */
  setMaterial(ctx: ScriptContext, elementIds: string | readonly string[], materialId: string | null): void {
    const ids = typeof elementIds === "string" ? [elementIds] : [...elementIds];
    editElementValues(ctx, ids, { [MATERIAL_ID_KEY]: materialId });
  },
  /**
   * Give one or more elements a type (a custom type the model has, or a starter
   * type an add-on ships, which comes with the change), or clear it with null.
   * Any typed element (wall, slab, beam, column, component, opening) takes its
   * new type's name and stated drawn size (a face-placed wall keeps its face,
   * and openings check host bounds and neighbor overlap); clearing keeps the size.
   */
  setType(ctx: ScriptContext, elementIds: string | readonly string[], typeId: string | null): void {
    const ids = typeof elementIds === "string" ? [elementIds] : [...elementIds];
    ctx.edit({ type: "set_element_type", elementIds: ids, typeId });
  },
  /**
   * Every door, window and open hole in one level's fire-rated walls, held to the ratings you give for each wall
   * rating. No rating is built in. Edits and approves nothing. Needs the complete model.
   */
  ratedOpenings(ctx: ScriptContext, spec: RatedOpeningsSpec): RatedOpenings {
    const helper = "building.ratedOpenings";
    assertKnownOptions(spec, RATED_OPENINGS_OPTIONS, helper);
    return onCompleteWorking(ctx, helper, (model) => {
      const { level, ...rule } = spec;
      const found = ratedOpenings(model.elements, { ...rule, levelId: level });
      if ("refused" in found) throw new ScriptRunError(`${helper}: ${found.refused}`);
      return found;
    });
  },
  /**
   * The floor, wall and ceiling finishes of one level's rooms, read from the materials on what is drawn, with areas.
   * A surface with no material is listed as not stated. Edits nothing. Needs the complete model.
   */
  roomFinishSchedule(ctx: ScriptContext, spec: RoomFinishScheduleSpec): RoomFinishSchedule {
    const helper = "building.roomFinishSchedule";
    assertKnownOptions(spec, ROOM_FINISH_SCHEDULE_OPTIONS, helper);
    if (spec.numbers !== undefined && !Array.isArray(spec.numbers)) throw new ScriptRunError(`${helper}: numbers must be a list of room numbers.`);
    return onCompleteWorking(ctx, helper, (model) => {
      const { level, ...rest } = spec;
      const found = roomFinishSchedule(model, { ...rest, levelId: level });
      if ("refused" in found) throw new ScriptRunError(`${helper}: ${found.refused}`);
      return found;
    });
  },
  /**
   * Every assembly rating an element carries (fire resistance, smoke barrier,
   * sound class, and any kind an add-on registers), read from the element,
   * then its type. With `typeId` (a model type, a starter type, or null for no
   * type), also each rating after that retype, and the ones it would lose or
   * lower: a door swapped for a type that keeps its fire rating can still drop
   * its sound class. Nothing is changed.
   */
  ratings(ctx: ScriptContext, elementId: string, opts: ElementRatingsOptions = {}): ElementRatingsReport {
    assertKnownOptions(opts, RATINGS_OPTION_KEYS, "building.ratings");
    if ("typeId" in opts && opts.typeId !== null && (typeof opts.typeId !== "string" || opts.typeId.trim() === "")) {
      throw new ScriptRunError(`building.ratings typeId is a type id, or null for no type; got ${JSON.stringify(opts.typeId)}.`);
    }
    return onWorking(ctx, "building.ratings", (model) => {
      const el = model.elements[elementId];
      if (!el) throw new ScriptReadError(`No element "${elementId}" in this read. Pass the id of a wall, door, window, slab or other typed element, and include its kind in reads.kinds.`);
      if (el.kind === "element_type") throw new ScriptRunError(`"${elementId}" is a type, not an element. Pass a wall, door or other element that takes it.`);
      const now = elementRatings(model.elements, el);
      if (now.unreadType !== undefined) {
        throw new ScriptReadError(`${elementId}'s type "${now.unreadType}" is outside this read, so its ratings through the type can't be read. Add "element_type" to reads.kinds (or the type's id to reads.ids).`);
      }
      if (!("typeId" in opts)) return { elementId, ratings: now.ratings, losses: [] };
      const typeId = opts.typeId ?? null;
      if (typeId === null) return { elementId, typeId, ...elementRatings(model.elements, el, { type: null }) };
      const own = model.elements[typeId];
      if (own && own.kind !== "element_type") throw new ScriptRunError(`"${typeId}" is a ${own.kind.replace(/_/g, " ")}, not an element type.`);
      const starter = own ? null : starterElementType(typeId);
      const slice = sliceOf(ctx);
      if (starter && slice && !sliceHoldsAll(slice, "element_type") && !slice.reads.ids?.includes(typeId)) {
        throw new ScriptReadError(`Cannot distinguish starter defaults from a saved type "${typeId}" outside this read. Include "element_type" in reads.kinds or the proposed type in reads.ids.`);
      }
      const type = own?.kind === "element_type" ? own : starter ? starterTypeRecord(starter) : null;
      if (!type) throw new ScriptRunError(`No element type "${typeId}" in the model or the add-ons' starter types. Pass a type id the model has (include "element_type" in reads.kinds), a starter type id, or null for no type.`);
      // The same lines set_element_type holds, so a swap read here is one building.setType can make.
      if (type.forKinds && !type.forKinds.includes(el.kind)) throw new ScriptRunError(`${type.name} is a type for ${type.forKinds.map((k) => `${k}s`).join(" and ")}; ${elementId} is a ${el.kind.replace(/_/g, " ")}.`);
      if (starter?.variant !== undefined && el.kind === "opening" && el.openingType !== starter.variant) throw new ScriptRunError(`${type.name} is a ${starter.variant.replace(/_/g, " ")} type; ${elementId} is a ${el.openingType.replace(/_/g, " ")}.`);
      return { elementId, typeId, ...elementRatings(model.elements, el, { type, name: type.name }) };
    });
  },
  /**
   * The door handover review: for each door, the fire rating its schedule
   * prints, every rating the door carries, its wall's ratings next to the wall
   * type's own, and the building code the model records, read together.
   * `notes` says what to look at before the handover in words (a 45-minute
   * door in a 1-hour wall, a wall that overrides its type, a schedule cell that
   * doesn't read, no code recorded). It never works out the rating a code
   * requires and approves nothing. Edits nothing. Needs the complete model.
   */
  doorHandover(ctx: ScriptContext, doorIds: string | readonly string[]): readonly DoorHandoverRead[] {
    const helper = "building.doorHandover";
    const input: readonly unknown[] = typeof doorIds === "string" ? [doorIds] : Array.isArray(doorIds) ? doorIds : [];
    const ids: string[] = [];
    const invalid = () => new ScriptRunError(`${helper}: pass a door id or a list of door ids.`);
    for (const id of input) {
      if (typeof id !== "string" || !id.trim()) throw invalid();
      ids.push(id);
    }
    if (!ids.length) throw invalid();
    return onCompleteWorking(ctx, helper, (model) => ids.map((id) => {
      const read = doorHandoverReview(model, id);
      if ("refused" in read) throw new ScriptRunError(`${helper}: ${read.refused}`);
      return read;
    }));
  },
  /** Pin / lock elements (building, structure, parts, or MEP runs) so edits leave them alone. */
  lock(ctx: ScriptContext, elementIds: string | readonly string[], reason = "Pinned by script"): void {
    const ids = typeof elementIds === "string" ? [elementIds] : [...elementIds];
    const coreIds = ids.filter((id) => isCoreElement(ctx.model.find(id)));
    const otherIds = ids.filter((id) => !isCoreElement(ctx.model.find(id)));
    if (coreIds.length > 0) ctx.edit({ type: "lock_elements", elementIds: coreIds, state: "existing", reason });
    if (otherIds.length > 0) ctx.edit({ type: "set_element_locks", ids: otherIds, locked: true });
  },
  /** Unpin / unlock previously locked elements (building, structure, parts, or MEP runs). */
  unlock(ctx: ScriptContext, elementIds: string | readonly string[]): void {
    const ids = typeof elementIds === "string" ? [elementIds] : [...elementIds];
    const coreIds = ids.filter((id) => isCoreElement(ctx.model.find(id)));
    const otherIds = ids.filter((id) => !isCoreElement(ctx.model.find(id)));
    if (coreIds.length > 0) ctx.edit({ type: "unlock_elements", elementIds: coreIds });
    if (otherIds.length > 0) ctx.edit({ type: "set_element_locks", ids: otherIds, locked: false });
  },
  /** Canonical lockable view categories accepted by `building.lockCategory` and the `lock_category` command. */
  lockableCategories(): readonly LockableCategory[] {
    return [...LOCKABLE_CATEGORIES] as readonly LockableCategory[];
  },
  /** Lock or unlock an entire view category across the model (validated against `building.lockableCategories()`). */
  lockCategory(ctx: ScriptContext, category: string, locked = true): void {
    const normalized = category.trim();
    const legacyUnlockAllowed =
      locked === false &&
      onWorkingIfAny(ctx, (model) => organizationOf(model).lockedCategories.has(normalized)) === true;
    if (!isLockableCategory(normalized) && !legacyUnlockAllowed) {
      const suggestion = nearestLockableCategory(normalized);
      const hint = suggestion ? ` Did you mean "${suggestion}"?` : "";
      throw new ScriptRunError(
        `Unknown category "${category}".${hint} Valid categories: ${LOCKABLE_CATEGORIES.join(", ")}.`,
      );
    }
    ctx.edit({ type: "lock_category", category: normalized, locked });
  },
  /** Any kind the registry draws on a line (a beam, a grid line, a pack's own kind), by its id. */
  elements(ctx: ScriptContext, kind: string, spec: ChainSpec): ChainHandle {
    assertKnownOptions(spec, CHAIN_OPTIONS, "elements");
    return chain(ctx, kind, spec);
  },
  /** A door in a wall with full operation, swing direction, hinge side, handing, and fire rating support; returns its id. */
  door(ctx: ScriptContext, spec: DoorSpec): string {
    assertKnownOptions(spec, DOOR_OPTIONS, "door");
    const { values, side } = resolveDoorSpecValues(ctx, spec);
    return opening(ctx, "door", spec, values, side);
  },
  /**
   * Set how far the hole a door, window or opening cuts reaches past it on each side (a frame or fitting gap around a
   * leaf); a side not given goes back to 0, and null gives the hole its own size again. The door keeps its size. The
   * kernel refuses a hole that would run past the wall's end or below its base, or into another opening's hole.
   */
  setOpeningHole(ctx: ScriptContext, openingId: string, reach: OpeningHoleReach | null): void {
    const el = ctx.model.get(openingId);
    if (el.kind !== "opening") throw new Error(`${openingId} is not a door, window or opening.`);
    ctx.edit({ type: "set_element_values", elementIds: [openingId], values: holeValues(ctx, reach ?? {}, true) });
  },
  /**
   * The sill a door, window or opening stands at above its wall's base, mm: its own `opening.sill_mm`, else its
   * type's, else 0 for a door and 900 mm for anything else. The hole, 3D, energy export and daylight all read it.
   * `from: "level"` gives the same bottom above the wall's level instead, negative when it is below.
   */
  openingSill(ctx: ScriptContext, openingId: string, from: SillFrom = "wall_base"): number {
    checkSillFrom(from);
    return onWorking(ctx, "building.openingSill", (model) => {
      const el = model.elements[openingId];
      if (el?.kind !== "opening") throw new Error(`${openingId} is not a door, window or opening.`);
      return from === "level" ? openingBottomOffsetMm(el, model.elements) : openingSillMm(el, model.elements);
    });
  },
  /**
   * Give a door, window or opening its own sill above its wall's base (stored as `opening.sill_mm`); null clears it,
   * so the opening takes its type's sill again, else the default. The kernel refuses a sill that puts the head above
   * the wall. With `from: "level"` the sill given is above the wall's level, and is stored above its base.
   */
  setOpeningSill(ctx: ScriptContext, openingId: string, sill: Measure | null, from: SillFrom = "wall_base"): void {
    checkSillFrom(from);
    const el = ctx.model.get(openingId);
    if (el.kind !== "opening") throw new Error(`${openingId} is not a door, window or opening.`);
    const sillMm = sill === null ? null : mm(sill, "Sill height");
    const stored = sillMm === null || from === "wall_base" ? sillMm
      : sillAboveLevel(ctx, "building.setOpeningSill", el.hostId, { offsetMm: el.offset, widthMm: el.width, heightMm: el.height, pastTop: openingRunsPastTop(el) }, el.openingType.replace(/_/g, " "), sillMm);
    ctx.edit({ type: "set_element_values", elementIds: [openingId], values: { [OPENING_SILL_KEY]: stored } });
  },
  /** The hole a door, window or opening cuts in its wall, and how far it reaches past it on each side, mm. */
  openingHole(ctx: ScriptContext, openingId: string): OpeningHole {
    return onWorking(ctx, "building.openingHole", (model) => {
      const el = model.elements[openingId];
      if (el?.kind !== "opening") throw new Error(`${openingId} is not a door, window or opening.`);
      const profile = hostVoidsOf(model.elements, el.hostId).find((v) => v.elementId === el.id)?.profile;
      if (!profile) throw new Error(`${openingId} cuts no hole: its wall has no line to cut it in.`);
      const xs = profile.map((q) => q.x);
      const ys = profile.map((q) => q.y);
      const r = (n: number) => Math.round(n * 10) / 10;
      return { reach: openingCutOf(el, model.elements), width: el.width, height: el.height, from: r(Math.min(...xs)), to: r(Math.max(...xs)), bottom: r(Math.min(...ys)), top: r(Math.max(...ys)) };
    });
  },
  /** Read the effective layout, including type values. A single pane returns {}. */
  glazingDividers(ctx: ScriptContext, doorId: string): GlazingDividers {
    const { width, height, leaf, source } = glazedDoor(ctx, doorId);
    return readGlazingDividers(source.value, width, height, leaf) ?? {};
  },
  /** Replace the layout, use {} for one pane, or reset to the door type with null. */
  setGlazingDividers(ctx: ScriptContext, doorId: string, layout: GlazingDividers | null): void {
    const { width, height, leaf, source } = glazedDoor(ctx, doorId);
    if (layout === null) checkInheritedDividers(source.typeValue, width, height, leaf);
    const value = layout === null ? null : encodeGlazingDividers(layout, width, height, onWorking(ctx, "building.setGlazingDividers", unitSystemOf), leaf);
    ctx.edit({ type: "set_element_values", elementIds: [doorId], values: { [GLAZING_DIVIDERS_KEY]: value } });
  },
  /** The height of the rail under a glazed or sliding door's glass, mm, as drawn: the door's own, else its type's, else 120 mm. */
  bottomRail(ctx: ScriptContext, doorId: string): number {
    return readLeafSize(ctx, "building.bottomRail", doorId, "bottomRailMm");
  },
  /**
   * Set the height of the rail under the glass on doors, door types (every door of the type follows, unless it has its
   * own) or both. null clears it: a door follows its type again, and a type goes back to 120 mm.
   */
  setBottomRail(ctx: ScriptContext, ids: string | readonly string[], height: Measure | null): void {
    writeLeafSize(ctx, "building.setBottomRail", ids, "bottomRailMm", height);
  },
  /** The width of the stiles beside a glazed or sliding door's glass, and the height of the rail over it, mm, as drawn: the door's own, else its type's, else 60 mm. */
  stile(ctx: ScriptContext, doorId: string): number {
    return readLeafSize(ctx, "building.stile", doorId, "stileMm");
  },
  /**
   * Set the width of the stiles beside the glass, and the height of the rail over it, on doors, door types (every door
   * of the type follows, unless it has its own) or both. null clears it: a door follows its type again, and a type goes
   * back to 60 mm.
   */
  setStile(ctx: ScriptContext, ids: string | readonly string[], width: Measure | null): void {
    writeLeafSize(ctx, "building.setStile", ids, "stileMm", width);
  },
  /** Create a typed sectional door with generic headroom, backroom, sideroom and operator service zones; return its id. */
  sectionalDoor(ctx: ScriptContext, spec: SectionalDoorSpec): string {
    assertKnownOptions(spec, SECTIONAL_DOOR_OPTIONS, "sectional door");
    if (!spec.width || !spec.height) throw new Error("A sectional door needs an explicit width and height.");
    const vertical = spec.liftType === "vertical_lift";
    if (!vertical && spec.liftType !== "standard" && spec.liftType !== "high_lift") throw new Error("Lift type must be standard, high_lift or vertical_lift.");
    if (!vertical && spec.trackRadiusIn !== 12 && spec.trackRadiusIn !== 15) throw new Error("Track radius must be 12 or 15 inches.");
    if (vertical && spec.trackRadiusIn !== undefined) throw new Error("Omit trackRadiusIn for straight vertical tracks.");
    if (!vertical && spec.trackSize !== undefined) throw new Error("trackSize applies to vertical lift only.");
    if (spec.operator !== undefined && spec.operator !== "trolley" && spec.operator !== "jackshaft" && spec.operator !== "manual") throw new Error("Operator must be trolley, jackshaft or manual.");
    if (vertical && spec.operator === "trolley") throw new Error("Use manual or jackshaft for vertical lift. A trolley needs a horizontal return.");
    if (spec.operator === "manual" && spec.operatorSide !== undefined) throw new Error("A manual door has no powered operator. Omit operatorSide.");
    if (spec.operatorSide !== undefined && spec.operatorSide !== "left" && spec.operatorSide !== "right") throw new Error("Operator side must be left or right.");
    if (spec.typeId && spec.newTypeId) throw new Error("Choose either typeId for an existing sectional door or newTypeId for a new type.");
    if (spec.liftType === "high_lift" && spec.highLift === undefined) throw new Error("A high-lift sectional door needs its highLift height.");
    if (spec.liftType !== "high_lift" && spec.highLift !== undefined) throw new Error("highLift applies to high-lift doors only.");
    const widthMm = mm(spec.width, "Sectional door width");
    const heightMm = mm(spec.height, "Sectional door height");
    const highLiftMm = spec.highLift === undefined ? 0 : mm(spec.highLift, "High lift");
    if ((spec.liftType === "high_lift" && highLiftMm <= 0) || highLiftMm >= heightMm) throw new Error("High lift must be positive and less than the door height.");
    const radiusMm = (spec.trackRadiusIn ?? 0) * 25.4;
    const trackSizeMm = spec.trackSize === undefined ? SECTIONAL_TRACK.verticalWidthMm : mm(spec.trackSize, "Track width");
    if (!(trackSizeMm > 0)) throw new Error("Track width must be positive.");
    const sectionCount = spec.sections ?? Math.ceil(heightMm / 450);
    if (!Number.isInteger(sectionCount) || sectionCount < 1 || sectionCount > 32) throw new Error("Section count must be a whole number from 1 to 32.");
    const operator = spec.operator ?? (vertical ? "jackshaft" : "trolley");
    const operatorSide = spec.operatorSide ?? "right";
    const typeId = spec.typeId ?? spec.newTypeId ?? ctx.id("sectional-door-type");
    const door = openingCommand(ctx, "door", { ...spec, typeId });
    const placement = sectionalDoorCommands(door);
    // Generic planning values, not manufacturer data (verify with the selected manufacturer):
    // headroom = high lift + track radius + 2 in for the operator; backroom = door height less the high lift
    // + 18 in, or + 48 in with a trolley operator at the end of its rail; sideroom = 5 1/2 in per jamb;
    // a jackshaft operator also needs service room beside the jamb on its side, a trolley operator does not.
    // A vertical door stores the whole leaf above the opening. Its backroom is a shallow clearance only.
    const headroomMm = vertical ? SECTIONAL_TRACK.verticalHeadroomMm(heightMm) : Math.round(highLiftMm + radiusMm + 2 * 25.4);
    const operatorDepthMm = Math.round(Math.max(600, heightMm - highLiftMm + (operator === "trolley" ? 48 : 18) * 25.4));
    // New high-lift tracks must also fit the turn and the entire open door.
    const backroomMm = vertical ? SECTIONAL_TRACK.verticalBackroomMm
      : spec.liftType === "high_lift" ? Math.max(operatorDepthMm, Math.ceil(SECTIONAL_TRACK.minimumReturnMm(heightMm, radiusMm))) : operatorDepthMm;
    const sideMm = Math.max(Math.round(5.5 * 25.4), vertical ? trackSizeMm : 0);
    const operatorServiceMm = operator === "jackshaft" ? 450 : null;
    const typeValues = {
      ...(vertical ? { "architecture.sectional_track_size_mm": trackSizeMm } : { "architecture.sectional_track_radius_mm": radiusMm }),
      "architecture.sectional_lift_type": spec.liftType,
      ...(spec.liftType === "high_lift" ? { "architecture.sectional_high_lift_mm": highLiftMm } : {}),
      "architecture.sectional_section_count": sectionCount,
      "architecture.sectional_operator": operator,
      "architecture.keep_out_headroom_mm": headroomMm,
      "architecture.keep_out_backroom_mm": backroomMm,
      "architecture.keep_out_sideroom_left_mm": sideMm,
      "architecture.keep_out_sideroom_right_mm": sideMm,
      ...(operatorServiceMm === null ? {} : { "architecture.keep_out_operator_service_mm": operatorServiceMm, "architecture.keep_out_operator_side": operatorSide }),
    } as const;
    if (spec.typeId) {
      const existing = ctx.model.get(spec.typeId);
      if (existing.kind !== "element_type" || existing.classId !== "arch.sectional_door" || !existing.forKinds?.includes("opening")) {
        throw new Error(`${spec.typeId} must be an existing sectional overhead door type for openings.`);
      }
      const compatibleSize = existing.size?.widthMm === widthMm && existing.size?.heightMm === heightMm;
      // Earlier types used the operator allowance alone. Reuse them unchanged.
      // The motion read separately verifies that the actual return is long enough.
      const compatibleValues = Object.entries(typeValues).every(([key, value]) => existing.values?.[key] === value
        || (spec.liftType === "high_lift" && key === "architecture.keep_out_backroom_mm" && existing.values?.[key] === operatorDepthMm));
      if (!compatibleSize || !compatibleValues) {
        throw new Error(`${spec.typeId} does not match the requested sectional door dimensions, sections, track, lift, operator, and fixed clearances; use newTypeId to create a separate type.`);
      }
    } else {
      ctx.edit({
        type: "create_element_type",
        typeId,
        name: spec.mark ? `Sectional door ${spec.mark}` : "Sectional overhead door",
        classId: "arch.sectional_door",
        forKinds: ["opening"],
        size: { widthMm, heightMm },
        values: typeValues,
      });
    }
    for (const command of placement) ctx.edit(command);
    return door.elementId;
  },
  /**
   * Create a sectional (`ohdoor.sectional`) or rolling coiling (`ohdoor.rolling`) overhead door with 3D tracks/hood,
   * operator, electrical load parameters and generic planning clearance zones (requires the `@permitzip/bim-pack-ohdoor`
   * add-on pinned on the model); return its id.
   */
  overheadDoor(ctx: ScriptContext, spec: OverheadDoorSpec): string {
    assertKnownOptions(spec, OVERHEAD_DOOR_OPTIONS, "overhead door");
    if (spec.kind !== "sectional" && spec.kind !== "rolling") throw new Error('Overhead door kind must be "sectional" or "rolling".');
    if (!spec.width || !spec.height) throw new Error("An overhead door needs an explicit width and height.");
    if (spec.typeId && spec.newTypeId) throw new Error("Choose either typeId for an existing overhead door type or newTypeId for a new type.");
    const positiveMm = (value: Measure, label: string): number => {
      const size = mm(value, label);
      if (!(size > 0)) throw new Error(label + " must be positive.");
      return size;
    };
    const widthMm = positiveMm(spec.width, "Overhead door width");
    const heightMm = positiveMm(spec.height, "Overhead door height");
    const classId = spec.kind === "sectional" ? "ohdoor.sectional" : "ohdoor.rolling";
    if (spec.kind === "sectional") {
      for (const key of ["hoodHeight", "hoodDepth", "guideWidth", "guideDepth", "slatHeight"] as const) {
        if (spec[key] !== undefined) throw new Error(key + " applies only to rolling doors.");
      }
    } else {
      for (const key of ["liftType", "trackSize", "trackRadius", "highLift", "roofPitchDeg", "sections", "springMount"] as const) {
        if (spec[key] !== undefined) throw new Error(key + " applies only to sectional doors.");
      }
    }
    const typeValues: Record<string, string | number | boolean> = {
      "architecture.door_operation": "ROLLINGUP",
    };

    if (spec.kind === "sectional") {
      const liftType = spec.liftType ?? "standard";
      if (liftType !== "standard" && liftType !== "high_lift" && liftType !== "vertical_lift" && liftType !== "follow_roof") {
        throw new Error('Sectional liftType must be "standard", "high_lift", "vertical_lift" or "follow_roof".');
      }
      if (spec.operator !== undefined && spec.operator !== "manual" && spec.operator !== "trolley" && spec.operator !== "jackshaft") {
        throw new Error('Sectional operator must be "manual", "trolley" or "jackshaft".');
      }
      if (spec.springMount !== undefined && spec.springMount !== "front_header" && spec.springMount !== "rear_torsion") {
        throw new Error('springMount must be "front_header" or "rear_torsion".');
      }
      if (liftType === "vertical_lift" && (spec.operator === "trolley" || spec.springMount === "rear_torsion")) {
        throw new Error("A vertical lift has no horizontal return for a trolley or rear torsion shaft.");
      }
      typeValues["ohdoor.lift_type"] = liftType;
      if (spec.trackSize !== undefined) typeValues["ohdoor.track_size_mm"] = positiveMm(spec.trackSize, "Track size");
      if (spec.trackRadius !== undefined) typeValues["ohdoor.track_radius_mm"] = positiveMm(spec.trackRadius, "Track radius");
      if (spec.highLift !== undefined) {
        const highLiftMm = positiveMm(spec.highLift, "High lift");
        if (highLiftMm > Math.max(600, heightMm) - 150) throw new Error("High lift must leave at least 150 mm of door height.");
        typeValues["ohdoor.high_lift_mm"] = highLiftMm;
      }
      if (spec.roofPitchDeg !== undefined) {
        if (!Number.isFinite(spec.roofPitchDeg) || spec.roofPitchDeg < 1 || spec.roofPitchDeg > 45) {
          throw new Error("roofPitchDeg must be between 1 and 45 degrees.");
        }
        typeValues["ohdoor.roof_pitch_deg"] = spec.roofPitchDeg;
      }
      if (spec.sections !== undefined) {
        if (!Number.isInteger(spec.sections) || spec.sections < 1 || spec.sections > 32) {
          throw new Error("Section count must be a whole number from 1 to 32.");
        }
        typeValues["ohdoor.section_count"] = spec.sections;
      }
      if (spec.springMount) typeValues["ohdoor.spring_mount"] = spec.springMount;
    } else {
      if (spec.operator !== undefined && spec.operator !== "manual" && spec.operator !== "jackshaft" && spec.operator !== "chain_hoist") {
        throw new Error('Rolling door operator must be "manual", "jackshaft" or "chain_hoist".');
      }
      if (spec.hoodHeight !== undefined) typeValues["ohdoor.hood_height_mm"] = positiveMm(spec.hoodHeight, "Hood height");
      if (spec.hoodDepth !== undefined) typeValues["ohdoor.hood_depth_mm"] = positiveMm(spec.hoodDepth, "Hood depth");
      if (spec.guideWidth !== undefined) typeValues["ohdoor.guide_width_mm"] = positiveMm(spec.guideWidth, "Guide width");
      if (spec.guideDepth !== undefined) typeValues["ohdoor.guide_depth_mm"] = positiveMm(spec.guideDepth, "Guide depth");
      if (spec.slatHeight !== undefined) typeValues["ohdoor.curtain_slat_height_mm"] = positiveMm(spec.slatHeight, "Slat height");
    }

    if (spec.operator !== undefined) typeValues["ohdoor.operator"] = spec.operator;
    if (spec.operatorSide !== undefined) {
      if (spec.operatorSide !== "left" && spec.operatorSide !== "right") throw new Error('operatorSide must be "left" or "right".');
      typeValues["ohdoor.operator_side"] = spec.operatorSide;
    }
    if (spec.operatorVoltageV !== undefined) {
      if (!Number.isFinite(spec.operatorVoltageV) || spec.operatorVoltageV <= 0) throw new Error("operatorVoltageV must be positive.");
      typeValues["ohdoor.operator_voltage_v"] = spec.operatorVoltageV;
    }
    if (spec.operatorPhase !== undefined) {
      if (spec.operatorPhase !== "1" && spec.operatorPhase !== "3") throw new Error('operatorPhase must be "1" or "3".');
      typeValues["ohdoor.operator_phase"] = spec.operatorPhase;
    }
    if (spec.operatorHp !== undefined) {
      if (!Number.isFinite(spec.operatorHp) || spec.operatorHp <= 0) throw new Error("operatorHp must be positive.");
      typeValues["ohdoor.operator_hp"] = spec.operatorHp;
    }
    if (spec.operatorVa !== undefined) {
      if (!Number.isFinite(spec.operatorVa) || spec.operatorVa <= 0) throw new Error("operatorVa must be positive.");
      typeValues["ohdoor.operator_va"] = spec.operatorVa;
    }
    if (spec.headroom !== undefined) typeValues["ohdoor.headroom_mm"] = positiveMm(spec.headroom, "Headroom");
    if (spec.backroom !== undefined) typeValues["ohdoor.backroom_mm"] = positiveMm(spec.backroom, "Backroom");
    if (spec.sideroomLeft !== undefined) typeValues["ohdoor.sideroom_left_mm"] = positiveMm(spec.sideroomLeft, "Left sideroom");
    if (spec.sideroomRight !== undefined) typeValues["ohdoor.sideroom_right_mm"] = positiveMm(spec.sideroomRight, "Right sideroom");
    if (spec.operatorService !== undefined) typeValues["ohdoor.operator_service_mm"] = positiveMm(spec.operatorService, "Operator service");
    typeValues["ohdoor.planning_basis"] = spec.planningBasis?.trim() || "Generic planning default — verify against project and manufacturer submittal";

    const typeId = spec.typeId ?? spec.newTypeId ?? ctx.id(`ohdoor-${spec.kind}-type`);
    const door = openingCommand(ctx, "door", { ...spec, typeId });
    if (spec.typeId) {
      const existing = ctx.model.get(spec.typeId);
      if (existing.kind !== "element_type" || existing.classId !== classId || !existing.forKinds?.includes("opening")) {
        throw new Error(spec.typeId + " must be an existing " + spec.kind + " overhead door type for openings.");
      }
      const compatible = Object.entries(typeValues).every(([key, value]) =>
        (key === "ohdoor.lift_type" && spec.liftType === undefined) ||
        (key === "ohdoor.planning_basis" && spec.planningBasis === undefined) ||
        key === "architecture.door_operation" || existing.values?.[key] === value);
      if (!compatible || existing.size?.widthMm !== widthMm || existing.size?.heightMm !== heightMm) {
        throw new Error(spec.typeId + " does not match the requested overhead door dimensions or options. Use newTypeId for a separate type.");
      }
    } else {
      ctx.edit({
        type: "create_element_type",
        typeId,
        name: spec.mark ? `${spec.kind === "sectional" ? "Sectional" : "Rolling"} overhead door ${spec.mark}` : `${spec.kind === "sectional" ? "Sectional" : "Rolling"} overhead door`,
        classId,
        forKinds: ["opening"],
        size: { widthMm, heightMm },
        values: typeValues,
      });
    }
    ctx.edit({ ...door, values: { ...door.values, "architecture.door_operation": "ROLLINGUP" } });
    ctx.edit({ type: "set_element_class", elementIds: [door.elementId], classId });
    return door.elementId;
  },
  /** Read the moving groups of a door as seen in Walk, without changing the model. */
  doorTravel(ctx: ScriptContext, doorId: string): readonly OpenMotion[] {
    return onWorking(ctx, "building.doorTravel", ({ elements }) => {
      const door = elements[doorId];
      if (door?.kind !== "opening" || door.openingType !== "door") throw new Error(`${doorId} is not a door.`);
      if (!elements[door.hostId]) throw new ScriptReadError(`The host of ${doorId} is missing. Include "wall" in reads.kinds or ${door.hostId} in reads.ids.`);
      if (door.typeId && !elements[door.typeId]) throw new ScriptReadError(`The type of ${doorId} is missing. Include "element_type" in reads.kinds or ${door.typeId} in reads.ids.`);
      // Plan pivots and relative displacements are independent of floor elevation.
      const parts = classSolidsOf(door, { elements, floorMm: 0 }, activeClassRegistry());
      const motions = new Set<OpenMotion>();
      for (const part of parts ?? []) if (part.openMotion) motions.add(part.openMotion);
      return [...motions];
    });
  },
  /** Flip an existing door's hinge/hand (`"hinge"`), swing face (`"swing"`), or both (`"both"`). */
  flipDoor(ctx: ScriptContext, doorId: string, which: "hinge" | "swing" | "both" = "swing"): void {
    const el = ctx.model.get(doorId);
    if (el.kind !== "opening" || el.openingType !== "door") throw new Error(`${doorId} is not a door.`);
    const patch = onWorking(ctx, "building.flipDoor", ({ elements }) => {
      if (el.typeId && !elements[el.typeId]) throw new ScriptReadError(`The type of ${doorId} is missing. Include "element_type" in reads.kinds or ${el.typeId} in reads.ids.`);
      const values: Record<string, string | number> = {};
      const stated = elementTypeValue(elements, el, DOOR_HANDING_KEY);
      let hand = typeof stated === "string" ? stated.trim().toUpperCase() : undefined;
      if (which === "swing" || which === "both") {
        const side = resolveDoorSide(el, elements) === 1 ? -1 : 1;
        values["host.side"] = side;
        if (typeof elementTypeValue(elements, el, DOOR_SWING_KEY) === "string") values[DOOR_SWING_KEY] = side === -1 ? "OUTWARD" : "INWARD";
        const flipSwing: Readonly<Record<string, string>> = { LH: "LHR", LHR: "LH", RH: "RHR", RHR: "RH" };
        if (hand) hand = flipSwing[hand];
      }
      if (which === "hinge" || which === "both") {
        const operation = resolveDoorOperation(el, elements);
        const flipped = flipDoorOperation(operation);
        if (!flipped) throw new Error(`Door ${doorId} (${operation}) is symmetric and has no hinge side to flip.`);
        values[DOOR_OPERATION_KEY] = flipped;
        const flipHinge: Readonly<Record<string, string>> = { LH: "RH", RH: "LH", LHR: "RHR", RHR: "LHR" };
        if (hand) hand = flipHinge[hand];
      }
      if (hand) values[DOOR_HANDING_KEY] = hand;
      return values;
    });
    ctx.edit({ type: "set_element_values", elementIds: [doorId], values: patch });
  },
  /** A passage with two jambs and a head, without a leaf or hardware. It reaches the floor unless `sill` or its type says otherwise. */
  opening(ctx: ScriptContext, spec: CasedOpeningSpec): string {
    assertKnownOptions(spec, CASED_OPENING_OPTIONS, "opening");
    if (!spec.width || !spec.height || mm(spec.width, "Width") <= 100 || mm(spec.height, "Height") <= 100)
      throw new Error("Give a cased opening a rough width and height over 100 mm to fit its trim.");
    if (spec.frameDepth && mm(spec.frameDepth, "Frame depth") <= 0) throw new Error("Frame depth must be positive.");
    if (Object.keys(spec.values ?? {}).some(key => key.startsWith("architecture.door_") || key === "architecture.glazed_leaf"))
      throw new Error("A cased opening has no door leaf. Use building.door for door properties.");
    const defaults = spec.sill !== undefined || spec.values?.[OPENING_SILL_KEY] !== undefined ? undefined
      : onWorking(ctx, "building.opening", ({ elements }) => newCasedOpeningValues(elements, spec.typeId));
    return opening(ctx, "cased_opening", spec, defaults);
  },
  /**
   * A plain opening in a wall that nothing fills: a sleeve or framed hole a pipe or duct is meant to pass through.
   * A straight run whose whole section passes through it, or ends inside it at a louver or wall cap, is listed as a penetration, not a clash,
   * and a part seated in it (a unit's wall plenum) meets no wall; one that clips its rim is still a hard clash that says the opening is too small or off-centre.
   * Cut as a beam pocket, a girder or column through it meets no wall in the structure check (`struct.member_clash`). Give `diameter` or both `width` and `height`, plus `sill`; returns its id.
   * `pastTop: true` lets one run past the wall's top (a sleeve centred on it), and `combine` lets plain openings with the same name overlap.
   * A jamb may lie right on either end of the wall. Past the end by more than 0.5 mm is refused.
   */
  wallOpening(ctx: ScriptContext, spec: WallOpeningSpec): string {
    assertKnownOptions(spec, WALL_OPENING_OPTIONS, "wallOpening");
    if (asRoof(ctx.model.get(spec.wall))) throw new Error(`${spec.wall} is a roof. Cut it with building.roofOpening.`);
    const arranged: Values = {
      ...(spec.pastTop === undefined ? {} : { [OPENING_PAST_TOP_KEY]: spec.pastTop }),
      ...(spec.combine === undefined ? {} : { [OPENING_COMBINE_KEY]: spec.combine }),
    };
    if (spec.diameter !== undefined) {
      if (spec.width !== undefined || spec.height !== undefined || !(mm(spec.diameter, "Diameter") > 0))
        throw new Error("Specify a positive diameter alone or both width and height.");
      return opening(ctx, "opening", { ...spec, width: spec.diameter, height: spec.diameter }, { [OPENING_SHAPE_KEY]: "round", ...arranged });
    }
    if (spec.width === undefined || spec.height === undefined) throw new Error("A wall opening needs a width and a height.");
    return opening(ctx, "opening", spec, arranged);
  },
  /**
   * A recess: a box cut part way into one face of a wall, for a cabinet or a panel set into it. `face` is left or right looking
   * from the wall's start to its end; `from` and `to` are along the wall, `bottom` and `top` above its foot, `depth` in from the
   * face. Leave out `from` or `to` and it runs to that end of the wall, wherever that end goes. Say the same `id` again to
   * replace it; without an `id` every run adds another. Refused, with what to do: past the edge of the wall, almost no wall left behind it,
   * across a door's or window's jamb or head, over another recess on that face, or where another wall meets it. One that takes a
   * door in whole lands: the door stays in the wall behind it. The wall's line, thickness and doors don't change. Returns its id.
   */
  wallRecess(ctx: ScriptContext, spec: WallRecessSpec): string {
    return wallRecessImpl(ctx, spec);
  },
  /** Remove one recess from a wall: the wall is whole there again. */
  removeWallRecess(ctx: ScriptContext, wall: string, id: string): void {
    removeWallRecessImpl(ctx, wall, id);
  },
  /** Read only. A wall's recesses, whether each is cut, what is wrong with any that aren't, and the wall's volume without them. */
  wallRecesses(ctx: ScriptContext, wall: string): WallRecessesRead {
    return wallRecessesImpl(ctx, wall);
  },
  /** A window in a wall with optional sill height, partitioning, glass material, frame depth, and external flag; returns its id. */
  window(ctx: ScriptContext, spec: WindowSpec): string {
    assertKnownOptions(spec, WINDOW_OPTIONS, "window");
    const extra: Record<string, string | number | boolean> = {};
    if (spec.partitioning) extra["architecture.window_partitioning"] = normalizeWindowPartitioning(spec.partitioning);
    if (spec.glazingMaterial !== undefined) Object.assign(extra, glazingMaterialValue(ctx, spec.glazingMaterial, "building.window"));
    return opening(ctx, "window", spec, extra);
  },
  /**
   * The model's other rooms (and optionally linked IFC rooms with `includeLinked: true` or `linkedModelIds`) ranked
   * by how like one room they are, on the properties and weights you state: each match lists every property beside
   * the query's with its closeness (0 to 1), names a property either room can't give as missing with the reason
   * (it counts as no match), compares walls, floor, slab/roof above and drawn ceilings under `assemblies`, and
   * lists the wall types, part types and open questions it has that the query hasn't. Needs reads: { all: true }
   * (plus linked: true when includeLinked is set). Saves nothing.
   */
  similarSpaces(ctx: ScriptContext, spec: SimilarSpacesSpec): SimilarSpaces {
    return similarSpaces(ctx, spec);
  },
  /**
   * The model's other drafting detail views or drafting detail groups ranked by how like one detail they are, on
   * the properties and weights you state (`components`, `categories`, `shapes`, `keynotes`, `tags`, `linkedTypes`,
   * `discipline`, `scale`): every match explains each property's closeness (0 to 1) or `not_compared` status and
   * missing reason. Needs reads: { all: true }. Saves nothing.
   */
  similarDetails(ctx: ScriptContext, spec: SimilarDetailsSpec): SimilarDetails {
    return similarDetails(ctx, spec);
  },
  /**
   * Joins schedule rows (a finish or door schedule read from a specification)
   * to rooms or spaces by number or openings by mark, and reconciles the counts both
   * ways: rows that name nothing, elements no row names, and repeated marks.
   * Reads only; name the kind in reads.kinds.
   */
  matchSchedule(ctx: ScriptContext, spec: ScheduleMatchSpec): ScheduleMatch {
    return matchScheduleRows(ctx, spec);
  },
  /** Available built-in and add-on space uses, each with what its row defines: default occupant density per 1,000 ft², outdoor air per person and per ft², exhaust per ft², its recirculation limit, the clause those come from, ASHRAE 90.1 LPD and plug-load density. */
  spaceUses(ctx: ScriptContext): readonly SpaceUseSummary[] {
    return onWorking(ctx, "building.spaceUses", () =>
      spaceUseCatalog().catalog.rows.map((r) => {
        const rateWPerFt2 = (key: string): number | undefined => {
          const hit = r.rates.find((x) => x.key === key);
          if (!hit) return undefined;
          const u = hit.unit as "W/ft2" | "W/m2" | "VA/ft2" | "VA/m2";
          if (u !== "W/ft2" && u !== "W/m2" && u !== "VA/ft2" && u !== "VA/m2") return undefined;
          return Math.round(measureIn(measure("power_per_area", hit.value, u), "W/ft2") * 100) / 100;
        };
        const lpdWPerFt2 = rateWPerFt2("mechanical.lighting_power_density");
        const plugLoadWPerFt2 = rateWPerFt2("mechanical.plug_load_density");
        // A rate in the code's own unit, read in the unit the summary prints; a unit of another kind is left out, never guessed.
        const airRate = (key: string, kind: "airflow_per_person" | "airflow_per_area", unit: "cfm/occ" | "cfm/ft2"): number | undefined => {
          const hit = r.rates.find((x) => x.key === key);
          if (!hit || !unitAllowed(kind, hit.unit)) return undefined;
          return Math.round(convert(hit.value, hit.unit as UnitCode, unit) * 10000) / 10000;
        };
        const citeText = (c: { readonly code: string; readonly edition: string | null; readonly clause: string; readonly verified: boolean }): string =>
          `${c.code}${c.edition ? ` ${c.edition}` : ""} ${c.clause}${c.verified ? "" : " (not verified)"}`;
        const outdoorAirCfmPerPerson = airRate("outdoor_air_people", "airflow_per_person", "cfm/occ");
        const outdoorAirCfmPerFt2 = airRate("outdoor_air_area", "airflow_per_area", "cfm/ft2");
        const exhaustCfmPerFt2 = airRate("exhaust_area", "airflow_per_area", "cfm/ft2");
        const ventilationRate = r.rates.find((x) => x.key === "outdoor_air_people" || x.key === "outdoor_air_area" || x.key === "exhaust_area");
        return {
          id: r.id,
          name: r.name,
          category: r.category,
          ...(r.occupantsPer1000Ft2 ? { occupantsPer1000Ft2: r.occupantsPer1000Ft2.value } : {}),
          ...(lpdWPerFt2 !== undefined ? { lpdWPerFt2 } : {}),
          ...(plugLoadWPerFt2 !== undefined ? { plugLoadWPerFt2 } : {}),
          ...(outdoorAirCfmPerPerson !== undefined ? { outdoorAirCfmPerPerson } : {}),
          ...(outdoorAirCfmPerFt2 !== undefined ? { outdoorAirCfmPerFt2 } : {}),
          ...(exhaustCfmPerFt2 !== undefined ? { exhaustCfmPerFt2 } : {}),
          ...(r.recirculation ? { recirculation: { maxSupplyFraction: r.recirculation.maxSupplyFraction, why: r.recirculation.why, cite: citeText(r.recirculation.cite) } } : {}),
          ...(ventilationRate ? { ventilationCite: citeText(ventilationRate.cite) } : {}),
          ...(r.note ? { note: r.note } : {}),
        };
      }),
    );
  },
  /**
   * Each space's people: the table's count for its use beside the design count, whether the design count is above or
   * below, why, and whether approval is still needed. Give ids, or none for every space the script read.
   */
  occupancy(ctx: ScriptContext, spaces?: readonly string[]): readonly SpaceOccupancy[] {
    return onWorking(ctx, "building.occupancy", ({ elements }) =>
      (spaces ?? elementsOfKind(elements, "space").map((s) => s.id)).map((id) => {
        const occupancy = occupancyOf(elements, id);
        if (!occupancy) throw new ScriptRunError(`building.occupancy: "${id}" isn't a space this script read. Add "space" to reads.kinds, or check the id.`);
        return occupancy;
      }),
    );
  },
  /** A space (room) on a level, with its number, name, optional space use and occupants; returns its id. */
  space(ctx: ScriptContext, spec: SpaceSpec): string {
    assertKnownOptions(spec, SPACE_OPTIONS, "space");
    const spaceId = spec.id ?? ctx.id("space");
    const use = spec.use !== undefined ? resolveSpaceUse(ctx, spec.use) : undefined;
    const space: CreateSpace["spaces"][number] = {
      spaceId,
      number: spec.number,
      name: spec.name,
      levelId: levelOf(ctx, spec.level),
      ...(spec.outline ? { outline: spec.outline.map((p, i) => planMm(p, `Outline point ${i + 1}`)) } : {}),
      ...(spec.ceilingHeight ? { ceilingHeightMm: mm(spec.ceilingHeight, "Ceiling height") } : {}),
      ...(spec.occupants !== undefined ? { occupants: spec.occupants } : {}),
      ...(spec.occupantsBasis !== undefined ? { occupantsBasis: spec.occupantsBasis } : {}),
      ...(use ? { use } : {}),
    };
    ctx.edit({ type: "create_space", spaces: [space] });
    return spaceId;
  },
  /** Compare modeled widths at explicitly selected sections. Does not find a route or check clear width. */
  passageBottleneckEvidence,
  /** Review what rejoining a saved native split would do, without editing it. */
  previewSpaceRejoin(ctx: ScriptContext, spec: SpaceRejoinSpec): SpaceRejoinReview {
    return previewSpaceRejoin(ctx, spec);
  },

  /** Review or stage a bounded redraw of explicitly selected drawn spaces. */
  redrawSpaceRegion(ctx: ScriptContext, input: SpaceRegionRedraw): SpaceRegionReview {
    const planned = onWorking(ctx, "building.redrawSpaceRegion", (model) => {
      const step: RedrawSpacesInRegion = { type: "redraw_spaces_in_region", modelId: model.modelId, baseRevision: model.revision,
        levelId: input.levelId, region: { min: planMm(input.region.min, "region min"), max: planMm(input.region.max, "region max") },
        keepSpaceIds: [...input.keepSpaceIds],
        spaces: input.spaces.map(({ spaceId, outline }) => ({ spaceId, outline: outline.map((point) => planMm(point, "space outline")) })),
      };
      return { step, result: executeCommand(model, step) };
    });
    if (!planned.result.ok) return { state: "refused", reason: planned.result.error.message, elementIds: planned.result.error.elementIds ?? [] };
    if (input.stage) ctx.edit(planned.step);
    return { state: input.stage ? "staged" : "reviewed", baseRevision: planned.step.baseRevision,
      changedIds: planned.result.changedIds, keptIds: planned.step.keepSpaceIds };
  },
  /** Generate native translated options using the redraw guard on every candidate. */
  layoutSpaceRegion(ctx: ScriptContext, input: SpaceRegionLayout): SpaceRegionLayoutReport {
    const policy = "rectangular-anchors-v1";
    const planned = onWorking(ctx, "building.layoutSpaceRegion", (model): { report: SpaceRegionLayoutReport; step?: RedrawSpacesInRegion } => {
      const refusal = (reason: string, elementIds: readonly string[] = []) => ({ report: { state: "refused", reason, elementIds } } as const);
      const region = { min: planMm(input.region.min, "region min"), max: planMm(input.region.max, "region max") };
      if (![region.min.x, region.min.y, region.max.x, region.max.y].every(Number.isFinite) ||
        !(region.min.x < region.max.x && region.min.y < region.max.y)) return refusal("Draw a finite region with positive width and height.");
      const keptIds = [...input.keepSpaceIds].sort();
      if (keptIds.length > 16 || new Set(keptIds).size !== keptIds.length || keptIds.includes(input.moveSpaceId)) {
        return refusal("Choose one space to move and up to 16 different spaces to keep.");
      }
      const drawnOutline = (id: string) => {
        const space = model.elements[id];
        return space?.kind === "space" && space.origin.kind === "drawn" && space.levelId === input.levelId &&
          space.bounds.kind === "outline" && space.bounds.outline.length >= 3 && space.bounds.outline.length <= 128 &&
          space.bounds.outline.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)) ? space.bounds.outline : undefined;
      };
      const outline = drawnOutline(input.moveSpaceId);
      if (!outline) return refusal("Read one explicitly drawn space on the reviewed level before laying it out.", [input.moveSpaceId]);
      const held = keptIds.map((id) => ({ id, outline: drawnOutline(id) }));
      const missing = held.filter((space) => !space.outline).map((space) => space.id);
      if (missing.length) return refusal("Read each kept space as an explicitly drawn space on the reviewed level.", missing);
      const baseRevision = model.revision;
      const modelId = model.modelId;
      // Settings edits can leave the touched element list empty. Only the original input can issue a saved basis.
      const savedSlice = onUneditedInput(ctx, "building.layoutSpaceRegion", (saved, slice) => saved === model ? slice : undefined);
      const level = ctx.model.find(input.levelId);
      const scope = { policy, levelId: input.levelId, elevation: level?.kind === "level" ? level.elevationMm : null,
        region, moveSpaceId: input.moveSpaceId, keptIds };
      const editBasis = savedSlice?.modelId === modelId && savedSlice.revision === baseRevision &&
        scope.elevation !== null && Number.isFinite(scope.elevation) ? spaceRegionEditBasis(modelId, baseRevision, scope, outline,
          held.flatMap(({ id, outline }) => outline ? [{ id, outline }] : [])) : undefined;
      if (input.carry !== undefined && !editBasis) return refusal("Carry edits only from the saved model, without editing in the same script.");
      const carry = input.carry !== undefined && editBasis ? reviewSpaceRegionEditCarry(input.carry, editBasis) : undefined;
      if (carry?.state === "conflict") return refusal(carry.reason, carry.ids.length ? carry.ids : [input.moveSpaceId]);
      const inputDigest = "sha256:" + sha256HexOf(canonicalJson({ policy, modelId, baseRevision, levelId: input.levelId, region,
        moveSpaceId: input.moveSpaceId, outline, held, ...(carry ? { carry } : {}) }));
      if (input.stage && input.stage.inputDigest !== inputDigest) return refusal("The model, saved revision or layout inputs changed. Review the options again.");
      const minX = Math.min(...outline.map((p) => p.x));
      const minY = Math.min(...outline.map((p) => p.y));
      const maxX = Math.max(...outline.map((p) => p.x));
      const maxY = Math.max(...outline.map((p) => p.y));
      const width = maxX - minX;
      const depth = maxY - minY;
      if (minX < region.min.x || minY < region.min.y || maxX > region.max.x || maxY > region.max.y) {
        return refusal("The selected space must already be inside the reviewed region.", [input.moveSpaceId]);
      }
      // Up to nine explicit sample anchors, not an exhaustive layout search.
      const anchors = (lo: number, hi: number, size: number) => [lo, lo + (hi - lo - size) / 2, hi - size];
      const options: SpaceRegionLayoutOption[] = [];
      const rejected: { id: string; reason: string }[] = [];
      const tried = new Set<string>();
      const point = (x: number, y: number): PlanPoint => ({ x: measure("length", x, "mm"), y: measure("length", y, "mm") });
      let selected: RedrawSpacesInRegion | undefined;
      anchors(region.min.y, region.max.y, depth).forEach((y, row) => {
        anchors(region.min.x, region.max.x, width).forEach((x, col) => {
          const key = canonicalJson([x, y]);
          if (tried.has(key)) return;
          tried.add(key);
          const id = `x${col + 1}-y${row + 1}`;
          const step: RedrawSpacesInRegion = { type: "redraw_spaces_in_region", modelId, baseRevision, levelId: input.levelId,
            region, keepSpaceIds: keptIds, spaces: [{ spaceId: input.moveSpaceId,
              outline: outline.map((p) => ({ x: x + (p.x - minX), y: y + (p.y - minY) })) }] };
          const result = executeCommand(model, step);
          if (!result.ok) {
            rejected.push({ id, reason: result.error.message });
            return;
          }
          options.push({ id, min: point(x, y), max: point(x + width, y + depth) });
          if (input.stage?.id === id) selected = step;
        });
      });
      if (input.stage && !selected) return refusal("That option is not eligible. Choose an accepted ID and its current layout digest.", [input.moveSpaceId]);
      return { ...(selected ? { step: selected } : {}), report: { state: selected ? "staged" : "reviewed", policy, modelId, baseRevision,
        inputDigest, moveSpaceId: input.moveSpaceId, keptIds, options, rejected, ...(input.stage ? { selectedId: input.stage.id } : {}),
        ...(editBasis ? { editBasis } : {}), ...(carry ? { carried: { adoptedSpaceIds: carry.adoptedSpaceIds,
          fromRevision: carry.fromRevision, toRevision: carry.toRevision } } : {}) } };
    });
    if (planned.step) ctx.edit(planned.step);
    return planned.report;
  },
  /** Compare exact native hosted ceiling evidence across one saved zone. */
  zoneCeilingAssembly(ctx: ScriptContext, spec: ZoneCeilingAssemblySpec): ZoneCeilingAssemblyReport {
    return zoneCeilingAssembly(ctx, spec);
  },

  /** Edits an existing space's number, name, level, outline, pinned use (`null` clears), occupants (`null` reverts to use default), heights, or note. */
  editSpace(ctx: ScriptContext, spaceId: string, changes: SpaceEditSpec): void {
    assertKnownOptions(changes, SPACE_EDIT_OPTIONS, "editSpace");
    const use = changes.use === undefined ? undefined : changes.use === null ? null : resolveSpaceUse(ctx, changes.use);
    const command: EditSpace = {
      type: "edit_space",
      spaceId,
      ...(changes.retrace ? { retrace: true } : {}),
      ...(changes.number !== undefined ? { number: changes.number } : {}),
      ...(changes.name !== undefined ? { name: changes.name } : {}),
      ...(changes.level !== undefined ? { levelId: levelOf(ctx, changes.level) } : {}),
      ...(changes.outline !== undefined ? { outline: changes.outline.map((p, i) => planMm(p, `Outline point ${i + 1}`)) } : {}),
      ...(use !== undefined ? { use } : {}),
      ...(changes.occupants !== undefined ? { occupants: changes.occupants } : {}),
      ...(changes.occupantsBasis !== undefined ? { occupantsBasis: changes.occupantsBasis } : {}),
      ...(changes.ceilingHeight !== undefined ? { ceilingHeightMm: changes.ceilingHeight === null ? null : mm(changes.ceilingHeight, "Ceiling height") } : {}),
      ...(changes.slabToSlab !== undefined ? { slabToSlabMm: changes.slabToSlab === null ? null : mm(changes.slabToSlab, "Slab to slab") } : {}),
      ...(changes.note !== undefined ? { note: changes.note } : {}),
    };
    ctx.edit(command);
  },
  /**
   * Is what is mounted on a wall, slab, roof or another part still on it? Lists parts whose host is gone, that are past
   * the end or over the top of a shortened wall, in an opening cut later, off a slab that was cut back, or off their host.
   * Reads only: nothing is moved. Needs the complete model.
   */
  hostReview(ctx: ScriptContext, spec: HostReviewSpec = {}): HostReview {
    return readHostReview(ctx, spec);
  },
  /** Review or propose one nonstructural rectangular ceiling finish in an exact saved native space under a named slab. */
  reviewHostedFinish(ctx: ScriptContext, spec: HostedFinishSpec): HostedFinishResult {
    const planned = onCompleteWorking(ctx, "building.reviewHostedFinish", (model) => {
      const saved = onUneditedInput(ctx, "building.reviewHostedFinish", (input) => input === model);
      if (!saved) return { result: { status: "withheld" as const, reason: "Review a saved space and slab in a separate run before proposing a finish." }, command: undefined };
      return prepareHostedFinish(model, spec);
    });
    if (planned.command) ctx.edit(planned.command);
    return planned.result;
  },
  /** A ceiling at a height above its level, flat or sloped; returns its id. Pass `grid` for a real-scale configurable ACT tile grid (`2x4`, `2x2`, or custom pitch/origin/rotation). */
  ceiling(ctx: ScriptContext, spec: CeilingSpec): string {
    assertKnownOptions(spec, CEILING_OPTIONS, "ceiling");
    const ceilingId = spec.id ?? ctx.id("ceiling");
    const ceiling: CreateCeiling["ceilings"][number] = {
      ceilingId,
      levelId: levelOf(ctx, spec.level),
      outline: spec.outline.map((p, i) => planMm(p, `Ceiling corner ${i + 1}`)),
      heightMm: mm(spec.height, "Ceiling height"),
      ...(spec.thickness !== undefined ? { thicknessMm: mm(spec.thickness, "Ceiling thickness") } : {}),
      ...(spec.space ? { spaceId: spec.space } : {}),
      ...(spec.form ? { form: spec.form } : {}),
      ...planHoles(spec.holes, "Hole"),
      ...(spec.slope ? { slope: spec.slope } : {}),
      ...(spec.reference ? { reference: planMm(spec.reference, "Height reference") } : {}),
      ...(spec.grid ? { grid: ceilingGridMm(spec.grid) } : {}),
      ...(spec.typeId ? { typeId: spec.typeId } : {}),
    };
    ctx.edit({ type: "create_ceiling", ceilings: [ceiling] });
    if (spec.material) {
      ctx.edit({ type: "set_element_values", elementIds: [ceilingId], values: { [MATERIAL_ID_KEY]: spec.material } });
    }
    return ceilingId;
  },
  /**
   * Snaps a plan point `near` to the exact center of the nearest real-scale ACT ceiling tile cell
   * so 2'×4' LED troffers (full cell) and 2'×2' HVAC diffusers/grilles (pass `{ deviceWidth: units.in(24), deviceDepth: units.in(24) }`)
   * seat cleanly inside T-bar grid tiles. Pass either a ceiling element id (already created or read) or a `CeilingGridSpec`.
   */
  ceilingTileCenter(
    ctx: ScriptContext,
    ceilingOrGrid: string | CeilingGridSpec,
    near: PlanPoint,
    opts?: { readonly deviceWidth?: Measure; readonly deviceDepth?: Measure },
  ): PlanPoint {
    if (opts) assertKnownOptions(opts, TILE_CENTER_OPTIONS, "ceilingTileCenter");
    let grid: CeilingGrid | null;
    if (typeof ceilingOrGrid === "string") {
      grid = onWorking(ctx, "building.ceilingTileCenter", (model) => {
        const el = model.elements[ceilingOrGrid];
        if (!el || el.kind !== "ceiling") throw new ScriptRunError(`No ceiling "${ceilingOrGrid}" in this run or what the script reads.`);
        return ceilingGrid(el as Ceiling);
      });
      if (!grid) throw new ScriptRunError(`Ceiling "${ceilingOrGrid}" has no explicit tile grid; pass grid: { preset: "2x4" } on building.ceiling or pass a CeilingGridSpec.`);
    } else {
      grid = ceilingGridMm(ceilingOrGrid);
    }
    const p = ceilingGridCellCenter(grid, planMm(near, "Ceiling tile target"), {
      ...(opts?.deviceWidth ? { deviceWidthMm: mm(opts.deviceWidth, "Device width") } : {}),
      ...(opts?.deviceDepth ? { deviceDepthMm: mm(opts.deviceDepth, "Device depth") } : {}),
    });
    return { x: measure("length", p.x, "mm"), y: measure("length", p.y, "mm") };
  },

  /**
   * Reads the model's site geographic location, climate reference, design-day
   * conditions, true north angle, and derived ISA barometric pressure.
   */
  siteLocation(ctx: ScriptContext): SiteLocationReport {
    return onWorking(ctx, "building.siteLocation", (model) => {
      const site = siteOf(model);
      return {
        trueNorthDeg: site.trueNorthDeg,
        planNorthLabel: site.planNorthLabel?.trim() || "Plan North",
        isRotatedFromTrueNorth: Math.abs(site.trueNorthDeg) > 0.05,
        elevationMm: siteElevationMm(site),
        barometricPressurePa: Math.round(siteBarometricPressurePa(site) * 100) / 100,
        ...(site.location ? { location: site.location } : {}),
        ...(site.climate ? { climate: site.climate } : {}),
        designConditions: site.designConditions ?? [],
      };
    });
  },

  /**
   * Sets or updates geographic location, climate/weather reference, and
   * design-day conditions on the model's `SiteElement` (`set_site_location`).
   * Quantities (`elevation`, `dryBulb`, `wetBulb`, `dailyRange`, `windSpeed`)
   * accept `@permitzip/bim-units` `Measure` values so units stay strictly typed.
   */
  setSiteLocation(ctx: ScriptContext, spec: SetSiteLocationSpec): void {
    assertKnownOptions(spec, SITE_LOCATION_OPTIONS, "setSiteLocation");
    if (spec.location) assertKnownOptions(spec.location, LOCATION_OPTIONS, "setSiteLocation location");
    const tempC = (v: Measure | number, what: string): number => {
      if (typeof v === "number") {
        if (!Number.isFinite(v)) throw new ScriptRunError(`${what} must be a finite number.`);
        return v;
      }
      if (v.kind !== "temperature") throw new ScriptRunError(`${what} must be a temperature measure, got ${v.kind}.`);
      return measureIn(v, "degC");
    };
    const deltaC = (v: Measure | number, what: string): number => {
      if (typeof v === "number") {
        if (!Number.isFinite(v)) throw new ScriptRunError(`${what} must be a finite number.`);
        return v;
      }
      if (v.kind !== "temperature_delta") throw new ScriptRunError(`${what} must be a temperature_delta measure, got ${v.kind}.`);
      return measureIn(v, "delta_degC");
    };
    const speedMPerS = (v: Measure | number, what: string): number => {
      if (typeof v === "number") {
        if (!Number.isFinite(v)) throw new ScriptRunError(`${what} must be a finite number.`);
        return v;
      }
      if (v.kind !== "velocity") throw new ScriptRunError(`${what} must be a velocity measure, got ${v.kind}.`);
      return measureIn(v, "m/s");
    };
    const location =
      spec.location === undefined
        ? undefined
        : spec.location === null
          ? null
          : {
              latitudeDeg: spec.location.latitudeDeg,
              longitudeDeg: spec.location.longitudeDeg,
              ...(spec.location.elevation !== undefined ? { elevationMm: mm(spec.location.elevation, "Site elevation") } : {}),
              ...(spec.location.timeZoneOffsetHours !== undefined ? { timeZoneOffsetHours: spec.location.timeZoneOffsetHours } : {}),
              ...(spec.location.label !== undefined ? { label: spec.location.label } : {}),
            };
    const designConditions =
      spec.designConditions === undefined
        ? undefined
        : spec.designConditions === null
          ? null
          : spec.designConditions.map((d) => {
              assertKnownOptions(d, DESIGN_CONDITION_OPTIONS, "setSiteLocation design condition");
              return {
                id: d.id,
                label: d.label,
                season: d.season,
                ...(d.basis !== undefined ? { basis: d.basis } : {}),
                dryBulbC: tempC(d.dryBulb, `Design condition "${d.id}" dryBulb`),
                ...(d.wetBulb !== undefined ? { wetBulbC: tempC(d.wetBulb, `Design condition "${d.id}" wetBulb`) } : {}),
                ...(d.dewPoint !== undefined ? { dewPointC: tempC(d.dewPoint, `Design condition "${d.id}" dewPoint`) } : {}),
                ...(d.enthalpy !== undefined || d.enthalpyBtuLb !== undefined ? { enthalpyKJPerKg: moistAirInputKJPerKg(d.enthalpy, d.enthalpyBtuLb, `Design condition "${d.id}" enthalpy`) } : {}),
                ...(d.relativeHumidity !== undefined ? { relativeHumidity: d.relativeHumidity } : {}),
                ...(d.dailyRange !== undefined ? { dailyRangeC: deltaC(d.dailyRange, `Design condition "${d.id}" dailyRange`) } : {}),
                ...(d.month !== undefined ? { month: d.month } : {}),
                ...(d.day !== undefined ? { day: d.day } : {}),
                ...(d.windSpeed !== undefined ? { windSpeedMPerS: speedMPerS(d.windSpeed, `Design condition "${d.id}" windSpeed`) } : {}),
                ...(d.windDirectionDeg !== undefined ? { windDirectionDeg: d.windDirectionDeg } : {}),
                ...(d.skyClearness !== undefined ? { skyClearness: d.skyClearness } : {}),
              };
            });
    ctx.edit({
      type: "set_site_location",
      ...(location !== undefined ? { location } : {}),
      ...(spec.climate !== undefined ? { climate: spec.climate } : {}),
      ...(designConditions !== undefined ? { designConditions } : {}),
    });
  },

  /**
   * Extracts deterministic 3D analytical space boundaries (walls, floors,
   * roofs/ceilings, hosted sub-surfaces, outward normals, net/gross areas,
   * WWR, watertight closure, and reflex corners) for one space or every
   * footprinted space in the model.
   */
  spaceBoundaries(ctx: ScriptContext, spaceId?: string): SpaceAnalyticalBoundaries | BuildingSpaceBoundariesReport {
    return onWorking(ctx, "building.spaceBoundaries", (model) => {
      if (spaceId !== undefined) {
        const one = extractSpaceAnalyticalBoundaries(model, asElementId(spaceId));
        if (!one) {
          throw new ScriptRunError(
            `Space "${spaceId}" has no analytical boundary geometry (missing space or empty footprint). Include "space", "wall", "slab", and "opening" in reads.kinds.`,
          );
        }
        return one;
      }
      const all = extractModelAnalyticalBoundaries(model);
      return {
        spaces: all.spaces,
        shadingSurfaces: all.shadingSurfaces,
        shadingOmissions: all.shadingOmissions,
        verticalVoidLinks: all.verticalVoidLinks,
        totals: all.totals,
      };
    });
  },

  /**
   * Runs a model-wide building-envelope and thermal-readiness audit over all
   * extracted 3D space boundaries: flags non-convex spaces (reflex corners),
   * unclosed spaces, ambiguous default heights, legacy text thermal values
   * (e.g. text glazing U-values needing upgrade), out-of-bounds or overlapping
   * hosted openings, openings to outdoors with nothing in them, and per-space /
   * overall WWR. A storefront standing in a plain opening of another wall is
   * that wall's glass; its doors and windows count as themselves.
   */
  envelopeAudit(ctx: ScriptContext): EnvelopeAuditReport {
    return onWorking(ctx, "building.envelopeAudit", (model) => {
      const extracted = extractModelAnalyticalBoundaries(model);
      const nonConvexSpaces: EnvelopeAuditReport["nonConvexSpaces"][number][] = [];
      const ambiguousHeightSpaces: EnvelopeAuditReport["ambiguousHeightSpaces"][number][] = [];
      const legacyThermalValues: EnvelopeAuditReport["legacyThermalValues"][number][] = [];
      const openingGeometryIssues: EnvelopeAuditReport["openingGeometryIssues"][number][] = [];
      const seenLegacy = new Set<string>();
      const seenOpening = new Set<string>();

      for (const sp of extracted.spaces) {
        if (!sp.isConvex && sp.reflexVertices.length > 0) {
          nonConvexSpaces.push({
            spaceId: sp.spaceId,
            spaceNumber: sp.spaceNumber,
            spaceName: sp.spaceName,
            reflexVertices: sp.reflexVertices,
          });
        }
        if (sp.verticalBounds.isAmbiguousDefault) {
          ambiguousHeightSpaces.push({
            spaceId: sp.spaceId,
            spaceNumber: sp.spaceNumber,
            spaceName: sp.spaceName,
            fallbackHeightMm: sp.verticalBounds.heightMm,
          });
        }
        for (const surf of sp.surfaces) {
          if (surf.sourceElementId) {
            for (const [field, tv] of [
              ["uValue", surf.uValue],
              ["rValue", surf.rValue],
            ] as const) {
              if (tv?.needsUpgrade) {
                const key = `${surf.sourceElementId}:${field}`;
                if (!seenLegacy.has(key)) {
                  seenLegacy.add(key);
                  legacyThermalValues.push({
                    elementId: surf.sourceElementId,
                    surfaceCategory: surf.category,
                    field,
                    originalText: tv.originalText ?? "",
                    ...(tv.parsedNumericSi !== undefined ? { parsedNumericSi: tv.parsedNumericSi } : {}),
                  });
                }
              }
            }
          }
          for (const sub of surf.subSurfaces) {
            for (const [field, tv] of [
              ["uValue", sub.uValue],
              ["shgc", sub.shgc],
            ] as const) {
              if (tv.needsUpgrade) {
                const key = `${sub.elementId}:${field}`;
                if (!seenLegacy.has(key)) {
                  seenLegacy.add(key);
                  legacyThermalValues.push({
                    elementId: sub.elementId,
                    surfaceCategory: sub.openingType,
                    field,
                    originalText: tv.originalText ?? "",
                    ...(tv.parsedNumericSi !== undefined ? { parsedNumericSi: tv.parsedNumericSi } : {}),
                  });
                }
              }
            }
            if ((!sub.withinHostBounds || sub.overlapsSiblingIds.length > 0) && !seenOpening.has(sub.elementId)) {
              seenOpening.add(sub.elementId);
              openingGeometryIssues.push({
                elementId: sub.elementId,
                hostSurfaceId: sub.hostSurfaceId,
                withinHostBounds: sub.withinHostBounds,
                elevations: openingFaceElevations(surf, sub),
                overlapsSiblingIds: sub.overlapsSiblingIds,
              });
            }
          }
        }
      }

      const unclosedSpaces: EnvelopeAuditReport["unclosedSpaces"][number][] = [];
      for (const sp of elementsOfKind(model.elements, "space")) {
        if (sp.bounds.kind === "none") {
          unclosedSpaces.push({ spaceId: sp.id, spaceNumber: sp.number, spaceName: sp.name, reason: "no_outline" });
        } else if (sp.bounds.kind === "bounded" && sp.bounds.open) {
          unclosedSpaces.push({ spaceId: sp.id, spaceNumber: sp.number, spaceName: sp.name, reason: "open_boundary" });
        }
      }

      return {
        totals: {
          ...extracted.totals,
          shadingSurfaceCount: extracted.shadingSurfaces.length,
        },
        nonConvexSpaces,
        unclosedSpaces,
        ambiguousHeightSpaces,
        legacyThermalValues,
        openingGeometryIssues,
        unfilledOpenings: unfilledExteriorOpenings(extracted.spaces),
      };
    });
  },

  /**
   * Defines or updates a reusable unit/assembly `load_template` in the service catalog.
   * Any `load_point` instances referencing `spec.key` via `templateKey` resolve their
   * quantities live from `items` and/or `sourceGroupId`. Missing starter connection types
   * named in `items` (e.g. `"WC-FT"`, `"LAV"`, `"SHW"`, `"KS"`) are adopted automatically.
   */
  loadTemplate(ctx: ScriptContext, spec: LoadTemplateSpec): LoadTemplateSummary {
    assertKnownOptions(spec, LOAD_TEMPLATE_OPTIONS, "loadTemplate");
    const items: LoadTemplateItem[] = (spec.items ?? []).map((item) => {
      assertKnownOptions(item, LOAD_TEMPLATE_ITEM_OPTIONS, "loadTemplate item");
      return {
        ...(item.connectionType ? { connectionType: item.connectionType } : {}),
        count: item.count ?? 1,
        ...(item.service ? { service: item.service } : {}),
        ...(item.label ? { label: item.label } : {}),
        ...(item.values ? { values: item.values } : {}),
      };
    });
    // Auto-adopt missing starter connection types referenced by the template's items.
    const missingStarters = onWorkingIfAny(ctx, (model) => {
      const needed: string[] = [];
      for (const item of items) {
        if (!item.connectionType) continue;
        if (connectionTypeOf(model.elements, item.connectionType)) continue;
        if (starterConnectionType(item.connectionType) && !needed.includes(item.connectionType)) {
          needed.push(item.connectionType);
        }
      }
      return needed;
    }) ?? [];
    for (const designator of missingStarters) {
      const starter = starterConnectionType(designator);
      if (starter) ctx.edit({ type: "save_connection_type", entry: starter } as Command);
    }
    ctx.edit({
      type: "save_catalog_entry",
      entry: {
        type: "load_template",
        key: spec.key,
        name: spec.name,
        description: spec.description ?? "",
        items,
        ...(spec.sourceGroupId ? { sourceGroupId: spec.sourceGroupId } : {}),
      },
      ...(spec.replaces ? { replaces: spec.replaces } : {}),
    } as Command);
    return onWorking(ctx, "building.loadTemplate", (model) => {
      const resolved = resolveLoadTemplate(model.elements, spec.key);
      if (!resolved) throw new ScriptRunError(`Load template "${spec.key}" was not found after saving.`);
      const locator = modelSpaceLocator(model.elements);
      let rolledUp = ZERO_TOTALS;
      for (const id of resolved.linkedLoadIds) {
        const lp = model.elements[id];
        if (lp?.kind === "load_point") rolledUp = addTotals(rolledUp, loadValueOf(model.elements, lp, locator));
      }
      return {
        key: resolved.entry.key,
        name: resolved.entry.name,
        description: resolved.entry.description,
        ...(resolved.entry.sourceGroupId ? { sourceGroupId: resolved.entry.sourceGroupId } : {}),
        itemCount: resolved.entry.items.length,
        perInstance: resolved.bag,
        byService: resolved.byService,
        linkedLoadCount: resolved.linkedLoadCount,
        linkedLoadIds: resolved.linkedLoadIds,
        rolledUp: bagFromTotals(rolledUp),
      };
    });
  },

  /** Lists all `load_template` definitions with live per-instance quantities and rolled-up building totals across linked load points. */
  loadTemplates(ctx: ScriptContext): readonly LoadTemplateSummary[] {
    return onWorking(ctx, "building.loadTemplates", (model) => {
      const locator = modelSpaceLocator(model.elements);
      return readLoadTemplates(model).flatMap((rec) => {
        const resolved = resolveLoadTemplate(model.elements, rec.entry.key);
        if (!resolved) return [];
        let rolledUp = ZERO_TOTALS;
        for (const id of resolved.linkedLoadIds) {
          const lp = model.elements[id];
          if (lp?.kind === "load_point") rolledUp = addTotals(rolledUp, loadValueOf(model.elements, lp, locator));
        }
        return [{
          key: resolved.entry.key,
          name: resolved.entry.name,
          description: resolved.entry.description,
          ...(resolved.entry.sourceGroupId ? { sourceGroupId: resolved.entry.sourceGroupId } : {}),
          itemCount: resolved.entry.items.length,
          perInstance: resolved.bag,
          byService: resolved.byService,
          linkedLoadCount: resolved.linkedLoadCount,
          linkedLoadIds: resolved.linkedLoadIds,
          rolledUp: bagFromTotals(rolledUp),
        }];
      });
    });
  },

  /**
   * Instantiates or updates synced `load_point` instances referencing a `load_template`
   * across run ends, spaces, zones, plan points, parts, or unhosted summary rows.
   * Each instance inherits live template quantities projected to its service/host.
   */
  placeTemplateLoads(ctx: ScriptContext, spec: PlaceTemplateLoadsSpec): PlaceTemplateLoadsResult {
    assertKnownOptions(spec, PLACE_LOADS_OPTIONS, "placeTemplateLoads");
    // Every instance's options are checked before the first edit, so a misspelt one leaves the loads before it alone.
    const instances = Array.from(spec.instances, (inst) => {
      assertKnownOptions(inst, LOAD_INSTANCE_OPTIONS, "placeTemplateLoads instance");
      const anchor = inst.anchor;
      return { inst, anchor: anchor ? checkedAnchor(anchor) : undefined };
    });
    if (instances.length === 0) throw new ScriptRunError("building.placeTemplateLoads requires at least one instance.");
    const toKernelAnchor = (anchor: CheckedAnchor | undefined): LoadAnchor => {
      if (!anchor || anchor.kind === "none") return { kind: "none" };
      if (anchor.kind === "space") return { kind: "space", id: asElementId(anchor.spec.space) };
      if (anchor.kind === "zone") return { kind: "zone", id: asElementId(anchor.spec.zone) };
      if (anchor.kind === "run_end") return { kind: "run_end", hostId: asElementId(anchor.spec.hostId), port: anchor.spec.port };
      if (anchor.kind === "point") return { kind: "point", levelId: asElementId(levelOf(ctx, anchor.spec.level)), position: planMm(anchor.spec.at, "Template load position") };
      return { kind: "part", partId: asElementId(anchor.spec.partId), ...(anchor.spec.connector ? { connector: anchor.spec.connector } : {}) };
    };
    const toCreate: Array<Record<string, unknown>> = [];
    const ids: string[] = [];
    for (const { inst, anchor } of instances) {
      const id = inst.id ?? ctx.id("lp-tpl");
      ids.push(id);
      const existing = onWorkingIfAny(ctx, (model) => model.elements[id]?.kind === "load_point") === true;
      const count = inst.count !== undefined && inst.count > 1 ? inst.count : undefined;
      if (existing) {
        ctx.edit({
          type: "edit_load_point",
          loadId: id,
          templateKey: spec.template,
          ...(inst.service ? { service: inst.service } : {}),
          ...(count ? { basis: "count", count } : {}),
          ...(inst.servedBy ? { servedBy: inst.servedBy } : {}),
          ...(inst.values ? { values: inst.values } : {}),
          ...(inst.mark ? { mark: inst.mark } : {}),
          ...(inst.note ? { note: inst.note } : {}),
        } as Command);
      } else {
        toCreate.push({
          id,
          anchor: toKernelAnchor(anchor),
          templateKey: spec.template,
          ...(inst.service ? { service: inst.service } : {}),
          ...(count ? { basis: "count", count } : {}),
          ...(inst.servedBy ? { servedBy: inst.servedBy } : {}),
          ...(inst.values ? { values: inst.values } : {}),
          ...(inst.mark ? { mark: inst.mark } : {}),
          ...(inst.note ? { note: inst.note } : {}),
        });
      }
    }
    if (toCreate.length > 0) {
      ctx.edit({ type: "create_load", loads: toCreate } as Command);
    }
    return onWorking(ctx, "building.placeTemplateLoads", (model) => {
      const locator = modelSpaceLocator(model.elements);
      let rolledUp = ZERO_TOTALS;
      const instances = ids.map((id) => {
        const lp = model.elements[id];
        if (lp?.kind !== "load_point") return { id, mark: null, service: null, bag: {} as QuantityBag };
        rolledUp = addTotals(rolledUp, loadValueOf(model.elements, lp, locator));
        return {
          id,
          mark: lp.mark ?? null,
          service: lp.service ?? null,
          bag: loadPointQuantities(model.elements, lp),
        };
      });
      return {
        templateKey: spec.template,
        ids,
        instances,
        rolledUp: bagFromTotals(rolledUp),
      };
    });
  },

  /** Deletes an unused `load_template` from the catalog (refused if any `load_point` still references it). */
  deleteLoadTemplate(ctx: ScriptContext, key: string): void {
    ctx.edit({ type: "delete_catalog_entry", entryType: "load_template", name: key } as Command);
  },
  /** Associative placement for footings: `anchor`, `unanchor`, `supports` and their reads (`supportedBy`, `foundationsOf`, `anchoredTo`, `anchorStatus`, `gridIntersection`). */
  ...foundationAnchors,
  /** Massing options: `stackFloors` stacks floors from a plan outline in bands of storeys and checks them against a zoning envelope. */
  ...massing,
};

export interface ElementRatingsOptions {
  /** Also read each rating as it would be with this type: a model type id, a starter type id, or null for no type. */
  readonly typeId?: string | null;
}

/** One level's rated walls, for `building.ratedOpenings`. */
export interface RatedOpeningsSpec {
  readonly level: string;
  /** Where the ratings come from: the code, its edition and table. */
  readonly source: string;
  readonly rows: readonly RatedOpeningsRow[];
  /** Omit to review all phases. Otherwise check the completed work in this phase. */
  readonly phaseId?: string;
  /** With phaseId, use this drawing filter in place of Show complete. */
  readonly phaseFilterId?: string;
  /** The most of a rated wall's length its openings may take, percent. */
  readonly maxWidthPercent?: number;
}
const RATED_OPENINGS_OPTIONS = knownOptionKeys<RatedOpeningsSpec>({ level: true, source: true, rows: true, maxWidthPercent: true, phaseId: true, phaseFilterId: true });

/** One level's rooms, for `building.roomFinishSchedule`. */
export interface RoomFinishScheduleSpec {
  readonly level: string;
  /** Only these room numbers. Default: every room on the level. */
  readonly numbers?: readonly string[];
}
const ROOM_FINISH_SCHEDULE_OPTIONS = knownOptionKeys<RoomFinishScheduleSpec>({ level: true, numbers: true });

const RATINGS_OPTION_KEYS = knownOptionKeys<ElementRatingsOptions>({ typeId: true });

export interface ElementRating {
  /** The rating kind's id (`fire_resistance`, `smoke_barrier`, `acoustic`, or an add-on's). */
  readonly kind: string;
  readonly label: string;
  /** In force now; null when not rated of this kind. Fire resistance in hours, sound as the STC number, a yes / no rating as 1 or 0. */
  readonly value: number | null;
  /** The value in words ("1-hour", "STC 46"); null when not rated. */
  readonly text: string | null;
  /** With `typeId`: the rating after the retype. */
  readonly after?: number | null;
  readonly afterText?: string | null;
  /** With `typeId`: rated now and not with the new type. */
  readonly lost?: boolean;
  /** With `typeId`: still rated with the new type, but lower. */
  readonly lowered?: boolean;
}

export interface ElementRatingsReport {
  readonly elementId: string;
  /** The type it was compared with, when `typeId` was passed. */
  readonly typeId?: string | null;
  readonly ratings: readonly ElementRating[];
  /** With `typeId`: each rating the retype loses or lowers, in words. Empty when it keeps them all. */
  readonly losses: readonly string[];
}

export interface LoadTemplateItemSpec {
  readonly connectionType?: string;
  readonly count?: number;
  readonly service?: LoadService;
  readonly label?: string;
  readonly values?: QuantityBag;
}

export interface LoadTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description?: string;
  readonly items?: readonly LoadTemplateItemSpec[];
  readonly sourceGroupId?: string;
  readonly replaces?: string;
}

export interface LoadTemplateSummary {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sourceGroupId?: string;
  readonly itemCount: number;
  readonly perInstance: QuantityBag;
  readonly byService: Readonly<Record<string, QuantityBag>>;
  readonly linkedLoadCount: number;
  readonly linkedLoadIds: readonly string[];
  readonly rolledUp: QuantityBag;
}

export type TemplateLoadAnchorSpec =
  | { readonly kind: "none" }
  | { readonly kind: "space"; readonly space: string }
  | { readonly kind: "zone"; readonly zone: string }
  | { readonly kind: "run_end"; readonly hostId: string; readonly port: string }
  | { readonly kind: "point"; readonly level: string; readonly at: PlanPoint }
  | { readonly kind: "part"; readonly partId: string; readonly connector?: string };

export interface TemplateLoadInstanceSpec {
  readonly id?: string;
  readonly anchor?: TemplateLoadAnchorSpec;
  readonly service?: LoadService;
  readonly count?: number;
  readonly servedBy?: string;
  readonly values?: QuantityBag;
  readonly mark?: string;
  readonly note?: string;
}

export interface PlaceTemplateLoadsSpec {
  readonly template: string;
  readonly instances: readonly TemplateLoadInstanceSpec[];
}

export interface PlaceTemplateLoadsResult {
  readonly templateKey: string;
  readonly ids: readonly string[];
  readonly instances: readonly {
    readonly id: string;
    readonly mark: string | null;
    readonly service: string | null;
    readonly bag: QuantityBag;
  }[];
  readonly rolledUp: QuantityBag;
}

/** `building.layers`: an element's material layers, exterior (or top) layer first. */
export interface ElementLayers {
  /** The layer set's id (`project.…` or an add-on's). */
  readonly layerSet: string;
  readonly name: string | null;
  readonly layers: readonly {
    readonly materialId: string;
    /** The material's name; null when this model doesn't have it. */
    readonly material: string | null;
    /** Its surface colour, `#rrggbb` (one an IFC import made has the file's), and opacity, 0 to 1. Null with `material`. */
    readonly color: string | null;
    readonly opacity: number | null;
    readonly thicknessMm: number;
    readonly function: string | null;
    /** Studs with space between them, where the clash checks let a post, pipe or box that fits stand. */
    readonly studSpace: boolean;
  }[];
  /** Which face of a wall its first layer is on, seen from its start to its end. Null: not set (the model finds it from the rooms). */
  readonly exteriorSide: "left" | "right" | null;
  readonly totalMm: number;
  /** The element's own thickness. Null: it states none (a type). */
  readonly thicknessMm: number | null;
  /** How far the layers may be from its thickness: 10 mm, or 2 % of it when that is more. */
  readonly toleranceMm: number | null;
  /** The layers add up to its thickness within `toleranceMm`. Null: it states no thickness. */
  readonly fits: boolean | null;
}

export interface AssemblyThermalInspection {
  readonly elementId: string;
  readonly kind: string;
  readonly name: string;
  readonly typeId?: string;
  readonly typeName?: string;
  readonly thicknessMm?: number;
  readonly materialId?: string;
  readonly material?: {
    readonly id: string;
    readonly name: string;
    readonly category?: string;
    readonly thermalConductivityWPerMK?: number;
    readonly densityKgPerM3?: number;
    readonly specificHeatJPerKgK?: number;
    readonly shgc?: number;
  };
  readonly materialLayerSetId?: string;
  /** R/U of the declared layer set from its layers (null R/U and `missingLayers` when a layer lacks a conductivity). */
  readonly layerSetThermal?: AssemblyThermalSummary;
  readonly boundaryCondition?: string;
  /** Authored on the element or its type; `source: "missing"` when neither authors one (see `effective` for what is used). */
  readonly uValue: ParsedThermalValue;
  readonly rValue: ParsedThermalValue;
  readonly shgc: ParsedThermalValue;
  /** The U/R EnergyPlus gets for an opaque assembly, by the compiler's precedence: authored, layer set, material, or the default. */
  readonly effective?: {
    readonly source: "authored" | "layer_set" | "material" | "default";
    readonly constructionName: string;
    readonly uValueWPerM2K: number;
    /** Air film to air film, m²·K/W. */
    readonly rSiM2KPerW: number;
    readonly heatCapacityJPerM2K: number;
    readonly warnings: readonly string[];
  };
  /** Everything that must be authored before the result is the assembly's own, in words (empty only when nothing is missing). */
  readonly incompleteFields: readonly string[];
}

export interface BuildingSpaceBoundariesReport {
  readonly spaces: readonly SpaceAnalyticalBoundaries[];
  readonly shadingSurfaces: readonly AnalyticalSurface[];
  /** Freestanding walls near enough to shade a room, and roofs with no readable height, that are not in `shadingSurfaces`. */
  readonly shadingOmissions: readonly ShadingOmission[];
  readonly verticalVoidLinks: readonly VerticalVoidLink[];
  readonly totals: {
    readonly spaceCount: number;
    readonly floorAreaM2: number;
    readonly occupiedFloorAreaM2: number;
    readonly excludedVoidAreaM2: number;
    readonly volumeM3: number;
    readonly exteriorWallGrossAreaM2: number;
    readonly exteriorWallNetAreaM2: number;
    readonly windowAreaM2: number;
    readonly wwr: number;
    readonly watertightCount: number;
    readonly nonConvexCount: number;
  };
}

export interface EnvelopeAuditReport {
  readonly totals: BuildingSpaceBoundariesReport["totals"] & { readonly shadingSurfaceCount: number };
  readonly nonConvexSpaces: readonly {
    readonly spaceId: string;
    readonly spaceNumber: string;
    readonly spaceName: string;
    readonly reflexVertices: readonly ReflexVertex[];
  }[];
  readonly unclosedSpaces: readonly {
    readonly spaceId: string;
    readonly spaceNumber: string;
    readonly spaceName: string;
    readonly reason: "no_outline" | "open_boundary";
  }[];
  readonly ambiguousHeightSpaces: readonly {
    readonly spaceId: string;
    readonly spaceNumber: string;
    readonly spaceName: string;
    readonly fallbackHeightMm: number;
  }[];
  readonly legacyThermalValues: readonly {
    readonly elementId: string;
    readonly surfaceCategory: string;
    readonly field: "uValue" | "rValue" | "shgc";
    readonly originalText: string;
    readonly parsedNumericSi?: number;
  }[];
  readonly openingGeometryIssues: readonly {
    readonly elementId: string;
    readonly hostSurfaceId: string;
    readonly withinHostBounds: boolean;
    readonly elevations: ReturnType<typeof openingFaceElevations>;
    readonly overlapsSiblingIds: readonly string[];
  }[];
  /** Openings to outdoors with nothing in all or part of them, and that part's area. It is not glass: the loads count it as the wall around it. */
  readonly unfilledOpenings: readonly { readonly elementId: string; readonly spaceId: string; readonly hostSurfaceId: string; readonly areaM2: number }[];
}

export interface SiteLocationSpec {
  readonly latitudeDeg: number;
  readonly longitudeDeg: number;
  readonly elevation?: Measure;
  readonly timeZoneOffsetHours?: number;
  readonly label?: string;
}

export interface SiteDesignConditionSpec {
  readonly id: string;
  readonly label: string;
  readonly season: "summer" | "winter" | (string & {});
  /** Sizing basis (`"cooling_dry_bulb"`, `"peak_enthalpy"`, `"peak_dew_point"`, `"peak_wet_bulb"`, `"heating_dry_bulb"`, `"custom"`). */
  readonly basis?: "cooling_dry_bulb" | "peak_enthalpy" | "peak_dew_point" | "peak_wet_bulb" | "heating_dry_bulb" | "custom" | (string & {});
  /** Dry-bulb temperature (`units.of("temperature", 94, "degF")` or °C number). */
  readonly dryBulb: Measure | number;
  /** Coincident wet-bulb temperature (`units.of("temperature", 76, "degF")` or °C number). */
  readonly wetBulb?: Measure | number;
  /** Coincident or peak dew-point temperature (`units.of("temperature", 75, "degF")` or °C number). */
  readonly dewPoint?: Measure | number;
  /** Peak or coincident moist-air specific enthalpy (`units.of("specific_enthalpy", 88, "kJ/kg")` or kJ/kg number, 0 °C datum). */
  readonly enthalpy?: Measure | number;
  /** ASHRAE chart value in Btu/lb of dry air (0 °F datum). Omit enthalpy when using this. */
  readonly enthalpyBtuLb?: number;
  /** Coincident relative humidity fraction in [0, 1]. */
  readonly relativeHumidity?: number;
  /** Daily dry-bulb range (`units.of("temperature_delta", 20, "delta_degF")` or K/°C number). */
  readonly dailyRange?: Measure | number;
  readonly month?: number;
  readonly day?: number;
  /** Design wind speed (`units.of("velocity", 7.5, "mph")` or m/s number). */
  readonly windSpeed?: Measure | number;
  readonly windDirectionDeg?: number;
  readonly skyClearness?: number;
}

export interface SetSiteLocationSpec {
  readonly location?: SiteLocationSpec | null;
  readonly climate?: SiteClimateRef | null;
  readonly designConditions?: readonly SiteDesignConditionSpec[] | null;
}

export interface SiteLocationReport {
  readonly trueNorthDeg: number;
  readonly planNorthLabel: string;
  readonly isRotatedFromTrueNorth: boolean;
  readonly elevationMm: number;
  readonly barometricPressurePa: number;
  readonly location?: SiteLocation;
  readonly climate?: SiteClimateRef;
  readonly designConditions: readonly SiteDesignCondition[];
}

/** A placed part: its id, and a route end at one of its connectors (for `routes.along({ from })`). */
export interface PlacedPart {
  readonly id: string;
  connector(connectorId: string): { readonly kind: "part"; readonly partId: string; readonly connectorId: string };
  readonly command: PlacePart;
}

/** A beam station measures plan distance from the start. It does not snap the device. */
export interface BeamMountSpec {
  readonly beam: string;
  readonly station: Measure;
  readonly followXY?: boolean;
}
const BEAM_MOUNT_OPTIONS = knownOptionKeys<BeamMountSpec>({ beam: true, station: true, followXY: true });

/**
 * Mounts a part flush onto a wall's interior or exterior finish face (`wall_face` host).
 * Local `+Y` faces out of the wall into the room so wall-anchored symbols (receptacles,
 * switches, panels) touch the wall line cleanly without cutting into the wall thickness,
 * and follow automatically whenever the wall moves, stretches, or changes thickness.
 * A type's wall_recess_offset moves its pocket vertically without moving the part.
 */
export interface WallMountSpec {
  /** Wall element id to mount on. */
  readonly wall: string;
  /**
   * Distance along the wall from its start point toward its end (for long faces `1` / `-1`,
   * extending past `0` or the wall's length along a joined outer corner), or lateral offset
   * across the end face (for `"start"` / `"end"`, default `0` = centred). Omit when `at` or
   * `toward` projects onto the wall, or when mounting centred on `"start"` / `"end"`.
   */
  readonly along?: Measure;
  /** Which finish face: `1` (left of wall start→end), `-1` (right), `"start"` (start end face), or `"end"` (end face). Omit when `toward` or `at` chooses the room side. */
  readonly side?: WallFaceSide;
  /** Any point inside the room the device should face (picks `side` automatically, and `along` if omitted and `at` is absent). */
  readonly toward?: PlanPoint;
  /** Extra standoff past the finish face into the room (default 0: flush on the finish face). */
  readonly offset?: Measure;
}

/** A script placing an earlier built-in version (kept readable for models that have it) is told, once, which version the library offers now. */
function noteSupersededType(ctx: ScriptContext, typeId: string): void {
  if (!supersededBuiltinPartTypes().some((t) => t.id === typeId)) return;
  const seen = reportKeys(ctx);
  const key = `superseded:${typeId}`;
  if (seen.has(key)) return;
  seen.add(key);
  const base = typeId.replace(/@\d+$/, "@");
  const current = builtinPartTypes().find((t) => t.id.startsWith(base));
  ctx.report("Earlier part type version", current
    ? `${typeId} is an earlier version kept for models that placed it; the library offers ${current.id}${current.definition.description ? ` (${current.definition.description})` : ""}.`
    : `${typeId} is an earlier version kept for models that placed it.`);
}

export interface PlaceSpec {
  readonly level: string;
  /**
   * The part type to place: one the model has, one this run saved, a
   * built-in library type (`builtin:water-closet-floor@1`, the kernel's and
   * the model's add-ons' part types), or one the host's library supplied for
   * the run (name it in `reads.partTypes`); the kit sends a library type's
   * definition with it.
   */
  readonly type: string;
  /** Inline definition for this type ID. The kernel refuses a conflicting existing definition.
   * For onWall the origin touches the finish face. Keep the body at local Y >= 0,
   * for example a centred box with y equal to half its width. */
  readonly definition?: PlacePart["partType"];
  /** Plan position. Required unless `onWall` names a wall with `along` or `toward`. */
  readonly at?: PlanPoint;
  /**
   * Height of its base above the level (a unit on a roof curb, a heater on a stand, a receptacle at 18" AFF).
   * For a wall cabinet (panelboard, switchboard) at version 2 or 3, the bottom of the enclosure; version 1
   * (`builtin:panelboard-…@1`) drew the enclosure 300 mm above this height.
   */
  readonly height?: Measure;
  readonly rotationDeg?: number;
  readonly mark?: string;
  readonly mount?: PlacePart["mount"];
  /** Declared instance parameters and an optional primary material ("material.id", the material's text id). */
  readonly values?: NonNullable<PlacePart["values"]>;
  /**
   * Stands on a slab or roof (its id). On a roof the base is seated on the roof's top, plus any `curb`, where the
   * part's origin is: on a shed, gable, hip or zoned roof that is the height of the slope there. With `height` the
   * part stays at that height above the level instead. Over an opening its footprint decides: a curb whose edge
   * bears on the slab or roof round the opening (a fan over a shaft) stands on it; one with nothing under it is
   * flagged as over an opening (on a roof, refused). Changing the slab's or roof's height later doesn't move the
   * part: the floating-equipment check says how far off it is, and `equipment.setHost` seats it again.
   */
  readonly onSlab?: string;
  /**
   * Height of a curb, stand or rail between the slab or roof (`onSlab`) and the part's base. The base is seated at
   * its top plus this height and the curb is drawn under the part's footprint (`curbMm`). Needs `onSlab`, and
   * replaces `height`. It states how high the part stands. It does not say what holds it up: a stand's strength,
   * anchorage and clearances are the engineer's.
   */
  readonly curb?: Measure;
  /**
   * Mounts flush on a wall finish face (`{ wall, along?, side?, toward?, offset? }`
   * or `"nearest"` to snap `at` to the closest wall on this level). Computes the exact
   * finish-face position and rotation and keeps the part following wall edits.
   */
  readonly onWall?: WallMountSpec | "nearest";
  /**
   * Mounts flush on a linked IFC wall finish face (`{ linkedModelId?, globalId?, toward?, maxDistance?, offset?, frontAxis? }`
   * or `"nearest"` to snap `at` to the closest linked IFC wall on this level). Orients the part perpendicular to
   * the linked wall face (family front into the room, normally `+Y`) and stores a `linked_wall_face` host.
   */
  readonly onLinkedWall?: LinkedWallPlaceSpec | "nearest";
  /**
   * Mounts on another placed part (its id): a card reader on a bollard. `at`
   * is where on plan (default: the host's point), `height` is above the
   * host's base, `rotationDeg` its plan turn; it then moves, turns and rises
   * with the part it is on.
   */
  readonly onPart?: string;
  /** Mount relative to the base of a native component with point placement. */
  readonly onPointComponent?: string;
  /** Keep the supplied plan point and level height. Opt in to moving with a straight beam in plan. */
  readonly onBeam?: BeamMountSpec;
  /** Registered discipline for this instance. Omit to use the part category’s discipline. `"general"` names none: a part whose type came from IFC is then drawn in ink by the disciplines its IFC class belongs to, and any other part only by a view set to `general` or to no discipline. */
  readonly discipline?: PlacePart["discipline"];
  readonly zone?: string;
  readonly id?: string;
}

/** A catalog member at an authored fixed pose, inside an explicit service zone. */
export interface SubsystemMemberPlacement {
  readonly id: string;
  readonly type: string;
  readonly level: string;
  readonly zone: string;
  readonly at: PlanPoint;
  readonly height: Measure;
  readonly rotationDeg: number;
  readonly mark?: string;
  readonly mount?: PlacePart["mount"];
  readonly values?: PlaceSpec["values"];
}

/** A part mounted on another: its host (the offset in the host's frame) from a plan point, a height above the host's base and a plan turn. */
function resolvePartMount(
  ctx: ScriptContext,
  levelId: string,
  hostId: string,
  at: { x: number; y: number } | undefined,
  heightMm: number,
  rotationDeg: number | undefined,
  kind: "part" | "point_component",
): { readonly host: Extract<PartHost, { kind: "part" | "point_component" }>; readonly position: { x: number; y: number }; readonly rotationDeg: number } {
  return onWorking(ctx, kind === "part" ? "equipment.onPart" : "equipment.onPointComponent", (model) => {
    const carrier = mountCarrier(model.elements[hostId], kind);
    if (!carrier && kind === "point_component") throw new ScriptRunError(`onPointComponent requires a component with point placement. Check "${hostId}" and include "component" in reads.kinds.`);
    if (!carrier) throw new ScriptRunError(`onPart: there is no placed part "${hostId}" to mount on. Place it first, and include "part" in \`reads.kinds\`.`);
    const turn = rotationDeg ?? carrier.rotationDeg;
    const level = model.elements[levelId];
    const floor = level?.kind === "level" ? level.elevationMm : 0;
    const host = partOnPartRef(model, carrier, { position: at ?? carrier.position, rotationDeg: turn, offsetMm: partBaseMm(model, carrier) + heightMm - floor, levelId });
    const frame = partOnPartFrame(model, carrier, host, levelId);
    return { host: { ...host, kind }, position: frame.position, rotationDeg: frame.rotationDeg };
  });
}

const WALL_MOUNT_OPTIONS = knownOptionKeys<WallMountSpec>({ wall: true, along: true, side: true, toward: true, offset: true });
function checkWallMount(onWall: WallMountSpec | "nearest"): void {
  if (onWall === "nearest") return;
  if (typeof onWall !== "object") throw new ScriptRunError(`onWall must be "nearest" or an object that names the wall, such as { wall: "w1" }; got ${JSON.stringify(onWall)}.`);
  assertKnownOptions(onWall, WALL_MOUNT_OPTIONS, "onWall");
}
function resolveWallMount(
  ctx: ScriptContext,
  levelId: string,
  onWall: WallMountSpec | "nearest",
  heightMm: number,
  fallbackAt?: { x: number; y: number },
  maxDistanceMm = 1500,
): { readonly host: Extract<PartHost, { kind: "wall_face" }>; readonly position: { x: number; y: number }; readonly rotationDeg: number } {
  return onWorking(ctx, "equipment.onWall", (model) => {
    if (onWall === "nearest") {
      if (!fallbackAt) throw new ScriptRunError('onWall: "nearest" needs a position (`at`) to snap to a wall face.');
      const { face: hit, blocked } = wallFaceSearch(model, levelId, fallbackAt, { maxDistanceMm, heightMm });
      if (blocked) throw new ScriptRunError("There is a wall opening at this height. Choose a solid face or change the mounting height.");
      if (!hit) throw new ScriptRunError(`No wall found within ${lengthText(maxDistanceMm, unitSystemOf(model))} on level ${levelId} to mount on.`);
      // A saved wall can be present without its openings. Walls built in this run
      // already have all their cuts in the working model.
      const slice = sliceOf(ctx);
      if (slice && !slice.complete && slice.elements[hit.wallId]) {
        const missing = activePackSet().items(HOST_VOID_POINT)
          .filter(row => row.hostKinds.includes("wall") && !sliceHoldsAll(slice, row.kind))
          .map(row => row.kind);
        if (missing.length) throw new ScriptReadError(`To snap to a saved wall, include ${missing.join(", ")} in reads.kinds so its openings are checked.`);
      }
      const host: Extract<PartHost, { kind: "wall_face" }> = {
        kind: "wall_face",
        elementId: hit.wallId,
        stationMm: hit.stationMm,
        side: hit.side,
      };
      return { host, position: hit.position, rotationDeg: hit.rotationDeg };
    }
    const raw = model.elements[onWall.wall];
    if (raw?.kind !== "wall") throw new ScriptRunError(`Wall "${onWall.wall}" wasn't found in the model (add walls to \`reads.kinds\` or create the wall first).`);
    const wall: Wall = raw;
    if (onWall.side !== undefined && onWall.side !== 1 && onWall.side !== -1 && onWall.side !== "start" && onWall.side !== "end") {
      throw new ScriptRunError(`onWall.side must be 1, -1, "start", or "end"; got ${JSON.stringify(onWall.side)}.`);
    }
    const towardMm = onWall.toward ? planMm(onWall.toward, "Wall mount toward") : undefined;
    const stationRef = fallbackAt ?? towardMm;
    const sideRef = towardMm ?? fallbackAt;
    const side: WallFaceSide = onWall.side ?? (sideRef ? wallFaceSideToward(wall, sideRef) : 1);
    const stationMm = isWallEndSide(side)
      ? (onWall.along !== undefined ? mm(onWall.along, "Offset across wall end") : 0)
      : onWall.along !== undefined
        ? mm(onWall.along, "Distance along wall")
        : stationRef
          ? wallStationOf(wall, stationRef, model.elements).stationMm
          : (() => {
              throw new ScriptRunError(`onWall for wall "${onWall.wall}" needs \`along\`, \`at\`, or \`toward\` to know where along the wall to mount.`);
            })();
    const faceOffsetMm = onWall.offset !== undefined ? mm(onWall.offset, "Wall face offset") : 0;
    const frame = wallFaceFrame(wall, stationMm, side, faceOffsetMm, model.elements);
    const host: Extract<PartHost, { kind: "wall_face" }> = {
      kind: "wall_face",
      elementId: wall.id,
      stationMm: frame.clampedStationMm,
      side,
      ...(faceOffsetMm !== 0 ? { faceOffsetMm } : {}),
    };
    return { host, position: frame.position, rotationDeg: frame.rotationDeg };
  });
}

export interface LinkedWallPlaceSpec {
  /** Local family direction that faces the room. Defaults to +y. */
  readonly frontAxis?: LinkedWallHost["frontAxis"];
  /** Linked model placement id (or modelId) from `ctx.model.linkedModels()` / `ctx.model.linkedWalls()`. Omit to search all loaded linked models. */
  readonly linkedModelId?: string;
  /** Specific linked wall IFC GlobalId to host on; omit to snap to the nearest linked wall face. */
  readonly globalId?: string;
  /** Optional point on the room side to pick which finish face to mount on. */
  readonly toward?: PlanPoint;
  /** Maximum snap search distance (default 1500 mm). */
  readonly maxDistance?: Measure;
  /** Optional offset off the finish face toward the room side. */
  readonly offset?: Measure;
}

const LINKED_WALL_PLACE_OPTIONS = knownOptionKeys<LinkedWallPlaceSpec>({
  linkedModelId: true, globalId: true, toward: true, maxDistance: true, offset: true, frontAxis: true,
});

function checkLinkedWallMount(onLinkedWall: LinkedWallPlaceSpec | "nearest"): void {
  if (onLinkedWall === "nearest") return;
  if (typeof onLinkedWall !== "object" || onLinkedWall === null) {
    throw new ScriptRunError(`onLinkedWall must be "nearest" or an object ({ linkedModelId?, globalId?, toward?, maxDistance?, offset?, frontAxis? }); got ${JSON.stringify(onLinkedWall)}.`);
  }
  assertKnownOptions(onLinkedWall, LINKED_WALL_PLACE_OPTIONS, "onLinkedWall");
  if (onLinkedWall.linkedModelId !== undefined && !onLinkedWall.linkedModelId.trim()) {
    throw new ScriptRunError("onLinkedWall.linkedModelId must be a non-empty string from ctx.model.linkedModels().");
  }
  if (onLinkedWall.globalId !== undefined && !onLinkedWall.globalId.trim()) {
    throw new ScriptRunError("onLinkedWall.globalId must be a non-empty wall IFC GlobalId from ctx.model.linkedWalls().");
  }
}

function resolveLinkedWallMount(
  ctx: ScriptContext,
  levelId: string,
  onLinkedWall: LinkedWallPlaceSpec | "nearest",
  heightMm: number,
  fallbackAt?: { x: number; y: number },
): { readonly host: Extract<PartHost, { kind: "linked_wall_face" }>; readonly position: { x: number; y: number }; readonly rotationDeg: number } {
  if (!fallbackAt) throw new ScriptRunError("equipment.place with `onLinkedWall` needs `at` to snap to a linked IFC wall face.");
  const spec = onLinkedWall === "nearest" ? {} : onLinkedWall;
  const maxDistanceMm = spec.maxDistance === undefined ? 1500 : mm(spec.maxDistance, "Max snap distance");
  if (!Number.isFinite(maxDistanceMm) || maxDistanceMm < 0) throw new ScriptRunError("Max snap distance must be finite and non-negative.");
  const faceOffsetMm = spec.offset !== undefined ? mm(spec.offset, "Wall face offset") : undefined;
  const preferred = spec.toward ? planMm(spec.toward, "Room side") : undefined;
  const level = ctx.model.find(levelId);
  const levelElev = level?.kind === "level" ? level.elevationMm : 0;
  const z = levelElev + heightMm;
  const rawWalls = ctx.model.linkedWalls({ levelId, ...(spec.linkedModelId ? { modelId: spec.linkedModelId } : {}) });
  const matching = rawWalls.filter((w) =>
    (spec.linkedModelId === undefined || w.linkedModelId === spec.linkedModelId)
    && (spec.globalId === undefined || w.globalId === spec.globalId),
  );
  const atHeight = matching.filter((w) => w.baseMm <= z && z < w.topMm);
  const candidates = atHeight.length > 0 ? atHeight : matching;
  const snap = snapToLinkedWallFace(fallbackAt, candidates, {
    maxDistanceMm,
    ...(preferred ? { preferRoomSidePoint: preferred } : {}),
  });
  if (!snap) {
    const scope = spec.linkedModelId ? ` in "${spec.linkedModelId}"` : "";
    throw new ScriptRunError(`No linked wall face${scope} within ${lengthText(maxDistanceMm, onWorkingIfAny(ctx, unitSystemOf))} of the placement point. Include linked: true in reads and check the level, wall, and maxDistance.`);
  }
  const host = linkedMount(snap.host, spec.frontAxis, faceOffsetMm);
  const frame = linkedWallFrame(host);
  return { host, position: frame.position, rotationDeg: frame.rotationDeg };
}

function linkedMount(host: LinkedWallHost, axis: LinkedWallHost["frontAxis"], faceOffsetMm: number | undefined): LinkedWallHost {
  if (axis !== undefined && axis !== "+y" && axis !== "+x" && axis !== "-x" && axis !== "-y") {
    throw new ScriptRunError("Choose the family’s front axis (+x, -x, +y or -y) for the side that faces the room.");
  }
  return withLinkedWallMount(host, { frontAxis: axis, faceOffsetMm });
}

interface LinkedMountOptions extends Omit<LinkedWallPlaceSpec, "offset" | "linkedModelId"> { readonly linkedModelId: string }
const LINKED_MOUNT_OPTIONS = knownOptionKeys<LinkedMountOptions>({ frontAxis: true, linkedModelId: true, globalId: true, toward: true, maxDistance: true });

const HOST_ON_WALL_OPTIONS = knownOptionKeys<NonNullable<Parameters<typeof equipment.hostOnWall>[3]>>({ maxDistance: true });
const CONTROL_ZONE_OPTIONS = knownOptionKeys<Parameters<typeof equipment.controlZone>[1]>({ leg: true, controllers: true, loads: true, protocol: true, signal: true, emergencyMode: true });

export const equipment = {
  /** Put placed parts in a named position of their respective types. */
  setPosition(ctx: ScriptContext, partIds: string | readonly string[], position: string): void {
    ctx.edit({ type: "set_part_position", ids: typeof partIds === "string" ? [partIds] : [...partIds], position });
  },
  /** Place a bounded assembly of already-defined native parts; it does not create, guess or route any connection. */
  placeSubsystem(ctx: ScriptContext, members: readonly SubsystemMemberPlacement[]): readonly PlacedPart[] {
    if (members.length < 2 || members.length > 100) throw new ScriptRunError("A subsystem layout needs 2 to 100 authored members.");
    const seen = new Set<string>();
    for (const member of members) {
      if (!member.id.trim() || !member.zone.trim() || !Number.isFinite(member.rotationDeg)) {
        throw new ScriptRunError("Each subsystem member needs an ID, a zone, and finite authored rotation.");
      }
      if (seen.has(member.id) || ctx.model.find(member.id)) throw new ScriptRunError(`Subsystem member "${member.id}" must have a fresh, unique model ID.`);
      seen.add(member.id);
      // A script can pass a wall mount too. Checked here, a misspelt option stops before any part is placed.
      const { onWall } = member as SubsystemMemberPlacement & Pick<PlaceSpec, "onWall">;
      if (onWall) checkWallMount(onWall);
    }
    return members.map((member) => equipment.place(ctx, member));
  },

  /** Review the exact placed parts, connector references and authored route path. Unresolved interfaces are not connected. */
  reviewSubsystem(ctx: ScriptContext, recipe: NativeSubsystemRecipe): NativeSubsystemReceipt {
    return onWorking(ctx, "equipment.reviewSubsystem", (model) => reviewNativeSubsystem(model, recipe));
  },
  /** Review named boundaries between native equipment groups without authoring connections. */
  reviewSubsystemAssembly(ctx: ScriptContext, input: NativeSubsystemAssembly): NativeSubsystemAssemblyReceipt {
    return onWorking(ctx, "equipment.reviewSubsystemAssembly", (model) => reviewNativeSubsystemAssembly(model, input));
  },

  /** Places one part (equipment, a fixture, a device) on a level; connect it with `routes.along({ from: placed.connector("supply") })`. */
  place(ctx: ScriptContext, spec: PlaceSpec): PlacedPart {
    assertKnownOptions(spec, PLACE_OPTIONS, "equipment.place");
    const levelId = levelOf(ctx, spec.level);
    if ([spec.onSlab, spec.onWall, spec.onLinkedWall, spec.onBeam, spec.onPart, spec.onPointComponent].filter((h) => h !== undefined).length > 1) throw new ScriptRunError("equipment.place takes one of `onSlab`, `onWall`, `onLinkedWall`, `onBeam`, `onPart` or `onPointComponent`, not more.");
    if (spec.curb !== undefined && !spec.onSlab) throw new ScriptRunError("equipment.place: `curb` is the height above the slab or roof it stands on; pass `onSlab` too.");
    if (spec.curb !== undefined && spec.height) throw new ScriptRunError("equipment.place: `curb` seats the part on its slab or roof, so it takes no `height`. Use one or the other.");
    const rawAt = spec.at ? planMm(spec.at, "Position") : undefined;
    const heightMm = spec.height ? mm(spec.height, "Height") : 0;
    const onWall = spec.onWall;
    if (onWall) checkWallMount(onWall);
    const onLinkedWall = spec.onLinkedWall;
    if (onLinkedWall) checkLinkedWallMount(onLinkedWall);
    const wallMount = onWall ? resolveWallMount(ctx, levelId, onWall, heightMm, rawAt) : null;
    const linkedWallMount = onLinkedWall ? resolveLinkedWallMount(ctx, levelId, onLinkedWall, heightMm, rawAt) : null;
    const carrierId = spec.onPart ?? spec.onPointComponent;
    const partMount = carrierId !== undefined ? resolvePartMount(ctx, levelId, carrierId, rawAt, heightMm, spec.rotationDeg, spec.onPart !== undefined ? "part" : "point_component") : null;
    const position = wallMount ? wallMount.position : linkedWallMount ? linkedWallMount.position : partMount ? partMount.position : rawAt;
    if (!position) throw new ScriptRunError("equipment.place needs `at` unless `onPart` or `onPointComponent` supplies the origin or `onWall` specifies a wall and station.");
    // The working model when the script has one (it sees types outside the script's reads), else the slice.
    const known = onWorkingIfAny(ctx, (model) => model.elements[spec.type] !== undefined) ?? ctx.model.find(spec.type) !== undefined;
    const libraryDefinition = known ? undefined : (builtinPartType(spec.type)?.definition ?? ctx.model.libraryPart(spec.type));
    if (!known && libraryDefinition) noteSupersededType(ctx, spec.type);
    if (spec.values) {
      const definition = libraryDefinition ?? onWorkingIfAny(ctx, (model) => model.elements[spec.type]) ?? ctx.model.find(spec.type);
      const def = definition && "kind" in definition ? (definition.kind === "part_type" ? definition.definition : undefined) : definition;
      const why = def ? placeValueRefusal(def, spec.type, spec.values) : null;
      if (why) throw new ScriptRunError(why);
    }
    let host: PartHost | undefined = wallMount?.host ?? linkedWallMount?.host ?? partMount?.host;
    if (spec.onSlab) host = { kind: "slab", elementId: spec.onSlab };
    if (spec.onBeam !== undefined) {
      assertKnownOptions(spec.onBeam, BEAM_MOUNT_OPTIONS, "equipment.place onBeam");
      const { beam, station, followXY } = spec.onBeam;
      if (ctx.model.find(beam)?.kind !== "beam") throw new ScriptRunError('onBeam needs a beam ID. Include "beam" in reads.kinds.');
      if (followXY !== undefined && typeof followXY !== "boolean") throw new ScriptRunError("Set followXY to true or false.");
      host = { kind: "element", elementId: beam, stationMm: mm(station, "Beam station"), ...(followXY ? { followXY } : {}) };
    }
    const rotationDeg = wallMount ? wallMount.rotationDeg : linkedWallMount ? linkedWallMount.rotationDeg : partMount ? partMount.rotationDeg : spec.rotationDeg;
    const command: PlacePart = {
      type: "place_part",
      partId: spec.id ?? ctx.id("part"),
      typeId: spec.type,
      ...(spec.definition !== undefined ? { partType: spec.definition } : libraryDefinition ? { partType: libraryDefinition } : {}),
      levelId,
      position,
      ...(spec.height && !partMount ? { offsetMm: heightMm } : {}),
      ...(rotationDeg !== undefined ? { rotationDeg } : {}),
      ...(spec.mark ? { mark: spec.mark } : {}),
      ...(spec.mount ? { mount: spec.mount } : {}),
      ...(spec.values ? { values: spec.values } : {}),
      ...(host ? { host } : {}),
      ...(spec.discipline !== undefined ? { discipline: spec.discipline } : {}),
      ...(spec.zone ? { zone: spec.zone } : {}),
    };
    ctx.edit(command);
    const partId = command.partId;
    // A roof's top is above its level by its thickness, base offset and pitch, so a part on one is seated even with no
    // curb. A slab keeps what it always did: no curb leaves the part at `height`.
    const onRoof = host?.kind === "slab" && !spec.height && onWorkingIfAny(ctx, (model) => {
      const surface = model.elements[host.elementId];
      return surface?.kind !== "slab" && standsOnRow(surface) !== null;
    });
    if (host?.kind === "slab" && (spec.curb !== undefined || onRoof)) {
      // Seated by the same command the editor uses, so a part over an opening with nothing under it is refused.
      ctx.edit({ type: "set_part_host", ids: [partId], host, ...(spec.curb !== undefined ? { curbMm: mm(spec.curb, "Curb height") } : {}) });
    }
    return { id: partId, connector: (connectorId) => ({ kind: "part", partId, connectorId }), command };
  },

  /**
   * Stands placed parts on a slab or roof (`onSlab`), or takes them off it (`null`), with an optional curb or
   * stand height (`curb`; `null` removes it, absent keeps it). Each part is seated at the slab's or roof's top
   * where its origin is, plus its curb (`set_part_host`), keeps its id, mark, connections and connected runs, and
   * is refused off a roof's edge or over an opening with nothing under it. Run it again after changing the
   * roof's or slab's height. It states how high a part stands, not what holds it up.
   */
  setHost(ctx: ScriptContext, spec: SetPartHostSpec): void {
    assertKnownOptions(spec, SET_HOST_OPTIONS, "equipment.setHost");
    const ids = placedPartIds(spec.parts);
    if (ids.length === 0) throw new ScriptRunError("equipment.setHost needs at least one part.");
    if (spec.onSlab === null && spec.curb !== undefined && spec.curb !== null) throw new ScriptRunError("equipment.setHost: a curb needs a slab or roof to stand on; pass `onSlab` or drop `curb`.");
    ctx.edit({
      type: "set_part_host",
      ids,
      host: spec.onSlab === null ? null : { kind: "slab", elementId: spec.onSlab },
      ...(spec.curb === undefined ? {} : { curbMm: spec.curb === null ? null : mm(spec.curb, "Curb height") }),
    });
  },

  /**
   * Points placed parts at another part type. Each part stays where it is,
   * with its mark and its connections. The new type supplies the geometry,
   * the parameters and, for electrical equipment, the single-line symbol.
   */
  changeType(ctx: ScriptContext, spec: { readonly parts: string | readonly string[]; readonly type: string }): void {
    const ids = typeof spec.parts === "string" ? [spec.parts] : [...spec.parts];
    if (ids.length === 0) throw new ScriptRunError("equipment.changeType needs at least one part.");
    const command: SetPartType = { type: "set_part_type", partIds: ids, ...partTypeRef(ctx, spec.type, "equipment.changeType") };
    ctx.edit(command);
  },

  /**
   * Gives placed parts a class, or clears it with null (`set_element_class`):
   * the parts named, and every part placed so far of a part type named with
   * `type`. The class is each part's own, so a part placed later is classed
   * again. A class of the structure discipline (`"struct.framing_part"`, the
   * Structural add-on's, for a frame column, base plate, brace rod or purlin
   * drawn as a part) makes the part building structure everywhere at once: it
   * draws under Structure, lists under that class, and `checks.clashes` reads
   * it as an obstacle like a column or beam (a duct through it is still a hard
   * clash; standing in a wall or bolting to the next frame piece is not; running out
   * through a roof or an exterior wall is).
   * Roof trim, a skylight or a hatch drawn as a part takes the Architecture
   * add-on's `"arch.roof_part"`: a plan cut below it leaves it out with the roof.
   * Include "part" and "part_type" in reads.kinds to class every part of a type.
   * Returns the ids of the parts it classed.
   */
  setClass(ctx: ScriptContext, spec: SetPartClassSpec): readonly string[] {
    assertKnownOptions(spec, SET_PART_CLASS_OPTIONS, "equipment.setClass");
    if (spec.classId !== null && typeof spec.classId !== "string") throw new ScriptRunError('equipment.setClass needs `classId`: a class id such as "struct.framing_part", or null to clear the class.');
    const named = spec.parts === undefined ? [] : placedPartIds(spec.parts);
    if (named.length === 0 && spec.type === undefined) throw new ScriptRunError("equipment.setClass needs `parts` (placed part ids) or `type` (a part type whose placed parts take the class).");
    const ids = new Set(named);
    onWorking(ctx, "equipment.setClass", (model) => {
      for (const id of ids) {
        const el = model.elements[id];
        if (el?.kind !== "part") {
          throw new ScriptRunError(`equipment.setClass: "${id}" ${el ? `is a ${el.kind.replace(/_/g, " ")}, not a placed part. Class another kind of element with ctx.edit({ type: "set_element_class", elementIds, classId })` : "isn't in the model"}.`);
        }
      }
      if (spec.type === undefined) return;
      const slice = sliceOf(ctx);
      if (slice && !sliceHoldsAll(slice, "part")) {
        throw new ScriptReadError('To class every part of a type, include "part" in reads.kinds or set reads.all to true. To class only selected parts, pass their IDs in parts.');
      }
      if (slice && !model.elements[spec.type] && !sliceHoldsAll(slice, "part_type")) {
        throw new ScriptReadError('The part type is outside this read or missing. Include "part_type" in reads.kinds or its ID in reads.ids.');
      }
      if (model.elements[spec.type]?.kind !== "part_type") throw new ScriptRunError(`equipment.setClass: part type "${spec.type}" isn't in this model. Place a part of it first; the class is each placed part's own.`);
      let found = false;
      for (const el of elementsOfKind(model.elements, "part")) {
        if (el.typeId !== spec.type) continue;
        ids.add(el.id);
        found = true;
      }
      if (!found) throw new ScriptRunError(`equipment.setClass: no part of type "${spec.type}" is placed yet. Place them first; the class is each placed part's own.`);
    });
    const all = [...ids];
    for (const chunk of chunkElementIds(all)) ctx.edit({ type: "set_element_class", elementIds: chunk, classId: spec.classId });
    return all;
  },

  /**
   * Says which trade placed parts belong to (`set_part_discipline`), so a view of that trade prints them in full
   * and others leave them grey: a booster made as mechanical equipment, put on its plumbing sheet. Each part keeps
   * its id, place, values and connections, and its type and every other part of that category stay as they are.
   * Refused: a discipline the model doesn't know, or one that what the part connects to rules out (a pump with
   * water ports as fire protection). `null` goes back to the category's own. To change one view only, leave the
   * part alone and give the view `categoryOverrides: { <category>: { halftone: false } }`.
   */
  setDiscipline(ctx: ScriptContext, spec: SetPartDisciplineSpec): readonly string[] {
    assertKnownOptions(spec, SET_PART_DISCIPLINE_OPTIONS, "equipment.setDiscipline");
    const ids = [...new Set(placedPartIds(spec.parts))];
    if (ids.length === 0) throw new ScriptRunError("equipment.setDiscipline needs at least one part.");
    if (spec.discipline !== null && typeof spec.discipline !== "string") throw new ScriptRunError('equipment.setDiscipline needs `discipline`: "plumbing", "mechanical" or another the model knows, or null for the category\'s own.');
    for (const chunk of chunkElementIds(ids)) ctx.edit({ type: "set_part_discipline", elementIds: chunk, discipline: spec.discipline });
    return ids;
  },

  /**
   * Moves placed parts to another level (`set_part_level`). Each keeps its id,
   * type, mark, values, plan position, rotation, its service links and the
   * runs joined to it. `keep: "offset"` (default) keeps its height above the
   * level, so it goes up or down with the level change, and a plumb riser
   * joined to it stretches or shrinks to follow; `keep: "elevation"` keeps
   * where it is in the building and works out its height above the new level.
   * `onSlab` names the slab or roof it stands on at the new level (null: none);
   * left out, its host is kept, and a part that stood on it is refused
   * if it wouldn't still stand on it. A level run or fitting joined to it that
   * would have to move with it (and stay on the old level) is refused, naming
   * the connector and the run. One edit, one undo step.
   */
  changeLevel(ctx: ScriptContext, spec: ChangeLevelSpec): ChangedLevel {
    assertKnownOptions(spec, CHANGE_LEVEL_OPTIONS, "equipment.changeLevel");
    const ids = placedPartIds(spec.parts);
    if (ids.length === 0) throw new ScriptRunError("equipment.changeLevel needs at least one part.");
    if (spec.keep !== undefined && spec.keep !== "offset" && spec.keep !== "elevation") {
      throw new ScriptRunError(`equipment.changeLevel keep is "offset" (its height above the level, the default) or "elevation" (where it is in the building), not "${String(spec.keep)}".`);
    }
    const levelId = levelOf(ctx, spec.level);
    const keep = spec.keep ?? "offset";
    // Where each one ends up, read before the edit (a recorder with no model behind it reports none).
    const parts = onWorkingIfAny(ctx, (m) => {
      const to = m.elements[levelId];
      if (to?.kind !== "level") return [];
      return ids.flatMap((id) => {
        const el = m.elements[id];
        if (el?.kind !== "part") throw new ScriptRunError(`equipment.changeLevel: "${id}" ${el ? `is a ${el.kind.replace(/_/g, " ")}, not a placed part` : `wasn't found. Read the parts to move (reads.kinds: ["part"]) or check the id`}.`);
        const from = m.elements[el.levelId];
        if (from?.kind !== "level") throw new ScriptRunError(`equipment.changeLevel: read the source level of "${id}" with reads.levels: true.`);
        const { offsetMm, elevationMm } = positionOnNewLevel(from, to, el.offsetMm, keep);
        return [{ id, fromLevelId: el.levelId as string, offsetMm, elevationMm }];
      });
    }) ?? [];
    ctx.edit({
      type: "set_part_level",
      ids,
      levelId,
      ...(spec.keep !== undefined ? { keep: spec.keep } : {}),
      ...(spec.onSlab !== undefined ? { host: spec.onSlab === null ? null : { kind: "slab" as const, elementId: spec.onSlab } } : {}),
    });
    return { levelId, keep, parts };
  },

  /**
   * Re-hosts one or more existing placed parts flush onto a wall finish face
   * (`wall_face` host) via `set_part_host`, moving and orienting each part onto
   * the finish face so wall-anchored symbols clear the wall thickness and follow
   * future wall edits. Pass `"nearest"` to snap each part to its closest wall.
   */
  hostOnWall(
    ctx: ScriptContext,
    partIds: string | readonly string[],
    onWall: WallMountSpec | "nearest" = "nearest",
    opts: { readonly maxDistance?: Measure } = {},
  ): readonly { readonly partId: string; readonly wallId: string; readonly side: WallFaceSide; readonly stationMm: number }[] {
    assertKnownOptions(opts, HOST_ON_WALL_OPTIONS, "equipment.hostOnWall");
    checkWallMount(onWall);
    const ids = typeof partIds === "string" ? [partIds] : [...partIds];
    const maxDistMm = opts.maxDistance ? mm(opts.maxDistance, "Max snap distance") : 1500;
    const mounted: { readonly partId: string; readonly wallId: string; readonly side: WallFaceSide; readonly stationMm: number }[] = [];
    for (const partId of ids) {
      const part = onWorking(ctx, "equipment.hostOnWall", (model) => {
        const el = model.elements[partId];
        if (el?.kind !== "part") throw new ScriptRunError(`Part "${partId}" wasn't found in the model.`);
        return el;
      });
      const resolved = resolveWallMount(ctx, part.levelId, onWall, part.offsetMm, part.position, maxDistMm);
      ctx.edit({ type: "set_part_host", ids: [partId], host: resolved.host, seat: true });
      mounted.push({ partId, wallId: resolved.host.elementId, side: resolved.host.side, stationMm: resolved.host.stationMm });
    }
    return mounted;
  },

  /**
   * Say which one element parts are cast into: a reinforcing cage in its pier, an embedded plate in its wall. Clash
   * checks then leave out the overlap with that element, for as long as the part stands inside it. What comes out of it
   * is `cast-in-host`, and every other clash of the part stays. Nothing moves. Null takes the statement off.
   *
   * A sleeve, hollow right through, has to come out at both faces of its wall or slab instead. What is wholly in its
   * bore there, a pipe or a damper, meets no wall and is listed as a penetration to seal.
   */
  castIn(ctx: ScriptContext, partIds: string | readonly string[], host: string | null): void {
    ctx.edit({ type: "set_cast_in", partIds: typeof partIds === "string" ? [partIds] : [...partIds], hostId: host });
  },

  /**
   * Seat existing parts on the closest IFC face in one named link instance.
   * Resolve the batch first so a missed target never hosts an earlier part.
   */
  hostOnLinkedWall(
    ctx: ScriptContext,
    partIds: string | readonly string[],
    opts: LinkedMountOptions,
  ) {
    assertKnownOptions(opts, LINKED_MOUNT_OPTIONS, "equipment.hostOnLinkedWall");
    const ids = typeof partIds === "string" ? [partIds] : partIds;
    if (!ids.length || new Set(ids).size !== ids.length) throw new ScriptRunError("Supply one or more distinct part IDs.");
    if (!opts.linkedModelId?.trim() || (opts.globalId !== undefined && !opts.globalId.trim())) {
      throw new ScriptRunError("Choose a linkedModelId and, optionally, a wall globalId from ctx.model.linkedWalls().");
    }
    const maxDistanceMm = opts.maxDistance === undefined ? 1500 : mm(opts.maxDistance, "Max snap distance");
    if (!Number.isFinite(maxDistanceMm) || maxDistanceMm < 0) throw new ScriptRunError("Max snap distance must be finite and non-negative.");
    const preferred = opts.toward && planMm(opts.toward, "Room side");
    const perLevel = new Map<string, readonly LinkedWallSegment[]>();
    const seats = ids.map(partId => {
      const part = ctx.model.find(partId);
      if (part?.kind !== "part") throw new ScriptRunError(`Read placed part "${partId}" with reads.kinds including "part".`);
      const level = ctx.model.find(part.levelId);
      if (level?.kind !== "level") throw new ScriptRunError(`Read the level of "${partId}" with reads.levels: true.`);
      let walls = perLevel.get(level.id);
      if (!walls) {
        walls = ctx.model.linkedWalls({ levelId: level.id, modelId: opts.linkedModelId }).filter(w =>
          w.linkedModelId === opts.linkedModelId && (opts.globalId === undefined || w.globalId === opts.globalId));
        perLevel.set(level.id, walls);
      }
      const z = level.elevationMm + part.offsetMm;
      const snap = snapToLinkedWallFace(part.position, walls.filter(w => w.baseMm <= z && z < w.topMm),
        { maxDistanceMm, ...(preferred ? { preferRoomSidePoint: preferred } : {}) });
      if (!snap) throw new ScriptRunError(`No linked wall face in "${opts.linkedModelId}" within ${lengthText(maxDistanceMm, onWorkingIfAny(ctx, unitSystemOf))} of "${partId}" at its mounting height. Check the link instance, wall and room side.`);
      const previous = part.host?.kind === "linked_wall_face" ? part.host : undefined;
      const host = linkedMount(snap.host, opts.frontAxis ?? previous?.frontAxis, previous?.faceOffsetMm);
      return { partId, host, distanceMm: snap.distanceMm };
    });
    return seats.map(({ partId, host, distanceMm }) => {
      ctx.edit({ type: "set_part_host", ids: [partId], host, seat: true });
      const { linkedModelId, globalId, side, stationMm } = host;
      return { partId, linkedModelId, globalId, side, stationMm, distanceMm };
    });
  },

  /**
   * Binds switching / lighting control devices (switches, 3-way/4-way pairs, 0-10V dimmers,
   * occupancy or daylight sensors) to the fixtures or controlled receptacles they govern under
   * one switch-leg designation (`"a"`, `"b"`, …) and control wiring protocol.
   */
  controlZone(
    ctx: ScriptContext,
    spec: {
      /** Switch-leg designation letter (`"a"`, `"b"`, `"c"`…). */
      readonly leg: string;
      /** One or more switches, dimmers, occupancy sensors or daylight sensors (multiple switches form 3-way/4-way travelers). */
      readonly controllers: readonly (string | PlacedPart)[];
      /** Fixtures or controlled receptacles governed by this control zone. */
      readonly loads: readonly (string | PlacedPart)[];
      /** Wiring protocol: `"line_voltage"` (default dashed switch leg), `"0-10v"` / `"dali"` / `"low_voltage"` (dash-dot control wiring), or `"wireless"`. */
      readonly protocol?: "line_voltage" | "0-10v" | "dali" | "low_voltage" | "wireless";
      /** A shared signal for low-voltage devices on separate power circuits. Empty clears the assignment. */
      readonly signal?: string;
      /** Optional emergency lighting mode (`"none"`, `"unswitched"`, or `"switched"` for UL 924 shunt/relay) applied to loads in this zone. */
      readonly emergencyMode?: "none" | "unswitched" | "switched";
    },
  ): void {
    assertKnownOptions(spec, CONTROL_ZONE_OPTIONS, "equipment.controlZone");
    const leg = spec.leg.trim().toLowerCase();
    if (!leg) throw new ScriptRunError("equipment.controlZone needs a non-empty switch-leg designation (e.g. \"a\").");
    if (spec.controllers.length === 0 && spec.loads.length === 0) {
      throw new ScriptRunError("equipment.controlZone needs at least one controller or load.");
    }
    const canWritePackValues = hasSliceFeature(ctx, ELEMENT_TYPES_FEATURE) && hasSliceFeature(ctx, PARTS_PACK_VALUES_FEATURE);
    const signal = spec.signal?.trim();
    if (signal !== undefined && !canWritePackValues) {
      throw new ScriptRunError("equipment.controlZone requires a host with part pack values to set a shared signal.");
    }
    if (signal && spec.protocol !== "0-10v" && spec.protocol !== "dali" && spec.protocol !== "low_voltage") {
      throw new ScriptRunError("equipment.controlZone requires 0-10v, dali or low_voltage for a shared signal.");
    }
    const idOf = (x: string | PlacedPart) => (typeof x === "string" ? x : x.id);
    const PACK_CONTROL_KEYS: Readonly<Record<string, string>> = {
      switch_leg: "electrical.switch_leg",
      control_type: "electrical.control_type",
      emergency_mode: "electrical.control_emergency_mode",
    };
    // A script can catch a refusal. Validate the whole zone before staging
    // the first change so a later override cannot leave an earlier switch reassigned.
    const edits: Command[] = [];
    const planControlValues = (partId: string, candidate: Record<string, string | number | boolean>): void => {
      const split = onWorkingIfAny(ctx, (m) => {
        const part = m.elements[partId];
        if (!part) throw new ScriptRunError(`equipment.controlZone: element "${partId}" was not found. Make sure "part" is in reads.kinds.`);
        if (part.kind !== "part") throw new ScriptRunError(`equipment.controlZone: "${partId}" is a ${part.kind}, not a placed part.`);
        const pt = m.elements[part.typeId];
        if (pt?.kind !== "part_type") return { instance: candidate, pack: {} as Record<string, string | number | boolean> };
        const allowed = new Set(pt.definition.instanceParams.map((p) => p.name));
        const instance: Record<string, string | number | boolean> = {};
        const pack: Record<string, string | number | boolean> = {};
        for (const [k, v] of Object.entries(candidate)) {
          const familyKey = allowed.has(k);
          if (familyKey) instance[k] = v;
          // Plan and schedule readers prefer a saved pack override. Keep an
          // existing override in sync without creating one on every family.
          const packKey = PACK_CONTROL_KEYS[k];
          if (!packKey) continue;
          const changesOverride = part.values[packKey] !== undefined && part.values[packKey] !== v;
          if (changesOverride && !canWritePackValues) {
            throw new ScriptRunError(`equipment.controlZone cannot update the saved control override on "${partId}". Reconnect to a server that supports part pack values.`);
          }
          if (!familyKey || changesOverride) pack[packKey] = v;
        }
        return { instance, pack };
      }) ?? { instance: candidate, pack: {} as Record<string, string | number | boolean> };
      if (Object.keys(split.instance).length === 0 && Object.keys(split.pack).length === 0) {
        throw new ScriptRunError(`equipment.controlZone could not write control parameters to "${partId}".`);
      }
      if (Object.keys(split.instance).length > 0) edits.push({ type: "set_parameters", id: partId, scope: "instance", values: split.instance });
      if (signal !== undefined) split.pack["electrical.control_signal"] = signal;
      const needsPackForSwitchLeg = split.instance.switch_leg === undefined && split.pack["electrical.switch_leg"] !== undefined;
      if (Object.keys(split.pack).length > 0 && (canWritePackValues || needsPackForSwitchLeg)) {
        edits.push({ type: "set_element_values", elementIds: [partId], values: split.pack });
      }
    };
    // Check all supplies before staging any controller or load edits. The slice
    // may contain a branch link without its source, even if the load is present.
    const loads = spec.loads.map((l) => {
      const id = idOf(l);
      const packState = spec.emergencyMode === undefined ? null : onWorkingIfAny(ctx, (m) => {
        const part = m.elements[id];
        if (part?.kind !== "part") return null;
        const hasPackKeys =
          Object.prototype.hasOwnProperty.call(part.values, "electrical.emergency_mode") ||
          Object.prototype.hasOwnProperty.call(part.values, "electrical.egress_fixture");
        if (!hasPackKeys) return null;
        if (spec.emergencyMode === "none") return { mode: "none" };
        const pt = m.elements[part.typeId];
        const mode = emergencyModeOnEnable(m.elements, part, pt?.kind === "part_type" ? pt.definition : null, (missingId) => {
          throw new ScriptReadError(`equipment.controlZone needs the power supply for "${id}". Add "${missingId}" to reads.ids and run the script again.`);
        });
        return { mode };
      });
      return { id, packState };
    });
    for (const c of spec.controllers) {
      const id = idOf(c);
      planControlValues(id, { switch_leg: leg, ...(spec.protocol ? { control_type: spec.protocol } : {}) });
    }
    for (const { id, packState } of loads) {
      planControlValues(id, {
        switch_leg: leg,
        ...(spec.protocol ? { control_type: spec.protocol } : {}),
        ...(spec.emergencyMode !== undefined ? { emergency: spec.emergencyMode !== "none", emergency_mode: spec.emergencyMode } : {}),
      });
      if (packState) {
        edits.push({
          type: "set_element_values",
          elementIds: [id],
          values: {
            "electrical.emergency_mode": packState.mode,
            "electrical.egress_fixture": spec.emergencyMode !== "none",
          },
        });
      }
    }
    for (const command of edits) ctx.edit(command);
  },
};
