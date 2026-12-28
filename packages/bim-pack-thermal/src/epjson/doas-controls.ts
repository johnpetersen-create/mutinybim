// SPDX-License-Identifier: Apache-2.0

/** Rated coil inputs are at EnergyPlus rating conditions, before curve modifiers.
 * Supply and dew point are separate targets. Reheat is recovered heat, not purchased fuel. */
export interface DoasControls {
  readonly airflowM3s: number;
  readonly selectionAirflowM3s: number;
  readonly supplyC: number;
  readonly dewPointC: number;
  readonly coolingW: number;
  readonly sensibleHeatRatio: number;
  readonly lowSpeedFraction: number;
  readonly reheatLimitW: number;
  readonly recoveryFraction: number;
  readonly heatPumpW: number;
  readonly heatingCop: number;
  readonly heatingBelowC: number;
  readonly compressorLockoutC: number;
  readonly trimW: number;
}

/** A bad script option must not silently run an uncontrolled simulation. */
export function doasControlIds(controls?: Readonly<Record<string, DoasControls>>): string[] {
  if (controls === undefined) return [];
  if (controls === null || typeof controls !== "object" || Array.isArray(controls)) {
    throw new Error("DOAS controls must be an object keyed by part ID.");
  }
  return Object.keys(controls);
}

export function checkDoasControls(c: DoasControls, unit: string): string[] {
  const positive = [c.airflowM3s, c.selectionAirflowM3s, c.coolingW, c.reheatLimitW, c.heatPumpW, c.heatingCop, c.trimW];
  const fractions = [c.sensibleHeatRatio, c.lowSpeedFraction, c.recoveryFraction];
  const temperatures = [c.supplyC, c.dewPointC, c.heatingBelowC, c.compressorLockoutC];
  if (positive.some(x => !Number.isFinite(x) || x <= 0)
    || fractions.some(x => !Number.isFinite(x) || x < 0 || x > 1)
    || c.lowSpeedFraction <= 0 || c.lowSpeedFraction >= 1 || c.sensibleHeatRatio < 0.5
    || temperatures.some(x => !Number.isFinite(x) || x < -80 || x > 80)
    || c.dewPointC < 5.5 || c.dewPointC > c.supplyC || c.compressorLockoutC >= c.heatingBelowC) {
    throw new Error(`Invalid DOAS ratings, fractions, or temperature limits for ${unit}.`);
  }
  const warnings = [`${unit}: two-speed DX approximation. Recovered condenser heat is reported separately from purchased energy.`];
  if (Math.abs(c.airflowM3s / c.selectionAirflowM3s - 1) > 0.001) {
    warnings.push(`${unit}: design airflow ${c.airflowM3s} m³/s differs from selection ${c.selectionAirflowM3s} m³/s. Verify fan, cooling and moisture removal at design flow.`);
  }
  return warnings;
}

interface DoasPath {
  readonly name: string;
  readonly index: number;
  readonly inlet: string;
  readonly cold: string;
  readonly outlet: string;
  readonly schedule: string;
  readonly heatingSchedule: string;
  readonly trimSchedule: string;
  readonly coolingSchedule: string;
  readonly coolingCoil: Record<string, unknown>;
  readonly heatingCurves: { capacity: string; eir: string; defrost: string };
}

/** Shared by direct supply branches and central outdoor-air equipment lists.
 * The caller owns the fan, availability, distribution and fan heat compensation. */
export function writeDoasControls(
  c: DoasControls, path: DoasPath,
  put: (kind: string, name: string, fields: Record<string, unknown>) => void,
) {
  const { name, inlet, cold, outlet, schedule, coolingSchedule, coolingCoil, heatingCurves } = path;
  const dx = name + "_CoolingCoil_DX";
  const hp = name + "_HeatPump";
  const reclaimed = name + "_ReheatOut";
  const pumped = name + "_HeatPumpOut";
  const warm = name + "_HeatingCoil_Electric";
  const limit = name + "_HumidityLimit";
  const cool = name + "_CoolEnable";
  const heat = name + "_HeatEnable";
  const p = "Doas" + path.index + "_";
  const recovered = name + "_Reclaim";
  const low = c.lowSpeedFraction;
  put("Coil:Cooling:DX:TwoSpeed", dx, {
    ...coolingCoil, air_inlet_node_name: inlet, air_outlet_node_name: cold, availability_schedule_name: cool,
    high_speed_gross_rated_total_cooling_capacity: c.coolingW, high_speed_rated_air_flow_rate: c.airflowM3s,
    low_speed_gross_rated_total_cooling_capacity: c.coolingW * low, low_speed_rated_air_flow_rate: c.airflowM3s * low,
    high_speed_rated_sensible_heat_ratio: c.sensibleHeatRatio, low_speed_gross_rated_sensible_heat_ratio: c.sensibleHeatRatio,
  });
  put("CoilSystem:Cooling:DX", dx + "_System", {
    availability_schedule_name: cool, dx_cooling_coil_system_inlet_node_name: inlet,
    dx_cooling_coil_system_outlet_node_name: cold, dx_cooling_coil_system_sensor_node_name: cold,
    cooling_coil_object_type: "Coil:Cooling:DX:TwoSpeed", cooling_coil_name: dx,
    use_outdoor_air_dx_cooling_coil: "Yes", dehumidification_control_type: "CoolReheat",
    run_on_latent_load: "Yes", run_on_sensible_load: "Yes", outdoor_air_dx_cooling_coil_leaving_minimum_air_temperature: 5.5,
  });
  // The DX desuperheater only supports recovery through 30%. A single-stream sensible coil
  // transfers the available condenser heat without booking a fuel purchase, at any selected fraction.
  put("Coil:UserDefined", recovered, {
    number_of_air_connections: 1, air_connection_1_inlet_node_name: cold, air_connection_1_outlet_node_name: reclaimed,
    model_setup_and_sizing_program_calling_manager_name: p + "ReheatManager",
    overall_model_simulation_program_calling_manager_name: p + "ReheatManager",
  });
  put("Coil:Heating:DX:SingleSpeed", hp, {
    air_inlet_node_name: reclaimed, air_outlet_node_name: pumped, availability_schedule_name: heat,
    gross_rated_heating_capacity: c.heatPumpW, gross_rated_heating_cop: c.heatingCop, rated_air_flow_rate: c.airflowM3s,
    heating_capacity_function_of_temperature_curve_name: heatingCurves.capacity,
    energy_input_ratio_function_of_temperature_curve_name: heatingCurves.eir,
    heating_capacity_function_of_flow_fraction_curve_name: coolingCoil.total_cooling_capacity_function_of_flow_fraction_curve_name,
    energy_input_ratio_function_of_flow_fraction_curve_name: coolingCoil.energy_input_ratio_function_of_flow_fraction_curve_name,
    part_load_fraction_correlation_curve_name: coolingCoil.part_load_fraction_correlation_curve_name,
    defrost_energy_input_ratio_function_of_temperature_curve_name: heatingCurves.defrost,
    minimum_outdoor_dry_bulb_temperature_for_compressor_operation: c.compressorLockoutC,
    defrost_control: "OnDemand", defrost_strategy: "ReverseCycle",
  });
  put("CoilSystem:Heating:DX", hp + "_System", {
    availability_schedule_name: heat, heating_coil_object_type: "Coil:Heating:DX:SingleSpeed", heating_coil_name: hp,
  });
  put("Coil:Heating:Electric", warm, {
    availability_schedule_name: path.trimSchedule, efficiency: 1, nominal_capacity: c.trimW,
    air_inlet_node_name: pumped, air_outlet_node_name: outlet, temperature_setpoint_node_name: outlet,
  });
  put("Schedule:Constant", limit, { schedule_type_limits_name: "Fraction", hourly_value: 0.008 });
  for (const key of [cool, heat]) put("Schedule:Constant", key, { schedule_type_limits_name: "Fraction", hourly_value: 0 });
  put("SetpointManager:Scheduled", name + "_Dry", {
    control_variable: "MaximumHumidityRatio", schedule_name: limit, setpoint_node_or_nodelist_name: cold,
  });

  // EMS identifiers must not contain marks, spaces or user-supplied expressions.
  function sensor(id: string, key: string, variable: string) {
    put("EnergyManagementSystem:Sensor", p + id, {
      output_variable_or_output_meter_index_key_name: key, output_variable_or_output_meter_name: variable,
    });
  }
  function actuator(id: string, key: string, outletControl?: string) {
    put("EnergyManagementSystem:Actuator", p + id, {
      actuated_component_unique_name: key, actuated_component_type: outletControl ? "Air Connection 1" : "Schedule:Constant",
      actuated_component_control_type: outletControl ?? "Schedule Value",
    });
  }
  function program(id: string, point: string, lines: string[]) {
    put("EnergyManagementSystem:Program", p + id, { lines: lines.map(program_line => ({ program_line })) });
    put("EnergyManagementSystem:ProgramCallingManager", p + id + "Manager", {
      energyplus_model_calling_point: point, programs: [{ program_name: p + id }],
    });
  }
  sensor("heatingAvailable", path.heatingSchedule, "Schedule Value");
  sensor("unitAvailable", schedule, "Schedule Value");
  sensor("available", coolingSchedule, "Schedule Value");
  sensor("pressure", "Environment", "Site Outdoor Air Barometric Pressure");
  sensor("db", "Environment", "Site Outdoor Air Drybulb Temperature");
  sensor("dp", "Environment", "Site Outdoor Air Dewpoint Temperature");
  for (const [id, property] of [["cold", "Temperature"], ["flow", "Mass Flow Rate"], ["w", "Humidity Ratio"], ["cp", "Specific Heat"]]) {
    put("EnergyManagementSystem:InternalVariable", p + id, {
      internal_data_index_key_name: recovered, internal_data_type: "Inlet " + property + " for Air Connection 1",
    });
  }
  sensor("target", outlet, "System Node Setpoint Temperature");
  sensor("cooling", dx, "Cooling Coil Total Cooling Rate");
  sensor("power", dx, "Cooling Coil Electricity Rate");
  actuator("humidity", limit);
  actuator("cool", cool);
  actuator("heat", heat);
  actuator("set", recovered, "Outlet Temperature");
  actuator("outW", recovered, "Outlet Humidity Ratio");
  actuator("outFlow", recovered, "Mass Flow Rate");
  put("EnergyManagementSystem:OutputVariable", recovered + " Recovered Heat Rate", {
    ems_variable_name: "qRecovered", ems_program_or_subroutine_name: p + "Reheat",
    type_of_data_in_variable: "Averaged", update_frequency: "SystemTimestep", units: "W",
  });
  program("Mode", "BeginTimestepBeforePredictor", [
    `SET ${p}humidity = @WFnTdpPb ${c.dewPointC} ${p}pressure`,
    `SET ${p}heat = 0`, `SET ${p}cool = 0`,
    `IF ${p}unitAvailable > 0`,
    `SET ${p}cool = ${p}available`,
    `IF ${p}dp <= ${c.dewPointC}`, `IF ${p}db < ${c.heatingBelowC}`,
    `SET ${p}cool = 0`, `SET ${p}heat = ${p}heatingAvailable`, "ENDIF", "ENDIF", "ENDIF",
  ]);
  program("Reheat", "UserDefinedComponentModel", [
    `SET ${p}outW = ${p}w`, `SET ${p}outFlow = ${p}flow`,
    `SET ${p}set = ${p}cold`, "SET qRecovered = 0",
    `IF ${p}dp > ${c.dewPointC}`, `IF ${p}flow > 0.0001`, `IF ${p}cooling > 0`,
    `IF ${p}target > ${p}cold`,
    `SET qRejected = (${p}cooling + ${p}power) * ${c.recoveryFraction}`,
    `SET qAvailable = @Min ${c.reheatLimitW} qRejected`,
    `SET capacityRate = ${p}flow * ${p}cp`,
    `SET qDemand = capacityRate * (${p}target - ${p}cold)`,
    "SET qRecovered = @Min qDemand qAvailable",
    `SET ${p}set = ${p}cold + (qRecovered / capacityRate)`,
    "ENDIF", "ENDIF", "ENDIF", "ENDIF",
  ]);
  const chain = [
    ["CoilSystem:Cooling:DX", dx + "_System", inlet, cold],
    ["Coil:UserDefined", recovered, cold, reclaimed],
    ["CoilSystem:Heating:DX", hp + "_System", reclaimed, pumped],
    ["Coil:Heating:Electric", warm, pumped, outlet],
  ] as const;
  return {
    setpointNodes: [cold, pumped, outlet],
    components: chain.map(([component_object_type, component_name, component_inlet_node_name, component_outlet_node_name]) =>
      ({ component_object_type, component_name, component_inlet_node_name, component_outlet_node_name })),
  };
}
