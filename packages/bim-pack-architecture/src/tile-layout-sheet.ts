// SPDX-License-Identifier: Apache-2.0
import { asElementId, hostedIds, lengthText, tileFaceOf, tileLayout, unitSystemOf, type ModelState, type TileLayout } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { measure, measureIn } from "@permitzip/bim-units";

/**
 * `architecture.tile_layout` as a live block: whole and cut tiles over one slab, floor finish or room. Worked from the
 * element each time the sheet draws, so a moved edge or a new opening reprints it.
 */
export const TILE_LAYOUT_SHEET_ID = "architecture.tile_layout";

/** Lengths are model mm. */
const NEEDED = ["lengthMm", "widthMm", "jointMm", "startXMm", "startYMm", "wastePct"] as const;
const OPTIONAL = ["angleDeg", "rowOffset", "perBox", "minCutMm"] as const;
const KEYS: readonly string[] = [...NEEDED, ...OPTIONAL];
/** Cut sizes printed. The rest are totalled on one line. */
const MAX_ROWS = 12;

export function tileLayoutSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => !KEYS.includes(k));
  if (unknown.length > 0) return { refused: `The tile layout takes ${KEYS.join(", ")}; ${unknown.join(", ")} is not an option.` };
  const num = (k: string): number | undefined => (typeof o[k] === "number" ? o[k] : undefined);
  const wrong = KEYS.filter((k) => o[k] !== undefined && num(k) === undefined);
  if (wrong.length > 0) return { refused: `${wrong.join(", ")} must be a number.` };
  const missing = NEEDED.filter((k) => o[k] === undefined);
  if (missing.length > 0) return { refused: `Give ${missing.join(", ")}. The tile, its joint, where it starts and the waste are never assumed.` };
  if (!request.subjectId) return { refused: "Place this block on a slab, a floor finish or a room." };
  const id = String(request.subjectId);
  const face = tileFaceOf(model.elements, id);
  if ("refused" in face) return face;
  const need = (k: (typeof NEEDED)[number]): number => num(k) ?? NaN;
  const [angleDeg, rowOffset, perBox, minCutMm] = OPTIONAL.map(num);
  let t: TileLayout;
  try {
    t = tileLayout(face, {
      lengthMm: need("lengthMm"), widthMm: need("widthMm"), jointMm: need("jointMm"), start: { x: need("startXMm"), y: need("startYMm") }, wasteRatio: need("wastePct") / 100,
      ...(angleDeg === undefined ? {} : { angleDeg }), ...(rowOffset === undefined ? {} : { rowOffset }), ...(perBox === undefined ? {} : { perBox }), ...(minCutMm === undefined ? {} : { minCutMm }),
    });
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) };
  }

  const units = unitSystemOf(model);
  const long = (mm: number): string => lengthText(mm, units);
  const area = (m2: number): string => (units === "imperial" ? `${measureIn(measure("area", m2, "m2"), "ft2").toFixed(1)} sq ft` : `${m2.toFixed(2)} m²`);
  const shown = t.cuts.slice(0, t.cuts.length <= MAX_ROWS + 1 ? undefined : MAX_ROWS), rest = t.cuts.slice(shown.length);
  const el = model.elements[id];
  const sloped = Math.abs(t.surfaceM2 - t.planM2) > 1e-9;
  return {
    template: TILE_LAYOUT_SHEET_ID,
    title: "Tile layout",
    inputs: [
      { key: "order", label: "Tiles to order", unit: "1", bind: { from: "typed", value: t.order }, basis: `${t.needed} laid, ${String(o.wastePct)}% waste` },
      ...(t.boxes === null ? [] : [{ key: "boxes", label: "Boxes", unit: "1" as const, bind: { from: "typed" as const, value: t.boxes }, basis: `${String(perBox)} in a box` }]),
    ],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Order", note: "Each cut takes a new tile, so offcuts aren't used again. Tile size, joint, start point and waste are as entered." },
      ...(face.from === "room" ? [{ section: "Area", note: "The room's outline, whole. Openings in the slab under it aren't left out." }] : []),
      ...(sloped ? [{ section: "Area", note: "Measured on the slope." }] : []),
    ],
    sections: [
      {
        title: "Layout",
        headers: ["What", "Value"],
        rows: [
          ["Tile", `${long(need("lengthMm"))} x ${long(need("widthMm"))}, ${long(need("jointMm"))} joint`],
          ["Rows", `${angleDeg ?? 0}°, each stepped ${Math.round((rowOffset ?? 0) * 100)}%`],
          [sloped ? "Area on the slope" : "Area", area(t.surfaceM2)],
          ["Whole tiles", String(t.full)],
          ["Cut tiles", String(t.cut)],
          ["Smallest cut side", t.smallestCutMm === null ? "No cuts" : long(t.smallestCutMm)],
          ...(t.narrowCuts === null ? [] : [[`Cuts under ${long(minCutMm ?? 0)}`, String(t.narrowCuts)]]),
        ],
      },
      ...(t.cuts.length === 0 ? [] : [{
        title: "Cut tiles",
        headers: ["Along the row", "Across it", "Shape", "Count"],
        rows: [
          ...shown.map((c) => [long(c.lengthMm), long(c.widthMm), c.rectangle ? "Straight" : "Notched or angled", String(c.count)]),
          ...(rest.length === 0 ? [] : [[`${rest.length} more sizes`, "", "", String(rest.reduce((n, c) => n + c.count, 0))]]),
        ],
      }]),
    ],
    result: { key: "order", label: "Tiles to order" },
    reads: [asElementId(id), ...[...hostedIds(model.elements, id)].map(asElementId), ...(el && "typeId" in el && typeof el.typeId === "string" ? [asElementId(el.typeId)] : [])],
  };
}

export const TILE_LAYOUT_SHEET: CalcSheetTemplateRow = {
  id: TILE_LAYOUT_SHEET_ID,
  label: "Tile layout",
  discipline: "architecture",
  build: (model, request) => tileLayoutSheetSpec(model, request),
};
