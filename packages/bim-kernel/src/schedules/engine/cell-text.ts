import { formatter, pinnedForProfile, PROFILE_US_FEET_INCHES, type DisplayOverride, type DisplayProfile } from "@permitzip/bim-units";
import { scheduleColumnPin, type ScheduleColumnDef } from "../definition";
import type { CellValue, RowSetColumn } from "./types";

/**
 * Resolves the display override for a schedule column under a display profile.
 * When a length column explicitly requests a unit matching the profile's feet-inches
 * base unit (e.g. `unit: "ft"`) or explicit decimal precision, switches to decimal format
 * so decimal-feet columns print e.g. `"2.00 ft"` / `"12.00 ft"` instead of staying feet-inches.
 */
export function columnDisplayOverride(
  column: RowSetColumn,
  def: ScheduleColumnDef | undefined,
  profile: DisplayProfile,
): DisplayOverride | undefined {
  const kind = column.quantityKind;
  if (!kind) return undefined;
  const base = profile.kinds[kind];
  // A unit pinned from the other system reads in its pair (a template's `ft` is `m` on a metric model).
  const pin = scheduleColumnPin(def, column.unit);
  const pinned = pin === undefined ? undefined : pinnedForProfile(pin, def?.precision, kind, profile);
  const explicitUnit = pinned?.unit;
  const unit = explicitUnit ?? (base ? undefined : column.unit);
  const explicitPrecision = pinned ? (pinned.precision ?? column.precision) : (def?.precision ?? column.precision);
  const wantsDecimalLength =
    kind === "length" &&
    ((explicitUnit !== undefined && base?.format === "feet_inches" && explicitUnit === base.unit) ||
      (explicitPrecision !== undefined && explicitPrecision.kind === "decimals"));
  const precision =
    explicitPrecision ??
    (wantsDecimalLength && base?.precision?.kind === "fraction" ? ({ kind: "decimals", digits: 2 } as const) : undefined);
  if (!unit && !precision && !wantsDecimalLength) return undefined;
  return {
    ...(unit ? { unit } : {}),
    ...(precision ? { precision } : {}),
    ...(wantsDecimalLength ? { format: "decimal" as const } : {}),
  };
}

/** The editor shows US fields in their own units. A metric grid follows the profile except for pinned columns. */
export function gridColumnDisplay(
  column: Pick<RowSetColumn, "unit" | "precision" | "quantityKind">,
  def: ScheduleColumnDef | undefined,
  profile: DisplayProfile,
): Pick<DisplayOverride, "unit" | "precision"> {
  const kind = column.quantityKind;
  const pin = scheduleColumnPin(def, column.unit);
  const us = profile === PROFILE_US_FEET_INCHES;
  const pinned = !us && pin && kind ? pinnedForProfile(pin, def?.precision, kind, profile) : undefined;
  // A sub-list may share a column id without sharing its unit.
  if (pinned && (pin === column.unit || pinned.unit === column.unit)) {
    const precision = pinned.precision ?? column.precision;
    return { unit: pinned.unit, ...(precision ? { precision } : {}) };
  }
  const unit = !us && kind && profile.kinds[kind] ? undefined : column.unit;
  // A millimetre field must not inherit the US profile's fractional inches (203.2 mm became 203 3/16 mm).
  const precision = column.precision ?? (us && kind === "length" && unit === "mm" ? { kind: "decimals" as const, digits: 1 } : undefined);
  return { ...(unit ? { unit } : {}), ...(precision ? { precision } : {}) };
}

/** `display.profile` for a schedule that prints every cell in capitals (`111 FT²`, `4 EA`), in the model's own units. */
export const CAPITALS_SCHEDULE_PROFILE_ID = "mutinybim.capitals";

/** Bind once per column. Compare values in the same units and precision the consumer renders. */
export function columnText(column: RowSetColumn, def: ScheduleColumnDef | undefined, profile: DisplayProfile, grid = false): (v: CellValue) => string {
  const kind = column.quantityKind;
  const override = grid ? gridColumnDisplay(column, def, profile) : columnDisplayOverride(column, def, profile);
  const format = kind ? formatter(kind, profile, override) : null;
  const text = (v: CellValue): string => {
    if (v === null || v === "") return "";
    if (typeof v === "number") return format ? format(v) : String(v);
    if (typeof v === "boolean") return v ? "YES" : "NO";
    return v;
  };
  return profile.id === CAPITALS_SCHEDULE_PROFILE_ID ? (v) => text(v).toUpperCase() : text;
}
