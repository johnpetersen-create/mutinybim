// SPDX-License-Identifier: Apache-2.0
import { asElementId, lengthText, oneLineItemsExtent, stockSizeText, type DiagramGraphDef, type DiagramLayoutRow, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { flatPatternBounds } from "@permitzip/bim-kernel/formats";
import { Drawing } from "../automation/drawing-paper";
import { ductBlanks, ductBlankSources, savedCutList, type DuctBlank, type DuctBlanks } from "./duct-blanks";

/**
 * A saved duct cut list on a sheet: each blank with its cut and bend lines, the
 * list itself, and everything that has no blank. It is worked out from the duct
 * each time it is drawn, so it follows a duct that is resized or moved. The
 * view's `roots` hint names the saved list and `sheetIndex` the page.
 */
export const DUCT_CUT_LIST_DIAGRAM = "mechanical.duct_cut_list";

const WIDTH = 770;
const PER_PAGE = 8;
const COLUMNS = 4;
const GAP = 12;
const TOP = 62;
const CELL_HEIGHT = 128;
const LIST = TOP + 2 * (CELL_HEIGHT + GAP) + 2;
const NOTES = LIST + 118;

function drawBlank(p: Drawing, blank: DuctBlank, x: number, y: number, w: number, units: UnitSystem, cellHeight: number): void {
  const { min, max } = flatPatternBounds(blank.pattern);
  const wide = max.x - min.x;
  const tall = max.y - min.y;
  const h = cellHeight - 26;
  const k = Math.min((w - 8) / wide, h / tall);
  const left = x + (w - wide * k) / 2;
  const foot = y + 10 + (h + tall * k) / 2;
  const at = (q: Vec2): [number, number] => [left + (q.x - min.x) * k, foot - (q.y - min.y) * k];
  p.text(x, y + 4, `${blank.mark}   ×${blank.qty}`, 4.4, "left", w, true);
  const [first] = blank.pattern.outline;
  p.poly([...blank.pattern.outline, ...(first ? [first] : [])].map(at), "heavy");
  for (const [a, b] of blank.pattern.slits) p.line(...at(a), ...at(b), "heavy");
  for (const [a, b] of blank.pattern.bends) p.line(...at(a), ...at(b), "thin", true);
  const dimension = blank.neutralDiameterMm === undefined ? lengthText : stockSizeText;
  const neutral = blank.neutralDiameterMm === undefined ? "" : `    Neutral diameter ${dimension(blank.neutralDiameterMm, units)}`;
  p.text(x + w / 2, y + cellHeight - 9, `${dimension(wide, units)} × ${dimension(tall, units)}${neutral}`, 3.6, "center", w);
}

function drawList(p: Drawing, made: DuctBlanks, name: string, page: number, pages: number, units: UnitSystem): void {
  const { spec, totals, notLaidOut } = made;
  const metric = units === "metric";
  const area = (m2: number): string => (metric ? `${m2.toFixed(2)} m²` : `${(m2 / 0.09290304).toFixed(1)} SF`);
  const weight = (kg: number): string => (metric ? `${kg.toFixed(1)} kg` : `${(kg / 0.45359237).toFixed(1)} lb`);
  const small = (mm: number): string => stockSizeText(mm, units);
  p.line(0, 0, WIDTH, 0, "heavy");
  p.text(0, 12, `DUCT CUT LIST    /    ${name}`, 7, "left", 560, true);
  p.text(WIDTH, 12, pages > 1 ? `PAGE ${page} OF ${pages}` : "", 4.1, "right", 200, true);
  p.line(0, 24, WIDTH, 24, "heavy");
  p.text(0, 32, `Sheet: ${spec.sheet.gauge}, ${small(spec.sheet.thicknessMm)} thick.   Joint length: ${spec.round ? small(spec.jointLengthMm) : lengthText(spec.jointLengthMm, units)}.   Seam: ${spec.seam.name}, pocket ${small(spec.seam.pocketMm)}, flange ${small(spec.seam.flangeMm)}.`, 3.8, "left", WIDTH);
  p.text(0, 40, `Connector: ${spec.connector.name}, ${small(spec.connector.allowanceMm)} past each end, corner notch ${small(spec.connector.cornerNotchMm)}.   Solid lines are cut. Dashed lines are bent. Each blank is drawn to fit its box.`, 3.8, "left", WIDTH);
  p.line(0, 47, WIDTH, 47, "medium");

  const shown = made.blanks.slice((page - 1) * PER_PAGE, page * PER_PAGE);
  // A pair of rolled blanks can use the full drawing area to show the closely spaced seam lines.
  const pair = shown.length <= 2 && shown.every(b => b.neutralDiameterMm !== undefined);
  const columns = pair ? 2 : COLUMNS;
  const w = (WIDTH - GAP * (columns - 1)) / columns;
  const height = pair ? 2 * CELL_HEIGHT + GAP : CELL_HEIGHT;
  for (const [i, blank] of shown.entries()) drawBlank(p, blank, (i % columns) * (w + GAP), TOP + Math.floor(i / columns) * (height + GAP), w, units, height);

  p.table(0, LIST, [80, 40, 160, 110, 80, 80, 110, 55, 55], ["Mark", "Qty", "Piece", "Duct size", "Length", "Gauge", "Blank", "Area each", "Weight each"],
    shown.map((b) => {
      const dimension = b.neutralDiameterMm === undefined ? lengthText : stockSizeText;
      return [b.mark, String(b.qty), b.piece, b.size, dimension(b.lengthMm, units), b.gauge,
        `${dimension(b.blankWidthMm, units)} × ${dimension(b.blankLengthMm, units)}`, area(b.areaM2), weight(b.weightKg)];
    }), 11, 3.4);
  p.text(0, LIST + 11 * (shown.length + 1) + 7, `Whole list: ${totals.blanks} blanks, ${area(totals.areaM2)} of sheet, ${weight(totals.weightKg)}.`, 3.8, "left", WIDTH, true);

  p.heading(0, NOTES, 470, "NO BLANK");
  let y = NOTES + 14;
  if (notLaidOut.length === 0) p.text(0, y, "Nothing. Every piece on the list is laid out.", 3.6, "left", 470);
  for (const [i, n] of notLaidOut.entries()) {
    if (y > 494) {
      p.text(0, y, `${notLaidOut.length - i} more are in no-blank.csv, exported with the drawings.`, 3.6, "left", 470, true);
      break;
    }
    y = p.paragraph(0, y, 470, `${n.what}: ${n.reason}`, 3.6, 6) + 1;
  }
  p.heading(490, NOTES, WIDTH - 490, "HOW IT IS MEASURED");
  [...made.basis, "Flat shapes, not machine code. The machine's own software nests and cuts them."].reduce((at, line) => p.paragraph(490, at, WIDTH - 490, line, 3.6, 6) + 1.5, NOTES + 14);
  p.line(0, 520, WIDTH, 520, "medium");
}

const kind = DUCT_CUT_LIST_DIAGRAM;

export const DUCT_CUT_LIST_GRAPH: DiagramGraphDef = {
  kind,
  ui: { schematicHints: false, emptyMessage: "Choose a saved duct cut list." },
  build(elements, hints) {
    const saved = savedCutList(elements, hints.roots?.[0] ?? "");
    if (typeof saved === "string") return { roots: [], warnings: [], reads: [] };
    return {
      roots: [{ id: saved.id, elementId: asElementId(saved.id), kind, labelKind: "equipment", name: saved.name, lines: [], levelId: null, service: "fabrication", children: [] }],
      warnings: [],
      reads: [saved.id, ...ductBlankSources(elements, saved.spec)].sort(),
    };
  },
};

export const DUCT_CUT_LIST_LAYOUT: DiagramLayoutRow = {
  kind,
  label: "Duct cut list",
  serviceSections: false,
  check: () => null,
  layout: () => ({ refused: "A duct cut list is drawn from a saved list." }),
  layoutGraph({ elements, roots, hints, units = "imperial" }) {
    const saved = savedCutList(elements, roots[0]?.id ?? "");
    if (typeof saved === "string") return { refused: `${saved}.` };
    const made = ductBlanks({ elements, settings: { unitSystem: units } }, saved.spec);
    const pages = Math.max(1, Math.ceil(made.blanks.length / PER_PAGE));
    const page = hints.sheetIndex ?? 1;
    if (page > pages) return { refused: `"${saved.name}" has ${pages === 1 ? "one page" : `${pages} pages`}, so there is no page ${page}.` };
    const p = new Drawing(saved.id);
    drawList(p, made, saved.name, page, pages, units);
    return {
      items: p.items, extent: oneLineItemsExtent(p.items),
      nodes: [{ id: saved.id, name: saved.name, kind, depth: 0, center: { x: 373.45, y: 252.2 } }],
      ranges: { [saved.id]: [0, p.items.length] },
    };
  },
};
