import type { CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { GAS_SIZING_TEMPLATE } from "./gas-sizing";
import { GREASE_INTERCEPTOR_TEMPLATE } from "./grease-interceptor";
import { OUTFALL_AUDIT_TEMPLATE } from "./outfall-audit";
import { SANITARY_SIZING_TEMPLATE } from "./sanitary-sizing";
import { WATER_PRESSURE_LOSS_TEMPLATE } from "./water-pressure-loss";

export * from "./gas-sizing";
export * from "./water-pressure-loss";
export * from "./grease-interceptor";
export * from "./outfall-audit";
export * from "./sanitary-sizing";

/** Plumbing and gas's calculation sheets, in Insert › Calculation order. Ids are stored on placed sheets: frozen. */
export const PLUMBING_CALC_SHEET_TEMPLATES: readonly CalcSheetTemplateRow[] = [GAS_SIZING_TEMPLATE, WATER_PRESSURE_LOSS_TEMPLATE, GREASE_INTERCEPTOR_TEMPLATE, OUTFALL_AUDIT_TEMPLATE, SANITARY_SIZING_TEMPLATE];
