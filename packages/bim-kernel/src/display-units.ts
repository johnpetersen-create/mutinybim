import { convert, formatter, parseToSI, PROFILE_METRIC_MM, PROFILE_US_FEET_INCHES, qty, UnitError, type DisplayProfile, type Formatter, type Kind, type UnitCode } from "@permitzip/bim-units";
import type { ModelSettings } from "./types";

/**
 * Lengths in the sentences a person reads: refusals, problems, check
 * messages. One way to turn a length into text, in the units the model is
 * shown in, so a refusal never mixes millimetres with feet or prints a
 * float tail (#257).
 *
 * The model's choice is `settings.unitSystem`; a model without one (and a
 * caller without a model) reads in feet and inches, as `DEFAULT_SETTINGS`
 * does. Structured fields beside a sentence keep millimetres.
 */
export type UnitSystem = "imperial" | "metric";

export const UNIT_SYSTEMS: readonly UnitSystem[] = ["imperial", "metric"];

export const DEFAULT_UNIT_SYSTEM: UnitSystem = "imperial";

/** The units a model is shown in: its settings' `unitSystem`, feet and inches when it has none. */
export function unitSystemOf(source: { readonly settings?: Partial<ModelSettings> } | Partial<ModelSettings> | null | undefined): UnitSystem {
  if (!source) return DEFAULT_UNIT_SYSTEM;
  const settings: Partial<ModelSettings> | undefined = "settings" in source ? (source as { settings?: Partial<ModelSettings> }).settings : (source as Partial<ModelSettings>);
  const u = settings?.unitSystem;
  return u === "metric" || u === "imperial" ? u : DEFAULT_UNIT_SYSTEM;
}

const SI_PER_MM = 1e-3;

const LENGTH: Record<UnitSystem, Formatter> = {
  // Feet and inches to 1/16", as a dimension prints it: 6'-0", 0'-1 15/16".
  imperial: formatter("length", PROFILE_US_FEET_INCHES),
  // Whole millimetres: 1 829 mm.
  metric: formatter("length", PROFILE_METRIC_MM),
};

const decimalInches = formatter("length", PROFILE_US_FEET_INCHES, { unit: "in", format: "inches_fraction", precision: { kind: "decimals", digits: 3 } });

const FINE: Record<UnitSystem, Formatter> = {
  // Below what 1/16" shows (a connector tolerance): decimal inches, trailing zeros dropped (0.02").
  imperial: (si) => decimalInches(si).replace(/\.?0+"$/, '"'),
  metric: formatter("length", PROFILE_METRIC_MM, { precision: { kind: "decimals", digits: 1 }, trimZeros: true }),
};

// A supplied dimension can distinguish two catalogue sizes closer than the
// normal drawing precision. Keep submillimetres without exposing float noise.
const STOCK_IN = formatter("length", PROFILE_US_FEET_INCHES, { unit: "in", format: "inches_fraction", precision: { kind: "decimals", digits: 4 } });
const STOCK_MM = formatter("length", PROFILE_METRIC_MM, { precision: { kind: "decimals", digits: 6 }, trimZeros: true });

/** A stock dimension, preserving small differences such as sheet thicknesses. */
export function stockSizeText(mm: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  return units === "metric" ? metricStockSizeText(mm) : STOCK_IN(mm * SI_PER_MM).replace(/\.?0+"$/, '"');
}

/** A manufacturer dimension in millimetres, retaining fractional size labels. */
export function metricStockSizeText(mm: number): string {
  return STOCK_MM(mm * SI_PER_MM);
}

const PAPER: Record<UnitSystem, Formatter> = {
  // On a sheet, inches to 1/16": 36", 24 1/2".
  imperial: formatter("length", PROFILE_US_FEET_INCHES, { unit: "in", format: "inches_fraction", precision: { kind: "fraction", denominator: 16 } }),
  metric: formatter("length", PROFILE_METRIC_MM),
};

/**
 * Which way a length rounds to what the text shows (1/16" or 1 mm). A measured
 * length rounds to the nearest. A bound a person is told to follow rounds the
 * safe way, so doing what the sentence says is not refused again: "at least"
 * rounds up, "at most" rounds down.
 */
export type LengthRounding = "nearest" | "up" | "down";

export interface LengthTextOptions {
  readonly round?: LengthRounding;
}

/** The step `lengthText` shows, in mm: 1/16" or 1 mm. */
const LENGTH_STEP_MM: Record<UnitSystem, number> = { imperial: 25.4 / 16, metric: 1 };

/** `mm` moved onto the step, up or down; a value already on it stays (within float noise). */
function snapped(mm: number, step: number, round: LengthRounding): number {
  if (round === "nearest") return mm;
  const steps = mm / step;
  return (round === "up" ? Math.ceil(steps - 1e-6) : Math.floor(steps + 1e-6)) * step;
}

/**
 * A length in mm as a sentence prints it: `6'-0"` in feet and inches, `1 829 mm` in metric.
 * Pass `{ round: "up" }` for a minimum the person should meet, `{ round: "down" }` for a maximum.
 */
export function lengthText(mm: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM, options?: LengthTextOptions): string {
  return LENGTH[units](snapped(mm, LENGTH_STEP_MM[units], options?.round ?? "nearest") * SI_PER_MM);
}

/** Levels and heights are often kept to the whole millimetre (9'-0" as 2743 mm), so a reading this close is the value. */
const KEPT_TO_MM = 0.5;

/** `±` where a length printed to 1/16" isn't the length modelled, else nothing. */
export function roundedMark(mm: number): "" | "±" {
  const step = LENGTH_STEP_MM.imperial;
  return Math.abs(mm - Math.round(mm / step) * step) > KEPT_TO_MM + 1e-6 ? "±" : "";
}

/**
 * An elevation or a height above a level as a drawing prints it: a level head,
 * a spot elevation, a tag, a note. Someone builds to it, so it is `lengthText`
 * (to 1/16", or whole millimetres in a metric model) and, in feet and inches,
 * a value that is still rounded says so: `9'-0"±`.
 */
export function elevationText(mm: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  return units === "metric" ? lengthText(mm, units) : `${lengthText(mm, units)}${roundedMark(mm)}`;
}

/** A small length where a tolerance matters: `0.02"` or `0.5 mm`. */
export function fineLengthText(mm: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  return FINE[units](mm * SI_PER_MM);
}

/** A length on a sheet: `36"` or `914 mm`. */
export function paperLengthText(mm: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  return PAPER[units](mm * SI_PER_MM);
}

const METRIC_SLOPE = formatter("slope", PROFILE_METRIC_MM, { trimZeros: true });
/** 2 in 12, where a roof stops being low-slope: metric drawings give the steeper ones in degrees and the falls in percent. */
const LOW_SLOPE = 2 / 12;

/**
 * How steep a roof or ceiling is, from its rise over run: `6 in 12`, or in a
 * metric model `26.6°`. A metric slope under 2 in 12 is a fall, printed in
 * percent (`2%`) as floors, drains and roofs that fall to drains print theirs.
 */
export function pitchText(rise: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  if (units !== "metric") {
    // Preserve exact sixteenths of an inch without adding digits to arbitrary angles.
    const inches = rise * 12;
    const fraction = Math.round(inches * 16) / 16;
    return `${Math.abs(inches - fraction) < 1e-9 ? fraction : Math.round(inches * 10) / 10} in 12`;
  }
  if (Math.abs(rise) < LOW_SLOPE - 1e-9) return METRIC_SLOPE(rise);
  return `${Math.round((Math.atan(rise) * 180 * 10) / Math.PI) / 10}°`;
}

const METRIC_NUMBER = formatter("length", PROFILE_METRIC_MM, { label: "none" });

/** A sheet or frame size: `36" x 24"` or `914 x 610 mm` (one unit mark in metric, as a sheet size is written). */
export function paperSizeText(xMm: number, yMm: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  if (units === "metric") return `${METRIC_NUMBER(xMm * SI_PER_MM)} x ${paperLengthText(yMm, units)}`;
  return `${paperLengthText(xMm, units)} x ${paperLengthText(yMm, units)}`;
}

/** The display profile matching a model's `settings.unitSystem` (`PROFILE_US_FEET_INCHES` or `PROFILE_METRIC_MM`). */
export function displayProfileOf(
  source: { readonly settings?: Partial<ModelSettings> } | Partial<ModelSettings> | UnitSystem | null | undefined,
): DisplayProfile {
  const units = source === "imperial" || source === "metric" ? source : unitSystemOf(source);
  return units === "metric" ? PROFILE_METRIC_MM : PROFILE_US_FEET_INCHES;
}

/**
 * Format any physical quantity (`kind`) in the model's `settings.unitSystem`
 * (imperial US engineering units or metric mm / SI units across all trades).
 * When `rawUnit` is provided, converts `raw` from that unit to SI first; on
 * imperial models, inch-native fields (`rawUnit === "in"`) stay in decimal inches.
 */
export function quantityText(
  source: { readonly settings?: Partial<ModelSettings> } | Partial<ModelSettings> | UnitSystem | null | undefined,
  kind: Kind,
  raw: number,
  rawUnit?: UnitCode,
): string {
  const units = source === "imperial" || source === "metric" ? source : unitSystemOf(source);
  const si = rawUnit ? qty(kind, raw, rawUnit) : raw;
  const profile = displayProfileOf(units);
  const override = units === "imperial" && rawUnit === "in" ? { unit: rawUnit, precision: { kind: "decimals" as const, digits: 2 } } : undefined;
  return formatter(kind, profile, override)(si);
}

const MM2_PER_FT2 = 304.8 * 304.8;
const METRIC_AREA = formatter("area", PROFILE_METRIC_MM, { precision: { kind: "decimals", digits: 2 } });

/** An area in mm² as a property field prints it: `1,250 sq ft` (whole square feet) or `116.13 m²`. */
export function areaText(mm2: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  if (units === "metric") return METRIC_AREA(mm2 * SI_PER_MM * SI_PER_MM);
  return `${Math.round(mm2 / MM2_PER_FT2).toLocaleString("en-US")} sq ft`;
}

const fineAreaNumber = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const decimalAreaNumber = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

/** An area in mm² for findings where a small positive patch must stay visible.
 * Switch to square inches or square millimetres before ordinary display rounding loses detail. */
export function fineAreaText(mm2: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  const metric = units === "metric";
  if (metric && (mm2 === 0 || Math.abs(mm2) >= 100_000)) return areaText(mm2, units);
  if (!metric && (mm2 === 0 || Math.abs(mm2) >= MM2_PER_FT2)) {
    return `${decimalAreaNumber.format(convert(mm2, "mm2", "ft2"))} ft²`;
  }
  const small = metric ? mm2 : convert(mm2, "mm2", "in2");
  const text = Math.abs(small) < 0.01 ? (mm2 < 0 ? ">-0.01" : "<0.01") : fineAreaNumber.format(small);
  return `${text} ${metric ? "mm²" : "in²"}`;
}

/**
 * A length as a person types it, in mm; null when it doesn't read as one.
 * A bare number is in the model's units: millimetres in a metric model, feet
 * otherwise. A written unit always wins (`2.4 m`, `60 cm`, `600 mm`,
 * `2'6"`, `30"`), so either reader takes the other's lengths. Reads what
 * `lengthText` prints, digit-group spaces included (`1 829 mm`).
 */
export function parseLengthText(text: string, units: UnitSystem = DEFAULT_UNIT_SYSTEM): number | null {
  const typed = units === "metric" ? text.replace(/(\d)[ \u00a0\u2009\u202f](?=\d{3}(?![\d/]))/g, "$1") : text;
  try {
    return parseToSI(typed, "length", displayProfileOf(units)) / SI_PER_MM;
  } catch (err) {
    if (err instanceof UnitError) return null;
    throw err;
  }
}
