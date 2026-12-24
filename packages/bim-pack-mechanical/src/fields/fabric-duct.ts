// SPDX-License-Identifier: Apache-2.0

import type { PackParameterSet } from "@permitzip/bim-kernel";

/**
 * What `mech.fabric_duct_airflow` found for a placed fabric duct, kept on the
 * part so its schedule and Properties show it. Its airflow and the static
 * pressure it needs are not repeated here: they are the terminal's own
 * `mechanical.airflow` and `mechanical.pressure_drop`, which the duct run, its
 * sizing and the duct pressure report already read.
 */
export const FABRIC_DUCT_PARAM = {
  outlets: "mechanical.fabric_outlets",
  outletVelocity: "mechanical.fabric_outlet_velocity",
  unevenness: "mechanical.fabric_airflow_spread",
  throw: "mechanical.fabric_throw",
  throwTo: "mechanical.fabric_throw_to",
  speedAtHeight: "mechanical.fabric_speed_at_height",
  basis: "mechanical.fabric_basis",
} as const;

const classes = ["mep.air_terminal"] as const;
const group = "Fabric duct";
const SOLVED = "Worked out at the airflow in “Pressure drop rated at”. Run the calculation again after changing the airflow.";

export const FABRIC_DUCT_PARAMETER_SET: PackParameterSet = {
  id: "mechanical.fabric_duct",
  label: "Fabric duct",
  parameters: [
    { key: FABRIC_DUCT_PARAM.outlets, label: "Outlets", classes, valueType: "text", maxLength: 200, group, description: "How many outlets, their size and their clock positions, looking from the inlet to the closed end." },
    { key: FABRIC_DUCT_PARAM.outletVelocity, label: "Outlet velocity", classes, valueType: "quantity", kind: "velocity", unit: "ft/min", group, description: `The fastest outlet's airflow over its own area. ${SOLVED}` },
    { key: FABRIC_DUCT_PARAM.unevenness, label: "Outlet airflow spread", classes, valueType: "quantity", kind: "dimensionless", unit: "%", group, description: `The largest outlet less the smallest in a row, over the row's average. ${SOLVED}` },
    { key: FABRIC_DUCT_PARAM.throw, label: "Throw", classes, valueType: "quantity", kind: "length", unit: "ft", group, description: `The longest throw to the velocity in “Throw measured to”, room-temperature air, neighbouring jets merged. ${SOLVED}` },
    { key: FABRIC_DUCT_PARAM.throwTo, label: "Throw measured to", classes, valueType: "quantity", kind: "velocity", unit: "ft/min", group },
    { key: FABRIC_DUCT_PARAM.speedAtHeight, label: "Air speed at height", classes, valueType: "quantity", kind: "velocity", unit: "ft/min", group, description: `The fastest room-temperature air at the height the calculation was asked for. ${SOLVED}` },
    { key: FABRIC_DUCT_PARAM.basis, label: "Coefficients", classes, valueType: "text", maxLength: 200, group, description: "Whether every coefficient has a source, or how many are assumed." },
  ],
};
