// SPDX-License-Identifier: Apache-2.0
export { CONTAMINANTS, IAQP_EDITIONS, IAQP_LIMIT_SETS, type ContaminantRow, type IaqpEdition, type IaqpLimitSet } from "./contaminants";
export { IAQ_DESIGN_CATALOG_ROW, IAQ_DESIGN_TYPE, iaqDesignSchema, type IaqDesign, type IaqDesignInput } from "./design";
export { evaluateIaq, iaqFigure, type IaqContaminantResult, type IaqOutcome, type IaqResult, type IaqSystem } from "./evaluate";
export { INDOOR_AIR_QUALITY_CALCS, indoorAirQualityCalc, indoorAirQualityOf, type IaqCalcDetail } from "./plugin";
export type { IaqTable, IaqTables } from "./tables";
