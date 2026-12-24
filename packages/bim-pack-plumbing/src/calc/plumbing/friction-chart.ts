import {
  elementsOfKind,
  pipeDims,
  pipeFamilyOf,
  type ChartData,
  type ChartKind,
  type ChartMarker,
  type ChartSeries,
  type ModelState,
  type PipeMaterial,
} from "@permitzip/bim-kernel";
import { waterReportOf } from "../../fields/water";
import { hazenWilliamsPsiPer100Ft, type WaterSegmentResult } from "../../routing/pipe/hydraulics";

/**
 * Live Hazen-Williams Pipe Friction Loss Chart (`plumbing.friction_loss_chart`):
 * plots GPM vs. friction loss (psi / 100 ft) for standard pipe sizes, highlights
 * sizes actually used in the model, overlays the max velocity limit envelope
 * (default 8 ft/s), and plots live domestic water operating points (mains and
 * peak-velocity segments) — identical in browser, inspector, and printed PDF.
 */

export interface FrictionSizeCurve {
  readonly nominalIn: number;
  readonly label: string;
  readonly idIn: number;
  readonly points: ReadonlyArray<{ readonly gpm: number; readonly psiPer100Ft: number }>;
  readonly used: boolean;
}

export interface FrictionOperatingPoint {
  readonly systemId: string;
  readonly systemName: string;
  readonly segmentId: string;
  readonly label: string;
  readonly nominalIn: number;
  readonly gpm: number;
  readonly psiPer100Ft: number;
  readonly velocityFps: number;
  readonly overVelocity: boolean;
}

export interface FrictionLossChart {
  readonly title: string;
  readonly material: PipeMaterial;
  readonly cFactor: number;
  readonly maxVelocityFps: number;
  readonly curves: readonly FrictionSizeCurve[];
  readonly velocityBoundary: ReadonlyArray<{ readonly gpm: number; readonly psiPer100Ft: number }>;
  readonly points: readonly FrictionOperatingPoint[];
  readonly axes: { readonly x: string; readonly y: string; readonly xMax: number; readonly yMax: number };
  readonly source: string;
}

const STANDARD_SIZES_IN: readonly number[] = [0.5, 0.75, 1, 1.5, 2, 3];
const DEFAULT_C_FACTOR: Readonly<Record<string, number>> = {
  copper: 130,
  pex: 150,
  pvc: 150,
  cpvc: 150,
  steel: 100,
  cast_iron: 100,
};

function sizeNameIn(n: number): string {
  if (n === 0.5) return '½"';
  if (n === 0.75) return '¾"';
  if (n === 1.25) return '1¼"';
  if (n === 1.5) return '1½"';
  if (n === 2.5) return '2½"';
  return `${n}"`;
}

function niceCeil(v: number, step: number): number {
  return Math.max(step, Math.ceil(v / step) * step);
}

/** Flow rate (gpm) at a target velocity (ft/s) for inside diameter `idIn` (inches). */
export function gpmAtVelocity(velocityFps: number, idIn: number): number {
  if (velocityFps <= 0 || idIn <= 0) return 0;
  const areaSqFt = (Math.PI * (idIn / 12) ** 2) / 4;
  return velocityFps * areaSqFt * 448.831;
}

/** Build the live Hazen-Williams pipe friction loss chart from the model's domestic water systems. */
export function frictionLossChart(
  model: ModelState,
  opts?: { readonly material?: PipeMaterial; readonly cFactor?: number; readonly maxVelocityFps?: number },
): FrictionLossChart {
  const usedSizes = new Set<number>();
  const points: FrictionOperatingPoint[] = [];
  let detectedMaterial: PipeMaterial | null = null;
  let maxVelLimit = opts?.maxVelocityFps ?? 8;

  for (const sys of elementsOfKind(model.elements, "mep_system")) {
    if (sys.domain !== "pipe" || pipeFamilyOf(sys.systemKind) !== "water") continue;
    if (opts?.maxVelocityFps === undefined && typeof sys.design?.pipe?.maxVelocityFps === "number" && sys.design.pipe.maxVelocityFps > 0) {
      maxVelLimit = Math.min(maxVelLimit, sys.design.pipe.maxVelocityFps);
    }
    const rep = waterReportOf(model.elements, sys.id);
    if (!rep || rep.segments.length === 0) continue;

    let mainSeg: WaterSegmentResult | null = null;
    let peakVelSeg: WaterSegmentResult | null = null;
    for (const seg of rep.segments) {
      const raw = model.elements[seg.elementId];
      const nomIn = raw?.kind === "run_segment" && raw.size.shape === "pipe" ? Math.round((raw.size.nominalMm / 25.4) * 100) / 100 : null;
      if (nomIn) usedSizes.add(nomIn);
      if (!detectedMaterial && raw?.kind === "run_segment" && raw.size.shape === "pipe" && raw.size.material) {
        detectedMaterial = raw.size.material;
      }
      if (seg.gpm <= 0) continue;
      if (!mainSeg || seg.gpm > mainSeg.gpm) mainSeg = seg;
      if (!peakVelSeg || seg.velocityFps > peakVelSeg.velocityFps) peakVelSeg = seg;
    }

    const pushSeg = (seg: WaterSegmentResult, tag: string) => {
      const raw = model.elements[seg.elementId];
      const nomIn = raw?.kind === "run_segment" && raw.size.shape === "pipe" ? Math.round((raw.size.nominalMm / 25.4) * 100) / 100 : 1;
      const gpmVal = Math.round(seg.gpm * 10) / 10;
      const psiVal = Math.round(seg.frictionPsiPer100Ft * 100) / 100;
      // Avoid plotting overlapping duplicate operating dots across sibling systems (e.g. recirc / shared branch)
      const dup = points.some((p) => Math.abs(p.gpm - gpmVal) < 0.25 && Math.abs(p.psiPer100Ft - psiVal) < 0.25);
      if (dup) return;
      points.push({
        systemId: sys.id,
        systemName: sys.name,
        segmentId: seg.elementId,
        label: tag,
        nominalIn: nomIn,
        gpm: gpmVal,
        psiPer100Ft: psiVal,
        velocityFps: Math.round(seg.velocityFps * 10) / 10,
        overVelocity: seg.overVelocity,
      });
    };

    if (mainSeg) {
      const raw = model.elements[mainSeg.elementId];
      const sz = raw?.kind === "run_segment" && raw.size.shape === "pipe" ? sizeNameIn(Math.round((raw.size.nominalMm / 25.4) * 100) / 100) : "";
      const code = sys.systemKind === "domestic_hot_water" ? "HW" : sys.systemKind === "domestic_hot_water_return" ? "HWR" : "CW";
      if (code !== "HWR") pushSeg(mainSeg, `${sz} ${code} main`);
    }
    if (peakVelSeg && peakVelSeg.elementId !== mainSeg?.elementId && peakVelSeg.velocityFps >= 4) {
      const raw = model.elements[peakVelSeg.elementId];
      const sz = raw?.kind === "run_segment" && raw.size.shape === "pipe" ? sizeNameIn(Math.round((raw.size.nominalMm / 25.4) * 100) / 100) : "";
      const code = sys.systemKind === "domestic_hot_water" ? "HW" : sys.systemKind === "domestic_hot_water_return" ? "HWR" : "CW";
      if (code !== "HWR") pushSeg(peakVelSeg, `${sz} ${code} peak`);
    }
  }

  const material: PipeMaterial = opts?.material ?? detectedMaterial ?? "copper";
  const cFactor = opts?.cFactor ?? DEFAULT_C_FACTOR[material] ?? 130;

  const maxPointGpm = points.reduce((m, p) => Math.max(m, p.gpm), 0);
  const maxPointPsi = points.reduce((m, p) => Math.max(m, p.psiPer100Ft), 0);
  const xMax = niceCeil(Math.max(40, maxPointGpm * 1.6), 10);
  // The velocity limit's friction on each plotted pipe size (where its flow is on the chart), so the
  // velocity envelope stays in view when the operating points sit low (small branches at their fixtures' flow).
  const limitPsi = points.reduce((m, p) => {
    const idIn = pipeDims({ shape: "pipe", nominalMm: p.nominalIn * 25.4, material }).idMm / 25.4;
    const q = gpmAtVelocity(maxVelLimit, idIn);
    return q > 0 && q <= xMax ? Math.max(m, hazenWilliamsPsiPer100Ft(q, cFactor, idIn)) : m;
  }, 0);
  const yMax = niceCeil(Math.max(12, maxPointPsi * 1.4, limitPsi), 4);

  const sampleCount = 24;
  const curves: FrictionSizeCurve[] = [];
  for (const nomIn of STANDARD_SIZES_IN) {
    const dims = pipeDims({ shape: "pipe", nominalMm: nomIn * 25.4, material });
    const idIn = dims.idMm / 25.4;
    const pts: Array<{ readonly gpm: number; readonly psiPer100Ft: number }> = [];
    for (let i = 0; i <= sampleCount; i++) {
      const gpm = (xMax * i) / sampleCount;
      const hf = hazenWilliamsPsiPer100Ft(gpm, cFactor, idIn);
      if (hf <= yMax * 1.05) {
        pts.push({ gpm: Math.round(gpm * 100) / 100, psiPer100Ft: Math.round(hf * 1000) / 1000 });
      } else if (pts.length > 0) {
        // Interpolate exact crossing of yMax so curves reach the top frame cleanly
        const prev = pts[pts.length - 1]!;
        const frac = (yMax - prev.psiPer100Ft) / Math.max(1e-6, hf - prev.psiPer100Ft);
        pts.push({
          gpm: Math.round((prev.gpm + (gpm - prev.gpm) * frac) * 100) / 100,
          psiPer100Ft: yMax,
        });
        break;
      }
    }
    if (pts.length >= 2) {
      curves.push({
        nominalIn: nomIn,
        label: `${sizeNameIn(nomIn)} ${material}`,
        idIn,
        points: pts,
        used: [...usedSizes].some((u) => Math.abs(u - nomIn) < 0.08),
      });
    }
  }

  // Velocity-limit envelope across pipe diameters (`Q = V_max * A`, `hf = H-W(Q, d)`)
  const velocityBoundary: Array<{ readonly gpm: number; readonly psiPer100Ft: number }> = [];
  for (const nomIn of STANDARD_SIZES_IN) {
    const dims = pipeDims({ shape: "pipe", nominalMm: nomIn * 25.4, material });
    const idIn = dims.idMm / 25.4;
    const q = gpmAtVelocity(maxVelLimit, idIn);
    const hf = hazenWilliamsPsiPer100Ft(q, cFactor, idIn);
    if (q > 0 && q <= xMax && hf <= yMax) {
      velocityBoundary.push({ gpm: Math.round(q * 100) / 100, psiPer100Ft: Math.round(hf * 1000) / 1000 });
    }
  }

  const matLabel = material === "copper" ? "Type L Copper" : material.toUpperCase();
  return {
    title: `Pipe friction loss (${matLabel}, Hazen-Williams C=${cFactor})`,
    material,
    cFactor,
    maxVelocityFps: maxVelLimit,
    curves,
    velocityBoundary,
    points,
    axes: { x: "Flow rate (gpm)", y: "Friction loss (psi / 100 ft)", xMax, yMax },
    source: `Hazen-Williams C=${cFactor} (${matLabel}); heavy lines = modeled sizes; velocity limit = ${maxVelLimit} ft/s`,
  };
}

/** Convert `FrictionLossChart` into kernel `ChartData` for sheet SVG and PDF plotting. */
export function frictionLossChartData(chart: FrictionLossChart): ChartData {
  const series: ChartSeries[] = chart.curves.map((c) => ({
    id: `size-${c.nominalIn}`,
    label: c.label,
    points: c.points.map((p) => ({ x: p.gpm, y: p.psiPer100Ft })),
    emphasis: c.used,
  }));
  if (chart.velocityBoundary.length >= 2) {
    series.push({
      id: "velocity-limit",
      label: `Max velocity (${chart.maxVelocityFps} ft/s)`,
      points: chart.velocityBoundary.map((p) => ({ x: p.gpm, y: p.psiPer100Ft })),
      emphasis: false,
    });
  }
  const markers: ChartMarker[] = chart.points.map((p) => ({
    at: { x: p.gpm, y: p.psiPer100Ft },
    label: `${p.label}: ${p.gpm} gpm (${p.velocityFps} ft/s${p.overVelocity ? " OVER" : ""})`,
  }));
  return {
    title: chart.title,
    x: { label: chart.axes.x, min: 0, max: chart.axes.xMax, step: niceCeil(chart.axes.xMax / 8, 5) },
    y: { label: chart.axes.y, min: 0, max: chart.axes.yMax, step: niceCeil(chart.axes.yMax / 6, 2) },
    series,
    markers,
    note: chart.source,
  };
}

/** Sheet chart kind (contributed at `kernel.chart_kind`): Hazen-Williams pipe friction loss with modeled operating points. */
export const FRICTION_LOSS_CHART_KIND: ChartKind = {
  id: "plumbing.friction_loss_chart",
  label: "Pipe friction loss (Hazen-Williams)",
  evaluate: (model, params) => {
    const material = typeof params.material === "string" && params.material.trim() ? (params.material.trim() as PipeMaterial) : undefined;
    const cFactor = typeof params.cFactor === "number" && Number.isFinite(params.cFactor) && params.cFactor > 0 ? params.cFactor : undefined;
    const maxVelocityFps = typeof params.maxVelocityFps === "number" && Number.isFinite(params.maxVelocityFps) && params.maxVelocityFps > 0 ? params.maxVelocityFps : undefined;
    return frictionLossChartData(frictionLossChart(model, { material, cFactor, maxVelocityFps }));
  },
};
