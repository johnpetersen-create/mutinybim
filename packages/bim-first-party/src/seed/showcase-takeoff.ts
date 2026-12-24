// SPDX-License-Identifier: Apache-2.0
import { takeoffScheduleDefinition } from "@permitzip/bim-kernel";
import { WOOD_TRUSS_GROUP } from "./showcase-wood-trusses";
import { SHELL_CROSSINGS_GROUP } from "./showcase-shell-crossings";
import { STUD_SPACE_GROUP } from "./showcase-stud-space";
import { INDOOR_DECKS_GROUP } from "./showcase-indoor-decks";
import { EXCLUDE_AVATARS } from "./showcase-avatars";
import { EXCLUDE_DRIVABLE_PARTS } from "./showcase-drivable-parts";
import { EXCLUDE_PLAYABLE_PARTS } from "./showcase-playable-parts";
import { EXCLUDE_WALK_GAME } from "./showcase-walk-game";
import { POWERED_ROOM_GROUP } from "./showcase-powered-room";
import { CEILING_CLEARANCE_GROUP } from "./showcase-ceiling-clearance";
import { EXCLUDE_PAD_STUDIES } from "./showcase-pad-footing";
import { CEILING_PLAN_HEADERS_GROUP } from "./showcase-ceiling-plan-headers";
import { FURNITURE_PLANS_GROUP } from "./showcase-furniture-plans";
import { STEM_WALLS_GROUP } from "./showcase-stem-walls";
import { EXCLUDE_RISER_DATUM } from "./showcase-riser-datum";
import { EXCLUDE_FOOTING_BODIES } from "./showcase-footing-bodies";
import { EXCLUDE_RENOVATION_PHASES } from "./showcase-renovation-phases";
import { EXCLUDE_STOREFRONT } from "./showcase-storefront";
import { EXCLUDE_FOUNDATION_ANCHORS } from "./showcase-foundation-anchors";
import { EXCLUDE_STRUCTURAL_ANNOTATION } from "./showcase-structural-annotation";
import { EXCLUDE_ANCHORAGE } from "./showcase-anchorage";
import { OWN_SECTION_GROUP } from "./showcase-own-sections";
import { SHOWCASE_STEEL_GROUP } from "./showcase-steel-connectivity";
import { EXCLUDE_SECONDARY_GIRDER } from "./showcase-secondary-girder";
import { EXCLUDE_GENERIC_IMPORT_STUDY } from "./showcase-generic-import-category";

export const WALL_DEVICE_TRIAL_GROUP = "group-g058-trial";

// Exclude isolated framing from both the footing and member schedules, even if a section is assigned later.
export const EXCLUDE_FRAMING_STUDIES = {
  path: "group_id",
  op: "not_in",
  value: [WOOD_TRUSS_GROUP, SHELL_CROSSINGS_GROUP, STUD_SPACE_GROUP, INDOOR_DECKS_GROUP, EXCLUDE_STRUCTURAL_ANNOTATION.value, OWN_SECTION_GROUP, SHOWCASE_STEEL_GROUP, EXCLUDE_SECONDARY_GIRDER.value],
} as const;

/** The same isolated examples stay out of CAD, wall inventory and both quantity schedules.
 * One list leaves the schedule's remaining filter slots available to the designer. */
export const EXCLUDE_SHOWCASE_STUDIES = {
  path: "group_id",
  op: "not_in",
  value: [
    WALL_DEVICE_TRIAL_GROUP,
    FURNITURE_PLANS_GROUP,
    CEILING_PLAN_HEADERS_GROUP,
    CEILING_CLEARANCE_GROUP,
    POWERED_ROOM_GROUP,
    ...EXCLUDE_PAD_STUDIES.map((filter) => filter.value),
    STEM_WALLS_GROUP,
    EXCLUDE_RISER_DATUM.value,
    EXCLUDE_FOOTING_BODIES.value,
    ...EXCLUDE_FRAMING_STUDIES.value,
    EXCLUDE_FOUNDATION_ANCHORS.value,
    EXCLUDE_ANCHORAGE.value,
    EXCLUDE_GENERIC_IMPORT_STUDY.value,
    EXCLUDE_RENOVATION_PHASES.value,
    EXCLUDE_STOREFRONT.value,
    EXCLUDE_PLAYABLE_PARTS.value,
    EXCLUDE_AVATARS.value,
    EXCLUDE_WALK_GAME.value,
    EXCLUDE_DRIVABLE_PARTS.value,
  ],
} as const;

export function isShowcaseStudyGroup(groupId: string | undefined): boolean {
  return EXCLUDE_SHOWCASE_STUDIES.value.some((id) => id === groupId);
}

export function showcaseTakeoffSchedule(name?: string) {
  const schedule = takeoffScheduleDefinition(name);
  return { ...schedule, filters: [...schedule.filters, EXCLUDE_SHOWCASE_STUDIES] };
}
