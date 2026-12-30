import { z } from "zod";
import { paperSizeText, unitSystemOf, type UnitSystem } from "../display-units";
import { canonicalJson } from "../canonical";
import { refuse, type ExecuteResult } from "../command-core";
import { documentIndex, executeDocumentEdit } from "../commands/views";
import { DOCUMENT_FIELDS } from "../document-fields";
import { sheetPaperSize, type DrawingItem } from "../documents";
import { peerReads } from "../elements/feature";
import { copyPlainData } from "../plain-data";
import { roundVec } from "../geometry";
import type { TrackedReader } from "../model";
import { asElementId, type ModelState } from "../types";
import {
  DEFAULT_MARKER_COLOR,
  DEFAULT_MARKER_WIDTH_MM,
  MARKUP_KINDS,
  MARKUP_REVISION_STATUSES,
  MARKUP_SMART_SHAPES,
  MARKUP_STATUSES,
  MARKUP_TOOLS,
  SHEET_MARKUPS_FEATURE,
  VIEW_MARKUPS_FEATURE,
  isMarkupViewType,
  markupRevisionSpecSchema,
  sheetMarkupSpecSchema,
  type SheetMarkupSpec,
} from "./markups";
import { ELEMENT_ID_MAX_LENGTH } from "../ids";

/**
 * Sheet review markup commands: add, update (colour/width/status/yellow-line
 * backcheck note), and clear review strokes on sheets. Deleting a single
 * stroke uses `delete_drawing_item` and undo uses `restore_document_elements`,
 * keeping the same sync, conflict and undo spine as every other sheet object.
 */

const id = z.string().min(1).max(ELEMENT_ID_MAX_LENGTH);
const paperPoint = z.object({ x: z.number().finite(), y: z.number().finite() });
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

const addMarkupSpecInput = z
  .object({
    tool: z.enum(MARKUP_TOOLS).optional(),
    color: hexColor.optional(),
    widthMm: z.number().finite().min(0.3).max(30).optional(),
    opacity: z.number().finite().min(0.1).max(1).optional(),
    status: z.enum(MARKUP_STATUSES).optional(),
    smartShape: z.enum(MARKUP_SMART_SHAPES).optional(),
    author: z.string().trim().min(1).max(120).optional(),
    createdAt: z.string().trim().min(1).max(64).optional(),
    addressedNote: z.string().trim().min(1).max(500).optional(),
    addressedColor: hexColor.optional(),
    note: z.string().trim().min(1).max(500).optional(),
    markupKind: z.enum(MARKUP_KINDS).optional(),
    revision: markupRevisionSpecSchema.optional(),
    revisionStatus: z.enum(MARKUP_REVISION_STATUSES).optional(),
  })
  .strict();

const clearSheetMarkupsSchema = z.strictObject({
  type: z.literal("clear_sheet_markups"),
  sheetId: id,
  /** Only remove markups matching these statuses. Omit to remove all marks on this sheet. */
  statuses: z.array(z.enum(MARKUP_STATUSES)).min(1).max(3).optional(),
});

export const sheetMarkupCommandSchemas = [
  z.object({
    type: z.literal("add_sheet_markup"),
    itemId: id,
    sheetId: id,
    /** Paper-mm points along the stroke (1 point = a dot tap; up to 500 points). */
    points: z.array(paperPoint).min(1).max(500),
    markup: addMarkupSpecInput.optional(),
  }),
  z.object({
    type: z.literal("update_sheet_markup"),
    itemId: id,
    points: z.array(paperPoint).min(1).max(500).optional(),
    tool: z.enum(MARKUP_TOOLS).optional(),
    color: hexColor.optional(),
    widthMm: z.number().finite().min(0.3).max(30).optional(),
    opacity: z.number().finite().min(0.1).max(1).nullable().optional(),
    status: z.enum(MARKUP_STATUSES).optional(),
    smartShape: z.enum(MARKUP_SMART_SHAPES).nullable().optional(),
    addressedNote: z.string().trim().min(1).max(500).nullable().optional(),
    addressedColor: hexColor.nullable().optional(),
    note: z.string().trim().min(1).max(500).nullable().optional(),
    markupKind: z.enum(MARKUP_KINDS).nullable().optional(),
    revision: markupRevisionSpecSchema.nullable().optional(),
    revisionStatus: z.enum(MARKUP_REVISION_STATUSES).nullable().optional(),
  }),
  clearSheetMarkupsSchema,
] as const satisfies readonly z.ZodObject[];

export type SheetMarkupCommand = z.infer<(typeof sheetMarkupCommandSchemas)[number]>;

const TYPES: ReadonlySet<string> = new Set(sheetMarkupCommandSchemas.map((s) => s.shape.type.value));

export function isSheetMarkupCommand(command: { readonly type: string }): command is SheetMarkupCommand {
  return TYPES.has(command.type);
}

function checkPeerSupport(elementIds: readonly string[], isView = false): void {
  if (isView) {
    if (!peerReads(VIEW_MARKUPS_FEATURE)) {
      refuse(
        "invalid_value",
        "View markups can't be saved yet: the model server this model is open on is an older version that doesn't store model-view markups. Try again once the server is updated",
        elementIds.map(asElementId),
      );
    }
    return;
  }
  if (!peerReads(SHEET_MARKUPS_FEATURE)) {
    refuse(
      "invalid_value",
      "Sheet markups can't be saved yet: the model server this model is open on is an older version that doesn't store sheet markups. Try again once the server is updated",
      elementIds.map(asElementId),
    );
  }
}

function liveMarkup(reader: TrackedReader, itemId: string): DrawingItem {
  const el = reader.find(asElementId(itemId));
  if (!el || ("deleted" in el && el.deleted)) refuse("element_not_found", "That markup no longer exists. Someone may have removed it.", [asElementId(itemId)]);
  if (el.kind !== "drawing_item" || el.shape !== "markup" || !el.markup) refuse("wrong_kind", `${itemId} is not a sheet markup.`, [asElementId(itemId)]);
  return el;
}

const SHEET_MARGIN_MM = 50;

function checkSheetPoints(points: readonly { readonly x: number; readonly y: number }[], paper: { readonly x: number; readonly y: number }, itemId: string, units: UnitSystem): void {
  for (const p of points) {
    if (p.x < -SHEET_MARGIN_MM || p.y < -SHEET_MARGIN_MM || p.x > paper.x + SHEET_MARGIN_MM || p.y > paper.y + SHEET_MARGIN_MM) {
      refuse("invalid_value", `Markup stroke falls outside the ${paperSizeText(paper.x, paper.y, units)} sheet.`, [asElementId(itemId)]);
    }
  }
}

export function executeSheetMarkupCommand(model: ModelState, command: SheetMarkupCommand): ExecuteResult {
  return executeDocumentEdit(model, ({ reader, write, authored }) => {
    switch (command.type) {
      case "add_sheet_markup": {
        const itemId = asElementId(command.itemId);
        const existing = model.elements[itemId];
        if (existing) {
          refuse(
            "already_exists",
            "deleted" in existing && existing.deleted
              ? `${itemId} belonged to a removed ${existing.kind.replace(/_/g, " ")}; ids aren't reused. Use a new id.`
              : `${itemId} is already used by another element`,
            [itemId],
          );
        }
        const owner = reader.find(asElementId(command.sheetId));
        if (!owner || ("deleted" in owner && owner.deleted)) refuse("element_not_found", "The sheet or view you're marking up no longer exists.", [asElementId(command.sheetId)]);
        const onSheet = owner.kind === "sheet";
        const onView = owner.kind === "view" && isMarkupViewType(owner.viewType);
        if (!onSheet && !onView) refuse("wrong_kind", "Review markups go on sheets or 2D views (plans, sections, elevations, and details).", [owner.id]);
        checkPeerSupport([command.itemId], onView);
        const points = command.points.map(roundVec);
        if (onSheet) checkSheetPoints(points, sheetPaperSize(owner), command.itemId, unitSystemOf(model));
        const rawSpec = command.markup ?? {};
        const parsed = sheetMarkupSpecSchema.parse({
          tool: rawSpec.tool ?? "marker",
          color: rawSpec.color ?? DEFAULT_MARKER_COLOR,
          widthMm: rawSpec.widthMm ?? DEFAULT_MARKER_WIDTH_MM,
          status: rawSpec.status ?? "open",
          ...(rawSpec.opacity !== undefined ? { opacity: rawSpec.opacity } : {}),
          ...(rawSpec.smartShape !== undefined ? { smartShape: rawSpec.smartShape } : {}),
          ...(rawSpec.author !== undefined ? { author: rawSpec.author } : {}),
          ...(rawSpec.createdAt !== undefined ? { createdAt: rawSpec.createdAt } : {}),
          ...(rawSpec.addressedNote !== undefined ? { addressedNote: rawSpec.addressedNote } : {}),
          ...(rawSpec.addressedColor !== undefined ? { addressedColor: rawSpec.addressedColor } : {}),
          ...(rawSpec.note !== undefined ? { note: rawSpec.note } : {}),
          ...(rawSpec.markupKind !== undefined ? { markupKind: rawSpec.markupKind } : {}),
          ...(rawSpec.revision !== undefined ? { revision: rawSpec.revision } : {}),
          ...(rawSpec.revisionStatus !== undefined
            ? { revisionStatus: rawSpec.revisionStatus }
            : rawSpec.revision !== undefined
              ? { revisionStatus: "proposed" as const }
              : {}),
        });
        const item: DrawingItem = {
          version: 0,
          authoredRev: {},
          id: itemId,
          kind: "drawing_item",
          ownerId: owner.id,
          shape: "markup",
          points,
          markup: parsed,
          ...(owner.partition ? { partition: owner.partition } : {}),
        };
        write(item);
        authored.push({ elementId: itemId, field: DOCUMENT_FIELDS.markup, value: canonicalJson(parsed) });
        authored.push({ elementId: itemId, field: DOCUMENT_FIELDS.points, value: canonicalJson(points) });
        return;
      }
      case "update_sheet_markup": {
        const item = liveMarkup(reader, command.itemId);
        const owner = reader.find(item.ownerId);
        const onSheet = owner?.kind === "sheet" && !owner.deleted;
        const onView = owner?.kind === "view" && !owner.deleted && isMarkupViewType(owner.viewType);
        if (!owner || (!onSheet && !onView)) refuse("element_not_found", "That markup's sheet or view no longer exists.", [item.id, item.ownerId]);
        checkPeerSupport([command.itemId], onView);
        const points = command.points ? command.points.map(roundVec) : item.points;
        if (command.points && onSheet) checkSheetPoints(points, sheetPaperSize(owner), item.id, unitSystemOf(model));
        const cur = item.markup as SheetMarkupSpec;
        const nextSpec: SheetMarkupSpec = {
          tool: command.tool ?? cur.tool,
          color: command.color ?? cur.color,
          widthMm: command.widthMm ?? cur.widthMm,
          status: command.status ?? cur.status,
          ...(command.opacity === null ? {} : command.opacity !== undefined ? { opacity: command.opacity } : cur.opacity !== undefined ? { opacity: cur.opacity } : {}),
          ...(command.smartShape === null ? {} : command.smartShape !== undefined ? { smartShape: command.smartShape } : cur.smartShape !== undefined ? { smartShape: cur.smartShape } : {}),
          ...(cur.author !== undefined ? { author: cur.author } : {}),
          ...(cur.createdAt !== undefined ? { createdAt: cur.createdAt } : {}),
          ...(command.addressedNote === null ? {} : command.addressedNote !== undefined ? { addressedNote: command.addressedNote } : cur.addressedNote !== undefined ? { addressedNote: cur.addressedNote } : {}),
          ...(command.addressedColor === null ? {} : command.addressedColor !== undefined ? { addressedColor: command.addressedColor } : cur.addressedColor !== undefined ? { addressedColor: cur.addressedColor } : {}),
          ...(command.note === null ? {} : command.note !== undefined ? { note: command.note } : cur.note !== undefined ? { note: cur.note } : {}),
          ...(command.markupKind === null ? {} : command.markupKind !== undefined ? { markupKind: command.markupKind } : cur.markupKind !== undefined ? { markupKind: cur.markupKind } : {}),
          ...(command.revision === null ? {} : command.revision !== undefined ? { revision: command.revision } : cur.revision !== undefined ? { revision: cur.revision } : {}),
          ...(command.revisionStatus === null || (command.revision === null && command.revisionStatus === undefined)
            ? {}
            : command.revisionStatus !== undefined
              ? { revisionStatus: command.revisionStatus }
              : cur.revisionStatus !== undefined
                ? { revisionStatus: cur.revisionStatus }
                : command.revision !== undefined
                  ? { revisionStatus: "proposed" as const }
                  : {}),
        };
        const merged: DrawingItem = {
          ...item,
          points,
          markup: nextSpec,
        };
        write(merged);
        if (command.points) authored.push({ elementId: item.id, field: DOCUMENT_FIELDS.points, value: canonicalJson(points) });
        authored.push({ elementId: item.id, field: DOCUMENT_FIELDS.markup, value: canonicalJson(nextSpec) });
        return;
      }
      case "clear_sheet_markups": {
        // A typed caller can pass a variable with extra keys directly to executeCommand.
        // Never let a misspelled status filter become a whole-sheet deletion.
        // A schema only sees enumerable names. Reject hidden filters and accessors
        // before parsing, and use the inspected values throughout the edit.
        const plain = copyPlainData(command, () => refuse("invalid_value", "Clear sheet markups requires a plain command with no hidden fields."));
        const checked = clearSheetMarkupsSchema.safeParse(plain);
        if (!checked.success || (checked.data.statuses === undefined && "statuses" in plain)) {
          refuse("invalid_value", "Use statuses to clear selected markup statuses, or omit the filter to clear the sheet.");
        }
        const owner = reader.find(asElementId(checked.data.sheetId));
        if (!owner || ("deleted" in owner && owner.deleted)) refuse("element_not_found", "The sheet or view no longer exists.", [asElementId(checked.data.sheetId)]);
        const onSheet = owner.kind === "sheet";
        const onView = owner.kind === "view" && isMarkupViewType(owner.viewType);
        if (!onSheet && !onView) refuse("wrong_kind", "Only sheets and 2D views hold review markups.", [owner.id]);
        checkPeerSupport([checked.data.sheetId], onView);
        const allowed = checked.data.statuses ? new Set(checked.data.statuses) : null;
        const markups = documentIndex(model).markupsBySheet.get(owner.id) ?? [];
        for (const item of markups) {
          if (item.deleted || item.shape !== "markup" || !item.markup) continue;
          if (allowed && !allowed.has(item.markup.status)) continue;
          reader.find(item.id);
          write({ ...item, deleted: true });
          authored.push({ elementId: item.id, field: DOCUMENT_FIELDS.deleted, value: "true" });
        }
        return;
      }
    }
  });
}
