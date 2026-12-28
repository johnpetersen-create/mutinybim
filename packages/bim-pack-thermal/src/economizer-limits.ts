// SPDX-License-Identifier: Apache-2.0
import { measure } from "@permitzip/bim-units";
import { ECONOMIZER_LIMIT_PARAMS, unitHighLimit, type EconomizerHighLimit, type UnitSections } from "./epjson/unit-sections";
import { settleControl, type OwnControlSetting, type SequenceControlSetting, type SettledControl, type UnitControlId } from "./unit-controls";

/**
 * The outdoor conditions a unit's free cooling closes above, read from its own
 * data and its sequence of operation together. The energy export, the
 * operating model, the printed sequence and the energy code check all read
 * them here, so they use the same value and see the same disagreement.
 */

/** What free cooling closes above: outdoor dry bulb, then outdoor enthalpy. */
export const ECONOMIZER_LIMITS = ["economizer.high_limit", "economizer.high_limit_enthalpy"] as const satisfies readonly UnitControlId[];

export interface SettledEconomizerLimits {
  readonly dryBulb: SettledControl;
  readonly enthalpy: SettledControl;
}

/** `part` reads a parameter of the part; `sequence` is what the unit's sequence of operation states (`sequenceControlSettings`). */
export function settleEconomizerLimits(sections: UnitSections, part: (name: string) => unknown, sequence: readonly SequenceControlSetting[]): SettledEconomizerLimits {
  const settle = (key: keyof EconomizerHighLimit, id: UnitControlId): SettledControl => {
    const from = ECONOMIZER_LIMIT_PARAMS[key];
    const stated = unitHighLimit(sections, part, key);
    const own: OwnControlSetting = stated === null ? null : "invalid" in stated
      ? { invalid: `The unit states an invalid ${from}. Correct the stated control limit.`, from }
      : { value: key === "dryBulbF" ? measure("temperature", stated.value, "degF") : measure("specific_enthalpy", stated.value, "Btu/lb"), from };
    return settleControl(id, own, sequence.find((s) => s.id === id));
  };
  return { dryBulb: settle("dryBulbF", ECONOMIZER_LIMITS[0]), enthalpy: settle("enthalpyBtuLb", ECONOMIZER_LIMITS[1]) };
}
