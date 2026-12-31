import {
  billOfMaterials,
  billOfMaterialsScheduleDefinition,
  isPlannedDate,
  longLeadTimeline,
  longLeadTimelineScheduleDefinition,
  runBillOfMaterialsScheduleDefinition,
  runProductValues,
  type BillOfMaterials,
  type BillOfMaterialsOptions,
  type LongLeadTimeline,
  type RunProductInput,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onWorking, sliceOf } from "./working";

/**
 * The bill of materials by product type (#2285), as a read and as a live
 * schedule. Both read the same stored values: the type's manufacturer, model,
 * cut sheet, explicit selection state (`"allowance"` or `"generic"`), its
 * submittals, and the lead time a person stored on it with `parts.setLeadTime`.
 * Nothing is guessed: a type with no manufacturer reads "Generic, not selected"
 * (or "Allowance, not selected" when marked as an allowance) and only a stored
 * lead time with its source can flag a type long-lead.
 */

/** What `schedule.billOfMaterials` and `documents.billOfMaterialsSchedule` take. */
export interface BillOfMaterialsReadOptions {
  /** Flag a type long-lead when its stored lead time is over this. Absent: nothing is flagged. */
  readonly longLeadOver?: { readonly weeks: number };
  /** Only these families (case-insensitive). Absent: every part type with placed parts. */
  readonly families?: readonly string[];
  /**
   * Also list runs bought by length (busway, cable tray, duct, pipe): one row per system (or per `(system, size)`
   * when per-size products are stored with `routes.setSystemProduct`), with the centreline length and stored product.
   * `systemKinds`: only those kinds (`electrical.busway_path`). Absent: no runs.
   */
  readonly runs?: { readonly systemKinds?: readonly string[] };
}

/** What `documents.billOfMaterialsSchedule` takes. */
type BillOfMaterialsScheduleOptions = Omit<BillOfMaterialsReadOptions, "runs"> & { readonly runs?: never; readonly name?: string; readonly id?: string };

const THRESHOLD_OPTIONS = knownOptionKeys<NonNullable<BillOfMaterialsReadOptions["longLeadOver"]>>({ weeks: true });
const READ_OPTIONS = knownOptionKeys<BillOfMaterialsReadOptions>({ longLeadOver: true, families: true, runs: true });
const RUNS_OPTIONS = knownOptionKeys<NonNullable<BillOfMaterialsReadOptions["runs"]>>({ systemKinds: true });
const SCHEDULE_OPTIONS = knownOptionKeys<BillOfMaterialsScheduleOptions>({ longLeadOver: true, families: true, runs: true, name: true, id: true });

const KINDS = ["part", "part_type", "submittal"] as const;
const RUN_KINDS = ["run_segment", "mep_system"] as const;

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

function kindsList(helper: string, value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((k) => typeof k !== "string")) throw new ScriptRunError(`${helper}: systemKinds must be a list of system kinds, for example ["electrical.busway_path"].`);
  return value as readonly string[];
}

function runsOption(helper: string, runs: BillOfMaterialsReadOptions["runs"]): { systemKinds?: readonly string[] } | undefined {
  if (runs === undefined) return undefined;
  if (runs === null || typeof runs !== "object" || Array.isArray(runs)) throw new ScriptRunError(`${helper}: runs must be an object, for example runs: { systemKinds: ["electrical.busway_path"] } (or runs: {} for every run).`);
  assertKnownOptions(runs, RUNS_OPTIONS, `${helper}.runs`);
  const systemKinds = kindsList(`${helper}.runs`, runs.systemKinds);
  return systemKinds ? { systemKinds } : {};
}

/** `schedule.billOfMaterials`: one row per part type with placed parts, with counts, product, cut sheet, basis, submittals and lead time. */
export function billOfMaterialsRead(ctx: ScriptContext, options: BillOfMaterialsReadOptions = {}): BillOfMaterials {
  assertKnownOptions(options, READ_OPTIONS, "schedule.billOfMaterials");
  const slice = sliceOf(ctx);
  const missing = slice ? KINDS.filter((k) => !sliceHoldsAll(slice, k)) : [];
  if (missing.length > 0) {
    throw new ScriptReadError(`schedule.billOfMaterials counts every placed part and its submittals: add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds (or set reads: { all: true }).`);
  }
  const runs = runsOption("schedule.billOfMaterials", options.runs);
  const missingRuns = slice && runs ? RUN_KINDS.filter((k) => !sliceHoldsAll(slice, k)) : [];
  if (missingRuns.length > 0) {
    throw new ScriptReadError(`schedule.billOfMaterials with runs measures every run and reads its system: add ${missingRuns.map((k) => `"${k}"`).join(", ")} to reads.kinds (or set reads: { all: true }).`);
  }
  const opts = kernelOptions("schedule.billOfMaterials", options);
  return onWorking(ctx, "schedule.billOfMaterials", (model) => billOfMaterials(model.elements, { ...opts, ...(runs ? { runs } : {}) }));
}

/** `documents.billOfMaterialsSchedule`: a live schedule view printing the same rows, with linked cut sheets. Returns its view id. */
export function billOfMaterialsSchedule(ctx: ScriptContext, input: BillOfMaterialsScheduleOptions = {}): string {
  assertKnownOptions(input, SCHEDULE_OPTIONS, "documents.billOfMaterialsSchedule");
  if (input.runs !== undefined) throw new ScriptRunError("documents.billOfMaterialsSchedule lists part types by count. For runs by length, use documents.runBillOfMaterialsSchedule.");
  const opts = kernelOptions("documents.billOfMaterialsSchedule", input);
  const definition = onWorking(ctx, "documents.billOfMaterialsSchedule", () =>
    billOfMaterialsScheduleDefinition({ ...(input.name ? { name: input.name } : {}), ...opts }),
  );
  const viewId = input.id ?? ctx.id("bill-of-materials");
  ctx.edit({ type: "create_view", viewId, name: definition.name, viewType: "schedule", props: { scheduleV2: definition } });
  return viewId;
}

/** What `documents.runBillOfMaterialsSchedule` takes. */
export interface RunBillOfMaterialsScheduleOptions {
  /** LONG LEAD marks a system (or `(system, size)` when `bySize` is true) whose stored lead time, with its source, is over this. Absent: no LONG LEAD column. */
  readonly longLeadOver?: { readonly weeks: number };
  /** Only systems of these kinds (`electrical.busway_path`). Absent: every run. */
  readonly systemKinds?: readonly string[];
  /** Group by `(system, size)` so systems with per-size product overrides show one row per nominal size. Absent/false: one row per system. */
  readonly bySize?: boolean;
  readonly name?: string;
  readonly id?: string;
}

const RUN_SCHEDULE_OPTIONS = knownOptionKeys<RunBillOfMaterialsScheduleOptions>({ longLeadOver: true, systemKinds: true, bySize: true, name: true, id: true });

/** `documents.runBillOfMaterialsSchedule`: a live schedule of runs by length, one row per system (or per `(system, size)` with `bySize: true`), with the product stored on the system. Returns its view id. */
export function runBillOfMaterialsSchedule(ctx: ScriptContext, input: RunBillOfMaterialsScheduleOptions = {}): string {
  const helper = "documents.runBillOfMaterialsSchedule";
  assertKnownOptions(input, RUN_SCHEDULE_OPTIONS, helper);
  if (input.bySize !== undefined && typeof input.bySize !== "boolean") {
    throw new ScriptRunError(`${helper}: bySize must be true or false.`);
  }
  const { longLeadOverWeeks } = kernelOptions(helper, { ...(input.longLeadOver ? { longLeadOver: input.longLeadOver } : {}) });
  const systemKinds = kindsList(helper, input.systemKinds);
  const definition = onWorking(ctx, helper, () =>
    runBillOfMaterialsScheduleDefinition({
      ...(input.name ? { name: input.name } : {}),
      ...(longLeadOverWeeks !== undefined ? { longLeadOverWeeks } : {}),
      ...(systemKinds ? { systemKinds } : {}),
      ...(input.bySize !== undefined ? { bySize: input.bySize } : {}),
    }),
  );
  const viewId = input.id ?? ctx.id("run-bill-of-materials");
  ctx.edit({ type: "create_view", viewId, name: definition.name, viewType: "schedule", props: { scheduleV2: definition } });
  return viewId;
}

const PRODUCT_OPTIONS = knownOptionKeys<RunProductInput>({ size: true, manufacturer: true, model: true, cutSheet: true, leadTime: true, selectionState: true });
const LEAD_OPTIONS = knownOptionKeys<NonNullable<RunProductInput["leadTime"]>>({ weeks: true, source: true, basis: true });

/**
 * `routes.setSystemProduct`: store the product a system's runs are bought as (busway, tray, duct, pipe):
 * manufacturer, model, cut sheet, explicit selection state (`"allowance"` or `"generic"`), and a lead time
 * with its source. Give `size` (for example `'8"x5"'`) to store a per-size product override within the
 * system. A field left out keeps what is stored; null clears it. A lead time with no source, or
 * `"allowance"` alongside a manufacturer/model, is refused. One undo step.
 */
export function setSystemProduct(ctx: ScriptContext, systemId: string, input: RunProductInput): { readonly systemId: string } {
  const helper = "routes.setSystemProduct";
  if (input === null || typeof input !== "object") throw new ScriptRunError(`${helper}: give { manufacturer, model, cutSheet, leadTime: { weeks, source }, selectionState, size }.`);
  assertKnownOptions(input, PRODUCT_OPTIONS, helper);
  if (input.leadTime) assertKnownOptions(input.leadTime, LEAD_OPTIONS, `${helper}.leadTime`);
  const found = onWorking(ctx, helper, (model) => {
    const el = model.elements[systemId];
    if (el?.kind !== "mep_system") throw new ScriptRunError(`${helper}: ${systemId} is not a system in the model (add "mep_system" to reads.kinds).`);
    return { name: el.name, values: el.values };
  });
  let values;
  try {
    values = runProductValues(input, found.values);
  } catch (err) {
    throw new ScriptRunError(`${helper}: ${found.name}: ${err instanceof Error ? err.message : String(err)}.`);
  }
  ctx.edit({ type: "set_element_values", elementIds: [systemId], values });
  return { systemId };
}

/** What `schedule.longLeadTimeline` takes. */
export interface LongLeadTimelineReadOptions {
  /** An item is long-lead when its stored lead time, with its source, is over this. Required: there is no default threshold. */
  readonly longLeadOver: { readonly weeks: number };
  /** Only these part families (case-insensitive). Empty list excludes parts. Absent: every part type with placed parts. */
  readonly families?: readonly string[];
  /** Also include long-lead runs bought by length (`{}` for every run system, or `{ systemKinds }` for only those kinds). Absent: parts only. */
  readonly runs?: { readonly systemKinds?: readonly string[] };
  /** A status date (YYYY-MM-DD): each dated row then says how many days are left to order and whether it is late. Absent: neither is worked out (the clock is never read). */
  readonly on?: string;
}

/** What `documents.longLeadTimelineSchedule` takes. */
type LongLeadTimelineScheduleOptions = Omit<LongLeadTimelineReadOptions, "on"> & { readonly name?: string; readonly id?: string };

const TIMELINE_OPTIONS = knownOptionKeys<LongLeadTimelineReadOptions>({ longLeadOver: true, families: true, runs: true, on: true });
const TIMELINE_SCHEDULE_OPTIONS = knownOptionKeys<LongLeadTimelineScheduleOptions>({ longLeadOver: true, families: true, runs: true, name: true, id: true });

function timelineOptions(
  helper: string,
  options: { readonly longLeadOver?: { readonly weeks: number }; readonly families?: readonly string[]; readonly runs?: { readonly systemKinds?: readonly string[] } },
): { longLeadOverWeeks: number; families?: readonly string[]; runs?: { readonly systemKinds?: readonly string[] } } {
  if (options.longLeadOver === undefined) throw new ScriptRunError(`${helper}: give longLeadOver: { weeks } (a type is long-lead over it). There is no default threshold.`);
  const { longLeadOverWeeks, families } = kernelOptions(helper, options);
  const runs = runsOption(helper, options.runs);
  return { longLeadOverWeeks: longLeadOverWeeks as number, ...(families ? { families } : {}), ...(runs ? { runs } : {}) };
}

/**
 * `schedule.longLeadTimeline`: each long-lead type — and, with `runs`, each long-lead run system (or `(system, size)` product) —
 * against the 4D stage that first needs it. The need-by date is the planned start of the earliest dated stage holding one of its
 * parts or run segments; the order-by date is that date less the stored lead time. An item with no dated stage gets no dates and
 * says why (`undated`).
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
  const missingRuns = slice && opts.runs ? RUN_KINDS.filter((k) => !sliceHoldsAll(slice, k)) : [];
  if (missingRuns.length > 0) {
    throw new ScriptReadError(`schedule.longLeadTimeline with runs measures every run and reads its system: add ${missingRuns.map((k) => `"${k}"`).join(", ")} to reads.kinds (or set reads: { all: true }).`);
  }
  if (options.on !== undefined && (typeof options.on !== "string" || !isPlannedDate(options.on))) {
    throw new ScriptRunError(`schedule.longLeadTimeline: on must be a date written YYYY-MM-DD, for example 2027-03-15 (got ${JSON.stringify(options.on)}).`);
  }
  return onWorking(ctx, "schedule.longLeadTimeline", (model) => longLeadTimeline(model.elements, { ...opts, ...(options.on !== undefined ? { statusDate: options.on } : {}) }));
}

/** `documents.longLeadTimelineSchedule`: a live schedule of long-lead types (and, with `runs`, long-lead runs by length) by 4D stage, with need-by and order-by dates. Returns its view id. */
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
export type { BillBasis, BillLeadTime, BillOfMaterials, BillOfMaterialsProblem, BillOfMaterialsRow, BillOfMaterialsRunRow, BillRunSize, BillRunSubmittal, BillSubmittal, LeadTimeInput, ProductSelectionInput, ProductSelectionState, RunProductInput } from "@permitzip/bim-kernel";
