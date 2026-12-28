// SPDX-License-Identifier: Apache-2.0
import { asElementId, isLiveElement, lengthText, unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { furnitureList, isFurniturePiece, type FurnitureListLine } from "./furniture-list";

/** `architecture.furniture_list` as a live block: what is placed against the list a person gave, counted again each time the sheet draws. */
export const FURNITURE_LIST_SHEET_ID = "architecture.furniture_list";
const HOW = 'Give expected as "mark = how many = product", with semicolons between lines. The product can be left out: "T-1 = 1; C-1 = 4 = Sample Co. C100".';
const KEYS = ["ids", "spaceIds", "expected"];
const listOf = (v: unknown): string[] => (typeof v === "string" ? v.split(",").map((x) => x.trim()).filter((x) => x !== "") : []);

/** A block's option holds one value, so the list is a line of text. */
export function parseFurnitureLines(text: string): readonly FurnitureListLine[] | null {
  const out: FurnitureListLine[] = [];
  for (const line of text.split(";").map((x) => x.trim()).filter((x) => x !== "")) {
    const [mark, count, product, ...more] = line.split("=").map((x) => x.trim());
    if (!mark || !count || !/^\d+$/.test(count) || product === "" || more.length > 0) return null;
    out.push({ mark, quantity: Number(count), ...(product === undefined ? {} : { product }) });
  }
  return out.length > 0 ? out : null;
}

export const FURNITURE_LIST_SHEET: CalcSheetTemplateRow = {
  id: FURNITURE_LIST_SHEET_ID,
  label: "Furniture and casework list",
  discipline: "architecture",
  build(model: ModelState, request) {
    const o = request.options ?? {}, unknown = Object.keys(o).filter((k) => !KEYS.includes(k));
    if (unknown.length > 0) return { refused: `The furniture list takes ${KEYS.join(", ")}. ${unknown.join(", ")} is not an option.` };
    if ([o.ids, o.spaceIds].some((v) => v !== undefined && typeof v !== "string")) return { refused: "Furniture list: give ids and spaceIds as ids with commas between." };
    const expected = o.expected === undefined ? undefined : typeof o.expected === "string" ? parseFurnitureLines(o.expected) : null;
    if (expected === null) return { refused: HOW };
    const ids = listOf(o.ids), spaceIds = listOf(o.spaceIds);
    const list = furnitureList(model, { ...(ids.length > 0 ? { ids } : {}), ...(spaceIds.length > 0 ? { spaceIds } : {}), ...(expected ? { expected } : {}) });
    if ("refused" in list) return list;
    const units = unitSystemOf(model);
    return {
      template: FURNITURE_LIST_SHEET_ID,
      title: "Furniture and casework",
      inputs: [
        { key: "quantity", label: "Pieces placed", unit: "1", bind: { from: "typed", value: list.quantity }, basis: ids.length > 0 ? "of those named" : spaceIds.length > 0 ? "in the rooms named" : "in the model" },
        { key: "problems", label: "To sort out", unit: "1", bind: { from: "typed", value: list.problems.length }, basis: list.problems.length === 0 ? "nothing found" : "see below" },
      ],
      lookups: [], steps: [], checks: [],
      citations: [{ section: "Read from", note: "The placed pieces, their types and the list a person gave. A mark or product that isn't given stays blank." }],
      sections: [
        {
          title: "Placed", headers: ["Mark", "Piece", "Size", "Product", "Rooms", "Qty"],
          rows: list.rows.length === 0 ? [["None", "", "", "", "", "0"]] : list.rows.map((r) => [
            r.mark ?? "None", r.name, r.sizeMm === null ? "See the part" : [r.sizeMm.width, r.sizeMm.depth, ...(r.sizeMm.height === null ? [] : [r.sizeMm.height])].map((mm) => lengthText(mm, units)).join(" × "),
            r.product ?? "Not given", r.rooms.map((x) => x.number ?? "None").join(", "), String(r.quantity),
          ]),
        },
        ...(list.problems.length > 0 ? [{ title: "To sort out", headers: ["No.", "What"], rows: list.problems.map((p, i) => [String(i + 1), p.message]) }] : []),
      ],
      result: { key: "problems", label: "To sort out" },
      reads: [...new Set([...ids, ...spaceIds, ...list.rows.flatMap((r) => [...r.ids, ...r.rooms.flatMap((x) => (x.spaceId === null ? [] : [x.spaceId]))])])].map(asElementId),
    };
  },
  additionalReads: (_model, request) => {
    // A refused block has no result rows to watch. Placing a named part can make it valid.
    const ids = new Set(listOf(request.options?.ids));
    return (el: BimElement) => isLiveElement(el) && (isFurniturePiece(el) || el.kind === "element_type" || el.kind === "part_type" || el.kind === "space" || (el.kind === "part" && ids.has(el.id)));
  },
};
