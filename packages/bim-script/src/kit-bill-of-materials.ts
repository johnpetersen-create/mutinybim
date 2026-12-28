import {
  billOfMaterials,
  billOfMaterialsScheduleDefinition,
  isPlannedDate,
  longLeadTimeline,
  longLeadTimelineScheduleDefinition,
  type BillOfMaterials,
  type BillOfMaterialsOptions,
  type LongLeadTimeline,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onWorking, sliceOf } from "./working";

/**
 * The bill of materials by product type (#2285), as a read and as a live
 * schedule. Both read the same stored values: the type's manufacturer, model
 * and cut sheet, its submittals, and the lead time a person stored on it with
 * `parts.setLeadTime`. Nothing is guessed: a type with no manufacturer reads
 * "Generic, not selected" and only a stored lead time with its source can
 * flag a type long-lead.
 */

/** What `schedule.billOfMaterials` and `documents.billOfMaterialsSchedule` take. */
export interface BillOfMaterialsReadOptions {
  /** Flag a type long-lead when its stored lead time is over this. Absent: nothing is flagged. */
  readonly longLeadOver?: { readonly weeks: number };
  /** Only these families (case-insensitive). Absent: every part type with placed parts. */
  readonly families?: readonly string[];
}

/** What `documents.billOfMaterialsSchedule` takes. */
type BillOfMaterialsScheduleOptions = BillOfMaterialsReadOptions & { readonly name?: string; readonly id?: string };

const THRESHOLD_OPTIONS = knownOptionKeys<NonNullable<BillOfMaterialsReadOptions["longLeadOver"]>>({ weeks: true });
const READ_OPTIONS = knownOptionKeys<BillOfMaterialsReadOptions>({ longLeadOver: true, families: true });
const SCHEDULE_OPTIONS = knownOptionKeys<BillOfMaterialsScheduleOptions>({ longLeadOver: true, families: true, name: true, id: true });

const KINDS = ["part", "part_type", "submittal"] as const;

function kernelOptions(helper: string, options: BillOfMaterialsReadOptions): BillOfMaterialsOptions {
  const weeks = options.longLeadOver?.weeks;
  if (options.longLeadOver !== undefined && (typeof weeks !== "number" || !Number.isFinite(weeks) || weeks < 0)) {
    throw new ScriptRunError(`${helper}: longLeadOver.weeks must be a number of weeks, 0 or more.`);
  }
  if (options.longLeadOver) assertKnownOptions(options.longLeadOver, THRESHOLD_OPTIONS, `${helper}.longLeadOver`);
  if (options.families !== undefined && (!Array.isArray(options.families) || options.families.some((f) => typeof f !== "string"))) {
    throw new ScriptRunError(`${helper}: families must be a list of family names.`);
  }
  return { ...(weeks !== undefined ? { longLeadOverWeeks: weeks } : {}), ...(options.families ? { families: options.families } : {}) };
}

/** `schedule.billOfMaterials`: one row per part type with placed parts, with counts, product, cut sheet, basis, submittals and lead time. */
export function billOfMaterialsRead(ctx: ScriptContext, options: BillOfMaterialsReadOptions = {}): BillOfMaterials {
  assertKnownOptions(options, READ_OPTIONS, "schedule.billOfMaterials");
  const slice = sliceOf(ctx);
  const missing = slice ? KINDS.filter((k) => !sliceHoldsAll(slice, k)) : [];
  if (missing.length > 0) {
    throw new ScriptReadError(`schedule.billOfMaterials counts every placed part and its submittals: add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds (or set reads: { all: true }).`);
  }
  const opts = kernelOptions("schedule.billOfMaterials", options);
  return onWorking(ctx, "schedule.billOfMaterials", (model) => billOfMaterials(model.elements, opts));
}

/** `documents.billOfMaterialsSchedule`: a live schedule view printing the same rows, with linked cut sheets. Returns its view id. */
export function billOfMaterialsSchedule(ctx: ScriptContext, input: BillOfMaterialsScheduleOptions = {}): string {
  assertKnownOptions(input, SCHEDULE_OPTIONS, "documents.billOfMaterialsSchedule");
  const opts = kernelOptions("documents.billOfMaterialsSchedule", input);
  const definition = onWorking(ctx, "documents.billOfMaterialsSchedule", () =>
    billOfMaterialsScheduleDefinition({ ...(input.name ? { name: input.name } : {}), ...opts }),
  );
  const viewId = input.id ?? ctx.id("bill-of-materials");
  ctx.edit({ type: "create_view", viewId, name: definition.name, viewType: "schedule", props: { scheduleV2: definition } });
  return viewId;
}

/** What `schedule.longLeadTimeline` takes. */
export interface LongLeadTimelineReadOptions {
  /** A type is long-lead when its stored lead time, with its source, is over this. Required: there is no default threshold. */
  readonly longLeadOver: { readonly weeks: number };
  /** Only these families (case-insensitive). Absent: every part type with placed parts. */
  readonly families?: readonly string[];
  /** A status date (YYYY-MM-DD): each dated row then says how many days are left to order and whether it is late. Absent: neither is worked out (the clock is never read). */
  readonly on?: string;
}

/** What `documents.longLeadTimelineSchedule` takes. */
type LongLeadTimelineScheduleOptions = Omit<LongLeadTimelineReadOptions, "on"> & { readonly name?: string; readonly id?: string };

const TIMELINE_OPTIONS = knownOptionKeys<LongLeadTimelineReadOptions>({ longLeadOver: true, families: true, on: true });
const TIMELINE_SCHEDULE_OPTIONS = knownOptionKeys<LongLeadTimelineScheduleOptions>({ longLeadOver: true, families: true, name: true, id: true });

function timelineOptions(helper: string, options: { readonly longLeadOver?: { readonly weeks: number }; readonly families?: readonly string[] }): { longLeadOverWeeks: number; families?: readonly string[] } {
  if (options.longLeadOver === undefined) throw new ScriptRunError(`${helper}: give longLeadOver: { weeks } (a type is long-lead over it). There is no default threshold.`);
  const { longLeadOverWeeks, families } = kernelOptions(helper, options);
  return { longLeadOverWeeks: longLeadOverWeeks as number, ...(families ? { families } : {}) };
}

/**
 * `schedule.longLeadTimeline`: each long-lead type against the 4D stage that first needs it. The need-by
 * date is the planned start of the earliest dated stage holding one of its parts; the order-by date is that
 * date less the stored lead time. A type with no dated stage gets no dates and says why (`undated`).
 */
export function longLeadTimelineRead(ctx: ScriptContext, options: LongLeadTimelineReadOptions): LongLeadTimeline {
  if (options === null || typeof options !== "object") throw new ScriptRunError("schedule.longLeadTimeline: give longLeadOver: { weeks } (a type is long-lead over it).");
  assertKnownOptions(options, TIMELINE_OPTIONS, "schedule.longLeadTimeline");
  const slice = sliceOf(ctx);
  const missing = slice ? [...KINDS, "construction_stage" as const].filter((k) => !sliceHoldsAll(slice, k)) : [];
  if (missing.length > 0) {
    throw new ScriptReadError(`schedule.longLeadTimeline reads every placed part, its type and its 4D stage: add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds (or set reads: { all: true }).`);
  }
  const opts = timelineOptions("schedule.longLeadTimeline", options);
  if (options.on !== undefined && (typeof options.on !== "string" || !isPlannedDate(options.on))) {
    throw new ScriptRunError(`schedule.longLeadTimeline: on must be a date written YYYY-MM-DD, for example 2027-03-15 (got ${JSON.stringify(options.on)}).`);
  }
  return onWorking(ctx, "schedule.longLeadTimeline", (model) => longLeadTimeline(model.elements, { ...opts, ...(options.on !== undefined ? { statusDate: options.on } : {}) }));
}

/** `documents.longLeadTimelineSchedule`: a live schedule of the long-lead types by 4D stage, with need-by and order-by dates. Returns its view id. */
export function longLeadTimelineSchedule(ctx: ScriptContext, input: LongLeadTimelineScheduleOptions): string {
  if (input === null || typeof input !== "object") throw new ScriptRunError("documents.longLeadTimelineSchedule: give longLeadOver: { weeks } (a type is long-lead over it).");
  assertKnownOptions(input, TIMELINE_SCHEDULE_OPTIONS, "documents.longLeadTimelineSchedule");
  const opts = timelineOptions("documents.longLeadTimelineSchedule", input);
  const definition = onWorking(ctx, "documents.longLeadTimelineSchedule", () =>
    longLeadTimelineScheduleDefinition({ ...(input.name ? { name: input.name } : {}), ...opts }),
  );
  const viewId = input.id ?? ctx.id("long-lead-timeline");
  ctx.edit({ type: "create_view", viewId, name: definition.name, viewType: "schedule", props: { scheduleV2: definition } });
  return viewId;
}

export type { LongLeadTimeline, LongLeadTimelineRow, LongLeadUndated } from "@permitzip/bim-kernel";
export type { BillBasis, BillLeadTime, BillOfMaterials, BillOfMaterialsProblem, BillOfMaterialsRow, BillSubmittal, LeadTimeInput } from "@permitzip/bim-kernel";
