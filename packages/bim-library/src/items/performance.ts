// SPDX-License-Identifier: Apache-2.0

import { z } from "zod";
import {
  operatingScheduleSchema,
  performanceCurveSchema,
  type OperatingSchedule,
  type PerformanceCurve,
} from "@permitzip/bim-kernel";
import { ITEM_ID_PATTERN, itemBase, text } from "../item-base";

/**
 * Reusable firm/project library items for equipment performance curves
 * (`performance_curve`) and operating schedules (`operating_schedule`).
 *
 * Part types (`part_type`) reference these items by `key` via `curves` and
 * `scheduleKey`, allowing firms to share validated equipment maps and
 * occupancy/availability profiles across models without duplicating data.
 */

export const performanceCurveItemSchema = z
  .object({
    ...itemBase,
    /** Stable library key referenced by `PartTypeDefinition.curves` or `PartSection.curves` (e.g. `firm:pump_head_default`). */
    key: z.string().regex(ITEM_ID_PATTERN, "a curve key such as firm:pump_head_default"),
    name: text(160),
    description: text(400).optional(),
    curve: performanceCurveSchema,
    source: text(200).optional(),
    tags: z.array(text(60)).max(20).optional(),
  })
  .strict();

export type PerformanceCurveItem = z.infer<typeof performanceCurveItemSchema>;

export const operatingScheduleItemSchema = z
  .object({
    ...itemBase,
    /** Stable library key referenced by `PartTypeDefinition.scheduleKey` or `PartSection.scheduleKey` (e.g. `firm:office_occupied_fraction`). */
    key: z.string().regex(ITEM_ID_PATTERN, "a schedule key such as firm:office_occupied_fraction"),
    name: text(160),
    description: text(400).optional(),
    schedule: operatingScheduleSchema,
    source: text(200).optional(),
    tags: z.array(text(60)).max(20).optional(),
  })
  .strict();

export type OperatingScheduleItem = z.infer<typeof operatingScheduleItemSchema>;

/** Extracts the kernel `PerformanceCurve` from a stored library item. */
export function performanceCurveFromItem(item: PerformanceCurveItem): PerformanceCurve {
  return item.curve;
}

/** Extracts the kernel `OperatingSchedule` from a stored library item. */
export function operatingScheduleFromItem(item: OperatingScheduleItem): OperatingSchedule {
  return item.schedule;
}
