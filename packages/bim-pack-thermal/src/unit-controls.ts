// SPDX-License-Identifier: Apache-2.0
import type { ElementId } from "@permitzip/bim-kernel";
import { convert, measureIn, type Kind, type Measure, type UnitCode } from "@permitzip/bim-units";

/**
 * The control settings that decide which mode a packaged unit runs in, named
 * once for every pack. An id is the purpose code of the control point that
 * holds the setting, so the points list, the sequence of operation and the
 * energy model speak of the same thing. Nothing here has a default value: a
 * setting nobody stated is reported as missing (`unit-operating-model.ts`).
 */

/** `cooling.stage_2_delay`: how long the first stage may fail to hold the room before the second starts. */
type StageControlId = `${"cooling" | "heating"}.stage_${number}_${"delay" | "differential"}`;

export type UnitControlId =
  | "cooling.differential"
  | "heating.differential"
  | StageControlId
  | "cooling.minimum_on"
  | "cooling.minimum_off"
  | "space.humidity_setpoint"
  | "space.humidity_release"
  | "space.unoccupied_humidity_setpoint"
  | "dehumidification.outdoor_low_limit"
  | "economizer.high_limit"
  | "economizer.high_limit_enthalpy"
  | "economizer.compressor_delay"
  | "unit.unoccupied_heating_setpoint"
  | "unit.unoccupied_cooling_setpoint";

export interface UnitControlDef {
  readonly id: UnitControlId;
  readonly label: string;
  readonly kind: Kind;
  /** The unit it is written and printed in, and the one a bare number is read in. */
  readonly unit: UnitCode;
  /** Values outside these, in `unit`, are a typing mistake. */
  readonly min: number;
  readonly max: number;
}

const DAY_S = 86_400;
const def = (id: UnitControlId, label: string, kind: Kind, unit: UnitCode, min: number, max: number): UnitControlDef => ({ id, label, kind, unit, min, max });
const differential = (id: UnitControlId, label: string) => def(id, label, "temperature_delta", "delta_degF", 0, 50);
const time = (id: UnitControlId, label: string) => def(id, label, "time", "s", 0, DAY_S);

const FIXED: readonly UnitControlDef[] = [
  differential("cooling.differential", "Cooling differential"),
  differential("heating.differential", "Heating differential"),
  time("cooling.minimum_on", "Compressor minimum run"),
  time("cooling.minimum_off", "Compressor minimum off"),
  def("space.humidity_setpoint", "Dehumidification on", "ratio", "%", 0, 100),
  def("space.humidity_release", "Dehumidification off", "ratio", "%", 0, 100),
  def("space.unoccupied_humidity_setpoint", "Unoccupied dehumidification on", "ratio", "%", 0, 100),
  def("dehumidification.outdoor_low_limit", "Minimum outdoor temperature for drying", "temperature", "degF", -100, 140),
  def("economizer.high_limit", "Economizer high limit, dry bulb", "temperature", "degF", 0, 100),
  def("economizer.high_limit_enthalpy", "Economizer high limit, enthalpy", "specific_enthalpy", "Btu/lb", 0, 60),
  time("economizer.compressor_delay", "Free cooling before compressors"),
  def("unit.unoccupied_heating_setpoint", "Night heating setpoint", "temperature", "degF", 32, 100),
  def("unit.unoccupied_cooling_setpoint", "Night cooling setpoint", "temperature", "degF", 32, 120),
];
const BY_ID = new Map<string, UnitControlDef>(FIXED.map((d) => [d.id, d]));
const STAGE = /^(cooling|heating)\.stage_([2-9])_(delay|differential)$/;

/** The setting an id stands for, or null when it isn't one of them. */
export function unitControlDef(id: string): UnitControlDef | null {
  const fixed = BY_ID.get(id);
  if (fixed) return fixed;
  const [, what, stage, kind] = STAGE.exec(id) ?? [];
  if (!what || !stage || !kind) return null;
  const label = `${what === "cooling" ? "Cooling" : "Heating"} stage ${stage} ${kind}`;
  return kind === "delay" ? time(id as UnitControlId, label) : differential(id as UnitControlId, label);
}

export const stageControlId = (what: "cooling" | "heating", stage: number, kind: "delay" | "differential"): UnitControlId => `${what}.stage_${stage}_${kind}`;

/** Unit conversion leaves noise in the last digits: 65 °F to kelvins and back is 65, not 64.99999999999994. */
export const settled = (value: number): number => Math.round(value * 1e9) / 1e9;

/** A setting's number in the unit it is written in. */
export const controlNumber = (id: UnitControlId, value: Measure): number => {
  const d = unitControlDef(id);
  if (!d) throw new RangeError(`"${id}" isn't a unit control setting.`);
  return settled(measureIn(value, d.unit));
};

/** The setting as text: "72 °F", "60% RH", "120 s". */
export function controlText(id: UnitControlId, value: Measure): string {
  const n = String(Math.round(controlNumber(id, value) * 100) / 100);
  switch (value.kind) {
    case "ratio":
      return `${n}% RH`;
    case "time":
      return `${n} s`;
    case "specific_enthalpy":
      return `${n} Btu/lb`;
    default:
      return `${n} °F`;
  }
}

/** Why a value can't be this setting, in words, or null. */
export function controlProblem(id: UnitControlId, value: Measure): string | null {
  const d = unitControlDef(id);
  if (!d) return `"${id}" isn't a unit control setting`;
  if (value.kind !== d.kind) return "is another kind of quantity";
  const n = settled(measureIn(value, d.unit));
  if ((id === "economizer.high_limit" || id === "economizer.high_limit_enthalpy") && n <= 0) {
    return `must be greater than 0 ${d.kind === "specific_enthalpy" ? "Btu/lb" : "°F"}`;
  }
  // A relative humidity of 0 or 100 % can't be reached, so it never calls or never releases.
  const inside = d.kind === "ratio" ? n > d.min && n < d.max : n >= d.min && n <= d.max;
  return Number.isFinite(n) && inside ? null : `must be ${d.min} to ${d.max.toLocaleString("en-US")}${d.kind === "ratio" ? "% RH" : d.kind === "time" ? " s" : d.kind === "specific_enthalpy" ? " Btu/lb" : " °F"}`;
}

/** One setting as a unit's sequence of operation states it. */
export interface SequenceControlSetting {
  readonly id: UnitControlId;
  /** Null: the setting is there with no value, or its value can't be read (`problem`). */
  readonly value: Measure | null;
  /** Why a written value can't be used: "\"soon\" isn't a time". */
  readonly problem?: string;
  /** The control point that holds it. */
  readonly recordId: ElementId;
}

/** What a unit's own data says of a setting: a value, or why what is written there can't be one. Null: nothing. */
export type OwnControlSetting = { readonly value: Measure; readonly from: string } | { readonly invalid: string; readonly from: string } | null;

/** One setting read from both places that can state it, and the value in use. */
export interface SettledControl {
  readonly id: UnitControlId;
  /** The unit's own value, else its sequence's. Null when neither states one that can be used. */
  readonly used: { readonly value: Measure; readonly source: "unit" | "sequence"; readonly from: string } | null;
  readonly own: OwnControlSetting;
  /** What the sequence holds, blank and unusable values too. */
  readonly written: SequenceControlSetting | undefined;
  /** The sequence's value, when it can be used. */
  readonly sequence: Measure | null;
  /** Why the sequence's value can't be used, or null. */
  readonly problem: string | null;
  /** Both state a value and the two differ. */
  readonly disagree: { readonly own: Measure; readonly sequence: Measure } | null;
}

const same = (a: Measure, b: Measure): boolean => Math.abs(a.value - b.value) <= 1e-6 * Math.max(1, Math.abs(a.value));

/** The unit's own data wins over its sequence of operation. An unusable value in it is never replaced by the sequence's. */
export function settleControl(id: UnitControlId, own: OwnControlSetting, written: SequenceControlSetting | undefined): SettledControl {
  // A reader may pass a value on without checking it, so its range is checked here too.
  const problem = written?.problem ?? (written?.value ? controlProblem(written.id, written.value) : null);
  const sequence = written?.value && problem === null ? written.value : null;
  const used = own ? ("invalid" in own ? null : ({ value: own.value, source: "unit", from: own.from } as const)) : sequence ? ({ value: sequence, source: "sequence", from: `its sequence of operation (${id})` } as const) : null;
  return { id, used, own, written, sequence, problem, disagree: own && "value" in own && sequence && !same(own.value, sequence) ? { own: own.value, sequence } : null };
}

/** `convert` for the quantities this file's callers hold as plain SI numbers. */
export const cfmOfM3PerS = (m3PerS: number): number => settled(convert(m3PerS, "m3/s", "cfm"));
