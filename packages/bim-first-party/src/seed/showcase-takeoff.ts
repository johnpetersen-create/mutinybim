// SPDX-License-Identifier: Apache-2.0
import { takeoffScheduleDefinition } from "@permitzip/bim-kernel";
import { EXCLUDE_RISER_DATUM } from "./showcase-riser-datum";
import { EXCLUDE_FOOTING_BODIES } from "./showcase-footing-bodies";
import { EXCLUDE_FOUNDATION_ANCHORS } from "./showcase-foundation-anchors";
import { EXCLUDE_STRUCTURAL_ANNOTATION } from "./showcase-structural-annotation";
import { EXCLUDE_ANCHORAGE } from "./showcase-anchorage";
import { EXCLUDE_SECONDARY_GIRDER } from "./showcase-secondary-girder";
import { EXCLUDE_GENERIC_IMPORT_STUDY } from "./showcase-generic-import-category";

export const WALL_DEVICE_TRIAL_GROUP = "group-g058-trial";
const EXCLUDE_WALL_DEVICE_TRIAL = { path: "group_id", op: "not_equals", value: WALL_DEVICE_TRIAL_GROUP } as const;

/** Keep isolated examples out of campus CAD linework, wall inventory and both quantity schedules. */
export const EXCLUDE_SHOWCASE_STUDIES = [
  EXCLUDE_WALL_DEVICE_TRIAL,
  EXCLUDE_RISER_DATUM,
  EXCLUDE_FOOTING_BODIES,
  EXCLUDE_STRUCTURAL_ANNOTATION,
  EXCLUDE_FOUNDATION_ANCHORS,
  EXCLUDE_ANCHORAGE,
  EXCLUDE_SECONDARY_GIRDER,
  EXCLUDE_GENERIC_IMPORT_STUDY,
] as const;

export function isShowcaseStudyGroup(groupId: string | undefined): boolean {
  return EXCLUDE_SHOWCASE_STUDIES.some((filter) => filter.value === groupId);
}

export function showcaseTakeoffSchedule(name?: string) {
  const schedule = takeoffScheduleDefinition(name);
  return { ...schedule, filters: [...schedule.filters, ...EXCLUDE_SHOWCASE_STUDIES] };
}
