// SPDX-License-Identifier: Apache-2.0
import {
  assetHandoverWorkbook,
  assetRegister,
  assetRegisterOptionsProblem,
  assetRegisterScheduleDefinition,
  type AssetHandoverWorkbook,
  type AssetRegister,
  type AssetRegisterOptions,
  type AssetRegisterProcurementOptions,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onWorking, sliceOf } from "./working";

/**
 * The asset register for handover (#2263), as a read and as a live schedule.
 * Both read the same values: the part type's product, warranty, life and
 * maintenance (`parts.setAssetCare`), a unit's own warranty start
 * (`parts.setWarrantyStart`), the space found by location, the systems of
 * the runs joined to the part and the power feeder chain its served-from
 * circuit gives it. Each read value says where it came from, and
 * a missing one is counted, never left blank or guessed.
 */

/** Filters for `schedule.assetRegister`, `schedule.assetHandover` and `documents.assetRegisterSchedule`. Each list: omitted means no limit, empty takes nothing. */
export type AssetRegisterReadOptions = AssetRegisterOptions;

/** The kinds the register reads in full: without one, a space or system would read missing when it isn't. */
const KINDS = ["part", "part_type", "level", "space", "room", "run_segment", "run_fitting", "mep_system", "service_link"] as const;
/** Extra kinds read when `includeProcurement` is enabled so submittals and 4D stages never read missing. */
const PROCUREMENT_KINDS = ["submittal", "construction_stage"] as const;

type ScheduleOptions = Omit<AssetRegisterReadOptions, "commissioningTemplates"> & { readonly name?: string; readonly id?: string };
const filters = { categories: true, families: true, spaces: true, includeProcurement: true } as const;
const READ_OPTIONS = knownOptionKeys<AssetRegisterReadOptions>({ ...filters, commissioningTemplates: true });
const SCHEDULE_OPTIONS = knownOptionKeys<ScheduleOptions>({ ...filters, name: true, id: true });
const PROCUREMENT_OPTIONS = knownOptionKeys<AssetRegisterProcurementOptions>({ longLeadOverWeeks: true, statusDate: true, atRiskWindowDays: true });

function checked(helper: string, options: AssetRegisterReadOptions, keys: ReadonlySet<string>): AssetRegisterOptions {
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new ScriptRunError(`${helper}: give the options as an object ({ categories, families, spaces, includeProcurement }).`);
  assertKnownOptions(options, keys, helper);
  const proc = options.includeProcurement;
  if (proc !== undefined && proc !== null && typeof proc === "object" && !Array.isArray(proc)) {
    assertKnownOptions(proc, PROCUREMENT_OPTIONS, `${helper}.includeProcurement`);
  }
  const problem = assetRegisterOptionsProblem(options);
  if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
  return {
    ...(options.categories !== undefined ? { categories: options.categories } : {}),
    ...(options.families !== undefined ? { families: options.families } : {}),
    ...(options.spaces !== undefined ? { spaces: options.spaces } : {}),
    ...(options.commissioningTemplates !== undefined ? { commissioningTemplates: options.commissioningTemplates } : {}),
    ...(options.includeProcurement !== undefined ? { includeProcurement: options.includeProcurement } : {}),
  };
}

/** Read the register for `helper`, refusing a slice that would make a value read missing that the model holds. */
function readRegister(ctx: ScriptContext, helper: string, options: AssetRegisterReadOptions): AssetRegister {
  const opts = checked(helper, options, READ_OPTIONS);
  const slice = sliceOf(ctx);
  if (slice?.areaOnly) {
    throw new ScriptReadError(`${helper} reads each part's type, level, space and systems across the whole model, and this script read only a level or zone of it: run it again without a level or zone, so nothing reads missing that the model holds.`);
  }
  const requiredKinds = opts.includeProcurement ? [...KINDS, ...PROCUREMENT_KINDS] : [...KINDS];
  const missing = slice ? requiredKinds.filter((k) => !sliceHoldsAll(slice, k)) : [];
  if (missing.length > 0) {
    throw new ScriptReadError(`${helper} reads each part's type, level, space and systems${opts.includeProcurement ? ", plus submittals and construction stages for procurement" : ""}: add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds (or set reads: { all: true }), so nothing reads missing that the model holds.`);
  }
  return onWorking(ctx, helper, (model) => assetRegister(model.elements, opts));
}

/** `schedule.assetRegister`: one row per placed part the filter takes, each value with its basis, and the missing counts. */
export function assetRegisterRead(ctx: ScriptContext, options: AssetRegisterReadOptions = {}): AssetRegister {
  return readRegister(ctx, "schedule.assetRegister", options);
}

/**
 * `schedule.assetHandover`: the same register laid out as a handover workbook's
 * sheets (Contents, Type, Component, System, Job, Gaps), COBie-shaped column
 * names, MISSING for each value the model doesn't hold. Cells only: the CLI's
 * `export asset-register` writes them as an .xlsx file.
 */
export function assetHandoverRead(ctx: ScriptContext, options: AssetRegisterReadOptions = {}): AssetHandoverWorkbook {
  return assetHandoverWorkbook(readRegister(ctx, "schedule.assetHandover", options));
}

/** `documents.assetRegisterSchedule`: a live schedule view printing the same rows, MISSING for each value not held. Returns its view id. */
export function assetRegisterSchedule(ctx: ScriptContext, input: ScheduleOptions = {}): string {
  const opts = checked("documents.assetRegisterSchedule", input, SCHEDULE_OPTIONS);
  if (input.name !== undefined && (typeof input.name !== "string" || input.name.trim() === "")) throw new ScriptRunError("documents.assetRegisterSchedule: name must be words.");
  const definition = onWorking(ctx, "documents.assetRegisterSchedule", () =>
    assetRegisterScheduleDefinition({ ...(input.name ? { name: input.name.trim() } : {}), ...opts }),
  );
  const viewId = input.id ?? ctx.id("asset-register");
  ctx.edit({ type: "create_view", viewId, name: definition.name, viewType: "schedule", props: { scheduleV2: definition } });
  return viewId;
}

export type {
  AssetHandoverCell, AssetHandoverSheet, AssetHandoverWorkbook,
  AssetBasis, AssetCareInput, AssetCommissioningStatus, AssetCommissioningSummary, AssetProcurementUrgency, AssetRegister, AssetRegisterField, AssetRegisterProblem, AssetRegisterProcurementOptions, AssetRegisterProcurementSummary, AssetRegisterRow, AssetRegisterRowProcurement, AssetFeedStep, AssetSpace, AssetSystem, AssetValue, MaintenanceTask,
} from "@permitzip/bim-kernel";
