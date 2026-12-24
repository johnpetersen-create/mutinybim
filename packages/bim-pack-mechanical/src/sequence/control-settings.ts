// SPDX-License-Identifier: Apache-2.0
import { asElementId, type BimElement } from "@permitzip/bim-kernel";
import { controlProblem, unitControlDef, type SequenceControlSetting, type UnitControlDef } from "@permitzip/bim-pack-thermal";
import { findUnit, KINDS, measure, parseMeasure, UnitError, type Measure } from "@permitzip/bim-units";
import type { ControlPoint } from "../controls/points";
import { SETTINGS } from "./aliases";
import { numberProblem, plainNumber } from "./setpoint-number";
import { unitFactsOf, unitPointsOf } from "./unit";

/**
 * The control settings a unit's sequence of operation states, for its
 * operating model: the values the sequence and the points list print, read by
 * what each point is for. A setting that is there with no number, or with text
 * that isn't one, is reported and never filled in.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** What each of the sequence's own settings is for. All of them are numbers. */
const NUMBER_PURPOSES: ReadonlySet<string> = new Set(Object.values(SETTINGS).map((s) => s.purpose));
/** "% RH" is how a humidity is printed. The quantity is a percent. */
const withoutRh = (text: string): string => text.replace(/\s*\bR\.?H\.?$/i, "").trim();

/** A setpoint as a quantity: the unit written with the number, then the point's own, then the one the setting prints in. Text is why it can't be read. */
export function readSetpoint(point: Pick<ControlPoint, "setpoint" | "units">, setting: UnitControlDef): Measure | string {
  const text = withoutRh(point.setpoint.trim());
  // Refused here with the reason: the unit parser would blame the unit.
  const malformed = numberProblem(point.setpoint);
  if (malformed !== null) return malformed;
  const n = plainNumber(text);
  const refused = `is "${point.setpoint.trim()}"${n !== null && point.units ? ` ${point.units}` : ""}, which can't be read as a ${KINDS[setting.kind].label.toLowerCase()}`;
  try {
    if (n === null) return parseMeasure(text, setting.kind);
    const units = withoutRh(point.units.trim());
    const unit = units === "" ? setting.unit : findUnit(units, setting.kind);
    return unit === null ? refused : measure(setting.kind, n, unit);
  } catch (e) {
    if (e instanceof UnitError) return refused;
    throw e;
  }
}

/** Why a setting's written value can't be used, in words. Null when it can, or when nothing is written. */
export function settingProblem(point: Pick<ControlPoint, "purpose" | "setpoint" | "units">): string | null {
  if (point.setpoint.trim() === "") return null;
  const setting = unitControlDef(point.purpose);
  if (!setting) return NUMBER_PURPOSES.has(point.purpose) ? numberProblem(point.setpoint) : null;
  const value = readSetpoint(point, setting);
  return typeof value === "string" ? value : controlProblem(setting.id, value);
}

export function unitControlSettings(elements: Elements, unitId: string): readonly SequenceControlSetting[] | null {
  if (!unitFactsOf(elements, unitId)) return null;
  const out: SequenceControlSetting[] = [];
  for (const [purpose, { point }] of unitPointsOf(elements, unitId).byPurpose) {
    const setting = unitControlDef(purpose);
    if (!setting) continue;
    const recordId = asElementId(String(point.id));
    if (point.setpoint.trim() === "") {
      out.push({ id: setting.id, value: null, recordId });
      continue;
    }
    const value = readSetpoint(point, setting);
    const problem = settingProblem(point);
    out.push(problem === null && typeof value !== "string" ? { id: setting.id, value, recordId } : { id: setting.id, value: null, problem: problem ?? "", recordId });
  }
  return out.length > 0 ? out : null;
}
