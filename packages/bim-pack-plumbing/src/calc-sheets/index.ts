import type { CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { ACID_NEUTRALIZATION_TEMPLATE } from "./acid-neutralization";
import { APPLIANCE_VENT_TEMPLATE } from "./appliance-vent";
import { BOOSTER_PUMP_SIZING_TEMPLATE } from "./booster-pump-sizing";
import { COMBUSTION_AIR_TEMPLATE } from "./combustion-air";
import { COMPRESSED_AIR_RECEIVER_TEMPLATE } from "./compressed-air-receiver";
import { DHW_RECIRC_TEMPLATE } from "./dhw-recirc";
import { EXPANSION_TANK_TEMPLATE } from "./expansion-tank";
import { EXPANSION_TANK_SIZING_TEMPLATE } from "./expansion-tank-sizing";
import { FIRE_HYDRAULICS_TEMPLATE } from "./fire-hydraulics";
import { FIRE_PUMP_NFPA20_TEMPLATE } from "./fire-pump-nfpa20";
import { GAS_SIZING_TEMPLATE } from "./gas-sizing";
import { GREASE_INTERCEPTOR_TEMPLATE } from "./grease-interceptor";
import { HOT_WATER_LOOP_TEMPLATE } from "./hot-water-loop";
import { MEDGAS_PIPE_SIZING_TEMPLATE } from "./medgas-pipe-sizing";
import { OIL_INTERCEPTOR_TEMPLATE } from "./oil-interceptor";
import { OUTFALL_AUDIT_TEMPLATE } from "./outfall-audit";
import { PRV_WATER_HAMMER_TEMPLATE } from "./prv-water-hammer";
import { RAINWATER_HARVESTING_TEMPLATE } from "./rainwater-harvesting";
import { ROOF_DRAINAGE_TEMPLATE } from "./roof-drainage";
import { SANITARY_SIZING_TEMPLATE } from "./sanitary-sizing";
import { SUMP_EJECTOR_PUMP_TEMPLATE } from "./sump-ejector-pump";
import { WATER_HEATER_SIZING_TEMPLATE } from "./water-heater-sizing";
import { WATER_PRESSURE_LOSS_TEMPLATE } from "./water-pressure-loss";

export * from "./acid-neutralization";
export * from "./appliance-vent";
export * from "./booster-pump-sizing";
export * from "./combustion-air";
export * from "./compressed-air-receiver";
export * from "./dhw-recirc";
export * from "./expansion-tank";
export * from "./expansion-tank-sizing";
export * from "./fire-hydraulics";
export * from "./fire-pump-nfpa20";
export * from "./gas-sizing";
export * from "./grease-interceptor";
export * from "./hot-water-loop";
export * from "./medgas-pipe-sizing";
export * from "./oil-interceptor";
export * from "./outfall-audit";
export * from "./prv-water-hammer";
export * from "./rainwater-harvesting";
export * from "./roof-drainage";
export * from "./sanitary-sizing";
export * from "./sump-ejector-pump";
export * from "./water-heater-sizing";
export * from "./water-pressure-loss";

/** Plumbing and gas's calculation sheets, in Insert › Calculation order. Ids are stored on placed sheets: frozen. */
export const PLUMBING_CALC_SHEET_TEMPLATES: readonly CalcSheetTemplateRow[] = [
  GAS_SIZING_TEMPLATE,
  WATER_PRESSURE_LOSS_TEMPLATE,
  GREASE_INTERCEPTOR_TEMPLATE,
  OUTFALL_AUDIT_TEMPLATE,
  SANITARY_SIZING_TEMPLATE,
  COMBUSTION_AIR_TEMPLATE,
  ROOF_DRAINAGE_TEMPLATE,
  APPLIANCE_VENT_TEMPLATE,
  EXPANSION_TANK_TEMPLATE,
  HOT_WATER_LOOP_TEMPLATE,
  FIRE_HYDRAULICS_TEMPLATE,
  EXPANSION_TANK_SIZING_TEMPLATE,
  WATER_HEATER_SIZING_TEMPLATE,
  BOOSTER_PUMP_SIZING_TEMPLATE,
  FIRE_PUMP_NFPA20_TEMPLATE,
  MEDGAS_PIPE_SIZING_TEMPLATE,
  RAINWATER_HARVESTING_TEMPLATE,
  PRV_WATER_HAMMER_TEMPLATE,
  DHW_RECIRC_TEMPLATE,
  SUMP_EJECTOR_PUMP_TEMPLATE,
  OIL_INTERCEPTOR_TEMPLATE,
  ACID_NEUTRALIZATION_TEMPLATE,
  COMPRESSED_AIR_RECEIVER_TEMPLATE,
];
