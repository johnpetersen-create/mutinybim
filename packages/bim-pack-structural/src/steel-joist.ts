// SPDX-License-Identifier: Apache-2.0
import { quantityValues } from "@permitzip/bim-kernel";
import type { PackClass, PackParameterSet } from "@permitzip/bim-pack/runtime";
import { measureIn, type Measure } from "@permitzip/bim-units";

const JOIST = "struct.steel_joist";
const GIRDER = "struct.joist_girder";
export const isSteelJoist = (id: string | undefined) => id === JOIST || id === GIRDER;

// Explicit classes only. A generic imported beam tells us nothing about its web or design loads.
export const STEEL_JOIST_CLASSES: readonly PackClass[] = [
  { id: JOIST, label: "Open-web steel joists", discipline: "structure", parent: "struct.beam", ifc: { exportOnly: true, importsStated: true, import: { rule: "kernel.beam" }, entity: "IfcBeam", predefinedType: "JOIST", typeEntity: "IfcBeamType" }, description: "Coordination envelope of a steel joist with specified uniform gravity loads." },
  { id: GIRDER, label: "Joist girders", discipline: "structure", parent: "struct.beam", ifc: { exportOnly: true, importsStated: true, import: { rule: "kernel.beam" }, entity: "IfcBeam", predefinedType: "USERDEFINED", objectType: "JOIST_GIRDER_ENVELOPE", typeEntity: "IfcBeamType" }, description: "Coordination envelope of a joist girder with specified gravity loads per panel point." },
];

const uniform = { classes: [JOIST], group: "Specified loads", valueType: "quantity", kind: "line_load", unit: "N/m" } as const;
const point = { classes: [GIRDER], group: "Specified loads", valueType: "quantity", kind: "force", unit: "N" } as const;
export const STEEL_JOIST_PARAMETERS: PackParameterSet["parameters"] = [
  { ...uniform, key: "struct.joist_total", label: "Total uniform load", ifc: { pset: "MutinyBIM_Structural", property: "JoistTotalLoad" } },
  { ...uniform, key: "struct.joist_live", label: "Live uniform load", ifc: { pset: "MutinyBIM_Structural", property: "JoistLiveLoad" } },
  { ...point, key: "struct.panel_total", label: "Total load per panel point", ifc: { pset: "MutinyBIM_Structural", property: "PanelPointTotalLoad" } },
  { ...point, key: "struct.panel_live", label: "Live load per panel point", ifc: { pset: "MutinyBIM_Structural", property: "PanelPointLiveLoad" } },
];

/** Coordination inputs only. No inferred section, self-weight, capacity or analytical load. */
export function steelJoistProperties(role: "joist" | "girder", total: Measure, live: Measure) {
  if (role !== "joist" && role !== "girder") throw new Error('Choose role "joist" or "girder".');
  const girder = role === "girder";
  const kind = girder ? "force" : "line_load";
  if (total?.kind !== kind || live?.kind !== kind) {
    throw new Error(girder ? "Give total and live force per panel point, for example in kips." : "Give total and live line loads, for example in plf.");
  }
  const unit = girder ? point.unit : uniform.unit;
  const t = measureIn(total, unit);
  const l = measureIn(live, unit);
  if (!Number.isFinite(t) || !Number.isFinite(l) || t <= 0 || l < 0 || l > t) {
    throw new Error("Give a positive total gravity load and a live load between zero and the total.");
  }
  return {
    classId: girder ? GIRDER : JOIST,
    values: {
      ...quantityValues(girder ? "struct.panel_total" : "struct.joist_total", t, unit),
      ...quantityValues(girder ? "struct.panel_live" : "struct.joist_live", l, unit),
    },
  };
}
