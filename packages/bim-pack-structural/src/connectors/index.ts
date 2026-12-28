// SPDX-License-Identifier: Apache-2.0
export { CONNECTOR_APPLICATIONS, CONNECTOR_CATEGORY, CONNECTOR_CLASS, CONNECTOR_DIRECTIONS, connectorParameters, connectorSettingValues, isConnectorSet, readConnectorSettings, type ConnectionPlace, type ConnectorApplication, type ConnectorConnection, type ConnectorDirection, type ConnectorFastener, type ConnectorProduct, type ConnectorScope, type AnchorageSetting, type ConnectorSettings, type MemberSideSetting, type StatedDemand } from "./connector-settings";
export { capacityFor, connectorChecks, gravityCombinations, type ConnectionPoint, type ConnectorCheck, type ConnectorDemand, type ConnectorIssue, type GravityLb } from "./connector-design";
export { compareConnectors, connectorOptions, connectorPoints, connectorSetOf, connectorSets, type ConnectionRead, type ConnectorComparisonRow, type ConnectorFinding, type ConnectorOption, type ConnectorSetRead, type PlacedPoint } from "./connectors-from-model";
export { CONNECTOR_CHECK_RULE_ID, CONNECTOR_REVIEW_RULE_ID } from "./connector-lint";
export { CONNECTOR_BODY, CONNECTOR_PLAN_GRAPHICS, CONNECTOR_PLAY_VALUES } from "./connector-views";
export { CONNECTOR_SHEET_ID, connectorSheetSpec } from "./connector-sheet";
export { highestLevelOf } from "../json-parts";
export { memberSideOf, type ConnectedMemberSpec, type MemberSideRead } from "./member-side";
export { anchorageOf, type AnchorageRead, type AnchorageSpec } from "./anchorage-side";
export { adoptedProduct, catalogChanges, catalogIssue, catalogUses, CONNECTOR_CATALOG_CATEGORY, CONNECTOR_CATALOG_CLASS, connectorCatalogs, connectorCatalogValues, isConnectorCatalog, readConnectorCatalog, recordDigest, type CatalogChange, type CatalogUse, type ConnectorCatalog, type ConnectorCatalogSource, type ConnectorRecord, type ConnectorRecords } from "./connector-catalog";
export { CONNECTOR_CSV_COLUMNS, connectorRecordsFromCsv, connectorRecordsToCsv, type RefusedRecord } from "./connector-records-csv";
export { CONNECTOR_CATALOG_SHEET_ID, CONNECTOR_COMPARISON_SHEET_ID, connectorCatalogSheetSpec, connectorComparisonSheetSpec } from "./catalog-sheet";
export { capacityWords, fastenerWords } from "./connector-words";
