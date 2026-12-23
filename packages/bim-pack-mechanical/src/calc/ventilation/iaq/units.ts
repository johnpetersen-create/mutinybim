// SPDX-License-Identifier: Apache-2.0
import { convert } from "@permitzip/bim-units";

/**
 * Units for the contaminant balance. A concentration times an airflow in m³/h
 * must be an emission, so everything is solved in one contaminant's own
 * concentration unit times m³/h: µg/m³ × m³/h = µg/h, ppm × m³/h = mL/h of gas.
 * Mass and volume of a gas are related at 25 °C and 1 atm (24.45 L/mol).
 */

export const CONCENTRATION_UNITS = ["ug/m3", "ppm", "ppb"] as const;
export type ConcentrationUnit = (typeof CONCENTRATION_UNITS)[number];

/** An emission from one source, one person or a room. Volumes are of the pure gas. */
export const EMISSION_UNITS = ["ug/h", "mg/h", "L/s", "L/h", "cfm"] as const;
export type EmissionUnit = (typeof EMISSION_UNITS)[number];

export const AREA_EMISSION_UNITS = ["ug/h/m2", "mg/h/m2", "ug/h/ft2", "mg/h/ft2"] as const;
export type AreaEmissionUnit = (typeof AREA_EMISSION_UNITS)[number];

/** L/mol of an ideal gas at 25 °C and 1 atm. */
export const MOLAR_VOLUME_L = 24.45;

export const CONCENTRATION_LABEL: Readonly<Record<ConcentrationUnit, string>> = { "ug/m3": "µg/m³", ppm: "ppm", ppb: "ppb" };



export const cfmToM3h = (cfm: number): number => convert(cfm, "cfm", "m3/h");
export const m3hToCfm = (m3h: number): number => convert(m3h, "m3/h", "cfm");

const isMass = (unit: EmissionUnit): unit is "ug/h" | "mg/h" => unit === "ug/h" || unit === "mg/h";

/**
 * One unit of `unit` as (concentration unit) × m³/h, or null when mass and
 * volume can't be related because the contaminant has no molar mass (particles).
 */
export function emissionFactor(unit: EmissionUnit, conc: ConcentrationUnit, molarMass: number | null): number | null {
  const ugPerPpmM3 = molarMass === null ? null : (molarMass / MOLAR_VOLUME_L) * 1000;
  if (isMass(unit)) {
    const ug = unit === "mg/h" ? 1000 : 1;
    if (conc === "ug/m3") return ug;
    return ugPerPpmM3 === null ? null : (ug / ugPerPpmM3) * (conc === "ppb" ? 1000 : 1);
  }
  const m3h = unit === "cfm" ? cfmToM3h(1) : unit === "L/s" ? convert(1, "L/s", "m3/h") : 0.001;
  const ppm = m3h * 1e6;
  if (conc === "ug/m3") return ugPerPpmM3 === null ? null : ppm * ugPerPpmM3;
  return conc === "ppb" ? ppm * 1000 : ppm;
}

/** The mass or volume part of an area emission, and how many of its areas are in one ft². */
export function areaEmission(unit: AreaEmissionUnit): { readonly unit: "ug/h" | "mg/h"; readonly perFt2: number } {
  return { unit: unit.startsWith("mg") ? "mg/h" : "ug/h", perFt2: unit.endsWith("ft2") ? 1 : convert(1, "ft2", "m2") };
}
