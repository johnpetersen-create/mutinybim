// SPDX-License-Identifier: Apache-2.0

import type { PackParameterSet } from "@permitzip/bim-kernel";
import { AIRFLOW_KEY } from "../kinds";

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
  ],
};
