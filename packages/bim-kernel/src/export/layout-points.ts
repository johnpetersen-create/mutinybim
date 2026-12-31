// SPDX-License-Identifier: Apache-2.0
import { csvCells, csvLine, csvPlain } from "../csv-cells";
import { registerBuiltinExportTarget, ExportTargetError, type ExportTargetDef, type ExportTargetInput, type ExportTargetOutput } from "./target-point";
import { describeLayoutBasis, layoutBasisOf, layoutCoordinateText, layoutPointProblems, layoutPointToSite, type LayoutBasis, type LayoutColumnOrder, type LayoutPoint, type LayoutSiteCoordinates } from "../datums/layout-points";
export * from "../datums/layout-points";

export interface LayoutPointsCsv {
  readonly text: string;
  readonly rows: readonly (LayoutPoint & LayoutSiteCoordinates)[];
}

export interface LayoutPointsDxf {
  readonly text: string;
  readonly rows: readonly (LayoutPoint & LayoutSiteCoordinates)[];
  readonly layers: readonly string[];
}

export interface LayoutPointsLandXml {
  readonly text: string;
  readonly rows: readonly (LayoutPoint & LayoutSiteCoordinates)[];
}

export interface LayoutPointReadRow extends LayoutSiteCoordinates {
  readonly name: string;
  readonly code: string;
  readonly anchorType?: string;
  readonly embedmentMm?: number;
}

export type ParsedLayoutPointCsvRow = LayoutPointReadRow;

function transformedRows(basis: LayoutBasis, points: readonly LayoutPoint[]): readonly (LayoutPoint & LayoutSiteCoordinates)[] {
  const problems = layoutPointProblems(points);
  if (problems.length) throw new ExportTargetError(`${problems.join(" ")} Nothing was written.`);
  return points.map((p) => ({
    ...p,
    name: p.name.trim(),
    ...(p.anchorType !== undefined ? { anchorType: p.anchorType.trim() } : {}),
    ...layoutPointToSite(basis, p),
  }));
}

/**
 * The point file: a header line, then `name, northing, easting, elevation, code`
 * per point (or easting first), CRLF line ends. When any point carries optional
 * anchor metadata (`anchorType` or `embedmentMm`), appends `anchor_type,embedment_mm`
 * columns (left blank on points that don't carry them).
 */
export function writeLayoutPointsCsv(basis: LayoutBasis, points: readonly LayoutPoint[], order: LayoutColumnOrder = "northing_easting"): LayoutPointsCsv {
  const rows = transformedRows(basis, points);
  const n = layoutCoordinateText;
  const hasAnchorMeta = rows.some((p) => p.anchorType !== undefined || p.embedmentMm !== undefined);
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

// ---- DXF (ASCII R12: POINT + TEXT in site E, N, Z) ----

/** DXF `$INSUNITS` code for each survey linear unit: 6 = metres, 2 = international feet, 21 = US survey feet. */
const DXF_INSUNITS = { m: 6, ft: 2, ftUS: 21 } as const;
const DXF_LABEL_HEIGHT = { m: 0.25, ft: 0.8, ftUS: 0.8 } as const;
const DXF_LABELS_LAYER = "LAYOUT_LABELS";
const DXF_LAYER_PALETTE = [1, 3, 5, 6, 4, 2, 7] as const;

function dxfLayerForCode(code: string): string {
  return `LAYOUT_PTS_${code.toUpperCase().replace(/[^A-Z0-9_-]/g, "_")}`;
}

function asciiDxfText(value: string): string {
  return value.replace(/[^\x20-\x7e]/g, "?");
}

/**
 * Valid ASCII R12 DXF containing `POINT` entities and point-name `TEXT` labels
 * on clean per-code layers in site `(Easting, Northing, Elevation)` coordinates
 * in the saved survey basis linear unit.
 */
export function writeLayoutPointsDxf(basis: LayoutBasis, points: readonly LayoutPoint[]): LayoutPointsDxf {
  const rows = transformedRows(basis, points);
  const n = layoutCoordinateText;
  const out: string[] = [];
  const put = (...pairs: readonly (readonly [number, string | number])[]): void => {
    for (const [code, value] of pairs) out.push(String(code), String(value));
  };

  let minE = Infinity, minN = Infinity, minZ = Infinity;
  let maxE = -Infinity, maxN = -Infinity, maxZ = -Infinity;
  const codeLayers: string[] = [];
  const seenLayers = new Set<string>();
  for (const r of rows) {
    if (r.easting < minE) minE = r.easting;
    if (r.northing < minN) minN = r.northing;
    if (r.elevation < minZ) minZ = r.elevation;
    if (r.easting > maxE) maxE = r.easting;
    if (r.northing > maxN) maxN = r.northing;
    if (r.elevation > maxZ) maxZ = r.elevation;
    const layer = dxfLayerForCode(r.code);
    if (!seenLayers.has(layer)) {
      seenLayers.add(layer);
      codeLayers.push(layer);
    }
  }
  const layers = ["0", ...codeLayers, DXF_LABELS_LAYER];

  put([0, "SECTION"], [2, "HEADER"]);
  put([9, "$ACADVER"], [1, "AC1009"]);
  put([9, "$INSUNITS"], [70, DXF_INSUNITS[basis.linearUnit]]);
  put([9, "$EXTMIN"], [10, n(minE)], [20, n(minN)], [30, n(minZ)]);
  put([9, "$EXTMAX"], [10, n(maxE)], [20, n(maxN)], [30, n(maxZ)]);
  put([0, "ENDSEC"]);

  put([0, "SECTION"], [2, "TABLES"]);
  put([0, "TABLE"], [2, "LTYPE"], [70, 1], [0, "LTYPE"], [2, "CONTINUOUS"], [70, 0], [3, "Solid line"], [72, 65], [73, 0], [40, "0.0000"], [0, "ENDTAB"]);
  put([0, "TABLE"], [2, "LAYER"], [70, layers.length]);
  put([0, "LAYER"], [2, "0"], [70, 0], [62, 7], [6, "CONTINUOUS"]);
  codeLayers.forEach((layer, idx) => {
    const color = DXF_LAYER_PALETTE[idx % DXF_LAYER_PALETTE.length] ?? 7;
    put([0, "LAYER"], [2, layer], [70, 0], [62, color], [6, "CONTINUOUS"]);
  });
  put([0, "LAYER"], [2, DXF_LABELS_LAYER], [70, 0], [62, 7], [6, "CONTINUOUS"]);
  put([0, "ENDTAB"], [0, "ENDSEC"]);

  put([0, "SECTION"], [2, "ENTITIES"]);
  const textH = DXF_LABEL_HEIGHT[basis.linearUnit];
  const labelShift = textH * 0.5;
  for (const r of rows) {
    const layer = dxfLayerForCode(r.code);
    put([0, "POINT"], [8, layer], [10, n(r.easting)], [20, n(r.northing)], [30, n(r.elevation)]);
    put(
      [0, "TEXT"],
      [8, DXF_LABELS_LAYER],
      [10, n(r.easting + labelShift)],
      [20, n(r.northing + labelShift)],
      [30, n(r.elevation)],
      [40, n(textH)],
      [1, asciiDxfText(r.name)],
    );
  }
  put([0, "ENDSEC"], [0, "EOF"]);
  return { text: `${out.join("\r\n")}\r\n`, rows, layers };
}

/** Read `POINT` and paired `TEXT` entities written by `writeLayoutPointsDxf` back into names, codes and site coordinates. */
export function readLayoutPointsDxf(text: string): readonly LayoutPointReadRow[] {
  const lines = text.split(/\r?\n/);
  const points: { layer: string; easting: number; northing: number; elevation: number }[] = [];
  const labels: string[] = [];
  let inEntities = false;
  let entity: string | null = null;
  let layer = "";
  let x = 0, y = 0, z = 0, label = "";

  const flush = () => {
    if (entity === "POINT") {
      points.push({ layer, easting: x, northing: y, elevation: z });
    } else if (entity === "TEXT") {
      labels.push(label);
    }
    entity = null;
    layer = "";
    x = 0;
    y = 0;
    z = 0;
    label = "";
  };

  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]?.trim());
    const val = lines[i + 1] ?? "";
    if (code === 0) {
      if (inEntities) flush();
      if (val === "ENDSEC") inEntities = false;
      else if (inEntities && (val === "POINT" || val === "TEXT")) entity = val;
      continue;
    }
    if (code === 2 && val === "ENTITIES") {
      inEntities = true;
      continue;
    }
    if (!inEntities || !entity) continue;
    if (code === 8) layer = val;
    else if (code === 10) x = Number(val);
    else if (code === 20) y = Number(val);
    else if (code === 30) z = Number(val);
    else if (code === 1) label = val;
  }
  if (inEntities) flush();

  return points.map((p, i) => ({
    name: labels[i] ?? "",
    code: p.layer.startsWith("LAYOUT_PTS_") ? p.layer.slice("LAYOUT_PTS_".length).toLowerCase() : p.layer.toLowerCase(),
    northing: p.northing,
    easting: p.easting,
    elevation: p.elevation,
  }));
}

// ---- LandXML 1.2 (<CgPoints> in Northing Easting Elevation order) ----

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function xmlUnescape(value: string): string {
  return value
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

function dateAndTimeOf(timeStamp: string): { readonly date: string; readonly time: string } {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/.exec(timeStamp.trim());
  return m?.[1] && m[2] ? { date: m[1], time: m[2] } : { date: "1970-01-01", time: "00:00:00" };
}

function unitsElement(unit: LayoutBasis["linearUnit"]): string {
  if (unit === "m") {
    return '  <Units>\n    <Metric linearUnit="meter" areaUnit="squareMeter" volumeUnit="cubicMeter" temperatureUnit="celsius" pressureUnit="milliBars"/>\n  </Units>';
  }
  const linear = unit === "ftUS" ? "USSurveyFoot" : "foot";
  return `  <Units>\n    <Imperial linearUnit="${linear}" areaUnit="squareFoot" volumeUnit="cubicFeet" temperatureUnit="fahrenheit" pressureUnit="inHG"/>\n  </Units>`;
}

function coordinateSystemElement(basis: LayoutBasis): string {
  const attrs: string[] = [];
  const name = basis.crsLabel ?? basis.crsCode ?? "Project CRS";
  attrs.push(`name="${xmlEscape(name)}"`);
  const epsg = basis.crsCode ? /^EPSG:(\d+)$/i.exec(basis.crsCode.trim()) : null;
  if (epsg?.[1]) attrs.push(`epsgCode="${epsg[1]}"`);
  if (basis.horizontalDatum) attrs.push(`horizontalDatum="${xmlEscape(basis.horizontalDatum)}"`);
  if (basis.verticalDatum) attrs.push(`verticalDatum="${xmlEscape(basis.verticalDatum)}"`);
  attrs.push(`desc="${xmlEscape(describeLayoutBasis(basis))}"`);
  return `  <CoordinateSystem ${attrs.join(" ")}/>`;
}

/**
 * Valid LandXML 1.2 `<CgPoints>` file in site coordinates (`Northing Easting Elevation`
 * order per LandXML 1.2) with `<Units>` and `<CoordinateSystem>` matching the saved survey basis.
 */
export function writeLayoutPointsLandXml(
  basis: LayoutBasis,
  points: readonly LayoutPoint[],
  meta: { readonly projectName?: string; readonly timeStamp?: string; readonly groupName?: string } = {},
): LayoutPointsLandXml {
  const rows = transformedRows(basis, points);
  const n = layoutCoordinateText;
  const { date, time } = dateAndTimeOf(meta.timeStamp ?? "1970-01-01T00:00:00Z");
  const projectName = meta.projectName?.trim() || "Building Model";
  const groupName = meta.groupName?.trim() || "Layout points";
  const cgPoints = rows.map(
    (r) => `    <CgPoint name="${xmlEscape(r.name)}" code="${xmlEscape(r.code)}">${n(r.northing)} ${n(r.easting)} ${n(r.elevation)}</CgPoint>`,
  );
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2" date="${date}" time="${time}">`,
    unitsElement(basis.linearUnit),
    coordinateSystemElement(basis),
    `  <Project name="${xmlEscape(projectName)}" desc="${xmlEscape(describeLayoutBasis(basis))}"/>`,
    '  <Application name="MutinyBIM" manufacturer="PermitZip"/>',
    `  <CgPoints name="${xmlEscape(groupName)}">`,
    ...cgPoints,
    "  </CgPoints>",
    "</LandXML>",
    "",
  ];
  return { text: lines.join("\n"), rows };
}

/** Read `<CgPoint>` elements written by `writeLayoutPointsLandXml` back into names, codes and site coordinates. */
export function readLayoutPointsLandXml(xml: string): readonly LayoutPointReadRow[] {
  const out: LayoutPointReadRow[] = [];
  const re = /<CgPoint\s+([^>]+)>([^<]+)<\/CgPoint>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const attrText = m[1] ?? "";
    const body = (m[2] ?? "").trim();
    const nameMatch = /\bname="([^"]*)"/.exec(attrText);
    const codeMatch = /\bcode="([^"]*)"/.exec(attrText);
    const nums = body.split(/\s+/).map(Number);
    out.push({
      name: xmlUnescape(nameMatch?.[1] ?? ""),
      code: xmlUnescape(codeMatch?.[1] ?? ""),
      northing: nums[0] ?? Number.NaN,
      easting: nums[1] ?? Number.NaN,
      elevation: nums[2] ?? Number.NaN,
    });
  }
  return out;
}

// ---- Shared target helpers ----

function pointsOption(raw: unknown, targetId: string): readonly LayoutPoint[] {
  if (!Array.isArray(raw)) {
    throw new ExportTargetError(
      `A layout point file needs its points: documents.exportModel(ctx, { format: "${targetId}", points }) with points from documents.layoutPoints. Nothing was written.`,
    );
  }
  return raw as readonly LayoutPoint[];
}

function orderOption(raw: unknown): LayoutColumnOrder {
  if (raw === undefined || raw === "northing_easting") return "northing_easting";
  if (raw === "easting_northing") return "easting_northing";
  throw new ExportTargetError(`Column order ${JSON.stringify(raw)} isn't known: use "northing_easting" or "easting_northing". Nothing was written.`);
}

function fileNameOf(input: ExportTargetInput, ext: string): string {
  const raw = input.fileName?.trim();
  if (raw) return raw.toLowerCase().endsWith(ext) ? raw : `${raw}${ext}`;
  const stem = (input.project.number ?? input.project.name).replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "layout";
  return `${stem}-layout-points${ext}`;
}

function summarizeExport(basis: LayoutBasis, rows: readonly (LayoutPoint & LayoutSiteCoordinates)[]) {
  const codeCounts = new Map<string, number>();
  for (const r of rows) codeCounts.set(r.code, (codeCounts.get(r.code) ?? 0) + 1);
  // The total owns "points". A colon is outside the code alphabet, so this alias is unique.
  const counts = Object.fromEntries([
    ["points", rows.length] as const,
    ...Array.from(codeCounts, ([code, count]) => [code === "points" ? "code:points" : code, count] as const),
  ]);
  const byCode = Array.from(codeCounts, ([code, count]) => `${count} ${code}`).join(", ");
  const warnings: string[] = [];
  if (!basis.crsCode) warnings.push("The saved coordinate system has a name but no authority code (EPSG:...). Check it with the surveyor.");
  if (!basis.verticalDatum) warnings.push("No vertical datum is saved; elevations are from the project base point's saved elevation.");
  return { counts, byCode, warnings };
}

function requireBasisAndPoints(input: ExportTargetInput, targetId: string): { readonly basis: LayoutBasis; readonly points: readonly LayoutPoint[] } {
  const found = layoutBasisOf(input.model);
  if ("problem" in found) throw new ExportTargetError(found.problem);
  const points = pointsOption(input.options?.points, targetId);
  return { basis: found.basis, points };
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
    const { basis, points } = requireBasisAndPoints(input, "layout-points-csv");
    const order = orderOption(input.options?.columns);
    const { text, rows } = writeLayoutPointsCsv(basis, points, order);
    const { counts, byCode, warnings } = summarizeExport(basis, rows);
    const hasAnchorMeta = rows.some((r) => r.anchorType !== undefined || r.embedmentMm !== undefined);
    return {
      bytes: new TextEncoder().encode(text),
      fileName: fileNameOf(input, ".csv"),
      summary: `${rows.length} layout points (${byCode}), columns name, ${order === "easting_northing" ? "easting, northing" : "northing, easting"}, elevation, code${hasAnchorMeta ? ", anchor_type, embedment_mm" : ""}. Basis: ${describeLayoutBasis(basis)}.`,
      warnings,
      counts,
    };
  },
};

/**
 * `layout-points-dxf`: an ASCII R12 DXF file containing `POINT` entities and
 * point-name `TEXT` labels on per-code layers in site `(Easting, Northing, Elevation)`
 * coordinates in the saved projected CRS and its unit.
 */
export const LAYOUT_POINTS_DXF_TARGET: ExportTargetDef = {
  id: "layout-points-dxf",
  label: "Layout points (DXF)",
  extension: ".dxf",
  mediaType: "image/vnd.dxf",
  scopes: ["model"],
  write(input): ExportTargetOutput {
    const { basis, points } = requireBasisAndPoints(input, "layout-points-dxf");
    const { text, rows } = writeLayoutPointsDxf(basis, points);
    const { counts, byCode, warnings } = summarizeExport(basis, rows);
    return {
      bytes: new TextEncoder().encode(text),
      fileName: fileNameOf(input, ".dxf"),
      schema: "DXF-R12",
      summary: `${rows.length} layout points (${byCode}) as DXF POINT and TEXT entities in site (E, N, Z). Basis: ${describeLayoutBasis(basis)}.`,
      warnings,
      counts,
      byEntity: { POINT: rows.length, TEXT: rows.length },
    };
  },
};

/**
 * `layout-points-landxml`: a LandXML 1.2 `<CgPoints>` file (`Northing Easting Elevation`)
 * with `<Units>` and `<CoordinateSystem>` headers matching the saved survey basis.
 */
export const LAYOUT_POINTS_LANDXML_TARGET: ExportTargetDef = {
  id: "layout-points-landxml",
  label: "Layout points (LandXML)",
  extension: ".xml",
  mediaType: "application/xml",
  scopes: ["model"],
  write(input): ExportTargetOutput {
    const { basis, points } = requireBasisAndPoints(input, "layout-points-landxml");
    const { text, rows } = writeLayoutPointsLandXml(basis, points, {
      projectName: input.project.name || input.model.modelId,
      timeStamp: input.timeStamp,
    });
    const { counts, byCode, warnings } = summarizeExport(basis, rows);
    return {
      bytes: new TextEncoder().encode(text),
      fileName: fileNameOf(input, ".xml"),
      schema: "LandXML-1.2",
      summary: `${rows.length} layout points (${byCode}) as LandXML 1.2 CgPoints (Northing Easting Elevation). Basis: ${describeLayoutBasis(basis)}.`,
      warnings,
      counts,
      byEntity: { CgPoint: rows.length },
    };
  },
};

registerBuiltinExportTarget(LAYOUT_POINTS_CSV_TARGET);
registerBuiltinExportTarget(LAYOUT_POINTS_DXF_TARGET);
registerBuiltinExportTarget(LAYOUT_POINTS_LANDXML_TARGET);
