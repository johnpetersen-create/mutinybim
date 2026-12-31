// SPDX-License-Identifier: Apache-2.0
import {
  MAX_CITED_COLUMN_KEY_CHARS,
  MAX_CITED_HEADING_CHARS,
  MAX_CITED_SCHEDULE_COLUMNS,
  proposeCitedScheduleAndLegend,
  VIEW_NAME_MAX_CHARS,
  type CitedPdfHeadingsProposal,
  type CitedPdfHeadingsProposed,
  type CitedPdfItemCitation,
  type CitedPdfProposalWarning,
  type CitedPdfRegion,
  type CitedPdfSource,
  type CitedScheduleProposalSpec,
  type ModelState,
  type SheetTableGraphics,
} from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import type { StaticTableRow, StaticTableSpec } from "./kit-documents";

export type ProposeCitedPdfHeadingsSpec = CitedScheduleProposalSpec;

export interface CitedScheduleHeadingInput {
  readonly key?: string;
  readonly label: string;
  readonly align?: "left" | "center" | "right";
  readonly widthMm?: number;
}

export interface CitedScheduleApplySpec {
  readonly id?: string;
  readonly name: string;
  /** Optional reviewed/filtered/renamed headings overriding the proposed schedule headings. */
  readonly headings?: readonly CitedScheduleHeadingInput[];
  /** Optional initial static rows (default: `[]`, headings-only template). */
  readonly rows?: readonly StaticTableRow[];
  /** Additional footer notes appended after the automatic PDF source citation line. */
  readonly footerNotes?: readonly string[];
  readonly graphics?: SheetTableGraphics;
}

export interface CitedLegendEntryInput {
  readonly code: string;
  readonly description: string;
  /** Optional per-entry citation text or proposal citation shown when `includeCitationColumn` is true. */
  readonly citation?: string | CitedPdfItemCitation;
}

export interface CitedLegendApplySpec {
  readonly id?: string;
  readonly name: string;
  /** Optional reviewed/filtered/edited legend entries overriding the proposed legend entries. */
  readonly entries?: readonly CitedLegendEntryInput[];
  /** Include a `CITATION` column listing per-entry page coordinates (default `false`; citation always appears in footerNotes). */
  readonly includeCitationColumn?: boolean;
  /** Additional footer notes appended after the automatic PDF source citation line. */
  readonly footerNotes?: readonly string[];
  readonly graphics?: SheetTableGraphics;
}

export interface ApplyCitedPdfHeadingsSpec extends ProposeCitedPdfHeadingsSpec {
  /** Schedule table options, or `false` to skip creating a schedule. Omit to stage with defaults when headings are detected. */
  readonly schedule?: CitedScheduleApplySpec | false;
  /** Legend table options, or `false` to skip creating a legend. Omit to stage with defaults when legend entries are detected. */
  readonly legend?: CitedLegendApplySpec | false;
  /** Optional sheet ref (id, number, or title) onto which the staged schedule and/or legend views are placed in the same atomic edit. */
  readonly sheet?: string;
  /** Paper position for the schedule viewport when `sheet` is given (default `{ x: units.mm(240), y: units.mm(150) }`). */
  readonly scheduleAt?: { readonly x: Measure; readonly y: Measure };
  /** Paper position for the legend viewport when `sheet` is given (default `{ x: units.mm(240), y: units.mm(340) }`). */
  readonly legendAt?: { readonly x: Measure; readonly y: Measure };
}

export interface ApplyCitedPdfHeadingsResult {
  readonly citation: CitedPdfSource;
  readonly proposal: CitedPdfHeadingsProposed;
  readonly scheduleViewId?: string;
  readonly scheduleViewportId?: string;
  readonly scheduleHeadingCount: number;
  readonly legendViewId?: string;
  readonly legendViewportId?: string;
  readonly legendEntryCount: number;
  readonly warnings: readonly CitedPdfProposalWarning[];
}

const REGION_OPTIONS = knownOptionKeys<CitedPdfRegion>({
  minX: true,
  minY: true,
  maxX: true,
  maxY: true,
});

const PROPOSE_OPTIONS = knownOptionKeys<ProposeCitedPdfHeadingsSpec>({
  underlayId: true,
  scheduleRegion: true,
  legendRegion: true,
  layers: true,
  rowTolerancePt: true,
  columnGapPt: true,
});

const APPLY_OPTIONS = knownOptionKeys<ApplyCitedPdfHeadingsSpec>({
  underlayId: true,
  scheduleRegion: true,
  legendRegion: true,
  layers: true,
  rowTolerancePt: true,
  columnGapPt: true,
  schedule: true,
  legend: true,
  sheet: true,
  scheduleAt: true,
  legendAt: true,
});

const SCHEDULE_APPLY_OPTIONS = knownOptionKeys<CitedScheduleApplySpec>({
  id: true,
  name: true,
  headings: true,
  rows: true,
  footerNotes: true,
  graphics: true,
});

const HEADING_INPUT_OPTIONS = knownOptionKeys<CitedScheduleHeadingInput>({
  key: true,
  label: true,
  align: true,
  widthMm: true,
});

const PROPOSED_HEADING_INPUT_OPTIONS: ReadonlySet<string> = new Set([
  ...HEADING_INPUT_OPTIONS,
  "index",
  "bounds",
  "textIndices",
  "layer",
  "confidence",
  "warnings",
  "citation",
]);

const LEGEND_APPLY_OPTIONS = knownOptionKeys<CitedLegendApplySpec>({
  id: true,
  name: true,
  entries: true,
  includeCitationColumn: true,
  footerNotes: true,
  graphics: true,
});

const LEGEND_ENTRY_INPUT_OPTIONS = knownOptionKeys<CitedLegendEntryInput>({
  code: true,
  description: true,
  citation: true,
});

const PROPOSED_LEGEND_ENTRY_INPUT_OPTIONS: ReadonlySet<string> = new Set([
  ...LEGEND_ENTRY_INPUT_OPTIONS,
  "rowIndex",
  "bounds",
  "textIndices",
  "layer",
  "confidence",
  "warnings",
]);

const SHEET_POINT_OPTIONS = knownOptionKeys<{ readonly x: Measure; readonly y: Measure }>({
  x: true,
  y: true,
});

function checkProposalOptions(spec: ProposeCitedPdfHeadingsSpec, helper: string): void {
  if (spec.scheduleRegion !== undefined && typeof spec.scheduleRegion === "object" && spec.scheduleRegion !== null) {
    assertKnownOptions(spec.scheduleRegion, REGION_OPTIONS, `${helper} scheduleRegion`);
  }
  if (spec.legendRegion !== undefined && typeof spec.legendRegion === "object" && spec.legendRegion !== null) {
    assertKnownOptions(spec.legendRegion, REGION_OPTIONS, `${helper} legendRegion`);
  }
}

function stripPdfExt(name: string): string {
  return name.trim().replace(/\.pdf$/i, "") || "PDF";
}

function defaultViewName(sourceName: string, kindLabel: string, page: number): string {
  const suffix = ` — ${kindLabel} (p.${page})`;
  const baseMax = Math.max(1, VIEW_NAME_MAX_CHARS - suffix.length);
  return `${stripPdfExt(sourceName).slice(0, baseMax)}${suffix}`;
}

function uniqueColumnKey(rawKey: string | undefined, label: string, index: number, used: Set<string>): string {
  const raw = (rawKey ?? label).trim();
  const base = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, MAX_CITED_COLUMN_KEY_CHARS - 6);
  const stem = base.length > 0 ? base : `col_${index + 1}`;
  if (!used.has(stem)) {
    used.add(stem);
    return stem;
  }
  let suffix = 2;
  while (used.has(`${stem}_${suffix}`)) suffix += 1;
  const key = `${stem}_${suffix}`.slice(0, MAX_CITED_COLUMN_KEY_CHARS);
  used.add(key);
  return key;
}

// A reviewed proposal can be passed straight back after a page change. Keep
// explicit free-text overrides, but never relabel a structured source citation.
function requireSamePage(source: CitedPdfSource, item: object): void {
  if (!("citation" in item) || item.citation === undefined || typeof item.citation === "string") return;
  const citation = item.citation as Partial<CitedPdfItemCitation> | null;
  if (!citation || citation.underlayId !== source.underlayId || citation.page !== source.page ||
      citation.sourceName !== source.sourceName || citation.sourceRef !== source.sourceRef ||
      citation.sourceDigest !== source.sourceDigest || citation.sourceFileDigest !== source.sourceFileDigest) {
    throw new ScriptRunError("documents.applyCitedPdfHeadings: the reviewed item cites a different PDF page. Propose it again from this page.");
  }
}

function formatEntryBounds(page: number, b: CitedPdfRegion): string {
  return `p.${page} x=${b.minX}..${b.maxX} y=${b.minY}..${b.maxY} pt`;
}

/** Read-only proposal of schedule headings and legend entries from a cited linked vector PDF page. */
export function proposeCitedPdfHeadingsRead(
  model: ModelState,
  spec: ProposeCitedPdfHeadingsSpec,
): CitedPdfHeadingsProposal {
  return proposeCitedScheduleAndLegend(model, spec);
}

/** Validate options for `documents.proposeCitedPdfHeadings` before reading the model. */
export function assertProposeCitedPdfHeadingsOptions(spec: ProposeCitedPdfHeadingsSpec): void {
  assertKnownOptions(spec, PROPOSE_OPTIONS, "documents.proposeCitedPdfHeadings");
  checkProposalOptions(spec, "documents.proposeCitedPdfHeadings");
}

/** Validate options for `documents.applyCitedPdfHeadings` before reading or staging edits. */
export function assertApplyCitedPdfHeadingsOptions(spec: ApplyCitedPdfHeadingsSpec): void {
  assertKnownOptions(spec, APPLY_OPTIONS, "documents.applyCitedPdfHeadings");
  checkProposalOptions(spec, "documents.applyCitedPdfHeadings");
  if (spec.schedule !== undefined && spec.schedule !== false) {
    assertKnownOptions(spec.schedule, SCHEDULE_APPLY_OPTIONS, "documents.applyCitedPdfHeadings schedule");
    if (spec.schedule.headings !== undefined) {
      if (!Array.isArray(spec.schedule.headings)) {
        throw new ScriptRunError("documents.applyCitedPdfHeadings: schedule.headings must be a list of headings.");
      }
      spec.schedule.headings.forEach((h, i) => {
        if (typeof h !== "object" || h === null) {
          throw new ScriptRunError(`documents.applyCitedPdfHeadings: schedule.headings[${i}] must be an object with a label.`);
        }
        const allowed = "bounds" in h && "textIndices" in h ? PROPOSED_HEADING_INPUT_OPTIONS : HEADING_INPUT_OPTIONS;
        assertKnownOptions(h, allowed, `documents.applyCitedPdfHeadings schedule.headings[${i}]`);
      });
    }
  }
  if (spec.legend !== undefined && spec.legend !== false) {
    assertKnownOptions(spec.legend, LEGEND_APPLY_OPTIONS, "documents.applyCitedPdfHeadings legend");
    if (spec.legend.entries !== undefined) {
      if (!Array.isArray(spec.legend.entries)) {
        throw new ScriptRunError("documents.applyCitedPdfHeadings: legend.entries must be a list of entries.");
      }
      spec.legend.entries.forEach((e, i) => {
        if (typeof e !== "object" || e === null) {
          throw new ScriptRunError(`documents.applyCitedPdfHeadings: legend.entries[${i}] must be an object with code and description.`);
        }
        const allowed = "bounds" in e && "textIndices" in e ? PROPOSED_LEGEND_ENTRY_INPUT_OPTIONS : LEGEND_ENTRY_INPUT_OPTIONS;
        assertKnownOptions(e, allowed, `documents.applyCitedPdfHeadings legend.entries[${i}]`);
      });
    }
  }
  if (spec.scheduleAt !== undefined) {
    assertKnownOptions(spec.scheduleAt, SHEET_POINT_OPTIONS, "documents.applyCitedPdfHeadings scheduleAt");
  }
  if (spec.legendAt !== undefined) {
    assertKnownOptions(spec.legendAt, SHEET_POINT_OPTIONS, "documents.applyCitedPdfHeadings legendAt");
  }
}

export interface CitedPdfStageCallbacks {
  readonly staticTable: (ctx: ScriptContext, spec: StaticTableSpec) => string;
  readonly place: (ctx: ScriptContext, sheetRef: string, viewRef: string, at: { readonly x: Measure; readonly y: Measure }) => string;
}

/**
 * Stages creating the cited schedule table and/or cited legend table (and optional sheet
 * placement) as one atomic script batch using native `documents.staticTable` and `documents.place`.
 * Never mutates native model quantities or bypasses script preview and human approval.
 */
export function applyCitedPdfHeadingsStage(
  ctx: ScriptContext,
  model: ModelState,
  spec: ApplyCitedPdfHeadingsSpec,
  stage: CitedPdfStageCallbacks,
): ApplyCitedPdfHeadingsResult {
  const proposal = proposeCitedScheduleAndLegend(model, {
    underlayId: spec.underlayId,
    ...(spec.scheduleRegion !== undefined ? { scheduleRegion: spec.scheduleRegion } : {}),
    ...(spec.legendRegion !== undefined ? { legendRegion: spec.legendRegion } : {}),
    ...(spec.layers !== undefined ? { layers: spec.layers } : {}),
    ...(spec.rowTolerancePt !== undefined ? { rowTolerancePt: spec.rowTolerancePt } : {}),
    ...(spec.columnGapPt !== undefined ? { columnGapPt: spec.columnGapPt } : {}),
  });
  if (proposal.status !== "proposed") {
    throw new ScriptRunError(`documents.applyCitedPdfHeadings: ${proposal.reason}`);
  }

  const shouldStageSchedule =
    spec.schedule !== false && (spec.schedule !== undefined || proposal.schedule.detected);
  const shouldStageLegend =
    spec.legend !== false && (spec.legend !== undefined || proposal.legend.detected);

  if (!shouldStageSchedule && !shouldStageLegend) {
    throw new ScriptRunError(
      "documents.applyCitedPdfHeadings: nothing to stage because both schedule and legend were skipped or absent.",
    );
  }

  // Validate schedule and legend payloads BEFORE staging any edit so failure is atomic.
  let scheduleSpec: StaticTableSpec | null = null;
  let scheduleHeadingCount = 0;

  if (shouldStageSchedule) {
    const schedOpt = typeof spec.schedule === "object" ? spec.schedule : undefined;
    const rawHeadings: readonly CitedScheduleHeadingInput[] =
      schedOpt?.headings !== undefined
        ? schedOpt.headings
        : proposal.schedule.headings.map((h) => ({ key: h.key, label: h.label }));

    if (rawHeadings.length === 0) {
      throw new ScriptRunError(
        "documents.applyCitedPdfHeadings: no schedule headings were proposed. Supply schedule.headings or pass scheduleRegion covering the header band.",
      );
    }
    if (rawHeadings.length > MAX_CITED_SCHEDULE_COLUMNS) {
      throw new ScriptRunError(
        `documents.applyCitedPdfHeadings: a static schedule takes at most ${MAX_CITED_SCHEDULE_COLUMNS} columns (got ${rawHeadings.length}).`,
      );
    }

    const usedKeys = new Set<string>();
    const columns = rawHeadings.map((h, i) => {
      requireSamePage(proposal.citation, h);
      const label = h.label.trim();
      if (!label) {
        throw new ScriptRunError(`documents.applyCitedPdfHeadings: schedule heading at index ${i} has an empty label.`);
      }
      if (label.length > MAX_CITED_HEADING_CHARS) {
        throw new ScriptRunError(
          `documents.applyCitedPdfHeadings: schedule heading "${label.slice(0, 32)}..." exceeds ${MAX_CITED_HEADING_CHARS} characters.`,
        );
      }
      return {
        key: uniqueColumnKey(h.key, label, i, usedKeys),
        label,
        ...(h.align !== undefined ? { align: h.align } : {}),
        ...(h.widthMm !== undefined ? { widthMm: h.widthMm } : {}),
      };
    });

    const footerNotes = [
      proposal.schedule.citationLine,
      ...(schedOpt?.footerNotes ?? []),
    ];

    scheduleSpec = {
      ...(schedOpt?.id !== undefined ? { id: schedOpt.id } : {}),
      name: schedOpt?.name ?? defaultViewName(proposal.citation.sourceName, "Schedule", proposal.citation.page),
      columns,
      rows: schedOpt?.rows ? schedOpt.rows.map((r) => ({ ...r })) : [],
      footerNotes,
      ...(schedOpt?.graphics !== undefined ? { graphics: schedOpt.graphics } : {}),
    };
    scheduleHeadingCount = columns.length;
  }

  let legendSpec: StaticTableSpec | null = null;
  let legendEntryCount = 0;

  if (shouldStageLegend) {
    const legOpt = typeof spec.legend === "object" ? spec.legend : undefined;
    const includeCitationColumn = legOpt?.includeCitationColumn === true;
    const rawEntries: readonly CitedLegendEntryInput[] =
      legOpt?.entries !== undefined
        ? legOpt.entries
        : proposal.legend.entries.map((e) => ({
            code: e.code,
            description: e.description,
            citation: formatEntryBounds(proposal.citation.page, e.bounds),
          }));

    if (rawEntries.length === 0) {
      throw new ScriptRunError(
        "documents.applyCitedPdfHeadings: no legend entries were proposed. Supply legend.entries or pass legendRegion covering the legend rows.",
      );
    }

    const rows: StaticTableRow[] = rawEntries.map((e, i) => {
      requireSamePage(proposal.citation, e);
      const code = e.code.trim();
      const description = e.description.trim();
      if (!code || !description) {
        throw new ScriptRunError(
          `documents.applyCitedPdfHeadings: legend entry at index ${i} needs both a non-empty code and description.`,
        );
      }
      const citationText =
        e.citation === undefined
          ? `p.${proposal.citation.page}`
          : typeof e.citation === "string"
            ? e.citation.trim()
            : formatEntryBounds(e.citation.page, e.citation.bounds);
      return {
        code,
        description,
        ...(includeCitationColumn ? { citation: citationText } : {}),
      };
    });

    const columns: StaticTableSpec["columns"] = [
      { key: "code", label: "CODE", align: "left", widthMm: 28 },
      { key: "description", label: "DESCRIPTION", align: "left", widthMm: 110 },
      ...(includeCitationColumn ? [{ key: "citation", label: "CITATION", align: "left" as const, widthMm: 58 }] : []),
    ];

    const footerNotes = [
      proposal.legend.citationLine,
      ...(legOpt?.footerNotes ?? []),
    ];

    legendSpec = {
      ...(legOpt?.id !== undefined ? { id: legOpt.id } : {}),
      name: legOpt?.name ?? defaultViewName(proposal.citation.sourceName, "Legend", proposal.citation.page),
      columns,
      rows,
      footerNotes,
      ...(legOpt?.graphics !== undefined ? { graphics: legOpt.graphics } : {}),
    };
    legendEntryCount = rows.length;
  }

  // Stage all commands in one atomic batch.
  let scheduleViewId: string | undefined;
  let scheduleViewportId: string | undefined;
  let legendViewId: string | undefined;
  let legendViewportId: string | undefined;

  if (scheduleSpec) {
    scheduleViewId = stage.staticTable(ctx, scheduleSpec);
    if (spec.sheet !== undefined) {
      const at = spec.scheduleAt ?? { x: measure("length", 240, "mm"), y: measure("length", 150, "mm") };
      scheduleViewportId = stage.place(ctx, spec.sheet, scheduleViewId, at);
    }
  }
  if (legendSpec) {
    legendViewId = stage.staticTable(ctx, legendSpec);
    if (spec.sheet !== undefined) {
      const at = spec.legendAt ?? { x: measure("length", 240, "mm"), y: measure("length", 340, "mm") };
      legendViewportId = stage.place(ctx, spec.sheet, legendViewId, at);
    }
  }

  return {
    citation: proposal.citation,
    proposal,
    ...(scheduleViewId !== undefined ? { scheduleViewId } : {}),
    ...(scheduleViewportId !== undefined ? { scheduleViewportId } : {}),
    scheduleHeadingCount,
    ...(legendViewId !== undefined ? { legendViewId } : {}),
    ...(legendViewportId !== undefined ? { legendViewportId } : {}),
    legendEntryCount,
    warnings: proposal.warnings,
  };
}
