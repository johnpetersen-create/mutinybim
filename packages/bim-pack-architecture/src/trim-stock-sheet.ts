// SPDX-License-Identifier: Apache-2.0
import { asElementId, hostedIds, lengthText, trimStockTakeoff, unitSystemOf, type ModelState, type TrimStockLine, type TrimStockTakeoff } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";

/**
 * `architecture.trim_stock` as a live block: the baseboard and crown of the named rooms, what lengths to buy and what
 * to cut from each. Built from the rooms each time the sheet draws, so moving a door reprints it.
 */
export const TRIM_STOCK_SHEET_ID = "architecture.trim_stock";

const NUMBERS = ["baseboardHeightMm", "crownTopMm", "crownHeightMm", "kerfMm", "allowanceMm", "shortestJoinedMm"] as const;
type NumberKey = (typeof NUMBERS)[number];
const LISTS = ["spaceIds", "stockMm"] as const;

const NOT_MEASURED: Record<TrimStockTakeoff["notMeasured"][number]["reason"], string> = {
  not_found: "is not in the model",
  no_wall_edges: "is not a room found from its walls",
  walls_open: "is no longer closed by its walls",
};
const ISSUE: Record<TrimStockLine["issues"][number]["problem"], string> = {
  unknown_opening: "has an opening whose size or place isn't known",
  wall_misses_trim: "doesn't cover the trim's height",
  unsupported_host: "has openings that can't be placed along it",
  missing_element: "is no longer in the model",
};
const SHORT: Record<TrimStockLine["trim"], string> = { baseboard: "Base", crown: "Crown" };
const TITLE: Record<TrimStockLine["trim"], string> = { baseboard: "Baseboard", crown: "Crown" };

/** A block's option holds one value, so a list is written with commas: "2400, 4800". */
const listOf = (v: unknown): readonly string[] => (typeof v === "string" || typeof v === "number" ? String(v).split(",").map((x) => x.trim()).filter((x) => x !== "") : []);

export function trimStockSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => !([...NUMBERS, ...LISTS] as readonly string[]).includes(k));
  if (unknown.length > 0) return { refused: `Trim to buy takes ${[...LISTS, ...NUMBERS].join(", ")}; ${unknown.join(", ")} is not an option.` };
  const wrong = NUMBERS.find((k) => o[k] !== undefined && typeof o[k] !== "number");
  if (wrong) return { refused: `${wrong} must be a number of millimetres.` };
  const number = (k: NumberKey): number | undefined => { const v = o[k]; return typeof v === "number" ? v : undefined; };
  const stockMm = listOf(o.stockMm).map(Number);
  if (stockMm.length === 0 || !stockMm.every(Number.isFinite)) return { refused: 'Give stockMm: the lengths that can be bought, in millimetres, with commas between: "2400, 4800".' };
  const kerfMm = number("kerfMm");
  if (kerfMm === undefined) return { refused: "Give kerfMm: the width one saw cut takes out." };
  if (o.spaceIds !== undefined && typeof o.spaceIds !== "string") return { refused: "spaceIds must be room ids with commas between." };
  const spaceIds = [...new Set([...(request.subjectId ? [String(request.subjectId)] : []), ...listOf(o.spaceIds)])];
  if (spaceIds.length === 0) return { refused: "Place this block on a room, or name the rooms in spaceIds." };

  const [baseboardHeightMm, crownTop, crownHeight, allowanceMm, shortestJoinedMm] = [number("baseboardHeightMm"), number("crownTopMm"), number("crownHeightMm"), number("allowanceMm"), number("shortestJoinedMm")];
  if (crownHeight !== undefined && crownTop === undefined) return { refused: "crownHeightMm needs crownTopMm, the height of the crown's top edge." };
  let t: TrimStockTakeoff;
  try {
    t = trimStockTakeoff(model.elements, {
      spaceIds, stockMm, kerfMm,
      ...(baseboardHeightMm !== undefined ? { baseboardHeightMm } : {}),
      ...(crownTop !== undefined ? { crown: { topMm: crownTop, ...(crownHeight !== undefined ? { heightMm: crownHeight } : {}) } } : {}),
      ...(allowanceMm !== undefined ? { allowanceMm } : {}), ...(shortestJoinedMm !== undefined ? { shortestJoinedMm } : {}),
    });
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) };
  }

  const units = unitSystemOf(model);
  const len = (mm: number): string => lengthText(mm, units);
  const nameOf = (id: string): string => { const el = model.elements[id]; return el && "number" in el && typeof el.number === "string" && el.number !== "" ? el.number : id; };
  const left = [
    ...t.notMeasured.map((r) => `${nameOf(r.spaceId)} ${NOT_MEASURED[r.reason]}.`),
    ...t.lines.flatMap((l) => [
      ...l.tooLong.map((c) => `${c.key}, ${len(c.cutMm)}, is longer than every length on offer.`),
      ...l.issues.map((i) => `${TITLE[l.trim]} in ${nameOf(i.spaceId)}, ${len(i.lengthMm)} of wall: ${i.elementIds.join(", ")} ${ISSUE[i.problem]}.`),
    ]),
  ];
  // Even a wall covered by a single opening can gain trim when the opening changes.
  const walls = new Set(spaceIds.flatMap((id) => {
    const space = model.elements[id];
    return space?.kind === "space" && space.bounds.kind === "bounded" ? space.bounds.boundary.map((edge) => edge.elementId) : [];
  }));
  const reads = new Set(spaceIds.map(asElementId));
  for (const wall of walls) {
    for (const id of [wall, ...hostedIds(model.elements, wall)]) {
      reads.add(asElementId(id));
      const element = model.elements[id];
      if (element && "typeId" in element && typeof element.typeId === "string") reads.add(asElementId(element.typeId));
    }
  }
  return {
    template: TRIM_STOCK_SHEET_ID,
    title: `Trim to buy and cut: ${spaceIds.map(nameOf).join(", ")}`,
    inputs: [
      { key: "kerf", label: "Saw cut", unit: "mm", bind: { from: "typed", value: kerfMm }, basis: "as entered" },
      { key: "allowance", label: "Added to each piece", unit: "mm", bind: { from: "typed", value: allowanceMm ?? 0 }, basis: "as entered" },
      { key: "left", label: "Not in this list", unit: "1", bind: { from: "typed", value: left.length }, basis: left.length === 0 ? "every edge measured" : "see below" },
    ],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Length", note: "Along the inside wall faces, corner to corner, less the openings the trim meets. Inside corners add no length." },
      { section: "Least for these cuts?", note: "Yes means no shorter total length of stock covers the listed cuts. Other joint positions may use less stock." },
      { section: "Piece", note: "Room, B for baseboard or C for crown, and its place round the room." },
    ],
    sections: [
      {
        title: "Buy",
        headers: ["Trim", "Lengths to buy", "Total", "On wall", "Left", "Least for these cuts?"],
        rows: t.lines.map((l) => [
          SHORT[l.trim], l.buy.map((b) => `${b.count} at ${len(b.stockMm)}`).join(", ") || "none", len(l.plan.boughtMm),
          len(l.cuts.reduce((sum, c) => sum + c.netMm, 0)), len(l.plan.offcutMm), l.plan.least ? "yes" : "not sure",
        ]),
      },
      ...t.lines.map((l) => ({
        title: `Cut the ${TITLE[l.trim].toLowerCase()}`,
        headers: ["No.", "From", "Pieces", "Left over"],
        rows: l.plan.sticks.map((s, i) => [String(i + 1), len(s.stockMm), s.pieces.map((p) => `${p.key}: ${len(p.lengthMm)}`).join(", "), len(s.offcutMm)]),
      })),
      ...(left.length > 0 ? [{ title: "Not in this list", headers: ["What", "Why"], rows: left.map((why, i) => [String(i + 1), why]) }] : []),
    ],
    result: { key: "left", label: "Not in this list" },
    reads: [...reads],
  };
}

export const TRIM_STOCK_SHEET: CalcSheetTemplateRow = {
  id: TRIM_STOCK_SHEET_ID,
  label: "Trim to buy and cut",
  discipline: "architecture",
  subjectKinds: ["space"],
  build: (model, request) => trimStockSheetSpec(model, request),
};
