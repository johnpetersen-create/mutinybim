// SPDX-License-Identifier: Apache-2.0
import { csvCells, csvLine, csvPlain } from "../csv-cells";
import { registerBuiltinExportTarget, ExportTargetError, type ExportTargetDef, type ExportTargetInput, type ExportTargetOutput } from "./target-point";
import { describeLayoutBasis, layoutBasisOf, layoutCoordinateText, layoutPointProblems, layoutPointToSite, type LayoutBasis, type LayoutColumnOrder, type LayoutPoint, type LayoutSiteCoordinates } from "../datums/layout-points";
export * from "../datums/layout-points";

export interface LayoutPointsCsv {
  readonly text: string;
  readonly rows: readonly (LayoutPoint & LayoutSiteCoordinates)[];
}

export interface ParsedLayoutPointCsvRow extends LayoutSiteCoordinates {
  readonly name: string;
  readonly code: string;
  readonly anchorType?: string;
  readonly embedmentMm?: number;
}

/**
 * The point file: a header line, then `name, northing, easting, elevation, code`
 * per point (or easting first), CRLF line ends. When any point carries optional
 * anchor metadata (`anchorType` or `embedmentMm`), appends `anchor_type,embedment_mm`
 * columns (left blank on points that don't carry them).
 */
export function writeLayoutPointsCsv(basis: LayoutBasis, points: readonly LayoutPoint[], order: LayoutColumnOrder = "northing_easting"): LayoutPointsCsv {
  const problems = layoutPointProblems(points);
  if (problems.length) throw new ExportTargetError(`${problems.join(" ")} Nothing was written.`);
  const n = layoutCoordinateText;
  const hasAnchorMeta = points.some((p) => p.anchorType !== undefined || p.embedmentMm !== undefined);
  const rows = points.map((p) => ({
    ...p,
    name: p.name.trim(),
    ...(p.anchorType !== undefined ? { anchorType: p.anchorType.trim() } : {}),
    ...layoutPointToSite(basis, p),
  }));
  const baseHead = order === "easting_northing" ? "name,easting,northing,elevation,code" : "name,northing,easting,elevation,code";
  const head = hasAnchorMeta ? `${baseHead},anchor_type,embedment_mm` : baseHead;
  const lines = rows.map((r) => {
    const base = [r.name, ...(order === "easting_northing" ? [n(r.easting), n(r.northing)] : [n(r.northing), n(r.easting)]), n(r.elevation), r.code];
    return hasAnchorMeta
      ? csvLine([...base, r.anchorType ?? "", r.embedmentMm !== undefined ? String(r.embedmentMm) : ""])
      : base.join(",");
  });
  return { text: [head, ...lines].join("\r\n") + "\r\n", rows };
}

/** Read a file `writeLayoutPointsCsv` wrote back into names, codes, site coordinates, and any optional anchor metadata. */
export function readLayoutPointsCsv(text: string): readonly ParsedLayoutPointCsvRow[] {
  const parsed = csvCells(text);
  const table = Array.isArray(parsed)
    ? parsed.filter((r) => r.some((c) => c.length > 0))
    : text.split(/\r?\n/).filter((l) => l.length > 0).map((line) => line.split(","));
  const [cols = [], ...rows] = table;
  const at = (c: string) => cols.indexOf(c);
  const typeIdx = at("anchor_type");
  const embIdx = at("embedment_mm");
  return rows.map((v) => {
    const rawType = typeIdx >= 0 ? csvPlain(v[typeIdx] ?? "") : "";
    const rawEmb = embIdx >= 0 ? (v[embIdx] ?? "").trim() : "";
    const emb = rawEmb ? Number(rawEmb) : NaN;
    return {
      name: v[at("name")] ?? "",
      code: v[at("code")] ?? "",
      northing: Number(v[at("northing")]),
      easting: Number(v[at("easting")]),
      elevation: Number(v[at("elevation")]),
      ...(rawType ? { anchorType: rawType } : {}),
      ...(Number.isFinite(emb) && emb > 0 ? { embedmentMm: emb } : {}),
    };
  });
}


// ---- The export target ----

function pointsOption(raw: unknown): readonly LayoutPoint[] {
  if (!Array.isArray(raw)) throw new ExportTargetError("A layout point file needs its points: documents.exportModel(ctx, { format: \"layout-points-csv\", points }) with points from documents.layoutPoints. Nothing was written.");
  return raw as readonly LayoutPoint[];
}

function orderOption(raw: unknown): LayoutColumnOrder {
  if (raw === undefined || raw === "northing_easting") return "northing_easting";
  if (raw === "easting_northing") return "easting_northing";
  throw new ExportTargetError(`Column order ${JSON.stringify(raw)} isn't known: use "northing_easting" or "easting_northing". Nothing was written.`);
}

function fileNameOf(input: ExportTargetInput): string {
  const raw = input.fileName?.trim();
  if (raw) return raw.toLowerCase().endsWith(".csv") ? raw : `${raw}.csv`;
  const stem = (input.project.number ?? input.project.name).replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "layout";
  return `${stem}-layout-points.csv`;
}

/**
 * `layout-points-csv`: a plain CSV point file for total stations and layout tools,
 * `name, northing, easting, elevation, code` in the saved projected CRS and its unit.
 * Options: `points` (`LayoutPoint[]`, model mm) and `columns` (`"northing_easting"` default, or `"easting_northing"`).
 * Refuses a model with no saved survey basis, saying what to set.
 */
export const LAYOUT_POINTS_CSV_TARGET: ExportTargetDef = {
  id: "layout-points-csv",
  label: "Layout points (CSV)",
  extension: ".csv",
  mediaType: "text/csv",
  scopes: ["model"],
  write(input): ExportTargetOutput {
    const found = layoutBasisOf(input.model);
    if ("problem" in found) throw new ExportTargetError(found.problem);
    const points = pointsOption(input.options?.points);
    const order = orderOption(input.options?.columns);
    const { text, rows } = writeLayoutPointsCsv(found.basis, points, order);
    const codeCounts = new Map<string, number>();
    for (const r of rows) codeCounts.set(r.code, (codeCounts.get(r.code) ?? 0) + 1);
    // The total owns "points". A colon is outside the code alphabet, so this alias is unique.
    const counts = Object.fromEntries([
      ["points", rows.length] as const,
      ...Array.from(codeCounts, ([code, count]) => [code === "points" ? "code:points" : code, count] as const),
    ]);
    const byCode = Array.from(codeCounts, ([code, count]) => `${count} ${code}`).join(", ");
    const warnings: string[] = [];
    if (!found.basis.crsCode) warnings.push("The saved coordinate system has a name but no authority code (EPSG:...). Check it with the surveyor.");
    if (!found.basis.verticalDatum) warnings.push("No vertical datum is saved; elevations are from the project base point's saved elevation.");
    const hasAnchorMeta = rows.some((r) => r.anchorType !== undefined || r.embedmentMm !== undefined);
    return {
      bytes: new TextEncoder().encode(text),
      fileName: fileNameOf(input),
      summary: `${rows.length} layout points (${byCode}), columns name, ${order === "easting_northing" ? "easting, northing" : "northing, easting"}, elevation, code${hasAnchorMeta ? ", anchor_type, embedment_mm" : ""}. Basis: ${describeLayoutBasis(found.basis)}.`,
      warnings,
      counts,
    };
  },
};

registerBuiltinExportTarget(LAYOUT_POINTS_CSV_TARGET);
