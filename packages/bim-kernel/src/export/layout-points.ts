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

export interface LayoutPointGeoJsonProperties {
  readonly name: string;
  readonly id: string;
  readonly code: string;
  readonly northing: number;
  readonly easting: number;
  readonly elevation: number;
  readonly unit: LayoutBasis["linearUnit"];
  readonly anchor_type?: string;
  readonly embedment_mm?: number;
}

export interface LayoutPointGeoJsonFeature {
  readonly type: "Feature";
  readonly id: string;
  readonly geometry: {
    readonly type: "Point";
    readonly coordinates: readonly [number, number, number];
  };
  readonly properties: LayoutPointGeoJsonProperties;
}

export interface LayoutPointsGeoJson {
  readonly text: string;
  readonly rows: readonly (LayoutPoint & LayoutSiteCoordinates)[];
  readonly features: readonly LayoutPointGeoJsonFeature[];
}

export interface ParsedLayoutPointsGeoJson {
  readonly crs: string | null;
  readonly coordinateSystem: string | null;
  readonly unit: LayoutBasis["linearUnit"] | null;
  readonly revision: number | null;
  readonly basis: string | null;
  readonly rows: readonly LayoutPointReadRow[];
}

/** Standard Leica GSI-16 distance/coordinate unit indicator digit. */
export type GsiUnitIndicator = "0" | "1" | "6" | "7" | "8";

export interface LayoutPointsGsi {
  readonly text: string;
  readonly rows: readonly (LayoutPoint & LayoutSiteCoordinates)[];
  readonly unitIndicator: GsiUnitIndicator;
}

export interface ParsedLayoutPointGsiRow extends LayoutPointReadRow {
  readonly lineIndex: number;
  readonly unitIndicator: GsiUnitIndicator;
}

export interface ParsedLayoutPointsGsi {
  readonly unitIndicator: GsiUnitIndicator;
  readonly unit: "m" | "ft";
  readonly rows: readonly ParsedLayoutPointGsiRow[];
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
  return points.map((p) => {
    const site = layoutPointToSite(basis, p);
    if (!Number.isFinite(site.easting) || !Number.isFinite(site.northing) || !Number.isFinite(site.elevation)) {
      throw new ExportTargetError(`Point ${JSON.stringify(p.name.trim())} produced a non-finite site coordinate. Check the saved survey basis. Nothing was written.`);
    }
    return {
      ...p,
      name: p.name.trim(),
      ...(p.anchorType !== undefined ? { anchorType: p.anchorType.trim() } : {}),
      ...site,
    };
  });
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
      ? [...base, csvLine([r.anchorType ?? ""]), r.embedmentMm !== undefined ? String(r.embedmentMm) : ""].join(",")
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

// ---- GeoJSON (RFC 7946 FeatureCollection in saved projected CRS) ----

const r4 = (v: number): number => Number(layoutCoordinateText(v));

function geoJsonCrsMember(basis: LayoutBasis): { readonly type: "name"; readonly properties: { readonly name: string } } | undefined {
  const m = /^EPSG:(\d+)$/i.exec(basis.crsCode ?? "");
  return m ? { type: "name", properties: { name: `urn:ogc:def:crs:EPSG::${m[1]}` } } : undefined;
}

/**
 * Deterministic RFC 7946 GeoJSON `FeatureCollection` of 3D `Point` features in
 * the saved projected CRS (`[easting, northing, elevation]` in the CRS linear
 * unit). Top-level `mutinybim` metadata records the projected CRS, datums,
 * linear unit, survey basis, model revision and coordinate-order note.
 */
export function writeLayoutPointsGeoJson(
  basis: LayoutBasis,
  points: readonly LayoutPoint[],
  meta: { readonly name?: string; readonly modelId?: string; readonly revision?: number; readonly timeStamp?: string } = {},
): LayoutPointsGeoJson {
  const rows = transformedRows(basis, points);
  const features: LayoutPointGeoJsonFeature[] = rows.map((r) => {
    const easting = r4(r.easting);
    const northing = r4(r.northing);
    const elevation = r4(r.elevation);
    return {
      type: "Feature",
      id: r.name,
      geometry: {
        type: "Point",
        coordinates: [easting, northing, elevation],
      },
      properties: {
        name: r.name,
        id: r.name,
        code: r.code,
        northing,
        easting,
        elevation,
        unit: basis.linearUnit,
        ...(r.anchorType !== undefined ? { anchor_type: r.anchorType } : {}),
        ...(r.embedmentMm !== undefined ? { embedment_mm: r.embedmentMm } : {}),
      },
    };
  });
  const crs = geoJsonCrsMember(basis);
  const doc = {
    type: "FeatureCollection" as const,
    name: meta.name?.trim() || "layout-points",
    ...(crs ? { crs } : {}),
    mutinybim: {
      kind: "layout_points" as const,
      ...(meta.modelId !== undefined ? { model_id: meta.modelId } : {}),
      ...(meta.revision !== undefined ? { model_revision: meta.revision } : {}),
      ...(meta.timeStamp !== undefined ? { time_stamp: meta.timeStamp } : {}),
      coordinate_system: basis.crsCode ?? basis.crsLabel ?? null,
      ...(basis.crsCode ? { crs_code: basis.crsCode } : {}),
      ...(basis.crsLabel ? { crs_label: basis.crsLabel } : {}),
      ...(basis.horizontalDatum ? { horizontal_datum: basis.horizontalDatum } : {}),
      vertical_datum: basis.verticalDatum ?? null,
      linear_unit: basis.linearUnit,
      grid_scale_factor: basis.gridScaleFactor,
      true_north_deg: basis.trueNorthDeg,
      coordinate_order: "easting_northing_elevation" as const,
      rfc7946_crs_note:
        "Coordinates are projected [easting, northing, elevation] in the saved coordinate_system and linear_unit, not WGS 84 longitude and latitude.",
      basis: describeLayoutBasis(basis),
    },
    features,
  };
  return { text: `${JSON.stringify(doc, null, 2)}\n`, rows, features };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Parse and validate a GeoJSON `FeatureCollection` written by `writeLayoutPointsGeoJson`. */
export function parseLayoutPointsGeoJson(text: string): ParsedLayoutPointsGeoJson {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ExportTargetError("Layout point GeoJSON is not valid JSON.");
  }
  if (!isPlainObject(raw) || raw.type !== "FeatureCollection" || !Array.isArray(raw.features)) {
    throw new ExportTargetError('Layout point GeoJSON must be a FeatureCollection with a "features" array.');
  }
  const crsObj = isPlainObject(raw.crs) && isPlainObject(raw.crs.properties) ? raw.crs.properties : null;
  const crs = typeof crsObj?.name === "string" ? crsObj.name : null;
  const meta = isPlainObject(raw.mutinybim) ? raw.mutinybim : null;
  const coordinateSystem = typeof meta?.coordinate_system === "string" ? meta.coordinate_system : null;
  const unitRaw = meta?.linear_unit;
  const unit = unitRaw === "m" || unitRaw === "ft" || unitRaw === "ftUS" ? unitRaw : null;
  const revision = typeof meta?.model_revision === "number" && Number.isFinite(meta.model_revision) ? meta.model_revision : null;
  const basis = typeof meta?.basis === "string" ? meta.basis : null;

  const rows: LayoutPointReadRow[] = [];
  for (const [i, item] of raw.features.entries()) {
    const label = `Feature ${i + 1}`;
    if (!isPlainObject(item) || item.type !== "Feature") throw new ExportTargetError(`${label} is not a GeoJSON Feature.`);
    const geom = item.geometry;
    if (!isPlainObject(geom) || geom.type !== "Point" || !Array.isArray(geom.coordinates) || geom.coordinates.length < 3) {
      throw new ExportTargetError(`${label} must have a 3D Point geometry [easting, northing, elevation].`);
    }
    const [cx, cy, cz] = geom.coordinates as unknown[];
    if (typeof cx !== "number" || !Number.isFinite(cx) || typeof cy !== "number" || !Number.isFinite(cy) || typeof cz !== "number" || !Number.isFinite(cz)) {
      throw new ExportTargetError(`${label} coordinates must be finite numbers.`);
    }
    const props = item.properties;
    if (!isPlainObject(props) || typeof props.name !== "string" || !props.name.trim() || typeof props.code !== "string" || !props.code.trim()) {
      throw new ExportTargetError(`${label} properties must include non-empty "name" and "code" strings.`);
    }
    if (
      typeof props.easting !== "number" || !Number.isFinite(props.easting)
      || typeof props.northing !== "number" || !Number.isFinite(props.northing)
      || typeof props.elevation !== "number" || !Number.isFinite(props.elevation)
    ) {
      throw new ExportTargetError(`${label} properties must include finite easting, northing and elevation numbers.`);
    }
    if (Math.abs(cx - props.easting) > 1e-9 || Math.abs(cy - props.northing) > 1e-9 || Math.abs(cz - props.elevation) > 1e-9) {
      throw new ExportTargetError(`${label} geometry coordinates do not match properties [easting, northing, elevation].`);
    }
    const anchorType = typeof props.anchor_type === "string" && props.anchor_type.trim() ? props.anchor_type.trim() : undefined;
    const embedmentMm = typeof props.embedment_mm === "number" && Number.isFinite(props.embedment_mm) && props.embedment_mm > 0 ? props.embedment_mm : undefined;
    rows.push({
      name: props.name.trim(),
      code: props.code.trim(),
      northing: props.northing,
      easting: props.easting,
      elevation: props.elevation,
      ...(anchorType !== undefined ? { anchorType } : {}),
      ...(embedmentMm !== undefined ? { embedmentMm } : {}),
    });
  }
  return { crs, coordinateSystem, unit, revision, basis, rows };
}

/** Read a GeoJSON file written by `writeLayoutPointsGeoJson` back into names, codes, site coordinates and optional point metadata. */
export function readLayoutPointsGeoJson(text: string): readonly LayoutPointReadRow[] {
  return parseLayoutPointsGeoJson(text).rows;
}

// ---- Leica GSI-16 (open ASCII total-station format) ----

/**
 * Standard Leica GSI-16 unit indicator digits for target coordinates (WI 81/82/83):
 * - `6` = metres, last digit = 0.1 mm (0.0001 m)
 * - `7` = feet, last digit = 1/10,000 ft (0.0001 ft)
 * Both match the 4-decimal coordinate precision used across layout-point exports.
 */
const GSI_WRITE_UNITS: Readonly<Record<string, { readonly indicator: "6" | "7"; readonly scale: number }>> = {
  m: { indicator: "6", scale: 10_000 },
  ft: { indicator: "7", scale: 10_000 },
  ftUS: { indicator: "7", scale: 10_000 },
};

/** Standard Leica GSI-16 distance/coordinate unit indicators accepted on parse. */
const GSI_PARSE_UNITS: Readonly<Record<GsiUnitIndicator, { readonly unit: "m" | "ft"; readonly scale: number }>> = {
  "0": { unit: "m", scale: 1_000 },
  "1": { unit: "ft", scale: 1_000 },
  "6": { unit: "m", scale: 10_000 },
  "7": { unit: "ft", scale: 10_000 },
  "8": { unit: "m", scale: 100_000 },
};

const GSI_MAX_RECORDS = 9999;
const GSI_TEXT_PAYLOAD_RE = /^[\x21-\x7e]{1,16}$/;
const GSI_WORD_RE = /^(\d{2})(.{4})([+-])(.{16})$/;
const GSI_COORD_INFO_RE = /^\.\.[01]([01678])$/;
const GSI_DIGITS_16_RE = /^\d{16}$/;

function formatGsiTextPayload(value: string, fieldLabel: string, pointLabel: string): string {
  if (!GSI_TEXT_PAYLOAD_RE.test(value)) {
    throw new ExportTargetError(
      `${pointLabel} ${fieldLabel} ${JSON.stringify(value)} cannot be written to Leica GSI-16: use 1 to 16 printable ASCII characters without spaces or control characters. Nothing was written.`,
    );
  }
  return value.padStart(16, "0");
}

function formatGsiCoordinateWord(wi: "81" | "82" | "83", indicator: "6" | "7", scale: number, value: number, pointLabel: string): string {
  if (!Number.isFinite(value)) {
    throw new ExportTargetError(`${pointLabel} coordinate for GSI word ${wi} is not finite. Nothing was written.`);
  }
  const scaled = Math.round(value * scale);
  if (!Number.isSafeInteger(scaled) || Math.abs(scaled) > Number.MAX_SAFE_INTEGER) {
    throw new ExportTargetError(`${pointLabel} coordinate ${value} overflows the Leica GSI-16 16-digit numeric block. Nothing was written.`);
  }
  const sign = scaled < 0 ? "-" : "+";
  const digits = String(Math.abs(scaled));
  if (digits.length > 16) {
    throw new ExportTargetError(`${pointLabel} coordinate ${value} overflows the Leica GSI-16 16-digit numeric block. Nothing was written.`);
  }
  return `${wi}..1${indicator}${sign}${digits.padStart(16, "0")}`;
}

/**
 * Valid Leica GSI-16 ASCII point file prefixed with `*` (16-character data blocks):
 * - `*11<nnnn>+<id>` (sequential 4-digit line index `0001`..`9999`, point ID)
 * - `81..1<u_digit><sign><easting>` (Target Easting)
 * - `82..1<u_digit><sign><northing>` (Target Northing)
 * - `83..1<u_digit><sign><elevation>` (Target Elevation)
 * - `71....+<code>` (point code when present)
 *
 * Uses unit indicator `6` (0.0001 m / 0.1 mm) for metric CRS bases and `7`
 * (0.0001 ft) for imperial CRS bases. Fails closed on unsupported units,
 * coordinate overflow, invalid ASCII/control characters, or point IDs exceeding
 * 16 characters or colliding after zero-padding.
 */
export function writeLayoutPointsGsi(basis: LayoutBasis, points: readonly LayoutPoint[]): LayoutPointsGsi {
  const unitCfg = Object.prototype.hasOwnProperty.call(GSI_WRITE_UNITS, basis.linearUnit) ? GSI_WRITE_UNITS[basis.linearUnit] : undefined;
  if (!unitCfg) {
    throw new ExportTargetError(`Linear unit ${JSON.stringify(basis.linearUnit)} is not supported by Leica GSI-16 export. Nothing was written.`);
  }
  const rows = transformedRows(basis, points);
  if (rows.length > GSI_MAX_RECORDS) {
    throw new ExportTargetError(`Leica GSI-16 holds at most ${GSI_MAX_RECORDS} sequential records, not ${rows.length}. Split the point set. Nothing was written.`);
  }
  const seenEncodedIds = new Set<string>();
  const lines: string[] = [];
  for (const [i, r] of rows.entries()) {
    const pointLabel = `Point ${i + 1} (${JSON.stringify(r.name)})`;
    const encodedId = formatGsiTextPayload(r.name, "ID", pointLabel);
    if (seenEncodedIds.has(encodedId)) {
      throw new ExportTargetError(`${pointLabel} encodes to the same 16-character GSI-16 point ID block (${encodedId}) as an earlier point. Rename one point so IDs stay distinct. Nothing was written.`);
    }
    seenEncodedIds.add(encodedId);
    const lineNo = String(i + 1).padStart(4, "0");
    const words = [
      `*11${lineNo}+${encodedId}`,
      formatGsiCoordinateWord("81", unitCfg.indicator, unitCfg.scale, r.easting, pointLabel),
      formatGsiCoordinateWord("82", unitCfg.indicator, unitCfg.scale, r.northing, pointLabel),
      formatGsiCoordinateWord("83", unitCfg.indicator, unitCfg.scale, r.elevation, pointLabel),
    ];
    if (r.code.length > 0) {
      words.push(`71....+${formatGsiTextPayload(r.code, "code", pointLabel)}`);
    }
    lines.push(words.join(" "));
  }
  return { text: `${lines.join("\r\n")}\r\n`, rows, unitIndicator: unitCfg.indicator };
}

function decodeGsiText(payload: string): string {
  return payload.replace(/^0+(?=.)/, "");
}

/** Strict Leica GSI-16 parser verifying every word, sign, unit indicator digit, point ID, coordinate and optional code. */
export function parseLayoutPointsGsi(text: string): ParsedLayoutPointsGsi {
  const rawLines = text.split(/\r?\n/).filter((l) => l.length > 0);
  if (rawLines.length === 0) throw new ExportTargetError("Leica GSI-16 file contains no records.");
  const rows: ParsedLayoutPointGsiRow[] = [];
  const seenNames = new Set<string>();
  let fileIndicator: GsiUnitIndicator | null = null;

  for (const [lineIdx, line] of rawLines.entries()) {
    const where = `Line ${lineIdx + 1}`;
    if (!line.startsWith("*")) {
      throw new ExportTargetError(`${where} is missing the Leica GSI-16 "*" prefix.`);
    }
    const tokens = line.slice(1).split(" ");
    if (tokens.some((t) => t.length === 0)) {
      throw new ExportTargetError(`${where} contains an unexpected blank separator.`);
    }
    let lineIndex: number | null = null;
    let name: string | null = null;
    let code = "";
    let hasCode = false;
    let easting: number | null = null;
    let northing: number | null = null;
    let elevation: number | null = null;
    let rowIndicator: GsiUnitIndicator | null = null;

    for (const [tokIdx, tok] of tokens.entries()) {
      const m = GSI_WORD_RE.exec(tok);
      const wi = m?.[1];
      const info = m?.[2];
      const sign = m?.[3];
      const payload = m?.[4];
      if (!wi || !info || (sign !== "+" && sign !== "-") || !payload) {
        throw new ExportTargetError(`${where} word ${tokIdx + 1} (${JSON.stringify(tok)}) is not a valid 23-character GSI-16 word.`);
      }

      if (wi === "11") {
        if (tokIdx !== 0 || name !== null) throw new ExportTargetError(`${where}: point ID word 11 must appear once at the start of the record.`);
        if (!/^\d{4}$/.test(info) || sign !== "+") throw new ExportTargetError(`${where}: invalid word 11 header (${wi}${info}${sign}).`);
        if (!GSI_TEXT_PAYLOAD_RE.test(payload)) throw new ExportTargetError(`${where}: invalid word 11 payload.`);
        lineIndex = Number(info);
        name = decodeGsiText(payload);
      } else if (wi === "81" || wi === "82" || wi === "83") {
        const infoMatch = GSI_COORD_INFO_RE.exec(info);
        if (!infoMatch) throw new ExportTargetError(`${where}: unsupported coordinate header ${wi}${info}.`);
        const indicator = infoMatch[1] as GsiUnitIndicator;
        const unitCfg = GSI_PARSE_UNITS[indicator];
        if (!GSI_DIGITS_16_RE.test(payload)) throw new ExportTargetError(`${where}: word ${wi} payload must be 16 ASCII digits.`);
        if (rowIndicator !== null && rowIndicator !== indicator) {
          throw new ExportTargetError(`${where}: mixed GSI unit indicators (${rowIndicator} vs ${indicator}) in one record.`);
        }
        rowIndicator = indicator;
        const rawVal = Number(payload) / unitCfg.scale;
        const signedVal = sign === "-" ? (rawVal === 0 ? 0 : -rawVal) : rawVal;
        if (wi === "81") {
          if (easting !== null) throw new ExportTargetError(`${where}: duplicate word 81.`);
          easting = signedVal;
        } else if (wi === "82") {
          if (northing !== null) throw new ExportTargetError(`${where}: duplicate word 82.`);
          northing = signedVal;
        } else {
          if (elevation !== null) throw new ExportTargetError(`${where}: duplicate word 83.`);
          elevation = signedVal;
        }
      } else if (wi === "71") {
        if (hasCode) throw new ExportTargetError(`${where}: duplicate word 71.`);
        if (info !== "...." || sign !== "+") throw new ExportTargetError(`${where}: invalid word 71 header (${wi}${info}${sign}).`);
        if (!GSI_TEXT_PAYLOAD_RE.test(payload)) throw new ExportTargetError(`${where}: invalid word 71 payload.`);
        code = decodeGsiText(payload);
        hasCode = true;
      } else {
        throw new ExportTargetError(`${where}: unsupported GSI word index "${wi}".`);
      }
    }

    if (name === null || lineIndex === null || easting === null || northing === null || elevation === null || rowIndicator === null) {
      throw new ExportTargetError(`${where}: incomplete GSI-16 record (requires words 11, 81, 82 and 83).`);
    }
    if (seenNames.has(name)) {
      throw new ExportTargetError(`${where}: duplicate point ID ${JSON.stringify(name)}.`);
    }
    seenNames.add(name);
    if (fileIndicator === null) fileIndicator = rowIndicator;
    else if (fileIndicator !== rowIndicator) {
      throw new ExportTargetError(`${where}: inconsistent GSI unit indicator (${rowIndicator}, expected ${fileIndicator}).`);
    }
    rows.push({ lineIndex, name, code, easting, northing, elevation, unitIndicator: rowIndicator });
  }

  if (fileIndicator === null) throw new ExportTargetError("Leica GSI-16 file contains no coordinate records.");
  return { unitIndicator: fileIndicator, unit: GSI_PARSE_UNITS[fileIndicator].unit, rows };
}

/** Read a Leica GSI-16 file written by `writeLayoutPointsGsi` back into names, codes and site coordinates. */
export function readLayoutPointsGsi(text: string): readonly LayoutPointReadRow[] {
  return parseLayoutPointsGsi(text).rows.map(({ name, code, northing, easting, elevation }) => ({
    name,
    code,
    northing,
    easting,
    elevation,
  }));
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

function geoJsonFileNameOf(input: ExportTargetInput): string {
  const raw = input.fileName?.trim();
  if (raw) return /\.(geo)?json$/i.test(raw) ? raw : `${raw}.geojson`;
  return fileNameOf(input, ".geojson");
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

/**
 * `layout-points-geojson`: an RFC 7946 GeoJSON `FeatureCollection` of 3D
 * `Point` features in site `[easting, northing, elevation]` coordinates in the
 * saved projected CRS and its linear unit, carrying top-level `mutinybim` CRS
 * and survey-basis metadata and optional point metadata on each feature.
 */
export const LAYOUT_POINTS_GEOJSON_TARGET: ExportTargetDef = {
  id: "layout-points-geojson",
  label: "Layout points (GeoJSON)",
  extension: ".geojson",
  mediaType: "application/geo+json",
  scopes: ["model"],
  write(input): ExportTargetOutput {
    const { basis, points } = requireBasisAndPoints(input, "layout-points-geojson");
    const fileName = geoJsonFileNameOf(input);
    const { text, rows, features } = writeLayoutPointsGeoJson(basis, points, {
      name: fileName.replace(/\.(geo)?json$/i, ""),
      modelId: input.model.modelId,
      revision: input.model.revision,
      timeStamp: input.timeStamp,
    });
    const { counts, byCode, warnings } = summarizeExport(basis, rows);
    const crs = basis.crsCode ?? basis.crsLabel ?? "the saved coordinate system";
    const geoWarnings = [
      `Coordinates are ${crs} easting, northing and elevation in ${basis.linearUnit}, not WGS 84 longitude and latitude: configure the consumer to read ${crs}.`,
      ...warnings,
    ];
    return {
      bytes: new TextEncoder().encode(text),
      fileName,
      schema: "GeoJSON-RFC7946",
      summary: `${rows.length} layout points (${byCode}) as GeoJSON Point features [easting, northing, elevation], model revision ${input.model.revision}. Basis: ${describeLayoutBasis(basis)}.`,
      warnings: geoWarnings,
      counts,
      byEntity: { Feature: features.length },
    };
  },
};

/**
 * `layout-points-gsi`: a Leica GSI-16 open ASCII point file (`*11` point ID,
 * `81` Easting, `82` Northing, `83` Elevation, `71` code) using standard GSI
 * unit indicator digits (`6` = 0.0001 m, `7` = 0.0001 ft).
 */
export const LAYOUT_POINTS_GSI_TARGET: ExportTargetDef = {
  id: "layout-points-gsi",
  label: "Layout points (Leica GSI-16)",
  extension: ".gsi",
  mediaType: "text/plain",
  scopes: ["model"],
  write(input): ExportTargetOutput {
    const { basis, points } = requireBasisAndPoints(input, "layout-points-gsi");
    const { text, rows, unitIndicator } = writeLayoutPointsGsi(basis, points);
    const { counts, byCode, warnings } = summarizeExport(basis, rows);
    const gsiWarnings = [...warnings];
    if (basis.linearUnit === "ftUS" || basis.linearUnit === "ft") {
      const crs = basis.crsCode ?? basis.crsLabel ?? "the saved coordinate system";
      gsiWarnings.push(
        `Leica GSI-16 unit indicator ${unitIndicator} records feet (0.0001 ft) without distinguishing international feet from US survey feet: set the instrument to ${crs} (${basis.linearUnit}).`,
      );
    }
    const hasExtendedMeta = rows.some((r) => r.anchorType !== undefined || r.embedmentMm !== undefined);
    const notes = hasExtendedMeta
      ? ["Leica GSI-16 stores point ID, coordinates and code only; use layout-points-csv or layout-points-geojson to carry extended point metadata."]
      : undefined;
    return {
      bytes: new TextEncoder().encode(text),
      fileName: fileNameOf(input, ".gsi"),
      schema: "Leica-GSI-16",
      summary: `${rows.length} layout points (${byCode}) as Leica GSI-16 records (unit indicator ${unitIndicator}). Basis: ${describeLayoutBasis(basis)}.`,
      warnings: gsiWarnings,
      counts,
      byEntity: { Record: rows.length },
      ...(notes ? { notes } : {}),
    };
  },
};

registerBuiltinExportTarget(LAYOUT_POINTS_CSV_TARGET);
registerBuiltinExportTarget(LAYOUT_POINTS_DXF_TARGET);
registerBuiltinExportTarget(LAYOUT_POINTS_LANDXML_TARGET);
registerBuiltinExportTarget(LAYOUT_POINTS_GEOJSON_TARGET);
registerBuiltinExportTarget(LAYOUT_POINTS_GSI_TARGET);
