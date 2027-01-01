// SPDX-License-Identifier: Apache-2.0
// The room solver uses a Boussinesq reference state. Its port velocities,
// pressure, thermal storage and heat ledger must share the same air properties.
// These are specific to this solver. EnergyPlus still computes its own air state.
export const DENSITY_KG_M3 = 1.2;
export const SPECIFIC_HEAT_J_KG_K = 1005;
export const ENTHALPY_DATUM_K = 293.15;

export function referenceFlowM3s(massFlowKgS) {
  return massFlowKgS / DENSITY_KG_M3;
}

// Keep the sign of the mass crossing the face. A balanced room cancels the datum.
export function sensibleHeatJ(massKg, temperatureK) {
  return SPECIFIC_HEAT_J_KG_K * massKg * (temperatureK - ENTHALPY_DATUM_K);
}
