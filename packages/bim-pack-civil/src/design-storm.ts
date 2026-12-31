import { defineCalc, lookupTable1D, type CalcOutput, type LookupPoint, type Table2DColumn } from "@permitzip/bim-pack/runtime";
import { fromCanonical, qty, to, type Quantity } from "@permitzip/bim-units";
import { z } from "zod";
import type { CivilCitation } from "./citations";
import { DEFAULT_IDF_CURVES, IDF_CURVES_CITATION, lookupIdfIntensity, returnPeriodIssue } from "./hydrology";

/**
 * Design storms built from rainfall depth by duration.
 *
 * An intensity-duration table gives the average intensity of each duration's
 * own storm, so a depth is that intensity times that duration. The peak
 * intensity lasts only as long as its own short duration. Holding or tapering
 * it over a whole storm rains several times the published depth.
 *
 * Alternating blocks: with D(t) the published depth for duration t, block k is
 * D(k·Δt) − D((k−1)·Δt). The first block is the peak, and the rest go right
 * and left of it in turn. The k blocks around the peak then add up to D(k·Δt),
 * so one storm holds the published depth of every shorter duration.
 */

export const ALTERNATING_BLOCK_CITATION: CivilCitation = {
  source: "method",
  code: "TxDOT Hydraulic Design Manual",
  edition: null,
  clause: "Chapter 4, Section 13, Balanced Storm Hyetograph Development Procedure",
  detail: "Cumulative depths at each time step from depth-duration-frequency values, log-log between tabulated durations; the differences are arranged right and left of a central peak",
  text: "Balanced (alternating block) design storm, TxDOT Hydraulic Design Manual Ch. 4 §13",
};

/** Default block length (minutes), the shortest duration NOAA Atlas 14 and the pack's table give. */
export const DEFAULT_STORM_STEP_MIN = 5;

/** Most blocks one storm can have: ten days in 5-minute steps. */
export const MAX_STORM_BLOCKS = 2880;

/** Total rain that falls in the worst `durationMin` for one return period. */
export interface RainfallDepth {
  readonly durationMin: number;
  readonly depth: Quantity<"length">;
}

export interface DesignStormBlock {
  readonly startMin: number;
  readonly endMin: number;
  readonly depth: Quantity<"length">;
  /** Average intensity over the block. */
  readonly intensity: Quantity<"rainfall_intensity">;
}

export interface DesignStorm {
  readonly durationMin: number;
  readonly stepMin: number;
  readonly totalDepth: Quantity<"length">;
  readonly peakIntensity: Quantity<"rainfall_intensity">;
  readonly blocks: readonly DesignStormBlock[];
}

export interface DesignStormSpec {
  /** Published depths for one return period, in any order. */
  readonly depths: readonly RainfallDepth[];
  readonly durationMin: number;
  /** Block length in whole minutes. Default 5. */
  readonly stepMin?: number;
}

function fail(message: string): never {
  throw new RangeError(`[civil/design-storm] ${message}`);
}

/**
 * Rainfall depths for one return period from an intensity-duration table
 * (in/h by minutes). Refuses a return period the table doesn't cover, since
 * the nearest curve's depth isn't that storm's depth.
 */
export function rainfallDepthsFromIdf(curves: readonly Table2DColumn[], returnPeriodYr: number): readonly RainfallDepth[] {
  const first = curves[0] ?? fail("the rainfall table has no curves");
  const uncovered = returnPeriodIssue(curves, returnPeriodYr);
  if (uncovered) fail(`${uncovered}. Give rainfall depths for that return period`);
  // Only durations every curve tabulates are published for an in-between return period.
  const own = curves.find((c) => c.key === returnPeriodYr);
  const durations = (own ?? first).points
    .map((p) => p.x)
    .filter((x) => own !== undefined || curves.every((c) => c.points.some((p) => p.x === x)));
  return durations.map((durationMin) => ({
    durationMin,
    depth: qty("length", (lookupIdfIntensity(own ? [own] : curves, returnPeriodYr, durationMin).intensityInPerHr * durationMin) / 60, "in"),
  }));
}

/**
 * Each depth's own average intensity, in/h by minutes, sorted. Refuses rain that gets harder with duration. Read
 * log-log, what lies between two that pass doesn't either, so no time in between needs its own check.
 */
function intensitiesOf(depths: readonly RainfallDepth[]): readonly LookupPoint[] {
  const known = depths
    .map((d) => ({ x: d.durationMin, y: (to(d.depth, "in") * 60) / d.durationMin }))
    .sort((a, b) => a.x - b.x);
  known.forEach((p, i) => {
    if (!(Number.isFinite(p.y) && p.y > 0)) fail(`the rainfall for ${p.x} minutes gives no usable intensity. Check its depth and its duration`);
    const prev = known[i - 1];
    if (prev && p.y > prev.y * (1 + 1e-9)) {
      fail(
        `the ${p.x}-minute depth is ${p.y.toFixed(2)} in/h, harder rain than the ${prev.y.toFixed(2)} in/h of the ${prev.x}-minute depth. ` +
          "Average intensity can't rise with duration, so check both depths",
      );
    }
  });
  return known;
}

/** ln(depth) by ln(duration), sorted, after refusing depths no storm could have. */
function logDepthCurve(depths: readonly RainfallDepth[]): readonly LookupPoint[] {
  if (depths.length === 0) fail("give the rainfall depth for at least one duration");
  const sorted = [...depths].sort((a, b) => a.durationMin - b.durationMin);
  sorted.forEach((d, i) => {
    if (!(Number.isFinite(d.durationMin) && d.durationMin > 0)) fail(`a rainfall duration must be more than zero minutes, not ${d.durationMin}`);
    if (!(Number.isFinite(d.depth) && d.depth > 0)) fail(`the rainfall depth for ${d.durationMin} minutes must be more than zero`);
    const prev = sorted[i - 1];
    if (!prev) return;
    if (d.durationMin === prev.durationMin) fail(`there are two rainfall depths for ${d.durationMin} minutes`);
    if (d.depth < prev.depth) {
      fail(
        `the ${d.durationMin}-minute depth (${to(d.depth, "in").toFixed(3)} in) is less than the ${prev.durationMin}-minute depth (${to(prev.depth, "in").toFixed(3)} in). ` +
          "Give depths, not intensities, all for one return period",
      );
    }
  });
  return sorted.map((d) => ({ x: Math.log(d.durationMin), y: Math.log(d.depth) }));
}

/** Average intensity of the worst `durationMin`, in in/h. Null outside the durations given. */
export type SiteRainfall = (durationMin: number) => number | null;

/**
 * Intensity by duration from the site's own rainfall depths for one return
 * period. The depth is read between two durations, log-log as in
 * {@link alternatingBlockStorm}, and divided by the time. Reading intensity on a
 * straight line instead gives more rain in 45 minutes than fell in the hour.
 */
export function siteRainfall(depths: readonly RainfallDepth[]): SiteRainfall {
  const curve = logDepthCurve(depths);
  const known = intensitiesOf(depths);
  return (durationMin) => {
    const own = known.find((p) => p.x === durationMin);
    if (own) return own.y;
    const hit = lookupTable1D(curve, Math.log(durationMin), { outOfRange: "null" });
    return hit ? (to(fromCanonical("length", Math.exp(hit.value)), "in") * 60) / durationMin : null;
  };
}

/** How far over its own depth a window may go: about the rounding in a published table, which kinks its curve a little. */
const WINDOW_SLACK = 0.005;

/**
 * What each longer duration adds, laid around the hardest block: after it, then before it, by turns. Where a longer
 * duration adds more than the one before it did, turns alone would put more rain in some window than its own duration
 * has. That block goes on the other side, or, when neither side will do, every block follows the hardest one. That
 * always holds, as average intensity never rises with duration.
 */
function blocksInOrder(totals: readonly number[]): number[] {
  const added = totals.map((total, i) => Math.max(0, total - (totals[i - 1] ?? 0)));
  /** Whether no window that starts with `next` and runs on into `rest` has more rain than its duration, but for `WINDOW_SLACK`. */
  const holds = (next: number, rest: (i: number) => number, count: number): boolean => {
    let sum = next;
    for (let i = 0; i <= count; i++) {
      if (sum > (totals[i] ?? 0) * (1 + WINDOW_SLACK)) return false;
      if (i < count) sum += rest(i);
    }
    return true;
  };
  const early: number[] = [], late: number[] = [];
  for (const [k, next] of added.entries()) {
    // Outward in: `early` holds the blocks before the hardest one, the nearest first, and `late` starts with the hardest.
    const fromEnd = (i: number) => (i < late.length ? late[late.length - 1 - i] : early[i - late.length]) ?? 0;
    const fromStart = (i: number) => (i < early.length ? early[early.length - 1 - i] : late[i - early.length]) ?? 0;
    const fits = (end: boolean) => k === 0 || holds(next, end ? fromEnd : fromStart, k);
    // The shorter side next, so the storm comes back to the middle after a block that had to change sides.
    const after = late.length - 1 <= early.length;
    const end = fits(after) ? after : !after;
    if (!fits(end)) return added;
    (end ? late : early).push(next);
  }
  return [...early.reverse(), ...late];
}

/** Most rain in any `span` blocks, whole or not, with each block's rain falling evenly. Such a window starts or ends where a block does. */
function wettestWindow(slots: readonly number[], span: number): number {
  const whole = Math.floor(span), part = span - whole;
  let sum = 0, most = 0;
  for (let end = 0; end <= slots.length; end++) {
    // `sum` is the `whole` blocks before `end`. The rest of the window is in the block on either side of them.
    if (end >= whole) most = Math.max(most, sum + part * Math.max(slots[end] ?? 0, slots[end - whole - 1] ?? 0));
    sum += (slots[end] ?? 0) - (slots[end - whole] ?? 0);
  }
  return most;
}

/** Alternating-block design storm whose blocks around the peak add up to the published depth for each duration. */
export function alternatingBlockStorm(spec: DesignStormSpec): DesignStorm {
  const { durationMin } = spec;
  const stepMin = spec.stepMin ?? DEFAULT_STORM_STEP_MIN;
  if (!Number.isInteger(stepMin) || stepMin < 1) fail(`the time step must be a whole number of minutes, not ${stepMin}`);
  const count = durationMin / stepMin;
  if (!Number.isInteger(count) || count < 1) fail(`a ${durationMin}-minute storm can't be cut into ${stepMin}-minute steps. Give a duration that is a multiple of the step`);
  if (count > MAX_STORM_BLOCKS) fail(`a ${durationMin}-minute storm in ${stepMin}-minute steps has more than ${MAX_STORM_BLOCKS} blocks. Use a longer step`);

  const curve = logDepthCurve(spec.depths);
  intensitiesOf(spec.depths);
  const known = spec.depths.map((d) => d.durationMin);
  if (stepMin < Math.min(...known)) fail(`the shortest rainfall duration is ${Math.min(...known)} minutes, so a ${stepMin}-minute step has no published depth. Use a longer step or add shorter durations`);
  if (durationMin > Math.max(...known)) fail(`the longest rainfall duration is ${Math.max(...known)} minutes, so a ${durationMin}-minute storm has no published depth. Shorten the storm or add longer durations`);

  const depthAt = (minutes: number): number => {
    const hit = lookupTable1D(curve, Math.log(minutes), { outOfRange: "null" });
    return hit ? Math.exp(hit.value) : fail(`no rainfall depth for ${minutes} minutes`);
  };

  const totals = Array.from({ length: count }, (_, i) => depthAt((i + 1) * stepMin));
  const slots = blocksInOrder(totals);
  // A duration between two steps never set a block, so the storm can hold more rain in that time than its own depth.
  for (const d of spec.depths) {
    if (d.durationMin >= durationMin || d.durationMin % stepMin === 0) continue;
    const most = wettestWindow(slots, d.durationMin / stepMin);
    if (most > d.depth * (1 + WINDOW_SLACK)) {
      fail(
        `a storm in ${stepMin}-minute steps puts ${to(fromCanonical("length", most), "in").toFixed(3)} in of rain in its wettest ${d.durationMin} minutes, more than the ${to(d.depth, "in").toFixed(3)} in given for ${d.durationMin} minutes. ` +
          `Use a step that divides ${d.durationMin} minutes, or check that depth`,
      );
    }
  }
  const before = totals[count - 1] ?? 0;
  const blocks = slots.map((depth, i): DesignStormBlock => ({
    startMin: i * stepMin,
    endMin: (i + 1) * stepMin,
    depth: fromCanonical("length", depth),
    intensity: fromCanonical("rainfall_intensity", depth / (stepMin * 60)),
  }));
  return {
    durationMin,
    stepMin,
    totalDepth: fromCanonical("length", before),
    peakIntensity: fromCanonical("rainfall_intensity", depthAt(stepMin) / (stepMin * 60)),
    blocks,
  };
}

/** Most rain in any run of blocks lasting `windowMin`, a multiple of the storm's step. */
export function wettestDepth(storm: DesignStorm, windowMin: number): Quantity<"length"> {
  const span = windowMin / storm.stepMin;
  if (!Number.isInteger(span) || span < 1 || span > storm.blocks.length) {
    fail(`a ${windowMin}-minute window must be a multiple of ${storm.stepMin} minutes, up to the storm's ${storm.durationMin}`);
  }
  let sum = 0;
  let most = 0;
  storm.blocks.forEach((b, i) => {
    sum += b.depth - (storm.blocks[i - span]?.depth ?? 0);
    if (sum > most) most = sum;
  });
  return fromCanonical("length", most);
}

// ---------------------------------------------------------------------------
// Calc plugin: civil.design_storm
// ---------------------------------------------------------------------------

export const designStormInput = z
  .object({
    duration_min: z.number().positive(),
    /** Block length (whole minutes). Default 5. */
    step_min: z.number().int().positive().optional(),
    /** Reads the pack's synthetic rainfall table. Give this or `depths`. */
    return_period_yr: z.number().positive().optional(),
    /** Published depths for one return period, such as NOAA Atlas 14 at the site. */
    depths: z.array(z.object({ duration_min: z.number().positive(), depth_in: z.number().positive() }).strict()).min(1).optional(),
  })
  .strict()
  .refine((v) => (v.return_period_yr === undefined) !== (v.depths === undefined), { message: "give either return_period_yr or depths" });

export interface DesignStormCalcDetail {
  readonly durationMin: number;
  readonly stepMin: number;
  readonly totalDepthIn: number;
  readonly blocks: readonly { readonly startMin: number; readonly endMin: number; readonly depthIn: number; readonly intensityInPerHr: number }[];
  /** Each published duration the storm holds, with the wettest run of blocks that long. */
  readonly nested: readonly { readonly durationMin: number; readonly publishedIn: number; readonly stormIn: number }[];
}

export function runDesignStorm(input: z.output<typeof designStormInput>): CalcOutput<DesignStormCalcDetail> {
  const depths = input.depths
    ? input.depths.map((d): RainfallDepth => ({ durationMin: d.duration_min, depth: qty("length", d.depth_in, "in") }))
    : rainfallDepthsFromIdf(DEFAULT_IDF_CURVES, input.return_period_yr ?? 10);
  const storm = alternatingBlockStorm({ depths, durationMin: input.duration_min, ...(input.step_min !== undefined ? { stepMin: input.step_min } : {}) });
  const totalDepthIn = to(storm.totalDepth, "in");
  const peak = to(storm.peakIntensity, "in/h");
  const nested = depths
    .filter((d) => d.durationMin <= storm.durationMin && d.durationMin % storm.stepMin === 0)
    .map((d) => ({ durationMin: d.durationMin, publishedIn: to(d.depth, "in"), stormIn: to(wettestDepth(storm, d.durationMin), "in") }));
  const cite = input.depths ? [ALTERNATING_BLOCK_CITATION] : [ALTERNATING_BLOCK_CITATION, IDF_CURVES_CITATION];
  return {
    values: [
      { key: "total_depth_in", label: "Storm depth", value: totalDepthIn, unit: "in", cite },
      { key: "peak_intensity_in_per_h", label: `Peak ${storm.stepMin}-minute intensity`, value: peak, unit: "in/h", cite },
    ],
    steps: [
      {
        label: "Alternating blocks",
        detail: `${storm.blocks.length} blocks of ${storm.stepMin} min: P = ${totalDepthIn.toFixed(3)} in over ${storm.durationMin} min, peak ${peak.toFixed(2)} in/h.`,
        cite,
      },
      ...nested.map((n) => ({
        label: `${n.durationMin}-minute depth`,
        detail: `Published ${n.publishedIn.toFixed(3)} in, wettest ${n.durationMin} min of the storm ${n.stormIn.toFixed(3)} in.`,
        cite,
      })),
    ],
    issues: input.depths
      ? []
      : [{ severity: "info", message: "Rainfall comes from the pack's synthetic table. For permit work, give the site's own depths, such as NOAA Atlas 14.", cite: [IDF_CURVES_CITATION] }],
    detail: {
      durationMin: storm.durationMin,
      stepMin: storm.stepMin,
      totalDepthIn,
      blocks: storm.blocks.map((b) => ({ startMin: b.startMin, endMin: b.endMin, depthIn: to(b.depth, "in"), intensityInPerHr: to(b.intensity, "in/h") })),
      nested,
    },
  };
}

export const DESIGN_STORM_EXAMPLE: z.input<typeof designStormInput> = { duration_min: 120, return_period_yr: 10 };

export const DESIGN_STORM_CALC = defineCalc({
  id: "civil.design_storm",
  version: "1.0.0",
  domain: "civil",
  title: "Alternating-block design storm",
  summary: "Builds a design storm hyetograph from rainfall depths by duration, so each shorter duration inside the storm holds its published depth.",
  codeFamily: null,
  needsModel: false,
  input: designStormInput,
  example: DESIGN_STORM_EXAMPLE,
  run: (input) => runDesignStorm(input),
});
