// SPDX-License-Identifier: Apache-2.0
import { asElementId, isLiveElement, isPlaced, type BimElement, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { ffeSchedule, type FfeRoom } from "./ffe-schedule";

/**
 * FF&E finish legend summary (#2307): aggregates every unique stated finish
 * across the scheduled FF&E items (native furniture and placed library parts),
 * with vendors, FF&E tags, vendor item codes, paired fabrics, rooms and
 * quantities. Items with no finish stated are never guessed or invented in
 * the legend; they are counted and surfaced as missing-finish warnings.
 *
 * Built directly over `ffeSchedule`, so the finish legend and the FF&E
 * schedule always count the exact same items and rooms.
 */

export type FfeFinishLegendWarningKind = "missing_finish" | "finish_case_differs";

export interface FfeFinishLegendWarning {
  readonly kind: FfeFinishLegendWarningKind;
  readonly ids: readonly ElementId[];
  readonly message: string;
}

export interface FfeFinishLegendEntry {
  /** The finish name or code as stated on the item(s). */
  readonly finish: string;
  /** Distinct vendors supplying items in this finish. */
  readonly vendors: readonly string[];
  /** Distinct FF&E tags carrying this finish. */
  readonly tags: readonly string[];
  /** Distinct vendor item codes carrying this finish. */
  readonly itemCodes: readonly string[];
  /** Distinct fabrics paired with this finish. */
  readonly fabrics: readonly string[];
  /** Distinct rooms where items carrying this finish stand (inferred by location). */
  readonly rooms: readonly FfeRoom[];
  /** Pieces carrying this finish that stand in no room. */
  readonly inNoRoom: number;
  /** Total placed pieces carrying this finish. */
  readonly quantity: number;
  /** Distinct scheduled FF&E item rows carrying this finish. */
  readonly itemCount: number;
  /** Element IDs of all placed pieces carrying this finish. */
  readonly ids: readonly ElementId[];
}

export interface FfeFinishLegendMissingItem {
  readonly tag: string | null;
  readonly name: string;
  readonly quantity: number;
  readonly ids: readonly ElementId[];
}

export interface FfeFinishLegend {
  /** Unique stated finishes, sorted alphabetically. */
  readonly entries: readonly FfeFinishLegendEntry[];
  /** Total scheduled FF&E pieces (including those missing a finish). */
  readonly totalQuantity: number;
  /** Scheduled FF&E pieces with a stated finish. */
  readonly finishedQuantity: number;
  /** Scheduled FF&E pieces with no finish stated. */
  readonly missingFinishQuantity: number;
  /** Distinct scheduled FF&E item rows with no finish stated. */
  readonly missingFinishItems: readonly FfeFinishLegendMissingItem[];
  /** Warnings for missing finishes or inconsistent finish capitalization. */
  readonly warnings: readonly FfeFinishLegendWarning[];
}

export interface FfeFinishLegendOptions {
  /** Only FF&E standing in these rooms (spaces), by id. Absent: every FF&E item. */
  readonly roomIds?: readonly string[];
}

const normalizeFinish = (text: string): string => text.trim().replace(/\s+/g, " ").toLowerCase();
const sortAlpha = (values: Iterable<string>): string[] => [...values].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));

/** Aggregates unique stated finishes across the model's FF&E schedule, surfacing missing-finish warnings. */
export function ffeFinishLegend(model: Pick<ModelState, "elements">, options: FfeFinishLegendOptions = {}): FfeFinishLegend | { readonly refused: string } {
  const schedule = ffeSchedule(model, options.roomIds === undefined ? {} : { roomIds: options.roomIds });
  if ("refused" in schedule) return schedule;

  type Acc = {
    finish: string;
    variants: Map<string, number>;
    vendors: Set<string>;
    tags: Set<string>;
    itemCodes: Set<string>;
    fabrics: Set<string>;
    rooms: Map<string, { number: string | null; name: string | null; quantity: number }>;
    inNoRoom: number;
    quantity: number;
    itemCount: number;
    ids: ElementId[];
  };

  const groups = new Map<string, Acc>();
  const missingFinishItems: FfeFinishLegendMissingItem[] = [];
  let finishedQuantity = 0;
  let missingFinishQuantity = 0;

  for (const row of schedule.rows) {
    if (row.finish === null) {
      missingFinishQuantity += row.quantity;
      missingFinishItems.push({ tag: row.tag, name: row.name, quantity: row.quantity, ids: row.ids });
      continue;
    }
    finishedQuantity += row.quantity;
    const key = normalizeFinish(row.finish);
    let acc = groups.get(key);
    if (!acc) {
      acc = {
        finish: row.finish,
        variants: new Map([[row.finish, row.quantity]]),
        vendors: new Set(),
        tags: new Set(),
        itemCodes: new Set(),
        fabrics: new Set(),
        rooms: new Map(),
        inNoRoom: 0,
        quantity: 0,
        itemCount: 0,
        ids: [],
      };
      groups.set(key, acc);
    } else {
      acc.variants.set(row.finish, (acc.variants.get(row.finish) ?? 0) + row.quantity);
    }
    if (row.vendor !== null) acc.vendors.add(row.vendor);
    if (row.tag !== null) acc.tags.add(row.tag);
    if (row.itemCode !== null) acc.itemCodes.add(row.itemCode);
    if (row.fabric !== null) acc.fabrics.add(row.fabric);
    acc.inNoRoom += row.inNoRoom;
    acc.quantity += row.quantity;
    acc.itemCount += 1;
    acc.ids.push(...row.ids);
    for (const room of row.rooms) {
      const prev = acc.rooms.get(room.roomId) ?? { number: room.number, name: room.name, quantity: 0 };
      prev.quantity += room.quantity;
      acc.rooms.set(room.roomId, prev);
    }
  }

  const warnings: FfeFinishLegendWarning[] = [];
  for (const item of missingFinishItems) {
    const label = [item.tag, item.name].filter(Boolean).join(" ");
    warnings.push({
      kind: "missing_finish",
      ids: item.ids,
      message: `${label} (${item.quantity} ${item.quantity === 1 ? "piece" : "pieces"}) has no finish stated.`,
    });
  }

  const entries: FfeFinishLegendEntry[] = [...groups.values()]
    .map((acc): FfeFinishLegendEntry => {
      const sortedIds = [...new Set(acc.ids)].sort();
      const canonical = [...acc.variants.entries()]
        .sort((a, b) => b[1] - a[1] || Number(/^[A-Z]/.test(b[0])) - Number(/^[A-Z]/.test(a[0])) || a[0].localeCompare(b[0], "en", { numeric: true }))[0]?.[0] ?? acc.finish;
      if (acc.variants.size > 1) {
        const spellings = sortAlpha(acc.variants.keys()).join(", ");
        warnings.push({
          kind: "finish_case_differs",
          ids: sortedIds,
          message: `Finish "${canonical}" appears with different spelling or capitalization (${spellings}).`,
        });
      }
      const rooms: FfeRoom[] = [...acc.rooms.entries()]
        .map(([roomId, r]): FfeRoom => ({ roomId: asElementId(roomId), number: r.number, name: r.name, quantity: r.quantity, basis: "inferred" }))
        .sort((a, b) => (a.number ?? "").localeCompare(b.number ?? "", "en", { numeric: true }) || a.roomId.localeCompare(b.roomId));
      return {
        finish: canonical,
        vendors: sortAlpha(acc.vendors),
        tags: sortAlpha(acc.tags),
        itemCodes: sortAlpha(acc.itemCodes),
        fabrics: sortAlpha(acc.fabrics),
        rooms,
        inNoRoom: acc.inNoRoom,
        quantity: acc.quantity,
        itemCount: acc.itemCount,
        ids: sortedIds,
      };
    })
    .sort((a, b) => a.finish.localeCompare(b.finish, "en", { numeric: true }));

  return {
    entries,
    totalQuantity: schedule.quantity,
    finishedQuantity,
    missingFinishQuantity,
    missingFinishItems,
    warnings,
  };
}

/** `architecture.ffe_finish_legend` as a live block: unique FF&E finishes beside an FF&E schedule on a sheet. */
export const FFE_FINISH_LEGEND_SHEET_ID = "architecture.ffe_finish_legend";
const SHEET_OPTION_KEYS = ["roomIds"];
const csvList = (v: unknown): string[] => (typeof v === "string" ? v.split(",").map((x) => x.trim()).filter((x) => x !== "") : []);

function formatRooms(rooms: readonly FfeRoom[], inNoRoom: number): string {
  const parts = rooms.map((r) => `${r.number ?? r.name ?? r.roomId} ×${r.quantity}`);
  if (inNoRoom > 0) parts.push(`no room ×${inNoRoom}`);
  return parts.length > 0 ? parts.join(", ") : "—";
}

export const FFE_FINISH_LEGEND_SHEET: CalcSheetTemplateRow = {
  id: FFE_FINISH_LEGEND_SHEET_ID,
  label: "FF&E finish legend",
  discipline: "architecture",
  build(model: ModelState, request) {
    const o = request.options ?? {};
    const unknown = Object.keys(o).filter((k) => !SHEET_OPTION_KEYS.includes(k));
    if (unknown.length > 0) return { refused: `The FF&E finish legend takes ${SHEET_OPTION_KEYS.join(", ")}. ${unknown.join(", ")} is not an option.` };
    if (o.roomIds !== undefined && typeof o.roomIds !== "string") return { refused: "FF&E finish legend: give roomIds as space ids with commas between." };
    const roomIds = csvList(o.roomIds);
    const legend = ffeFinishLegend(model, roomIds.length > 0 ? { roomIds } : {});
    if ("refused" in legend) return legend;

    const readIds = new Set<ElementId>();
    for (const id of roomIds) readIds.add(asElementId(id));
    for (const entry of legend.entries) {
      for (const id of entry.ids) {
        readIds.add(id);
        const el = model.elements[id];
        if (el && "typeId" in el && typeof el.typeId === "string") readIds.add(asElementId(el.typeId));
      }
      for (const r of entry.rooms) readIds.add(r.roomId);
    }
    for (const item of legend.missingFinishItems) {
      for (const id of item.ids) {
        readIds.add(id);
        const el = model.elements[id];
        if (el && "typeId" in el && typeof el.typeId === "string") readIds.add(asElementId(el.typeId));
      }
    }

    return {
      template: FFE_FINISH_LEGEND_SHEET_ID,
      title: "FF&E finish legend",
      inputs: [
        { key: "finishes", label: "Unique finishes", unit: "1", bind: { from: "typed", value: legend.entries.length }, basis: roomIds.length > 0 ? "in the rooms named" : "in the model" },
        { key: "pieces", label: "Scheduled pieces", unit: "1", bind: { from: "typed", value: legend.totalQuantity }, basis: "furniture and library parts" },
        { key: "missing", label: "Missing finish", unit: "1", bind: { from: "typed", value: legend.missingFinishQuantity }, basis: legend.missingFinishQuantity === 0 ? "all finishes stated" : "see warnings" },
      ],
      lookups: [],
      steps: [],
      checks: [],
      citations: [{ section: "Read from", note: "Unique finishes stated on scheduled furniture types and placed FF&E library parts. Items with no finish stated are listed under Warnings, never guessed." }],
      sections: [
        {
          title: "Finishes",
          headers: ["Finish", "Tags", "Vendors", "Item codes", "Rooms", "Qty"],
          rows: legend.entries.length === 0
            ? [["None", "", "", "", "", "0"]]
            : legend.entries.map((e) => [
                e.finish,
                e.tags.join(", ") || "—",
                e.vendors.join(", ") || "—",
                e.itemCodes.join(", ") || "—",
                formatRooms(e.rooms, e.inNoRoom),
                String(e.quantity),
              ]),
        },
        ...(legend.warnings.length > 0
          ? [{ title: "Warnings", headers: ["No.", "What"], rows: legend.warnings.map((w, i) => [String(i + 1), w.message]) }]
          : []),
      ],
      result: { key: "missing", label: "Missing finish" },
      reads: [...readIds],
    };
  },
  additionalReads: () => (el: BimElement) =>
    isLiveElement(el) && ((el.kind === "component" && el.category === "furniture") || (el.kind === "part" && isPlaced(el)) || el.kind === "element_type" || el.kind === "part_type" || el.kind === "space" || el.kind === "level"),
};
