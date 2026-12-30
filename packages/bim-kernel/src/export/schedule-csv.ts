// SPDX-License-Identifier: Apache-2.0
import { registerBuiltinExportTarget, ExportTargetError, type ExportTargetDef, type ExportTargetInput, type ExportTargetOutput, type ExportTargetReportOutput } from "./target-point";
import { utf8Bytes } from "@permitzip/bim-authorship";
import { ScheduleCsvExportError, scheduleCsvDefinitionOf, scheduleCsvViewOf, writeScheduleCsv, type ScheduleCsvExport } from "../schedules/engine/csv-export";
import { ScheduleDefinitionError } from "../schedules/engine/types";

/** The schedule a `view` scope names, written as CSV, or a refusal in words. */
function fileOf(input: ExportTargetInput): { readonly file: ScheduleCsvExport; readonly viewName: string } {
  if (input.scope.kind !== "view") throw new ExportTargetError(`A CSV is written from one schedule view: scope: { view: "<schedule id or name>" }. Nothing was written.`);
  try {
    const view = scheduleCsvViewOf(input.model, input.scope.viewId);
    const def = scheduleCsvDefinitionOf(view);
    return { file: writeScheduleCsv(input.model, def, { viewId: view.id, phase: { ...(view.props?.phaseId ? { phaseId: view.props.phaseId } : {}), ...(view.props?.phaseFilterId ? { phaseFilterId: view.props.phaseFilterId } : {}) } }), viewName: view.name };
  } catch (err) {
    if (err instanceof ScheduleCsvExportError) throw new ExportTargetError(`${err.message.replace(/ Nothing was written\.$/, "")} Nothing was written.`);
    if (err instanceof ScheduleDefinitionError) throw new ExportTargetError(`This schedule can't be built: ${err.problems.map((p) => p.message).join(" ")} Nothing was written.`);
    throw err;
  }
}

function fileNameOf(input: ExportTargetInput, viewName: string): string {
  const raw = input.fileName?.trim();
  if (raw) return raw.toLowerCase().endsWith(".csv") ? raw : `${raw}.csv`;
  const stem = viewName.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "schedule";
  return `${stem}.csv`;
}

function described(file: ScheduleCsvExport): Omit<ExportTargetReportOutput, "elementIdentities"> {
  const warnings = file.protectedCells.length
    ? [`${file.protectedCells.length} text cell${file.protectedCells.length === 1 ? "" : "s"} start${file.protectedCells.length === 1 ? "s" : ""} like a spreadsheet formula (=, +, -, @), so each is written with a leading apostrophe and runs nothing. Those cells don't read back unchanged.`]
    : [];
  const notes = [
    "UTF-8 with no byte-order mark, comma separated, CRLF line ends (RFC 4180).",
    "Quantities are plain numbers in the unit their heading names, not the rounded text the sheet prints.",
    "Group headings and totals are not data rows and are left out.",
    ...file.skippedColumns.map((c) => `Column ${c.heading} is left out: ${c.reason}`),
  ];
  return {
    summary: `${file.rows} row${file.rows === 1 ? "" : "s"} of ${file.name} in ${file.columns.length} column${file.columns.length === 1 ? "" : "s"}.`,
    warnings,
    counts: { rows: file.rows, columns: file.columns.length, protected_cells: file.protectedCells.length, skipped_columns: file.skippedColumns.length },
    notes,
  };
}

/**
 * `csv`: one schedule view's rows as a CSV file (scope `{ kind: "view" }`),
 * the heading line from its columns with units in the headings. The same
 * `writeScheduleCsv` text `documents.scheduleCsv` gives a script, so a file can
 * be checked against the schedule, or read back with `documents.previewScheduleCsv`.
 * Refuses a view that isn't a list schedule, saying why.
 */
export const SCHEDULE_CSV_TARGET: ExportTargetDef = {
  id: "csv",
  label: "Schedule (CSV)",
  extension: ".csv",
  mediaType: "text/csv",
  scopes: ["view"],
  write(input): ExportTargetOutput {
    const { file, viewName } = fileOf(input);
    return { bytes: utf8Bytes(file.text), fileName: fileNameOf(input, viewName), ...described(file) };
  },
  report(input): ExportTargetReportOutput {
    return described(fileOf(input).file);
  },
};

registerBuiltinExportTarget(SCHEDULE_CSV_TARGET);
