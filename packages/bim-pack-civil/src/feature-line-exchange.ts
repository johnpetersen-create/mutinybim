// SPDX-License-Identifier: Apache-2.0
import { isLiveElement, readOptionPieces, recordsOfKinds, unitSystemOf, type BimElement, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { PackReadDef, PackReadScope } from "@permitzip/bim-pack/runtime";
import { FEATURE_LINE_KIND, featureLineExchangePath } from "./feature-lines";

/**
 * Which grading feature lines an IFC file carries as true 3D curves, and why any does not.
 *
 * The answer comes from the same face the IFC export writes from (`shape.polyline3d` on the feature line row,
 * `featureLineExchangePath`), so a script, a sheet and the file agree point for point. A line with a curve is
 * written as an `IfcPolyline` in an `Axis` / `Curve3D` representation; a line without one keeps its name in the
 * file, with no placement and no curve, and the export warns. Reads only.
 */

export const FEATURE_LINE_EXCHANGE_READ_ID = "civil.feature_line_exchange";
export const FEATURE_LINE_EXCHANGE_SHEET_ID = "civil.feature_line_exchange";

/** One feature line as an exchange file states it. Lengths in millimetres, z above project zero. */
export type FeatureLineExchangeRow =
  | {
    readonly id: string; readonly name: string; readonly role: string; readonly closed: boolean;
    readonly curve: true;
    readonly pointsMm: readonly { readonly x: number; readonly y: number; readonly z: number }[];
    readonly lengthMm: number; readonly lowMm: number; readonly highMm: number;
  }
  | { readonly id: string; readonly name: string | null; readonly role: string | null; readonly closed: boolean | null; readonly curve: false; readonly reason: string };

export interface FeatureLineExchangeResult {
  readonly lines: readonly FeatureLineExchangeRow[];
  /** How many lines the file carries as 3D curves, and how many without one. */
  readonly curves: number;
  /** Live feature lines exported without curve geometry. */
  readonly withoutCurve: number;
  /** Distinct requested IDs that do not identify a live feature line. */
  readonly notWritten: number;
}

export interface FeatureLineExchangeInput {
  /** Omit for every feature line in the model, or pass [] for none. */
  readonly featureLineIds?: readonly string[];
}

type Refusal = { readonly refused: string };

function rowOf(el: BimElement, elements: Readonly<Record<string, BimElement>>): FeatureLineExchangeRow {
  const path = featureLineExchangePath(el, elements);
  if (!path.ok) {
    const line = path.line;
    return { id: el.id, name: line?.name ?? null, role: line?.role ?? null, closed: line?.closed ?? null, curve: false, reason: path.reason };
  }
  const pts = path.pointsMm;
  let lengthMm = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (!a || !b) continue;
    lengthMm += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  }
  const zs = pts.map((p) => p.z);
  return {
    id: el.id, name: path.line.name, role: path.line.role, closed: path.line.closed, curve: true,
    pointsMm: pts, lengthMm, lowMm: Math.min(...zs), highMm: Math.max(...zs),
  };
}

/** Surface ids a line's points are set on that this model does not hold. */
function unseenSurfaces(el: BimElement, model: ModelState): string[] {
  const vertices = (el as { vertices?: unknown }).vertices;
  if (!Array.isArray(vertices)) return [];
  const out = new Set<string>();
  for (const v of vertices) {
    const id = (v as { relativeToSurfaceId?: unknown } | null)?.relativeToSurfaceId;
    if (typeof id === "string" && !model.elements[id]) out.add(id);
  }
  return [...out];
}

/**
 * Feature lines as an IFC file states them. Omitted `featureLineIds`: every live feature line, which needs every
 * feature line in the model read (a level or zone filter does not hold them all). `[]`: none. A named id that is not
 * in the model is reported as a row without a curve, saying so; one that is outside a partial read is refused, as is a
 * point set on a surface the read does not hold, since its height cannot be known from what was read.
 */
export function evaluateFeatureLineExchange(model: ModelState, input: unknown, scope?: PackReadScope): FeatureLineExchangeResult | Refusal {
  const raw = (input ?? {}) as Record<string, unknown>;
  if (typeof raw !== "object" || Array.isArray(raw)) return { refused: "Pass an object such as { featureLineIds: [\"fl-swale\"] }, or {} for every feature line." };
  const unknown = Object.keys(raw).filter((k) => k !== "featureLineIds");
  if (unknown.length > 0) return { refused: `Unknown option ${unknown.map((k) => `"${k}"`).join(", ")}. The only option is featureLineIds.` };
  const ids = raw.featureLineIds;
  const complete = scope?.complete === true;
  const holdsLines = complete || scope?.holdsAll(FEATURE_LINE_KIND) === true;
  let records: BimElement[];
  const named = new Map<string, FeatureLineExchangeRow>();
  if (ids === undefined) {
    if (!holdsLines) return { refused: `To read every feature line, add "${FEATURE_LINE_KIND}" to reads.kinds and run without a level or zone filter. Otherwise name them in featureLineIds.` };
    records = [...recordsOfKinds(model.elements, [FEATURE_LINE_KIND])].filter(isLiveElement).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  } else {
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || id.trim() === "")) return { refused: "featureLineIds must be a list of feature line ids (non-empty text)." };
    records = [];
    for (const id of new Set((ids as string[]).map((s) => s.trim()))) {
      const el = model.elements[id];
      if (!el) {
        if (!holdsLines) return { refused: `"${id}" is not in what the script read. Add it to reads.ids, or "${FEATURE_LINE_KIND}" to reads.kinds.` };
        named.set(id, { id, name: null, role: null, closed: null, curve: false, reason: "No element has this id. It may have been deleted." });
      } else if (String(el.kind) !== FEATURE_LINE_KIND) {
        named.set(id, { id, name: null, role: null, closed: null, curve: false, reason: `It is a ${el.kind}, not a feature line.` });
      } else if (!isLiveElement(el)) {
        named.set(id, { id, name: null, role: null, closed: null, curve: false, reason: "It is deleted, so the file leaves it out." });
      } else records.push(el);
    }
  }
  if (!complete) {
    for (const el of records) {
      const missing = unseenSurfaces(el, model);
      if (missing.length > 0) return { refused: `${el.id} has points set on ${missing.map((s) => `"${s}"`).join(", ")}, which the script did not read. Add the surface to reads.ids, or read the whole model.` };
    }
  }
  for (const el of records) named.set(el.id, rowOf(el, model.elements));
  const order = ids === undefined ? records.map((r) => r.id) : [...new Set((ids as string[]).map((s) => s.trim()))];
  const lines = order.flatMap((id) => named.get(id) ?? []);
  const curves = lines.filter((l) => l.curve).length;
  return { lines, curves, withoutCurve: records.length - curves, notWritten: lines.length - records.length };
}

export const CIVIL_FEATURE_LINE_EXCHANGE_READ = {
  id: FEATURE_LINE_EXCHANGE_READ_ID,
  label: "Which grading feature lines an IFC file carries as 3D curves, with their points, and why any does not",
  run(model: ModelState, input: unknown, scope?: PackReadScope) {
    return evaluateFeatureLineExchange(model, input, scope);
  },
} satisfies PackReadDef;

/** The sheet table for an exchange read, in the model's units. Exported for tests and the Showcase. */
export function featureLineExchangeSheetSpec(result: FeatureLineExchangeResult, unitSystem: "imperial" | "metric"): CalcSheetSpec {
  const metric = unitSystem === "metric";
  const unit = metric ? "m" : "ft";
  const len = (mm: number) => (mm / (metric ? 1000 : 304.8)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const curveRows = result.lines.flatMap((l) => (l.curve
    ? [[l.name, l.role.replace(/_/g, " "), l.closed ? "closed" : "open", String(l.pointsMm.length), `${len(l.lowMm)} ${unit}`, `${len(l.highMm)} ${unit}`, `${len(l.lengthMm)} ${unit}`]]
    : []));
  const missing = result.lines.flatMap((l) => (l.curve ? [] : [[l.name ?? l.id, l.reason]]));
  return {
    template: FEATURE_LINE_EXCHANGE_SHEET_ID,
    title: "Feature lines in an IFC file",
    inputs: [
      { key: "curves", label: "Written as 3D curves", unit: "lines", bind: { from: "typed", value: result.curves }, basis: "IfcPolyline in an Axis / Curve3D representation, placed in its storey" },
      { key: "without_curve", label: "Written without a curve", unit: "lines", bind: { from: "typed", value: result.withoutCurve }, basis: "named in the file, with no placement or curve; the export warns" },
      ...(result.notWritten > 0 ? [{
        key: "not_written", label: "Not written as feature lines", unit: "lines",
        bind: { from: "typed" as const, value: result.notWritten }, basis: "missing, deleted or not a feature line",
      }] : []),
    ],
    lookups: [],
    steps: [],
    checks: [],
    citations: [],
    sections: [
      { title: "3D curves", headers: ["Line", "Role", "Loop", "Points", "Low", "High", "3D length"], rows: curveRows.length > 0 ? curveRows : [["none", "", "", "", "", "", ""]] },
      ...(missing.length > 0 ? [{ title: "No curve", headers: ["Line", "Why"], rows: missing }] : []),
    ],
    result: { key: "curves", label: "Written as 3D curves" },
  };
}

export const FEATURE_LINE_EXCHANGE_SHEET: CalcSheetTemplateRow = {
  id: FEATURE_LINE_EXCHANGE_SHEET_ID,
  label: "Feature lines in an IFC file",
  discipline: "civil",
  build(model: ModelState, request) {
    const options = request.options ?? {};
    const chunks = readOptionPieces(options, "featureLineIds");
    if (chunks !== null && typeof chunks !== "string") return chunks;
    const raw = options.featureLineIds;
    let ids: unknown;
    if (chunks !== null) {
      if (raw !== undefined) return { refused: "The block has two feature line filters." };
      try { ids = JSON.parse(chunks); } catch { ids = null; }
      if (!Array.isArray(ids)) return { refused: "The block's feature line list is incomplete or unreadable." };
    } else if (raw !== undefined) {
      // Older blocks store the selection as comma-separated text.
      if (typeof raw !== "string") return { refused: "The block's feature line filter must be text." };
      ids = raw.split(",").map((s) => s.trim()).filter((s) => s !== "");
    }
    const result = evaluateFeatureLineExchange(model, ids === undefined ? {} : { featureLineIds: ids }, { complete: true, holdsAll: () => true });
    if ("refused" in result) return { refused: `Feature lines in an IFC file: ${result.refused}` };
    return { ...featureLineExchangeSheetSpec(result, unitSystemOf(model)), reads: result.lines.map((l) => l.id as ElementId) };
  },
};
