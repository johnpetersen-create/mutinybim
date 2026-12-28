import type { LineWeight, ProfileBandRow, ProfileCrossingMarker, ProfileRunSegment, ProfileSeries, ProfileStructureMarker, ProfileViewSpec } from "../documents";
import type { Pen, Primitive, Tone } from "./sheet";
import type { ViewFrame } from "./views";
import type { Vec2 } from "../types";

/**
 * Station-elevation profile view renderer with differential horizontal and
 * vertical scaling (vertical exaggeration = horizontalScale / verticalScale).
 *
 * Pure and deterministic: emits paper-space `Primitive[]` for grid lines,
 * labeled station/elevation axes, profile series polylines, vertical node
 * shafts with rim and invert callouts, sloped double-line run segments with
 * slope labels, elliptical crossing markers, and bottom tabular data bands.
 */

const FT_MM = 304.8;
const M_MM = 1000;

const TOP_MARGIN_MM = 10;
const RIGHT_MARGIN_MM = 18;
const STATION_AXIS_HEIGHT_MM = 8;
const BAND_ROW_HEIGHT_MM = 6.5;
const BASE_LEFT_MARGIN_MM = 20;
const BAND_LEFT_MARGIN_MM = 34;

export interface ProfileLayoutMetrics {
  readonly plotWidthMm: number;
  readonly plotHeightMm: number;
  readonly leftMarginMm: number;
  readonly rightMarginMm: number;
  readonly topMarginMm: number;
  readonly bottomMarginMm: number;
  readonly totalWidthMm: number;
  readonly totalHeightMm: number;
  readonly verticalExaggeration: number;
}

/** Paper-space layout dimensions for a profile view at its configured H:V scales. */
export function profileLayoutMetrics(spec: ProfileViewSpec): ProfileLayoutMetrics {
  const hScale = Math.max(1e-6, spec.horizontalScale);
  const vScale = Math.max(1e-6, spec.verticalScale);
  const stationSpanMm = Math.max(1, spec.endStationMm - spec.startStationMm);
  const elevSpanMm = Math.max(1, spec.maxElevationMm - spec.minElevationMm);
  const bandCount = spec.bands?.length ?? 0;
  const leftMarginMm = bandCount > 0 ? BAND_LEFT_MARGIN_MM : BASE_LEFT_MARGIN_MM;
  const rightMarginMm = RIGHT_MARGIN_MM;
  const topMarginMm = TOP_MARGIN_MM;
  const bottomMarginMm = STATION_AXIS_HEIGHT_MM + bandCount * BAND_ROW_HEIGHT_MM + (bandCount > 0 ? 2 : 0);
  const plotWidthMm = stationSpanMm / hScale;
  const plotHeightMm = elevSpanMm / vScale;
  return {
    plotWidthMm,
    plotHeightMm,
    leftMarginMm,
    rightMarginMm,
    topMarginMm,
    bottomMarginMm,
    totalWidthMm: leftMarginMm + plotWidthMm + rightMarginMm,
    totalHeightMm: topMarginMm + plotHeightMm + bottomMarginMm,
    verticalExaggeration: hScale / vScale,
  };
}

/** Format a station distance in millimetres as US feet stationing (`1+50`) or metric (`0+150`). */
export function formatProfileStation(stationMm: number, style: "us_feet" | "metric" = "us_feet"): string {
  if (style === "metric") {
    const meters = stationMm / M_MM;
    const sign = meters < -1e-6 ? "-" : "";
    const absM = Math.abs(meters);
    const rounded = Math.round(absM * 100) / 100;
    const km = Math.floor(rounded / 1000 + 1e-9);
    const rem = rounded - km * 1000;
    if (Math.abs(rem - Math.round(rem)) < 1e-4) {
      const remInt = Math.round(rem);
      if (remInt === 1000) return `${sign}${km + 1}+000`;
      return `${sign}${km}+${String(remInt).padStart(3, "0")}`;
    }
    const whole = Math.floor(rem);
    const frac = (rem - whole).toFixed(2).slice(1);
    return `${sign}${km}+${String(whole).padStart(3, "0")}${frac}`;
  }
  const feet = stationMm / FT_MM;
  const sign = feet < -1e-6 ? "-" : "";
  const absFt = Math.abs(feet);
  const rounded = Math.round(absFt * 100) / 100;
  const hundreds = Math.floor(rounded / 100 + 1e-9);
  const rem = rounded - hundreds * 100;
  if (Math.abs(rem - Math.round(rem)) < 1e-4) {
    const remInt = Math.round(rem);
    if (remInt === 100) return `${sign}${hundreds + 1}+00`;
    return `${sign}${hundreds}+${String(remInt).padStart(2, "0")}`;
  }
  const whole = Math.floor(rem);
  const frac = (rem - whole).toFixed(2).slice(1);
  return `${sign}${hundreds}+${String(whole).padStart(2, "0")}${frac}`;
}

function formatAxisElevation(elevMm: number, style: "us_feet" | "metric"): string {
  const val = style === "metric" ? elevMm / M_MM : elevMm / FT_MM;
  if (Math.abs(val - Math.round(val)) < 1e-2) return String(Math.round(val) === 0 ? 0 : Math.round(val));
  return val.toFixed(1);
}

function formatDetailElevation(elevMm: number, style: "us_feet" | "metric"): string {
  const val = style === "metric" ? elevMm / M_MM : elevMm / FT_MM;
  return val.toFixed(2);
}

function pickGridStep(spanUnits: number, candidates: readonly number[]): number {
  for (const step of candidates) {
    const count = spanUnits / step;
    if (count >= 3 && count <= 12) return step;
  }
  const target = spanUnits / 6;
  let best = candidates[candidates.length - 1] ?? 10;
  let bestDiff = Infinity;
  for (const c of candidates) {
    const diff = Math.abs(c - target);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = c;
    }
  }
  return best;
}

function defaultStationStepMm(spec: ProfileViewSpec): number {
  const style = spec.stationStyle ?? "us_feet";
  const unitMm = style === "metric" ? M_MM : FT_MM;
  const spanUnits = Math.max(1, (spec.endStationMm - spec.startStationMm) / unitMm);
  const candidates = style === "metric" ? [5, 10, 20, 25, 50, 100, 200, 500] : [25, 50, 100, 200, 500, 1000];
  return pickGridStep(spanUnits, candidates) * unitMm;
}

function defaultElevationStepMm(spec: ProfileViewSpec): number {
  const style = spec.stationStyle ?? "us_feet";
  const unitMm = style === "metric" ? M_MM : FT_MM;
  const spanUnits = Math.max(0.5, (spec.maxElevationMm - spec.minElevationMm) / unitMm);
  const candidates = style === "metric" ? [0.5, 1, 2, 5, 10, 20] : [1, 2, 5, 10, 20, 50];
  return pickGridStep(spanUnits, candidates) * unitMm;
}

/** Liang–Barsky segment clip to axis-aligned box `[minX, maxX] × [minY, maxY]`. */
function clipToRect(
  a: Vec2,
  b: Vec2,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): [Vec2, Vec2] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const checks: readonly [number, number][] = [
    [-dx, a.x - minX],
    [dx, maxX - a.x],
    [-dy, a.y - minY],
    [dy, maxY - a.y],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-12) {
      if (q < -1e-9) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return [
    { x: a.x + dx * t0, y: a.y + dy * t0 },
    { x: a.x + dx * t1, y: a.y + dy * t1 },
  ];
}

function seriesStroke(series: ProfileSeries): { readonly pen: Pen; readonly tone: Tone; readonly dash?: readonly number[] } {
  const style = series.style ?? "solid";
  const pen: LineWeight = series.pen ?? (style === "solid" ? "medium" : "thin");
  if (style === "dashed") return { pen, tone: "ink", dash: [3, 1.5] };
  if (style === "halftone") return { pen, tone: "halftone", dash: [2, 1.2] };
  return { pen, tone: "ink" };
}

function uprightAngleDeg(deg: number): number {
  let a = ((deg + 180) % 360 + 360) % 360 - 180;
  if (a > 90) a -= 180;
  if (a <= -90) a += 180;
  return a;
}

/**
 * Render a profile view into paper-space `Primitive[]` within `frame`.
 * Honors differential H:V scaling (`verticalExaggeration = horizontalScale / verticalScale`).
 */
export function drawProfileView(spec: ProfileViewSpec, frame: Pick<ViewFrame, "center" | "size" | "scale">): Primitive[] {
  const prims: Primitive[] = [];
  if (spec.endStationMm <= spec.startStationMm || spec.maxElevationMm <= spec.minElevationMm) return prims;
  if (spec.horizontalScale <= 0 || spec.verticalScale <= 0) return prims;

  const style = spec.stationStyle ?? "us_feet";
  const metrics = profileLayoutMetrics(spec);

  const scaleRatio = frame.scale > 0 ? frame.scale / spec.horizontalScale : 1;
  const natPlotW = metrics.plotWidthMm / scaleRatio;
  const natPlotH = metrics.plotHeightMm / scaleRatio;

  const availW = Math.max(10, frame.size.x - metrics.leftMarginMm - metrics.rightMarginMm);
  const availH = Math.max(10, frame.size.y - metrics.topMarginMm - metrics.bottomMarginMm);
  const fit = natPlotW <= availW + 0.5 && natPlotH <= availH + 0.5 ? 1 : Math.min(availW / natPlotW, availH / natPlotH);

  const plotW = natPlotW * fit;
  const plotH = natPlotH * fit;
  const effHScale = (spec.horizontalScale * scaleRatio) / fit;
  const effVScale = (spec.verticalScale * scaleRatio) / fit;

  const frameLeft = frame.center.x - frame.size.x / 2;
  const frameTop = frame.center.y - frame.size.y / 2;
  const extraX = Math.max(0, availW - plotW);
  const extraY = Math.max(0, availH - plotH);
  const plotLeft = frameLeft + metrics.leftMarginMm + extraX / 2;
  const plotRight = plotLeft + plotW;
  const plotTop = frameTop + metrics.topMarginMm + extraY / 2;
  const plotBottom = plotTop + plotH;

  const staToX = (stationMm: number): number => plotLeft + (stationMm - spec.startStationMm) / effHScale;
  const elevToY = (elevMm: number): number => plotBottom - (elevMm - spec.minElevationMm) / effVScale;

  // 1. Grid lines & axis tick labels
  const stationStepMm = spec.stationMajorStepMm && spec.stationMajorStepMm > 0 ? spec.stationMajorStepMm : defaultStationStepMm(spec);
  const elevStepMm = spec.elevationMajorStepMm && spec.elevationMajorStepMm > 0 ? spec.elevationMajorStepMm : defaultElevationStepMm(spec);

  const firstSta = Math.ceil((spec.startStationMm - 1e-6) / stationStepMm) * stationStepMm;
  const maxGridLines = 200;
  let staCount = 0;
  for (let s = firstSta; s <= spec.endStationMm + 1e-3 && staCount < maxGridLines; s += stationStepMm, staCount++) {
    const x = staToX(s);
    prims.push({ kind: "line", a: { x, y: plotTop }, b: { x, y: plotBottom }, pen: "thin", tone: "screened" });
    prims.push({ kind: "line", a: { x, y: plotBottom }, b: { x, y: plotBottom + 1.5 }, pen: "thin" });
    prims.push({
      kind: "text",
      at: { x, y: plotBottom + 4.5 },
      text: formatProfileStation(s, style),
      size: 2.1,
      anchor: "middle",
    });
  }

  const firstElev = Math.ceil((spec.minElevationMm - 1e-6) / elevStepMm) * elevStepMm;
  let elevCount = 0;
  // Compute shaft overhang on left/right edges so axis labels sit cleanly outside end structures.
  let leftOverhang = 0;
  let rightOverhang = 0;
  for (const st of spec.structures ?? []) {
    if (st.stationMm < spec.startStationMm - 1e-3 || st.stationMm > spec.endStationMm + 1e-3) continue;
    const cx = staToX(st.stationMm);
    const halfW = Math.max(1.2, (st.widthMm ?? 4 * FT_MM) / (2 * effHScale));
    leftOverhang = Math.max(leftOverhang, plotLeft - (cx - halfW));
    rightOverhang = Math.max(rightOverhang, cx + halfW - plotRight);
  }
  const leftLabelOffset = Math.max(2.5, leftOverhang + 2.2);
  const rightLabelOffset = Math.max(2.5, rightOverhang + 2.2);

  for (let e = firstElev; e <= spec.maxElevationMm + 1e-3 && elevCount < maxGridLines; e += elevStepMm, elevCount++) {
    const y = elevToY(e);
    const label = formatAxisElevation(e, style);
    prims.push({ kind: "line", a: { x: plotLeft, y }, b: { x: plotRight, y }, pen: "thin", tone: "screened" });
    // Left tick & label (pushed clear of any structure shaft at startStation)
    prims.push({ kind: "line", a: { x: plotLeft - 1.5, y }, b: { x: plotLeft, y }, pen: "thin" });
    prims.push({ kind: "text", at: { x: plotLeft - leftLabelOffset, y }, text: label, size: 2.1, anchor: "end", vAlign: "middle" });
    // Right tick & label (pushed clear of any structure shaft at endStation)
    prims.push({ kind: "line", a: { x: plotRight, y }, b: { x: plotRight + 1.5, y }, pen: "thin" });
    prims.push({ kind: "text", at: { x: plotRight + rightLabelOffset, y }, text: label, size: 2.1, anchor: "start", vAlign: "middle" });
  }

  // Outer plot border
  prims.push({ kind: "rect", at: { x: plotLeft, y: plotTop }, size: { x: plotW, y: plotH }, pen: "medium" });

  // 2. Profile series polylines (ground profiles, grade lines, overlay curves)
  // Labels are collected and emitted AFTER structure shafts so shaft fills never clip grade-line text.
  const seriesLabels: { readonly series: ProfileSeries; readonly stroke: ReturnType<typeof seriesStroke>; readonly segs: readonly [Vec2, Vec2][] }[] = [];
  for (const series of spec.series ?? []) {
    const drawn = drawSeriesPolyline(prims, series, spec, staToX, elevToY);
    if (drawn) seriesLabels.push(drawn);
  }

  // 3. Sloped run segments (crown + invert double lines + slope label, avoiding crossing collisions)
  const crossings = spec.crossings ?? [];
  for (const run of spec.runs ?? []) {
    drawRun(prims, run, spec, staToX, elevToY, crossings, effVScale);
  }

  // 4. Vertical node shafts with rim & inverts
  const structureXs: { readonly x: number; readonly halfW: number }[] = [];
  for (const st of spec.structures ?? []) {
    const placed = drawStructure(prims, st, spec, style, effHScale, staToX, elevToY, plotLeft, plotRight, plotTop, plotBottom);
    if (placed) structureXs.push(placed);
  }

  // 4b. Series labels drawn above shafts, positioned in the clearest open span away from structure walls
  const placedSeriesLabelYs: number[] = [];
  for (const item of seriesLabels) {
    drawSeriesLabel(prims, item.series, item.stroke, item.segs, structureXs, placedSeriesLabelYs, plotLeft, plotRight, plotTop, plotBottom);
  }

  // 5. Elliptical crossing markers with callout text
  for (const cr of crossings) {
    drawCrossing(prims, cr, spec, style, effHScale, effVScale, staToX, elevToY, plotTop, plotRight);
  }

  // 6. Bottom profile data bands
  const bands = spec.bands ?? [];
  if (bands.length > 0) {
    drawBands(prims, bands, spec, frameLeft, plotLeft, plotRight, plotBottom + STATION_AXIS_HEIGHT_MM, staToX);
  }

  return prims;
}

function drawSeriesPolyline(
  prims: Primitive[],
  series: ProfileSeries,
  spec: ProfileViewSpec,
  staToX: (s: number) => number,
  elevToY: (e: number) => number,
): { readonly series: ProfileSeries; readonly stroke: ReturnType<typeof seriesStroke>; readonly segs: readonly [Vec2, Vec2][] } | null {
  if (series.points.length < 2) return null;
  const stroke = seriesStroke(series);
  const segs: [Vec2, Vec2][] = [];
  let previous: ProfileSeries["points"][number] | undefined;
  for (const p1 of series.points) {
    const p0 = previous;
    previous = p1;
    if (p0 === undefined) continue;
    const clipped = clipToRect(
      { x: p0.stationMm, y: p0.elevationMm },
      { x: p1.stationMm, y: p1.elevationMm },
      spec.startStationMm,
      spec.minElevationMm,
      spec.endStationMm,
      spec.maxElevationMm,
    );
    if (!clipped) continue;
    const a = { x: staToX(clipped[0].x), y: elevToY(clipped[0].y) };
    const b = { x: staToX(clipped[1].x), y: elevToY(clipped[1].y) };
    prims.push({
      kind: "line",
      a,
      b,
      pen: stroke.pen,
      ...(stroke.tone !== "ink" ? { tone: stroke.tone } : {}),
      ...(stroke.dash ? { dash: stroke.dash } : {}),
    });
    segs.push([a, b]);
  }
  return segs.length > 0 ? { series, stroke, segs } : null;
}

function seriesYAtX(segs: readonly [Vec2, Vec2][], x: number): number | null {
  for (const [a, b] of segs) {
    const minX = Math.min(a.x, b.x);
    const maxX = Math.max(a.x, b.x);
    if (x >= minX - 1e-3 && x <= maxX + 1e-3) {
      const span = b.x - a.x;
      if (Math.abs(span) < 1e-6) return (a.y + b.y) / 2;
      const t = Math.max(0, Math.min(1, (x - a.x) / span));
      return a.y + (b.y - a.y) * t;
    }
  }
  return null;
}

function drawSeriesLabel(
  prims: Primitive[],
  series: ProfileSeries,
  stroke: ReturnType<typeof seriesStroke>,
  segs: readonly [Vec2, Vec2][],
  structures: readonly { readonly x: number; readonly halfW: number }[],
  placedLabelYs: number[],
  plotLeft: number,
  plotRight: number,
  plotTop: number,
  plotBottom: number,
): void {
  const lastSeg = segs[segs.length - 1];
  if (series.label.trim().length === 0 || !lastSeg) return;
  const minX = Math.min(...segs.map(([a, b]) => Math.min(a.x, b.x)));
  const maxX = Math.max(...segs.map(([a, b]) => Math.max(a.x, b.x)));
  // Pick a candidate X inside the series span that maximizes clearance from all structure shafts.
  const candidates = [0.32, 0.42, 0.55, 0.22, 0.68, 0.80].map((frac) => minX + (maxX - minX) * frac);
  let bestX = candidates[0] ?? (minX + maxX) / 2;
  let bestClearance = -Infinity;
  for (const cx of candidates) {
    const edgeClear = Math.min(cx - plotLeft, plotRight - cx);
    const structClear = structures.reduce((acc, s) => Math.min(acc, Math.abs(cx - s.x) - s.halfW), Infinity);
    const score = Math.min(edgeClear, structClear);
    if (score > bestClearance) {
      bestClearance = score;
      bestX = cx;
    }
  }
  const yOnCurve = seriesYAtX(segs, bestX) ?? lastSeg[1].y;
  // Place first series slightly above the curve and subsequent nearby series below/staggered so labels never collide.
  let labelY = placedLabelYs.length === 0 ? yOnCurve - 2.2 : yOnCurve + 3.0;
  for (let attempt = 0; attempt < 8; attempt++) {
    if (!placedLabelYs.some((y) => Math.abs(y - labelY) < 3.4)) break;
    labelY += placedLabelYs.length % 2 === 0 ? -3.6 : 3.6;
  }
  labelY = Math.max(plotTop + 3.2, Math.min(plotBottom - 2.2, labelY));
  placedLabelYs.push(labelY);
  prims.push({
    kind: "text",
    at: { x: bestX, y: labelY },
    text: series.label,
    size: 1.85,
    anchor: "middle",
    mask: true,
    ...(stroke.tone !== "ink" ? { tone: stroke.tone } : {}),
  });
}

function drawRun(
  prims: Primitive[],
  run: ProfileRunSegment,
  spec: ProfileViewSpec,
  staToX: (s: number) => number,
  elevToY: (e: number) => number,
  crossings: readonly ProfileCrossingMarker[],
  effVScale: number,
): void {
  const dia = Math.max(0, run.diameterMm);
  const invClip = clipToRect(
    { x: run.startStationMm, y: run.startInvertMm },
    { x: run.endStationMm, y: run.endInvertMm },
    spec.startStationMm,
    spec.minElevationMm,
    spec.endStationMm,
    spec.maxElevationMm,
  );
  const crownClip = clipToRect(
    { x: run.startStationMm, y: run.startInvertMm + dia },
    { x: run.endStationMm, y: run.endInvertMm + dia },
    spec.startStationMm,
    spec.minElevationMm,
    spec.endStationMm,
    spec.maxElevationMm,
  );
  if (!invClip && !crownClip) return;

  if (invClip && crownClip) {
    const i0 = { x: staToX(invClip[0].x), y: elevToY(invClip[0].y) };
    const i1 = { x: staToX(invClip[1].x), y: elevToY(invClip[1].y) };
    const c0 = { x: staToX(crownClip[0].x), y: elevToY(crownClip[0].y) };
    const c1 = { x: staToX(crownClip[1].x), y: elevToY(crownClip[1].y) };
    // Light interior shading so double-line run body reads clearly over grid
    prims.push({ kind: "fill", points: [c0, c1, i1, i0], grey: 0.9 });
    prims.push({ kind: "line", a: c0, b: c1, pen: "wide" });
    prims.push({ kind: "line", a: i0, b: i1, pen: "wide" });
    prims.push({ kind: "line", a: i0, b: c0, pen: "medium" });
    prims.push({ kind: "line", a: i1, b: c1, pen: "medium" });

    // Slope / run callout centered above crown — flip cleanly below invert if a crossing ellipse sits near the crown midpoint.
    const midX = (c0.x + c1.x) / 2;
    const crownMidY = (c0.y + c1.y) / 2;
    const invMidY = (i0.y + i1.y) / 2;
    const crossingAbove = crossings.some((cr) => {
      const crX = staToX(cr.stationMm);
      const crY = elevToY(cr.elevationMm);
      const crRy = Math.max(0.7, cr.diameterMm / (2 * effVScale));
      return Math.abs(crX - midX) < 16 && crY + crRy >= crownMidY - 8 && crY - crRy <= crownMidY + 3;
    });
    const dSta = run.endStationMm - run.startStationMm;
    const dElev = run.endInvertMm - run.startInvertMm;
    const autoSlope = Math.abs(dSta) > 1e-6 ? `${((Math.abs(dElev) / Math.abs(dSta)) * 100).toFixed(2)}%` : "0.00%";
    const textParts: string[] = [];
    if (run.label && run.label.trim()) textParts.push(run.label.trim());
    if (run.slopeLabel && run.slopeLabel.trim()) textParts.push(run.slopeLabel.trim());
    else if (textParts.length === 0) textParts.push(autoSlope);
    const callout = textParts.join(" @ ");
    if (callout.length > 0) {
      const paperAngleDeg = uprightAngleDeg((Math.atan2(c1.y - c0.y, c1.x - c0.x) * 180) / Math.PI);
      prims.push({
        kind: "text",
        at: { x: midX, y: crossingAbove ? invMidY + 3.4 : crownMidY - 2.2 },
        text: callout,
        size: 1.9,
        anchor: "middle",
        mask: true,
        ...(Math.abs(paperAngleDeg) > 0.2 ? { rotate: paperAngleDeg } : {}),
      });
    }
    return;
  }

  const only = invClip ?? crownClip;
  if (only) {
    prims.push({
      kind: "line",
      a: { x: staToX(only[0].x), y: elevToY(only[0].y) },
      b: { x: staToX(only[1].x), y: elevToY(only[1].y) },
      pen: "wide",
    });
  }
}

function drawStructure(
  prims: Primitive[],
  st: ProfileStructureMarker,
  spec: ProfileViewSpec,
  style: "us_feet" | "metric",
  effHScale: number,
  staToX: (s: number) => number,
  elevToY: (e: number) => number,
  plotLeft: number,
  plotRight: number,
  plotTop: number,
  plotBottom: number,
): { readonly x: number; readonly halfW: number } | null {
  if (st.stationMm < spec.startStationMm - 1e-3 || st.stationMm > spec.endStationMm + 1e-3) return null;
  const cx = staToX(st.stationMm);
  const halfW = Math.max(1.2, (st.widthMm ?? 4 * FT_MM) / (2 * effHScale));
  const yTop = Math.max(plotTop, Math.min(plotBottom, elevToY(st.topMm)));
  const yBot = Math.max(plotTop, Math.min(plotBottom, elevToY(st.bottomMm)));
  const topY = Math.min(yTop, yBot);
  const botY = Math.max(yTop, yBot);
  const h = Math.max(1.5, botY - topY);

  // White interior mask + medium wall outline + heavy rim cap
  prims.push({
    kind: "fill",
    points: [
      { x: cx - halfW, y: topY },
      { x: cx + halfW, y: topY },
      { x: cx + halfW, y: topY + h },
      { x: cx - halfW, y: topY + h },
    ],
    grey: 0.96,
  });
  prims.push({ kind: "rect", at: { x: cx - halfW, y: topY }, size: { x: halfW * 2, y: h }, pen: "medium" });
  prims.push({ kind: "line", a: { x: cx - halfW - 0.6, y: topY }, b: { x: cx + halfW + 0.6, y: topY }, pen: "wide" });

  // Invert tick lines inside shaft
  for (const inv of st.inverts ?? []) {
    if (inv.elevationMm < spec.minElevationMm || inv.elevationMm > spec.maxElevationMm) continue;
    const iy = elevToY(inv.elevationMm);
    prims.push({ kind: "line", a: { x: cx - halfW, y: iy }, b: { x: cx + halfW, y: iy }, pen: "thin" });
  }

  // Callout block above rim — keep clear of left/right Y-axis elevation labels when structure sits at plot boundary.
  const lines: string[] = [st.label, `RIM ${formatDetailElevation(st.topMm, style)}`];
  for (const inv of st.inverts ?? []) {
    const tag = /^\s*inv\b/i.test(inv.label) ? inv.label.trim() : `INV ${inv.label}`;
    lines.push(`${tag} ${formatDetailElevation(inv.elevationMm, style)}`);
  }
  const lineH = 2.6;
  const blockH = lines.length * lineH;
  const leaderTop = Math.max(plotTop + 2 + blockH, topY - 4);
  const textStartY = leaderTop - blockH;
  const nearLeft = cx - plotLeft < 10;
  const nearRight = plotRight - cx < 10;
  const anchor: "start" | "middle" | "end" = nearLeft ? "start" : nearRight ? "end" : "middle";
  const textX = nearLeft ? plotLeft + 1.5 : nearRight ? plotRight - 1.5 : cx;
  prims.push({ kind: "line", a: { x: cx, y: topY }, b: { x: cx, y: Math.min(topY, leaderTop) }, pen: "thin" });
  lines.forEach((line, idx) => {
    prims.push({
      kind: "text",
      at: { x: textX, y: textStartY + (idx + 1) * lineH },
      text: line,
      size: idx === 0 ? 2.1 : 1.8,
      anchor,
      bold: idx === 0,
      mask: true,
    });
  });
  return { x: cx, halfW };
}

function drawCrossing(
  prims: Primitive[],
  cr: ProfileCrossingMarker,
  spec: ProfileViewSpec,
  style: "us_feet" | "metric",
  effHScale: number,
  effVScale: number,
  staToX: (s: number) => number,
  elevToY: (e: number) => number,
  plotTop: number,
  plotRight: number,
): void {
  if (
    cr.stationMm < spec.startStationMm ||
    cr.stationMm > spec.endStationMm ||
    cr.elevationMm < spec.minElevationMm ||
    cr.elevationMm > spec.maxElevationMm
  ) {
    return;
  }
  const cx = staToX(cr.stationMm);
  const cy = elevToY(cr.elevationMm);
  const rx = Math.max(0.7, cr.diameterMm / (2 * effHScale));
  const ry = Math.max(0.7, cr.diameterMm / (2 * effVScale));

  const steps = 24;
  const pts = Array.from({ length: steps }, (_, i): Vec2 => {
    const a = (i / steps) * Math.PI * 2;
    return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) };
  });
  prims.push({ kind: "fill", points: pts, grey: 0.85 });
  const [first] = pts;
  let from: Vec2 | undefined;
  for (const to of pts) {
    if (from) prims.push({ kind: "line", a: from, b: to, pen: "medium" });
    from = to;
  }
  if (from && first) prims.push({ kind: "line", a: from, b: first, pen: "medium" });
  // Crosshair inside crossing ellipse
  prims.push({ kind: "line", a: { x: cx - rx * 0.6, y: cy - ry * 0.6 }, b: { x: cx + rx * 0.6, y: cy + ry * 0.6 }, pen: "thin" });
  prims.push({ kind: "line", a: { x: cx - rx * 0.6, y: cy + ry * 0.6 }, b: { x: cx + rx * 0.6, y: cy - ry * 0.6 }, pen: "thin" });

  // Leader & callout label
  const dirX = cx + 18 > plotRight ? -1 : 1;
  const labelY = Math.max(plotTop + 4, cy - ry - 4);
  const elbowX = cx + dirX * (rx + 4);
  prims.push({ kind: "line", a: { x: cx, y: cy - ry }, b: { x: elbowX, y: labelY }, pen: "thin" });
  prims.push({
    kind: "text",
    at: { x: elbowX + dirX * 1.2, y: labelY + 0.6 },
    text: `${cr.label} (EL ${formatDetailElevation(cr.elevationMm, style)})`,
    size: 1.8,
    anchor: dirX > 0 ? "start" : "end",
    mask: true,
  });
}

function drawBands(
  prims: Primitive[],
  bands: readonly ProfileBandRow[],
  spec: ProfileViewSpec,
  frameLeft: number,
  plotLeft: number,
  plotRight: number,
  startY: number,
  staToX: (s: number) => number,
): void {
  const bandLeft = frameLeft + 1;
  // Offset the label divider left of plotLeft (and extend right edge past plotRight)
  // so 0+00 and endStation values center directly underneath their station grid lines without touching borders.
  const padX = Math.min(7, Math.max(4, (plotLeft - bandLeft) * 0.25));
  const dividerX = plotLeft - padX;
  const bandRight = plotRight + padX;
  const totalW = bandRight - bandLeft;
  bands.forEach((band, idx) => {
    const y = startY + idx * BAND_ROW_HEIGHT_MM;
    prims.push({ kind: "rect", at: { x: bandLeft, y }, size: { x: totalW, y: BAND_ROW_HEIGHT_MM }, pen: "thin" });
    prims.push({ kind: "line", a: { x: dividerX, y }, b: { x: dividerX, y: y + BAND_ROW_HEIGHT_MM }, pen: "thin" });
    prims.push({
      kind: "text",
      at: { x: bandLeft + 1.8, y: y + BAND_ROW_HEIGHT_MM / 2 },
      text: band.label,
      size: 1.8,
      anchor: "start",
      vAlign: "middle",
      bold: true,
    });
    for (const val of band.values) {
      if (val.stationMm < spec.startStationMm - 1e-3 || val.stationMm > spec.endStationMm + 1e-3) continue;
      const x = staToX(val.stationMm);
      prims.push({ kind: "line", a: { x, y }, b: { x, y: y + 1.2 }, pen: "thin", tone: "halftone" });
      prims.push({
        kind: "text",
        at: { x, y: y + BAND_ROW_HEIGHT_MM / 2 + 0.2 },
        text: val.elevationMm === undefined ? val.text : formatDetailElevation(val.elevationMm, spec.stationStyle ?? "us_feet"),
        size: 1.8,
        anchor: "middle",
        vAlign: "middle",
      });
    }
  });
}
