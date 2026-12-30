import { z } from "zod";
import { canonicalJson } from "../canonical";
import { refuseMissing, type ExecuteResult } from "../command-core";
import { DOCUMENT_FIELDS } from "../document-fields";
import { DOCUMENTS_SHEET_SETS_FEATURE } from "../documents";
import { peerReads } from "../elements/feature";
import { KernelError, type TrackedReader } from "../model";
import { asElementId, type ElementId, type ModelState, type SheetSet } from "../types";
import { documentIndex, documentPartition, executeDocumentEdit } from "./views";

/**
 * Sheet sets (contract 1.13.0): a named, ordered list of the model's sheets
 * (a permit set, a bid set, one floor's sheets). Print and Issue pick a set;
 * the screen, the agent and scripts build sets with the same three commands.
 * A set only lists sheets; removing one from a set or deleting a set never
 * deletes any sheet. Deleting a sheet removes it from every live set that
 * lists it so no set holds silently dangling sheet IDs.
 * Peers that store sets advertise `documents:sheet_sets`.
 */
export { DOCUMENTS_SHEET_SETS_FEATURE };

/** Historical refusal text retained for contract compatibility. */
export const SHEET_SETS_NOT_BUILT = "Sheet sets aren't built yet";

const SHEET_SETS_UNREAD = "Sheet sets can't be saved yet: the model server this model is open on is an older version. Try again once it is updated.";
const NEW_META = { version: 0, authoredRev: {} } as const;

const id = z.string().min(1).max(200);
const setName = z.string().trim().min(1).max(200);
/** Sheet ids, in the order the set prints them; each at most once. */
const members = z
  .array(id)
  .max(2000)
  .refine((ids) => new Set(ids).size === ids.length, "A sheet is in a set at most once");

export const sheetSetCommandSchemas = [
  z.object({
    type: z.literal("create_sheet_set"),
    setId: id,
    name: setName,
    sheetIds: members,
    /** What the set is for, in words ("Permit set", "Bid set"). */
    purpose: z.string().trim().min(1).max(120).optional(),
  }),
  z.object({
    type: z.literal("update_sheet_set"),
    setId: id,
    name: setName.optional(),
    /** The whole member list, in print order (replaces it). */
    sheetIds: members.optional(),
    /** null clears it. */
    purpose: z.string().trim().min(1).max(120).nullable().optional(),
  }),
  z.object({ type: z.literal("delete_sheet_set"), setId: id }),
] as const;

export type SheetSetCommand = z.infer<(typeof sheetSetCommandSchemas)[number]>;

const TYPES: ReadonlySet<string> = new Set(sheetSetCommandSchemas.map((s) => s.shape.type.value));

export function isSheetSetCommand(command: { readonly type: string }): command is SheetSetCommand {
  return TYPES.has(command.type);
}

function fail(
  message: string,
  ids: readonly string[] = [],
  code: "invalid_value" | "already_exists" | "element_not_found" | "wrong_kind" = "invalid_value",
): never {
  throw new KernelError(code, message, ids.map(asElementId));
}

function checkUniqueSetName(model: ModelState, wanted: string, except: ElementId | null): void {
  const key = wanted.trim().toLowerCase();
  const clash = documentIndex(model).sheetSets.find((s) => s.id !== except && s.name.trim().toLowerCase() === key);
  if (clash) fail(`A sheet set named "${clash.name}" already exists. Pick another name.`, [clash.id], "already_exists");
}

function resolveLiveSheetMembers(reader: TrackedReader, rawIds: readonly string[], setId: string): ElementId[] {
  const seen = new Set<string>();
  const resolved: ElementId[] = [];
  for (const rawId of rawIds) {
    if (seen.has(rawId)) fail("A sheet is in a set at most once.", [setId, rawId]);
    seen.add(rawId);
    const memberId = asElementId(rawId);
    const el = reader.find(memberId);
    if (!el || ("deleted" in el && el.deleted)) {
      refuseMissing(`Sheet ${rawId} no longer exists. Someone may have removed it.`, [{ id: memberId, kind: "sheet" }]);
    }
    if (el.kind !== "sheet") fail(`${rawId} is a ${el.kind}, not a sheet.`, [setId, rawId], "wrong_kind");
    resolved.push(el.id);
  }
  return resolved;
}

function liveSheetSet(reader: TrackedReader, setId: string): SheetSet {
  const idRef = asElementId(setId);
  const el = reader.find(idRef);
  if (!el || ("deleted" in el && el.deleted)) {
    refuseMissing("The sheet set no longer exists. Someone may have removed it.", [{ id: idRef, kind: "sheet_set" }]);
  }
  if (el.kind !== "sheet_set") fail(`${setId} is a ${el.kind}, not a sheet set.`, [setId], "wrong_kind");
  return el;
}

/** Execute a native sheet set command through the shared document edit pipeline. */
export function executeSheetSetCommand(model: ModelState, command: SheetSetCommand): ExecuteResult {
  return executeDocumentEdit(model, ({ reader, write, authored }) => {
    switch (command.type) {
      case "create_sheet_set": {
        if (!peerReads(DOCUMENTS_SHEET_SETS_FEATURE)) fail(SHEET_SETS_UNREAD, [command.setId]);
        const existing = model.elements[command.setId];
        if (existing) {
          if ("deleted" in existing && existing.deleted) {
            fail(`${command.setId} belonged to a removed ${existing.kind.replace(/_/g, " ")}; ids aren't reused. Use a new id.`, [command.setId], "already_exists");
          }
          fail(`${command.setId} is already used by another element`, [command.setId], "already_exists");
        }
        checkUniqueSetName(model, command.name, null);
        const sheetIds = resolveLiveSheetMembers(reader, command.sheetIds, command.setId);
        const setId = asElementId(command.setId);
        const next: SheetSet = {
          ...NEW_META,
          id: setId,
          kind: "sheet_set",
          name: command.name,
          sheetIds,
          ...(command.purpose !== undefined ? { purpose: command.purpose } : {}),
          partition: documentPartition(undefined, undefined),
        };
        write(next);
        authored.push(
          { elementId: setId, field: DOCUMENT_FIELDS.name, value: next.name },
          { elementId: setId, field: DOCUMENT_FIELDS.sheetIds, value: canonicalJson(next.sheetIds) },
        );
        if (next.purpose !== undefined) {
          authored.push({ elementId: setId, field: DOCUMENT_FIELDS.purpose, value: next.purpose });
        }
        break;
      }
      case "update_sheet_set": {
        if (!peerReads(DOCUMENTS_SHEET_SETS_FEATURE)) fail(SHEET_SETS_UNREAD, [command.setId]);
        const current = liveSheetSet(reader, command.setId);
        if (command.name !== undefined) checkUniqueSetName(model, command.name, current.id);
        const nextSheetIds = command.sheetIds !== undefined
          ? resolveLiveSheetMembers(reader, command.sheetIds, current.id)
          : current.sheetIds;
        const nextName = command.name ?? current.name;
        const nextPurpose = command.purpose === null ? undefined : (command.purpose ?? current.purpose);
        const { purpose: _prevPurpose, ...withoutPurpose } = current;
        const next: SheetSet = {
          ...withoutPurpose,
          name: nextName,
          sheetIds: nextSheetIds,
          ...(nextPurpose !== undefined ? { purpose: nextPurpose } : {}),
          partition: documentPartition(undefined, undefined),
        };
        write(next);
        if (command.name !== undefined) {
          authored.push({ elementId: current.id, field: DOCUMENT_FIELDS.name, value: next.name });
        }
        if (command.sheetIds !== undefined) {
          authored.push({ elementId: current.id, field: DOCUMENT_FIELDS.sheetIds, value: canonicalJson(next.sheetIds) });
        }
        if (command.purpose !== undefined) {
          authored.push({ elementId: current.id, field: DOCUMENT_FIELDS.purpose, value: next.purpose ?? "" });
        }
        break;
      }
      case "delete_sheet_set": {
        const current = liveSheetSet(reader, command.setId);
        write({ ...current, deleted: true });
        authored.push({ elementId: current.id, field: DOCUMENT_FIELDS.deleted, value: "true" });
        break;
      }
    }
  });
}
