import { KINDS, displayUnit, formatter, fromSI, kindsOfUnit, toSI, unitLabel, type DisplayOverride, type DisplayProfile, type Kind, type UnitCode } from "@permitzip/bim-units";
import type { ChartScale } from "./definition";

/** Axis arithmetic: round steps in the unit a person reads, positions in SI. */

export interface ChartTick {
  /** SI value, or a category's place in its list. */
  readonly at: number;
  readonly label: string;
}

export interface ChartAxisScale {
  readonly scale: ChartScale;
  readonly min: number;
  readonly max: number;
  readonly ticks: readonly ChartTick[];
  /** With its unit: "Area (sq ft)". */
  readonly label: string;
  /** The quantity it measures. Absent for a category axis. */
  readonly kind?: Kind;
  readonly unit?: UnitCode;
  readonly categories?: readonly string[];
}

const MAX_TICKS = 60;
const HOUR = 3600;
const DAY = 24 * HOUR;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_STARTS = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];

/** The round number at or above `rough`: 1, 2, 2.5 or 5 times a power of ten. */
export function roundStep(rough: number): number {
  if (!(rough > 0) || !Number.isFinite(rough)) return 1;
  const power = 10 ** Math.floor(Math.log10(rough));
  const m = rough / power;
  return (m <= 1.0000001 ? 1 : m <= 2.0000001 ? 2 : m <= 2.5000001 ? 2.5 : m <= 5.0000001 ? 5 : 10) * power;
}

/** Feet and inches divide by halves, not tenths. */
function footStep(rough: number): number {
  return rough >= 1 ? roundStep(rough) : ([1 / 12, 0.25, 0.5, 1].find((s) => s >= rough) ?? 1);
}

const decimalsOf = (step: number): number => {
  for (let d = 0; d < 8; d++) if (Math.abs(step * 10 ** d - Math.round(step * 10 ** d)) < 1e-6 * 10 ** d * step) return d;
  return 8;
};

function overrideFor(kind: Kind, unit: UnitCode | undefined): DisplayOverride | undefined {
  return unit && kindsOfUnit(unit).includes(kind) ? { unit } : undefined;
}

export interface NumberAxisOptions {
  readonly kind: Kind;
  readonly label: string;
  readonly profile: DisplayProfile;
  readonly unit?: UnitCode;
  /** SI. Given ends are kept exactly; the others round outward to a tick. */
  readonly min?: number;
  readonly max?: number;
  /** SI size of one step. */
  readonly step?: number;
  readonly data: { readonly min: number; readonly max: number };
  /** Gridlines wanted, from the length of the axis. */
  readonly target: number;
}

/** People, seats, doors: a number of things, which reads the same in every unit system. */
export const isCount = (kind: Kind): boolean => Object.entries(KINDS[kind].dimension).every(([base, power]) => (base === "C" ? power === 1 : !power));

/** "Area (sq ft)". A count's name is already what it counts, and a name that ends in its unit needs it only once. */
function withUnit(label: string, kind: Kind, unit: string): string {
  const words = label.toLowerCase().split(/[\s()]+/).filter(Boolean);
  return !unit || isCount(kind) || words[words.length - 1] === unit.toLowerCase() ? label : `${label} (${unit})`;
}

/** The size of a step given in SI, in the display unit. A step is a difference, so an offset unit (°F) must not add its offset. */
const stepIn = (step: number, unit: UnitCode) => fromSI(step, unit) - fromSI(0, unit);

export function linearAxis(o: NumberAxisOptions): ChartAxisScale {
  const override = overrideFor(o.kind, o.unit);
  const unit = displayUnit(o.kind, o.profile, override);
  const marks = unitLabel(o.kind, o.profile, override);
  // Feet and inches carry their own marks, so the profile's own form is kept; anything else prints to the step's decimals.
  const ownForm = marks === "" && o.kind === "length";
  let lo = fromSI(o.min ?? o.data.min, unit);
  let hi = fromSI(o.max ?? o.data.max, unit);
  if (!(hi > lo)) {
    const pad = Math.abs(lo) * 0.1 || 1;
    if (o.min === undefined) lo -= pad;
    if (o.max === undefined || !(hi > lo)) hi = Math.max(hi, lo) + pad;
  }
  const rough = (hi - lo) / Math.max(1, o.target);
  let step = o.step === undefined ? (ownForm ? footStep(rough) : roundStep(rough)) : stepIn(o.step, unit);
  while ((hi - lo) / step > MAX_TICKS) step *= 2;
  if (o.min === undefined) lo = Math.floor(lo / step + 1e-9) * step;
  if (o.max === undefined) hi = Math.ceil(hi / step - 1e-9) * step;
  const digits = decimalsOf(step);
  const text = ownForm
    ? formatter(o.kind, o.profile, override)
    : formatter(o.kind, o.profile, { unit, format: "decimal", label: "none", precision: { kind: "decimals", digits }, trimZeros: false });
  const ticks: ChartTick[] = [];
  for (let i = Math.ceil(lo / step - 1e-6); i * step <= hi + step * 1e-6; i++) {
    const at = toSI(i * step, unit);
    ticks.push({ at, label: text(at) });
  }
  return { scale: "linear", min: toSI(lo, unit), max: toSI(hi, unit), ticks, label: withUnit(o.label, o.kind, marks), kind: o.kind, unit };
}

/** Whole decades, with 2 and 5 marked while there is room. The caller has left out values at or below zero. */
export function logAxis(o: NumberAxisOptions): ChartAxisScale {
  const override = overrideFor(o.kind, o.unit);
  const unit = displayUnit(o.kind, o.profile, override);
  const lo = fromSI(o.min ?? o.data.min, unit);
  const hi = fromSI(o.max ?? o.data.max, unit);
  const first = o.min === undefined ? 10 ** Math.floor(Math.log10(lo) + 1e-9) : lo;
  let last = o.max === undefined ? 10 ** Math.ceil(Math.log10(hi) - 1e-9) : hi;
  if (!(last > first)) last = first * 10;
  const decades = Math.log10(last / first);
  const between = decades <= 3 ? [1, 2, 5] : [1];
  const every = Math.max(1, Math.ceil(decades / Math.max(1, o.target)));
  const ticks: ChartTick[] = [];
  for (let d = Math.floor(Math.log10(first) + 1e-9); 10 ** d <= last * (1 + 1e-9); d += every) {
    for (const m of between) {
      const value = m * 10 ** d;
      if (value < first * (1 - 1e-9) || value > last * (1 + 1e-9)) continue;
      const at = toSI(value, unit);
      ticks.push({ at, label: formatter(o.kind, o.profile, { unit, format: "decimal", label: "none", precision: { kind: "decimals", digits: Math.max(0, -d) } })(at) });
    }
  }
  return { scale: "log", min: toSI(first, unit), max: toSI(last, unit), ticks, label: withUnit(o.label, o.kind, unitLabel(o.kind, o.profile, override)), kind: o.kind, unit };
}

export function categoryAxis(label: string, categories: readonly string[]): ChartAxisScale {
  return { scale: "category", min: -0.5, max: categories.length - 0.5, ticks: categories.map((c, at) => ({ at, label: c })), label, categories };
}

function hourLabel(seconds: number, twelveHour: boolean): string {
  const minutes = Math.round(seconds / 60);
  const h = ((Math.floor(minutes / 60) % 24) + 24) % 24;
  const m = ((minutes % 60) + 60) % 60;
  if (!twelveHour) return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  return `${h % 12 === 0 ? 12 : h % 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
}

/** Seconds from midnight, or from the start of a 365-day year when the axis runs past two months. */
export function timeAxis(o: Omit<NumberAxisOptions, "kind" | "unit" | "profile"> & { readonly twelveHour: boolean }): ChartAxisScale {
  const span = Math.max(1, (o.max ?? o.data.max) - (o.min ?? o.data.min));
  if (span > 60 * DAY) {
    const min = o.min ?? 0;
    const max = o.max ?? Math.ceil(o.data.max / (365 * DAY)) * 365 * DAY;
    const ticks: ChartTick[] = [];
    for (let year = Math.floor(min / (365 * DAY)); year * 365 * DAY < max; year++) {
      MONTH_STARTS.forEach((d, i) => {
        const at = (year * 365 + d) * DAY;
        if (at >= min && at < max) ticks.push({ at, label: MONTHS[i] ?? "" });
      });
    }
    return { scale: "time", min, max, ticks, label: o.label, kind: "time" };
  }
  const steps = [0.25, 0.5, 1, 2, 3, 4, 6, 12, 24, 48, 120, 240].map((h) => h * HOUR);
  const step = o.step ?? steps.find((s) => span / s <= o.target) ?? 240 * HOUR;
  const min = o.min ?? Math.floor(o.data.min / step) * step;
  const max = o.max ?? Math.max(min + step, Math.ceil(o.data.max / step) * step);
  const ticks: ChartTick[] = [];
  for (let at = Math.ceil(min / step) * step; at <= max + 1 && ticks.length <= MAX_TICKS; at += step) {
    ticks.push({ at, label: step >= DAY ? `Day ${Math.floor(at / DAY) + 1}` : hourLabel(at, o.twelveHour) });
  }
  return { scale: "time", min, max, ticks, label: o.label, kind: "time" };
}

/** Where a value sits along the axis, 0 to 1 (outside that when it is off the axis). */
export function axisPosition(axis: ChartAxisScale, value: number): number {
  if (axis.scale === "log") return Math.log(value / axis.min) / Math.log(axis.max / axis.min);
  return (value - axis.min) / (axis.max - axis.min);
}
