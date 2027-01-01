// SPDX-License-Identifier: Apache-2.0

import type { PackParameterSet } from "@permitzip/bim-kernel";
import { AIRFLOW_KEY } from "../kinds";

export const CLEAR_WIDTH = "mechanical.clear_width";
export const CLEAR_DEPTH = "mechanical.clear_depth";
export const EFFECTIVE_AREA = "mechanical.effective_area";
export const SUPPLY_TEMPERATURE = "mechanical.supply_temperature";

/**
 * An air terminal's design airflow as one parameter, `mechanical.airflow`,
 * on the `mep.air_terminal` class: the key this add-on's own terminal kind
 * already keeps (`kinds.ts`), now also on library parts (grilles, diffusers,
 * registers) whose type has no `airflow` parameter. It carries the air
 * services' load (`load.cfm`), so a part whose duct connector declares no
 * flow of its own puts this value on the run it connects to, the run's
 * sizing reads it, and the air device schedule's CFM column shows it.
 */
export const MECHANICAL_AIR_TERMINAL_PARAMETER_SET: PackParameterSet = {
  id: "mechanical.air_terminal",
  label: "Air terminal",
  parameters: [
    {
      key: AIRFLOW_KEY,
      label: "Design airflow",
      classes: ["mep.air_terminal"],
      valueType: "quantity",
      kind: "flow_air",
      unit: "cfm",
      group: "Mechanical",
      description: "The air terminal's design airflow. A part whose duct connector has no airflow of its own carries this value up the duct run it connects to.",
      connectorLoad: "load.cfm",
      connectorLoadParam: "airflow",
    },
    {
      key: CLEAR_WIDTH, label: "Clear discharge width", classes: ["mep.air_terminal"],
      valueType: "quantity", kind: "length", unit: "mm", group: "Mechanical",
      description: "Effective opening along the terminal's local X axis, centered on the face. Excludes frame and obstructions.",
    },
    {
      key: CLEAR_DEPTH, label: "Clear discharge depth", classes: ["mep.air_terminal"],
      valueType: "quantity", kind: "length", unit: "mm", group: "Mechanical",
      description: "Effective opening along the terminal's local Y axis, centered on the face. Excludes frame and obstructions.",
    },
    {
      key: EFFECTIVE_AREA, label: "Effective air opening area", classes: ["mep.air_terminal"],
      valueType: "quantity", kind: "area", unit: "m2", group: "Mechanical",
      description: "Documented effective flow area. On a square ceiling terminal without clear dimensions, room CFD uses a centered square of this area.",
    },
    {
      key: SUPPLY_TEMPERATURE, label: "Supply air temperature", classes: ["mep.air_terminal", "mep.mechanical_equipment"],
      valueType: "quantity", kind: "temperature", unit: "degC", group: "Mechanical",
      description: "Operating dry-bulb temperature of the delivered air. A supply terminal can state its downstream condition after local reheat.",
    },
  ],
};
