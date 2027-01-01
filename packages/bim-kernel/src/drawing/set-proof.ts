// SPDX-License-Identifier: Apache-2.0
/**
 * Print Proof across the set, and the drawing index against the set (#2149, slices 2 and 3).
 *
 * `setProof` runs the one-sheet proof (`sheetProof`) over every sheet, or a chosen list, and adds one kind,
 * `callout_unresolved`: a callout whose head prints that its view is on no sheet or gone. `sheetIndexCheck` reads a
 * drawing index (the placed sheet list schedules, or a list supplied from an issued or received set) against the
 * sheets and what their title blocks print. Both are read-only.
 */
import { drawingCaps } from "../annotation/drawing-caps";
import { duplicatePrintedSheetNumberMessage } from "../commands/views";
import { organizationOf } from "../organization/model";
import { evaluateScheduleV2 } from "../schedules/paper";
import { scheduleV1ToV2 } from "../schedules/engine/v1";
import { openScheduleWithFallback } from "../schedules/engine";
import type { ScheduleDefinitionV2 } from "../schedules/definition";
import { SCHEDULE_CATEGORY_CLASSES } from "../registry/builtin";
import { lastRevision } from "../schedules/records";
import { elementsOfKind } from "../store";
import type { ModelState, Sheet, ViewElement } from "../types";
import { sheetsByNumber } from "./set-order";
import { sheetProof, type SheetProofFinding, type SheetProofKind, type SheetProofOptions, type UnresolvedCallout } from "./sheet-proof";

/** The proof's kinds, and the one only set mode adds. */
export type SetProofKind = SheetProofKind | "callout_unresolved";

export interface SetProofFinding extends Omit<SheetProofFinding, "kind"> {
  readonly kind: SetProofKind;
  readonly sheetId: string;
  readonly sheetNumber: string;
}

export interface SetProofSheet {
  readonly sheetId: string;
  readonly sheetNumber: string;
  readonly counts: Readonly<Record<SetProofKind, number>>;
  readonly total: number;
}

export interface SetProofOptions extends Pick<SheetProofOptions, "projectName" | "labelsOnly"> {
  /** Sheet ids to proof. Absent: every sheet. */
  readonly sheetIds?: readonly string[];
}

export interface SetProofResult {
  /** Every sheet proofed, in set order, with its totals per kind. */
  readonly sheets: readonly SetProofSheet[];
  /** Totals per kind over the set. */
  readonly counts: Readonly<Record<SetProofKind, number>>;
  readonly findings: readonly SetProofFinding[];
}

const SET_PROOF_KINDS: readonly SetProofKind[] = ["collision", "tight", "label_off_host", "value_mismatch", "part_mark_omitted", "unit_leak", "title_block_overflow", "viewport_overhang", "viewport_overlap", "schedule_overflow", "note_overhang", "faces_unordered", "moved_label_off_view", "callout_unresolved"];

const zeroCounts = (): Record<SetProofKind, number> => Object.fromEntries(SET_PROOF_KINDS.map((k) => [k, 0])) as Record<SetProofKind, number>;

function liveSheets(model: ModelState, sheetIds?: readonly string[]): readonly Sheet[] {
  const only = sheetIds ? new Set(sheetIds) : null;
  if (only) for (const id of only) if (model.elements[id]?.kind !== "sheet" || model.elements[id]?.deleted) throw new Error(`Sheet ${id} does not exist.`);
  return sheetsByNumber((elementsOfKind(model.elements, "sheet") as readonly Sheet[]).filter((s) => !s.deleted && (!only || only.has(String(s.id)))));
}

function calloutFinding(c: UnresolvedCallout): Omit<SheetProofFinding, "kind"> & { readonly kind: SetProofKind } {
  const what = c.removed ? "a view that was removed" : `view ${c.targetViewId}, which is on no sheet`;
  const prints = c.printed ? `prints "${c.printed}"` : `prints "—" for its sheet (its label is hidden)`;
  return {
    kind: "callout_unresolved",
    ids: c.removed ? [c.calloutId] : [c.calloutId, c.targetViewId],
    at: c.at,
    viewId: c.viewId,
    message: `callout ${c.calloutId} in view ${c.viewId} points at ${what}: it ${prints}. Place the view on a sheet, point the callout at another view, or remove it.`,
  };
}

/**
 * Print Proof over the set: `sheetProof` on each sheet (every sheet, or `sheetIds`), plus `callout_unresolved` for
 * each callout whose head prints that its view is on no sheet or gone. Totals per kind and per sheet.
 */
export function setProof(model: ModelState, opts: SetProofOptions = {}): SetProofResult {
  const sheets: SetProofSheet[] = [];
  const findings: SetProofFinding[] = [];
  const counts = zeroCounts();
  for (const sheet of liveSheets(model, opts.sheetIds)) {
    const r = sheetProof(model, sheet.id, {
      ...(opts.projectName !== undefined ? { projectName: opts.projectName } : {}),
      ...(opts.labelsOnly ? { labelsOnly: true } : { callouts: true }),
    });
    const own = zeroCounts();
    const add = (f: Omit<SheetProofFinding, "kind"> & { readonly kind: SetProofKind }) => {
      findings.push({ ...f, sheetId: r.sheetId, sheetNumber: r.sheetNumber });
      own[f.kind] += 1;
      counts[f.kind] += 1;
    };
    for (const f of r.findings) add(f);
    for (const c of r.callouts ?? []) add(calloutFinding(c));
    sheets.push({ sheetId: r.sheetId, sheetNumber: r.sheetNumber, counts: own, total: Object.values(own).reduce((a, b) => a + b, 0) });
  }
  return { sheets, counts, findings };
}

// ── The drawing index ────────────────────────────────────────────────────────

/** One line of a drawing index: the sheet number, and the title and revision it lists if any. */
export interface SheetIndexEntry {
  readonly number: string;
  readonly title?: string;
  readonly revision?: string;
}

export type SheetIndexFindingKind = "not_in_set" | "not_in_index" | "title_differs" | "revision_differs" | "number_format";

export interface SheetIndexFinding {
  readonly kind: SheetIndexFindingKind;
  /** The sheet number as the index lists it; null for a sheet the index leaves out. */
  readonly indexNumber: string | null;
  /** The sheet it was matched to; null for an index line no sheet matches. */
  readonly sheetId: string | null;
  readonly sheetNumber: string | null;
  /** What the index lists, and what the sheet's title block prints, for the field compared. */
  readonly index?: string;
  readonly printed?: string;
  readonly message: string;
}

export interface SheetIndexCheckOptions {
  /** A list from an issued or received set. Absent: the rows of `scheduleIds`, or of every placed sheet list schedule. */
  readonly entries?: readonly SheetIndexEntry[];
  /** Sheet list schedule view ids to read as the index. */
  readonly scheduleIds?: readonly string[];
  /** The set to compare with: sheet ids. Absent: every sheet. */
  readonly sheetIds?: readonly string[];
}

export interface SheetIndexCheckResult {
  /** Where the index came from: a supplied list, or sheet list schedules (with the sheets they print on). */
  readonly source: "list" | "schedule";
  readonly schedules: readonly { readonly scheduleId: string; readonly name: string; readonly placedOn: readonly string[] }[];
  readonly entries: number;
  readonly sheets: number;
  readonly findings: readonly SheetIndexFinding[];
  readonly counts: Readonly<Record<SheetIndexFindingKind, number>>;
}

function storedDefinition(view: ViewElement): ScheduleDefinitionV2 | null {
  const props = view.props;
  if (props?.scheduleV2) return props.scheduleV2.presentation.kind === "form" ? null : props.scheduleV2;
  if (props?.schedule) return scheduleV1ToV2(props.schedule);
  return null;
}

function listsSheets(def: ScheduleDefinitionV2): boolean {
  return def.source.kind === "classes" && def.source.classes.includes(SCHEDULE_CATEGORY_CLASSES.sheet_list);
}

/** Sheet numbers that differ only by case, spaces, dashes, dots or leading zeros read as the same sheet. */
const numberKey = (n: string): string => n.toUpperCase().replace(/[\s.\-_]+/g, "").replace(/(^|[A-Z])0+(?=\d)/g, "$1");
/** Title blocks print the title in capitals; compare without case and runs of spaces. */
const textKey = (s: string): string => s.trim().replace(/\s+/g, " ").toUpperCase();

/**
 * Read a drawing index against the set. Each index line is matched to a sheet by number: exactly, else by a number
 * that differs only in format (`number_format`, a note). Kinds: `not_in_set` (an index line no sheet has),
 * `not_in_index` (a sheet the index leaves out), `title_differs` and `revision_differs` (against what the sheet's title
 * block prints: its title, in capitals, and its latest revision). An index line with no title or revision is not
 * compared on that field. For sheet lists, use the evaluated cells, including formulas and the list's filters.
 */
export function sheetIndexCheck(model: ModelState, opts: SheetIndexCheckOptions = {}): SheetIndexCheckResult {
  const sheets = liveSheets(model, opts.sheetIds);
  const dupNumber = duplicatePrintedSheetNumberMessage(sheets);
  if (dupNumber) throw new Error(dupNumber);
  const printed = organizationOf(model).printCapitals ? drawingCaps : (text: string) => text;
  const placedOn = new Map<string, string[]>();
  const numberOf = new Map((elementsOfKind(model.elements, "sheet") as readonly Sheet[]).filter((s) => !s.deleted).map((s) => [String(s.id), s.number]));
  for (const vp of elementsOfKind(model.elements, "viewport")) {
    const n = vp.deleted ? undefined : numberOf.get(String(vp.sheetId));
    if (n === undefined) continue;
    placedOn.set(String(vp.viewId), [...new Set([...(placedOn.get(String(vp.viewId)) ?? []), n])].sort());
  }
  const schedules: { scheduleId: string; name: string; placedOn: readonly string[] }[] = [];
  let entries: SheetIndexEntry[];
  if (opts.entries) {
    entries = opts.entries.map((e) => ({ ...e, number: e.number.trim() }));
  } else {
    const ids = opts.scheduleIds ?? (elementsOfKind(model.elements, "view") as readonly ViewElement[])
      .filter((v) => !v.deleted && v.viewType === "schedule" && (placedOn.get(String(v.id))?.length ?? 0) > 0 && (() => { const d = storedDefinition(v); return !!d && listsSheets(d); })())
      .map((v) => String(v.id));
    if (ids.length === 0) throw new Error("No sheet list schedule is placed on a sheet. Place one, or supply the index as a list.");
    const listed = new Set<string>();
    entries = [];
    for (const id of ids) {
      const view = model.elements[id];
      if (view?.kind !== "view" || view.deleted || view.viewType !== "schedule") throw new Error(`${id} is not a schedule view.`);
      const def = storedDefinition(view);
      if (!def || !listsSheets(def)) throw new Error(`${view.name} is not a sheet list schedule.`);
      const rows = openScheduleWithFallback(model, def, { viewId: view.id, revision: model.revision }).rows();
      const table = evaluateScheduleV2(rows, def, model.settings?.unitSystem);
      // Field paths survive a renamed heading. Computed cells use the column id, or the printed heading.
      const column = (labels: readonly string[]) => {
        const matches = (key: string | null) => !!key && labels.includes(key.trim().toLowerCase().replace(/[_-]/g, " "));
        const index = table.columnKeys?.findIndex(matches) ?? -1;
        return index >= 0 ? index : table.headings.findIndex(matches);
      };
      const number = column(["number", "sheet number", "sheet no.", "sheet no"]);
      const title = column(["name", "title", "sheet name", "sheet title"]);
      const revision = column(["revision", "rev", "rev."]);
      if (number < 0) throw new Error(`${view.name} has no sheet number column to check.`);
      for (const [i, cells] of table.rows.entries()) {
        if ((table.rowStyles?.[i] ?? "item") !== "item") continue;
        const entry = {
          number: printed(cells[number] ?? "").trim(),
          ...(title >= 0 ? { title: printed(cells[title] ?? "") } : {}),
          ...(revision >= 0 ? { revision: printed(cells[revision] ?? "") } : {}),
        };
        // Multiple placements can repeat a sheet. Keep different printed values for the same sheet.
        const key = JSON.stringify([table.elementIds[i], entry]);
        if (listed.has(key)) continue;
        listed.add(key);
        entries.push(entry);
      }
      schedules.push({ scheduleId: view.id, name: view.name, placedOn: placedOn.get(view.id) ?? [] });
    }
  }

  const findings: SheetIndexFinding[] = [];
  const byNumber = new Map(sheets.map((s) => [s.number.trim(), s]));
  const byKey = new Map<string, Sheet[]>();
  for (const s of sheets) byKey.set(numberKey(s.number), [...(byKey.get(numberKey(s.number)) ?? []), s]);
  const matched = new Set<string>();
  const exact = new Set(entries.map((e) => e.number));
  for (const e of entries) {
    let sheet = byNumber.get(e.number);
    if (!sheet) {
      // A loose match only to a sheet no index line names exactly.
      sheet = (byKey.get(numberKey(e.number)) ?? []).find((s) => !exact.has(s.number.trim()) && !matched.has(s.id));
      if (sheet) {
        findings.push({ kind: "number_format", indexNumber: e.number, sheetId: sheet.id, sheetNumber: sheet.number, index: e.number, printed: sheet.number, message: `the index lists ${e.number}; the sheet is numbered ${sheet.number}` });
      }
    }
    if (!sheet) {
      findings.push({ kind: "not_in_set", indexNumber: e.number, sheetId: null, sheetNumber: null, message: `the index lists ${e.number}${e.title ? ` "${e.title}"` : ""}, but no sheet in the set has that number` });
      continue;
    }
    matched.add(sheet.id);
    const title = textKey(sheet.title);
    if (e.title !== undefined && textKey(e.title) !== title) {
      findings.push({ kind: "title_differs", indexNumber: e.number, sheetId: sheet.id, sheetNumber: sheet.number, index: e.title, printed: title, message: `the index titles ${e.number} "${e.title}"; its title block prints "${title}"` });
    }
    const rev = printed(lastRevision(sheet.props?.revisions)?.number ?? "");
    if (e.revision !== undefined && e.revision.trim() !== rev.trim()) {
      findings.push({ kind: "revision_differs", indexNumber: e.number, sheetId: sheet.id, sheetNumber: sheet.number, index: e.revision, printed: rev, message: `the index lists ${e.number} at revision "${e.revision}"; its title block's latest revision is ${rev ? `"${rev}"` : "none"}` });
    }
  }
  for (const s of sheets) {
    if (!matched.has(s.id)) findings.push({ kind: "not_in_index", indexNumber: null, sheetId: s.id, sheetNumber: s.number, printed: textKey(s.title), message: `sheet ${s.number} "${textKey(s.title)}" is in the set but not in the index` });
  }
  const counts: Record<SheetIndexFindingKind, number> = { not_in_set: 0, not_in_index: 0, title_differs: 0, revision_differs: 0, number_format: 0 };
  for (const f of findings) counts[f.kind] += 1;
  return { source: opts.entries ? "list" : "schedule", schedules, entries: entries.length, sheets: sheets.length, findings, counts };
}
