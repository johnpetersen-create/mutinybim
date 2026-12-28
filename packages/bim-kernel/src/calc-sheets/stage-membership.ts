import { CALC_OPTION_LENGTH, optionPieces, readOptionPieces } from "../blocks/option-text";
import type { PackRefusal } from "../packs/points";
import { stageAtIds, stageAtRowsInModel, STAGE_AT_LIMIT, type StageAtRow } from "../construction/stage-at";
import type { BimElement, ElementId, ModelState } from "../types";
import type { CalcSheetBuildRequest, CalcSheetTemplateRow } from "./point";
import type { CalcSheetSpec } from "./types";

/**
 * Which construction stage some elements are in now, as a live calculation
 * block (#2350, Showcase G-995). The block stores only the element ids it
 * names; each time the sheet draws or prints it reads their records and their
 * stages' records again with the same rule `schedule.stageAt` uses for a saved
 * revision. Move an element to another stage, rename or reschedule its stage,
 * delete the element, or undo any of that, and the sheet follows.
 *
 * It is the model as it stands, not a saved revision: those live in a model
 * server's history, which a sheet can't read while it draws. The block says so
 * in its own rows; Versions and `schedule.stageAt` read saved
 * revisions.
 *
 * The kernel's own template, so it needs no add-on. Placed by scripts with
 * `schedule.stageBlock` and `documents.placeCalcBlock`.
 */

export const STAGE_MEMBERSHIP_SHEET_ID = "kernel.stage_membership";

/** A block's flat options for `ids` (the ids are one comma-separated string). */
export function stageMembershipSheetOptions(ids: readonly string[]): Readonly<Record<string, string>> {
  const text = ids.join(",");
  return text.length <= CALC_OPTION_LENGTH ? { ids: text } : optionPieces("ids", text);
}

/** The ids back from a block's options, or the reason in words. */
export function stageMembershipIdsFromOptions(options: Readonly<Record<string, unknown>> | undefined): readonly string[] | PackRefusal {
  const pieces = readOptionPieces(options ?? {}, "ids");
  if (pieces !== null && typeof pieces !== "string") return pieces;
  if (pieces !== null && options?.ids !== undefined) return { refused: "Provide either ids or numbered id pieces." };
  const raw = pieces ?? (typeof options?.ids === "string" ? options.ids : "");
  const { assessed, notAssessed } = stageAtIds(raw.split(","));
  if (assessed.length === 0) return { refused: "A stage membership block names the elements it shows (option ids, separated by commas)." };
  if (notAssessed.length > 0) return { refused: `A stage membership block names at most ${STAGE_AT_LIMIT} elements; this one names ${assessed.length + notAssessed.length}.` };
  return assessed;
}

type Elements = Readonly<Record<string, BimElement>>;

function markOf(elements: Elements, id: string): string {
  const el = Object.hasOwn(elements, id) ? elements[id] as (BimElement & { readonly mark?: unknown; readonly name?: unknown }) : undefined;
  if (el && typeof el.mark === "string" && el.mark.trim() !== "") return `${el.mark} (${id})`;
  if (el && typeof el.name === "string" && el.name.trim() !== "") return `${el.name} (${id})`;
  return id;
}

const day = (value: string | undefined) => (value ? value.slice(0, 10) : "—");

function cells(elements: Elements, row: StageAtRow): string[] {
  const label = markOf(elements, row.id);
  switch (row.state) {
    case "absent": return [label, "—", "Not in the model", "—", "—"];
    case "unread": return [label, "—", "Record unreadable", "—", "—"];
    case "unassigned": return [label, row.kind.replaceAll("_", " "), "No stage", "—", "—"];
    case "assigned":
      if (!row.stage) return [label, row.kind.replaceAll("_", " "), `${row.stageId} (stage record unreadable)`, "—", "—"];
      return [label, row.kind.replaceAll("_", " "), row.stage.name, String(row.stage.order), `${day(row.stage.start)} to ${day(row.stage.finish)}`];
  }
}

/** The sheet the block draws for `ids` on `model` (exported for tests and the Showcase). */
export function stageMembershipSheetSpec(model: Pick<ModelState, "elements">, ids: readonly string[]): CalcSheetSpec {
  const elements = model.elements;
  const read = stageAtRowsInModel(elements, ids);
  const assigned = read.rows.filter((r) => r.state === "assigned").length;
  const stageIds = read.rows.flatMap((r) => (r.state === "assigned" ? [r.stageId] : []));
  return {
    template: STAGE_MEMBERSHIP_SHEET_ID,
    title: "Construction stage of the named elements",
    inputs: [{
      key: "assigned", label: "Elements with a stage", unit: "1", bind: { from: "typed", value: assigned },
      basis: `${read.rows.length} named element${read.rows.length === 1 ? "" : "s"}, as they are in the model now; not a saved revision (Versions and schedule.stageAt read those)`,
    }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [],
    sections: [{ title: "Stage of each element", headers: ["Element", "Kind", "Stage", "No.", "Planned"], rows: read.rows.map((r) => cells(elements, r)) }],
    result: { key: "assigned", label: "Elements with a stage" },
    // Every named element and the stages they store, here or not: an edit, a delete or its undo redraws the sheet.
    reads: [...new Set([...read.rows.map((r) => r.id), ...stageIds])] as ElementId[],
  };
}

export const STAGE_MEMBERSHIP_SHEET: CalcSheetTemplateRow = {
  id: STAGE_MEMBERSHIP_SHEET_ID,
  label: "Construction stage of elements",
  discipline: "general",
  // A stage record created later can be the one a named element already stores.
  additionalReads: () => (el) => el.kind === "construction_stage",
  build(model: ModelState, request: CalcSheetBuildRequest) {
    const ids = stageMembershipIdsFromOptions(request.options);
    if ("refused" in ids) return ids;
    return stageMembershipSheetSpec(model, ids);
  },
};
