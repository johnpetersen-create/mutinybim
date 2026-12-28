/**
 * `@permitzip/bim-kernel/lookup`: the rows and helpers a script-reference
 * lookup reads. A lookup runs in a small sealed process, so nothing here may
 * load commands, geometry or a trade.
 */
export { CONNECTOR_END_TYPE_POINT, connectorEndTypeTable, type ConnectorEndTypeItem } from "./connections/end-types";
export { editDistance } from "./edit-distance";
export { isReadonlyArray } from "./is-readonly-array";
export { PART_HOSTING_MODES } from "./part-hosting-modes";
export { SERVICE_LINE_CODE_POINT } from "./routing/service-line-code";
export { SERVICE_POINT, activeServiceRegistry } from "./services/registry";
