import {
  billOfMaterials,
  billOfMaterialsScheduleDefinition,
  type BillOfMaterials,
  type BillOfMaterialsOptions,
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

const READ_OPTIONS = knownOptionKeys<BillOfMaterialsReadOptions>({ longLeadOver: true, families: true });
const SCHEDULE_OPTIONS = knownOptionKeys<BillOfMaterialsScheduleOptions>({ longLeadOver: true, families: true, name: true, id: true });

const KINDS = ["part", "part_type", "submittal"] as const;

function kernelOptions(helper: string, options: BillOfMaterialsReadOptions): BillOfMaterialsOptions {
  const weeks = options.longLeadOver?.weeks;
  if (options.longLeadOver !== undefined && (typeof weeks !== "number" || !Number.isFinite(weeks) || weeks < 0)) {
    throw new ScriptRunError(`${helper}: longLeadOver.weeks must be a number of weeks, 0 or more.`);
  }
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

export type { BillBasis, BillLeadTime, BillOfMaterials, BillOfMaterialsProblem, BillOfMaterialsRow, BillSubmittal, LeadTimeInput } from "@permitzip/bim-kernel";
