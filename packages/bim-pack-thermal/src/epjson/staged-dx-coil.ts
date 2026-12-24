// SPDX-License-Identifier: Apache-2.0
import type { PerformanceCurve } from "@permitzip/bim-kernel";
import { BTUH_TO_W } from "./hvac-product-data";
import { COOLING_MODE_LABELS, type CoilFitStage } from "./cooling-capacity-table";
import type { HvacDehumidificationSummary } from "./hvac-topology";
import { known } from "./known";
import type { CoolingStagePlan } from "./unit-operation-plan";

/**
 * Writes the staged DX coil of a unit with published capacity: one operating
 * mode for normal cooling and one for each reheat mode, the humidistat that
 * calls for them, and the airflow of each stage. Which stages and modes run is
 * decided in `unit-operation-plan.ts`.
 */

export interface StagedDxCoil {
  readonly coilName: string;
  readonly unitarySystemName: string;
  readonly availabilitySchedule: string;
  readonly inletNode: string;
  readonly outletNode: string;
  readonly plan: CoolingStagePlan;
  /** Every published normal stage's fit at the top, and every reheat mode's. */
  readonly top: CoilFitStage;
  readonly modeFits: readonly CoilFitStage[];
  readonly dehumidification?: HvacDehumidificationSummary;
  /** The room whose humidity calls for the reheat modes. */
  readonly controlZoneName: string;
  readonly ratedAirflow: number | "Autosize";
  /** For a table that publishes no compressor power. */
  readonly fallbackCop: number;
  readonly fallbackEirCurves: { readonly ofTemperature: string; readonly ofFlow: string };
  readonly partLoadCurve: string;
}

export interface EpJsonWriter {
  put(type: string, name: string, body: Record<string, unknown>): void;
  /** Writes a curve and returns the name it got. */
  curve(name: string, curve: PerformanceCurve): string;
}

const round = (v: number, digits: number): number => {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
};
const MODE_NAMES = { cooling: "", subcooling: "Subcooling", hot_gas_reheat: "HotGasReheat" } as const;

export function writeStagedDxCoil(c: StagedDxCoil, epjson: EpJsonWriter): void {
  const speedOf = (f: CoilFitStage): string => {
    const prefix = MODE_NAMES[f.mode];
    const speed = `${c.coilName}_${prefix ? `${prefix}_` : ""}Stage${f.stage}`;
    epjson.put("Coil:Cooling:DX:CurveFit:Speed", speed, {
      gross_total_cooling_capacity_fraction: round(f.referenceGrossTotalBtuh / c.top.referenceGrossTotalBtuh, 6),
      evaporator_air_flow_rate_fraction: round(f.airflowCfm / c.top.airflowCfm, 6),
      gross_sensible_heat_ratio: round(f.ratedSensibleHeatRatio, 6),
      gross_cooling_cop: round(f.referenceCop ?? c.fallbackCop, 3),
      active_fraction_of_coil_face_area: 1,
      total_cooling_capacity_modifier_function_of_temperature_curve_name: epjson.curve(`${speed}_CapFT`, f.curves.capacityOfTemperature),
      total_cooling_capacity_modifier_function_of_air_flow_fraction_curve_name: epjson.curve(`${speed}_CapFF`, f.curves.capacityOfFlow),
      energy_input_ratio_modifier_function_of_temperature_curve_name: f.curves.eirOfTemperature ? epjson.curve(`${speed}_EIRFT`, f.curves.eirOfTemperature) : c.fallbackEirCurves.ofTemperature,
      energy_input_ratio_modifier_function_of_air_flow_fraction_curve_name: f.curves.eirOfFlow ? epjson.curve(`${speed}_EIRFF`, f.curves.eirOfFlow) : c.fallbackEirCurves.ofFlow,
      part_load_fraction_correlation_curve_name: c.partLoadCurve,
      // EnergyPlus 26.1 checks this curve at 35 °C outdoors in place of the entering dry bulb and warns it is not 1; the simulation passes the entering dry bulb.
      sensible_heat_ratio_modifier_function_of_temperature_curve_name: epjson.curve(`${speed}_SHRFT`, f.curves.shrOfTemperature),
      sensible_heat_ratio_modifier_function_of_flow_fraction_curve_name: epjson.curve(`${speed}_SHRFF`, f.curves.shrOfFlow),
    });
    return speed;
  };
  const operatingMode = (name: string, speeds: readonly string[]): string => {
    epjson.put("Coil:Cooling:DX:CurveFit:OperatingMode", name, {
      rated_gross_total_cooling_capacity: round(c.top.referenceGrossTotalBtuh * BTUH_TO_W, 1),
      rated_evaporator_air_flow_rate: c.ratedAirflow,
      nominal_speed_number: speeds.length,
      ...Object.fromEntries(speeds.map((speed, i) => [`speed_${i + 1}_name`, speed])),
    });
    return name;
  };

  const speeds = c.plan.stages.map(speedOf);
  let alternatives: { readonly alternative_operating_mode_1: string; readonly alternative_operating_mode_2: string } | undefined;
  if (c.dehumidification?.simulated) {
    const compiled = Object.fromEntries(
      c.dehumidification.modes.map((mode) => {
        const fit = known(c.modeFits.find((f) => f.mode === mode && f.stage === c.top.stage), `the ${COOLING_MODE_LABELS[mode]} fit`);
        return [mode, operatingMode(`${c.coilName}_${MODE_NAMES[mode]}`, [speedOf(fit)])];
      }),
    );
    // EnergyPlus's reheat coil wants both modes. A unit with one gives it twice, and the coil then blends normal cooling with that one.
    const first = known(compiled.subcooling ?? compiled.hot_gas_reheat, "a dehumidification mode");
    alternatives = { alternative_operating_mode_1: first, alternative_operating_mode_2: compiled.hot_gas_reheat ?? first };
    writeHumidistat(c, known(c.dehumidification.setpointRhPct, "the humidity setpoint"), epjson);
  }
  epjson.put("Coil:Cooling:DX:CurveFit:Performance", `${c.coilName}_Performance`, {
    base_operating_mode: operatingMode(`${c.coilName}_Mode`, speeds),
    ...alternatives,
    capacity_control_method: "Discrete",
  });
  const condenserIn = `${c.coilName}_CondenserInNode`;
  epjson.put("OutdoorAir:Node", condenserIn, {});
  epjson.put("Coil:Cooling:DX", c.coilName, {
    availability_schedule_name: c.availabilitySchedule,
    evaporator_inlet_node_name: c.inletNode,
    evaporator_outlet_node_name: c.outletNode,
    condenser_inlet_node_name: condenserIn,
    condenser_outlet_node_name: `${c.coilName}_CondenserOutNode`,
    performance_object_name: `${c.coilName}_Performance`,
  });
  epjson.put("UnitarySystemPerformance:Multispeed", `${c.unitarySystemName}_Stages`, {
    number_of_speeds_for_heating: 1,
    number_of_speeds_for_cooling: c.plan.airflowRatios.length,
    single_mode_operation: "No",
    no_load_supply_air_flow_rate_ratio: c.plan.fanOnlyRatio,
    flow_ratios: c.plan.airflowRatios.map((r) => ({ heating_speed_supply_air_flow_ratio: 1, cooling_speed_supply_air_flow_ratio: r })),
  });
}

function writeHumidistat(c: StagedDxCoil, setpointRhPct: number, epjson: EpJsonWriter): void {
  const schedule = `${c.unitarySystemName}_DehumidifySetpoint`;
  const never = `${c.unitarySystemName}_NoHumidify`;
  epjson.put("ScheduleTypeLimits", "RelativeHumidity", { lower_limit_value: 0, upper_limit_value: 100, numeric_type: "Continuous", unit_type: "Percent" });
  epjson.put("Schedule:Constant", schedule, { schedule_type_limits_name: "RelativeHumidity", hourly_value: round(setpointRhPct, 2) });
  epjson.put("Schedule:Constant", never, { schedule_type_limits_name: "RelativeHumidity", hourly_value: 0 });
  epjson.put("ZoneControl:Humidistat", `Humidistat_${c.controlZoneName}`, {
    zone_name: c.controlZoneName,
    humidifying_relative_humidity_setpoint_schedule_name: never,
    dehumidifying_relative_humidity_setpoint_schedule_name: schedule,
  });
}
