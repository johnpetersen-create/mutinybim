/** `@permitzip/bim-first-party/seed`: multi-discipline seed buildings (load-test fullbim + flagship showcase demo). */
export * from "./fullbim";
export { createShowcaseDemoModel, showcaseInUnits } from "./showcase";
export { RECORDED_UNITS } from "./showcase-unit-energy";
export { RECORDED_STAGED_MARK, stagedNightOffTrial } from "./showcase-staged-unit";
export { RECORDED_STAGED_UNIT } from "./showcase-staged-unit.recorded";
export { RECORDED_CO2_DAY, RECORDED_CO2_UNITS, SHOWCASE_CO2_RUN } from "./showcase-co2-control";
export { adoptShowcaseTemplate, buildShowcaseTemplate, copyOfShowcase, prepareShowcaseCopies, showcaseMeshFile, type ShowcaseTemplate } from "./showcase-copy";
export { SHOWCASE_MOVES, SHOWCASE_MOVES_DRIVE } from "./showcase-moves";
export { SHOWCASE_YARD } from "./showcase-yard";
export { SHOWCASE_CARRY } from "./showcase-carry";
export { SHOWCASE_INSIDE } from "./showcase-see-inside";
export { SHOWCASE_DIGGER } from "./showcase-digger";
export { SHOWCASE_SERVICE } from "./showcase-service";
export { SHOWCASE_LADDER } from "./showcase-ladder";
export { SHOWCASE_SERVICE_CALL } from "./showcase-service-call";
export { RED_OXIDE_STEEL, WINTER_LIGHT, winterBlocks, winterPines, winterSite, winterSiteOffice, type WinterSiteBounds, type WinterSiteOptions } from "./winter-site";
export { showcaseVehicleType } from "./showcase-site-vehicles";
export { SHOWCASE_BIG_MOVERS } from "./showcase-big-movers";
export { SHOWCASE_PLUG_CHECK } from "./showcase-plug-check";
export { SHOWCASE_OUTLINE } from "./showcase-outline";
export {
  FLOOR_CEILING_SERVICES_CEILING, FLOOR_CEILING_SERVICES_FLOOR, FLOOR_CEILING_SERVICES_OPENING_AT, FLOOR_CEILING_SERVICES_REGION, FLOOR_CEILING_SERVICES_SHEET,
  HIDDEN_SERVICES_REGION, HIDDEN_SERVICES_SHEET, HIDDEN_SERVICES_WALL, type FloorCeilingServiceRow, type HiddenServiceRow,
} from "./showcase-hidden-services";
export { RECORDED_FLOOR_CEILING_NOT_CHECKED, RECORDED_FLOOR_CEILING_SERVICES, RECORDED_HIDDEN_SERVICES, RECORDED_HIDDEN_SERVICES_NOT_CHECKED } from "./showcase-hidden-services.recorded";
export { starterOutlineOf, type StarterOutline } from "./starter-outline";
export { RISER_TAKEOFF_SYSTEM } from "./showcase-duct-riser-takeoffs";
export { RISK_REPORT_LEVEL, RISK_REPORT_MODEL_PLAN, RISK_REPORT_PLAN, RISK_REPORT_PLANT_DUCT, RISK_REPORT_QUESTIONS, RISK_REPORT_ROOMS, RISK_REPORT_SHADING, RISK_REPORT_SHEET } from "./showcase-risk-report";
export { RISK_CHANGES_BUCKETS, RISK_CHANGES_ELEMENTS, RISK_CHANGES_ISSUES, RISK_CHANGES_PLAN, RISK_CHANGES_SHEET } from "./showcase-risk-changes";
export { BUILDING_STARTER_BAYS, BUILDING_STARTER_CLEAR_HEIGHT_FT, BUILDING_STARTER_ORIGIN_FT, BUILDING_STARTER_PLAN, BUILDING_STARTER_PREFIX, BUILDING_STARTER_SCHEDULE, BUILDING_STARTER_SHEET, showcaseBuildingStarter } from "./showcase-building-starter";
export { SHOWCASE_CLOSABLE_BRANCH } from "./branch-close-showcase";
export { SHOWCASE_CANOPY_WALL, SHOWCASE_CEILING_LEVEL, SHOWCASE_FACADE_BRANCH, SHOWCASE_MERGED_CHILD_BRANCH, SHOWCASE_MERGED_PARENT_BRANCH, SHOWCASE_LEVELS_BRANCH, SHOWCASE_MEZZANINE_LEVEL, SHOWCASE_MEZZANINE_WALL, SHOWCASE_STOREFRONT_WALL, SHOWCASE_TRADE_BRANCH, SHOWCASE_UNIFIED_BRANCH } from "./branch-merge-into-showcase";
export { SHOWCASE_CHECKS_BRANCH, SHOWCASE_CHECKS_PART, SHOWCASE_CHECKS_SHEET } from "./merge-checks-showcase";
export { SHOWCASE_PROPOSED_BRANCH } from "./branch-proposals-showcase";
export { SHOWCASE_ASKED_BRANCH, SHOWCASE_ASKING_BRANCH, SHOWCASE_BRANCH_QUESTION } from "./branch-messages-showcase";
export { SHOWCASE_STORED_BRANCH, SHOWCASE_STORED_MATERIAL, SHOWCASE_STORED_TYPE, SHOWCASE_STORED_TYPE_DEFINITION } from "./branch-rebase-stored-showcase";
export { TRANSFORMER_CANDIDATES_INPUT, TRANSFORMER_CANDIDATES_TABLE, transformerCandidateRows } from "./showcase-transformer-candidates";
export { LOAD_BASIS_ROWS, LOAD_BASIS_SCHEDULE, LOAD_BASIS_SCHEDULE_DIGEST, LOAD_BASIS_TABLE, loadBasisTableRows } from "./showcase-load-basis";
export { UTILITY_BOUNDARY_INPUT, UTILITY_BOUNDARY_TABLE, UTILITY_ESTIMATE_PAGE, UTILITY_LETTER, utilityBoundaryTableRows } from "./showcase-utility-boundary";
export { FIRE_EVIDENCE_DIGEST, FIRE_EVIDENCE_EARLIER_DIGEST, FIRE_EVIDENCE_PLAN, FIRE_EVIDENCE_ROWS, FIRE_EVIDENCE_SHEET, FIRE_EVIDENCE_TABLE, FIRE_EVIDENCE_UNDERLAY, fireEvidenceTableRows } from "./showcase-fire-evidence";
export { REFERENCE_REGIONS_DETAIL, REFERENCE_REGIONS_DETAIL_RECT, REFERENCE_REGIONS_DIGEST, REFERENCE_REGIONS_PAGE, REFERENCE_REGIONS_PLAN, REFERENCE_REGIONS_ROOM, REFERENCE_REGIONS_ROOM_OUTLINE, REFERENCE_REGIONS_ROOM_TABLE, REFERENCE_REGIONS_SHAFT, REFERENCE_REGIONS_SHAFT_OUTLINE, REFERENCE_REGIONS_SHAFT_TABLE, REFERENCE_REGIONS_SHEET, REFERENCE_REGIONS_UNDERLAY } from "./showcase-reference-regions";
export { PDF_GANTT_DIGEST, PDF_GANTT_LAYOUT, PDF_GANTT_PLAN, PDF_GANTT_SHEET, PDF_GANTT_TABLE, PDF_GANTT_UNDERLAY, pdfGanttTableRows, showcasePdfGanttReview } from "./showcase-pdf-gantt";
export { REFERENCE_AREA_DEDUCTIONS, REFERENCE_AREA_DIGEST, REFERENCE_AREA_MEASUREMENT, REFERENCE_AREA_OUTLINES, REFERENCE_AREA_PLAN, REFERENCE_AREA_SHEET, REFERENCE_AREA_TABLE, REFERENCE_AREA_UNDERLAY } from "./showcase-reference-area";
export { FIXTURE_SYMBOLS_LAYER, FIXTURE_SYMBOLS_SHEET, FIXTURE_SYMBOLS_TABLE, FIXTURE_SYMBOLS_UNDERLAY, showcaseFixtureSymbolRows } from "./showcase-fixture-symbols";
export { VECTOR_MARKS_ALL, VECTOR_MARKS_SHEET, VECTOR_MARKS_TABLE, VECTOR_MARKS_UNDERLAY, VECTOR_MARK_SEGMENTS, showcaseVectorMarkRows } from "./showcase-vector-marks";
export { VECTOR_SEARCHES, VECTOR_SEARCH_AT, VECTOR_SEARCH_COPIES, VECTOR_SEARCH_EXEMPLAR, VECTOR_SEARCH_MARKS, VECTOR_SEARCH_ROOM_102, VECTOR_SEARCH_SHEET, VECTOR_SEARCH_SUMMARY, VECTOR_SEARCH_UNDERLAY, showcaseVectorSearchCopies, showcaseVectorSearchSummary } from "./showcase-vector-mark-search";
export { SCAN_SHOWCASE_CUT, SCAN_SHOWCASE_FILE, SCAN_SHOWCASE_LINK, SCAN_SHOWCASE_SHEET, showcaseScanCloud, syntheticScanLas, syntheticScanPoints } from "./showcase-scan";
export { FIXTURE_TAGS_PLAN, FIXTURE_TAGS_SCHEDULE, FIXTURE_TAGS_SHEET, FIXTURE_TAGS_TABLE, showcaseFixtureScheduleRows, showcaseFixtureTagRows } from "./showcase-fixture-tags";
export { PIPE_GRADE_IN_PER_FT, PIPE_GRADE_PIECES, PIPE_GRADE_SHEET, pipeGradeInverts } from "./showcase-pipe-grade";
export { LINKED_ROOMS_SHOWCASE_PLACEMENT, LINKED_ROOMS_SHOWCASE_SHEET, LINKED_ROOMS_SHOWCASE_SOURCE } from "./showcase-linked-rooms";
export { LINKED_ROOFS_SHOWCASE_SOURCE, LOCAL_LINKED_OBJECTS_SHEET, showcaseLocalLinkedObjectRows } from "./showcase-local-linked-objects";
export { IFC_CHOSEN_SAMPLES, IFC_CHOSEN_SHOWCASE_SHEET, IFC_CHOSEN_SHOWCASE_TABLE, showcaseIfcChosenRows } from "./showcase-ifc-chosen";
export { IMPORTED_STAIR, LINKED_STAIRS_SHOWCASE, linkedStairSource, showcaseLinkedStairRows } from "./showcase-linked-stairs";
export { HIDDEN_LINKED_SHOWCASE_GLOBAL_ID, HIDDEN_LINKED_SHOWCASE_LINK, HIDDEN_LINKED_SHOWCASE_NEIGHBOUR, HIDDEN_LINKED_SHOWCASE_SHEET, HIDDEN_LINKED_SHOWCASE_VIEWS } from "./showcase-hidden-linked-elements";
export { doorAnswers, type HardwareAnswer } from "./showcase-door-hardware-parts";
export { DOOR_HAND, HARDWARE_LIST as DOOR_HARDWARE_LIST } from "./showcase-door-hardware";

export { ARTICULATED_YARD_SHOWCASE, showcaseArticulatedYardSheet } from "./showcase-articulated-yard";
