// SPDX-License-Identifier: Apache-2.0
import { isPlannedDate } from "../construction/stage-dates";
import { billOfMaterials, type BillOfMaterials, type BillOfMaterialsRow, type BillOfMaterialsRunRow } from "../qto/bill-of-materials";
import { longLeadTimeline, partStageNeed, type LongLeadTimeline, type LongLeadTimelineRow } from "../qto/long-lead-timeline";
import { productValues } from "../qto/product-values";
import { systemProductValuesForSize } from "../qto/run-bill-of-materials";
import type { BimElement, ModelState } from "../types";
import { ExportTargetError, registerBuiltinExportTarget, type ExportTargetDef, type ExportTargetInput, type ExportTargetOutput, type ExportTargetReportOutput } from "./target-point";
import { writeStaticWorkbook, type WorkbookCell, type WorkbookSheet } from "./xlsx-workbook";

/**
 * Bill of materials and long-lead timeline `.xlsx` workbook export (#2285).
 *
 * Reuses the shared `billOfMaterials` and `longLeadTimeline` read primitives
 * directly and writes a deterministic three-sheet OOXML workbook (`Summary`,
 * `Bill of Materials`, `Long-Lead Timeline`) via `writeStaticWorkbook`.
 *
 * Nothing is fabricated:
 * - Missing manufacturers stay blank alongside explicit `Selection State` and
 *   `"Generic, not selected"` / `"Allowance, not selected"` product text.
 * - Missing lead times stay blank and surface as explicit `no_lead_time` rows
 *   on the timeline sheet rather than guessing durations.
 * - Dates come solely from assigned 4D stages with valid planned starts.
 * - The wall clock is never read; urgency (`late`, `order_now`, `at_risk`,
 *   `ok`) is evaluated only against a caller-supplied `statusDate`.
 */

export const BOM_WORKBOOK_TARGET_ID = "bom-xlsx";
export const BOM_WORKBOOK_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const BOM_WORKBOOK_DEFAULT_AT_RISK_DAYS = 14;
const MAX_AT_RISK_DAYS = 3650;

export const BOM_WORKBOOK_SHEET_NAMES = ["Summary", "Bill of Materials", "Long-Lead Timeline"] as const;

export type BomTimelineUrgency = "late" | "order_now" | "at_risk" | "ok" | "scheduled" | "no_need_date" | "no_lead_time";

export interface BomWorkbookOptions {
  /** Flag items long-lead (and compute order-by dates on the timeline sheet) when sourced lead time exceeds this many weeks. Absent: nothing flagged. */
  readonly longLeadOverWeeks?: number;
  /** Optional case-insensitive family filter for part rows. Empty list excludes part rows. */
  readonly families?: readonly string[];
  /** Include run-length rows (one per system, or per `(system, size)` when per-size product overrides exist). */
  readonly includeRuns?: boolean;
  /** Optional case-insensitive system-kind filter for run rows. Implicitly enables runs unless `includeRuns` is explicitly `false`. */
  readonly runSystemKinds?: readonly string[];
  /** Caller-supplied status date (YYYY-MM-DD) for float/slack and urgency. The system clock is never read. */
  readonly statusDate?: string;
  /** Calendar-day window after `statusDate` within which upcoming order-by dates are marked `at_risk` (default 14). Requires `statusDate`. */
  readonly atRiskWindowDays?: number;
}

const KNOWN_OPTION_KEYS = new Set([
  "longLeadOverWeeks",
  "families",
  "includeRuns",
  "runSystemKinds",
  "statusDate",
  "atRiskWindowDays",
]);

/** Validate raw `bom-xlsx` export options. Returns a plain refusal reason, or null when valid. */
export function bomWorkbookOptionsProblem(raw: unknown): string | null {
  if (raw === undefined) return null;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return "bom-xlsx options must be a plain object";
  }
  const obj = raw as Readonly<Record<string, unknown>>;
  for (const key of Object.keys(obj)) {
    if (!KNOWN_OPTION_KEYS.has(key)) {
      return `unknown bom-xlsx option "${key}" (allowed: ${[...KNOWN_OPTION_KEYS].join(", ")})`;
    }
  }
  const { longLeadOverWeeks, families, includeRuns, runSystemKinds, statusDate, atRiskWindowDays } = obj;
  if (longLeadOverWeeks !== undefined && (typeof longLeadOverWeeks !== "number" || !Number.isFinite(longLeadOverWeeks) || longLeadOverWeeks < 0)) {
    return "longLeadOverWeeks must be a finite number of weeks, 0 or more";
  }
  if (families !== undefined && (!Array.isArray(families) || families.some((f) => typeof f !== "string"))) {
    return "families must be a list of family names";
  }
  if (includeRuns !== undefined && typeof includeRuns !== "boolean") {
    return "includeRuns must be true or false";
  }
  if (runSystemKinds !== undefined) {
    if (!Array.isArray(runSystemKinds) || runSystemKinds.some((k) => typeof k !== "string" || k.trim().length === 0)) {
      return "runSystemKinds must be a list of non-empty system kind names";
    }
    if (includeRuns === false) {
      return "includeRuns: false conflicts with runSystemKinds";
    }
  }
  if (statusDate !== undefined && (typeof statusDate !== "string" || !isPlannedDate(statusDate))) {
    return `statusDate must be a calendar date written YYYY-MM-DD (got ${JSON.stringify(statusDate)})`;
  }
  if (atRiskWindowDays !== undefined) {
    if (typeof atRiskWindowDays !== "number" || !Number.isInteger(atRiskWindowDays) || atRiskWindowDays < 0 || atRiskWindowDays > MAX_AT_RISK_DAYS) {
      return `atRiskWindowDays must be an integer from 0 to ${MAX_AT_RISK_DAYS}`;
    }
    if (statusDate === undefined) {
      return "atRiskWindowDays requires statusDate (YYYY-MM-DD)";
    }
  }
  return null;
}

function parseOptions(raw: unknown): BomWorkbookOptions {
  const problem = bomWorkbookOptionsProblem(raw);
  if (problem) throw new ExportTargetError(`Invalid bom-xlsx options: ${problem}. Nothing was written.`);
  return (raw ?? {}) as BomWorkbookOptions;
}

interface TimelineEntry {
  readonly kind: "part" | "run";
  readonly itemKey: string;
  readonly label: string;
  readonly selectionState: string;
  readonly product: string;
  readonly quantity: number;
  readonly unit: string;
  readonly affectedCount: number;
  readonly leadTimeWeeks: number | null;
  readonly leadTimeDays: number | null;
  readonly leadTimeSource: string;
  readonly stageName: string;
  readonly needBy: string;
  readonly orderBy: string;
  readonly floatDays: number | null;
  readonly status: BomTimelineUrgency;
  readonly unstagedCount: number;
  readonly notes: string;
}

function earliestStageFor(
  elements: Readonly<Record<string, BimElement>>,
  elementIds: readonly string[],
): { readonly stageName: string; readonly needBy: string; readonly unstagedCount: number } {
  let first: { readonly id: string; readonly name: string; readonly start: string } | null = null;
  let unstagedCount = 0;
  for (const id of elementIds) {
    const el = elements[id];
    const need = el ? partStageNeed(elements, el) : null;
    if (!need?.plannedStart) {
      unstagedCount += 1;
      continue;
    }
    if (first === null || need.plannedStart < first.start || (need.plannedStart === first.start && need.stageId < first.id)) {
      first = { id: need.stageId, name: need.stageName, start: need.plannedStart };
    }
  }
  return { stageName: first?.name ?? "", needBy: first?.start ?? "", unstagedCount };
}

function urgencyOf(row: LongLeadTimelineRow, statusDate: string | undefined, atRiskWindowDays: number): BomTimelineUrgency {
  if (row.orderBy === null) return "no_need_date";
  if (statusDate === undefined || row.daysToOrder === null) return "scheduled";
  if (row.daysToOrder < 0) return "late";
  if (row.daysToOrder === 0) return "order_now";
  if (row.daysToOrder <= atRiskWindowDays) return "at_risk";
  return "ok";
}

function timelineRowNotes(row: LongLeadTimelineRow, statusDate: string | undefined): string {
  const parts: string[] = [];
  if (row.undated === "no_stage") {
    parts.push("No assigned 4D stage");
  } else if (row.undated === "stage_undated") {
    parts.push("Assigned 4D stage has no planned start");
  } else {
    if (statusDate === undefined) parts.push("No statusDate supplied; lateness not evaluated");
    if (row.partsWithoutDate.length > 0) {
      const n = row.partsWithoutDate.length;
      parts.push(`${n} element${n === 1 ? "" : "s"} without a dated stage`);
    }
  }
  return parts.join("; ");
}

function itemKeyOfRun(row: BillOfMaterialsRunRow): string {
  return row.size !== null ? `${row.systemId}@${row.size}` : row.systemId;
}

function categoryOfPart(elements: Readonly<Record<string, BimElement>>, row: BillOfMaterialsRow): string {
  const el = elements[row.typeId];
  return el?.kind === "part_type" ? el.definition.category : "part";
}

function leadDaysOf(weeks: number): number {
  return Math.ceil(weeks * 7);
}

export interface BomWorkbookSummary {
  readonly modelId: string;
  readonly revision: number;
  readonly productLines: number;
  readonly runLines: number;
  readonly totalBomLines: number;
  readonly selectedLines: number;
  readonly allowanceLines: number;
  readonly genericLines: number;
  readonly longLeadCount: number;
  readonly noLeadTimeCount: number;
  readonly timelineRows: number;
  readonly statusCounts: Readonly<Record<BomTimelineUrgency, number>>;
  readonly completeness: "Complete" | "Incomplete" | "Empty";
  readonly problemCount: number;
}

export interface BomWorkbookBuildResult {
  readonly sheets: readonly WorkbookSheet[];
  readonly bill: BillOfMaterials;
  readonly timeline: LongLeadTimeline | null;
  readonly summary: BomWorkbookSummary;
  readonly bytes: Uint8Array;
  readonly protectedCells: number;
}

/** Build the 3-sheet BOM + Long-Lead Timeline workbook and its `.xlsx` bytes for one saved model. */
export function buildBomWorkbook(model: ModelState, options: BomWorkbookOptions = {}): BomWorkbookBuildResult {
  const checked = parseOptions(options);
  const runsRequested = checked.includeRuns === true || checked.runSystemKinds !== undefined;
  const runsOpt = runsRequested
    ? { ...(checked.runSystemKinds !== undefined ? { systemKinds: checked.runSystemKinds } : {}) }
    : undefined;
  const atRiskWindowDays = checked.atRiskWindowDays ?? BOM_WORKBOOK_DEFAULT_AT_RISK_DAYS;

  const bill = billOfMaterials(model.elements, {
    ...(checked.longLeadOverWeeks !== undefined ? { longLeadOverWeeks: checked.longLeadOverWeeks } : {}),
    ...(checked.families !== undefined ? { families: checked.families } : {}),
    ...(runsOpt !== undefined ? { runs: runsOpt } : {}),
  });

  const timeline = checked.longLeadOverWeeks !== undefined
    ? longLeadTimeline(model.elements, {
        longLeadOverWeeks: checked.longLeadOverWeeks,
        ...(checked.families !== undefined ? { families: checked.families } : {}),
        ...(runsOpt !== undefined ? { runs: runsOpt } : {}),
        ...(checked.statusDate !== undefined ? { statusDate: checked.statusDate } : {}),
      })
    : null;

  // Part diagnostics are keyed by their type. Run diagnostics need the product size as well.
  const problemsById = new Map<string, string[]>();
  for (const p of bill.problems) {
    const existing = problemsById.get(p.typeId);
    if (existing) existing.push(p.message);
    else problemsById.set(p.typeId, [p.message]);
  }

  const timelineEntries: TimelineEntry[] = [];
  if (timeline) {
    for (const row of timeline.rows) {
      const status = urgencyOf(row, checked.statusDate, atRiskWindowDays);
      timelineEntries.push({
        kind: row.kind,
        itemKey: row.typeId,
        label: row.label,
        selectionState: row.selectionState,
        product: row.product,
        quantity: row.quantity,
        unit: row.measure.unit,
        affectedCount: row.kind === "part" ? row.partIds.length : row.segmentIds.length,
        leadTimeWeeks: row.leadTime.weeks,
        leadTimeDays: leadDaysOf(row.leadTime.weeks),
        leadTimeSource: row.leadTime.source,
        stageName: row.stage?.name ?? "",
        needBy: row.needBy ?? "",
        orderBy: row.orderBy ?? "",
        floatDays: row.daysToOrder,
        status,
        unstagedCount: row.partsWithoutDate.length,
        notes: timelineRowNotes(row, checked.statusDate),
      });
    }
  }

  // Append explicit no_lead_time rows for BOM items missing a sourced lead time (sorted by label, then key).
  const noLeadEntries: TimelineEntry[] = [];
  for (const row of bill.rows) {
    if (row.leadTime !== null) continue;
    const stage = earliestStageFor(model.elements, row.partIds);
    const problemNote = problemsById.get(row.typeId)?.join("; ");
    noLeadEntries.push({
      kind: "part",
      itemKey: row.typeId,
      label: row.label,
      selectionState: row.selectionState,
      product: row.product,
      quantity: row.quantity,
      unit: row.measure.unit,
      affectedCount: row.partIds.length,
      leadTimeWeeks: null,
      leadTimeDays: null,
      leadTimeSource: "",
      stageName: stage.stageName,
      needBy: stage.needBy,
      orderBy: "",
      floatDays: null,
      status: "no_lead_time",
      unstagedCount: stage.unstagedCount,
      notes: problemNote ?? "No sourced lead time recorded; order-by date cannot be computed",
    });
  }
  for (const row of bill.runs) {
    if (row.leadTime !== null) continue;
    const stage = earliestStageFor(model.elements, row.segmentIds);
    // Bill diagnostics identify a system, which may carry several products. Use the
    // same per-size record as its bill row to explain only this product's lead time.
    let problemNote = problemsById.get(row.systemId)?.join("; ");
    if (problemNote && row.size !== null) {
      const system = model.elements[row.systemId];
      const scoped = system?.kind === "mep_system"
        ? productValues(systemProductValuesForSize(system.values, row.size))
        : null;
      const issues = [scoped?.problem, scoped?.stateProblem].filter(Boolean);
      problemNote = issues.length ? issues.map((issue) => `${row.label}: ${issue}`).join("; ") : undefined;
    }
    noLeadEntries.push({
      kind: "run",
      itemKey: itemKeyOfRun(row),
      label: row.label,
      selectionState: row.selectionState,
      product: row.product,
      quantity: row.quantity,
      unit: row.measure.unit,
      affectedCount: row.segmentIds.length,
      leadTimeWeeks: null,
      leadTimeDays: null,
      leadTimeSource: "",
      stageName: stage.stageName,
      needBy: stage.needBy,
      orderBy: "",
      floatDays: null,
      status: "no_lead_time",
      unstagedCount: stage.unstagedCount,
      notes: problemNote ?? "No sourced lead time recorded; order-by date cannot be computed",
    });
  }
  noLeadEntries.sort((a, b) => a.label.localeCompare(b.label) || a.itemKey.localeCompare(b.itemKey));
  timelineEntries.push(...noLeadEntries);

  const statusCounts: Record<BomTimelineUrgency, number> = {
    late: 0,
    order_now: 0,
    at_risk: 0,
    ok: 0,
    scheduled: 0,
    no_need_date: 0,
    no_lead_time: 0,
  };
  for (const entry of timelineEntries) {
    statusCounts[entry.status] += 1;
  }

  const allItems: readonly { readonly selectionState: string; readonly leadTime: unknown; readonly longLead: boolean }[] = [
    ...bill.rows,
    ...bill.runs,
  ];
  const totalBomLines = allItems.length;
  const selectedLines = allItems.filter((i) => i.selectionState === "selected").length;
  const allowanceLines = allItems.filter((i) => i.selectionState === "allowance").length;
  const genericLines = allItems.filter((i) => i.selectionState === "generic").length;
  const longLeadCount = allItems.filter((i) => i.longLead).length;
  const noLeadTimeCount = allItems.filter((i) => i.leadTime === null).length;

  const incompleteReasons: string[] = [];
  if (genericLines > 0) incompleteReasons.push(`${genericLines} generic unselected line${genericLines === 1 ? "" : "s"}`);
  if (allowanceLines > 0) incompleteReasons.push(`${allowanceLines} allowance line${allowanceLines === 1 ? "" : "s"}`);
  if (noLeadTimeCount > 0) incompleteReasons.push(`${noLeadTimeCount} line${noLeadTimeCount === 1 ? "" : "s"} without sourced lead time`);
  if (statusCounts.no_need_date > 0) incompleteReasons.push(`${statusCounts.no_need_date} long-lead item${statusCounts.no_need_date === 1 ? "" : "s"} without dated 4D stage`);
  if (bill.problems.length > 0) incompleteReasons.push(`${bill.problems.length} stored value problem${bill.problems.length === 1 ? "" : "s"}`);

  const completeness: "Complete" | "Incomplete" | "Empty" =
    totalBomLines === 0 ? "Empty" : incompleteReasons.length === 0 ? "Complete" : "Incomplete";

  const { partIds, segmentIds } = bill.existing;
  const leftOut = [
    ...(partIds.length > 0 ? [`${partIds.length} part${partIds.length === 1 ? "" : "s"}`] : []),
    ...(segmentIds.length > 0 ? [`${segmentIds.length} run segment${segmentIds.length === 1 ? "" : "s"}`] : []),
  ];
  const scopeNotes = [
    checked.families !== undefined
      ? (checked.families.length === 0 ? "Families: none (parts excluded)" : `Families: ${checked.families.join(", ")}`)
      : "Families: all",
    runsRequested
      ? (checked.runSystemKinds !== undefined ? `Runs: ${checked.runSystemKinds.join(", ")}` : "Runs: all systems")
      : "Runs: excluded",
    ...(leftOut.length > 0 ? [`There before the job, not listed: ${leftOut.join(" and ")}`] : []),
  ].join("; ");

  const summaryRows: readonly (readonly WorkbookCell[])[] = [
    ["Model ID", model.modelId, ""],
    ["Revision", model.revision, ""],
    ["Export Scope", "model", scopeNotes],
    [
      "Long-Lead Threshold (Weeks)",
      checked.longLeadOverWeeks !== undefined ? checked.longLeadOverWeeks : "Not set",
      checked.longLeadOverWeeks !== undefined
        ? "Items with a sourced lead time strictly over this threshold are flagged long-lead and included on Long-Lead Timeline."
        : "No threshold supplied; no items flagged long-lead.",
    ],
    [
      "Status Date",
      checked.statusDate ?? "Not set",
      checked.statusDate !== undefined
        ? "Supplied by caller; wall clock is never read."
        : "No statusDate supplied; late/order_now/at_risk/ok status is not evaluated.",
    ],
    [
      "At-Risk Window (Days)",
      checked.statusDate !== undefined ? atRiskWindowDays : "Not set",
      checked.statusDate !== undefined
        ? "Upcoming order-by dates within this many calendar days of statusDate are marked at_risk."
        : "Requires statusDate.",
    ],
    ["Product Lines (Parts)", bill.rows.length, ""],
    ["Run-Length Lines", bill.runs.length, runsRequested ? "" : "Runs not requested (set includeRuns: true or runSystemKinds)."],
    ["Total BOM Lines", totalBomLines, ""],
    ["Selected Lines", selectedLines, "Manufacturer explicitly recorded."],
    ["Allowance Lines", allowanceLines, "Explicitly marked as allowance; no manufacturer selected."],
    ["Generic (Unselected) Lines", genericLines, "No manufacturer recorded."],
    ["Long-Lead Items", longLeadCount, ""],
    ["Timeline — Late", statusCounts.late, ""],
    ["Timeline — Order Now", statusCounts.order_now, ""],
    ["Timeline — At Risk", statusCounts.at_risk, ""],
    ["Timeline — On Track (OK)", statusCounts.ok, ""],
    ["Timeline — Scheduled (No Status Date)", statusCounts.scheduled, "Order-by date computed; supply statusDate to evaluate lateness."],
    ["Timeline — No Need Date", statusCounts.no_need_date, "Long-lead item has no assigned 4D stage or its stage has no planned start."],
    ["BOM — No Lead Time", noLeadTimeCount, "No sourced lead time recorded; order-by date cannot be computed."],
    [
      "Completeness Status",
      completeness,
      completeness === "Empty"
        ? "No matching parts or runs in the saved model revision."
        : completeness === "Complete"
          ? "Every line has a selected manufacturer, sourced lead time, and (when long-lead) a dated 4D stage."
          : incompleteReasons.join("; "),
    ],
    ["Problems", bill.problems.length, bill.problems.length > 0 ? bill.problems.map((p) => p.message).join("; ") : "None"],
    ["Note", "No fabricated values", "Lead times require a recorded source; dates come only from 4D stage planned starts; the system clock is never read."],
  ];

  const summarySheet: WorkbookSheet = {
    name: BOM_WORKBOOK_SHEET_NAMES[0],
    columns: ["Field", "Value", "Notes"],
    rows: summaryRows,
  };

  const bomRows: (readonly WorkbookCell[])[] = [
    ...bill.rows.map((row): readonly WorkbookCell[] => [
      "part",
      row.typeId,
      row.family,
      row.typeName,
      categoryOfPart(model.elements, row),
      row.selectionState,
      row.product,
      row.manufacturer ?? "",
      row.model ?? "",
      row.basis?.label ?? "Not recorded",
      row.quantity,
      row.measure.unit,
      row.partIds.length,
      row.leadTime !== null ? row.leadTime.weeks : "",
      row.leadTime !== null ? leadDaysOf(row.leadTime.weeks) : "",
      row.leadTime?.source ?? "",
      row.leadTime ? (row.leadTime.basis?.label ?? "Not recorded") : "",
      bill.longLeadOverWeeks === null ? "Not evaluated" : row.longLead ? "YES" : "NO",
      row.cutSheet ?? "",
      row.submittals.map((s) => `${s.id} (${s.state})`).join("; "),
    ]),
    ...bill.runs.map((row): readonly WorkbookCell[] => [
      "run",
      itemKeyOfRun(row),
      row.systemName,
      row.size ?? row.sizes.map((s) => s.size).join("; "),
      row.systemKind,
      row.selectionState,
      row.product,
      row.manufacturer ?? "",
      row.model ?? "",
      row.basis?.label ?? "Not recorded",
      row.quantity,
      row.measure.unit,
      row.segmentIds.length,
      row.leadTime !== null ? row.leadTime.weeks : "",
      row.leadTime !== null ? leadDaysOf(row.leadTime.weeks) : "",
      row.leadTime?.source ?? "",
      row.leadTime ? (row.leadTime.basis?.label ?? "Not recorded") : "",
      bill.longLeadOverWeeks === null ? "Not evaluated" : row.longLead ? "YES" : "NO",
      row.cutSheet ?? "",
      row.submittals.map((s) => `${s.id} (${s.state})`).join("; "),
    ]),
  ];

  const bomSheet: WorkbookSheet = {
    name: BOM_WORKBOOK_SHEET_NAMES[1],
    columns: [
      "Item Kind",
      "Item Key",
      "Family / System",
      "Type / Size",
      "Category / System Kind",
      "Selection State",
      "Product",
      "Manufacturer",
      "Model",
      "Selection Basis",
      "Quantity",
      "Unit",
      "Element / Segment Count",
      "Lead Time (Weeks)",
      "Lead Time (Days)",
      "Lead Time Source",
      "Lead Time Basis",
      "Long-Lead",
      "Cut Sheet",
      "Submittals",
    ],
    rows: bomRows,
  };

  const timelineSheet: WorkbookSheet = {
    name: BOM_WORKBOOK_SHEET_NAMES[2],
    columns: [
      "Item Kind",
      "Item Key",
      "Item",
      "Selection State",
      "Product",
      "Quantity",
      "Unit",
      "Affected Count",
      "Lead Time (Weeks)",
      "Lead Time (Days)",
      "Lead Time Source",
      "Earliest Need Stage",
      "Planned Need Date",
      "Latest Order-By Date",
      "Float / Slack (Days)",
      "Status",
      "Unstaged Count",
      "Notes",
    ],
    rows: timelineEntries.map((e): readonly WorkbookCell[] => [
      e.kind,
      e.itemKey,
      e.label,
      e.selectionState,
      e.product,
      e.quantity,
      e.unit,
      e.affectedCount,
      e.leadTimeWeeks ?? "",
      e.leadTimeDays ?? "",
      e.leadTimeSource,
      e.stageName,
      e.needBy,
      e.orderBy,
      e.floatDays ?? "",
      e.status,
      e.unstagedCount,
      e.notes,
    ]),
  };

  const sheets: readonly WorkbookSheet[] = [summarySheet, bomSheet, timelineSheet];
  const written = writeStaticWorkbook(sheets);

  return {
    sheets,
    bill,
    timeline,
    summary: {
      modelId: model.modelId,
      revision: model.revision,
      productLines: bill.rows.length,
      runLines: bill.runs.length,
      totalBomLines,
      selectedLines,
      allowanceLines,
      genericLines,
      longLeadCount,
      noLeadTimeCount,
      timelineRows: timelineEntries.length,
      statusCounts,
      completeness,
      problemCount: bill.problems.length,
    },
    bytes: written.bytes,
    protectedCells: written.protectedCells,
  };
}

function fileNameOf(input: ExportTargetInput): string {
  const raw = input.fileName?.trim();
  if (raw) return raw.toLowerCase().endsWith(".xlsx") ? raw : `${raw}.xlsx`;
  const stem = (input.model.modelId || "model").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64) || "model";
  return `${stem}-r${input.model.revision}-bom-timeline.xlsx`;
}

function described(built: BomWorkbookBuildResult, options: BomWorkbookOptions): Omit<ExportTargetReportOutput, "elementIdentities"> {
  const { summary, bill, protectedCells } = built;
  const warnings: string[] = [];
  if (protectedCells > 0) {
    warnings.push(
      `${protectedCells} text cell${protectedCells === 1 ? "" : "s"} started with a spreadsheet formula character (=, +, -, @, tab or line break) and ${protectedCells === 1 ? "was" : "were"} neutralized with a leading apostrophe.`,
    );
  }
  for (const p of bill.problems) {
    warnings.push(p.message);
  }
  const notes = [
    `Sheets: ${BOM_WORKBOOK_SHEET_NAMES.join(", ")}.`,
    "Quantities, counts, lead times and float days are numeric cells; text cells use inlineStr with formula-trigger neutralization.",
    options.longLeadOverWeeks === undefined
      ? "No longLeadOverWeeks threshold was supplied; no items were flagged long-lead."
      : `Long-lead threshold: over ${options.longLeadOverWeeks} weeks.`,
    options.statusDate === undefined
      ? "No statusDate was supplied; wall clock is never read and late/at_risk urgency is not evaluated."
      : `Evaluated against statusDate ${options.statusDate} (at-risk window: ${options.atRiskWindowDays ?? BOM_WORKBOOK_DEFAULT_AT_RISK_DAYS} days).`,
  ];
  const lineSummary = `${summary.productLines} product line${summary.productLines === 1 ? "" : "s"}${summary.runLines > 0 ? `, ${summary.runLines} run line${summary.runLines === 1 ? "" : "s"}` : ""}`;
  return {
    summary: `BOM & long-lead workbook at revision ${summary.revision}: ${lineSummary}, ${summary.longLeadCount} long-lead, ${summary.timelineRows} timeline row${summary.timelineRows === 1 ? "" : "s"} (${summary.completeness}).`,
    warnings,
    counts: {
      sheets: BOM_WORKBOOK_SHEET_NAMES.length,
      product_lines: summary.productLines,
      run_lines: summary.runLines,
      total_bom_lines: summary.totalBomLines,
      selected_lines: summary.selectedLines,
      allowance_lines: summary.allowanceLines,
      generic_lines: summary.genericLines,
      long_lead: summary.longLeadCount,
      timeline_rows: summary.timelineRows,
      late: summary.statusCounts.late,
      order_now: summary.statusCounts.order_now,
      at_risk: summary.statusCounts.at_risk,
      ok: summary.statusCounts.ok,
      scheduled: summary.statusCounts.scheduled,
      no_need_date: summary.statusCounts.no_need_date,
      no_lead_time: summary.statusCounts.no_lead_time,
      problems: summary.problemCount,
      protected_cells: protectedCells,
    },
    notes,
  };
}

/**
 * `bom-xlsx`: deterministic multi-sheet `.xlsx` workbook for the Bill of
 * Materials and Long-Lead Timeline (#2285). Scope is `"model"`.
 */
export const BOM_WORKBOOK_TARGET: ExportTargetDef = {
  id: BOM_WORKBOOK_TARGET_ID,
  label: "Bill of materials & long-lead timeline (XLSX)",
  extension: ".xlsx",
  mediaType: BOM_WORKBOOK_MEDIA_TYPE,
  scopes: ["model"],
  write(input): ExportTargetOutput {
    if (input.scope.kind !== "model") {
      throw new ExportTargetError("A bill of materials workbook writes the whole model (scope: \"model\"). Nothing was written.");
    }
    const opts = parseOptions(input.options);
    const built = buildBomWorkbook(input.model, opts);
    return {
      bytes: built.bytes,
      fileName: fileNameOf(input),
      ...described(built, opts),
    };
  },
  report(input): ExportTargetReportOutput {
    if (input.scope.kind !== "model") {
      throw new ExportTargetError("A bill of materials workbook writes the whole model (scope: \"model\"). Nothing was written.");
    }
    const opts = parseOptions(input.options);
    const built = buildBomWorkbook(input.model, opts);
    return described(built, opts);
  },
};

registerBuiltinExportTarget(BOM_WORKBOOK_TARGET);
