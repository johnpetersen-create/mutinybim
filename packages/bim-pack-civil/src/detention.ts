import {
  defineCalc,
  lookupTable1D,
  type CalcOutput,
  type LookupPoint,
} from "@permitzip/bim-pack/runtime";
import { to } from "@permitzip/bim-units";
import { z } from "zod";
import type { CivilCitation } from "./citations";
import { alternatingBlockStorm, designStormInput, MAX_STORM_BLOCKS, rainfallDepthsFromIdf, runDesignStorm, type RainfallDepth } from "./design-storm";
import { DETENTION_ROUTING_CALC_ID, DETENTION_ROUTING_REFERENCES, DETENTION_ROUTING_VERSION } from "./detention-references";
import { GRAVITY_FPS2, type StormHydraulicsResult } from "./hec22";
import { FT2_PER_ACRE } from "./hydrology";
import { CIVIL_CLASS } from "./ids";

/**
 * Detention, NRCS TR-55 Hydrology, Outfall Riprap & EPA SWMM Adapter:
 * - USDA NRCS TR-55 Curve Number runoff depth (`tr55RunoffDepthIn`) and
 *   SCS dimensionless curvilinear unit hydrograph (`tr55UnitHydrograph`), or
 *   the flood hydrograph of a storm that falls over time (`tr55StormHydrograph`).
 * - Modified Puls (`2S/Δt + O`) stage-storage-discharge detention routing
 *   (`routeDetentionBasin`) for open ponds (conic / average-end-area) and
 *   underground pipe/chamber vaults with crushed-stone void storage, using
 *   multi-stage orifice, weir, and riser outlet structures and kernel
 *   `lookupTable1D` storage-indication inversion.
 * - FHWA HEC-14 outfall riprap apron sizing (`sizeRiprapApron`).
 * - Standalone `civil.detention_routing` calc (`DETENTION_ROUTING_CALC`).
 * - EPA SWMM 5 `.inp` generator (`buildSwmmInp`) and typed async analysis
 *   runner contract (`SWMM_ANALYSIS_SPEC`, `SwmmAnalysisRunner`).
 */

export const TR55_CN_CITATION: CivilCitation = {
  source: "method",
  code: "USDA NRCS TR-55 / NEH Part 630",
  edition: "2nd ed. (1986)",
  clause: "Chapter 2 & Chapter 16 (CN Runoff & SCS Dimensionless Unit Hydrograph)",
  detail: "Curve Number runoff Q = (P - 0.2S)² / (P + 0.8S) with S = 1000/CN - 10, routed via the SCS dimensionless curvilinear unit hydrograph",
  text: "USDA NRCS TR-55 Curve Number runoff and SCS dimensionless curvilinear unit hydrograph",
};

export const STORM_HYDROGRAPH_CITATION: CivilCitation = {
  source: "method",
  code: "USDA NRCS NEH Part 630",
  edition: "March 2007",
  clause: "Chapter 16, Example 16-1 and Equation 16A-13",
  detail: "Composite flood hydrograph: runoff from cumulative rainfall at each time step, each step's runoff through the unit hydrograph, and the results added. Step 0.133 Tc, no greater than 0.25 Tp",
  text: "USDA NRCS NEH Part 630 Chapter 16 composite flood hydrograph",
};

export const MODIFIED_PULS_CITATION: CivilCitation = {
  source: "method",
  code: "FHWA HEC-22, Urban Drainage Design Manual",
  edition: "4th ed.",
  clause: "Chapter 8, Storage Facilities & Modified Puls Routing",
  detail: "Level-pool detention routing by the storage-indication equation (2S/Δt + O) with orifice Q = Cd·A·√(2gh) and weir Q = Cw·L·H^1.5 outlet hydraulics",
  text: "FHWA HEC-22 4th Ed. Chapter 8 Modified Puls (storage-indication) detention basin routing",
};

export const HEC14_RIPRAP_CITATION: CivilCitation = {
  source: "method",
  code: "FHWA HEC-14, Hydraulic Design of Energy Dissipators",
  edition: "3rd ed. (2006)",
  clause: "Chapter 10, Riprap Apron Design",
  detail: "Outfall riprap apron stone size d50, length La, upstream/downstream flare widths, and blanket thickness for low and high tailwater conditions",
  text: "FHWA HEC-14 3rd Ed. Chapter 10 outfall riprap apron sizing",
};

export const SWMM_ADAPTER_CITATION: CivilCitation = {
  source: "method",
  code: "US EPA SWMM 5",
  edition: "5.2",
  clause: "Input file (.inp) network contract",
  detail: "Structured EPA SWMM 5 input file export covering subcatchments, junctions, outfalls, circular conduits, and design storm rainfall time series",
  text: "US EPA SWMM 5 input file format (.inp) adapter contract",
};

function requirePositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`[civil/detention] ${label} must be positive and finite, not ${value}`);
  }
}

function requireNonNegative(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`[civil/detention] ${label} must be non-negative and finite, not ${value}`);
  }
}

// ---------------------------------------------------------------------------
// 1. NRCS TR-55 Curve Number Runoff & SCS Dimensionless Unit Hydrograph
// ---------------------------------------------------------------------------

export interface Tr55RunoffResult {
  readonly rainfallIn: number;
  readonly curveNumber: number;
  readonly retentionSIn: number;
  readonly initialAbstractionIn: number;
  readonly runoffDepthIn: number;
}

/**
 * USDA NRCS TR-55 Curve Number runoff depth (inches):
 * `S = 1000 / CN - 10`, `Ia = 0.2 * S`,
 * `Q = (P - Ia)² / (P - Ia + S)` for `P > Ia`, else `0`.
 */
export function tr55RunoffDepthIn(rainfallIn: number, curveNumber: number): Tr55RunoffResult {
  requireNonNegative(rainfallIn, "rainfall depth P (in)");
  if (!Number.isFinite(curveNumber) || curveNumber <= 0 || curveNumber > 100) {
    throw new RangeError(`[civil/detention] curveNumber must be in (0, 100], not ${curveNumber}`);
  }
  const retentionSIn = 1000 / curveNumber - 10;
  const initialAbstractionIn = 0.2 * retentionSIn;
  const effectiveRain = rainfallIn - initialAbstractionIn;
  const runoffDepthIn =
    effectiveRain <= 0 ? 0 : (effectiveRain * effectiveRain) / (effectiveRain + retentionSIn);
  return {
    rainfallIn,
    curveNumber,
    retentionSIn,
    initialAbstractionIn,
    runoffDepthIn,
  };
}

/** Standard USDA NRCS NEH-630 Ch. 16 dimensionless curvilinear unit hydrograph (`t/Tp` vs `q/qp`). */
const SCS_DIMENSIONLESS_UH: readonly LookupPoint[] = [
  { x: 0.0, y: 0.0 },
  { x: 0.1, y: 0.03 },
  { x: 0.2, y: 0.1 },
  { x: 0.3, y: 0.19 },
  { x: 0.4, y: 0.31 },
  { x: 0.5, y: 0.47 },
  { x: 0.6, y: 0.66 },
  { x: 0.7, y: 0.82 },
  { x: 0.8, y: 0.93 },
  { x: 0.9, y: 0.99 },
  { x: 1.0, y: 1.0 },
  { x: 1.1, y: 0.99 },
  { x: 1.2, y: 0.93 },
  { x: 1.3, y: 0.86 },
  { x: 1.4, y: 0.78 },
  { x: 1.5, y: 0.68 },
  { x: 1.6, y: 0.56 },
  { x: 1.7, y: 0.46 },
  { x: 1.8, y: 0.39 },
  { x: 1.9, y: 0.33 },
  { x: 2.0, y: 0.28 },
  { x: 2.2, y: 0.207 },
  { x: 2.4, y: 0.147 },
  { x: 2.6, y: 0.107 },
  { x: 2.8, y: 0.077 },
  { x: 3.0, y: 0.055 },
  { x: 3.2, y: 0.04 },
  { x: 3.4, y: 0.029 },
  { x: 3.6, y: 0.021 },
  { x: 3.8, y: 0.015 },
  { x: 4.0, y: 0.011 },
  { x: 4.5, y: 0.005 },
  { x: 5.0, y: 0.0 },
];

export interface HydrographPoint {
  readonly timeMin: number;
  readonly flowCfs: number;
}

/** Limit each time grid (rainfall and response) independently: ten days at half a minute, with room to spare. */
const MAX_HYDROGRAPH_STEPS = 30_000;

export interface HydrographResult {
  readonly points: readonly HydrographPoint[];
  readonly dtMin: number;
  readonly peakCfs: number;
  readonly timeToPeakMin: number;
  readonly volumeFt3: number;
  readonly volumeAcFt: number;
}

/**
 * Generates an SCS dimensionless curvilinear runoff hydrograph for a catchment
 * of `areaAcres`, direct runoff depth `runoffDepthIn`, and time of concentration
 * `tcMin`. Normalizes discrete trapezoidal volume to exact runoff volume
 * `areaAcres * 43560 * runoffDepthIn / 12` (ft³).
 */
export function tr55UnitHydrograph(
  areaAcres: number,
  runoffDepthIn: number,
  tcMin: number,
  dtMin?: number,
): HydrographResult {
  requirePositive(areaAcres, "catchment area (acres)");
  requireNonNegative(runoffDepthIn, "runoff depth (in)");
  requirePositive(tcMin, "time of concentration Tc (min)");
  const dt = dtMin ?? Math.max(1, Math.min(5, Math.round((tcMin / 5) * 2) / 2));
  requirePositive(dt, "time step dt (min)");

  const lagMin = 0.6 * tcMin;
  const timeToPeakMin = 0.5 * dt + lagMin;
  const targetVolumeFt3 = areaAcres * FT2_PER_ACRE * (runoffDepthIn / 12);
  const volumeAcFt = targetVolumeFt3 / FT2_PER_ACRE;

  const endTimeMin = Math.max(dt * 4, Math.ceil((5.0 * timeToPeakMin) / dt) * dt);
  const stepCount = Math.round(endTimeMin / dt);
  // A short storm can still have a very long response. Check the response
  // itself before allocating points, including for the single-burst path.
  if (!Number.isSafeInteger(stepCount) || stepCount > MAX_HYDROGRAPH_STEPS) {
    throw new RangeError(`[civil/detention] unit hydrograph exceeds ${MAX_HYDROGRAPH_STEPS} steps. Give a longer dt_min or check tc_min`);
  }

  const raw: Array<{ timeMin: number; u: number }> = [];
  for (let i = 0; i <= stepCount; i++) {
    const t = i * dt;
    const ratio = t / timeToPeakMin;
    let u = 0;
    if (ratio > 0 && ratio < 5.0) {
      const hit = lookupTable1D(SCS_DIMENSIONLESS_UH, ratio, { outOfRange: "clamp" });
      u = hit ? hit.value : 0;
    }
    raw.push({ timeMin: t, u });
  }

  let rawIntegralSec = 0;
  for (let i = 1; i < raw.length; i++) {
    const prev = raw[i - 1];
    const curr = raw[i];
    if (!prev || !curr) continue;
    rawIntegralSec += 0.5 * (prev.u + curr.u) * dt * 60;
  }

  const scale = rawIntegralSec > 0 && targetVolumeFt3 > 0 ? targetVolumeFt3 / rawIntegralSec : 0;
  let peakCfs = 0;
  const points: HydrographPoint[] = raw.map((r) => {
    const flowCfs = r.u * scale;
    if (flowCfs > peakCfs) peakCfs = flowCfs;
    return { timeMin: r.timeMin, flowCfs };
  });

  return {
    points,
    dtMin: dt,
    peakCfs,
    timeToPeakMin,
    volumeFt3: targetVolumeFt3,
    volumeAcFt,
  };
}

/** One block of a storm, its rain falling evenly from `startMin` to `endMin`. */
export interface StormRainBlock {
  readonly startMin: number;
  readonly endMin: number;
  readonly depthIn: number;
}

function refuseStorm(message: string): never {
  throw new RangeError(`[civil/detention] storm: ${message}`);
}

/** Minutes as a person would write them. */
const shownMin = (minutes: number): number => Number(minutes.toFixed(4));

/** The blocks' average length, after refusing blocks that aren't one storm from 0 in even steps. */
function stormBlockMin(blocks: readonly StormRainBlock[]): number {
  const [first] = blocks;
  if (!first) return refuseStorm("give at least one block");
  if (blocks.length > MAX_STORM_BLOCKS) refuseStorm(`it has ${blocks.length} blocks, more than ${MAX_STORM_BLOCKS}. Use longer blocks`);
  const length = first.endMin - first.startMin;
  // Times written to 3 or 4 decimals may miss by this much, about 0.06 seconds. A real gap is longer.
  const slack = Math.min(0.001, Math.abs(length) * 0.01) * (1 + 1e-6);
  let previousEnd = 0;
  let total = 0;
  blocks.forEach((b, i) => {
    const name = `block ${i + 1}`;
    if (!Number.isFinite(b.startMin) || !Number.isFinite(b.endMin)) refuseStorm(`${name} needs a start and an end in minutes`);
    if (!(b.endMin > b.startMin)) refuseStorm(`${name} ends at ${shownMin(b.endMin)} min, which isn't after it starts`);
    if (Math.abs(b.startMin - previousEnd) > slack) {
      refuseStorm(i === 0 ? `${name} starts at ${shownMin(b.startMin)} min, not 0` : `${name} starts at ${shownMin(b.startMin)} min, but block ${i} ends at ${shownMin(previousEnd)} min. Give dry time as a block with no rain`);
    }
    if (Math.abs(b.endMin - b.startMin - length) > slack) refuseStorm(`${name} is ${shownMin(b.endMin - b.startMin)} min long, but block 1 is ${shownMin(length)} min. Give blocks of one length`);
    if (!Number.isFinite(b.depthIn) || b.depthIn < 0) refuseStorm(`${name} has a depth of ${b.depthIn} in. Rain can't be negative`);
    previousEnd = b.endMin;
    total += b.depthIn;
  });
  if (!Number.isFinite(total)) refuseStorm("total rainfall must be finite");
  if (!(total > 0)) refuseStorm("there is no rain in its blocks");
  return previousEnd / blocks.length;
}

/**
 * Flood hydrograph of a storm that falls over time (NEH 630 Ch. 16, Example
 * 16-1). Runoff at each time step comes from all the rain so far, so rain that
 * soaks in first is taken once. Each step's added runoff goes through the unit
 * hydrograph for that step, and the results are added up.
 *
 * Time step: the longest that divides a block evenly and is no longer than
 * 0.133 Tc (NEH 630 Equation 16A-13). A given `dtMin` need not divide the
 * block: rain is read off the storm's cumulative curve, so none is lost.
 *
 * `peakCfs` and `timeToPeakMin` are the flood's, from the start of the storm.
 */
export function tr55StormHydrograph(
  areaAcres: number,
  curveNumber: number,
  tcMin: number,
  blocks: readonly StormRainBlock[],
  dtMin?: number,
): HydrographResult {
  requirePositive(tcMin, "time of concentration Tc (min)");
  const blockMin = stormBlockMin(blocks);
  const dt = dtMin ?? blockMin / Math.ceil(blockMin / (0.133 * tcMin));
  requirePositive(dt, "time step dt (min)");
  const steps = Math.max(1, Math.ceil((blocks.length * blockMin) / dt - 1e-9));
  if (steps > MAX_HYDROGRAPH_STEPS) refuseStorm(`a ${shownMin(blocks.length * blockMin)}-minute storm in ${shownMin(dt)}-minute steps has ${steps} steps, more than ${MAX_HYDROGRAPH_STEPS}. Give a longer dt_min`);

  const cumulativeIn = [0];
  let totalIn = 0;
  for (const b of blocks) cumulativeIn.push((totalIn += b.depthIn));
  const rainBy = (minutes: number): number => {
    const at = minutes / blockMin;
    const whole = Math.floor(at);
    const before = cumulativeIn[whole];
    const after = cumulativeIn[whole + 1];
    return before === undefined || after === undefined ? totalIn : before + (at - whole) * (after - before);
  };

  const unit = tr55UnitHydrograph(areaAcres, 1, tcMin, dt).points;
  const rates = Float64Array.from(unit, p => p.flowCfs);
  const flow = new Float64Array(steps + rates.length - 1);
  let runoffIn = 0;
  for (let i = 0; i < steps; i++) {
    const soFar = tr55RunoffDepthIn(i === steps - 1 ? totalIn : rainBy((i + 1) * dt), curveNumber).runoffDepthIn;
    const added = soFar - runoffIn;
    if (added <= 0) continue;
    runoffIn = soFar;
    for (let k = 0; k < rates.length; k++) flow[i + k] = (flow[i + k] ?? 0) + added * (rates[k] ?? 0);
  }

  let peakCfs = 0;
  let timeToPeakMin = 0;
  const points = Array.from(flow, (flowCfs, i): HydrographPoint => {
    const timeMin = i * dt;
    if (flowCfs > peakCfs) {
      peakCfs = flowCfs;
      timeToPeakMin = timeMin;
    }
    return { timeMin, flowCfs };
  });
  const volumeAcFt = (areaAcres * runoffIn) / 12;
  return { points, dtMin: dt, peakCfs, timeToPeakMin, volumeFt3: volumeAcFt * FT2_PER_ACRE, volumeAcFt };
}

// ---------------------------------------------------------------------------
// 2. Modified Puls Stage-Storage-Discharge Detention Routing
// ---------------------------------------------------------------------------

export interface PondStageArea {
  readonly stageFt: number;
  readonly areaFt2: number;
}

export type DetentionBasinSpec =
  | {
      readonly kind: "pond";
      /** Stage-area contour points sorted by stage ascending (at least 2 points). */
      readonly stages: readonly PondStageArea[];
      /** Volume integration formula. Default `"conic"`. */
      readonly method?: "conic" | "average_end_area";
      /** Subdivisions per stage interval for smoother Modified Puls lookup. Default 4. */
      readonly subdivisions?: number;
    }
  | {
      readonly kind: "underground_chambers";
      /** Pipe / chamber invert elevation (ft). */
      readonly invertFt: number;
      /** Number of parallel barrels / chambers. */
      readonly count: number;
      /** Nominal interior diameter (ft). */
      readonly diameterFt: number;
      /** Length of each barrel / chamber row (ft). */
      readonly lengthFt: number;
      /** Crushed-stone aggregate void ratio (0..1). Default 0.40. */
      readonly stoneVoidRatio?: number;
      /** Stone bedding thickness below pipe invert (ft). Default 0.5. */
      readonly stoneDepthBelowFt?: number;
      /** Stone cover thickness above pipe crown (ft). Default 0.5. */
      readonly stoneDepthAboveFt?: number;
      /** Overall stone bed width (ft); defaults to `count * (diameterFt + 1.0) + 2.0`. */
      readonly bedWidthFt?: number;
      /** Overall stone bed length (ft); defaults to `lengthFt + 2.0`. */
      readonly bedLengthFt?: number;
      /** Vertical elevation increment for stage-storage table (ft). Default 0.25. */
      readonly stageStepFt?: number;
    }
  | {
      readonly kind: "custom_table";
      readonly table: readonly { readonly stageFt: number; readonly storageFt3: number }[];
    };

export type OutletStructureSpec =
  | {
      readonly kind: "orifice_circular";
      readonly invertFt: number;
      readonly diameterFt: number;
      /** Discharge coefficient Cd (default 0.61). */
      readonly cd?: number;
    }
  | {
      readonly kind: "orifice_rectangular";
      readonly invertFt: number;
      readonly widthFt: number;
      readonly heightFt: number;
      /** Discharge coefficient Cd (default 0.61). */
      readonly cd?: number;
    }
  | {
      readonly kind: "weir_rectangular";
      readonly crestFt: number;
      readonly lengthFt: number;
      /** Broad/sharp-crested weir coefficient Cw (default 3.33). */
      readonly cw?: number;
    }
  | {
      readonly kind: "weir_vnotch";
      readonly crestFt: number;
      /** V-notch interior angle (degrees, e.g. 90). */
      readonly angleDeg: number;
      /** V-notch coefficient Cw (default 2.5 for 90-deg notch). */
      readonly cw?: number;
    }
  | {
      readonly kind: "riser_overflow";
      readonly crestFt: number;
      readonly diameterFt: number;
      /** Circular weir coefficient Cw (default 3.1). */
      readonly cw?: number;
      /** Orifice coefficient Cd (default 0.61). */
      readonly cd?: number;
    };

export interface StageStorageDischargeRow {
  readonly stageFt: number;
  readonly storageFt3: number;
  readonly outflowCfs: number;
  /** Storage-indication ordinate `2S / Δt + O` (cfs). */
  readonly storageIndicationCfs: number;
}

function circularSegmentArea(diameterFt: number, depthFt: number): number {
  if (depthFt <= 0) return 0;
  const r = diameterFt / 2;
  if (depthFt >= diameterFt) return Math.PI * r * r;
  // Near the invert, acos(1 - h/r) and the chord term lose nearly all
  // significant digits to cancellation. Evaluate the half-angle directly
  // from the depth ratio and use the Taylor series of theta - sin(2 theta)/2.
  const capDepth = Math.min(depthFt, diameterFt - depthFt);
  const theta = 2 * Math.asin(Math.sqrt(capDepth / diameterFt));
  const theta2 = theta * theta;
  const angleArea = theta < 0.1
    ? (2 / 3) * theta * theta2 * (1 + theta2 * (-1 / 5 + theta2 * (2 / 105 - theta2 / 945)))
    : theta - Math.sin(2 * theta) / 2;
  const capArea = r * r * angleArea;
  return depthFt <= r ? capArea : Math.PI * r * r - capArea;
}

/** Builds a monotonic stage-storage table (`{ stageFt, storageFt3 }[]`) for a pond, chamber vault, or custom table. */
export function buildStageStorageTable(
  basin: DetentionBasinSpec,
): readonly { readonly stageFt: number; readonly storageFt3: number }[] {
  if (basin.kind === "custom_table") {
    if (basin.table.length < 2) {
      throw new RangeError("[civil/detention] custom stage-storage table needs at least 2 points");
    }
    return [...basin.table].sort((a, b) => a.stageFt - b.stageFt);
  }

  if (basin.kind === "pond") {
    if (basin.stages.length < 2) {
      throw new RangeError("[civil/detention] pond stage-area spec needs at least 2 stage points");
    }
    const sorted = [...basin.stages].sort((a, b) => a.stageFt - b.stageFt);
    const method = basin.method ?? "conic";
    const subdiv = Math.max(1, Math.round(basin.subdivisions ?? 4));
    const out: Array<{ stageFt: number; storageFt3: number }> = [];
    const first = sorted[0];
    if (!first) return [];
    let cumVol = 0;
    out.push({ stageFt: first.stageFt, storageFt3: 0 });

    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i - 1];
      const b = sorted[i];
      if (!a || !b) continue;
      const dhTotal = b.stageFt - a.stageFt;
      if (dhTotal <= 0) continue;
      for (let s = 1; s <= subdiv; s++) {
        const t0 = (s - 1) / subdiv;
        const t1 = s / subdiv;
        const stage0 = a.stageFt + t0 * dhTotal;
        const stage1 = a.stageFt + t1 * dhTotal;
        const area0 = a.areaFt2 + t0 * (b.areaFt2 - a.areaFt2);
        const area1 = a.areaFt2 + t1 * (b.areaFt2 - a.areaFt2);
        const dh = stage1 - stage0;
        const dv =
          method === "average_end_area"
            ? 0.5 * dh * (area0 + area1)
            : (dh / 3) * (area0 + area1 + Math.sqrt(Math.max(0, area0 * area1)));
        cumVol += dv;
        out.push({ stageFt: stage1, storageFt3: cumVol });
      }
    }
    return out;
  }

  // Underground pipe / chamber vault with crushed-stone void storage.
  requirePositive(basin.count, "chamber count");
  requirePositive(basin.diameterFt, "chamber diameterFt");
  requirePositive(basin.lengthFt, "chamber lengthFt");
  const voidRatio = basin.stoneVoidRatio ?? 0.4;
  const belowFt = basin.stoneDepthBelowFt ?? 0.5;
  const aboveFt = basin.stoneDepthAboveFt ?? 0.5;
  const bedWidthFt = basin.bedWidthFt ?? basin.count * (basin.diameterFt + 1.0) + 2.0;
  const bedLengthFt = basin.bedLengthFt ?? basin.lengthFt + 2.0;
  const stepFt = basin.stageStepFt ?? 0.25;
  requirePositive(stepFt, "stageStepFt");
  requireNonNegative(belowFt, "stoneDepthBelowFt");
  requireNonNegative(aboveFt, "stoneDepthAboveFt");
  if (voidRatio < 0 || voidRatio > 1) {
    throw new RangeError(`[civil/detention] stoneVoidRatio must be in [0, 1], not ${voidRatio}`);
  }

  // With no connected stone voids, only the barrel can store water. Use
  // its exact invert and crown even when the bedding is off the stage grid.
  // This avoids repeated dry states without relaxing the inversion checks.
  const bottomFt = basin.invertFt - (voidRatio === 0 ? 0 : belowFt);
  const topFt = basin.invertFt + basin.diameterFt + (voidRatio === 0 ? 0 : aboveFt);
  const totalHeight = topFt - bottomFt;
  const steps = Math.max(4, Math.ceil(totalHeight / stepFt));
  const bedAreaFt2 = bedWidthFt * bedLengthFt;
  const out: Array<{ stageFt: number; storageFt3: number }> = [];

  for (let i = 0; i <= steps; i++) {
    const z = i === steps ? topFt : bottomFt + (i / steps) * totalHeight;
    const pipeDepth = Math.max(0, Math.min(basin.diameterFt, z - basin.invertFt));
    const pipeVolFt3 = basin.count * circularSegmentArea(basin.diameterFt, pipeDepth) * basin.lengthFt;
    const grossBedVolFt3 = bedAreaFt2 * Math.max(0, z - bottomFt);
    const stoneVoidVolFt3 = Math.max(0, grossBedVolFt3 - pipeVolFt3) * voidRatio;
    out.push({ stageFt: z, storageFt3: pipeVolFt3 + stoneVoidVolFt3 });
  }
  return out;
}

/** Evaluates discharge (cfs) of one outlet control structure at water surface elevation `stageFt`. */
export function evaluateOutletDischargeCfs(outlet: OutletStructureSpec, stageFt: number): number {
  if (outlet.kind === "orifice_circular") {
    if (stageFt <= outlet.invertFt) return 0;
    const cd = outlet.cd ?? 0.61;
    const d = outlet.diameterFt;
    const depth = stageFt - outlet.invertFt;
    if (depth < d) {
      // Partially submerged orifice: wetted segment area with the existing midpoint-head approximation.
      const area = circularSegmentArea(d, depth);
      const head = Math.max(0, depth / 2);
      return cd * area * Math.sqrt(2 * GRAVITY_FPS2 * head);
    }
    const area = (Math.PI * d * d) / 4;
    const head = stageFt - (outlet.invertFt + d / 2);
    return cd * area * Math.sqrt(2 * GRAVITY_FPS2 * Math.max(0, head));
  }

  if (outlet.kind === "orifice_rectangular") {
    if (stageFt <= outlet.invertFt) return 0;
    const cd = outlet.cd ?? 0.61;
    const depth = stageFt - outlet.invertFt;
    if (depth < outlet.heightFt) {
      const area = outlet.widthFt * depth;
      return cd * area * Math.sqrt(2 * GRAVITY_FPS2 * (depth / 2));
    }
    const area = outlet.widthFt * outlet.heightFt;
    const head = stageFt - (outlet.invertFt + outlet.heightFt / 2);
    return cd * area * Math.sqrt(2 * GRAVITY_FPS2 * Math.max(0, head));
  }

  if (outlet.kind === "weir_rectangular") {
    const h = stageFt - outlet.crestFt;
    if (h <= 0) return 0;
    const cw = outlet.cw ?? 3.33;
    return cw * outlet.lengthFt * Math.pow(h, 1.5);
  }

  if (outlet.kind === "weir_vnotch") {
    const h = stageFt - outlet.crestFt;
    if (h <= 0) return 0;
    const cw = outlet.cw ?? 2.5;
    const tanHalf = Math.tan(((outlet.angleDeg / 2) * Math.PI) / 180);
    return cw * tanHalf * Math.pow(h, 2.5);
  }

  // Riser overflow: lesser of circular perimeter weir and riser top orifice.
  const h = stageFt - outlet.crestFt;
  if (h <= 0) return 0;
  const cw = outlet.cw ?? 3.1;
  const cd = outlet.cd ?? 0.61;
  const qWeir = cw * Math.PI * outlet.diameterFt * Math.pow(h, 1.5);
  const qOrifice = cd * ((Math.PI * outlet.diameterFt * outlet.diameterFt) / 4) * Math.sqrt(2 * GRAVITY_FPS2 * h);
  return Math.min(qWeir, qOrifice);
}

/** Evaluates combined discharge (cfs) of all outlet structures at `stageFt`. */
export function totalOutletDischargeCfs(outlets: readonly OutletStructureSpec[], stageFt: number): number {
  let q = 0;
  for (const o of outlets) q += evaluateOutletDischargeCfs(o, stageFt);
  return q;
}

export interface DetentionRoutingInput {
  readonly inflow: readonly HydrographPoint[];
  readonly dtMin?: number;
  readonly basin: DetentionBasinSpec;
  readonly outlets: readonly OutletStructureSpec[];
  /** Starting water surface elevation (ft). Defaults to the basin's lowest stage. */
  readonly initialStageFt?: number;
  /** Additional zero-inflow draindown steps after the inflow hydrograph ends. Default equals inflow length (capped at 200). */
  readonly draindownSteps?: number;
}

export interface DetentionRoutingStep {
  readonly timeMin: number;
  readonly inflowCfs: number;
  readonly outflowCfs: number;
  readonly stageFt: number;
  readonly storageFt3: number;
}

export interface DetentionRoutingResult {
  readonly stageTable: readonly StageStorageDischargeRow[];
  readonly series: readonly DetentionRoutingStep[];
  readonly peakInflowCfs: number;
  readonly peakOutflowCfs: number;
  readonly peakStageFt: number;
  readonly maxStorageFt3: number;
  readonly maxStorageAcFt: number;
  readonly attenuationPct: number;
  readonly inflowVolumeFt3: number;
  readonly outflowVolumeFt3: number;
  readonly initialStorageFt3: number;
  readonly endingStorageFt3: number;
  /** Signed volume residual: initial storage + inflow - outflow - ending storage (ft³). */
  readonly volumeBalanceResidualFt3: number;
  /** Absolute residual as a percentage of initial storage plus inflow. */
  readonly volumeBalanceErrorPct: number;
  /** Retained for successful-result compatibility; a route beyond the table now refuses. */
  readonly overflowWarning: boolean;
}

/** A route outside the modeled storage range has no complete result. */
export class DetentionRoutingUnsupportedError extends RangeError {
  constructor(
    readonly code: "below-storage-table" | "above-storage-table" | "volume-closure",
    readonly timeMin: number,
    message: string,
  ) {
    super(`[civil/detention] At ${timeMin} min: ${message}`);
    this.name = "DetentionRoutingUnsupportedError";
  }
}

// Allow only binary64 arithmetic noise at the local boundary, not a material
// missing volume. The large opposite table bound must not inflate this tolerance.
const routingRoundoff = (...values: number[]) => 64 * Number.EPSILON * Math.max(1, ...values.map(Math.abs));

/**
 * Routes an inflow hydrograph through a detention pond or underground chamber
 * vault using the Modified Puls storage-indication (`2S/Δt + O`) method with
 * kernel `lookupTable1D` curve inversion on a regular time grid.
 * Refuses an under-resolved step or insufficient modeled storage instead of
 * clamping the state and publishing a non-conservative hydrograph.
 */
export function routeDetentionBasin(input: DetentionRoutingInput): DetentionRoutingResult {
  const [p0, p1] = input.inflow;
  if (!p0 || !p1) {
    throw new RangeError("[civil/detention] inflow hydrograph must contain at least 2 points");
  }
  if (input.outlets.length === 0) {
    throw new RangeError("[civil/detention] detention basin requires at least one outlet structure");
  }

  const dtMin = input.dtMin ?? p1.timeMin - p0.timeMin;
  requirePositive(dtMin, "routing time step dtMin");
  const dtSec = dtMin * 60;
  requirePositive(dtSec, "routing time step seconds");
  for (let i = 0; i < input.inflow.length; i++) {
    const p = input.inflow[i];
    if (!p || !Number.isFinite(p.timeMin)) throw new RangeError("[civil/detention] inflow time must be finite");
    requireNonNegative(p.flowCfs, "inflow discharge");
    if (i > 0) {
      const previous = input.inflow[i - 1];
      if (!previous) throw new RangeError("[civil/detention] inflow time grid has a missing sample.");
      const interval = p.timeMin - previous.timeMin;
      // Times formed by floating-point multiplication need a small relative
      // tolerance, but never a tolerance large enough to conceal a real gap.
      if (!(interval > 0) || Math.abs(interval - dtMin) > dtMin * 1e-9) {
        throw new RangeError("[civil/detention] inflow timestamps must be increasing on the declared uniform routing time grid.");
      }
    }
  }

  const rawStorage = buildStageStorageTable(input.basin);
  const stageTable: StageStorageDischargeRow[] = rawStorage.map((row) => {
    const outflowCfs = totalOutletDischargeCfs(input.outlets, row.stageFt);
    const storageIndicationCfs = (2 * row.storageFt3) / dtSec + outflowCfs;
    return {
      stageFt: row.stageFt,
      storageFt3: row.storageFt3,
      outflowCfs,
      storageIndicationCfs,
    };
  });

  const siToOutflow: LookupPoint[] = stageTable.map((r) => ({ x: r.storageIndicationCfs, y: r.outflowCfs }));
  const siToStage: LookupPoint[] = stageTable.map((r) => ({ x: r.storageIndicationCfs, y: r.stageFt }));
  const siToStorage: LookupPoint[] = stageTable.map((r) => ({ x: r.storageIndicationCfs, y: r.storageFt3 }));
  const stageToStorage: LookupPoint[] = stageTable.map((r) => ({ x: r.stageFt, y: r.storageFt3 }));
  const stageToOutflow: LookupPoint[] = stageTable.map((r) => ({ x: r.stageFt, y: r.outflowCfs }));

  const lowest = stageTable[0];
  const highest = stageTable.at(-1);
  if (!lowest || !highest || stageTable.length < 2) throw new RangeError("[civil/detention] the basin needs at least two stage-storage rows to route through");
  for (let i = 0; i < stageTable.length; i++) {
    const r = stageTable[i];
    if (!r) throw new RangeError("[civil/detention] the storage table has a missing row.");
    const p = stageTable[i - 1];
    if (![r.stageFt, r.storageFt3, r.outflowCfs, r.storageIndicationCfs].every(Number.isFinite) ||
        r.storageFt3 < 0 || r.outflowCfs < 0 ||
        (p && (r.stageFt <= p.stageFt || r.storageFt3 < p.storageFt3 || r.storageIndicationCfs <= p.storageIndicationCfs))) {
      throw new RangeError("[civil/detention] the finite stage-storage-indication table must be increasing for unambiguous routing.");
    }
  }
  if (lowest.storageFt3 === 0 && lowest.outflowCfs > 0) {
    throw new DetentionRoutingUnsupportedError("below-storage-table", p0.timeMin, "Outlet discharges at zero modeled storage, below the supported storage-indication range. Check the outlet and storage table.");
  }
  const minStage = lowest.stageFt;
  const minSi = lowest.storageIndicationCfs;
  const maxSi = highest.storageIndicationCfs;

  const initStage = input.initialStageFt ?? minStage;
  const initStorage = lookupTable1D(stageToStorage, initStage, { outOfRange: "null" })?.value;
  // Use the same piecewise table as subsequent steps; a new run at a
  // published stage must reconstruct the published discharge/storage state.
  const initOutflow = lookupTable1D(stageToOutflow, initStage, { outOfRange: "null" })?.value;
  if (initStorage === undefined || initOutflow === undefined) {
    throw new RangeError("[civil/detention] initial stage is outside the modeled storage table.");
  }
  let prevSi = (2 * initStorage) / dtSec + initOutflow;
  let prevOutflow = initOutflow;
  let prevInflow = p0.flowCfs;

  const draindown = input.draindownSteps ?? Math.min(200, input.inflow.length);
  if (!Number.isSafeInteger(draindown) || draindown < 0 || !Number.isSafeInteger(input.inflow.length + draindown)) {
    throw new RangeError("[civil/detention] draindown steps must be a non-negative integer.");
  }
  const totalSteps = input.inflow.length + draindown;
  const series: DetentionRoutingStep[] = [
    { timeMin: p0.timeMin, inflowCfs: p0.flowCfs, outflowCfs: initOutflow, stageFt: initStage, storageFt3: initStorage },
  ];

  let peakInflowCfs = p0.flowCfs;
  let peakOutflowCfs = initOutflow;
  let peakStageFt = initStage;
  let maxStorageFt3 = initStorage;
  let inflowVolumeFt3 = 0;
  let outflowVolumeFt3 = 0;
  let prevStorage = initStorage;
  let prevTimeMin = p0.timeMin;

  for (let i = 1; i < totalSteps; i++) {
    const inPt = i < input.inflow.length ? input.inflow[i] : undefined;
    const timeMin = inPt ? inPt.timeMin : prevTimeMin + dtMin;
    if (!Number.isFinite(timeMin) || timeMin <= prevTimeMin) {
      throw new RangeError("[civil/detention] routing time grid cannot represent the next draindown time.");
    }
    const inflowCfs = inPt ? inPt.flowCfs : 0;

    const rawSi = prevInflow + inflowCfs + prevSi - 2 * prevOutflow;
    const localTolerance = routingRoundoff(prevInflow, inflowCfs, prevSi, 2 * prevOutflow, minSi);
    if (!Number.isFinite(rawSi)) {
      throw new DetentionRoutingUnsupportedError("volume-closure", timeMin, "Non-finite storage indication. Routing not evaluated.");
    }
    if (rawSi < minSi - localTolerance) {
      throw new DetentionRoutingUnsupportedError("below-storage-table", timeMin, "Under-resolved step falls below the modeled storage-indication range. Use a finer interval or check the outlet and storage table; no routed result is proven.");
    }
    if (rawSi > maxSi + routingRoundoff(rawSi, maxSi)) {
      throw new DetentionRoutingUnsupportedError("above-storage-table", timeMin, "Peak routed stage exceeds the modeled storage capacity (above storage-indication range). Check storage or explicitly model overflow; no routed spill or continuation is proven.");
    }
    // Only arithmetic noise can reach the clamps above. The next step must
    // derive its state from the published row, not an unbounded raw ordinate.
    const rhsSi = Math.min(maxSi, Math.max(minSi, rawSi));
    const outflow = lookupTable1D(siToOutflow, rhsSi, { outOfRange: "null" });
    const stage = lookupTable1D(siToStage, rhsSi, { outOfRange: "null" });
    const storage = lookupTable1D(siToStorage, rhsSi, { outOfRange: "null" });
    if (!outflow || !stage || !storage) {
      throw new DetentionRoutingUnsupportedError("volume-closure", timeMin, "Storage-indication inversion is unavailable. Routing not evaluated.");
    }
    const outflowCfs = outflow.value, stageFt = stage.value, storageFt3 = storage.value;
    const stepIn = 0.5 * (prevInflow + inflowCfs) * dtSec;
    const stepOut = 0.5 * (prevOutflow + outflowCfs) * dtSec;
    const stepResidual = prevStorage + stepIn - stepOut - storageFt3;
    if (!Number.isFinite(stepResidual) || Math.abs(stepResidual) > routingRoundoff(prevStorage, stepIn, stepOut, storageFt3)) {
      throw new DetentionRoutingUnsupportedError("volume-closure", timeMin, "Routed step does not conserve modeled water volume. Routing not evaluated.");
    }
    inflowVolumeFt3 += stepIn;
    outflowVolumeFt3 += stepOut;

    if (inflowCfs > peakInflowCfs) peakInflowCfs = inflowCfs;
    if (outflowCfs > peakOutflowCfs) peakOutflowCfs = outflowCfs;
    if (stageFt > peakStageFt) peakStageFt = stageFt;
    if (storageFt3 > maxStorageFt3) maxStorageFt3 = storageFt3;

    series.push({ timeMin, inflowCfs, outflowCfs, stageFt, storageFt3 });

    prevInflow = inflowCfs;
    prevOutflow = outflowCfs;
    prevSi = (2 * storageFt3) / dtSec + outflowCfs;
    prevStorage = storageFt3;
    prevTimeMin = timeMin;

    // Stop draindown early once inflow has ended and remaining storage is negligible.
    if (i >= input.inflow.length && maxStorageFt3 > 0 && storageFt3 < 1e-3 * maxStorageFt3 && outflowCfs < 1e-3 * peakInflowCfs) {
      break;
    }
  }

  const endingStorageFt3 = series[series.length - 1]?.storageFt3 ?? 0;
  const availableFt3 = initStorage + inflowVolumeFt3;
  const volumeBalanceResidualFt3 = availableFt3 - outflowVolumeFt3 - endingStorageFt3;
  if (!Number.isFinite(volumeBalanceResidualFt3) || (availableFt3 === 0 && volumeBalanceResidualFt3 !== 0)) {
    throw new DetentionRoutingUnsupportedError("volume-closure", prevTimeMin, "Routing did not conserve modeled volume; balance percentage is not defined.");
  }
  const volumeBalanceErrorPct = availableFt3 > 0 ? (Math.abs(volumeBalanceResidualFt3) / availableFt3) * 100 : 0;
  if (!Number.isFinite(volumeBalanceErrorPct)) {
    throw new DetentionRoutingUnsupportedError("volume-closure", prevTimeMin, "Balance percentage is not finite; routing not evaluated.");
  }
  const attenuationPct = peakInflowCfs > 0 ? ((peakInflowCfs - peakOutflowCfs) / peakInflowCfs) * 100 : 0;

  return {
    stageTable,
    series,
    peakInflowCfs,
    peakOutflowCfs,
    peakStageFt,
    maxStorageFt3,
    maxStorageAcFt: maxStorageFt3 / FT2_PER_ACRE,
    attenuationPct,
    inflowVolumeFt3,
    outflowVolumeFt3,
    initialStorageFt3: initStorage,
    endingStorageFt3,
    volumeBalanceResidualFt3,
    volumeBalanceErrorPct,
    overflowWarning: false,
  };
}

// ---------------------------------------------------------------------------
// 3. Outfall Riprap Apron Sizing (FHWA HEC-14)
// ---------------------------------------------------------------------------

export interface RiprapApronInput {
  readonly pipeDiameterFt: number;
  readonly dischargeCfs: number;
  /** Tailwater depth above outfall invert (ft). Defaults to `0.4 * pipeDiameterFt` (low tailwater). */
  readonly tailwaterFt?: number;
}

export interface RiprapApronResult {
  readonly pipeDiameterFt: number;
  readonly dischargeCfs: number;
  readonly tailwaterFt: number;
  readonly tailwaterCondition: "low" | "high";
  readonly apronLengthFt: number;
  readonly upstreamWidthFt: number;
  readonly downstreamWidthFt: number;
  readonly d50Ft: number;
  readonly d50In: number;
  readonly thicknessFt: number;
  readonly riprapClass: "Class I" | "Class II" | "Class III" | "Class IV";
}

/**
 * Sizes an outfall riprap energy-dissipation apron per FHWA HEC-14 / standard
 * DOT riprap apron design criteria (low tailwater `TW < 0.5 Do` vs high
 * tailwater `TW >= 0.5 Do`).
 */
export function sizeRiprapApron(input: RiprapApronInput): RiprapApronResult {
  requirePositive(input.pipeDiameterFt, "pipeDiameterFt");
  requirePositive(input.dischargeCfs, "dischargeCfs");
  const d = input.pipeDiameterFt;
  const q = input.dischargeCfs;
  const rawTw = input.tailwaterFt ?? 0.4 * d;
  requireNonNegative(rawTw, "tailwaterFt");

  const twEffective = Math.max(rawTw, 0.4 * d);
  const tailwaterCondition: "low" | "high" = rawTw < 0.5 * d ? "low" : "high";

  // FHWA HEC-14 Eq. 10.4 median stone diameter d50 (ft), minimum 0.5 ft (6 in.).
  const dischargeParam = q / Math.pow(d, 2.5);
  const d50Computed = 0.02 * ((d * d) / twEffective) * Math.pow(dischargeParam, 4 / 3);
  const d50Ft = Math.max(0.5, d50Computed);
  const d50In = d50Ft * 12;

  const qOverD15 = q / Math.pow(d, 1.5);
  const apronLengthFt =
    tailwaterCondition === "low"
      ? Math.max(3 * d, 1.8 * qOverD15 + 7 * d)
      : Math.max(3 * d, 3.0 * qOverD15 + 7 * d);

  const upstreamWidthFt = 3 * d;
  const downstreamWidthFt =
    tailwaterCondition === "low" ? upstreamWidthFt + apronLengthFt : upstreamWidthFt + 0.4 * apronLengthFt;

  // Riprap layer thickness >= 2.25 * d50 (≈ 1.5 * d100), minimum 1.0 ft.
  const thicknessFt = Math.max(1.0, 2.25 * d50Ft);
  const riprapClass: RiprapApronResult["riprapClass"] =
    d50Ft <= 0.75 ? "Class I" : d50Ft <= 1.25 ? "Class II" : d50Ft <= 1.75 ? "Class III" : "Class IV";

  return {
    pipeDiameterFt: d,
    dischargeCfs: q,
    tailwaterFt: rawTw,
    tailwaterCondition,
    apronLengthFt,
    upstreamWidthFt,
    downstreamWidthFt,
    d50Ft,
    d50In,
    thicknessFt,
    riprapClass,
  };
}

// ---------------------------------------------------------------------------
// 4. Calc Plugin: civil.detention_routing
// ---------------------------------------------------------------------------

const pondBasinSchema = z
  .object({
    kind: z.literal("pond"),
    stages: z
      .array(
        z
          .object({
            stage_ft: z.number().finite(),
            area_ft2: z.number().nonnegative(),
          })
          .strict(),
      )
      .min(2),
    method: z.enum(["conic", "average_end_area"]).optional(),
  })
  .strict();

const chamberBasinSchema = z
  .object({
    kind: z.literal("underground_chambers"),
    invert_ft: z.number().finite(),
    count: z.number().int().positive(),
    diameter_ft: z.number().positive(),
    length_ft: z.number().positive(),
    stone_void_ratio: z.number().min(0).max(1).optional(),
    stone_depth_below_ft: z.number().nonnegative().optional(),
    stone_depth_above_ft: z.number().nonnegative().optional(),
    bed_width_ft: z.number().positive().optional(),
    bed_length_ft: z.number().positive().optional(),
  })
  .strict();

const outletSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("orifice_circular"),
      invert_ft: z.number().finite(),
      diameter_ft: z.number().positive(),
      cd: z.number().positive().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("orifice_rectangular"),
      invert_ft: z.number().finite(),
      width_ft: z.number().positive(),
      height_ft: z.number().positive(),
      cd: z.number().positive().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("weir_rectangular"),
      crest_ft: z.number().finite(),
      length_ft: z.number().positive(),
      cw: z.number().positive().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("weir_vnotch"),
      crest_ft: z.number().finite(),
      angle_deg: z.number().positive().max(150),
      cw: z.number().positive().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("riser_overflow"),
      crest_ft: z.number().finite(),
      diameter_ft: z.number().positive(),
      cw: z.number().positive().optional(),
      cd: z.number().positive().optional(),
    })
    .strict(),
]);

/** A storm that falls over time: the inputs of `civil.design_storm`, or its blocks. */
const detentionStormSchema = z
  .object({
    ...designStormInput.shape,
    duration_min: designStormInput.shape.duration_min.optional(),
    /** Rain by block, from 0 min, all one length. Dry time is a block with no rain. */
    blocks: z.array(z.object({ start_min: z.number(), end_min: z.number(), depth_in: z.number() }).strict()).min(1).optional(),
  })
  .strict()
  .superRefine((storm, ctx) => {
    const { blocks, ...own } = storm;
    const given = Object.values(own).some((v) => v !== undefined);
    if (blocks ? given : own.duration_min === undefined) {
      ctx.addIssue({ code: "custom", message: "give either blocks or duration_min with return_period_yr or depths" });
    } else if (!blocks && (own.return_period_yr === undefined) === (own.depths === undefined)) {
      ctx.addIssue({ code: "custom", message: "give either return_period_yr or depths" });
    }
  });

export const detentionRoutingInput = z
  .object({
    area_acres: z.number().positive(),
    /** All the rain, as a single burst that falls in one time step. Give this or `storm`. */
    rainfall_in: z.number().positive().optional(),
    /** Rain that falls over time. Give this or `rainfall_in`. */
    storm: detentionStormSchema.optional(),
    curve_number: z.number().gt(0).lte(100),
    tc_min: z.number().positive(),
    dt_min: z.number().positive().optional(),
    basin: z.discriminatedUnion("kind", [pondBasinSchema, chamberBasinSchema]),
    outlets: z.array(outletSchema).min(1),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.storm !== undefined && v.rainfall_in !== undefined) ctx.addIssue({ code: "custom", message: "give either storm or rainfall_in, not both" });
    if (v.storm === undefined && v.rainfall_in === undefined) ctx.addIssue({ code: "custom", message: "give storm or rainfall_in" });
  });

export type DetentionRoutingCalcInput = z.output<typeof detentionRoutingInput>;

/** Which rain ran off. Peaks from a single burst and a timed storm aren't comparable. */
export type DetentionRain =
  | { readonly pattern: "single_burst" }
  | { readonly pattern: "timed_storm"; readonly durationMin: number; readonly blockMin: number; readonly blockCount: number };

export interface DetentionRoutingCalcDetail {
  readonly rain: DetentionRain;
  readonly runoff: Tr55RunoffResult;
  readonly hydrograph: HydrographResult;
  readonly routing: DetentionRoutingResult;
}

interface DetentionInflow {
  readonly rain: DetentionRain;
  readonly runoff: Tr55RunoffResult;
  readonly hydrograph: HydrographResult;
  /** Ends the hydrograph step, saying how the rain fell. */
  readonly rainStep: string;
  readonly issues: CalcOutput<DetentionRoutingCalcDetail>["issues"];
  readonly cite: readonly CivilCitation[];
}

function burstInflow(input: DetentionRoutingCalcInput, rainfallIn: number): DetentionInflow {
  const runoff = tr55RunoffDepthIn(rainfallIn, input.curve_number);
  const hydrograph = tr55UnitHydrograph(input.area_acres, runoff.runoffDepthIn, input.tc_min, input.dt_min);
  return {
    rain: { pattern: "single_burst" },
    runoff,
    hydrograph,
    rainStep: ` Single burst: all ${rainfallIn.toFixed(2)} in of rain is taken to fall in one ${Number(hydrograph.dtMin.toFixed(3))}-minute step, however long the real storm is. Give storm to let it fall over time. Don't compare this peak with a timed storm's.`,
    issues: [],
    cite: [TR55_CN_CITATION],
  };
}

function stormInflow(input: DetentionRoutingCalcInput, storm: NonNullable<DetentionRoutingCalcInput["storm"]>): DetentionInflow {
  const { blocks: given, ...own } = storm;
  const built = given ? null : runDesignStorm(designStormInput.parse(own));
  const blocks: readonly StormRainBlock[] = given?.map((b) => ({ startMin: b.start_min, endMin: b.end_min, depthIn: b.depth_in })) ?? built?.detail.blocks ?? [];
  const hydrograph = tr55StormHydrograph(input.area_acres, input.curve_number, input.tc_min, blocks, input.dt_min);
  const runoff = tr55RunoffDepthIn(blocks.reduce((sum, b) => sum + b.depthIn, 0), input.curve_number);
  const blockMin = stormBlockMin(blocks);
  const wettest = Math.max(...blocks.map((b) => b.depthIn));
  const step = Number(hydrograph.dtMin.toFixed(3));
  const longest = 0.25 * (hydrograph.dtMin / 2 + 0.6 * input.tc_min);
  const cite = [TR55_CN_CITATION, STORM_HYDROGRAPH_CITATION];
  return {
    rain: { pattern: "timed_storm", durationMin: blocks.length * blockMin, blockMin, blockCount: blocks.length },
    runoff,
    hydrograph,
    rainStep: ` Timed storm: ${blocks.length} blocks of ${shownMin(blockMin)} min over ${shownMin(blocks.length * blockMin)} min, wettest ${((wettest * 60) / blockMin).toFixed(2)} in/h. Runoff comes from the rain so far, every ${step} min. Don't compare this peak with a single burst's.`,
    issues: [
      ...(built?.issues ?? []),
      ...(hydrograph.dtMin > longest * (1 + 1e-9)
        ? [{ severity: "warning" as const, message: `The ${step}-minute time step is longer than 0.25 of the unit hydrograph's time to peak (${longest.toFixed(2)} min), so the peak can read low. Leave dt_min out, or give a shorter one.`, cite: [STORM_HYDROGRAPH_CITATION] }]
        : []),
    ],
    cite: [...cite, ...(built?.values[0]?.cite ?? [])],
  };
}

function detentionInflow(input: DetentionRoutingCalcInput): DetentionInflow {
  if (input.storm !== undefined && input.rainfall_in !== undefined) throw new RangeError("[civil/detention] give either storm or rainfall_in, not both");
  if (input.storm !== undefined) return stormInflow(input, input.storm);
  if (input.rainfall_in !== undefined) return burstInflow(input, input.rainfall_in);
  throw new RangeError("[civil/detention] give storm or rainfall_in");
}

export function runDetentionRouting(input: DetentionRoutingCalcInput): CalcOutput<DetentionRoutingCalcDetail> {
  const { rain, runoff, hydrograph, rainStep, issues, cite: inflowCite } = detentionInflow(input);
  const rainName = rain.pattern === "timed_storm" ? "timed storm" : "single burst";

  const basin: DetentionBasinSpec =
    input.basin.kind === "pond"
      ? {
          kind: "pond",
          stages: input.basin.stages.map((s) => ({ stageFt: s.stage_ft, areaFt2: s.area_ft2 })),
          ...(input.basin.method !== undefined ? { method: input.basin.method } : {}),
        }
      : {
          kind: "underground_chambers",
          invertFt: input.basin.invert_ft,
          count: input.basin.count,
          diameterFt: input.basin.diameter_ft,
          lengthFt: input.basin.length_ft,
          ...(input.basin.stone_void_ratio !== undefined ? { stoneVoidRatio: input.basin.stone_void_ratio } : {}),
          ...(input.basin.stone_depth_below_ft !== undefined ? { stoneDepthBelowFt: input.basin.stone_depth_below_ft } : {}),
          ...(input.basin.stone_depth_above_ft !== undefined ? { stoneDepthAboveFt: input.basin.stone_depth_above_ft } : {}),
          ...(input.basin.bed_width_ft !== undefined ? { bedWidthFt: input.basin.bed_width_ft } : {}),
          ...(input.basin.bed_length_ft !== undefined ? { bedLengthFt: input.basin.bed_length_ft } : {}),
        };

  const outlets: OutletStructureSpec[] = input.outlets.map((o): OutletStructureSpec => {
    if (o.kind === "orifice_circular") {
      return { kind: "orifice_circular", invertFt: o.invert_ft, diameterFt: o.diameter_ft, ...(o.cd !== undefined ? { cd: o.cd } : {}) };
    }
    if (o.kind === "orifice_rectangular") {
      return {
        kind: "orifice_rectangular",
        invertFt: o.invert_ft,
        widthFt: o.width_ft,
        heightFt: o.height_ft,
        ...(o.cd !== undefined ? { cd: o.cd } : {}),
      };
    }
    if (o.kind === "weir_rectangular") {
      return { kind: "weir_rectangular", crestFt: o.crest_ft, lengthFt: o.length_ft, ...(o.cw !== undefined ? { cw: o.cw } : {}) };
    }
    if (o.kind === "weir_vnotch") {
      return { kind: "weir_vnotch", crestFt: o.crest_ft, angleDeg: o.angle_deg, ...(o.cw !== undefined ? { cw: o.cw } : {}) };
    }
    return {
      kind: "riser_overflow",
      crestFt: o.crest_ft,
      diameterFt: o.diameter_ft,
      ...(o.cw !== undefined ? { cw: o.cw } : {}),
      ...(o.cd !== undefined ? { cd: o.cd } : {}),
    };
  });

  const routing = routeDetentionBasin({ inflow: hydrograph.points, dtMin: hydrograph.dtMin, basin, outlets });

  // An unsupported routing step throws before any calculated results are presented.
  return {
    values: [
      { key: "runoff_depth_in", label: "TR-55 runoff depth", value: runoff.runoffDepthIn, unit: "in", cite: [TR55_CN_CITATION] },
      { key: "peak_inflow_cfs", label: `Peak inflow, ${rainName}`, value: routing.peakInflowCfs, unit: "cfs", cite: inflowCite },
      { key: "peak_outflow_cfs", label: `Peak routed outflow, ${rainName}`, value: routing.peakOutflowCfs, unit: "cfs", cite: [MODIFIED_PULS_CITATION] },
      { key: "attenuation_pct", label: "Peak attenuation", value: routing.attenuationPct, unit: "%", cite: [MODIFIED_PULS_CITATION] },
      { key: "peak_stage_ft", label: "Peak water surface stage", value: routing.peakStageFt, unit: "ft", cite: [MODIFIED_PULS_CITATION] },
      { key: "max_storage_ft3", label: "Maximum active storage", value: routing.maxStorageFt3, unit: "ft3", cite: [MODIFIED_PULS_CITATION] },
      { key: "max_storage_ac_ft", label: "Maximum active storage", value: routing.maxStorageAcFt, unit: "ac_ft", cite: [MODIFIED_PULS_CITATION] },
      { key: "volume_balance_residual_ft3", label: "Signed volume balance residual", value: routing.volumeBalanceResidualFt3, unit: "ft3", cite: [MODIFIED_PULS_CITATION] },
    ],
    steps: [
      {
        label: "TR-55 runoff depth",
        detail: `P = ${runoff.rainfallIn.toFixed(2)} in, CN = ${runoff.curveNumber} -> S = ${runoff.retentionSIn.toFixed(2)} in, Ia = ${runoff.initialAbstractionIn.toFixed(2)} in, Q = ${runoff.runoffDepthIn.toFixed(3)} in.`,
        cite: [TR55_CN_CITATION],
      },
      {
        label: "SCS inflow hydrograph",
        detail: `Area ${input.area_acres.toFixed(2)} ac, Tc = ${input.tc_min.toFixed(1)} min -> peak inflow ${hydrograph.peakCfs.toFixed(2)} cfs at ${rain.pattern === "timed_storm" ? "" : "Tp = "}${hydrograph.timeToPeakMin.toFixed(1)} min, volume ${hydrograph.volumeFt3.toFixed(0)} ft³ (${hydrograph.volumeAcFt.toFixed(4)} ac-ft).${rainStep}`,
        cite: inflowCite,
      },
      {
        label: "Modified Puls routing",
        detail: `Peak outflow ${routing.peakOutflowCfs.toFixed(2)} cfs (${routing.attenuationPct.toFixed(1)}% attenuation), peak stage ${routing.peakStageFt.toFixed(2)} ft, max storage ${routing.maxStorageFt3.toFixed(0)} ft³, initial storage ${routing.initialStorageFt3.toFixed(2)} ft³, signed balance residual ${routing.volumeBalanceResidualFt3.toFixed(6)} ft³, mass balance error ${routing.volumeBalanceErrorPct.toFixed(2)}% of initial storage plus inflow.`,
        cite: [MODIFIED_PULS_CITATION],
      },
    ],
    issues,
    detail: { rain, runoff, hydrograph, routing },
  };
}

export const DETENTION_ROUTING_EXAMPLE: z.input<typeof detentionRoutingInput> = {
  area_acres: 2.5,
  rainfall_in: 4.5,
  curve_number: 86,
  tc_min: 15,
  basin: {
    kind: "pond",
    stages: [
      { stage_ft: 90, area_ft2: 4000 },
      { stage_ft: 92, area_ft2: 6500 },
      { stage_ft: 94, area_ft2: 9500 },
      { stage_ft: 96, area_ft2: 13000 },
    ],
  },
  outlets: [
    { kind: "orifice_circular", invert_ft: 90, diameter_ft: 0.75 },
    { kind: "weir_rectangular", crest_ft: 94.5, length_ft: 6.0 },
  ],
};

export const DETENTION_ROUTING_CALC = defineCalc({
  id: DETENTION_ROUTING_CALC_ID,
  version: DETENTION_ROUTING_VERSION,
  domain: "civil",
  title: "TR-55 runoff and Modified Puls detention routing",
  summary:
    "Computes USDA NRCS TR-55 Curve Number runoff depth, SCS dimensionless unit hydrograph, and Modified Puls stage-storage-discharge detention routing for open ponds or underground chamber vaults. Give `storm` to let the rain fall over time, from a design storm's inputs or its blocks; `rainfall_in` is a single burst, whose peak reads far higher. Routing outside the modeled storage-indication range is refused; no overflow or emptying path is invented.",
  codeFamily: null,
  needsModel: false,
  input: detentionRoutingInput,
  example: DETENTION_ROUTING_EXAMPLE,
  references: DETENTION_ROUTING_REFERENCES,
  run: (input) => runDetentionRouting(input),
});

// ---------------------------------------------------------------------------
// 5. EPA SWMM 5 Adapter Contract & .inp File Generator
// ---------------------------------------------------------------------------

export interface SwmmInpOptions {
  readonly title?: string;
  /** Design storm duration (hours), a multiple of the rain step. Default 2. */
  readonly stormDurationHr?: number;
  /** Rain step (whole minutes). Default 5. */
  readonly rainStepMin?: number;
  /**
   * Published rainfall depths for the design return period, such as NOAA
   * Atlas 14 at the site. Defaults to the table the hydraulics were solved
   * with. Required when they were solved with one constant intensity.
   */
  readonly rainfallDepths?: readonly RainfallDepth[];
  /** Optional hydraulic routing model. Default `"DYNWAVE"`. */
  readonly flowRouting?: "STEADY" | "KINWAVE" | "DYNWAVE";
  /** Optional fixed outfall boundary stage (ft). When omitted, uses `"FREE"`. */
  readonly outfallStageFt?: number;
}

/** Simulated time after the rain stops, so the network can drain. */
const SWMM_DRAIN_MIN = 120;

function clock(totalMin: number): string {
  return `${String(Math.floor(totalMin / 60)).padStart(2, "0")}:${String(totalMin % 60).padStart(2, "0")}`;
}

function swmmRainfallDepths(hydraulics: StormHydraulicsResult, options: SwmmInpOptions): readonly RainfallDepth[] {
  if (options.rainfallDepths) return options.rainfallDepths;
  if (hydraulics.rainfallDepths) return hydraulics.rainfallDepths;
  if (hydraulics.idfCurves) return rainfallDepthsFromIdf(hydraulics.idfCurves, hydraulics.returnPeriodYr);
  throw new RangeError(
    "[civil/detention] this storm network was solved with one constant intensity, which doesn't say how much rain falls over a whole storm. Solve it with useIdf: true, or give rainfallDepths",
  );
}

/** The longest name this file gives an object. */
const SWMM_NAME_LENGTH = 31;

/**
 * One name for each id. An id that already fits keeps its name. SWMM ignores case in names, starts a comment at a
 * semicolon, and reads quotes and brackets as its own marks. A control character can end a name early for a reader
 * written in C, so "I1", a zero byte and "Z" would be read as I1. All of those become "_" first, and then ids that come
 * out alike get a number on the end.
 */
function swmmNames(ids: Iterable<string>): (id: string) => string {
  const plain = (id: string): string => id.replace(/[\s;"[\]\p{C}]+/gu, "_") || "_";
  // Never half of a character that takes two units.
  const cut = (name: string, length: number): string => name.slice(0, length).replace(/[\uD800-\uDBFF]$/, "");
  const names = new Map<string, string>();
  const taken = new Set<string>();
  const give = (id: string, name: string): boolean => {
    if (taken.has(name.toLowerCase())) return false;
    taken.add(name.toLowerCase());
    names.set(id, name);
    return true;
  };
  const all = [...new Set(ids)];
  // Ids that fit as they are go first, so another id's shortened name can't take theirs.
  for (const id of all) if (plain(id) === id && id.length <= SWMM_NAME_LENGTH) give(id, id);
  // Long model ids often share a prefix. Resume at its first unused suffix
  // instead of retrying every earlier name for every object on the site.
  const nextSuffix = new Map<string, number>();
  for (const id of all) {
    if (names.has(id)) continue;
    const base = cut(plain(id), SWMM_NAME_LENGTH);
    if (give(id, base)) continue;
    const prefix = cut(base, SWMM_NAME_LENGTH - 2).toLowerCase();
    for (let n = nextSuffix.get(prefix) ?? 2; ; n += 1) {
      const end = `~${n}`;
      if (give(id, cut(base, SWMM_NAME_LENGTH - end.length) + end)) {
        nextSuffix.set(prefix, n + 1);
        break;
      }
    }
  }
  return (id) => {
    const name = names.get(id);
    if (name === undefined) throw new RangeError(`[civil/detention] "${id}" isn't in the storm network, so the SWMM file has no name for it`);
    return name;
  };
}

/**
 * The most bytes one name or id from the model takes in a comment. SWMM reads 1,024 bytes at a time, so the end of a
 * longer comment would be read as a line of its own. The longest comment here holds three of these.
 */
const SWMM_TEXT_BYTES = 240;

/**
 * The model's own words for a comment or the title: on one line, control characters written out as \u0000, and a long
 * one shortened in the middle, since long ids often differ only at one end.
 */
function swmmText(text: string): string {
  const shown = text.replace(/\s+/g, " ").replace(/\p{C}/gu, (c) => `\\u${(c.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`);
  const bytes = (part: string): number => new TextEncoder().encode(part).length;
  if (bytes(shown) <= SWMM_TEXT_BYTES) return shown;
  const half = (SWMM_TEXT_BYTES - 4) / 2;
  const upTo = (chars: readonly string[]): string[] => {
    let left = half;
    const end = chars.findIndex((c) => (left -= bytes(c)) < 0);
    return chars.slice(0, end < 0 ? chars.length : end);
  };
  const all = [...shown];
  const first = upTo(all);
  const last = upTo(all.reverse()).reverse();
  return `${first.join("")}...${last.join("")}`;
}

/**
 * Generates a valid EPA SWMM 5 `.inp` text representation from a solved
 * `StormHydraulicsResult`, emitting `[TITLE]`, `[OPTIONS]`, `[RAINGAGES]`,
 * `[SUBCATCHMENTS]`, `[SUBAREAS]`, `[INFILTRATION]`, `[JUNCTIONS]`,
 * `[OUTFALLS]`, `[CONDUITS]`, `[XSECTIONS]`, `[TIMESERIES]`, `[REPORT]`,
 * and `[COORDINATES]`.
 *
 * The rain is an alternating-block storm that totals the published depth for
 * its duration. Its peak block is the published intensity for one rain step.
 */
export function buildSwmmInp(hydraulics: StormHydraulicsResult, options: SwmmInpOptions = {}): string {
  const title = options.title ?? `MutinyBIM Civil Storm Network (${hydraulics.returnPeriodYr}-YR)`;
  const flowRouting = options.flowRouting ?? "DYNWAVE";
  const storm = alternatingBlockStorm({
    depths: swmmRainfallDepths(hydraulics, options),
    durationMin: Math.round((options.stormDurationHr ?? 2) * 60),
    ...(options.rainStepMin !== undefined ? { stepMin: options.rainStepMin } : {}),
  });
  const endMin = storm.durationMin + SWMM_DRAIN_MIN;
  const endDate = new Date(Date.UTC(2026, 0, 1 + Math.floor(endMin / 1440)));
  const endDateText = `${String(endDate.getUTCMonth() + 1).padStart(2, "0")}/${String(endDate.getUTCDate()).padStart(2, "0")}/${endDate.getUTCFullYear()}`;
  const site = hydraulics.network.site;
  const structById = new Map(site.structures.map((s) => [s.id, s]));
  const pipeById = new Map(hydraulics.pipeCapacity.map((p) => [p.pipeId, p]));
  const nodes = new Set(hydraulics.structures.map((s) => s.id));
  const drained = site.catchments.flatMap((c) => (c.drainsTo && nodes.has(c.drainsTo) ? [{ ...c, drainsTo: c.drainsTo }] : []));
  const catchmentIds = drained.map((c) => c.id);
  const nodeIds = [...nodes, ...site.structures.map((s) => s.id), ...hydraulics.pipeCapacity.flatMap((p) => [p.from, p.to])];
  const linkIds = hydraulics.pipeCapacity.map((p) => p.pipeId);
  // A catchment can drain to a node or to another catchment, and SWMM refuses an outlet that names one of each. So
  // those two share one set of names. Links have their own.
  const siteName = swmmNames([...nodeIds, ...catchmentIds]);
  const linkName = swmmNames(linkIds);

  const lines: string[] = [];
  lines.push("[TITLE]");
  lines.push(`;;Project Title/Notes`);
  // A line that starts with "[" would open a section.
  lines.push(swmmText(title).replace(/^\s*\[/, "("));
  lines.push(`Design storm: ${to(storm.totalDepth, "in").toFixed(3)} in of rain in ${storm.durationMin} min, alternating ${storm.stepMin}-min blocks`);
  for (const [word, ids, nameOf] of [["Subcatchment", catchmentIds, siteName], ["Node", nodeIds, siteName], ["Link", linkIds, linkName]] as const) {
    for (const id of new Set(ids)) if (nameOf(id) !== id) lines.push(`;;${word} ${nameOf(id)} is ${swmmText(id)} in the model`);
  }
  lines.push("");

  lines.push("[OPTIONS]");
  lines.push(";;Option             Value");
  lines.push("FLOW_UNITS           CFS");
  lines.push("INFILTRATION         CURVE_NUMBER");
  lines.push(`FLOW_ROUTING         ${flowRouting}`);
  lines.push("LINK_OFFSETS         DEPTH");
  lines.push("MIN_SLOPE            0");
  lines.push("ALLOW_PONDING        NO");
  lines.push("START_DATE           01/01/2026");
  lines.push("START_TIME           00:00:00");
  lines.push("REPORT_START_DATE    01/01/2026");
  lines.push("REPORT_START_TIME    00:00:00");
  lines.push(`END_DATE             ${endDateText}`);
  lines.push(`END_TIME             ${clock(endMin % 1440)}:00`);
  lines.push("REPORT_STEP          00:05:00");
  lines.push("WET_STEP             00:05:00");
  lines.push("DRY_STEP             01:00:00");
  lines.push("ROUTING_STEP         0:00:15");
  lines.push("");

  lines.push("[RAINGAGES]");
  lines.push(";;Name           Format    Interval SCF      Source");
  lines.push(`RG1              INTENSITY ${clock(storm.stepMin).padEnd(8)} 1.0      TIMESERIES DESIGN_STORM`);
  lines.push("");

  lines.push("[SUBCATCHMENTS]");
  lines.push(";;Name           Rain Gage        Outlet           Area     %Imperv  Width    %Slope   CurbLen");
  for (const c of site.catchments) {
    if (c.drainsTo && nodes.has(c.drainsTo)) continue;
    const why = c.drainsTo ? `drains to ${swmmText(c.drainsTo)}, which isn't a storm structure in this model` : "has no outlet";
    lines.push(`;;Left out: ${swmmText(c.name)} (${swmmText(c.id)}) ${why}, so its runoff isn't in this file`);
  }
  for (const c of drained) {
    const areaAc = to(c.area, "acre");
    const cVal = c.c ?? 0.5;
    // Approximate % imperviousness from rational C in [0.15, 0.95].
    const pctImperv = Math.max(0, Math.min(100, ((cVal - 0.15) / 0.8) * 100));
    // Characteristic overland width ~ sqrt(area_ft2).
    const widthFt = Math.max(25, Math.sqrt(Math.max(1, areaAc * FT2_PER_ACRE)));
    lines.push(
      `${siteName(c.id).padEnd(16)} RG1              ${siteName(c.drainsTo).padEnd(16)} ${areaAc.toFixed(4).padEnd(8)} ${pctImperv.toFixed(1).padEnd(8)} ${widthFt.toFixed(1).padEnd(8)} 1.5      0`,
    );
  }
  lines.push("");

  lines.push("[SUBAREAS]");
  lines.push(";;Subcatchment   N-Imperv   N-Perv     S-Imperv   S-Perv     PctZero    RouteTo");
  for (const c of drained) {
    lines.push(`${siteName(c.id).padEnd(16)} 0.015      0.24       0.05       0.15       25         OUTLET`);
  }
  lines.push("");

  lines.push("[INFILTRATION]");
  lines.push(";;Subcatchment   CurveNum   HydCon     DryTime");
  for (const c of drained) {
    const cn = Math.round(65 + (c.c ?? 0.5) * 30);
    lines.push(`${siteName(c.id).padEnd(16)} ${String(cn).padEnd(10)} 0.5        7`);
  }
  lines.push("");

  lines.push("[JUNCTIONS]");
  lines.push(";;Name           Elevation  MaxDepth   InitDepth  SurDepth   Aponded");
  for (const s of hydraulics.structures) {
    if (s.classId === CIVIL_CLASS.outfall) continue;
    const inv = s.invertFt ?? 0;
    const maxDepth = s.rimFt !== null ? Math.max(1, s.rimFt - inv) : 6.0;
    lines.push(`${siteName(s.id).padEnd(16)} ${inv.toFixed(3).padEnd(10)} ${maxDepth.toFixed(3).padEnd(10)} 0          0          0`);
  }
  lines.push("");

  lines.push("[OUTFALLS]");
  lines.push(";;Name           Elevation  Type       Stage Data       Gated");
  for (const s of hydraulics.structures) {
    if (s.classId !== CIVIL_CLASS.outfall) continue;
    const inv = s.invertFt ?? 0;
    const boundary =
      options.outfallStageFt !== undefined ? `FIXED      ${options.outfallStageFt.toFixed(3).padEnd(16)}` : `FREE                        `;
    lines.push(`${siteName(s.id).padEnd(16)} ${inv.toFixed(3).padEnd(10)} ${boundary} NO`);
  }
  lines.push("");

  lines.push("[CONDUITS]");
  lines.push(";;Name           From Node        To Node          Length     Roughness  InOffset   OutOffset  InitFlow   MaxFlow");
  for (const p of hydraulics.pipeCapacity) {
    const fromInv = structById.get(p.from)?.invert;
    const toInv = structById.get(p.to)?.invert;
    const fromNodeInvFt = fromInv ? to(fromInv, "ft") : p.invUpperFt;
    const toNodeInvFt = toInv ? to(toInv, "ft") : p.invLowerFt;
    const inOff = Math.max(0, p.invUpperFt - fromNodeInvFt);
    const outOff = Math.max(0, p.invLowerFt - toNodeInvFt);
    lines.push(
      `${linkName(p.pipeId).padEnd(16)} ${siteName(p.from).padEnd(16)} ${siteName(p.to).padEnd(16)} ${p.lengthFt.toFixed(2).padEnd(10)} ${p.manningN.toFixed(4).padEnd(10)} ${inOff.toFixed(3).padEnd(10)} ${outOff.toFixed(3).padEnd(10)} 0          0`,
    );
  }
  lines.push("");

  lines.push("[XSECTIONS]");
  lines.push(";;Link           Shape        Geom1            Geom2      Geom3      Geom4      Barrels");
  for (const p of hydraulics.pipeCapacity) {
    const diamFt = (pipeById.get(p.pipeId)?.diamIn ?? p.diamIn) / 12;
    lines.push(`${linkName(p.pipeId).padEnd(16)} CIRCULAR     ${diamFt.toFixed(4).padEnd(16)} 0          0          0          1`);
  }
  lines.push("");

  lines.push("[TIMESERIES]");
  lines.push(";;Name           Date       Time       Value");
  for (const block of storm.blocks) {
    lines.push(`DESIGN_STORM                ${clock(block.startMin)}      ${to(block.intensity, "in/h").toFixed(4)}`);
  }
  lines.push(`DESIGN_STORM                ${clock(storm.durationMin)}      0.0000`);
  lines.push("");

  lines.push("[REPORT]");
  lines.push("SUBCATCHMENTS ALL");
  lines.push("NODES ALL");
  lines.push("LINKS ALL");
  lines.push("");

  lines.push("[COORDINATES]");
  lines.push(";;Node           X-Coord            Y-Coord");
  for (const s of site.structures) {
    const xFt = s.position.x / 304.8;
    const yFt = s.position.y / 304.8;
    lines.push(`${siteName(s.id).padEnd(16)} ${xFt.toFixed(2).padEnd(18)} ${yFt.toFixed(2)}`);
  }
  lines.push("");

  return lines.join("\n");
}

export interface SwmmAnalysisRunRequest {
  readonly runId: string;
  readonly modelId: string;
  readonly returnPeriodYr: number;
  readonly inpText: string;
  readonly timeoutMs?: number;
}

export interface SwmmNodeResult {
  readonly nodeId: string;
  readonly maxDepthFt: number;
  readonly maxHglFt: number;
  readonly floodingHours: number;
  readonly totalFloodVolAcFt: number;
}

export interface SwmmLinkResult {
  readonly linkId: string;
  readonly maxFlowCfs: number;
  readonly maxVelocityFps: number;
  readonly maxFullDepthRatio: number;
}

export interface SwmmAnalysisRunResult {
  readonly runId: string;
  readonly engine: "epa-swmm-5";
  readonly status: "completed" | "failed";
  readonly durationMs: number;
  readonly nodes: readonly SwmmNodeResult[];
  readonly links: readonly SwmmLinkResult[];
  readonly summaryReport?: string;
  readonly error?: string;
}

/**
 * Typed async runner contract for external EPA SWMM 5 execution (e.g., WASM or
 * sandbox worker), structured to align with future `AnalysisRun` persistence.
 */
export interface SwmmAnalysisRunner {
  readonly id: string;
  readonly engine: "epa-swmm-5";
  execute(request: SwmmAnalysisRunRequest): Promise<SwmmAnalysisRunResult>;
}

export interface SwmmAnalysisSpec {
  readonly id: "civil.swmm_dynamic_wave";
  readonly label: string;
  readonly engine: "epa-swmm-5";
  readonly inputFormat: "swmm5-inp";
  readonly supportedRoutings: readonly ("STEADY" | "KINWAVE" | "DYNWAVE")[];
  readonly citation: CivilCitation;
  readonly buildInp: typeof buildSwmmInp;
}

export const SWMM_ANALYSIS_SPEC: SwmmAnalysisSpec = {
  id: "civil.swmm_dynamic_wave",
  label: "EPA SWMM 5 Dynamic Wave Storm Simulation",
  engine: "epa-swmm-5",
  inputFormat: "swmm5-inp",
  supportedRoutings: ["STEADY", "KINWAVE", "DYNWAVE"],
  citation: SWMM_ADAPTER_CITATION,
  buildInp: buildSwmmInp,
};
