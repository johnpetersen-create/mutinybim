// SPDX-License-Identifier: Apache-2.0

import type { BimElement, PackParameter, PackParameterSet } from "@permitzip/bim-kernel";

/**
 * Two ventilation inputs an engineer sets and has to justify, kept in the
 * model beside the thing they describe instead of being typed into each
 * calculation:
 *
 * - a space's zone air distribution effectiveness Ez, for cooling supply and
 *   for heating supply, each with its reason;
 * - a serving unit's occupant diversity D = Ps / ΣPz, with its reason.
 *
 * Nothing stored reads as before: Ez 1.0 and D 1.0.
 */

export const EZ_COOLING_KEY = "mechanical.ez_cooling";
export const EZ_COOLING_REASON_KEY = "mechanical.ez_cooling_reason";
export const EZ_HEATING_KEY = "mechanical.ez_heating";
export const EZ_HEATING_REASON_KEY = "mechanical.ez_heating_reason";
export const OCCUPANT_DIVERSITY_KEY = "mechanical.occupant_diversity";
export const OCCUPANT_DIVERSITY_REASON_KEY = "mechanical.occupant_diversity_reason";

const PSET = "MutinyBIM_Ventilation";
const ratio = (key: string, label: string, classes: readonly string[], property: string, description: string): PackParameter => ({ key, label, classes, valueType: "quantity", kind: "ratio", unit: "1", group: "Ventilation", ifc: { pset: PSET, property }, description });
const reason = (key: string, label: string, classes: readonly string[], property: string, description: string): PackParameter => ({ key, label, classes, valueType: "text", maxLength: 400, group: "Ventilation", ifc: { pset: PSET, property }, description });

const SPACE = ["gen.space"];
const UNIT = ["mep.mechanical_equipment"];

export const MECHANICAL_VENTILATION_INPUTS_PARAMETER_SET: PackParameterSet = {
  id: "mechanical.ventilation_inputs",
  label: "Ventilation inputs",
  parameters: [
    ratio(EZ_COOLING_KEY, "Ez, cooling supply", SPACE, "EzCooling", "Zone air distribution effectiveness while supplying cool air, 0.5 to 1.2. Needs its reason. Not stored: 1.0."),
    reason(EZ_COOLING_REASON_KEY, "Ez cooling reason", SPACE, "EzCoolingReason", "The air distribution configuration the cooling Ez is for, and the table row it comes from."),
    ratio(EZ_HEATING_KEY, "Ez, heating supply", SPACE, "EzHeating", "Zone air distribution effectiveness while supplying warm air, 0.5 to 1.2. Needs its reason. Not stored: 1.0."),
    reason(EZ_HEATING_REASON_KEY, "Ez heating reason", SPACE, "EzHeatingReason", "The air distribution configuration the heating Ez is for, and the table row it comes from."),
    ratio(OCCUPANT_DIVERSITY_KEY, "Occupant diversity (D)", UNIT, "OccupantDiversity", "The most people the system serves at once over the sum of its zones' people, above 0 and at most 1. Needs its reason. Not stored: 1.0."),
    reason(OCCUPANT_DIVERSITY_REASON_KEY, "Occupant diversity reason", UNIT, "OccupantDiversityReason", "How the system's peak population was found."),
  ],
};

/** A number kept with its reason. `reason` is "" when none was given; the reader decides what that means. */
export interface StoredWithReason {
  readonly value: number;
  readonly reason: string;
}

function storedPair(el: BimElement, valueKey: string, reasonKey: string): StoredWithReason | null {
  const values: Readonly<Record<string, unknown>> = "values" in el && el.values && typeof el.values === "object" ? { ...el.values } : {};
  const value = values[valueKey];
  if (typeof value !== "number") return null;
  const why = values[reasonKey];
  return { value, reason: typeof why === "string" ? why.trim() : "" };
}

/** The occupant diversity stored on a unit, or null. Range and reason are the caller's to check. */
export function storedOccupantDiversity(unit: BimElement): StoredWithReason | null {
  return storedPair(unit, OCCUPANT_DIVERSITY_KEY, OCCUPANT_DIVERSITY_REASON_KEY);
}

export interface StoredEz {
  readonly cooling?: StoredWithReason;
  readonly heating?: StoredWithReason;
}

/** The Ez values stored on a space, or null when it has neither. */
export function storedEz(space: BimElement): StoredEz | null {
  const cooling = storedPair(space, EZ_COOLING_KEY, EZ_COOLING_REASON_KEY);
  const heating = storedPair(space, EZ_HEATING_KEY, EZ_HEATING_REASON_KEY);
  if (!cooling && !heating) return null;
  return { ...(cooling ? { cooling } : {}), ...(heating ? { heating } : {}) };
}
