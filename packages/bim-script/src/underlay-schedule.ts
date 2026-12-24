import { type ModelState } from "@permitzip/bim-kernel";
import { ScriptRunError } from "./context";
import { planUnderlay } from "./underlay-reads";

export interface ReadDrawingScheduleSpec {
  /** Source units, as linked. Give strictly increasing x boundaries and exclude the header. */
  readonly edges: readonly number[];
  readonly minY: number;
  readonly maxY: number;
  readonly rowTolerance: number;
  readonly layers?: readonly string[];
}
export interface DrawingScheduleRead {
  readonly underlayId: string;
  readonly sourceUnit: string;
  /** Rows in descending source y, then cells in increasing x. */
  readonly rows: readonly { readonly y: number; readonly cells: readonly string[] }[];
  readonly notes: readonly string[];
}

/** Read one text object per cell. Never guess a value when text is split or missing. */
export function readDrawingSchedule(model: ModelState, ref: string, spec: ReadDrawingScheduleSpec): DrawingScheduleRead {
  const { edges, minY, maxY, rowTolerance } = spec;
  if (!Array.isArray(spec.edges) || edges.length < 3 || edges.length > 65 ||
      Array.from(edges).some((x, i) => !Number.isFinite(x) || (i > 0 && x <= (edges[i - 1] ?? Number.NaN)))) {
    throw new ScriptRunError("Give increasing x boundaries for 2 to 64 schedule columns in source units.");
  }
  if (![minY, maxY, rowTolerance].every(Number.isFinite) || minY >= maxY || rowTolerance < 0 || rowTolerance >= maxY - minY) {
    throw new ScriptRunError("Give a source y range and a nonnegative row tolerance smaller than the range.");
  }
  const left = edges[0] ?? 0;
  const right = edges[edges.length - 1] ?? 0;
  const plan = planUnderlay(model, ref, spec.layers, "documents.readDrawingSchedule");
  const texts = (plan.vectors.texts ?? []).filter(t => t.text.trim() && plan.onLayer(t.layerIndex) &&
    t.x >= left && t.x < right && t.y >= minY && t.y <= maxY)
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: { y: number; cells: string[] }[] = [];
  const notes: string[] = [];
  if (!texts.length) notes.push("No schedule text in the selected columns and y range.");
  let i = 0;
  for (let first = texts[0]; first; first = texts[i]) {
    const y = first.y;
    const cells = Array<string>(edges.length - 1).fill("");
    let duplicate = false;
    // Keep an ambiguous chain together, then reject it if its full span exceeds tolerance.
    let last = first;
    for (let t: typeof first | undefined = first; t && (t === first || last.y - t.y <= rowTolerance); t = texts[++i]) {
      const column = edges.findIndex(x => x > t.x) - 1;
      if (cells[column]) duplicate = true;
      cells[column] = t.text.trim();
      last = t;
    }
    if (duplicate || y - last.y > rowTolerance) notes.push(`Ambiguous schedule text near y=${y}. Check row spacing and split cells.`);
    else if (cells.includes("")) notes.push(`Missing schedule cell near y=${y}.`);
    else rows.push({ y, cells });
  }
  return { underlayId: plan.underlay.id, sourceUnit: plan.sourceUnit, rows, notes };
}
