// SPDX-License-Identifier: Apache-2.0
import { ASSET_INTAKE } from "./showcase-asset-intake";
import { OPENINGS_AT_ENDS } from "./showcase-openings-at-ends";
import { NOZZLE_SIZE_GROUP } from "./showcase-nozzle-size";
import { RUN_PARTS_GROUP } from "./showcase-run-parts";
import { STRUCTURAL_PART_CLASH_GROUP } from "./showcase-structural-part-clashes";
import { EMERGENCY_SOURCE_PORTS } from "./showcase-emergency-source-ports";
import { METAL_DECK_GROUP } from "./showcase-metal-deck";
import { scheduleExclusions, takeoffScheduleDefinition } from "@permitzip/bim-kernel";
import { ROUTE_PROPOSALS } from "./showcase-route-proposals";
import { ROUTE_COMPARE_GROUP } from "./showcase-route-compare";
import { CONDUIT_ROUTES_GROUP } from "./showcase-conduit-routes";
import { PONDING_GROUP } from "./showcase-ponding";
import { DRAINAGE_ANGLES_GROUP } from "./showcase-drainage-angles";
import { LINE_CODES_GROUP } from "./showcase-line-codes";
import { UNEQUAL_DRAINS_GROUP } from "./showcase-unequal-drains";
import { PIPE_PLAN_HEADINGS_GROUP } from "./showcase-pipe-plan-headings";
import { CSV_FILL_GROUP } from "./showcase-csv-fill";
import { DEFAULT_CROP_GROUP } from "./showcase-default-crops";
import { WOOD_TRUSS_GROUP } from "./showcase-wood-trusses";
import { WET_AREAS } from "./showcase-wet-areas";
import { WALL_COPY_GROUP } from "./showcase-wall-copy";
import { WALL_FRAMING_GROUP } from "./showcase-wall-framing";
import { WOOD_DESIGN_GROUP } from "./showcase-wood-design";
import { FLOOR_FRAMING_GROUP } from "./showcase-floor-framing";
import { ROOF_FRAMING_GROUP } from "./showcase-roof-framing";
import { GRAVITY_TRANSFER_GROUP } from "./showcase-gravity-transfer";
import { CONNECTOR_CATALOG_GROUP } from "./showcase-connector-catalog";
import { LATERAL_SHOWCASE_GROUP } from "./showcase-lateral";
import { RESIDENTIAL_DESIGN_GROUP } from "./showcase-residential-design";
import { HOUSE_GROUP } from "./showcase-residential-house";
import { CONCEALED_SPACES_GROUP } from "./showcase-concealed-spaces";
import { HOUSE_SETUP_GROUP, HOUSE_SETUP_LOADS_GROUP } from "./showcase-house-setup";
import { FLOOR_OPENINGS_GROUP } from "./showcase-floor-openings";
import { LOAD_PATH_GROUP } from "./showcase-load-path";
import { SERVICE_COORDINATION_GROUP } from "./showcase-service-coordination";
import { SERVICE_NETWORKS_GROUP } from "./showcase-service-networks";
import { WOOD_PRODUCTS_GROUP } from "./showcase-wood-products";
import { PORTAL_FRAMES_GROUP } from "./showcase-portal-frames";
import { LUMBER_ORDER_GROUP } from "./showcase-lumber-order";
import { COMPLEX_FRAMING_GROUPS } from "./showcase-complex-framing";
import { WOOD_PANELS_GROUP } from "./showcase-wood-panels";
import { WOOD_PIECES_GROUP } from "./showcase-wood-pieces";
import { WOOD_ENGINEERING_GROUP } from "./showcase-wood-engineering";
import { ROOF_UPLIFT_GROUP } from "./showcase-roof-uplift";
import { FOUNDATION_DEPTH_GROUP } from "./showcase-foundation-depth";
import { FOUNDATION_LAYOUT_GROUP } from "./showcase-foundation-layout";
import { MASONRY_GROUP } from "./showcase-masonry";
import { STEEL_FRAMING_GROUP } from "./showcase-steel-framing";
import { SLAB_ON_DECK_GROUP } from "./showcase-slab-on-deck";
import { STEEL_BUILDING_GROUP } from "./showcase-steel-building";
import { STEEL_DECKS_GROUP } from "./showcase-steel-decks";
import { FEEDBACK_LOG_GROUP } from "./showcase-finding-trace";
import { WALL_RECESS_GROUP } from "./showcase-wall-recesses";
import { SHELL_CROSSINGS_GROUP } from "./showcase-shell-crossings";
import { BARRIER_GROUP } from "./showcase-barrier-laps";
import { GIVEN_STAIR_GROUP } from "./showcase-stair-given-sizes";
import { STUD_SPACE_GROUP } from "./showcase-stud-space";
import { RAFTER_PLATES_GROUP } from "./showcase-rafter-plates";
import { INDOOR_DECKS_GROUP } from "./showcase-indoor-decks";
import { EXCLUDE_AVATARS } from "./showcase-avatars";
import { EXCLUDE_DRIVABLE_PARTS } from "./showcase-drivable-parts";
import { BIG_MOVERS_GROUP } from "./showcase-big-movers";
import { MOVES_GROUP } from "./showcase-moves";
import { VEHICLE_STEER_SHOWCASE } from "./showcase-vehicle-steer";
import { CARRY_GROUP } from "./showcase-carry";
import { SERVICE_GROUP } from "./showcase-service";
import { LADDER_GROUP } from "./showcase-ladder";
import { SERVICE_CALL_GROUP } from "./showcase-service-call";
import { SHOWCASE_INSIDE } from "./showcase-see-inside";
import { YARD_GROUP } from "./showcase-yard";
import { DIGGER_GROUP } from "./showcase-digger";
import { EXCLUDE_PLAYABLE_PARTS } from "./showcase-playable-parts";
import { EXCLUDE_CHASE_GAME } from "./showcase-chase-game";
import { EXCLUDE_FINDING_GAME } from "./showcase-finding-game";
import { EXCLUDE_WALK_GAME } from "./showcase-walk-game";
import { DOOR_HARDWARE_GROUP } from "./showcase-door-hardware";
import { HOLLOW_METAL_GROUP, HOLLOW_METAL_HOLE_GROUP } from "./showcase-hollow-metal";
import { POWERED_ROOM_GROUP } from "./showcase-powered-room";
import { PLUG_CHECK_GROUP } from "./showcase-plug-check";
import { CEILING_CLEARANCE_GROUP } from "./showcase-ceiling-clearance";
import { CEILING_CROSSINGS_GROUP } from "./showcase-ceiling-crossings";
import { EQUIPMENT_AIR_GROUP } from "./showcase-equipment-air";
import { HUNG_PANELS_GROUP } from "./showcase-hung-panels";
import { EXCLUDE_PAD_STUDIES } from "./showcase-pad-footing";
import { CEILING_PLAN_HEADERS_GROUP } from "./showcase-ceiling-plan-headers";
import { OPEN_SHELF_CABINET_GROUP } from "./showcase-open-shelf-cabinet";
import { FURNITURE_PLANS_GROUP } from "./showcase-furniture-plans";
import { STEM_WALLS_GROUP } from "./showcase-stem-walls";
import { EXCLUDE_RISER_DATUM } from "./showcase-riser-datum";
import { EXCLUDE_FOOTING_BODIES } from "./showcase-footing-bodies";
import { EXCLUDE_RENOVATION_PHASES } from "./showcase-renovation-phases";
import { EXCLUDE_STOREFRONT } from "./showcase-storefront";
import { RATING_SWAP_GROUP } from "./showcase-rating-swap";
import { WALL_TYPE_THICKNESS_GROUP } from "./showcase-wall-type-thickness";
import { EXCLUDE_FOUNDATION_ANCHORS } from "./showcase-foundation-anchors";
import { FOOTING_STEP_GROUP } from "./showcase-footing-step";
import { RING_GRID_GROUP } from "./showcase-ring-grid";
import { EXCLUDE_STRUCTURAL_ANNOTATION } from "./showcase-structural-annotation";
import { EXCLUDE_ANCHORAGE } from "./showcase-anchorage";
import { MASSING_OPTIONS } from "./showcase-massing-options";
import { SHEAR_PLATE_GROUP } from "./showcase-shear-plate-fabrication";
import { OWN_SECTION_GROUP } from "./showcase-own-sections";
import { SHOWCASE_STEEL_GROUP } from "./showcase-steel-connectivity";
import { EXCLUDE_SECONDARY_GIRDER } from "./showcase-secondary-girder";
import { IFC_IMPORT_CHECKS_SHOWCASE_GROUP } from "./showcase-ifc-import-checks";
import { EXCLUDE_GENERIC_IMPORT_STUDY } from "./showcase-generic-import-category";
import { BUILDING_STARTER_GROUP } from "./showcase-building-starter";
import { PLAN_READ_GROUP } from "./showcase-plan-read";
import { DOOR_CLEARANCE_GROUP } from "./showcase-door-clearance";
import { EXCLUDE_TAG_AUDIT } from "./showcase-tag-audit";
import { EXCLUDE_SCHEDULE_REVIEW } from "./showcase-schedule-review";
import { GATE_COMPARE_GROUP } from "./showcase-gate-compare";
import { TIMED_VEHICLE_PAIR_GROUP } from "./showcase-timed-vehicle-pair";
import { OPENING_MARKS } from "./showcase-opening-marks";

export const SEAM_REVIEW_GROUP = "group-a103-seam";
export const WALL_DEVICE_TRIAL_GROUP = "group-g058-trial";

// Exclude isolated framing from both the footing and member schedules, even if a section is assigned later.
export const EXCLUDE_FRAMING_STUDIES = {
  path: "group_id",
  op: "not_in",
  value: [
    WOOD_TRUSS_GROUP,
    WOOD_PIECES_GROUP,
    WOOD_ENGINEERING_GROUP,
    WOOD_PANELS_GROUP,
    ...COMPLEX_FRAMING_GROUPS,
    SERVICE_NETWORKS_GROUP,
    WALL_FRAMING_GROUP,
    WALL_COPY_GROUP,
    WOOD_DESIGN_GROUP,
    FLOOR_FRAMING_GROUP,
    ROOF_FRAMING_GROUP,
    METAL_DECK_GROUP,
    GRAVITY_TRANSFER_GROUP,
    LATERAL_SHOWCASE_GROUP,
    CONNECTOR_CATALOG_GROUP,
    ROOF_UPLIFT_GROUP,
    RESIDENTIAL_DESIGN_GROUP,
    HOUSE_GROUP,
    SERVICE_COORDINATION_GROUP,
    BUILDING_STARTER_GROUP,
    PORTAL_FRAMES_GROUP,
    CONCEALED_SPACES_GROUP,
    LOAD_PATH_GROUP,
    LUMBER_ORDER_GROUP,
    HOUSE_SETUP_GROUP,
    HOUSE_SETUP_LOADS_GROUP,
    FLOOR_OPENINGS_GROUP,
    WOOD_PRODUCTS_GROUP,
    STEEL_FRAMING_GROUP,
    STEEL_DECKS_GROUP,
    SLAB_ON_DECK_GROUP,
    STEEL_BUILDING_GROUP,
    FEEDBACK_LOG_GROUP,
    MASONRY_GROUP,
    FOUNDATION_LAYOUT_GROUP,
    FOUNDATION_DEPTH_GROUP,
    SHELL_CROSSINGS_GROUP,
    STUD_SPACE_GROUP,
    RAFTER_PLATES_GROUP,
    BARRIER_GROUP,
    INDOOR_DECKS_GROUP,
    EXCLUDE_STRUCTURAL_ANNOTATION.value,
    ...MASSING_OPTIONS,
    OWN_SECTION_GROUP,
    SHEAR_PLATE_GROUP,
    SHOWCASE_STEEL_GROUP,
    EXCLUDE_SECONDARY_GIRDER.value,
    CONDUIT_ROUTES_GROUP,
    ROUTE_PROPOSALS.groupId,
  ],
} as const;

/** The same isolated examples stay out of CAD, wall inventory and both quantity schedules.
 * Keep the membership list separate from bounded schedule filters. */
export const SHOWCASE_STUDY_GROUPS = [
  ASSET_INTAKE.groupId,
  WALL_DEVICE_TRIAL_GROUP,
  ROUTE_COMPARE_GROUP,
  PONDING_GROUP,
  PIPE_PLAN_HEADINGS_GROUP,
  DRAINAGE_ANGLES_GROUP,
  LINE_CODES_GROUP,
  UNEQUAL_DRAINS_GROUP,
  CSV_FILL_GROUP,
  DEFAULT_CROP_GROUP,
  FURNITURE_PLANS_GROUP,
  OPEN_SHELF_CABINET_GROUP,
  CEILING_PLAN_HEADERS_GROUP,
  CEILING_CLEARANCE_GROUP,
  CEILING_CROSSINGS_GROUP,
  WALL_RECESS_GROUP,
  WET_AREAS.groupId,
  OPENING_MARKS.groupId,
  EQUIPMENT_AIR_GROUP,
  EMERGENCY_SOURCE_PORTS.groupId,
  HUNG_PANELS_GROUP,
  POWERED_ROOM_GROUP,
  SEAM_REVIEW_GROUP,
  STRUCTURAL_PART_CLASH_GROUP,
  PLUG_CHECK_GROUP,
  ...EXCLUDE_PAD_STUDIES.map((filter) => filter.value),
  STEM_WALLS_GROUP,
  DOOR_CLEARANCE_GROUP,
  EXCLUDE_RISER_DATUM.value,
  EXCLUDE_FOOTING_BODIES.value,
  ...EXCLUDE_FRAMING_STUDIES.value,
  EXCLUDE_FOUNDATION_ANCHORS.value,
  RING_GRID_GROUP,
  FOOTING_STEP_GROUP,
  EXCLUDE_ANCHORAGE.value,
  EXCLUDE_GENERIC_IMPORT_STUDY.value,
  IFC_IMPORT_CHECKS_SHOWCASE_GROUP,
  EXCLUDE_RENOVATION_PHASES.value,
  EXCLUDE_STOREFRONT.value,
  PLAN_READ_GROUP,
  WALL_TYPE_THICKNESS_GROUP,
  RATING_SWAP_GROUP,
  EXCLUDE_PLAYABLE_PARTS.value,
  EXCLUDE_AVATARS.value,
  GIVEN_STAIR_GROUP,
  EXCLUDE_WALK_GAME.value,
  EXCLUDE_TAG_AUDIT.value,
  EXCLUDE_SCHEDULE_REVIEW.value,
  EXCLUDE_CHASE_GAME.value,
  EXCLUDE_FINDING_GAME.value,
  EXCLUDE_DRIVABLE_PARTS.value,
  DOOR_HARDWARE_GROUP,
  BIG_MOVERS_GROUP,
  MOVES_GROUP,
  VEHICLE_STEER_SHOWCASE.groupId,
  YARD_GROUP,
  CARRY_GROUP,
  TIMED_VEHICLE_PAIR_GROUP,
  DIGGER_GROUP,
  SERVICE_GROUP,
  LADDER_GROUP,
  SERVICE_CALL_GROUP,
  SHOWCASE_INSIDE.group,
  HOLLOW_METAL_GROUP,
  HOLLOW_METAL_HOLE_GROUP,
  GATE_COMPARE_GROUP,
  RUN_PARTS_GROUP,
  "group-g057-hall",
  OPENINGS_AT_ENDS.groupId,
  NOZZLE_SIZE_GROUP,
] as const;
export const EXCLUDE_SHOWCASE_STUDIES = scheduleExclusions("group_id", SHOWCASE_STUDY_GROUPS);
const studyGroups = new Set<string>(SHOWCASE_STUDY_GROUPS);

export function isShowcaseStudyGroup(groupId: string | undefined): boolean {
  return groupId !== undefined && studyGroups.has(groupId);
}

export function showcaseTakeoffSchedule(name?: string) {
  const schedule = takeoffScheduleDefinition(name);
  return { ...schedule, filters: [...schedule.filters, ...EXCLUDE_SHOWCASE_STUDIES] };
}
