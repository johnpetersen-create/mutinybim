// SPDX-License-Identifier: Apache-2.0
import {
  assetRegister,
  assetRegisterOptionsProblem,
  assetRegisterScheduleDefinition,
  type AssetRegister,
  type AssetRegisterOptions,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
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

/** What `schedule.assetRegister` and `documents.assetRegisterSchedule` take. Each list: omitted means no limit, empty takes nothing. */
export type AssetRegisterReadOptions = AssetRegisterOptions;

/** The kinds the register reads in full: without one, a space or system would read missing when it isn't. */
const KINDS = ["part", "part_type", "level", "space", "room", "run_segment", "run_fitting", "mep_system", "service_link"] as const;

function checked(helper: string, options: AssetRegisterReadOptions): AssetRegisterOptions {
  if (options === null || typeof options !== "object") throw new ScriptRunError(`${helper}: give the options as an object ({ categories, families, spaces }).`);
  const unknown = Object.keys(options).filter((k) => !["categories", "families", "spaces", "name", "id"].includes(k));
  if (unknown.length) throw new ScriptRunError(`${helper}: ${unknown.join(", ")} isn't an option; use categories, families or spaces.`);
  const problem = assetRegisterOptionsProblem(options);
  if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
  return {
    ...(options.categories !== undefined ? { categories: options.categories } : {}),
    ...(options.families !== undefined ? { families: options.families } : {}),
    ...(options.spaces !== undefined ? { spaces: options.spaces } : {}),
  };
}

/** `schedule.assetRegister`: one row per placed part the filter takes, each value with its basis, and the missing counts. */
export function assetRegisterRead(ctx: ScriptContext, options: AssetRegisterReadOptions = {}): AssetRegister {
  const opts = checked("schedule.assetRegister", options);
  const slice = sliceOf(ctx);
  if (slice?.areaOnly) {
    throw new ScriptReadError("schedule.assetRegister reads each part's type, level, space and systems across the whole model, and this script read only a level or zone of it: run it again without a level or zone, so nothing reads missing that the model holds.");
  }
  const missing = slice ? KINDS.filter((k) => !sliceHoldsAll(slice, k)) : [];
  if (missing.length > 0) {
    throw new ScriptReadError(`schedule.assetRegister reads each part's type, level, space and systems: add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds (or set reads: { all: true }), so nothing reads missing that the model holds.`);
  }
  return onWorking(ctx, "schedule.assetRegister", (model) => assetRegister(model.elements, opts));
}

/** `documents.assetRegisterSchedule`: a live schedule view printing the same rows, MISSING for each value not held. Returns its view id. */
export function assetRegisterSchedule(ctx: ScriptContext, input: AssetRegisterReadOptions & { readonly name?: string; readonly id?: string } = {}): string {
  const opts = checked("documents.assetRegisterSchedule", input);
  if (input.name !== undefined && (typeof input.name !== "string" || input.name.trim() === "")) throw new ScriptRunError("documents.assetRegisterSchedule: name must be words.");
  const definition = onWorking(ctx, "documents.assetRegisterSchedule", () =>
    assetRegisterScheduleDefinition({ ...(input.name ? { name: input.name.trim() } : {}), ...opts }),
  );
  const viewId = input.id ?? ctx.id("asset-register");
  ctx.edit({ type: "create_view", viewId, name: definition.name, viewType: "schedule", props: { scheduleV2: definition } });
  return viewId;
}

export type {
  AssetBasis, AssetCareInput, AssetRegister, AssetRegisterField, AssetRegisterProblem, AssetRegisterRow, AssetFeedStep, AssetSpace, AssetSystem, AssetValue, MaintenanceTask,
} from "@permitzip/bim-kernel";
