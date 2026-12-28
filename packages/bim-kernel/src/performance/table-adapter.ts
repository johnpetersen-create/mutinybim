import {
  performanceCurveIssues,
  type LookupPerformanceCurve1D,
  type LookupPerformanceCurveND,
  type PerformanceCurve,
} from "./curves";
import {
  operatingScheduleIssues,
  type OperatingSchedule,
  type OperatingScheduleRule,
  type ScheduleDayType,
} from "./schedules";

/**
 * Pure, trade-neutral tabular/spreadsheet round-trip adapters for
 * `OperatingSchedule` and `PerformanceCurve`. Allows editor tables,
 * spreadsheet views, and script utilities to inspect and edit schedules and
 * curves with deterministic validation and zero duplicated math.
 */

export interface ScheduleGridRow {
  readonly ruleIndex: number;
  readonly throughMonth: number;
  readonly throughDay: number;
  readonly dayTypes: readonly ScheduleDayType[];
  /** 24 hourly values (hour 0 = 00:00-01:00 ... hour 23 = 23:00-24:00). */
  readonly hourly: readonly number[];
}

export interface ScheduleGrid {
  readonly id: string;
  readonly name: string;
  readonly valueType: OperatingSchedule["valueType"];
  readonly unit?: string;
  readonly description?: string;
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly rows: readonly ScheduleGridRow[];
}

/** Projects an `OperatingSchedule` into a 24-hour × rule spreadsheet grid. */
export function operatingScheduleToGrid(schedule: OperatingSchedule): ScheduleGrid {
  const fallback = schedule.minValue ?? 0;
  const rows: ScheduleGridRow[] = schedule.rules.map((rule, ruleIndex) => {
    let hourly: number[];
    if (rule.hourly && rule.hourly.length === 24) {
      hourly = [...rule.hourly];
    } else if (rule.periods && rule.periods.length > 0) {
      hourly = new Array<number>(24).fill(fallback);
      const sorted = rule.periods
        .map((p) => ({ endMin: p.untilHour * 60 + (p.untilMinute ?? 0), value: p.value }))
        .sort((a, b) => a.endMin - b.endMin);
      for (let h = 0; h < 24; h++) {
        const midMin = h * 60 + 30;
        const match = sorted.find((p) => midMin <= p.endMin) ?? sorted[sorted.length - 1];
        hourly[h] = match ? match.value : fallback;
      }
    } else {
      hourly = new Array<number>(24).fill(fallback);
    }
    return {
      ruleIndex,
      throughMonth: rule.throughMonth ?? 12,
      throughDay: rule.throughDay ?? 31,
      dayTypes: [...rule.dayTypes],
      hourly,
    };
  });
  return {
    id: schedule.id,
    name: schedule.name,
    valueType: schedule.valueType,
    ...(schedule.unit !== undefined ? { unit: schedule.unit } : {}),
    ...(schedule.description !== undefined ? { description: schedule.description } : {}),
    ...(schedule.minValue !== undefined ? { minValue: schedule.minValue } : {}),
    ...(schedule.maxValue !== undefined ? { maxValue: schedule.maxValue } : {}),
    rows,
  };
}

/** Converts an edited `ScheduleGrid` back to a validated `OperatingSchedule`. */
export function gridToOperatingSchedule(
  grid: ScheduleGrid,
): { readonly ok: true; readonly schedule: OperatingSchedule } | { readonly ok: false; readonly issues: readonly string[] } {
  const rules: OperatingScheduleRule[] = grid.rows.map((r) => ({
    throughMonth: Math.max(1, Math.min(12, Math.round(r.throughMonth))),
    throughDay: Math.max(1, Math.min(31, Math.round(r.throughDay))),
    dayTypes: [...r.dayTypes],
    hourly: r.hourly.slice(0, 24).map((v) => (Number.isFinite(v) ? v : 0)),
  }));
  const schedule: OperatingSchedule = {
    id: grid.id.trim(),
    name: grid.name.trim(),
    valueType: grid.valueType,
    ...(grid.unit !== undefined && grid.unit.trim() !== "" ? { unit: grid.unit.trim() } : {}),
    ...(grid.description !== undefined && grid.description.trim() !== "" ? { description: grid.description.trim() } : {}),
    ...(grid.minValue !== undefined && Number.isFinite(grid.minValue) ? { minValue: grid.minValue } : {}),
    ...(grid.maxValue !== undefined && Number.isFinite(grid.maxValue) ? { maxValue: grid.maxValue } : {}),
    rules,
  };
  const issues = operatingScheduleIssues(schedule);
  return issues.length === 0 ? { ok: true, schedule } : { ok: false, issues };
}

export type PerformanceCurveGrid =
  | {
      readonly kind: "table_lookup";
      readonly independentVar: string;
      readonly dependentVar: string;
      readonly independentUnit?: string;
      readonly dependentUnit?: string;
      readonly interpolation?: LookupPerformanceCurve1D["interpolation"];
      readonly extrapolation?: LookupPerformanceCurve1D["extrapolation"];
      readonly rows: readonly { readonly x: number; readonly y: number }[];
      readonly minX?: number;
      readonly maxX?: number;
      readonly minY?: number;
      readonly maxY?: number;
    }
  | {
      readonly kind: "table_lookup_nd";
      readonly dependentVar: string;
      readonly dependentUnit?: string;
      readonly axes: LookupPerformanceCurveND["axes"];
      /** Row-major flat values matching axis grid lengths. */
      readonly values: readonly number[];
      readonly minY?: number;
      readonly maxY?: number;
    }
  | {
      readonly kind: "quadratic" | "cubic";
      readonly independentVar: string;
      readonly dependentVar: string;
      readonly independentUnit?: string;
      readonly dependentUnit?: string;
      readonly coefficients: readonly number[];
      readonly minX?: number;
      readonly maxX?: number;
      readonly minY?: number;
      readonly maxY?: number;
    }
  | {
      readonly kind: "biquadratic";
      readonly independentVars: readonly [string, string];
      readonly dependentVar: string;
      readonly independentUnits?: readonly [string | undefined, string | undefined];
      readonly dependentUnit?: string;
      readonly coefficients: readonly number[];
      readonly minX?: number;
      readonly maxX?: number;
      readonly minY?: number;
      readonly maxY?: number;
      readonly minOut?: number;
      readonly maxOut?: number;
    };

/** Projects any `PerformanceCurve` into a tabular/form grid representation for UI editing. */
export function performanceCurveToGrid(curve: PerformanceCurve): PerformanceCurveGrid {
  switch (curve.kind) {
    case "table_lookup":
      return {
        kind: "table_lookup",
        independentVar: curve.independentVar,
        dependentVar: curve.dependentVar,
        ...(curve.independentUnit ? { independentUnit: curve.independentUnit } : {}),
        ...(curve.dependentUnit ? { dependentUnit: curve.dependentUnit } : {}),
        ...(curve.interpolation ? { interpolation: curve.interpolation } : {}),
        ...(curve.extrapolation ? { extrapolation: curve.extrapolation } : {}),
        rows: curve.points.map((p) => ({ x: p.x, y: p.y })),
        ...(curve.minX !== undefined ? { minX: curve.minX } : {}),
        ...(curve.maxX !== undefined ? { maxX: curve.maxX } : {}),
        ...(curve.minY !== undefined ? { minY: curve.minY } : {}),
        ...(curve.maxY !== undefined ? { maxY: curve.maxY } : {}),
      };
    case "table_lookup_nd":
      return {
        kind: "table_lookup_nd",
        dependentVar: curve.dependentVar,
        ...(curve.dependentUnit ? { dependentUnit: curve.dependentUnit } : {}),
        axes: curve.axes,
        values: [...curve.values],
        ...(curve.minY !== undefined ? { minY: curve.minY } : {}),
        ...(curve.maxY !== undefined ? { maxY: curve.maxY } : {}),
      };
    case "quadratic":
    case "cubic":
      return {
        kind: curve.kind,
        independentVar: curve.independentVar,
        dependentVar: curve.dependentVar,
        ...(curve.independentUnit ? { independentUnit: curve.independentUnit } : {}),
        ...(curve.dependentUnit ? { dependentUnit: curve.dependentUnit } : {}),
        coefficients: [...curve.coefficients],
        ...(curve.minX !== undefined ? { minX: curve.minX } : {}),
        ...(curve.maxX !== undefined ? { maxX: curve.maxX } : {}),
        ...(curve.minY !== undefined ? { minY: curve.minY } : {}),
        ...(curve.maxY !== undefined ? { maxY: curve.maxY } : {}),
      };
    case "biquadratic":
      return {
        kind: "biquadratic",
        independentVars: [curve.independentVars[0], curve.independentVars[1]],
        dependentVar: curve.dependentVar,
        ...(curve.independentUnits ? { independentUnits: [curve.independentUnits[0], curve.independentUnits[1]] } : {}),
        ...(curve.dependentUnit ? { dependentUnit: curve.dependentUnit } : {}),
        coefficients: [...curve.coefficients],
        ...(curve.minX !== undefined ? { minX: curve.minX } : {}),
        ...(curve.maxX !== undefined ? { maxX: curve.maxX } : {}),
        ...(curve.minY !== undefined ? { minY: curve.minY } : {}),
        ...(curve.maxY !== undefined ? { maxY: curve.maxY } : {}),
        ...(curve.minOut !== undefined ? { minOut: curve.minOut } : {}),
        ...(curve.maxOut !== undefined ? { maxOut: curve.maxOut } : {}),
      };
  }
}

/** Converts an edited `PerformanceCurveGrid` back to a validated `PerformanceCurve`. */
export function gridToPerformanceCurve(
  grid: PerformanceCurveGrid,
): { readonly ok: true; readonly curve: PerformanceCurve } | { readonly ok: false; readonly issues: readonly string[] } {
  let curve: PerformanceCurve;
  switch (grid.kind) {
    case "table_lookup":
      curve = {
        kind: "table_lookup",
        independentVar: grid.independentVar.trim(),
        dependentVar: grid.dependentVar.trim(),
        ...(grid.independentUnit ? { independentUnit: grid.independentUnit } : {}),
        ...(grid.dependentUnit ? { dependentUnit: grid.dependentUnit } : {}),
        ...(grid.interpolation ? { interpolation: grid.interpolation } : {}),
        ...(grid.extrapolation ? { extrapolation: grid.extrapolation } : {}),
        points: grid.rows.map((r) => ({ x: r.x, y: r.y })),
        ...(grid.minX !== undefined ? { minX: grid.minX } : {}),
        ...(grid.maxX !== undefined ? { maxX: grid.maxX } : {}),
        ...(grid.minY !== undefined ? { minY: grid.minY } : {}),
        ...(grid.maxY !== undefined ? { maxY: grid.maxY } : {}),
      };
      break;
    case "table_lookup_nd":
      curve = {
        kind: "table_lookup_nd",
        dependentVar: grid.dependentVar.trim(),
        ...(grid.dependentUnit ? { dependentUnit: grid.dependentUnit } : {}),
        axes: grid.axes,
        values: [...grid.values],
        ...(grid.minY !== undefined ? { minY: grid.minY } : {}),
        ...(grid.maxY !== undefined ? { maxY: grid.maxY } : {}),
      };
      break;
    case "quadratic": {
      const [c0, c1, c2] = grid.coefficients;
      if (grid.coefficients.length !== 3 || c0 === undefined || c1 === undefined || c2 === undefined) {
        return { ok: false, issues: ["Quadratic curve requires exactly 3 coefficients [c0, c1, c2]."] };
      }
      curve = {
        kind: "quadratic",
        independentVar: grid.independentVar.trim(),
        dependentVar: grid.dependentVar.trim(),
        ...(grid.independentUnit ? { independentUnit: grid.independentUnit } : {}),
        ...(grid.dependentUnit ? { dependentUnit: grid.dependentUnit } : {}),
        coefficients: [c0, c1, c2],
        ...(grid.minX !== undefined ? { minX: grid.minX } : {}),
        ...(grid.maxX !== undefined ? { maxX: grid.maxX } : {}),
        ...(grid.minY !== undefined ? { minY: grid.minY } : {}),
        ...(grid.maxY !== undefined ? { maxY: grid.maxY } : {}),
      };
      break;
    }
    case "cubic": {
      const [c0, c1, c2, c3] = grid.coefficients;
      if (grid.coefficients.length !== 4 || c0 === undefined || c1 === undefined || c2 === undefined || c3 === undefined) {
        return { ok: false, issues: ["Cubic curve requires exactly 4 coefficients [c0, c1, c2, c3]."] };
      }
      curve = {
        kind: "cubic",
        independentVar: grid.independentVar.trim(),
        dependentVar: grid.dependentVar.trim(),
        ...(grid.independentUnit ? { independentUnit: grid.independentUnit } : {}),
        ...(grid.dependentUnit ? { dependentUnit: grid.dependentUnit } : {}),
        coefficients: [c0, c1, c2, c3],
        ...(grid.minX !== undefined ? { minX: grid.minX } : {}),
        ...(grid.maxX !== undefined ? { maxX: grid.maxX } : {}),
        ...(grid.minY !== undefined ? { minY: grid.minY } : {}),
        ...(grid.maxY !== undefined ? { maxY: grid.maxY } : {}),
      };
      break;
    }
    case "biquadratic": {
      const [c1, c2, c3, c4, c5, c6] = grid.coefficients;
      if (grid.coefficients.length !== 6 || c1 === undefined || c2 === undefined || c3 === undefined ||
        c4 === undefined || c5 === undefined || c6 === undefined) {
        return { ok: false, issues: ["Biquadratic curve requires exactly 6 coefficients [c1..c6]."] };
      }
      curve = {
        kind: "biquadratic",
        independentVars: [grid.independentVars[0].trim(), grid.independentVars[1].trim()],
        dependentVar: grid.dependentVar.trim(),
        ...(grid.independentUnits ? { independentUnits: [grid.independentUnits[0], grid.independentUnits[1]] } : {}),
        ...(grid.dependentUnit ? { dependentUnit: grid.dependentUnit } : {}),
        coefficients: [c1, c2, c3, c4, c5, c6],
        ...(grid.minX !== undefined ? { minX: grid.minX } : {}),
        ...(grid.maxX !== undefined ? { maxX: grid.maxX } : {}),
        ...(grid.minY !== undefined ? { minY: grid.minY } : {}),
        ...(grid.maxY !== undefined ? { maxY: grid.maxY } : {}),
        ...(grid.minOut !== undefined ? { minOut: grid.minOut } : {}),
        ...(grid.maxOut !== undefined ? { maxOut: grid.maxOut } : {}),
      };
      break;
    }
  }
  const issues = performanceCurveIssues(curve);
  return issues.length === 0 ? { ok: true, curve } : { ok: false, issues };
}
