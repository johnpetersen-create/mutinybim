import type { LinkedPlanDisplayRow } from "@permitzip/bim-kernel";
import {
  DEFAULT_DOOR_OPERATION_SYMBOL_MAP,
  DEFAULT_LINKED_DOOR_SYMBOL_CONFIG,
  synthesizeLinkedDoorPlanSymbol,
  type LinkedDoorPlanSymbolConfig,
  type LinkedDoorSymbolKind,
} from "./linked-door-symbol";

export {
  DEFAULT_DOOR_OPERATION_SYMBOL_MAP,
  DEFAULT_LINKED_DOOR_SYMBOL_CONFIG,
  synthesizeLinkedDoorPlanSymbol,
  type LinkedDoorPlanSymbolConfig,
  type LinkedDoorSymbolKind,
};

/**
 * Build a configurable `kernel.linked_plan_display` row for linked IFC doors.
 * Packs or firm configurations can override swing angle, arc segments, leaf
 * style/thickness, jambs, swing side, default operation, or operation-to-symbol
 * mappings via `config` while native IFC FootPrint/Plan curves still win first.
 */
export function createArchitectureDoorDisplayRow(config?: LinkedDoorPlanSymbolConfig): LinkedPlanDisplayRow {
  const symbolConfig: Readonly<Record<string, unknown>> = config
    ? { ...DEFAULT_LINKED_DOOR_SYMBOL_CONFIG, ...config }
    : { ...DEFAULT_LINKED_DOOR_SYMBOL_CONFIG };
  return {
    id: "architecture.doors",
    label: "Doors",
    ifcEntities: ["IFCDOOR", "IFCDOORSTANDARDCASE"],
    drawAs: "symbol",
    cut: true,
    below: true,
    above: false,
    ceilingPlan: true,
    floorUnderlay: true,
    symbolConfig,
    synthesizeSymbol: synthesizeLinkedDoorPlanSymbol,
  };
}

/**
 * How the architect's linked model shows in plans (`kernel.linked_plan_display`):
 * walls and the rest of the building cut where the plane passes and seen below
 * it; doors and furniture by the exporter's plan symbol (with dynamic,
 * configurable 2D swing/operation synthesis when 3D-only IFC doors omit FootPrint
 * curves); floors and roofs seen below only (everything stands on them);
 * ceilings in ceiling plans only.
 */
export const ARCHITECTURE_LINKED_PLAN_DISPLAY: readonly LinkedPlanDisplayRow[] = [
  {
    id: "architecture.walls",
    label: "Walls, windows, railings and stairs",
    ifcEntities: ["IFCWALL", "IFCWALLSTANDARDCASE", "IFCCURTAINWALL", "IFCWINDOW", "IFCWINDOWSTANDARDCASE", "IFCRAILING", "IFCSTAIR", "IFCSTAIRFLIGHT"],
    drawAs: "body",
    cut: true,
    below: true,
    above: false,
    ceilingPlan: true,
    floorUnderlay: true,
  },
  createArchitectureDoorDisplayRow(),
  {
    id: "architecture.furniture",
    label: "Furniture, casework and generic models",
    ifcEntities: ["IFCFURNITURE", "IFCFURNISHINGELEMENT", "IFCBUILDINGELEMENTPROXY"],
    drawAs: "symbol",
    cut: true,
    below: true,
    above: false,
    ceilingPlan: true,
    floorUnderlay: true,
  },
  {
    id: "architecture.floors",
    label: "Floors and roofs",
    ifcEntities: ["IFCSLAB", "IFCROOF"],
    drawAs: "body",
    cut: false,
    below: true,
    above: false,
    ceilingPlan: false,
    floorUnderlay: false,
    occludes: false,
  },
  {
    id: "architecture.ceilings",
    label: "Ceilings",
    ifcEntities: ["IFCCOVERING"],
    drawAs: "body",
    cut: true,
    below: false,
    above: false,
    ceilingPlan: true,
    floorUnderlay: false,
    footprintOverlay: true,
  },
];
