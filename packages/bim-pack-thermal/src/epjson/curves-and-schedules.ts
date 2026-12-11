// SPDX-License-Identifier: Apache-2.0

import {
  operatingScheduleIssues,
  orderedPartSections,
  performanceCurveIssues,
  resolveRulePeriods,
  type BiquadraticPerformanceCurve,
  type CubicPerformanceCurve,
  type LookupPerformanceCurve1D,
  type LookupPerformanceCurveND,
  type OperatingSchedule,
  type OperatingScheduleRule,
  type PartSectionCurveRef,
  type PartTypeDefinition,
  type PerformanceCurve,
  type QuadraticPerformanceCurve,
  type ScheduleDayType,
  type ScheduleValueType,
} from "@permitzip/bim-kernel";

/**
 * Deterministic EnergyPlus 26.1 epJSON compilers for shared kernel performance
 * curves (`Table:IndependentVariable` + `Table:IndependentVariableList` +
 * `Table:Lookup`, `Curve:Quadratic`, `Curve:Cubic`, `Curve:Biquadratic`),
 * operating schedules (`ScheduleTypeLimits` + `Schedule:Compact`), and
 * composable part-type sections (`PartTypeDefinition.sections`, `.curves`,
 * `.scheduleKey`).
 *
 * Pure TypeScript, zero Node-only imports. Fragments returned by these helpers
 * merge cleanly into a full EnergyPlus 26.1 epJSON document.
 */

export type EpJsonCurveClass =
  | "Table:Lookup"
  | "Curve:Quadratic"
  | "Curve:Cubic"
  | "Curve:Biquadratic";

export interface EpJsonCurveFragment {
  readonly "Table:IndependentVariable"?: Readonly<Record<string, Record<string, unknown>>>;
  readonly "Table:IndependentVariableList"?: Readonly<Record<string, Record<string, unknown>>>;
  readonly "Table:Lookup"?: Readonly<Record<string, Record<string, unknown>>>;
  readonly "Curve:Quadratic"?: Readonly<Record<string, Record<string, unknown>>>;
  readonly "Curve:Cubic"?: Readonly<Record<string, Record<string, unknown>>>;
  readonly "Curve:Biquadratic"?: Readonly<Record<string, Record<string, unknown>>>;
}

export interface CompiledPerformanceCurveEpJson {
  /** Sanitized EnergyPlus object name referencing the compiled curve or lookup table. */
  readonly objectName: string;
  /** EnergyPlus 26.1 epJSON object class of `objectName`. */
  readonly objectType: EpJsonCurveClass;
  /** Deterministic epJSON fragment ready to merge into a full epJSON document. */
  readonly epJson: EpJsonCurveFragment;
  /** Validation diagnostics surfaced from `performanceCurveIssues`. */
  readonly warnings: readonly string[];
}

export interface EpJsonScheduleFragment {
  readonly ScheduleTypeLimits: Readonly<Record<string, Record<string, unknown>>>;
  readonly "Schedule:Compact": Readonly<Record<string, Record<string, unknown>>>;
}

export interface CompiledOperatingScheduleEpJson {
  /** Sanitized EnergyPlus `Schedule:Compact` object name. */
  readonly scheduleName: string;
  /** Referenced EnergyPlus `ScheduleTypeLimits` object name. */
  readonly scheduleTypeLimitsName: string;
  /** Deterministic epJSON fragment containing `ScheduleTypeLimits` and `Schedule:Compact`. */
  readonly epJson: EpJsonScheduleFragment;
  /** Validation diagnostics surfaced from `operatingScheduleIssues`. */
  readonly warnings: readonly string[];
}

export interface CompiledCurveRef {
  /** Metric key from `partType.curves` or `section.curves`. */
  readonly key: string;
  /** Referenced EnergyPlus curve/table name (or raw library key if unresolved). */
  readonly objectName: string;
  /** EnergyPlus class when compiled; omitted when left as an external library reference. */
  readonly objectType?: EpJsonCurveClass;
  readonly source: "inline" | "library" | "reference";
  readonly libraryKey?: string;
}

export interface CompiledPartSectionManifestEntry {
  readonly sectionId: string;
  readonly name: string;
  readonly role: string;
  readonly order: number;
  readonly quantity: number;
  readonly partTypeId?: string;
  readonly classification?: string;
  readonly connectorIds?: readonly string[];
  readonly params?: Readonly<Record<string, number | string | boolean>>;
  readonly scheduleKey?: string;
  readonly compiledScheduleName?: string;
  readonly curves: Readonly<Record<string, CompiledCurveRef>>;
}

export interface CompilePartSectionsOptions {
  /** Optional library lookup resolving string curve keys into concrete `PerformanceCurve` objects. */
  readonly curveLibrary?: ReadonlyMap<string, PerformanceCurve> | Readonly<Record<string, PerformanceCurve>>;
  /** Optional library lookup resolving `scheduleKey` strings into concrete `OperatingSchedule` objects. */
  readonly scheduleLibrary?: ReadonlyMap<string, OperatingSchedule> | Readonly<Record<string, OperatingSchedule>>;
}

export interface EpJsonPartSectionsFragment extends EpJsonCurveFragment {
  readonly ScheduleTypeLimits?: Readonly<Record<string, Record<string, unknown>>>;
  readonly "Schedule:Compact"?: Readonly<Record<string, Record<string, unknown>>>;
}

export interface CompiledPartSectionsEpJson {
  readonly partTypeName: string;
  readonly scheduleKey?: string;
  readonly compiledScheduleName?: string;
  readonly topLevelCurves: Readonly<Record<string, CompiledCurveRef>>;
  readonly sections: readonly CompiledPartSectionManifestEntry[];
  readonly epJson: EpJsonPartSectionsFragment;
  readonly warnings: readonly string[];
}

// ---------------------------------------------------------------- helpers

function byLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function roundN(value: number, digits = 6): number {
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function sanitizeEpName(raw: string, fallback = "Unnamed"): string {
  const cleaned = raw
    .replace(/[^A-Za-z0-9_.: -]+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 96) : fallback;
}

function canonicalizeRecord(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "number") return Object.is(value, -0) ? 0 : value;
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => canonicalizeRecord(item));
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(src).sort(byLex)) {
    const v = src[key];
    if (v === undefined) continue;
    out[key] = canonicalizeRecord(v);
  }
  return out;
}

type EpUnitType =
  | "Dimensionless"
  | "Temperature"
  | "VolumetricFlow"
  | "MassFlow"
  | "Distance"
  | "Power"
  | "Capacity";

/** Maps common kernel/SI/IP unit strings onto valid EnergyPlus `unit_type` enums. */
function mapEpUnitType(unit?: string): EpUnitType {
  if (!unit) return "Dimensionless";
  const norm = unit.trim().toLowerCase();
  if (norm === "c" || norm === "degc" || norm === "°c" || norm === "k" || norm === "f" || norm === "degf" || norm === "°f") {
    return "Temperature";
  }
  if (norm === "m3/s" || norm === "cfm" || norm === "gpm" || norm === "l/s" || norm === "m3/h") {
    return "VolumetricFlow";
  }
  if (norm === "kg/s" || norm === "lb/s" || norm === "lb/h") {
    return "MassFlow";
  }
  if (norm === "m" || norm === "mm" || norm === "ft" || norm === "in") {
    return "Distance";
  }
  if (norm === "w" || norm === "kw" || norm === "hp") {
    return "Power";
  }
  if (norm === "btu/h" || norm === "mbh" || norm === "ton" || norm === "ton_r") {
    return "Capacity";
  }
  return "Dimensionless";
}

function mapInterpolationMethod(method?: "linear" | "cubic"): "Linear" | "Cubic" {
  return method === "cubic" ? "Cubic" : "Linear";
}

function mapExtrapolationMethod(method?: "clamp" | "linear"): "Constant" | "Linear" {
  return method === "linear" ? "Linear" : "Constant";
}

const DEFAULT_MIN_INPUT = -1e10;
const DEFAULT_MAX_INPUT = 1e10;

function lookupInLibrary<T>(
  library: ReadonlyMap<string, T> | Readonly<Record<string, T>> | undefined,
  key: string,
): T | undefined {
  if (!library) return undefined;
  if (library instanceof Map) return library.get(key);
  return (library as Readonly<Record<string, T>>)[key];
}

// ---------------------------------------------------------------- curves

function compileLookup1D(
  safeName: string,
  curve: LookupPerformanceCurve1D,
  warnings: readonly string[],
): CompiledPerformanceCurveEpJson {
  const sorted = [...curve.points].sort((a, b) => a.x - b.x);
  const varName = sanitizeEpName(`${safeName}_Var_${curve.independentVar}`, `${safeName}_Var_1`);
  const varListName = sanitizeEpName(`${safeName}_VarList`, `${safeName}_VarList`);
  const xs = sorted.map((p) => roundN(p.x, 6));
  const minVal = curve.minX !== undefined ? roundN(curve.minX, 6) : (xs[0] ?? 0);
  const maxVal = curve.maxX !== undefined ? roundN(curve.maxX, 6) : (xs[xs.length - 1] ?? 0);

  const indVarObj: Record<string, unknown> = {
    interpolation_method: mapInterpolationMethod(curve.interpolation),
    extrapolation_method: mapExtrapolationMethod(curve.extrapolation),
    minimum_value: minVal,
    maximum_value: maxVal,
    unit_type: mapEpUnitType(curve.independentUnit),
    values: xs.map((v) => ({ value: v })),
  };

  const lookupObj: Record<string, unknown> = {
    independent_variable_list_name: varListName,
    normalization_method: "None",
    ...(curve.minY !== undefined ? { minimum_output: roundN(curve.minY, 6) } : {}),
    ...(curve.maxY !== undefined ? { maximum_output: roundN(curve.maxY, 6) } : {}),
    output_unit_type: mapEpUnitType(curve.dependentUnit),
    values: sorted.map((p) => ({ output_value: roundN(p.y, 6) })),
  };

  const epJson = canonicalizeRecord({
    "Table:IndependentVariable": { [varName]: indVarObj },
    "Table:IndependentVariableList": {
      [varListName]: {
        independent_variables: [{ independent_variable_name: varName }],
      },
    },
    "Table:Lookup": { [safeName]: lookupObj },
  }) as EpJsonCurveFragment;

  return {
    objectName: safeName,
    objectType: "Table:Lookup",
    epJson,
    warnings,
  };
}

function compileLookupND(
  safeName: string,
  curve: LookupPerformanceCurveND,
  warnings: readonly string[],
): CompiledPerformanceCurveEpJson {
  const indVars: Record<string, Record<string, unknown>> = {};
  const indVarRefs: Array<{ readonly independent_variable_name: string }> = [];
  const varListName = sanitizeEpName(`${safeName}_VarList`, `${safeName}_VarList`);

  for (const [idx, axis] of curve.axes.entries()) {
    const varName = sanitizeEpName(
      `${safeName}_Var_${idx + 1}_${axis.variable}`,
      `${safeName}_Var_${idx + 1}`,
    );
    const axisVals = axis.values.map((v) => roundN(v, 6));
    const minVal = axisVals.length > 0 ? Math.min(...axisVals) : 0;
    const maxVal = axisVals.length > 0 ? Math.max(...axisVals) : 0;
    indVars[varName] = {
      interpolation_method: mapInterpolationMethod(axis.interpolation),
      extrapolation_method: mapExtrapolationMethod(axis.extrapolation),
      minimum_value: minVal,
      maximum_value: maxVal,
      unit_type: mapEpUnitType(axis.unit),
      values: axisVals.map((v) => ({ value: v })),
    };
    indVarRefs.push({ independent_variable_name: varName });
  }

  const lookupObj: Record<string, unknown> = {
    independent_variable_list_name: varListName,
    normalization_method: "None",
    ...(curve.minY !== undefined ? { minimum_output: roundN(curve.minY, 6) } : {}),
    ...(curve.maxY !== undefined ? { maximum_output: roundN(curve.maxY, 6) } : {}),
    output_unit_type: mapEpUnitType(curve.dependentUnit),
    values: curve.values.map((v) => ({ output_value: roundN(v, 6) })),
  };

  const epJson = canonicalizeRecord({
    "Table:IndependentVariable": indVars,
    "Table:IndependentVariableList": {
      [varListName]: {
        independent_variables: indVarRefs,
      },
    },
    "Table:Lookup": { [safeName]: lookupObj },
  }) as EpJsonCurveFragment;

  return {
    objectName: safeName,
    objectType: "Table:Lookup",
    epJson,
    warnings,
  };
}

function compileQuadratic(
  safeName: string,
  curve: QuadraticPerformanceCurve,
  warnings: readonly string[],
): CompiledPerformanceCurveEpJson {
  const [c0, c1, c2] = curve.coefficients;
  const obj: Record<string, unknown> = {
    coefficient1_constant: roundN(c0, 8),
    coefficient2_x: roundN(c1, 8),
    coefficient3_x_2: roundN(c2, 8),
    minimum_value_of_x: roundN(curve.minX ?? DEFAULT_MIN_INPUT, 6),
    maximum_value_of_x: roundN(curve.maxX ?? DEFAULT_MAX_INPUT, 6),
    ...(curve.minY !== undefined ? { minimum_curve_output: roundN(curve.minY, 6) } : {}),
    ...(curve.maxY !== undefined ? { maximum_curve_output: roundN(curve.maxY, 6) } : {}),
    input_unit_type_for_x: mapEpUnitType(curve.independentUnit),
    output_unit_type: mapEpUnitType(curve.dependentUnit),
  };

  return {
    objectName: safeName,
    objectType: "Curve:Quadratic",
    epJson: canonicalizeRecord({ "Curve:Quadratic": { [safeName]: obj } }) as EpJsonCurveFragment,
    warnings,
  };
}

function compileCubic(
  safeName: string,
  curve: CubicPerformanceCurve,
  warnings: readonly string[],
): CompiledPerformanceCurveEpJson {
  const [c0, c1, c2, c3] = curve.coefficients;
  const obj: Record<string, unknown> = {
    coefficient1_constant: roundN(c0, 8),
    coefficient2_x: roundN(c1, 8),
    coefficient3_x_2: roundN(c2, 8),
    coefficient4_x_3: roundN(c3, 8),
    minimum_value_of_x: roundN(curve.minX ?? DEFAULT_MIN_INPUT, 6),
    maximum_value_of_x: roundN(curve.maxX ?? DEFAULT_MAX_INPUT, 6),
    ...(curve.minY !== undefined ? { minimum_curve_output: roundN(curve.minY, 6) } : {}),
    ...(curve.maxY !== undefined ? { maximum_curve_output: roundN(curve.maxY, 6) } : {}),
    input_unit_type_for_x: mapEpUnitType(curve.independentUnit),
    output_unit_type: mapEpUnitType(curve.dependentUnit),
  };

  return {
    objectName: safeName,
    objectType: "Curve:Cubic",
    epJson: canonicalizeRecord({ "Curve:Cubic": { [safeName]: obj } }) as EpJsonCurveFragment,
    warnings,
  };
}

function compileBiquadratic(
  safeName: string,
  curve: BiquadraticPerformanceCurve,
  warnings: readonly string[],
): CompiledPerformanceCurveEpJson {
  const [c1, c2, c3, c4, c5, c6] = curve.coefficients;
  const obj: Record<string, unknown> = {
    coefficient1_constant: roundN(c1, 8),
    coefficient2_x: roundN(c2, 8),
    coefficient3_x_2: roundN(c3, 8),
    coefficient4_y: roundN(c4, 8),
    coefficient5_y_2: roundN(c5, 8),
    coefficient6_x_y: roundN(c6, 8),
    minimum_value_of_x: roundN(curve.minX ?? DEFAULT_MIN_INPUT, 6),
    maximum_value_of_x: roundN(curve.maxX ?? DEFAULT_MAX_INPUT, 6),
    minimum_value_of_y: roundN(curve.minY ?? DEFAULT_MIN_INPUT, 6),
    maximum_value_of_y: roundN(curve.maxY ?? DEFAULT_MAX_INPUT, 6),
    ...(curve.minOut !== undefined ? { minimum_curve_output: roundN(curve.minOut, 6) } : {}),
    ...(curve.maxOut !== undefined ? { maximum_curve_output: roundN(curve.maxOut, 6) } : {}),
    input_unit_type_for_x: mapEpUnitType(curve.independentUnits?.[0]),
    input_unit_type_for_y: mapEpUnitType(curve.independentUnits?.[1]),
    output_unit_type: mapEpUnitType(curve.dependentUnit),
  };

  return {
    objectName: safeName,
    objectType: "Curve:Biquadratic",
    epJson: canonicalizeRecord({ "Curve:Biquadratic": { [safeName]: obj } }) as EpJsonCurveFragment,
    warnings,
  };
}

/**
 * Compiles any kernel `PerformanceCurve` into a deterministic EnergyPlus 26.1
 * epJSON fragment (`Table:Lookup` + independent variable definitions for
 * `table_lookup` / `table_lookup_nd`, or `Curve:Quadratic` / `Curve:Cubic` /
 * `Curve:Biquadratic` for polynomial forms).
 */
export function compilePerformanceCurveToEpJson(
  name: string,
  curve: PerformanceCurve,
): CompiledPerformanceCurveEpJson {
  const safeName = sanitizeEpName(name, "Curve");
  const warnings = performanceCurveIssues(curve);

  switch (curve.kind) {
    case "table_lookup":
      return compileLookup1D(safeName, curve, warnings);
    case "table_lookup_nd":
      return compileLookupND(safeName, curve, warnings);
    case "quadratic":
      return compileQuadratic(safeName, curve, warnings);
    case "cubic":
      return compileCubic(safeName, curve, warnings);
    case "biquadratic":
      return compileBiquadratic(safeName, curve, warnings);
  }
}

// ---------------------------------------------------------------- schedules

const DAY_TYPE_TO_EP: Readonly<Record<ScheduleDayType, string>> = {
  weekday: "Weekdays",
  saturday: "Saturday",
  sunday: "Sunday",
  holiday: "Holidays",
  summer_design_day: "SummerDesignDay",
  winter_design_day: "WinterDesignDay",
  all_days: "AllDays",
  all_other_days: "AllOtherDays",
};

function scheduleTypeLimitsSpec(
  scheduleName: string,
  valueType: ScheduleValueType,
  minValue?: number,
  maxValue?: number,
): { readonly name: string; readonly entry: Record<string, unknown> } {
  const hasCustomBounds = minValue !== undefined || maxValue !== undefined;
  switch (valueType) {
    case "fraction": {
      const lower = minValue ?? 0;
      const upper = maxValue ?? 1;
      const isDefault = lower === 0 && upper === 1;
      return {
        name: isDefault ? "Fraction" : `${scheduleName}_Limits`,
        entry: {
          lower_limit_value: roundN(lower, 6),
          upper_limit_value: roundN(upper, 6),
          numeric_type: "Continuous",
          unit_type: "Dimensionless",
        },
      };
    }
    case "on_off": {
      const lower = minValue ?? 0;
      const upper = maxValue ?? 1;
      const isDefault = lower === 0 && upper === 1;
      return {
        name: isDefault ? "OnOff" : `${scheduleName}_Limits`,
        entry: {
          lower_limit_value: roundN(lower, 6),
          upper_limit_value: roundN(upper, 6),
          numeric_type: "Discrete",
          unit_type: "Availability",
        },
      };
    }
    case "temperature": {
      const lower = minValue ?? -60;
      const upper = maxValue ?? 200;
      const isDefault = !hasCustomBounds;
      return {
        name: isDefault ? "Temperature" : `${scheduleName}_Limits`,
        entry: {
          lower_limit_value: roundN(lower, 6),
          upper_limit_value: roundN(upper, 6),
          numeric_type: "Continuous",
          unit_type: "Temperature",
        },
      };
    }
    case "control_type": {
      const lower = minValue ?? 0;
      const upper = maxValue ?? 4;
      const isDefault = !hasCustomBounds;
      return {
        name: isDefault ? "ControlType" : `${scheduleName}_Limits`,
        entry: {
          lower_limit_value: roundN(lower, 6),
          upper_limit_value: roundN(upper, 6),
          numeric_type: "Discrete",
          unit_type: "Control",
        },
      };
    }
    case "activity_level": {
      const lower = minValue ?? 0;
      const isDefault = !hasCustomBounds;
      return {
        name: isDefault ? "ActivityLevel" : `${scheduleName}_Limits`,
        entry: {
          lower_limit_value: roundN(lower, 6),
          ...(maxValue !== undefined ? { upper_limit_value: roundN(maxValue, 6) } : {}),
          numeric_type: "Continuous",
          unit_type: "ActivityLevel",
        },
      };
    }
    case "number": {
      return {
        name: hasCustomBounds ? `${scheduleName}_Limits` : "AnyNumber",
        entry: {
          ...(minValue !== undefined ? { lower_limit_value: roundN(minValue, 6) } : {}),
          ...(maxValue !== undefined ? { upper_limit_value: roundN(maxValue, 6) } : {}),
          numeric_type: "Continuous",
          unit_type: "Dimensionless",
        },
      };
    }
  }
}

function pad2(n: number): string {
  return String(Math.trunc(n)).padStart(2, "0");
}

function formatUntil(untilHour: number, untilMinute?: number): string {
  return `Until: ${pad2(untilHour)}:${pad2(untilMinute ?? 0)}`;
}

/**
 * Compiles a kernel `OperatingSchedule` into deterministic EnergyPlus 26.1
 * `ScheduleTypeLimits` + `Schedule:Compact` epJSON objects (`Through: MM/DD`,
 * `For: <DayTypes>`, `Until: HH:MM`, value).
 */
export function compileOperatingScheduleToEpJson(
  schedule: OperatingSchedule,
): CompiledOperatingScheduleEpJson {
  const scheduleName = sanitizeEpName(schedule.id || schedule.name, "Schedule");
  const warnings = operatingScheduleIssues(schedule);
  const limits = scheduleTypeLimitsSpec(
    scheduleName,
    schedule.valueType,
    schedule.minValue,
    schedule.maxValue,
  );

  // Group rules into chronological seasonal blocks by (throughMonth, throughDay).
  const blocks = new Map<number, { readonly month: number; readonly day: number; readonly rules: OperatingScheduleRule[] }>();
  for (const rule of schedule.rules) {
    const month = rule.throughMonth ?? 12;
    const day = rule.throughDay ?? 31;
    const mdKey = month * 100 + day;
    const existing = blocks.get(mdKey);
    if (existing) {
      existing.rules.push(rule);
    } else {
      blocks.set(mdKey, { month, day, rules: [rule] });
    }
  }

  const sortedBlocks = [...blocks.entries()].sort((a, b) => a[0] - b[0]);
  const data: Array<{ readonly field: string | number }> = [];

  for (const [, block] of sortedBlocks) {
    data.push({ field: `Through: ${pad2(block.month)}/${pad2(block.day)}` });
    // Keep explicit day-type rules ahead of fallback `all_other_days` rules within the same seasonal block.
    const orderedRules = [
      ...block.rules.filter((r) => !r.dayTypes.includes("all_other_days")),
      ...block.rules.filter((r) => r.dayTypes.includes("all_other_days")),
    ];
    for (const rule of orderedRules) {
      const epDayTypes = rule.dayTypes.map((dt) => DAY_TYPE_TO_EP[dt]);
      data.push({ field: `For: ${epDayTypes.join(" ")}` });
      const periods = resolveRulePeriods(rule);
      for (const period of periods) {
        data.push({ field: formatUntil(period.untilHour, period.untilMinute) });
        data.push({ field: roundN(period.value, 6) });
      }
    }
  }

  const epJson = canonicalizeRecord({
    ScheduleTypeLimits: {
      [limits.name]: limits.entry,
    },
    "Schedule:Compact": {
      [scheduleName]: {
        schedule_type_limits_name: limits.name,
        data,
      },
    },
  }) as EpJsonScheduleFragment;

  return {
    scheduleName,
    scheduleTypeLimitsName: limits.name,
    epJson,
    warnings,
  };
}

// ---------------------------------------------------------------- fragments & part sections

/**
 * Immutably merges one or more epJSON class-map fragments into a single
 * deterministic class-map object (`{ [epClass]: { [objName]: objBody } }`).
 */
export function mergeEpJsonFragments(
  ...fragments: readonly (Readonly<Record<string, unknown>> | undefined)[]
): Record<string, Record<string, unknown>> {
  const merged: Record<string, Record<string, unknown>> = {};
  for (const frag of fragments) {
    if (!frag) continue;
    for (const [epClass, objects] of Object.entries(frag)) {
      if (!objects || typeof objects !== "object" || Array.isArray(objects)) continue;
      const target = (merged[epClass] ??= {});
      for (const [objName, objBody] of Object.entries(objects as Record<string, unknown>)) {
        target[objName] = objBody;
      }
    }
  }
  return canonicalizeRecord(merged) as Record<string, Record<string, unknown>>;
}

function compileCurveRef(
  objectPrefix: string,
  curveKey: string,
  ref: PartSectionCurveRef,
  options: CompilePartSectionsOptions | undefined,
  fragments: Array<Readonly<Record<string, unknown>>>,
  warnings: string[],
): CompiledCurveRef {
  if (typeof ref !== "string") {
    const compiled = compilePerformanceCurveToEpJson(`${objectPrefix}_${curveKey}`, ref);
    fragments.push(compiled.epJson as Readonly<Record<string, unknown>>);
    for (const w of compiled.warnings) warnings.push(`${compiled.objectName}: ${w}`);
    return {
      key: curveKey,
      objectName: compiled.objectName,
      objectType: compiled.objectType,
      source: "inline",
    };
  }

  const resolved = lookupInLibrary(options?.curveLibrary, ref);
  if (resolved) {
    const compiled = compilePerformanceCurveToEpJson(`${objectPrefix}_${curveKey}`, resolved);
    fragments.push(compiled.epJson as Readonly<Record<string, unknown>>);
    for (const w of compiled.warnings) warnings.push(`${compiled.objectName}: ${w}`);
    return {
      key: curveKey,
      objectName: compiled.objectName,
      objectType: compiled.objectType,
      source: "library",
      libraryKey: ref,
    };
  }

  return {
    key: curveKey,
    objectName: ref,
    source: "reference",
    libraryKey: ref,
  };
}

/**
 * Extracts and compiles performance curves, operating schedule references, and
 * an ordered section manifest from a composable `PartTypeDefinition`
 * (`sections`, top-level `curves`, and `scheduleKey`) for downstream EnergyPlus
 * HVAC/plant equipment compilation.
 */
export function compilePartSectionsToEpJson(
  partTypeName: string,
  partType: Pick<PartTypeDefinition, "sections" | "curves" | "scheduleKey">,
  options?: CompilePartSectionsOptions,
): CompiledPartSectionsEpJson {
  const safePartName = sanitizeEpName(partTypeName, "PartType");
  const fragments: Array<Readonly<Record<string, unknown>>> = [];
  const warnings: string[] = [];
  const compiledScheduleByKey = new Map<string, string>();

  const resolveScheduleKey = (key: string | undefined): string | undefined => {
    if (!key) return undefined;
    const cached = compiledScheduleByKey.get(key);
    if (cached) return cached;
    const sched = lookupInLibrary(options?.scheduleLibrary, key);
    if (!sched) return undefined;
    const compiled = compileOperatingScheduleToEpJson(sched);
    fragments.push(compiled.epJson as unknown as Readonly<Record<string, unknown>>);
    for (const w of compiled.warnings) warnings.push(`${compiled.scheduleName}: ${w}`);
    compiledScheduleByKey.set(key, compiled.scheduleName);
    return compiled.scheduleName;
  };

  const topLevelCurves: Record<string, CompiledCurveRef> = {};
  if (partType.curves) {
    for (const key of Object.keys(partType.curves).sort(byLex)) {
      topLevelCurves[key] = compileCurveRef(
        safePartName,
        key,
        partType.curves[key]!,
        options,
        fragments,
        warnings,
      );
    }
  }

  const topCompiledScheduleName = resolveScheduleKey(partType.scheduleKey);

  const ordered = orderedPartSections(partType.sections);
  const sections: CompiledPartSectionManifestEntry[] = ordered.map((section, idx) => {
    const sectionCurves: Record<string, CompiledCurveRef> = {};
    if (section.curves) {
      for (const key of Object.keys(section.curves).sort(byLex)) {
        sectionCurves[key] = compileCurveRef(
          `${safePartName}_${section.id}`,
          key,
          section.curves[key]!,
          options,
          fragments,
          warnings,
        );
      }
    }
    const compiledScheduleName = resolveScheduleKey(section.scheduleKey);
    return {
      sectionId: section.id,
      name: section.name,
      role: section.role,
      order: section.order ?? idx,
      quantity: section.quantity ?? 1,
      ...(section.partTypeId ? { partTypeId: section.partTypeId } : {}),
      ...(section.classification ? { classification: section.classification } : {}),
      ...(section.connectorIds ? { connectorIds: [...section.connectorIds] } : {}),
      ...(section.params ? { params: { ...section.params } } : {}),
      ...(section.scheduleKey ? { scheduleKey: section.scheduleKey } : {}),
      ...(compiledScheduleName ? { compiledScheduleName } : {}),
      curves: sectionCurves,
    };
  });

  return {
    partTypeName: safePartName,
    ...(partType.scheduleKey ? { scheduleKey: partType.scheduleKey } : {}),
    ...(topCompiledScheduleName ? { compiledScheduleName: topCompiledScheduleName } : {}),
    topLevelCurves,
    sections,
    epJson: mergeEpJsonFragments(...fragments) as EpJsonPartSectionsFragment,
    warnings,
  };
}
