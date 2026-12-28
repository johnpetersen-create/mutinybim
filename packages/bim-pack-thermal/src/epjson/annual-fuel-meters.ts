// SPDX-License-Identifier: Apache-2.0

// EnergyPlus 26.1 fuel names shared by monthly meter requests and CSV imports.
// Natural gas has its own summary subtotal. District steam is purchased heat.
export const NON_GAS_FUELS = [
  "Propane", "Diesel", "Gasoline", "Coal", "FuelOilNo1", "FuelOilNo2", "OtherFuel1", "OtherFuel2",
] as const;

/** One requested monthly meter per end use and fuel. Both heating fuels populate one report field. */
export const MONTHLY_END_USE_METERS = [
  { name: "Cooling:Electricity", field: "coolingKwh" },
  { name: "Heating:Electricity", field: "heatingKwh" },
  { name: "Heating:NaturalGas", field: "heatingKwh" },
  { name: "InteriorLights:Electricity", field: "lightingKwh" },
  { name: "InteriorEquipment:Electricity", field: "equipmentKwh" },
  { name: "Fans:Electricity", field: "fansKwh" },
  { name: "Pumps:Electricity", field: "pumpsKwh" },
] as const;
