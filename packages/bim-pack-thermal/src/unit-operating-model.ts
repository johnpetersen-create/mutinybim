// SPDX-License-Identifier: Apache-2.0
import { asElementId, orderedPartSections, paramValue, type ParamValue, type BimElement, type ElementId, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { measure, type Measure, type Quantity } from "@permitzip/bim-units";
import {
  coolingCapacityAt,
  coolingTableNotes,
  coolingCapacityCurveKey,
  coolingStageAirflowParam,
  DEHUMIDIFICATION_MODES,
  DEHUMIDIFICATION_SETPOINT_PARAM,
  DX_RATING_POINT,
  MAX_COOLING_STAGES,
  readCoolingCapacityTables,
  type CoolingCapacityBasis,
  type CoolingCapacityTables,
  type CoolingMode,
  type CoolingModeTable,
} from "./epjson/cooling-capacity-table";
import { HVAC_RATING_PARAMS, readHvacProductData, type HvacHeatingType, type HvacProductData, type Sourced } from "./epjson/hvac-product-data";
import { ECONOMIZER_LIMITS, settleEconomizerLimits } from "./economizer-limits";
import { economizerLimitText, sectionEconomizer, unitSections, type EconomizerHighLimit, type UnitSections } from "./epjson/unit-sections";
import { cfmOfM3PerS, controlNumber, controlProblem, controlText, settleControl, stageControlId, unitControlDef, type OwnControlSetting, type SequenceControlSetting, type SettledControl, type UnitControlId } from "./unit-controls";
import { sequenceControlSettings } from "./ventilation-control";

/**
 * How one packaged unit runs: the modes it has, with each one's airflows and
 * capacity, and the settings that move it between them. It is worked out once
 * from the unit's data, its sequence of operation and the run's inputs. The
 * energy export, the lint rules, the sheet table and a script all read this.
 *
 * It says nothing about EnergyPlus. What the program can run of it is
 * `epjson/unit-operation-plan.ts`.
 *
 * Every value carries where it came from. One that nobody states is null and
 * listed in `gaps` with the way to set it; none is filled in with a typical one.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** `unit`: the unit's own data. `sequence`: its sequence of operation. `run`: an input of this run. `assumed`: a stated assumption, with the reason in `from`. */
export type UnitValueSource = "unit" | "sequence" | "run" | "assumed";

export type UnitValue =
  | { readonly value: Measure; readonly source: UnitValueSource; /** The parameter, setting or reason. */ readonly from: string }
  | { readonly value: null; readonly source: null; /** Why there is no value. */ readonly from: string };

export type UnitModeKind = "fan_only" | CoolingMode | "heating" | "supplemental_heating";

/** Where a mode's capacity is. `table` names the curves on the part type that hold the published points. */
export type UnitModeCapacity =
  | {
      readonly kind: "table";
      /** The submittal, table and date the points come from. */
      readonly source: string;
      readonly basis: CoolingCapacityBasis;
      readonly curves: { readonly total: string; readonly sensible: string; readonly power: string | null; readonly fan: string | null };
      /** Gross total capacity at 80/67 °F entering and 95 °F outdoors, when the table covers it. */
      readonly atRating: Measure | null;
      /** Why `atRating` is null: which condition is outside the table, and by how much. */
      readonly outside?: string;
      /** What this table holds beyond the maker's published cells, in words. Left out when it is all published. */
      readonly notes?: readonly string[];
    }
  | { readonly kind: "rating"; readonly total: Measure; readonly from: string }
  | { readonly kind: "missing"; readonly reason: string };

export interface UnitOperatingMode {
  /** "cooling_stage_1", "hot_gas_reheat_stage_2", "fan_only". */
  readonly id: string;
  readonly kind: UnitModeKind;
  readonly stage: number | null;
  readonly label: string;
  readonly supplyAirflow: UnitValue;
  /** The least outdoor air the unit brings in during the mode. An economizer or a CO2 control can open the damper further. */
  readonly outdoorAirflow: UnitValue;
  /** Null: the mode only moves air. */
  readonly capacity: UnitModeCapacity | null;
}

export type UnitControlValue = UnitValue & {
  readonly id: UnitControlId;
  readonly label: string;
  /** The value as it prints: "72 °F", "60% RH", "120 s". Null when it is missing. */
  readonly text: string | null;
  /** The sequence's control point for it, when there is one. */
  readonly recordIds: readonly ElementId[];
};

export interface UnitOperatingGap {
  /** The control's id, or the mode's with the quantity: "cooling_stage_1.supply_airflow". */
  readonly id: string;
  /** `missing`: nobody states it. `unusable`: something is written that can't be read or doesn't fit the other settings. */
  readonly status: "missing" | "unusable";
  /** Where the unusable value is written. Null when the value is missing. */
  readonly source: UnitValueSource | null;
  /** A sentence that ends with how to fix it. It doesn't name the unit. */
  readonly message: string;
  readonly recordIds: readonly ElementId[];
}

/** The unit's data and its sequence don't agree on a setting. The unit's data is used. */
export interface UnitOperatingConflict {
  readonly id: UnitControlId;
  /** Null: the unit's data says it doesn't have what the sequence sets, or doesn't say it has it. */
  readonly unitValue: Measure | null;
  readonly sequenceValue: Measure;
  readonly message: string;
  readonly recordIds: readonly ElementId[];
}

export interface UnitOperatingModel {
  readonly unitId: ElementId;
  readonly unitMark: string;
  /** Whether the outdoor air damper is an economizer, and what says so. Null: the unit doesn't say. */
  readonly economizer: { readonly present: boolean | null; readonly from: string };
  readonly modes: readonly UnitOperatingMode[];
  /** Only the settings that apply to this unit. */
  readonly controls: readonly UnitControlValue[];
  readonly gaps: readonly UnitOperatingGap[];
  readonly conflicts: readonly UnitOperatingConflict[];
  /** Settings that are stated, and that together let the unit do something worth knowing. Left out when there is nothing to say. */
  readonly cautions?: readonly { readonly id: UnitControlId; readonly message: string }[];
}

export interface UnitOperatingRunInputs {
  /** The room humidity the run is designed for. It calls for dehumidification when neither the unit nor its sequence says. */
  readonly indoorRelativeHumidity?: Quantity<"ratio">;
}

/** The model with the published tables its capacities name, for code that computes with them. */
export interface UnitOperation {
  readonly model: UnitOperatingModel;
  /** Common intake before any mode-specific override, for programs accepting one value. */
  readonly ratedOutdoorAirflow: UnitValue;
  readonly tables?: CoolingCapacityTables;
  /** Why the part type's capacity table can't be used. Empty when it can, or when there is none. */
  readonly tableIssues: readonly string[];
  readonly sections: UnitSections;
}

export interface UnitOperationInput {
  readonly elements: Elements;
  readonly unitId: ElementId;
  readonly unitMark: string;
  readonly def: PartTypeDefinition;
  readonly values: Readonly<Record<string, ParamValue>>;
  /** Read already by the caller, or read here. */
  readonly data?: HvacProductData;
  /** The heating the unit's connections state, when its data does not. */
  readonly heatingType?: Sourced<HvacHeatingType>;
  /** Outdoor air another unit delivers to this one, m³/s, when the unit states none of its own. */
  readonly deliveredOutdoorAir?: Sourced<number>;
  readonly run?: UnitOperatingRunInputs;
}

const MODE_WORDS: Readonly<Record<UnitModeKind, string>> = {
  fan_only: "Fan only",
  cooling: "Cooling",
  subcooling: "Subcooling reheat",
  hot_gas_reheat: "Hot gas reheat",
  heating: "Heating",
  supplemental_heating: "Supplemental heating",
};
const airflow = (m3s: number): Measure => measure("flow_air", m3s, "m3/s");
const cfm = (n: number): Measure => measure("flow_air", n, "cfm");
const none = (from: string) => ({ value: null, source: null, from }) as const;
const stated = (value: Measure, source: UnitValueSource, from: string) => ({ value, source, from }) as const;
const positive = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const wholeCount = (...values: unknown[]): number | null => {
  for (const v of values) if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
  return null;
};

/** Reads everything about how one unit runs. */
export function readUnitOperation(input: UnitOperationInput): UnitOperation {
  const { elements, unitId, unitMark: mark, def, run } = input;
  const param = (name: string): unknown => paramValue(def, input.values, name);
  const sections = unitSections(def);
  const data = input.data ?? readHvacProductData({ def, values: input.values, sections: orderedPartSections(def.sections) });
  const gaps: UnitOperatingGap[] = [];
  const conflicts: UnitOperatingConflict[] = [];
  const missing = (id: string, message: string, recordIds: readonly ElementId[] = []): void => void gaps.push({ id, status: "missing", source: null, message, recordIds });
  const unusable = (id: string, source: UnitValueSource, message: string, recordIds: readonly ElementId[] = []): void => void gaps.push({ id, status: "unusable", source, message, recordIds });

  // ---------------------------------------------------------------- modes
  const read = readCoolingCapacityTables({ def, values: input.values });
  const tables = read.tables;
  if (read.issues[0] !== undefined) unusable("cooling_capacity_table", "unit", `The cooling capacity table can't be used: ${read.issues[0]}.`);
  const hasOutdoorConnection = def.connectors.some((c) => /outside_air|outdoor_air/.test(String(c.systemKind ?? "").toLowerCase()));
  const outdoor: UnitValue = data.outdoorAirM3s
    ? stated(airflow(data.outdoorAirM3s.value), "unit", data.outdoorAirM3s.from)
    : input.deliveredOutdoorAir
      ? stated(airflow(input.deliveredOutdoorAir.value), "unit", input.deliveredOutdoorAir.from)
      : none(hasOutdoorConnection ? "not stated" : "the unit has no outdoor air connection");
  if (outdoor.value === null && hasOutdoorConnection) missing("outdoor_airflow", `The unit has an outdoor air connection and no stated outdoor airflow. Set ${HVAC_RATING_PARAMS.outdoorAirCfm} on the unit.`);

  // A unit that states one outdoor airflow brings it in whatever it is doing.
  const heatingOutdoor: UnitValue = data.heatingOutdoorAirM3s ? stated(airflow(data.heatingOutdoorAirM3s.value), "unit", data.heatingOutdoorAirM3s.from) : outdoor;

  const low = data.lowFanOutdoorAirM3s;
  const lowParam = HVAC_RATING_PARAMS.lowFanOutdoorAirCfm;
  const statedLow = param(lowParam);
  const invalidLow = statedLow !== undefined && (typeof statedLow !== "number" || !Number.isFinite(statedLow) || statedLow < 0);
  const lowOutdoor = invalidLow ? none("invalid") : low ? stated(airflow(low.value), "unit", low.from) : outdoor;

  const modes: UnitOperatingMode[] = [];
  const addMode = (kind: UnitModeKind, stage: number | null, supplyAirflow: UnitValue, capacity: UnitModeCapacity | null): void => {
    const id = stage === null ? kind : `${kind}_stage_${stage}`;
    const label = stage === null ? MODE_WORDS[kind] : `${MODE_WORDS[kind]}, stage ${stage}`;
    const heats = kind === "heating" || kind === "supplemental_heating";
    // The first compressor stage of a multistage unit also sets its first-stage reheat airflow.
    const lowFan = !heats && (kind === "fan_only" || (stage === 1 && coolingStages > 1));
    const outdoorAirflow = heats ? heatingOutdoor : lowFan ? lowOutdoor : outdoor;
    if (lowFan && invalidLow) unusable(`${id}.outdoor_airflow`, "unit", `${lowParam} must be a finite, nonnegative airflow in cfm.`);
    modes.push({ id, kind, stage, label, supplyAirflow, outdoorAirflow, capacity });
    if (heats && supplyAirflow.from === "invalid") unusable(`${id}.supply_airflow`, "unit", `${HVAC_RATING_PARAMS.heatingAirflowCfm} must be a positive, finite airflow in cfm no greater than the unit's full supply airflow.`);
    else if (supplyAirflow.value === null) missing(`${id}.supply_airflow`, `${label} has no stated supply airflow. ${kind === "cooling" && stage !== null ? `Set ${coolingStageAirflowParam(stage)}, or give the unit its capacity table.` : `Set ${HVAC_RATING_PARAMS.airflowCfm} on the unit.`}`);
    if (capacity?.kind === "missing") missing(`${id}.capacity`, `${label} has no stated capacity: ${capacity.reason}.${kind !== "heating" ? " Give the unit its capacity table (coolingCapacityTables)." : data.heatingCapacityW ? "" : ` Set ${HVAC_RATING_PARAMS.heatingCapacityBtuh} on the unit.`}`);
  };
  const rated: UnitValue = data.airflowM3s ? stated(airflow(data.airflowM3s.value), "unit", data.airflowM3s.from) : none("not stated");
  const tableCapacity = (t: CoolingModeTable): UnitModeCapacity => {
    const at = coolingCapacityAt(t, { airflowCfm: t.airflowCfm, ...DX_RATING_POINT });
    const notes = coolingTableNotes(t);
    const key = (quantity: "total_capacity" | "sensible_capacity" | "compressor_power" | "fan_power") => coolingCapacityCurveKey(t.stage, quantity, t.mode);
    return {
      kind: "table",
      source: tables?.source ?? "",
      basis: t.basis,
      curves: { total: key("total_capacity"), sensible: key("sensible_capacity"), power: t.power ? key("compressor_power") : null, fan: t.fan ? key("fan_power") : null },
      atRating: at.ok ? measure("thermal_power", at.grossTotalBtuh, "Btu/h") : null,
      ...(at.ok ? {} : { outside: at.reason }),
      ...(t.cells || notes.length > 0 ? { notes } : {}),
    };
  };

  const coil = sections.coolingCoil ?? sections.all.find((s) => s.role === "compressor");
  const stageCfm = Array.from({ length: MAX_COOLING_STAGES }, (_, i) => positive(param(coolingStageAirflowParam(i + 1))));
  const statedStages = stageCfm.indexOf(null) === -1 ? MAX_COOLING_STAGES : stageCfm.indexOf(null);
  const cools = tables !== undefined || coil !== undefined || data.coolingCapacityW !== undefined;
  const coolingStages = !cools ? 0 : (tables?.stages.length ?? Math.min(MAX_COOLING_STAGES, wholeCount(coil?.params?.stages, coil?.params?.cooling_stages) ?? Math.max(1, statedStages)));
  const cooling: { readonly stage: number; readonly supply: UnitValue; readonly capacity: UnitModeCapacity }[] = [];
  for (let stage = 1; stage <= coolingStages; stage += 1) {
    const table = tables?.stages[stage - 1];
    const own = stageCfm[stage - 1] ?? null;
    const top = stage === coolingStages;
    const supply: UnitValue = table
      ? stated(cfm(table.airflowCfm), "unit", coolingStageAirflowParam(stage))
      : own !== null ? stated(cfm(own), "unit", coolingStageAirflowParam(stage)) : top ? rated : none("not stated");
    const capacity: UnitModeCapacity = table
      ? tableCapacity(table)
      : top && data.coolingCapacityW
        ? { kind: "rating", total: measure("thermal_power", data.coolingCapacityW.value, "W"), from: data.coolingCapacityW.from }
        : { kind: "missing", reason: top ? "the unit states no cooling capacity" : "the unit gives one rating, for its top stage, and no capacity table" };
    cooling.push({ stage, supply, capacity });
  }

  const lowest = cooling[0];
  addMode("fan_only", null, lowest && lowest.supply.value !== null
    ? stated(lowest.supply.value, "assumed", cooling.length > 1 ? "the airflow of cooling stage 1; the unit states no fan-only airflow" : "the airflow of its cooling; the unit states no fan-only airflow")
    : rated.value !== null ? stated(rated.value, "assumed", "the unit's supply airflow; it states no fan-only airflow") : none("not stated"), null);
  for (const c of cooling) addMode("cooling", c.stage, c.supply, c.capacity);
  const reheatModes = DEHUMIDIFICATION_MODES.flatMap((mode) => (tables?.stages ?? []).flatMap((st) => (st.modes[mode] ? [st.modes[mode]] : [])));
  for (const t of reheatModes) addMode(t.mode, t.stage, stated(cfm(t.airflowCfm), "unit", coolingStageAirflowParam(t.stage)), tableCapacity(t));
  // A reheat section with no published capacity is a mode the unit has and nobody has described.
  const reheatMedium = String(sections.reheat?.params?.medium ?? "");
  const refrigerantReheat = sections.reheat !== undefined && /hot[ _-]?gas|refrigerant|subcool/.test(reheatMedium);
  if (reheatModes.length === 0 && refrigerantReheat && coolingStages > 0) {
    addMode(/subcool/.test(reheatMedium) ? "subcooling" : "hot_gas_reheat", coolingStages, cooling[cooling.length - 1]?.supply ?? rated, { kind: "missing", reason: `section "${sections.reheat?.id}" has no published capacity in the unit's table` });
  }
  const reheats = modes.some((m) => m.kind === "subcooling" || m.kind === "hot_gas_reheat");

  const heating = input.heatingType ?? data.heatingType;
  const heatSection = sections.heating[0];
  const heats = heating ? heating.value !== "none" : heatSection !== undefined;
  const heatStageCount = heats ? wholeCount(heatSection?.params?.stages, heatSection?.params?.heat_stages) : 0;
  if (heats) {
    // The number of stages changes what the thermostat does, so it is never taken from the kind of heat.
    if (heatStageCount === null) missing("heating.stages", "The unit doesn't say how many heating stages it has, so its heating is shown as one mode. Set stages on the heating section.");
    const key = HVAC_RATING_PARAMS.heatingAirflowCfm;
    const heat = data.heatingAirflowM3s;
    const top = cooling.at(-1)?.supply.value;
    const fullFlow = rated.value ?? top;
    // Reject a damaged explicit rating, even when the product reader skipped it.
    const own = param(key);
    const raw = own === undefined ? orderedPartSections(def.sections).find((s) => s.params?.[key] !== undefined)?.params?.[key] : own;
    const invalid = (raw !== undefined && positive(raw) === null) || (heat && fullFlow && heat.value > fullFlow.value);
    const supply: UnitValue = invalid ? none("invalid")
      : heat ? stated(airflow(heat.value), "unit", heat.from)
      : rated.value ? stated(rated.value, "assumed", `the unit's supply airflow (${rated.from}); it states no heating airflow`)
      : top ? stated(top, "assumed", "the airflow of its top cooling stage; it states no heating airflow") : none("not stated");
    const full: UnitModeCapacity = data.heatingCapacityW
      ? { kind: "rating", total: measure("thermal_power", data.heatingCapacityW.value, "W"), from: data.heatingCapacityW.from }
      : { kind: "missing", reason: data.heatingInputW ? `it states its fuel input (${data.heatingInputW.from}) and no output` : "the unit states no heating capacity" };
    const count = heatStageCount ?? 1;
    for (let stage = 1; stage <= count; stage += 1) addMode("heating", heatStageCount === null ? null : stage, supply, stage === count || full.kind === "missing" ? full : { kind: "missing", reason: "the unit gives one rating, for its top heating stage" });
    if (heating?.value === "heat_pump" && data.supplementalHeatW) addMode("supplemental_heating", null, supply, { kind: "rating", total: measure("thermal_power", data.supplementalHeatW.value, "W"), from: data.supplementalHeatW.from });
  }

  // ---------------------------------------------------------------- economizer
  const section = sectionEconomizer(sections);
  const economizer: UnitOperatingModel["economizer"] = section !== undefined
    ? { present: section, from: "outdoor air section" }
    : data.economizer ? { present: data.economizer.value, from: data.economizer.from } : { present: null, from: "not stated" };

  // ---------------------------------------------------------------- controls
  const inSequence = sequenceControlSettings(elements, unitId);
  const bySequence = new Map<string, SequenceControlSetting>();
  for (const s of inSequence) if (!bySequence.has(s.id)) bySequence.set(s.id, s);
  const limits = settleEconomizerLimits(sections, param, inSequence);
  const controls: UnitControlValue[] = [];
  const addControl = (id: UnitControlId, opts: { readonly unit?: OwnControlSetting; /** Read from both places already. */ readonly settled?: SettledControl; readonly run?: { readonly value: Measure; readonly from: string }; readonly alsoSet?: string; readonly optional?: boolean; readonly differs?: (sequence: string, unit: string) => string } = {}): void => {
    const label = unitControlDef(id)?.label ?? id;
    const { used, own, written, problem, disagree } = opts.settled ?? settleControl(id, opts.unit ?? null, bySequence.get(id));
    const recordIds = written ? [asElementId(String(written.recordId))] : [];
    const push = (value: UnitValue): void => void controls.push({ ...value, id, label, text: value.value ? controlText(id, value.value) : null, recordIds });
    if (problem !== null) unusable(id, "sequence", `${label} in the unit's sequence of operation ${problem}.`, recordIds);
    if (own && "invalid" in own) {
      unusable(id, "unit", own.invalid);
      return push(none(`${own.from} can't be read`));
    }
    if (disagree) {
      const [sequence, unit] = [controlText(id, disagree.sequence), controlText(id, disagree.own)];
      const message = opts.differs?.(sequence, unit) ?? `${label.toLowerCase()} is ${sequence} in its sequence and ${unit} in its own data`;
      conflicts.push({ id, unitValue: disagree.own, sequenceValue: disagree.sequence, message: `${mark} ${message}`, recordIds });
    }
    if (used) return push(stated(used.value, used.source, used.from));
    if (opts.run) return push(stated(opts.run.value, "run", opts.run.from));
    if (opts.optional && !written) return;
    if (problem === null) {
      missing(id, `${label} is not set. ${written ? "The unit's sequence of operation lists it with no value: give that control point a setpoint" : `Give the unit's sequence of operation a control point with the purpose ${id}`}${opts.alsoSet ? `, ${opts.alsoSet}` : ""}.`, recordIds);
    }
    push(none(written ? (problem ? "its sequence of operation has a value that can't be used" : "its sequence of operation lists it with no value") : "not stated"));
  };

  if (coolingStages > 0) {
    addControl("cooling.differential");
    for (let stage = 2; stage <= coolingStages; stage += 1) {
      addControl(stageControlId("cooling", stage, "differential"));
      addControl(stageControlId("cooling", stage, "delay"));
    }
    addControl("cooling.minimum_on");
    addControl("cooling.minimum_off");
  }
  if (heats) {
    addControl("heating.differential");
    for (let stage = 2; stage <= (heatStageCount ?? 1); stage += 1) {
      addControl(stageControlId("heating", stage, "differential"));
      addControl(stageControlId("heating", stage, "delay"));
    }
  }

  const rh = param(DEHUMIDIFICATION_SETPOINT_PARAM);
  const rhStated = rh !== undefined && rh !== null && rh !== "";
  if (reheats || rhStated || bySequence.has("space.humidity_setpoint")) {
    addControl("space.humidity_setpoint", {
      unit: !rhStated ? null : typeof rh === "number" && rh > 0 && rh < 100
        ? { value: measure("ratio", rh, "%"), from: DEHUMIDIFICATION_SETPOINT_PARAM }
        : { invalid: `${DEHUMIDIFICATION_SETPOINT_PARAM} must be a relative humidity between 0 and 100 %.`, from: DEHUMIDIFICATION_SETPOINT_PARAM },
      ...(run?.indoorRelativeHumidity !== undefined ? { run: { value: { kind: "ratio" as const, value: run.indoorRelativeHumidity }, from: "the run's indoorRelativeHumidity" } } : {}),
      alsoSet: `or set ${DEHUMIDIFICATION_SETPOINT_PARAM} on the unit or indoorRelativeHumidity on the run`,
      differs: (sequence, unit) => `dehumidifies at ${sequence} in its sequence and at ${unit} in its EnergyPlus run`,
    });
    addControl("space.humidity_release");
    // A release at or above the setpoint would start and stop the reheat at once.
    const on = controls.find((c) => c.id === "space.humidity_setpoint")?.value;
    const offAt = controls.findIndex((c) => c.id === "space.humidity_release");
    const off = controls[offAt];
    if (on && off?.value && off.value.value >= on.value - 1e-9) {
      const why = `Dehumidification off (${controlText(off.id, off.value)}) must be below dehumidification on (${controlText("space.humidity_setpoint", on)})`;
      unusable(off.id, off.source, `${why}. Correct the one that is wrong.`, off.recordIds);
      controls[offAt] = { id: off.id, label: off.label, text: null, recordIds: off.recordIds, ...none("not below the humidity that starts it") };
    }
  }
  // These are optional, including on a unit with reheat. The absence of a
  // night humidity setting must never start a compressor after hours.
  const dryingLimit = (id: UnitControlId, from: string): void => {
    const raw = param(from);
    let unit: OwnControlSetting = null;
    if (raw !== undefined && raw !== null && raw !== "") {
      if (typeof raw !== "number" || !Number.isFinite(raw)) unit = { invalid: `${from} must be a finite number.`, from };
      else {
        const value = id === "space.unoccupied_humidity_setpoint" ? measure("ratio", raw, "%") : measure("temperature", raw, "degF");
        const problem = controlProblem(id, value);
        unit = problem ? { invalid: `${from} ${problem}.`, from } : { value, from };
      }
    }
    addControl(id, { unit, optional: true });
  };
  dryingLimit("space.unoccupied_humidity_setpoint", "unoccupied_dehumidification_setpoint_rh_pct");
  dryingLimit("dehumidification.outdoor_low_limit", "dehumidification_outdoor_low_limit_f");
  if (economizer.present === true) {
    const closesAt = (sequence: string, unit: string): string => `closes free cooling above ${sequence} in its sequence, and at ${unit} in its EnergyPlus run`;
    addControl("economizer.high_limit", {
      settled: limits.dryBulb,
      // One limit is enough: a unit that closes on enthalpy need not state a temperature.
      optional: limits.enthalpy.own !== null || limits.enthalpy.sequence !== null,
      alsoSet: `or set ${HVAC_RATING_PARAMS.economizerHighLimitF} or ${HVAC_RATING_PARAMS.economizerHighLimitBtuLb} on its outdoor air damper section`,
      differs: closesAt,
    });
    addControl("economizer.high_limit_enthalpy", { settled: limits.enthalpy, optional: true, differs: closesAt });
    if (coolingStages > 0) addControl("economizer.compressor_delay");
  }
  const freeCooling = [limits.dryBulb, limits.enthalpy].find((l) => l.sequence !== null);
  if (economizer.present !== true && freeCooling?.sequence && freeCooling.written) {
    const says = economizer.present === false ? "its data says it has no economizer" : "its data doesn't say it has an economizer";
    conflicts.push({ id: freeCooling.id, unitValue: null, sequenceValue: freeCooling.sequence, message: `${mark} closes free cooling above ${controlText(freeCooling.id, freeCooling.sequence)} in its sequence, and ${says}, so its EnergyPlus run has no free cooling`, recordIds: [asElementId(String(freeCooling.written.recordId))] });
  }
  if (heats) addControl("unit.unoccupied_heating_setpoint");
  if (coolingStages > 0) addControl("unit.unoccupied_cooling_setpoint");

  const model: UnitOperatingModel = { unitId, unitMark: mark, economizer, modes, controls, gaps, conflicts };
  const damp = dampFreeCooling(model);
  return { model: damp === null ? model : { ...model, cautions: [damp] }, ...(tables ? { tables } : {}), tableIssues: read.issues, sections, ratedOutdoorAirflow: outdoor };
}

/** How a placed unit runs, or null when the id isn't a placed unit with a type. */
export function unitOperatingModel(elements: Elements, unitId: string, run?: UnitOperatingRunInputs): UnitOperatingModel | null {
  const part = elements[unitId];
  if (part?.kind !== "part") return null;
  const type = elements[part.typeId];
  if (type?.kind !== "part_type") return null;
  return readUnitOperation({ elements, unitId: part.id, unitMark: part.mark || String(part.id), def: type.definition, values: part.values, ...(run ? { run } : {}) }).model;
}

/** One setting of the model, or undefined when it doesn't apply to the unit. */
export const unitControl = (model: UnitOperatingModel, id: UnitControlId): UnitControlValue | undefined => model.controls.find((c) => c.id === id);

/** The outdoor conditions free cooling closes above, as the run uses them: the unit's own, else its sequence's. */
export function economizerLimits(model: UnitOperatingModel): EconomizerHighLimit {
  const [dryBulbF, enthalpyBtuLb] = ECONOMIZER_LIMITS.map((id) => unitControlNumber(model, id));
  return { ...(dryBulbF !== undefined ? { dryBulbF } : {}), ...(enthalpyBtuLb !== undefined ? { enthalpyBtuLb } : {}) };
}

/** A dry bulb limit lets in cool air whatever it carries. On a unit that dries its room, that is worth saying. No limit is supplied: the value is the designer's. */
function dampFreeCooling(model: UnitOperatingModel): { readonly id: UnitControlId; readonly message: string } | null {
  const limit = economizerLimits(model);
  if (limit.dryBulbF === undefined || limit.enthalpyBtuLb !== undefined || unitControlNumber(model, "space.humidity_setpoint") === undefined) return null;
  return {
    id: "economizer.high_limit_enthalpy",
    message: `Free cooling closes on outdoor dry bulb alone (${economizerLimitText(limit)}), and the unit holds its room's humidity. Outdoor air that is cool and damp still opens the damper and can be wetter than the room. State an outdoor enthalpy limit too: a control point with the purpose economizer.high_limit_enthalpy in its sequence of operation, or ${HVAC_RATING_PARAMS.economizerHighLimitBtuLb} on its outdoor air damper section.`,
  };
}

/** A setting's number in the unit it is written in, or undefined when it is missing or doesn't apply. */
export function unitControlNumber(model: UnitOperatingModel, id: UnitControlId): number | undefined {
  const c = unitControl(model, id);
  return c?.value ? controlNumber(id, c.value) : undefined;
}

/** A mode's supply airflow in cfm, or undefined when nobody states it. */
export const modeSupplyCfm = (mode: UnitOperatingMode): number | undefined => (mode.supplyAirflow.value ? cfmOfM3PerS(mode.supplyAirflow.value.value) : undefined);
