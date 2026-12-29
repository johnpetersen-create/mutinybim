// SPDX-License-Identifier: Apache-2.0
import { isLiveElement, lengthText, unitSystemOf, type BimElement, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { checkRoomLayout, type LayoutStatus } from "./room-layout";

/** `architecture.room_layout` as a live block: each piece standing in a room, checked again each time the sheet draws. */
export const ROOM_LAYOUT_SHEET_ID = "architecture.room_layout";
const WORDS: Readonly<Record<LayoutStatus, string>> = { clear: "Clear", clash: "In the way", unknown: "Not known" };
const KEYS = ["spaceId", "approachMm", "touchMm", "also", "setAside"];

/** Records that are drawn or named, never stood on or walked into. */
const NOT_STANDING: ReadonlySet<string> = new Set(["view", "sheet", "viewport", "drawing_item", "text_note", "field_block", "schedule", "revision", "zone", "mep_system", "service_link", "group", "material", "phase"]);

export const ROOM_LAYOUT_SHEET: CalcSheetTemplateRow = {
  id: ROOM_LAYOUT_SHEET_ID,
  label: "Room layout",
  discipline: "architecture",
  build(model: ModelState, request) {
    const o = request.options ?? {};
    const unknown = Object.keys(o).filter((k) => !KEYS.includes(k));
    if (unknown.length > 0) return { refused: `The room layout takes ${KEYS.join(", ")}. ${unknown.join(", ")} is not an option.` };
    const { spaceId, approachMm, touchMm, also, setAside } = o;
    if (typeof spaceId !== "string") return { refused: "Room layout: choose the room to check." };
    if ((approachMm !== undefined && typeof approachMm !== "number") || (touchMm !== undefined && typeof touchMm !== "number")) return { refused: "Room layout: approachMm and touchMm are numbers of millimeters." };
    if ((setAside !== undefined && typeof setAside !== "string") || (also !== undefined && typeof also !== "string")) return { refused: "Room layout: give also and setAside as ids with commas between." };
    const ids = (text: string | undefined): string[] => (text ?? "").split(",").map((id) => id.trim()).filter((id) => id !== "");
    const aside = ids(setAside);
    const check = checkRoomLayout(model, { spaceId, also: ids(also), setAside: aside, ...(approachMm === undefined ? {} : { approachMm }), ...(touchMm === undefined ? {} : { touchMm }) });
    if ("refused" in check) return check;
    const clashing = check.pieces.filter((p) => p.status === "clash").length;
    return {
      template: ROOM_LAYOUT_SHEET_ID,
      title: "Room layout",
      inputs: [
        { key: "pieces", label: "Furniture and casework in the room", unit: "1", bind: { from: "typed", value: check.pieces.length }, basis: `${check.number} ${check.name}`.trim() },
        { key: "clashing", label: "Pieces in the way", unit: "1", bind: { from: "typed", value: clashing }, basis: `door paths kept clear ${lengthText(check.approachMm, unitSystemOf(model))} deep` },
      ],
      lookups: [], steps: [], checks: [],
      citations: [{ section: "Read from", note: "Each piece's box against the room's outline, what stands in it at the same heights, door swings and paths, and the clear zones of placed parts. No code is applied." }],
      sections: [
        {
          title: "Pieces", headers: ["Piece", "Element", "Result", "Why"],
          rows: check.pieces.length === 0 ? [["None", "", "", ""]] : check.pieces.map((p) => [
            p.label, p.id, WORDS[p.status],
            p.clashes.length > 0 ? [...new Set(p.clashes.map((c) => c.label))].join("; ")
              : p.unsure.length > 0 ? `${p.unsure.join(", ")} is only read as a box around it` : p.status === "unknown" ? "Something on this level can't be read" : "",
          ]),
        },
        ...(check.unread.length > 0 ? [{ title: "Can't be read", headers: ["Element", "What to do"], rows: check.unread.map((id) => [id, "Look at it. If it isn't in the way, add it to setAside."]) }] : []),
        ...(aside.length > 0 ? [{ title: "Set aside by a person", headers: ["Element"], rows: aside.map((id) => [id]) }] : []),
      ],
      result: { key: "clashing", label: "Pieces in the way" },
      reads: [check.spaceId as ElementId, ...check.pieces.map((p) => p.id as ElementId), ...aside.map((id) => id as ElementId)],
    };
  },
  // Anything placed or moved on the level can end up in a piece's way.
  additionalReads: () => (el: BimElement) => isLiveElement(el) && !NOT_STANDING.has(el.kind),
};
