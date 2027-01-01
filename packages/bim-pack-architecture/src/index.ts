/**
 * `@permitzip/bim-pack-architecture`: the Architecture add-on (namespace
 * `architecture`, first-party). Grids, walls, doors, windows, openings,
 * floors, ceilings, roofs, columns and stairs with their types, built only
 * through the add-on contract; the kernel imports nothing from it.
 */
export { checkGutterCoverage, type GutterCoverage, type GutterCoverageSpec } from "./gutter-coverage";
export { checkOpenSpaceBoundaries, type OpenSpaceBoundariesSpec, type OpenSpaceBoundary, type OpenSpaceBoundariesResult } from "./open-space-boundaries";
export { sprinkleredDecision, sprinkleredEvidence, type SprinklerEvidenceState, type SprinkleredReport, type SprinkleredSpec } from "./sprinklered";
export { evaluateExitWidth, type ExitMeasurement, type ExitWidthSpec, type ExitWidthRow, type ExitWidthReport } from "./exit-width";
export { checkInsulationPenetration, checkInsulationFit, type InsulationPenetrationSpec, type InsulationPenetrationResult, type InsulationFitSpec, type InsulationFitResult } from "./insulation";
export {
  checkStairArrival,
  checkStairContinuity,
  checkStairEnd,
  type StairArrivalResult,
  type StairContinuityOptions,
  type StairContinuityResult,
  type StairEnd,
  type StairEndCause,
  type StairEndOptions,
  type StairEndResult,
  type StairEndStatus,
} from "./stair-arrival";
export { STAIR_ARRIVAL_RULE } from "./stair-arrival-rule";
export { planEaveDrain, type EaveDrainSpec, type EaveDrainResult } from "./eave-drain";
export { INSULATION_THICKNESS, RAFTER_INSULATION_KIND } from "./rafter-insulation";
export {
  detectRafterInsulationBays,
  type DetectRafterInsulationBaysInput,
  type DetectedRafterBay,
  type ExcludedRafterNote,
  type RafterBayBoundary,
  type RafterBayBoundarySource,
  type RafterBayPlacementInput,
  type RafterBayPlanPoint,
  type RafterBayReviewCode,
  type RafterBayReviewReason,
  type RafterBayStatus,
  type RafterInsulationBaysPreview,
} from "./rafter-insulation-bays";
export { DOOR_CLEARANCE_RULE, DOOR_CLEARANCE_RULES, DOOR_LANDING_SIDE_RULE, EXTERIOR_DOOR_LANDING_RULE, DOOR_LANDING_BASES, doorLandingOf, recordedLandingBasis, type DoorLandingBasis } from "./door-clearance-rule";
export { DOOR_OPEN_OBSTACLE } from "./door-open-obstacles";
export { CONSTRUCTABILITY_SHEET, CONSTRUCTABILITY_SHEET_ID, constructabilitySheetSpec } from "./constructability-sheet";
export { TRIM_STOCK_SHEET, TRIM_STOCK_SHEET_ID, trimStockSheetSpec } from "./trim-stock-sheet";
export { CURTAIN_WALL_PANELS_SHEET, CURTAIN_WALL_PANELS_SHEET_ID, curtainWallPanelSheetSpec } from "./curtain-wall-panel-sheet";
export { curtainWallPanels, type CurtainWallBars, type CurtainWallPanel, type CurtainWallPanels, type CurtainWallPanelSize, type CurtainWallPanelsProblem } from "./curtain-wall-panels";
export { GROUPED_FINDINGS_SHEET, GROUPED_FINDINGS_SHEET_ID, groupedFindingsSheetSpec } from "./grouped-findings-sheet";
export { BCF_CLASH_TOPICS_SHEET, BCF_CLASH_TOPICS_SHEET_ID, bcfClashTopicsSheetSpec } from "./bcf-clash-topics-sheet";
export { CATALOG_MATCH_SHEET, CATALOG_MATCH_SHEET_ID, catalogMatchSheetSpec } from "./catalog-match-sheet";
export { LAYER_PACKAGES_SHEET, LAYER_PACKAGES_SHEET_ID, layerPackagesSheetSpec } from "./layer-packages-sheet";
export { OPTION_VS_BASE_SHEET, OPTION_VS_BASE_SHEET_ID, OPTION_VS_BASE_KEYS, optionVsBaseSheetOptions, optionVsBaseSheetSpec, type OptionVsBaseOption } from "./option-vs-base-sheet";
export { RATING_SWAP_SHEET, RATING_SWAP_SHEET_ID, ratingSwapSheetSpec } from "./rating-swap-sheet";
export { OPENING_RATING_RULE, openingRatingRule, openingRatingShortfalls } from "./opening-rating-rule";
export { DOOR_HANDOVER_NOT_CHECKED, DOOR_HANDOVER_SHEET, DOOR_HANDOVER_SHEET_ID, doorHandoverReview, doorHandoverSheetSpec, type DoorHandoverRead, type DoorHandoverWall } from "./door-handover";
export { TILE_LAYOUT_SHEET, TILE_LAYOUT_SHEET_ID, tileLayoutSheetSpec } from "./tile-layout-sheet";
export * from "./countertop";
export * from "./countertop-sheet";
export {
  BUILDING_CODE_CHECKS, CODE_EDITION, GARAGE_CLEAR_HEIGHT_RULE, GARAGE_OPENNESS_RULE, GARAGE_VEHICLE_BARRIER_RULE, GUARD_HEIGHT_RULE,
  NO_SECTION, STAIR_BLOCKED_RULE, STAIR_FLIGHT_RISE_RULE, STAIR_HEADROOM_RULE, STAIR_LANDING_RULE, STAIR_RISER_TREAD_RULE, STAIR_WIDTH_RULE, isVehicleSlab, scanEdge, scanEdgeStations, tierOpenness, vehicleDeckGroups,
  type BuildingCodeCheck, type CodeCheckItem, type CodeMarker, type CodeParams, type CodeStatus, type EdgeScan, type EdgeSpec, type EdgeStation, type TierOpenness,
} from "./building-code";
export { LAYER_THICKNESS_RULE, layerThicknessRule } from "./layer-thickness-rule";
export { fallHazards, FALL_HAZARD_NOTE, SLAB_PART_NOT_WALKED, type FallHazardEdge, type FallHazardNearby, type FallHazardOpening, type FallHazardOpenWhile, type FallHazardReport, type FallHazardSpec, type FallHazardStage, type FallHazardStageInfo, type FallHazardStageSnapshot, type FallHazardSurface, type FallHazardTiming } from "./fall-hazards";
export { FALL_HAZARD_RULE, fallHazardRule } from "./fall-hazard-rule";
export { fallHazardPlanSheetCommands, levelsWithWalkableSurfaces, type FallHazardPlanSheetBuild, type FallHazardPlanSheetOptions, type FallHazardSheetTitleBlock } from "./fall-hazard-sheet";
export { SIMILAR_SPACES_FORM, SIMILAR_SPACES_FORM_WEIGHTS } from "./similar-spaces-form";
export { roomConstraints, roomConstraintName, type RoomConstraints, type RoomConstraintsQuery, type RoomDoor, type RoomDoorLeaf, type RoomKeepOut, type RoomObstruction, type RoomWindow } from "./room-constraints";
export { checkRoomLayout, type LayoutClash, type LayoutClashKind, type LayoutPiece, type LayoutPieceCheck, type LayoutStatus, type RoomLayoutCheck, type RoomLayoutQuery } from "./room-layout";
export { proposeRoomLayout, type LayoutItem, type LayoutItemSearch, type LayoutProposal, type LayoutProposalQuery, type ProposedPiece } from "./room-layout-propose";
export { ROOM_LAYOUT_SHEET, ROOM_LAYOUT_SHEET_ID } from "./room-layout-sheet";
export { furnitureList, type FurnitureList, type FurnitureListLine, type FurnitureListOptions, type FurnitureProblem, type FurnitureProblemKind, type FurnitureRow } from "./furniture-list";
export * from "./ffe-schedule";
export * from "./ffe-finish-legend";
export { FURNITURE_LIST_SHEET, FURNITURE_LIST_SHEET_ID, parseFurnitureLines } from "./furniture-list-sheet";
export { type SunContext, type SunContextOptions, type SunCounted, type SunNotAssessed, type SunShadeBody } from "./sun-context";
export { SUN_HOURS_NOT_COUNTED, sunHours, type SunHours, type SunHoursOptions, type SunPlace, type SunPlaceSpec } from "./sun-hours";
export { SUN_HOURS_SHEET, SUN_HOURS_SHEET_ID, parseSunPoints, treeContext } from "./sun-hours-sheet";
export { ROOM_CONSTRAINTS_FORM, ROOM_CONSTRAINTS_FORM_KIND } from "./room-constraints-form";
export { DESIGN_METRICS_FORM } from "./design-metrics-form";
export { METRICS_PACKAGE_FORM, STARTER_METRIC_SET } from "./metrics-package-form";
export { BUILDING_CODE_RULES, BUILDING_CODE_UNVERIFIED_RULE, reviewBuildingCode, type BuildingCodeReviewOptions } from "./building-code-rules";
export { lintScene, modelScene, spansAt, type CodeScene, type CodeSolid } from "./building-code-geometry";
export { ARCHITECTURE_PACK, ARCHITECTURE_CONTRIBUTIONS, ARCHITECTURE_KIND_ROWS } from "./pack";
export {
  STARTER_ASSUMED_VALUES_RULE, STARTER_FIELDS, STARTER_FIELD_NAMES, STARTER_ID_PATTERN, STARTER_RULE_SOURCES, STARTER_SAME_WITHIN_MM, STARTER_TRACE_FORM, STARTER_TRACE_KEY, STARTER_TRACE_VERSION,
  checkUnconfirmedStarterValues, encodeStarterStamp, extendStarterStamp, readStarterStamp, readStarterTrace, starterAssumedValuesRule, starterRuleProblems, starterValueBasis, starterValueText,
  type StarterField, type StarterRule, type StarterRuleSource, type StarterStamp, type StarterStampField, type StarterTraceEntry, type StarterTraceRead, type StarterTraceRow, type StarterTraceStatus, type StarterValueKind,
  type UnconfirmedStarterValue, type UnconfirmedStarterValuesOptions, type UnconfirmedStarterValuesReport,
} from "./building-starters";
export {
  ARCHITECTURE_LINKED_PLAN_DISPLAY,
  DEFAULT_DOOR_OPERATION_SYMBOL_MAP,
  DEFAULT_LINKED_DOOR_SYMBOL_CONFIG,
  createArchitectureDoorDisplayRow,
  synthesizeLinkedDoorPlanSymbol,
  type LinkedDoorPlanSymbolConfig,
  type LinkedDoorSymbolKind,
} from "./linked-plan-display";
export { ARCHITECTURE_CLASSES, ROOF_PART_CLASS_ID } from "./classes";
export { isCurtainWall } from "./curtain-wall";
export { doorLeafSizeProblem, doorLeafSizes, hasLeafSizes, LEAF_SIZE_KEYS, leafDoorOf, leafSizeProblem, type LeafSize } from "./leaf-sizes";
export { mullionValues, type MullionSettings } from "./mullions";
export { encodeGlazingDividers, leafSizes, readGlazingDividers, type GlazingDividers, type LeafDoor, type LeafSizes } from "./glazing-dividers";
export { ARCHITECTURE_PARAMETER_SET, BOTTOM_RAIL_KEY, GLAZED_LEAF_KEY, GLAZING_DIVIDERS_KEY, DOOR_HANDINGS, DOOR_HANDING_KEY, DOOR_OPERATIONS, DOOR_POCKET_KEY, DOOR_SWING_DIRECTIONS, DOOR_SWING_KEY, RAILING_STYLES, ROOM_BOUNDING_KEY, SMOKE_BARRIER_KEY, STILE_KEY, WINDOW_OPERATION_KEY, WINDOW_PARTITIONING, WINDOW_PARTITIONING_KEY } from "./parameters";
export { sectionalDoorCommands } from "./sectional-placement";
export { SECTIONAL_TRACK, newCasedOpeningValues } from "./opening-dimensions";
export { POCKET_OPERATIONS, ARCHITECTURE_PLAN_GRAPHICS, CASED_OPENING_PLAN_GRAPHICS, DOOR_PLAN_GRAPHICS, WINDOW_PLAN_GRAPHICS, DOOR_OPERATION_KEY, doorLeafSweeps, type DoorLeafSweep, flipDoorOperation, hasGlazedLeaf, isPocketDoor, resolveDoorHanding, resolveDoorOperation, resolveDoorSide } from "./graphics";
export { COMPONENT_FOOTPRINTS_KEY, COMPONENT_FOOTPRINT_PLAN_GRAPHICS, COMPONENT_FOOTPRINT_VIEW_ROW, changedComponentFootprints, componentFootprintsOf, type ComponentFootprints } from "./component-footprints";
export { assetCoverSpec } from "./asset-cover";
export { ROOF_KIND, STAIR_KIND, ROOF_KIND_ROW, STAIR_KIND_ROW, STAIR_TREAD_KEY, STAIR_TREAD_FROM_RUN_KEY, stairLandingDepth, MAX_RISER_MM, asRoof, asStair, stairGeometry, stairLayout, roofBlocks, roofHolesCommand, roofPlane, roofFacets, roofFaceAt, ROOF_SURFACE_FACE_ROW, type RoofRecord, type StairRecord, type StairForm, type StairTurn, type StairGeometry, type StairLayout, type StairFlightLayout, type StairLandingLayout, type RoofSlope, type RoofFacet } from "./kinds";
export { roofEdgeTakeoff, type RoofEdge, type RoofEdgeKind, type RoofEdgeSet, type RoofEdgeTakeoff, type RoofEdgeUnclassifiedReason, type RoofNotMeasuredReason } from "./roof-edges";
export { RAILING_KIND, RAILING_KIND_ROW, RAILING_STYLE_KEY, RAILING_HEIGHT_KEY, RAILING_POST_SPACING_KEY, RAILING_BALUSTER_SPACING_KEY, RAILING_HANDRAIL_KEY, RAILING_PATH_KEY, RAILING_PATH_MAX_POINTS, IBC_COMMERCIAL_GUARD_MM, IBC_RESIDENTIAL_GUARD_MM, IBC_MAX_OPENING_MM, DEFAULT_POST_SPACING_MM, DEFAULT_BALUSTER_SPACING_MM, asRailing, encodeRailingPath, parseRailingPath, railingPath, railingPathClosed, railingPathForDrawing, railingPlacementEnd, railingSpec, railingCompliance, railingClassParts, type RailingRecord, type RailingStyle, type RailingSpec, type RailingCompliance } from "./railing";
export { SWEEP_KIND, SWEEP_KIND_ROW, SWEEP_PATH_KEY, SWEEP_SECTION_KEY, SWEEP_SECTION_MAX_LENGTH, asSweep, encodeSweepPoints, parseSweepPoints, sweepBody, sweepClosed, sweepLengthMm, sweepPath, sweepSectionSize, TRIM_PROFILE_SHAPES, trimProfileSection, type SweepRecord, type TrimProfileShape } from "./sweep";
export { roofShapeZones, type RoofShape } from "./roof-shapes";
export { SLOPE_ZONE_KEY_PREFIX, MAX_SLOPE_ZONES, type RoofSlopeZone } from "./roof-zones";
export { CREATION_ONLY_VALUES, creationOnlyValueRefusal } from "./creation-only";
export { egressRoutes, type EgressDoor, type EgressDoorOpens, type EgressLeg, type EgressReport, type EgressRoute, type EgressRouteOptions, type EgressRouteSpec, type EgressStatus } from "./egress-routes";
export { EGRESS_ROUTE_SHEET, EGRESS_ROUTE_SHEET_ID, egressRouteSheetSpec, parseEgressRoutes } from "./egress-routes-sheet";
export { wetAreas, type WetArea, type WetAreaReport, type WetAreaSpec, type WetAreaStatus, type WetFloor, type WetReviewItem, type WetReviewKind, type WetWall, type WetWallReason } from "./wet-areas";
export { WET_AREA_SHEET, WET_AREA_SHEET_ID } from "./wet-areas-sheet";
export { type FirestopComparison, type FirestopLimit, type FirestopListing, type FirestopMatch } from "./firestop-listing";
export { ratedCrossings, type RatedCrossing, type RatedCrossingHost, type RatedCrossingOptions, type RatedCrossingReport, type RatedCrossingStatus, type RatedCrossingWay } from "./rated-crossings";
export { RATED_CROSSING_SHEET, RATED_CROSSING_SHEET_ID, ratedCrossingSheetSpec } from "./rated-crossings-sheet";
export { RATED_OPENINGS_SHEET, RATED_OPENINGS_SHEET_ID, ratedOpeningsSheetSpec } from "./rated-openings-sheet";
export { ratedOpenings, type RatedOpening, type RatedOpeningKind, type RatedOpenings, type RatedOpeningsProblem, type RatedOpeningsRow, type RatedOpeningsRule, type RatedWall } from "./rated-openings";
export { ROOM_FINISHES_SHEET, ROOM_FINISHES_SHEET_ID, roomFinishesSheetSpec } from "./finish-schedule-sheet";
export { roomFinishSchedule, type RoomCeilingFinish, type RoomFinish, type RoomFinishProblem, type RoomFinishProblemKind, type RoomFinishRow, type RoomFinishSchedule } from "./finish-schedule";
export { compartmentReport, type Compartment, type CompartmentBeyond, type CompartmentIssue, type CompartmentOpening, type CompartmentOptions, type CompartmentProblemKind, type CompartmentRating, type CompartmentReport, type CompartmentSide } from "./compartments";
export { COMPARTMENT_SHEET, COMPARTMENT_SHEET_ID, compartmentSheetSpec } from "./compartments-sheet";
export { assemblyFireEvidenceReport, assemblyFireInputProblem, ASSEMBLY_FIRE_MAX_EVIDENCE, ASSEMBLY_FIRE_MAX_PARTICIPANTS, ASSEMBLY_FIRE_MAX_ROWS, ASSEMBLY_FIRE_ROLES, type AssemblyFireEvidenceInput, type AssemblyFireEvidenceItem, type AssemblyFireEvidenceReport, type AssemblyFireEvidenceRow, type AssemblyFireParticipant, type AssemblyRole, type FirePerformance, type RecordedFirePerformance } from "./assembly-fire-evidence";
export {
  roofInterfaceInputProblem,
  roofInterfaceReport,
  ROOF_INTERFACE_MAX_INSTALLATIONS,
  ROOF_INTERFACE_MAX_OUTLINE_POINTS,
  ROOF_INTERFACE_MAX_RESERVATIONS,
  type RoofInterfaceCurbInput,
  type RoofInterfaceElectricalConnectorReceipt,
  type RoofInterfaceInput,
  type RoofInterfaceInstallationInput,
  type RoofInterfaceInstallationReceipt,
  type RoofInterfaceModeledEquipment,
  type RoofInterfacePlanPoint,
  type RoofInterfacePowerBasisInput,
  type RoofInterfaceQuantityInput,
  type RoofInterfaceReport,
  type RoofInterfaceReservationInput,
  type RoofInterfaceReservationReceipt,
  type RoofInterfaceRoofReceipt,
  type RoofInterfaceSummary,
  type RoofInterfaceSuppliedQuantity,
  type RoofInterfaceUntypedWeightParam,
  type RoofReservationKind,
} from "./roof-interface";
export { ARCHITECTURE_RATINGS, FIRE_RESISTANCE_RATING, SMOKE_BARRIER_RATING, ACOUSTIC_RATING, stcClass, scheduleFireRatingText, FIRE_RESISTANCE_KEY, DOOR_FIRE_RATING_KEY, ratingHours } from "./ratings";
// Plain data for host screens (tab ids, labels, slots); a host imports `ADDON_UI` under its own name.
export { ARCHITECTURE_FIELD_PROVIDER } from "./fields";
export { ARCHITECTURE_IFC_RELATIONS, OPENING_IFC_RELATIONS, ROOF_IFC_RELATIONS, STAIR_IFC_RELATIONS } from "./ifc";
export { ADDON_UI } from "./ui";
export { ARCHITECTURE_BODIES, CASED_OPENING_BODY, DOOR_BODY, WINDOW_BODY, RAILING_BODY, FRAME_DEPTH_KEY } from "./bodies";
export { ARCHITECTURE_SCHEDULE_TEMPLATES, DOOR_SCHEDULE, WINDOW_SCHEDULE, WALL_TYPES_SCHEDULE } from "./schedules";
export { ARCHITECTURE_STARTER_TYPES } from "./starter-types";
export { ARCHITECTURE_MATERIALS } from "./materials";
export { ARCHITECTURE_LAYER_SETS } from "./layer-sets";
export { AVATAR_PART_TYPE_ID, AVATAR_PART_TYPE_ROWS } from "./avatars";
export { OPEN_SHELF_CABINET_PART_TYPE_ROW, OPEN_SHELF_CABINET_TYPE_ID } from "./open-shelf-cabinet";
export { playBack, type RecordedOutline, type RecordedPart, type RecordedSolid } from "./recorded-part";
export { acousticPanel, TREATMENT_GROUP, treatmentTakeoff, type AcousticPanelSpec, type AcousticReport } from "./acoustic-treatment";
export { TREATMENT_SCHEDULE } from "./schedules";
export { reflectionPaths, exchangeTreatment, type ReflectionStudy } from "./reflection-paths";
export { roomResponse, previewImpulse, type ResponsePreview } from "./room-response";
export { MAX_WAVE_BYTES, readMonoWave, earlyTrace, octaveDecay, type MonoWave } from "./response-import";
export { listeningMap, compareListeningMaps, samePositions, type ListeningMap, type ListeningStudy, type ListeningChange } from "./listening-map";
export { readFieldSummary, checkReadingFile, reviewReading, compareDecay, type FieldReading } from "./field-review";

export { SWEEP_WALL_BINDING_KEY, encodeSweepWallBinding, sweepWallBindingOf, sweepWallFrame, type SweepWallBinding, type SweepWallFrame } from "./sweep-wall";
export { SWEEP_WALL_RULE, sweepWallRule } from "./sweep-wall-rule";
export {
  BARRIER_BONDS, BARRIER_CONTROLS, BARRIER_EDGES, BARRIER_END_KIND, BARRIER_ENDS, BARRIER_LAP_KIND, BARRIER_PIECE_KIND, STATE_BARRIERS, readBarriers,
  type BarrierBond, type BarrierControl, type BarrierEdge, type BarrierEnd, type BarrierEndKind, type BarrierLap, type BarrierPiece, type StateBarriers,
} from "./barriers/records";
export { BARRIER_RULES } from "./barriers/rules";
export { barriersOf, type BarrierFinding, type BarrierNotChecked, type BarrierRule, type BarrierSolution, type EdgeRun, type InstallStep, type MeasuredLap } from "./barriers/solve";
export type { NamedEdge, PieceShape } from "./barriers/shapes";
export {
  HOLLOW_METAL_DEFAULT, hollowMetalDetail, hollowMetalForLeaf, hollowMetalKeySide, hollowMetalLatch, hollowMetalOpeningSchema,
  type FaceId, type FlatHole, type FoldedCut, type HollowMetalDetail, type HollowMetalFitting, type HollowMetalHand, type HollowMetalLatch,
  type HollowMetalMechanism, type HollowMetalMember, type HollowMetalOpening, type HollowMetalPiece, type HollowMetalPrep, type HollowMetalProfile,
  type HollowMetalResult, type HollowMetalSize, type MemberId, type ProfileBend, type ProfileFace,
} from "./hollow-metal";
export { HOLLOW_METAL_BODY, HOLLOW_METAL_DATA_PARAM, HOLLOW_METAL_FRAME_GROUP, hollowMetalApartType, hollowMetalOpeningType, readHollowMetal } from "./hollow-metal-part";
export { HOLLOW_METAL_CUT_LIST, HOLLOW_METAL_OPTIONAL_PIECES, HOLLOW_METAL_PIECE_GROUP, hollowMetalPieceTypes, hollowMetalTypeIs, type HollowMetalPieceType } from "./hollow-metal-pieces";
export { frameWallChain, hollowMetalWallChange, standsInWall, type HollowMetalFrameChange, type HollowMetalWallChange } from "./hollow-metal-follow";
export { HOLLOW_METAL_WALL_RULE } from "./hollow-metal-rule";
export { HOLLOW_METAL_APART_X, HOLLOW_METAL_SHEET_DEEPEST, hollowMetalSheetCommands, hollowMetalSheetId, hollowMetalViewIds, type HollowMetalSheetCommands, type HollowMetalSheetPlace } from "./hollow-metal-sheet";
