import { unitSystemOf } from "../../display-units";
import type { ScheduleDefinitionV2 } from "../definition";
import {
  openSchedule as openModelSchedule,
  openScheduleWithFallback as openModelScheduleWithFallback,
  validateScheduleDefinition as validateModelScheduleDefinition,
  type ScheduleEngineContext,
  type ScheduleModel,
  type ScheduleSession,
} from "./session";
import { isStaticScheduleDefinition, openStaticSchedule, validateStaticScheduleDefinition } from "./static-rows";
import type { TypeEditDraft, ScheduleCellEdit, CellEditPlan } from "./edit";
import type { RowSet, ScheduleProblem } from "./types";

export type * from "./types";
export { storedScheduleQuantityField } from "./fields";
export { scheduleRowsOf } from "../rows";
export { cellAt as scheduleCellAt } from "./column-values";
export { gridColumnDisplay } from "./cell-text";
export { SCHEDULE_VARIES_TEXT } from "./types";
export {
  scheduleAggregation,
  scheduleProfile,
  ScheduleDefinitionError,
  storedScheduleFields,
  type StoredScheduleField,
  type ScheduleReads,
  type ScheduleSession,
  type ScheduleEngineContext,
  type ScheduleModel,
} from "./session";
export {
  buildStaticRowSet,
  isStaticScheduleDefinition,
  openStaticSchedule,
  validateStaticScheduleDefinition,
} from "./static-rows";

/** Open any v2 schedule (model-backed or static custom table). */
export function openSchedule(model: ScheduleModel, definition: ScheduleDefinitionV2, ctx: ScheduleEngineContext): ScheduleSession {
  if (isStaticScheduleDefinition(definition)) return openStaticSchedule(definition, ctx, unitSystemOf(model));
  return openModelSchedule(model, definition, ctx);
}

/** Canonical schedule opener shared by paper rendering, live grid, scripts, and validation. */
export function openScheduleWithFallback(model: ScheduleModel, definition: ScheduleDefinitionV2, ctx: ScheduleEngineContext): ScheduleSession {
  if (isStaticScheduleDefinition(definition)) return openStaticSchedule(definition, ctx, unitSystemOf(model));
  return openModelScheduleWithFallback(model, definition, ctx);
}

/** Rebuild a schedule's rows from scratch (model-backed or static). */
export function buildRowSet(model: ScheduleModel, definition: ScheduleDefinitionV2, ctx: ScheduleEngineContext): RowSet {
  return openSchedule(model, definition, ctx).rows();
}

/** Validate any v2 schedule definition without throwing. */
export function validateScheduleDefinition(model: ScheduleModel, definition: ScheduleDefinitionV2, ctx: ScheduleEngineContext): readonly ScheduleProblem[] {
  if (isStaticScheduleDefinition(definition)) return validateStaticScheduleDefinition(definition);
  return validateModelScheduleDefinition(model, definition, ctx);
}

export {
  normalizeScheduleDefinitionV2,
  normalizeScheduleFilterOp,
  staticScheduleCellValueSchema,
  staticScheduleColumnSchema,
  staticScheduleRowSchema,
  staticScheduleSourceSchema,
} from "../definition";
/** Plan cells in paste order against the same private overlay, without touching the live model. */
export function beginScheduleEdits(session: ScheduleSession): (cell: ScheduleCellEdit) => CellEditPlan {
  const draft: TypeEditDraft = {};
  return (cell) => session.planEdit(cell, draft);
}

export {
  checkScheduleCsv,
  parseScheduleCsv,
  stageScheduleCsvFill,
  ScheduleCsvError,
  SCHEDULE_CSV_CHECK_STATUSES,
  SCHEDULE_CSV_LINE_STATUSES,
  SCHEDULE_CSV_MAX_BYTES,
  SCHEDULE_CSV_MAX_COLUMNS,
  SCHEDULE_CSV_MAX_LINES,
  SCHEDULE_CSV_MAX_VALUE_CHARS,
  type ScheduleCsvCell,
  type ScheduleCsvCheck,
  type ScheduleCsvCheckLine,
  type ScheduleCsvCheckSpec,
  type ScheduleCsvCheckStatus,
  type ScheduleCsvColumnMap,
  type ScheduleCsvFill,
  type ScheduleCsvFillSpec,
  type ScheduleCsvLine,
  type ScheduleCsvLineStatus,
  type ScheduleCsvReceipt,
  type ScheduleCsvRow,
} from "./csv-fill";
export {
  csvField,
  csvNumber,
  csvRunsAsFormula,
  scheduleCsvDefinitionOf,
  scheduleCsvFillMap,
  scheduleCsvHash,
  scheduleCsvViewOf,
  ScheduleCsvExportError,
  SCHEDULE_CSV_EXPORT_MAX_ROWS,
  writeScheduleCsv,
  type ScheduleCsvExport,
  type ScheduleCsvExportColumn,
  type ScheduleCsvProtectedCell,
  type ScheduleCsvSkippedColumn,
} from "./csv-export";
export { partsAffectedByTypeEdit, planFieldEdit, type CellEditPlan, type ScheduleCellEdit } from "./edit";
export { applyRowPatch, scheduleChangeFromChangeset } from "./patch";
export { formScheduleToV2, scheduleV1ToV2, V1_SCHEDULE_PROFILE_ID } from "./v1";
export { SCHEDULE_FOOTER_NOTES_MAX_ITEMS, SCHEDULE_FOOTER_NOTE_MAX_LENGTH, applyScheduleSteps, editableScheduleOf, scheduleStepsBetween, type ScheduleStep, type ScheduleStepsResult, type StoredSchedule } from "./steps";
export { mapConstructionActivities, type ActivityModelCoverage, type ActivityQuantityRef, type ActivityStageWitness, type ActivityStageLink, type ActivityStageMap } from "../../construction/activity-map";
export { nativeStageDateRebaseInput, reviewNativeStageDateRebase, type NativeStageDateRebaseReview } from "../../construction/date-rebase";
export { pinApprovedSchedule, previewScheduleRebase, type ScheduleBaselinePin, type ScheduleCalendarWindow, type ScheduleRebaseBand, type ScheduleRebaseChange, type ScheduleRebaseLane, type ScheduleRebasePreview } from "../baseline-rebase";
export { ganttCellAddress, ganttCellPosition, ganttRangeBounds, readStyledGanttCells, readStyledGanttLayout, reviewStyledGantt, styledGanttSelection, type GanttBand, type GanttCellFill, type GanttCellReview, type GanttCellValue, type StyledGanttEvidence, type StyledGanttLayout, type StyledGanttReview } from "../styled-gantt";
export {
  pdfGanttSourceOf,
  reviewPdfGantt,
  suggestPdfGanttBands,
  type PdfGanttBandSuggestion,
  type PdfGanttEndpoint,
  type PdfGanttPageRegion,
  type PdfGanttReview,
  type PdfGanttRowReview,
  type PdfGanttRowStatus,
  type PdfGanttSource,
  type PdfGanttSuggestedBand,
  type SuggestPdfGanttBandsOptions,
} from "../pdf-gantt";
