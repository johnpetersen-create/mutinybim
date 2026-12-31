/**
 * The Architecture first-party add-on: the building itself. Its classes are
 * the ones the kernel used to carry (`arch.wall`…, ids unchanged), its type
 * parameters, its assembly ratings, door and window plan graphics, and its
 * own roof and stair kinds, door and window bodies in 3D, and how roofs and stairs come in from IFC. Ids stay bare (`keepsBareIds`)
 * because the classes it takes over from the kernel keep their stored ids.
 * Joins, voids and room bounding for the kernel's wall and opening are the
 * kernel's own rows, so they work with this add-on off.
 */
import { ARCHITECTURE_MANIFEST, contribute, definePack, type ErasedContribution, type Pack } from "@permitzip/bim-kernel/packs";
import { OPENING_KEEP_OUT } from "./opening-keep-out";
import { LAYOUT_POINTS_FORM } from "./layout-points-form";
import { STARTER_TRACE_FORM, starterAssumedValuesRule } from "./building-starters";
import { CALC_SHEET_POINT } from "@permitzip/bim-kernel/calc-sheets";
import { CONSTRUCTABILITY_SHEET } from "./constructability-sheet";
import { CURTAIN_WALL_PANELS_SHEET } from "./curtain-wall-panel-sheet";
import { FURNITURE_LIST_SHEET } from "./furniture-list-sheet";
import { FFE_FINISH_LEGEND_SHEET } from "./ffe-finish-legend";
import { GROUPED_FINDINGS_SHEET } from "./grouped-findings-sheet";
import { BCF_CLASH_TOPICS_SHEET } from "./bcf-clash-topics-sheet";
import { CATALOG_MATCH_SHEET } from "./catalog-match-sheet";
import { LAYER_PACKAGES_SHEET } from "./layer-packages-sheet";
import { RATED_OPENINGS_SHEET } from "./rated-openings-sheet";
import { ROOM_FINISHES_SHEET } from "./finish-schedule-sheet";
import { OPTION_VS_BASE_SHEET } from "./option-vs-base-sheet";
import { ROOM_LAYOUT_SHEET } from "./room-layout-sheet";
import { COMPARTMENT_SHEET } from "./compartments-sheet";
import { EGRESS_ROUTE_SHEET } from "./egress-routes-sheet";
import { RATED_CROSSING_SHEET } from "./rated-crossings-sheet";
import { RATING_SWAP_SHEET } from "./rating-swap-sheet";
import { DOOR_HANDOVER_SHEET } from "./door-handover";
import { TRIM_STOCK_SHEET } from "./trim-stock-sheet";
import { TILE_LAYOUT_SHEET } from "./tile-layout-sheet";
import { COUNTERTOP_CLASSES, COUNTERTOP_KIND_ROW, COUNTERTOP_MEASURE_RULE } from "./countertop";
import { COUNTERTOP_SHEET } from "./countertop-sheet";
import { SUN_HOURS_SHEET } from "./sun-hours-sheet";
import { WET_AREA_SHEET } from "./wet-areas-sheet";
import { SIMILAR_SPACES_FORM } from "./similar-spaces-form";
import { ROOM_CONSTRAINTS_FORM } from "./room-constraints-form";
import { BCF_TOPICS_FORM } from "./bcf-topics-form";
import { DESIGN_METRICS_FORM } from "./design-metrics-form";
import { METRICS_PACKAGE_FORM } from "./metrics-package-form";
import { BCF_IMPORTED_FORM } from "./bcf-imported-form";
import { FORM_SCHEDULE_POINT, DERIVED_ZONE_RULE_POINT, CLASS_PLAN_GRAPHICS_POINT, CLASS_SOLIDS_POINT, ELEMENT_KIND_POINT, FIELD_PROVIDER_POINT, LIBRARY_ROWS_POINT, LINKED_PLAN_DISPLAY_POINT, MATERIAL_LAYER_SET_POINT, MATERIAL_POINT, MEASURE_RULE_POINT, OPENING_OBSTACLE_POINT, PART_TYPE_POINT, STARTER_ELEMENT_TYPE_POINT, SURFACE_COVERAGE_SLAB_CLASS_POINT, SURFACE_FACE_POINT, VIEW_GRAPHICS_POINT } from "@permitzip/bim-kernel";
import { DOOR_OPEN_OBSTACLE } from "./door-open-obstacles";
import { ARCHITECTURE_LINKED_PLAN_DISPLAY } from "./linked-plan-display";
import { ARCHITECTURE_FIELD_PROVIDER } from "./fields";
import { ARCHITECTURE_IFC_RELATIONS, IFC_RELATION_POINT } from "./ifc";
import { ARCHITECTURE_IMPORT_RULES, IFC_IMPORT_RULE_POINT } from "./import";
import { continuousSurfaceSplitRule } from "./continuous-surface-split";
import { stairArrivalRule } from "./stair-arrival-rule";
import { wallRatingRule } from "./wall-rating-rule";
import { doorClearanceRule, doorLandingSideRule, exteriorDoorLandingRule } from "./door-clearance-rule";
import { hollowMetalWallRule } from "./hollow-metal-rule";
import { openingRatingRule } from "./opening-rating-rule";
import { fallHazardRule } from "./fall-hazard-rule";
import { BUILDING_CODE_RULES } from "./building-code-rules";
import { ARCHITECTURE_PLAY_VALUES } from "./play";
import { COMMAND_POINT, PACK_READ_POINT, LINT_RULE_POINT, CLASS_POINT, PARAMETER_SET_POINT, TAG_STYLE_PRESET_POINT, PLAY_VALUES_POINT, USABLE_SOURCE_POINT } from "@permitzip/bim-pack/runtime";
import { ARCHITECTURE_TAG_PRESETS } from "./tags";
import { RATING_KIND_POINT } from "@permitzip/bim-kernel/rated-routes";
import { ARCHITECTURE_PLAN_GRAPHICS } from "./graphics";
import { ARCHITECTURE_BODIES } from "./bodies";
import { COMPONENT_FOOTPRINT_PLAN_GRAPHICS, COMPONENT_FOOTPRINT_VIEW_ROW } from "./component-footprints";
import { ROOF_KIND_ROW, STAIR_KIND_ROW, ROOF_SURFACE_FACE_ROW } from "./kinds";
import { ROOF_MEASURE_RULE } from "./measure";
import { RAILING_KIND_ROW } from "./railing";
import { SWEEP_KIND_ROW } from "./sweep";
import { RAFTER_INSULATION_ROW } from "./rafter-insulation";
import { ARCHITECTURE_CLASSES } from "./classes";
import { ARCHITECTURE_PARAMETER_SET } from "./parameters";
import { FFE_PARAMETER_SET } from "./ffe-schedule";
import { ARCHITECTURE_RATINGS } from "./ratings";
import { ARCHITECTURE_SCHEDULE_TEMPLATES } from "./schedules";
import { ARCHITECTURE_KEYNOTE_TABLES } from "./keynotes";
import { ARCHITECTURE_STARTER_TYPES } from "./starter-types";
import { ARCHITECTURE_MATERIALS } from "./materials";
import { ARCHITECTURE_LAYER_SETS } from "./layer-sets";
import { AVATAR_PART_TYPE_ROWS } from "./avatars";
import { CABINET_PANEL_RECEIPT } from "./cabinet-panel-receipt";
import { OPEN_SHELF_CABINET_PART_TYPE_ROW } from "./open-shelf-cabinet";
import { ARCHITECTURE_USABLES } from "./usables";
import { BARRIER_CLASSES, BARRIER_KIND_ROWS, BARRIER_PARAMETER_SET, STATE_BARRIERS_COMMAND } from "./barriers/records";
import { BARRIER_READ } from "./barriers/read";
import { BARRIER_RULES } from "./barriers/rules";

export const ARCHITECTURE_KIND_ROWS = [ROOF_KIND_ROW, STAIR_KIND_ROW, RAILING_KIND_ROW, RAFTER_INSULATION_ROW, SWEEP_KIND_ROW, COUNTERTOP_KIND_ROW, ...BARRIER_KIND_ROWS] as const;

export const ARCHITECTURE_CONTRIBUTIONS: readonly ErasedContribution[] = [
  contribute(FORM_SCHEDULE_POINT, [
    LAYOUT_POINTS_FORM,
    SIMILAR_SPACES_FORM,
    ROOM_CONSTRAINTS_FORM,
    STARTER_TRACE_FORM,
    BCF_TOPICS_FORM,
    DESIGN_METRICS_FORM,
    METRICS_PACKAGE_FORM,
    BCF_IMPORTED_FORM,
    CABINET_PANEL_RECEIPT,
  ]),
  contribute(DERIVED_ZONE_RULE_POINT, [OPENING_KEEP_OUT]),
  contribute(OPENING_OBSTACLE_POINT, [DOOR_OPEN_OBSTACLE]),
  contribute(PART_TYPE_POINT, [...AVATAR_PART_TYPE_ROWS, OPEN_SHELF_CABINET_PART_TYPE_ROW]),
  contribute(LINT_RULE_POINT, [stairArrivalRule, wallRatingRule, continuousSurfaceSplitRule, ...BUILDING_CODE_RULES, doorClearanceRule, exteriorDoorLandingRule, doorLandingSideRule, ...BARRIER_RULES, hollowMetalWallRule, openingRatingRule, fallHazardRule, starterAssumedValuesRule]),
  contribute(CLASS_POINT, [...ARCHITECTURE_CLASSES, ...COUNTERTOP_CLASSES, ...BARRIER_CLASSES]),
  contribute(PARAMETER_SET_POINT, [ARCHITECTURE_PARAMETER_SET, BARRIER_PARAMETER_SET, FFE_PARAMETER_SET]),
  contribute(COMMAND_POINT, [STATE_BARRIERS_COMMAND]),
  contribute(PACK_READ_POINT, [BARRIER_READ]),
  contribute(RATING_KIND_POINT, ARCHITECTURE_RATINGS),
  contribute(CLASS_PLAN_GRAPHICS_POINT, [...ARCHITECTURE_PLAN_GRAPHICS, COMPONENT_FOOTPRINT_PLAN_GRAPHICS]),
  contribute(VIEW_GRAPHICS_POINT, [COMPONENT_FOOTPRINT_VIEW_ROW]),
  contribute(ELEMENT_KIND_POINT, ARCHITECTURE_KIND_ROWS),
  contribute(FIELD_PROVIDER_POINT, [{ id: "architecture.building", provider: ARCHITECTURE_FIELD_PROVIDER, rank: 10 }]),
  contribute(IFC_RELATION_POINT, ARCHITECTURE_IFC_RELATIONS),
  contribute(IFC_IMPORT_RULE_POINT, ARCHITECTURE_IMPORT_RULES),
  contribute(LIBRARY_ROWS_POINT, [...ARCHITECTURE_SCHEDULE_TEMPLATES, ...ARCHITECTURE_KEYNOTE_TABLES]),
  contribute(CLASS_SOLIDS_POINT, ARCHITECTURE_BODIES),
  contribute(LINKED_PLAN_DISPLAY_POINT, ARCHITECTURE_LINKED_PLAN_DISPLAY),
  contribute(TAG_STYLE_PRESET_POINT, ARCHITECTURE_TAG_PRESETS),
  contribute(STARTER_ELEMENT_TYPE_POINT, ARCHITECTURE_STARTER_TYPES),
  contribute(SURFACE_FACE_POINT, [ROOF_SURFACE_FACE_ROW]),
  contribute(SURFACE_COVERAGE_SLAB_CLASS_POINT, [{ classId: "arch.slab" }]),
  contribute(MEASURE_RULE_POINT, [ROOF_MEASURE_RULE, COUNTERTOP_MEASURE_RULE]),
  contribute(MATERIAL_POINT, ARCHITECTURE_MATERIALS),
  contribute(MATERIAL_LAYER_SET_POINT, ARCHITECTURE_LAYER_SETS),
  contribute(USABLE_SOURCE_POINT, [ARCHITECTURE_USABLES]),
  contribute(PLAY_VALUES_POINT, [ARCHITECTURE_PLAY_VALUES]),
  contribute(CALC_SHEET_POINT, [BCF_CLASH_TOPICS_SHEET, CATALOG_MATCH_SHEET, CONSTRUCTABILITY_SHEET, COUNTERTOP_SHEET, CURTAIN_WALL_PANELS_SHEET, FFE_FINISH_LEGEND_SHEET, FURNITURE_LIST_SHEET, GROUPED_FINDINGS_SHEET, LAYER_PACKAGES_SHEET, OPTION_VS_BASE_SHEET, RATED_OPENINGS_SHEET, RATING_SWAP_SHEET, DOOR_HANDOVER_SHEET, ROOM_FINISHES_SHEET, ROOM_LAYOUT_SHEET, SUN_HOURS_SHEET, WET_AREA_SHEET, TILE_LAYOUT_SHEET, TRIM_STOCK_SHEET, COMPARTMENT_SHEET, RATED_CROSSING_SHEET, EGRESS_ROUTE_SHEET]),
];

export const ARCHITECTURE_PACK: Pack = definePack(ARCHITECTURE_MANIFEST, ARCHITECTURE_CONTRIBUTIONS);
