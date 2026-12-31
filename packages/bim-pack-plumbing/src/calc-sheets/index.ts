import type { CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { ACID_NEUTRALIZATION_TEMPLATE } from "./acid-neutralization";
import { EXPANSION_TANK_TEMPLATE } from "./expansion-tank";
import { APPLIANCE_VENT_TEMPLATE } from "./appliance-vent";
import { COMBUSTION_AIR_TEMPLATE } from "./combustion-air";
import { FIRE_HYDRAULICS_TEMPLATE } from "./fire-hydraulics";
import { HOT_WATER_LOOP_TEMPLATE } from "./hot-water-loop";
import { GAS_SIZING_TEMPLATE } from "./gas-sizing";
import { GREASE_INTERCEPTOR_TEMPLATE } from "./grease-interceptor";
import { OUTFALL_AUDIT_TEMPLATE } from "./outfall-audit";
import { ROOF_DRAINAGE_TEMPLATE } from "./roof-drainage";
import { SANITARY_SIZING_TEMPLATE } from "./sanitary-sizing";
import { WATER_PRESSURE_LOSS_TEMPLATE } from "./water-pressure-loss";

export * from "./acid-neutralization";
export * from "./expansion-tank";
export * from "./appliance-vent";
export * from "./combustion-air";
export * from "./fire-hydraulics";
export * from "./gas-sizing";
export * from "./hot-water-loop";
export * from "./water-pressure-loss";
export * from "./grease-interceptor";
export * from "./outfall-audit";
export * from "./roof-drainage";
export * from "./sanitary-sizing";

/** Plumbing and gas's calculation sheets, in Insert › Calculation order. Ids are stored on placed sheets: frozen. */
export const PLUMBING_CALC_SHEET_TEMPLATES: readonly CalcSheetTemplateRow[] = [GAS_SIZING_TEMPLATE, WATER_PRESSURE_LOSS_TEMPLATE, GREASE_INTERCEPTOR_TEMPLATE, OUTFALL_AUDIT_TEMPLATE, SANITARY_SIZING_TEMPLATE, COMBUSTION_AIR_TEMPLATE, ROOF_DRAINAGE_TEMPLATE, APPLIANCE_VENT_TEMPLATE, EXPANSION_TANK_TEMPLATE, HOT_WATER_LOOP_TEMPLATE, FIRE_HYDRAULICS_TEMPLATE, ACID_NEUTRALIZATION_TEMPLATE];
