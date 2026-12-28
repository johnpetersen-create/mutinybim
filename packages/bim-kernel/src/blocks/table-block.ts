import { defineExtensionPoint } from "../packs/contract";
import { firstPartyStoredOwner } from "../packs/first-party/manifests";
import { activePackSet } from "../packs/scope";
import { packNotLoadedMessage } from "../packs/set";
import { elementsOfKind } from "../store";
import type { ElementId, ModelSettings, ModelState } from "../types";
import type { BlockTableKind, BlockTableSpec } from "./table-spec";
import type { RenderedBlock } from "./types";
import { renderKeynotesTable } from "../annotation/keynotes";
import { renderLegendTable } from "../drawing/legend-block";
import { renderSpecSheetBlock } from "../drawing/spec-sheet";
import { renderPcfLineworkBlock } from "../coordination/pcf-reference";
import type { RecordSetTableSpec } from "../drawing/record-set-format";

/**
 * Optional metadata linking a computed sheet table block to the editable
 * schedule view(s) that back it, so double-clicking the table on a sheet or
 * clicking its inspector action opens the live spreadsheet grid directly.
 */
export interface BlockTableEditableSchedule {
  /** Candidate schedule view names to match in the model (case-insensitive, priority order). */
  readonly matchNames: readonly string[];
  /** Human-readable label shown in tooltips and action buttons. */
  readonly label: string;
}

/**
 * The model a computed table reads: its elements, and its settings, so the
 * table prints in the model's units (`unitSystemOf(model)`, `displayProfileOf(model)`).
 * A caller that holds only elements gets imperial, the default.
 */
export type BlockTableModel = Pick<ModelState, "elements"> & { readonly settings?: Partial<ModelSettings> };

/**
 * What renders one computed table kind on a field block (v1), from the pack
 * that owns the kind: its default title and its renderer. The kinds are
 * stored (`BlockTableSpec.kind`), so ids are bare.
 */
export interface BlockTableDef {
  readonly kind: string;
  readonly title: string;
  /** Optional editable schedule view backing this sheet table (double-click / quick-edit target). */
  readonly editableSchedule?: BlockTableEditableSchedule;
  render(model: BlockTableModel, table: BlockTableSpec): RenderedBlock;
}

export const BLOCK_TABLE_POINT = defineExtensionPoint<BlockTableDef>({ id: "kernel.block_table", version: 1, label: "Block tables", idOf: (t) => t.kind, namespaced: false });

function tableDef(kind: string): BlockTableDef | null {
  const set = activePackSet();
  return set.memo("kernel.block_table#table", () => new Map(set.items(BLOCK_TABLE_POINT).map((t) => [t.kind, t] as const))).get(kind) ?? null;
}

/** Supplied by the sheet renderer, the only layer able to draw a referenced page. */
export type RecordSetRenderer = (model: Pick<ModelState, "elements"> & Partial<ModelState>, table: RecordSetTableSpec) => RenderedBlock;

/** A computed table's value (table-spec.ts): its kind's renderer in the set in force; with none, it says which add-on is missing. */
export function renderTableBlockWithRecords(renderRecordSetTable: RecordSetRenderer, model: BlockTableModel, table: BlockTableSpec): RenderedBlock {
  // Keynotes, live legends, and multi-column spec sheets are the kernel's own (every trade's); the other kinds belong to their add-ons.
  if (table.kind === "keynotes") return renderKeynotesTable(model, table);
  if (table.kind === "legend") return renderLegendTable(model, table);
  if (table.kind === "spec_sheet") return renderSpecSheetBlock(table);
  if (table.kind === "pcf_linework") return renderPcfLineworkBlock(model, table);
  if (table.kind === "record_set") return renderRecordSetTable(model as Pick<ModelState, "elements" | "connections"> & Partial<ModelState>, table);
  const def = tableDef(table.kind);
  if (def) return def.render(model, table);
  const owner = firstPartyStoredOwner("table", table.kind);
  console.error("[bim-kernel/blocks] no pack in this model's set renders this table kind", { kind: table.kind, owner });
  return { text: owner ? packNotLoadedMessage(owner) : `No add-on in this model draws ${table.kind} tables`, unresolved: [table.kind], dependsOn: [] };
}

/** The title a placed table gets by default. */
export function blockTableTitle(kind: BlockTableKind): string {
  if (kind === "keynotes") return "KEYNOTES";
  if (kind === "legend") return "LEGEND";
  if (kind === "spec_sheet") return "SPECIFICATIONS";
  if (kind === "pcf_linework") return "PCF REFERENCE LINEWORK";
  if (kind === "record_set") return "RECORD SET CHECK";
  return tableDef(kind)?.title ?? kind.toUpperCase();
}

/** Editable schedule metadata declared by the pack that owns `kind`, if any. */
export function blockTableEditableSchedule(kind: string): BlockTableEditableSchedule | null {
  return tableDef(kind)?.editableSchedule ?? null;
}

/**
 * Resolves the live editable schedule view in `model` that backs a placed
 * block table of `kind` (matching `editableSchedule.matchNames` in priority
 * order, case-insensitively). Returns null when no schedule view matches.
 */
export function resolveBlockTableScheduleView(
  model: Pick<ModelState, "elements">,
  kind: string,
): { readonly viewId: ElementId; readonly name: string; readonly label: string } | null {
  const hint = blockTableEditableSchedule(kind);
  if (!hint || hint.matchNames.length === 0) return null;
  const schedules = elementsOfKind(model.elements, "view").filter((v) => !v.deleted && v.viewType === "schedule");
  for (const targetName of hint.matchNames) {
    const want = targetName.trim().toLowerCase();
    const match = schedules.find((v) => v.name.trim().toLowerCase() === want);
    if (match) return { viewId: match.id, name: match.name, label: hint.label };
  }
  return null;
}
