import { documentIndex } from "../commands/views";
import type { ModelState } from "../types";
import { keynoteListRows } from "./keynotes";

export interface KeynoteConsistencyOptions {
  /** Exact live sheet record IDs, not sheet numbers or current browser selection. */
  readonly sheetIds: readonly string[];
  /** A shared keynote dictionary's exact stored ID. Keys in other tables are unrelated. */
  readonly tableId: string;
}

export interface SheetKeynoteLocation {
  readonly sheetId: string;
  readonly sheetNumber: string;
  readonly blockId: string;
  readonly tableRevision: number;
  readonly keySourceSheetId: string;
}

export interface KeynoteConsistencyReport {
  readonly modelId: string;
  readonly revision: number;
  readonly tableId: string;
  readonly sheetIds: readonly string[];
  /** A key is comparable only with authored descriptions rendered on at least two selected sheets. */
  readonly keysCompared: number;
  readonly disagreements: readonly {
    readonly key: string;
    readonly occurrences: readonly (SheetKeynoteLocation & { readonly text: string })[];
  }[];
  readonly notChecked: readonly (
    | { readonly sheetId: string; readonly reason: "no_table" }
    | (SheetKeynoteLocation & { readonly reason: "no_rendered_keys" })
    | (SheetKeynoteLocation & { readonly reason: "missing_description"; readonly key: string })
  )[];
}

const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

/**
 * Check the native draft keynote lists, not issued PDFs or similar-looking keys
 * in another dictionary. The document renderer's own row selection defines
 * which keys the lists print. No unused dictionary row supplies evidence.
 */
export function compareSheetKeynotes(model: ModelState, input: KeynoteConsistencyOptions): KeynoteConsistencyReport | string {
  const { tableId, sheetIds } = input;
  if (typeof tableId !== "string" || !tableId.trim()) return "Choose the exact stored ID of one keynote table.";
  if (!Array.isArray(input.sheetIds) || sheetIds.length < 2 || new Set(sheetIds).size !== sheetIds.length) {
    return "Choose at least two distinct live sheet IDs to compare.";
  }
  const index = documentIndex(model);
  const orderedIds = [...sheetIds].sort(compare);
  const occurrences = new Map<string, (SheetKeynoteLocation & { readonly text: string })[]>();
  const notChecked: KeynoteConsistencyReport["notChecked"][number][] = [];
  for (const sheetId of orderedIds) {
    const sheet = model.elements[sheetId];
    if (sheet?.kind !== "sheet" || sheet.deleted) return `"${sheetId}" is not an exact live sheet ID in this model.`;
    const blocks = (index.itemsByOwner.get(sheetId) ?? []).filter((item) =>
      item.shape === "field_block" && item.block?.table?.kind === "keynotes" && item.block.table.table.id === tableId,
    ).sort((a, b) => compare(a.id, b.id));
    if (blocks.length === 0) {
      notChecked.push({ sheetId, reason: "no_table" });
      continue;
    }
    for (const block of blocks) {
      const spec = block.block?.table;
      if (spec?.kind !== "keynotes") continue;
      // A placed copy keeps reading whichever sheet the stored block names.
      // Match the native renderer rather than guessing from the owner.
      const source = model.elements[spec.sheetId];
      const rows = source?.kind === "sheet" && !source.deleted ? keynoteListRows(model, source, spec) : undefined;
      const location = { sheetId, sheetNumber: sheet.number, blockId: block.id, tableRevision: spec.table.revision, keySourceSheetId: spec.sheetId };
      if (!rows?.keys.length) {
        notChecked.push({ ...location, reason: "no_rendered_keys" });
        continue;
      }
      for (const key of rows.keys) {
        const text = rows.byKey.get(key)?.text;
        if (text === undefined || !text.trim()) {
          notChecked.push({ ...location, reason: "missing_description", key });
          continue;
        }
        const bearingKey = occurrences.get(key) ?? [];
        bearingKey.push({ ...location, text });
        occurrences.set(key, bearingKey);
      }
    }
  }
  const comparable = [...occurrences].filter(([, rows]) => new Set(rows.map(({ sheetId }) => sheetId)).size >= 2);
  const disagreements = comparable.sort(([a], [b]) => compare(a, b)).flatMap(([key, rows]) =>
    new Set(rows.map(({ text }) => text)).size > 1 ? [{ key, occurrences: rows }] : [],
  );
  return { modelId: model.modelId, revision: model.revision, tableId, sheetIds: orderedIds, keysCompared: comparable.length, disagreements, notChecked };
}
