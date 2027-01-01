// SPDX-License-Identifier: Apache-2.0
import type { ElementId } from "@permitzip/bim-kernel";
import { ECONOMIZER_LIMITS } from "../economizer-limits";
import { economizerLimits, modeSupplyCfm, unitControl, unitControlNumber, type UnitOperatingModel, type UnitOperation } from "../unit-operating-model";
import { cfmOfM3PerS, type UnitControlId } from "../unit-controls";
import { COOLING_MODE_LABELS, DEHUMIDIFICATION_MODES, DEHUMIDIFICATION_SETPOINT_PARAM, type CoilFitStage } from "./cooling-capacity-table";
import type { HvacDehumidificationSummary } from "./hvac-topology";
import { HVAC_RATING_PARAMS, type Sourced } from "./hvac-product-data";
import { cellWords } from "./cooling-table-cells";
import { known } from "./known";
import { economizerControlText, economizerLimitText, type EconomizerHighLimit } from "./unit-sections";

/**
 * What EnergyPlus runs of a unit's operating model, and what it leaves out.
 * The model (`unit-operating-model.ts`) says how the unit runs; every decision
 * that exists only because of the program is made here, with the reason in
 * words, so the export writes objects and decides nothing.
 */

/** A planned value with what the reader of the run should be warned of. */
export interface Planned<T> {
  readonly plan: T;
  readonly warnings: readonly string[];
}

/** The least outdoor air, m³/s, held whatever the unit is doing: EnergyPlus's outdoor air controller takes one minimum, not one for each mode. */
export function plannedOutdoorAirflow({ ratedOutdoorAirflow: minimum }: Pick<UnitOperation, "ratedOutdoorAirflow">): Sourced<number> | undefined {
  return minimum.value ? { value: minimum.value.value, from: minimum.from } : undefined;
}

/**
 * What to say of a unit that states another outdoor airflow for heating, where the program has one rate for both.
 * `used`: what the simulation holds instead; undefined when it is sized from the unit's rooms.
 */
export function heatingOutdoorAirflowWarnings(unitMark: string, heating: Sourced<number> | undefined, used: Sourced<number> | undefined): readonly string[] {
  if (!heating || heating.value === used?.value) return [];
  const cfm = (m3s: number): string => `${Math.round(cfmOfM3PerS(m3s)).toLocaleString("en-US")} cfm`;
  return [`${unitMark}: its outdoor airflow for heating (${cfm(heating.value)}, ${heating.from}) isn't in the simulation. EnergyPlus takes one minimum outdoor airflow for this unit, so ${used ? cfm(used.value) : "the one sized from its rooms"} is used in heating too. The heating loads and energy are for that airflow.`];
}

export interface EconomizerPlan {
  /** What says the unit has an economizer. */
  readonly from: string;
  readonly limit: EconomizerHighLimit;
  /** The economizer in the report's words. */
  readonly text: string;
}

/** Free cooling with the limits the unit or its sequence states. None is made up: without one, humid air can still open the damper, and the warning says so. */
export function planEconomizer({ model }: Pick<UnitOperation, "model">): Planned<EconomizerPlan | undefined> {
  if (model.economizer.present !== true) return { plan: undefined, warnings: [] };
  const limit = economizerLimits(model);
  const { dryBulbF, enthalpyBtuLb } = limit;
  // A malformed limit on the unit is never read as "no limit", and never replaced by the sequence's.
  const invalid = model.gaps.find((g) => g.status === "unusable" && g.source === "unit" && (ECONOMIZER_LIMITS as readonly string[]).includes(g.id));
  if (invalid) return { plan: undefined, warnings: [`${model.unitMark}: ${invalid.message} Economizer disabled for simulation.`] };
  const inSequence = (id: UnitControlId): boolean => unitControl(model, id)?.source === "sequence";
  const written = economizerLimitText({ ...(inSequence("economizer.high_limit") && dryBulbF !== undefined ? { dryBulbF } : {}), ...(inSequence("economizer.high_limit_enthalpy") && enthalpyBtuLb !== undefined ? { enthalpyBtuLb } : {}) });
  const from = written === null ? "" : written === economizerLimitText(limit) ? " (the unit's sequence of operation)" : ` (${written}: the unit's sequence of operation)`;
  return {
    plan: { from: model.economizer.from, limit, text: `${economizerControlText(limit)}${from}` },
    warnings: dryBulbF === undefined && enthalpyBtuLb === undefined
      // With no limit at all this says more than the caution on one of them.
      ? [`${model.unitMark}: no economizer high limit is stated, so the simulation compares outdoor and return dry bulb only, with no humidity limit. It can bring in too much outdoor air in humid weather. Set ${HVAC_RATING_PARAMS.economizerHighLimitF} or ${HVAC_RATING_PARAMS.economizerHighLimitBtuLb} on the outdoor air damper section or the part type.`]
      : (model.cautions ?? []).filter((c) => (ECONOMIZER_LIMITS as readonly string[]).includes(c.id)).map((c) => `${model.unitMark}: ${c.message}`),
  };
}

/** The dehumidification modes the reheat coil runs and the humidity that calls for them. A string is why the unit can't be compiled. */
export function planDehumidification({ model }: Pick<UnitOperation, "model">, stages: readonly CoilFitStage[], fits: readonly CoilFitStage[]): Planned<HvacDehumidificationSummary | string | undefined> {
  const modes = DEHUMIDIFICATION_MODES.filter((m) => fits.some((f) => f.mode === m));
  if (modes.length === 0) return { plan: undefined, warnings: [] };
  const setpoint = unitControl(model, "space.humidity_setpoint");
  const invalid = model.gaps.find((g) => g.id === "space.humidity_setpoint" && g.status === "unusable" && g.source === "unit");
  if (invalid) return { plan: invalid.message.replace(/\.$/, ""), warnings: [] };
  const setpointRhPct = unitControlNumber(model, "space.humidity_setpoint") ?? null;
  const names = modes.map((m) => COOLING_MODE_LABELS[m]).join(" and ");
  const top = Math.max(...stages.map((s) => s.stage));
  const atTop = fits.filter((f) => f.stage === top);
  const missing =
    setpointRhPct === null
      ? `no humidity setpoint is stated. Set ${DEHUMIDIFICATION_SETPOINT_PARAM} on the unit, or indoorRelativeHumidity on the run`
      : atTop.length === 0
        ? `the part type publishes them only below stage ${top}, and EnergyPlus runs this coil at one stage`
        : undefined;
  const below = atTop.reduce((sum, f) => sum + f.pointsBelowZeroSensible, 0);
  const mostHeat = atTop.reduce<CoilFitStage["mostHeatingLeftOut"]>((most, f) => ((f.mostHeatingLeftOut?.btuh ?? 0) > (most?.btuh ?? 0) ? f.mostHeatingLeftOut : most), undefined);
  return {
    warnings: missing ? [`${model.unitMark}: ${names} left out of the simulation because ${missing}.`] : [],
    plan: {
      modes: missing ? modes : modes.filter((m) => atTop.some((f) => f.mode === m)),
      simulated: missing === undefined,
      setpointRhPct,
      setpointFrom: setpoint?.value ? setpoint.from : "not stated",
      limits: missing ? [`Not simulated: ${missing}.`] : [
        ...(stages.length > 1 ? [`The coil runs at stage ${top} only. EnergyPlus 26.1 does not converge a reheat coil with more than one stage, so the drier part load of the lower stage${stages.length > 2 ? "s" : ""} is left out.`] : []),
        ...(unitControl(model, "space.unoccupied_humidity_setpoint") || unitControl(model, "dehumidification.outdoor_low_limit")
          ? ["Only a staged run uses an unoccupied humidity setpoint or a minimum outdoor temperature for drying."] : []),
        "EnergyPlus runs the reheat coil only while the control zone calls for cooling. A humid hour with the thermostat satisfied is not dried in the simulation, though the unit would run hot gas reheat.",
        "Within a timestep EnergyPlus blends normal cooling with one dehumidification mode in the share that meets the zone's sensible and latent load. The unit's controls switch between whole modes.",
        "When the unit can't hold both the thermostat and the humidity setpoint, EnergyPlus keeps drying and the room drifts warmer. Read the zone temperatures and unmet hours with the coil results.",
        "In EnergyPlus 26.1 this coil keeps reporting its last compressor power after it stops, so compressor energy totals are too high. Loads, capacities and air states are not affected.",
        ...(mostHeat ? [`${below} of ${atTop.reduce((sum, f) => sum + f.residual.points, 0)} points in the tables have sensible capacity below zero, where the unit heats the air. EnergyPlus holds this coil's sensible heat ratio at zero or more, so it leaves that heating out: up to ${mostHeat.btuh.toLocaleString("en-US")} Btu/h, at ${cellWords(mostHeat.at)}.`] : []),
      ],
    },
  };
}

export interface CoolingStagePlan {
  /** The published stages the coil runs, lowest first. */
  readonly stages: readonly CoilFitStage[];
  /** Supply airflow at each of those stages over the top stage's. */
  readonly airflowRatios: readonly number[];
  /** Supply airflow between calls over the top stage's. */
  readonly fanOnlyRatio: number;
}

/** Which published stages the simulated coil runs and how fast the fan turns at each and between calls. */
export function planCoolingStages({ model }: Pick<UnitOperation, "model">, fits: readonly CoilFitStage[], dehumidifies: boolean): CoolingStagePlan {
  const cfmOf = (find: (m: UnitOperatingModel["modes"][number]) => boolean, what: string): number => {
    const mode = model.modes.find(find);
    return known(mode && modeSupplyCfm(mode), what);
  };
  // EnergyPlus's reheat coil converges at one stage only.
  const stages = dehumidifies ? fits.slice(-1) : fits;
  const topStage = known(fits[fits.length - 1], "a cooling stage").stage;
  const top = cfmOf((m) => m.kind === "cooling" && m.stage === topStage, "the top stage's airflow");
  const ratio = (cfm: number): number => Math.round((cfm / top) * 1e6) / 1e6;
  const airflowRatios = stages.map((f) => ratio(cfmOf((m) => m.kind === "cooling" && m.stage === f.stage, `stage ${f.stage}'s airflow`)));
  return {
    stages,
    airflowRatios,
    // The program's fan has no speed below the coil's lowest simulated stage.
    fanOnlyRatio: Math.max(ratio(cfmOf((m) => m.kind === "fan_only", "the fan-only airflow")), Math.min(...airflowRatios)),
  };
}

/** The sequence's records the plan rests on: an edit to one makes a saved result out of date. */
export function planRecordIds(model: UnitOperatingModel, ids: readonly UnitControlId[]): readonly ElementId[] {
  return ids.flatMap((id) => {
    const c = unitControl(model, id);
    return c && c.source !== "unit" ? c.recordIds : [];
  });
}
export const ECONOMIZER_CONTROLS: readonly UnitControlId[] = ECONOMIZER_LIMITS;
export const DEHUMIDIFICATION_CONTROLS: readonly UnitControlId[] = ["space.humidity_setpoint"];

/** What the simulation should say where the unit and its sequence disagree on a setting it uses. */
export const conflictWarnings = (model: UnitOperatingModel, ids: readonly UnitControlId[], simulated: boolean): readonly string[] =>
  model.conflicts.filter((c) => ids.includes(c.id) && (simulated || c.unitValue === null)).map((c) => `${c.message}. Make them agree.`);
