// SPDX-License-Identifier: Apache-2.0
import { paramValue, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import { convert, qty } from "@permitzip/bim-units";
import { stageControlId, type UnitControlId } from "../unit-controls";
import { readUnitOperation, unitControl, unitControlNumber, type UnitOperatingMode, type UnitOperation, type UnitValue } from "../unit-operating-model";
import { coolingModeTables, airflowPastTable, coolingTableCautions, stageCapacityGrid, type CoolingMode, type StageCapacityGrid } from "./cooling-capacity-table";
import { BTUH_TO_W } from "./hvac-product-data";
import type { HvacTopologyAirLoopSummary, HvacTopologyEquipmentSummary, HvacTopologySummary } from "./hvac-topology";
import { roomCapacitanceOf, type CompiledRoomCapacitance } from "./room-capacitance";
import { RunInputRefusal } from "./run-input-refusal";
import { conflictWarnings, planRecordIds } from "./unit-operation-plan";

/**
 * Runs a packaged unit the way its controls do, in one-minute steps: whole
 * compressor stages, each at its own airflow, with minimum run and off times,
 * free cooling first by default, and subcooling or hot gas reheat called by the room's
 * humidity. It replaces the unit's `AirLoopHVAC:UnitarySystem`, which meets the
 * load exactly with a share of each stage. A run that names no unit never gets
 * here, so its document doesn't change.
 *
 * Every value is from the unit's operating model (`unit-operating-model.ts`)
 * and its published tables. A control setting nobody states refuses the run.
 *
 * What it writes for each unit:
 * - `Coil:UserDefined` in place of the DX coil. An Energy Management System
 *   (EMS) program reads the running mode's table (`Table:Lookup`) at the air
 *   entering the coil and outdoors, so capacity is the table's own and sensible
 *   can be below zero in hot gas reheat;
 * - its own heating coil, at full output or off;
 * - its own fan, with the airflow of the stage that is running set at every
 *   room terminal;
 * - its outdoor air, held at the mode's stated airflow, or fully open for free
 *   cooling;
 * - an EMS program that reads the control room once a minute and decides.
 */

/** Names or ids of the units to run in whole stages. */
export type StagedUnitRunOptions = readonly string[];

/** The staged run can't be made as asked. Each problem says what to add. */
export class StagedUnitRefusal extends RunInputRefusal {
  constructor(problems: readonly string[]) {
    super("The staged run needs more", "staged_unit_input", problems);
    this.name = "StagedUnitRefusal";
  }
}

/** One minute: a compressor's times are kept to the step, and EnergyPlus can't shorten a step under a minute. */
export const STAGED_STEPS_PER_HOUR = 60;
/** The order of a mode's code in the reported state. */
export const STAGED_COOLING_MODES: readonly CoolingMode[] = ["cooling", "subcooling", "hot_gas_reheat"];

/** Largest time-series file the thermal worker returns by default, with room for its header. */
const ESO_BUDGET_BYTES = 3.6 * 1024 * 1024;
const ESO_BYTES_PER_VALUE = 23;

export const STAGED_NODE_VARIABLES = { airflow: "System Node Standard Density Volume Flow Rate", dryBulbC: "System Node Temperature" } as const;
export const STAGED_ROOM_VARIABLES = {
  dryBulbC: "Zone Mean Air Temperature",
  relativeHumidityPct: "Zone Air Relative Humidity",
  coolingUnmet: "Zone Cooling Setpoint Not Met Time",
  heatingUnmet: "Zone Heating Setpoint Not Met Time",
} as const;

/** What the unit is doing at a step, as one number the run reports: the file it comes back in is limited. */
export interface StagedUnitState {
  /** 0: no compressor runs. */
  readonly stage: number;
  readonly mode: CoolingMode;
  readonly heating: boolean;
  /** The outdoor air damper is fully open for free cooling. */
  readonly freeCooling: boolean;
  readonly fanOff: boolean;
  /** The unit's own operating schedule runs it. Always, for a unit with none. */
  readonly occupied: boolean;
  /** The conditions the table was read past, and held at. */
  readonly heldAt: { readonly wetBulb: boolean; readonly dryBulb: boolean; readonly outdoor: boolean };
  /** The table's capacity would take the air past saturation, so it leaves saturated with the same total. */
  readonly saturated: boolean;
}
const STATE = { mode: 10, heating: 100, freeCooling: 1_000, fanOff: 10_000, heldAt: 100_000, saturated: 1_000_000, unoccupied: 10_000_000 } as const;

export function readStagedState(code: number): StagedUnitState {
  const digit = (place: number): number => Math.floor(Math.round(code) / place) % 10;
  const held = digit(STATE.heldAt);
  return {
    stage: digit(1), mode: STAGED_COOLING_MODES[digit(STATE.mode)] ?? "cooling", heating: digit(STATE.heating) === 1, freeCooling: digit(STATE.freeCooling) === 1, fanOff: digit(STATE.fanOff) === 1, occupied: digit(STATE.unoccupied) !== 1,
    heldAt: { wetBulb: held % 2 === 1, dryBulb: Math.floor(held / 2) % 2 === 1, outdoor: held >= 4 }, saturated: digit(STATE.saturated) === 1,
  };
}

export interface CompiledStagedRoom {
  readonly spaceId: ElementId;
  readonly zoneName: string;
  readonly label: string;
}

/** One setting the run used, as it prints, with where it is stated. */
export interface StagedControlUsed {
  readonly id: UnitControlId;
  readonly label: string;
  readonly text: string;
  readonly from: string;
}

export interface CompiledStagedUnit {
  readonly equipmentId: ElementId;
  readonly equipmentMark: string;
  readonly airLoopName: string;
  /** The room whose temperature and humidity the unit follows. */
  readonly controlRoom: string;
  /** Its zone: two rooms can have the same name. */
  readonly controlZoneName: string;
  readonly stages: number;
  readonly rooms: readonly CompiledStagedRoom[];
  readonly controls: readonly StagedControlUsed[];
  /** What its rooms hold against bare air, and where each number is from. `rooms` lists its rooms that state their own. */
  readonly roomCapacitance: CompiledRoomCapacitance;
  /** False: the unit has no operating schedule, so its occupied hours are the whole day. */
  readonly scheduled: boolean;
  /** The least time a compressor runs and stays off, in the run's minutes. */
  readonly minimumOnMinutes: number;
  readonly minimumOffMinutes: number;
  readonly humiditySetpointPct: number | null;
  /** Reporting follows the active setpoint. When omitted, the original all-day comparison still applies. */
  readonly unoccupiedHumiditySetpointPct?: number;
  /** Which call wins when the unit can both economize and subcool. Absent if those calls cannot compete. */
  readonly dehumidificationPriority?: "humidity" | "economizer";
  /** Σ of its rooms' design outdoor air, m³/s. Null: a room's isn't known, or the unit brings none in. */
  readonly outdoorAirNeedM3PerS: number | null;
  /** The stages and modes that run just outside their table's airflows. Every hour of theirs is read at its edge. */
  readonly airflowHeld: readonly { readonly stage: number; readonly mode: CoolingMode }[];
  /** Object and variable names the run reports for it. */
  readonly series: { readonly state: string; readonly totalW: string; readonly sensibleW: string; readonly supplyNode: string; readonly outdoorNode: string | null };
  /** Settings nobody states that the run could do without, and what it did instead. */
  readonly gaps: readonly string[];
  /** Assumed values and what the simulation leaves out. */
  readonly limits: readonly string[];
}

export interface CompiledStagedUnits {
  readonly timestepsPerHour: number;
  readonly units: readonly CompiledStagedUnit[];
}

/** What the reader of a staged run is told with its other warnings. */
export const stagedUnitWarnings = (report: CompiledStagedUnits): readonly string[] => [
  ...report.units.flatMap((u) => [...u.gaps, ...u.limits].map((m) => `${u.equipmentMark || u.equipmentId}: ${m}`)),
  "A staged run reports the units it names. Run without stagedUnits for the coil loads and air states of the others.",
];

type Obj = Record<string, unknown>;
type Doc = Record<string, Record<string, Obj>>;

export interface StagedUnitExportInput {
  readonly doc: Readonly<Record<string, unknown>>;
  readonly model: ModelState;
  readonly options: StagedUnitRunOptions;
  readonly topology?: HvacTopologySummary;
  readonly rooms: ReadonlyMap<string, { readonly spaceId: ElementId; readonly label: string; readonly outdoorAirM3PerS: number | null }>;
  readonly indoorRelativeHumidity?: number;
  readonly roomCapacitance: CompiledRoomCapacitance;
  readonly elevationM: number;
  /** Set by the caller. A staged run has its own step. */
  readonly timestepsPerHour?: number;
  readonly weatherFileRun: boolean;
  /** The run also controls outdoor air by CO2. */
  readonly withVentilation: boolean;
}

export interface StagedUnitExport {
  readonly doc: Record<string, unknown>;
  readonly report: CompiledStagedUnits;
  /** The topology as this run simulates it. */
  readonly topology: HvacTopologySummary;
  readonly watchedElementIds: readonly ElementId[];
}

/** What the room capacity does to the result, in the words a reader of the control room needs. */
function capacitanceLimit(controlRoom: string, heat: number): string {
  return heat === 1
    ? `${controlRoom} holds the heat of its air alone, so its temperature moves degrees in minutes. Its swings, compressor starts and unmet hours are overstated. Give roomCapacitance.`
    : "What a room holds takes up heat and moisture at once. Real furniture lags the air by minutes, so a room can swing further than this and its compressors start more often. Starts depend on this value most: compare a run with another roomCapacitance.";
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");
const number = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const round = (v: number, digits: number): number => Number(v.toFixed(digits));
const minutes = (seconds: number): number => Math.max(1, Math.ceil(seconds / 60 - 1e-9));
const toC = (f: number): number => convert(f, "degF", "degC");
const toK = (deltaF: number): number => convert(deltaF, "delta_degF", "K");

/** EnergyPlus's standard air density for a site: dry air at 20 °C and the elevation's standard pressure (PsyRhoAirFnPbTdbW). Its node airflows are reported at it. */
export function standardAirDensity(elevationM: number): number {
  const pressure = 101_325 * (1 - 2.25577e-5 * elevationM) ** 5.2559;
  return pressure / (287 * 293.15);
}

/** A unit checked and ready to write. */
interface Plan {
  readonly loop: HvacTopologyAirLoopSummary;
  readonly equipment: HvacTopologyEquipmentSummary;
  readonly operation: UnitOperation;
  readonly grids: readonly { readonly stage: number; readonly mode: CoolingMode; readonly grid: StageCapacityGrid; /** Its airflow is just outside the table, which is held at its nearest one. */ readonly airflowHeld: boolean }[];
  /** Mass-flow inputs, m³/s of standard air. */
  readonly fanOnly: number;
  readonly fanCycles: boolean;
  readonly stageFlows: readonly number[];
  readonly heatFlow: number;
  readonly outdoor: { readonly fanOnly: number; readonly stages: readonly number[]; readonly heat: number } | null;
  readonly minutesOn: number;
  readonly minutesOff: number;
  readonly coolDiffK: number;
  readonly heatDiffK: number | null;
  readonly stagesUp: readonly { readonly delay: number; readonly diffK: number }[];
  readonly dehumidificationPriority: CompiledStagedUnit["dehumidificationPriority"];
  readonly humidity: { readonly on: number; readonly off: number; readonly night: { readonly on: number; readonly off: number } | null; readonly outdoorMinC: number | null } | null;
  readonly economizer: { readonly dryBulbC: number | null; readonly enthalpyJPerKg: number | null; readonly delay: number } | null;
  readonly schedule: string | null;
  readonly night: { readonly coolC: number | null; readonly heatC: number | null };
  readonly used: readonly UnitControlId[];
  readonly gaps: readonly string[];
  readonly limits: readonly string[];
}

/** The lowest stage with a subcooling table, or 0 when it has none. */
function subcoolingStage(grids: Plan["grids"]): number {
  const stages = grids.filter((g) => g.mode === "subcooling").map((g) => g.stage);
  return stages.length > 0 ? Math.min(...stages) : 0;
}

function planUnit(doc: Doc, input: StagedUnitExportInput, equipment: HvacTopologyEquipmentSummary, loop: HvacTopologyAirLoopSummary): Plan | readonly string[] {
  const { elements } = input.model;
  const part = elements[equipment.equipmentId];
  const type = part?.kind === "part" ? elements[part.typeId] : undefined;
  const mark = equipment.equipmentMark || String(equipment.equipmentId);
  if (part?.kind !== "part" || type?.kind !== "part_type" || !loop.unitarySystemName) return [`${mark} isn't simulated as a packaged unit with its own fan and coils, so it can't run in stages.`];
  const operation = readUnitOperation({
    elements, unitId: part.id, unitMark: mark, def: type.definition, values: part.values,
    ...(equipment.heating ? { heatingType: { value: equipment.heating.type, from: equipment.heating.from } } : {}),
    ...(input.indoorRelativeHumidity !== undefined ? { run: { indoorRelativeHumidity: qty("ratio", input.indoorRelativeHumidity, "1") } } : {}),
  });
  const { model, tables } = operation;
  const problems: string[] = [];
  const say = (message: string): void => void problems.push(`${mark}: ${message}`);
  const gaps: string[] = [];
  const limits: string[] = [];
  const used: UnitControlId[] = [];
  /** The model's own words for a missing or unusable value, which end with how to set it. */
  const gapOf = (id: string): string | undefined => model.gaps.find((g) => g.id === id)?.message;
  const required = (id: UnitControlId): number => {
    used.push(id);
    const value = unitControlNumber(model, id);
    if (value === undefined) say(gapOf(id) ?? `${unitControl(model, id)?.label ?? id} is not set.`);
    return value ?? 0;
  };
  const optional = (id: UnitControlId): number | null => {
    used.push(id);
    return unitControlNumber(model, id) ?? null;
  };

  // ---- What this run can't simulate.
  if (loop.coolingCoilType !== "Coil:Cooling:DX" || !tables) return [`${mark}: ${gapOf("cooling_capacity_table") ?? "it has no published capacity table, and each stage and mode is read from one. Give its part type coolingCapacityTables."}`];
  if (loop.heatingCoilType === "Coil:Heating:DX:SingleSpeed") say("it is a heat pump. A staged run takes a unit with electric or gas heat, or none.");
  if (loop.heatingCoilType === "Coil:Heating:Water") say("it heats with hot water. A staged run takes a unit with electric or gas heat, or none.");
  const outdoorList = Object.values(doc["AirLoopHVAC:OutdoorAirSystem:EquipmentList"]?.[`${loop.name}_OAEquipList`] ?? {});
  if (loop.hasEnergyRecovery || loop.cascadeFromAirLoop || outdoorList.some((v) => /^HeatExchanger|^Coil/.test(text(v)))) say("its outdoor air passes through energy recovery or another unit first, which a staged run doesn't control yet.");

  // ---- Airflows.
  const flowOf = (mode: UnitOperatingMode | undefined, value: UnitValue | undefined, what: string): number => {
    if (mode && value?.value) {
      if (value.source === "assumed") limits.push(`${mode.label} runs at ${value.from}.`);
      return value.value.value;
    }
    say((mode && gapOf(`${mode.id}.${what === "outdoor" ? "outdoor_airflow" : "supply_airflow"}`)) ?? gapOf("outdoor_airflow") ?? `${mode?.label ?? "A mode"} has no stated ${what} airflow.`);
    return 0;
  };
  const modes = model.modes;
  const fanMode = modes.find((m) => m.kind === "fan_only");
  const coolingModes = modes.filter((m) => m.kind === "cooling");
  const heatingModes = modes.filter((m) => m.kind === "heating");
  // One heating coil at one output: the top stage's.
  const heatMode = heatingModes.at(-1);
  const supply = (m: UnitOperatingMode | undefined): number => flowOf(m, m?.supplyAirflow, "supply");
  const fanOnly = supply(fanMode);
  const stageFlows = coolingModes.map(supply);
  const heatFlow = heatMode && loop.heatingCoilType ? supply(heatMode) : 0;
  const controller = doc["Controller:OutdoorAir"]?.[`${loop.name}_OAController`];
  const outside = (m: UnitOperatingMode | undefined): number => flowOf(m, m?.outdoorAirflow, "outdoor");
  const outdoor = controller ? { fanOnly: outside(fanMode), stages: coolingModes.map(outside), heat: heatMode && loop.heatingCoilType ? outside(heatMode) : 0 } : null;
  // The most outdoor air a mode can bring in is all the air it moves. The ordinary export checks the unit's full airflow only.
  const atMost = (label: string, supplied: number, asked: number): void => {
    const cfm = (m3PerS: number): string => `${Math.round(convert(m3PerS, "m3/s", "cfm")).toLocaleString("en-US")} cfm`;
    // Half a cfm allows for the rounding of a stated airflow.
    if (supplied > 0 && asked > supplied + convert(0.5, "cfm", "m3/s")) say(`${label} asks for ${cfm(asked)} of outdoor air, more than the ${cfm(supplied)} the unit supplies then. Check the outdoor airflow and that mode's supply airflow.`);
  };
  if (outdoor) {
    atMost(fanMode?.label ?? "Fan only", fanOnly, outdoor.fanOnly);
    coolingModes.forEach((m, i) => atMost(m.label, stageFlows[i] ?? 0, outdoor.stages[i] ?? 0));
    if (heatMode && loop.heatingCoilType) atMost(heatMode.label, heatFlow, outdoor.heat);
  }
  for (const t of equipment.terminals ?? []) {
    if (number(doc[t.object]?.[t.name]?.maximum_air_flow_rate) === null) say(`the airflow to ${input.rooms.get(t.zoneName)?.label ?? t.zoneName} isn't stated, so a stage's airflow can't be shared between its rooms. ${t.withoutDiffuser ? "The unit reaches no supply diffuser there. Connect one and give it its airflow. If the room is only exhausted, place its exhaust grille. If the unit doesn't serve the room, take it out of the unit's zone." : "Give its supply diffusers their airflow."}`);
    else if (t.airflow.source === "assumed") limits.push(`${input.rooms.get(t.zoneName)?.label ?? t.zoneName} gets ${t.airflow.detail}.`);
  }
  const unitary = doc["AirLoopHVAC:UnitarySystem"]?.[loop.unitarySystemName];
  const fanCycles = unitary?.no_load_supply_air_flow_rate_method === "None";

  // ---- Tables.
  const grids = coolingModeTables(tables).flatMap((t) => {
    const grid = stageCapacityGrid(t);
    if (typeof grid === "string") {
      say(`its capacity table doesn't cover the airflow the stage runs at: ${grid}.`);
      return [];
    }
    limits.push(...coolingTableCautions(t).map((c) => `${c}.`));
    return [{ stage: t.stage, mode: t.mode, grid, airflowHeld: airflowPastTable(t) !== null }];
  });
  const has = (mode: CoolingMode): boolean => grids.some((g) => g.mode === mode);
  const dries = has("subcooling") || has("hot_gas_reheat");

  // ---- Settings.
  const coolDiffK = toK(required("cooling.differential"));
  const [minutesOn, minutesOff] = [minutes(required("cooling.minimum_on")), minutes(required("cooling.minimum_off"))];
  const stagesUp = coolingModes.slice(1).map((_, i) => ({ delay: minutes(required(stageControlId("cooling", i + 2, "delay"))), diffK: toK(required(stageControlId("cooling", i + 2, "differential"))) }));
  const heatDiffK = loop.heatingCoilType ? toK(required("heating.differential")) : null;
  const always = loop.scheduleName === "AlwaysOn";
  const dryingSetting = (id: UnitControlId): number | null => {
    if (!unitControl(model, id)) return null;
    if (!dries) say(`${unitControl(model, id)?.label} needs a published subcooling or hot gas reheat table.`);
    return required(id);
  };
  const nightOn = dryingSetting("space.unoccupied_humidity_setpoint");
  const outdoorMinF = dryingSetting("dehumidification.outdoor_low_limit");
  let humidity: Plan["humidity"] = null;
  if (dries) {
    const on = required("space.humidity_setpoint");
    const off = required("space.humidity_release");
    const night = nightOn === null || always ? null : { on: nightOn, off: round(nightOn - (on - off), 9) };
    if (night && night.off <= 0) say("The unoccupied humidity setpoint must exceed the occupied on/off difference for a positive release humidity.");
    if (nightOn !== null && always) limits.push("The unit is always occupied. Its unoccupied humidity setting does not apply.");
    if (night && !has("hot_gas_reheat")) limits.push("The unit has subcooling only. It can dry outside its schedule only during a night cooling call.");
    if (outdoorMinF !== null) limits.push(`Drying calls are locked out below ${outdoorMinF} °F outdoors. Compressor minimum run time still applies.`);
    humidity = { on, off, night, outdoorMinC: outdoorMinF === null ? null : toC(outdoorMinF) };
  }
  let economizer: Plan["economizer"] = null;
  if (model.economizer.present === true && controller) {
    const unusable = model.gaps.find((g) => g.id.startsWith("economizer.high_limit") && g.status === "unusable");
    const [dryBulb, enthalpy] = [optional("economizer.high_limit"), optional("economizer.high_limit_enthalpy")];
    if (unusable) say(unusable.message);
    else if (dryBulb === null && enthalpy === null) say(gapOf("economizer.high_limit") ?? "its economizer's high limit is not set.");
    // Listed in the sequence with no value: the run goes by the other limit, and says so.
    else gaps.push(...model.gaps.filter((g) => g.id.startsWith("economizer.high_limit")).map((g) => g.message));
    limits.push(...(model.cautions ?? []).map((c) => c.message));
    economizer = {
      delay: Math.ceil(required("economizer.compressor_delay") / 60 - 1e-9),
      // As the ordinary export writes them, in EnergyPlus's own enthalpy.
      dryBulbC: dryBulb === null ? null : toC(dryBulb), enthalpyJPerKg: enthalpy === null ? null : number(controller.economizer_maximum_limit_enthalpy),
    };
  } else if (model.economizer.present === null && controller) gaps.push("It doesn't say whether it has an economizer, so there is no free cooling in the run.");
  // Reheat alone cannot compete with free cooling. It runs only without a cooling call.
  let dehumidificationPriority: Plan["dehumidificationPriority"];
  if (economizer && has("subcooling")) {
    const choice = paramValue(type.definition, part.values, "dehumidification_priority");
    if (choice !== undefined && choice !== "humidity" && choice !== "economizer") {
      say('set dehumidification_priority to "humidity" or "economizer", or omit it for free cooling first.');
    } else {
      dehumidificationPriority = choice ?? "economizer";
      limits.push(choice === "humidity"
        ? "Drying takes priority. An eligible humidity call holds outdoor air at the mode minimum. Free cooling starts its delay again after release."
        : `Free cooling takes priority${choice === undefined ? " by default" : ""}. While the damper is fully open for free cooling the unit does not dry.`);
    }
  }
  const [nightCool, nightHeat] = always ? [null, null] : [optional("unit.unoccupied_cooling_setpoint"), loop.heatingCoilType ? optional("unit.unoccupied_heating_setpoint") : null];
  if (!always && nightCool === null) gaps.push("No night cooling setpoint is stated, so the unit doesn't cool outside its schedule.");
  if (!always && nightHeat === null && loop.heatingCoilType) gaps.push("No night heating setpoint is stated, so the unit doesn't heat outside its schedule.");

  // ---- What a reader must know of the result.
  limits.push(always
    ? "The unit has no operating schedule, so its occupied hours are the whole day."
    : "Occupied hours are those the unit's own operating schedule runs it. Whole-day values also count the hours it is off.");
  if (!always) limits.push(humidity?.night
    ? `Outside its schedule the damper is closed, with no free cooling. Drying recirculates air at ${humidity.night.on}% RH and releases at ${humidity.night.off}% RH. The run has no warm-up or cool-down before occupancy.`
    : "Outside its schedule the damper is closed, with no free cooling and no drying. The run has no warm-up or cool-down before occupancy.");
  if (loop.ownSchedules?.includes("fan")) limits.push("Its fan keeps its own schedule. A call outside that schedule is counted in its mode's hours, and moves no air.");
  if (loop.ownSchedules?.includes("heating_coil")) limits.push("Its heating coil keeps its own schedule. A call for heat outside that schedule is counted as heating, and adds no heat.");
  if (loop.ownSchedules?.includes("cooling_coil")) limits.push("Its cooling coil's own schedule isn't in the run. The compressors follow the unit's schedule and its night setpoint.");
  if (loop.heatingCoilType) {
    const coil = heatingCoil(doc, unitary);
    if (number(coil?.body.nominal_capacity) === null) gaps.push("No heating capacity is stated. EnergyPlus sizes the heating coil, and the hours of heating depend on that size.");
    if (heatingModes.length > 1) gaps.push(`Its ${heatingModes.length} heating stages run as one at full output, because the unit's data gives the output of the top stage only.`);
    else if (heatMode?.stage === null) gaps.push("It doesn't say how many heating stages it has. Its heating runs as one stage at full output.");
  }
  const seconds = (id: UnitControlId): number => unitControlNumber(model, id) ?? 0;
  const rounded = used.filter((id) => /minimum_o|_delay$/.test(id) && seconds(id) % 60 !== 0);
  if (rounded.length > 0) limits.push(`The run keeps times in whole minutes, so ${rounded.map((id) => `${unitControl(model, id)?.label.toLowerCase()} (${seconds(id)} s)`).join(" and ")} ${rounded.length === 1 ? "is" : "are"} rounded up.`);
  if (dries) {
    if (!has("hot_gas_reheat")) limits.push("It has no hot gas reheat table, so a humid room with no cooling call isn't dried.");
    else if (coolingModes.length > 1) limits.push(`With no cooling call it dries in hot gas reheat at the highest stage with a table for it, stage ${Math.max(...grids.filter((g) => g.mode === "hot_gas_reheat").map((g) => g.stage))}. Its sequence doesn't say which stage.`);
    if (!has("subcooling")) limits.push("It has no subcooling table, so a cooling call is met in normal cooling however humid the room is.");
    const subcools = subcoolingStage(grids);
    if (subcools > 1) limits.push(`Its subcooling table starts at stage ${subcools}, so a cooling call in a humid room runs that stage at its airflow, and stays in subcooling however warm the room is.`);
  }
  if (coolingModes.length > 1) limits.push("A stage above the first stops, after its minimum run time, once the room is back within that stage's differential of setpoint. The control settings give it no release of its own.");
  if (economizer) limits.push("Free cooling opens the outdoor air damper fully, only while outdoor air is cooler than the return. Nothing holds the supply air above a low limit: read the coldest supply air.");
  limits.push(
    "A stage gives its table's steady capacity from its first minute. The run has no start-up loss, and no moisture goes back into the air when a compressor stops with the fan running.",
    "The fan's pressure rise is the same at every airflow, so fan heat and power at a lower stage are too high for a fan that slows down.",
    "Changing between cooling, subcooling and hot gas reheat takes no time.",
    "Compressor power isn't in EnergyPlus's electricity totals for this unit.",
  );
  if (problems.length > 0) return [...new Set(problems)];
  return {
    loop, equipment, operation, grids, fanOnly, fanCycles, stageFlows, heatFlow, outdoor, minutesOn, minutesOff, coolDiffK, heatDiffK, stagesUp, humidity, economizer, dehumidificationPriority,
    schedule: always ? null : loop.scheduleName, night: { coolC: nightCool === null ? null : toC(nightCool), heatC: nightHeat === null ? null : toC(nightHeat) },
    used, gaps, limits: [...new Set(limits)],
  };
}

function heatingCoil(doc: Doc, unitary: Obj | undefined): { readonly type: string; readonly name: string; readonly body: Obj } | undefined {
  const [type, name] = [text(unitary?.heating_coil_object_type), text(unitary?.heating_coil_name)];
  const body = doc[type]?.[name];
  return body ? { type, name, body } : undefined;
}

export function applyStagedUnits(input: StagedUnitExportInput): StagedUnitExport {
  const { options, topology } = input;
  const problems: string[] = [];
  const isList = Array.isArray(options) && options.every((v) => typeof v === "string" && v.trim() !== "");
  if (!isList || options.length === 0) throw new StagedUnitRefusal(["stagedUnits is a list of the units to run in whole stages, by mark or id."]);
  if (input.weatherFileRun) problems.push("It runs on design days only. In one-minute steps a longer run doesn't fit in the results the thermal worker returns.");
  if (input.withVentilation) problems.push("CO2 control and whole stages both set the outdoor air damper. Run them separately.");
  if (input.timestepsPerHour !== undefined && input.timestepsPerHour !== STAGED_STEPS_PER_HOUR) problems.push(`Compressor times are kept to the minute, so it takes ${STAGED_STEPS_PER_HOUR} timesteps an hour. Leave timestepsPerHour out.`);
  if (!topology) problems.push('Units aren\'t simulated on ideal-loads systems. Use hvacMode "auto".');

  const doc: Doc = { ...(input.doc as Doc) };
  const plans: Plan[] = [];
  for (const name of new Set(options)) {
    if (!topology) break;
    const named = topology.equipment.filter((e) => e.equipmentId === name || e.equipmentMark === name);
    const [equipment] = named;
    const loop = topology.airLoops.find((l) => l.equipmentId === equipment?.equipmentId);
    if (named.length > 1) problems.push(`More than one unit is marked ${name}. Use its element id.`);
    else if (!equipment) problems.push(`${name} isn't a unit in this simulation.`);
    else if (equipment.unmapped) problems.push(`${name} isn't simulated: ${equipment.unmapped.replace(/\.+$/, "")}.`);
    else if (!loop) problems.push(`${name} is simulated as ${equipment.systemObject ?? "equipment"}, not on an air loop, so it can't run in stages.`);
    else if (!plans.some((p) => p.equipment === equipment)) {
      const plan = planUnit(doc, input, equipment, loop);
      if ("loop" in plan) plans.push(plan);
      else problems.push(...plan);
    }
  }
  const days = Object.keys(doc["SizingPeriod:DesignDay"] ?? {}).length;
  // State, capacities, supply and outdoor airflows and supply temperature for a unit, four values for a room, and the two clock lines of a step.
  const series = plans.reduce((n, p) => n + 6 + 4 * p.loop.servedZoneNames.length, 2);
  const bytes = days * 24 * STAGED_STEPS_PER_HOUR * series * ESO_BYTES_PER_VALUE;
  if (bytes > ESO_BUDGET_BYTES) problems.push(`One-minute results of these units over ${days} design days are about ${(bytes / 1024 / 1024).toFixed(1)} MB, more than the thermal worker returns (${(ESO_BUDGET_BYTES / 1024 / 1024).toFixed(1)} MB). Name fewer units, or give the site fewer design days.`);
  if (problems.length > 0 || !topology) throw new StagedUnitRefusal([...new Set(problems)]);

  const watched = new Set<ElementId>();
  doc.Timestep = { "Timestep 1": { number_of_timesteps_per_hour: STAGED_STEPS_PER_HOUR } };
  // The standard report is written for four steps an hour. At sixty it wouldn't fit in the file the worker returns.
  doc["Output:Variable"] = {};
  const units = plans.map((plan, i) => {
    watched.add(plan.equipment.equipmentId);
    for (const id of planRecordIds(plan.operation.model, plan.used)) watched.add(id);
    return writeUnit(doc, input, plan, i + 1);
  });
  const staged = new Map(units.map((u) => [u.equipmentId, u]));
  return {
    doc,
    report: { timestepsPerHour: STAGED_STEPS_PER_HOUR, units },
    topology: {
      ...topology,
      airLoops: topology.airLoops.map((l) => {
        if (!staged.has(l.equipmentId)) return l;
        const { unitarySystemName: _none, ...rest } = l;
        return { ...rest, coolingCoilType: "Coil:UserDefined", fanType: "Fan:ConstantVolume" };
      }),
      equipment: topology.equipment.map((e) => {
        const unit = staged.get(e.equipmentId);
        if (!unit) return e;
        const table = e.coolingTable;
        return {
          ...e, systemObject: "Coil:UserDefined", systemName: `Staged${units.indexOf(unit) + 1}_Coil`,
          ...(table ? { coolingTable: { ...table, ...(table.dehumidification ? { dehumidification: { ...table.dehumidification, limits: unit.limits } } : {}) } } : {}),
        };
      }),
    },
    watchedElementIds: [...watched],
  };
}

/** Erl reads a compound condition right only when every part has its own parentheses. */
const all = (...parts: readonly string[]): string => parts.reduce((a, b, i) => (i === 0 ? `(${b})` : `(${a} && (${b}))`), "");
const any = (...parts: readonly string[]): string => parts.reduce((a, b, i) => (i === 0 ? `(${b})` : `(${a} || (${b}))`), "");
const when = (condition: string, ...then: readonly string[]): readonly string[] => [`IF ${condition}`, ...then, "ENDIF"];

function writeUnit(doc: Doc, input: StagedUnitExportInput, plan: Plan, index: number): CompiledStagedUnit {
  const { loop, equipment, operation } = plan;
  const pre = `Staged${index}`;
  const n = (what: string): string => `${pre}_${what}`;
  const put = (cls: string, name: string, body: Obj): void => {
    doc[cls] = { ...doc[cls], [name]: body };
  };
  const drop = (cls: string, which: (name: string, body: Obj) => boolean): void => {
    const kept = Object.entries(doc[cls] ?? {}).filter(([name, body]) => !which(name, body));
    if (kept.length > 0) doc[cls] = Object.fromEntries(kept);
    else delete doc[cls];
  };
  /**
   * The unit's fan, heating coil or air terminal, free of the unit's own schedule: the control below decides when it runs,
   * on a night call too, and on that schedule EnergyPlus would let no air through. A section that states a schedule keeps
   * it, even when it is the same one as the unit's.
   */
  const atAnyHour = (body: Obj, section?: "fan" | "heating_coil"): Obj =>
    (plan.schedule === null || (section && loop.ownSchedules?.includes(section)) ? body : { ...body, availability_schedule_name: "AlwaysOn" });
  const kgPerS = (m3PerS: number): number => round(m3PerS * standardAirDensity(input.elevationM), 8);

  // ---- The unit's own objects, in place of its unitary system's.
  const unitaryName = text(loop.unitarySystemName);
  const unitary = doc["AirLoopHVAC:UnitarySystem"]?.[unitaryName] ?? {};
  const [fanType, fanName] = [text(unitary.supply_fan_object_type), text(unitary.supply_fan_name)];
  const fan = doc[fanType]?.[fanName] ?? {};
  const oldCoil = text(unitary.cooling_coil_name);
  const dx = doc["Coil:Cooling:DX"]?.[oldCoil] ?? {};
  const heater = heatingCoil(doc, unitary);
  const supplyNode = text(unitary.air_outlet_node_name);
  const coilName = n("Coil");
  const top = Math.max(plan.fanOnly, plan.heatFlow, ...plan.stageFlows);
  put("Fan:ConstantVolume", fanName, { ...atAnyHour(fan, "fan"), maximum_flow_rate: round(top, 6) });
  put("Coil:UserDefined", coilName, {
    overall_model_simulation_program_calling_manager_name: n("CoilModel_Call"), model_setup_and_sizing_program_calling_manager_name: n("CoilSetup_Call"),
    number_of_air_connections: 1, air_connection_1_inlet_node_name: dx.evaporator_inlet_node_name, air_connection_1_outlet_node_name: dx.evaporator_outlet_node_name, plant_connection_is_used: "No",
  });
  if (heater) put(heater.type, heater.name, { ...atAnyHour(heater.body, "heating_coil"), temperature_setpoint_node_name: heater.body.air_outlet_node_name });
  const pieces = [
    { type: "Fan:ConstantVolume", name: fanName, inlet: text(fan.air_inlet_node_name), outlet: text(fan.air_outlet_node_name) },
    { type: "Coil:UserDefined", name: coilName, inlet: text(dx.evaporator_inlet_node_name), outlet: text(dx.evaporator_outlet_node_name) },
    ...(heater ? [{ type: heater.type, name: heater.name, inlet: text(heater.body.air_inlet_node_name), outlet: text(heater.body.air_outlet_node_name) }] : []),
  ];
  const inOrder: typeof pieces = [];
  for (let at: string = text(unitary.air_inlet_node_name); inOrder.length < pieces.length; ) {
    const next = pieces.find((p) => p.inlet === at);
    if (!next) throw new Error(`${loop.name}: its fan and coils don't join up at ${at}.`);
    inOrder.push(next);
    at = next.outlet;
  }
  const branch = `${loop.name}_SupplyBranch`;
  const before = (doc.Branch?.[branch]?.components ?? []) as readonly Obj[];
  put("Branch", branch, {
    components: before.flatMap((c): readonly Obj[] => (c.component_name === unitaryName ? inOrder.map((p) => ({ component_object_type: p.type, component_name: p.name, component_inlet_node_name: p.inlet, component_outlet_node_name: p.outlet })) : [c])),
  });
  drop("AirLoopHVAC:UnitarySystem", (name) => name === unitaryName);
  drop("UnitarySystemPerformance:Multispeed", (name) => name.startsWith(`${unitaryName}_`));
  drop("OutdoorAir:Node", (name) => name === dx.condenser_inlet_node_name);
  drop("ZoneControl:Humidistat", (_, body) => body.zone_name === loop.controlZoneName);
  if (fanType !== "Fan:ConstantVolume") drop(fanType, (name) => name === fanName);
  for (const cls of Object.keys(doc)) {
    if (cls.startsWith("Coil:Cooling:DX") || cls.startsWith("Curve:") || cls.startsWith("Table:")) drop(cls, (name) => name === oldCoil || name.startsWith(`${oldCoil}_`));
    if (cls.startsWith("SetpointManager:")) drop(cls, (name) => name.startsWith(`${loop.name}_`));
  }
  // The control below decides when the unit is off, so EnergyPlus must not shut its air loop.
  put("AvailabilityManager:Scheduled", `${loop.name}_AvailMgr`, { schedule_name: "AlwaysOn" });
  if (doc.AirLoopHVAC?.[loop.name]) put("AirLoopHVAC", loop.name, { ...doc.AirLoopHVAC[loop.name], design_supply_air_flow_rate: round(top, 6) });

  // ---- The published tables, in °C and W.
  for (const { stage, mode, grid } of plan.grids) {
    const code = `${stage}${STAGED_COOLING_MODES.indexOf(mode)}`;
    const axes = [["WetBulb", grid.ewbF], ["DryBulb", grid.edbF], ["Outdoor", grid.odbF]] as const;
    axes.forEach(([axis, values]) => {
      put("Table:IndependentVariable", n(`${axis}${code}`), {
        interpolation_method: "Linear", extrapolation_method: "Constant", minimum_value: toC(values[0] ?? 0), maximum_value: toC(values.at(-1) ?? 0), unit_type: "Temperature", values: values.map((v) => ({ value: toC(v) })),
      });
    });
    put("Table:IndependentVariableList", n(`Axes${code}`), { independent_variables: axes.map(([axis]) => ({ independent_variable_name: n(`${axis}${code}`) })) });
    for (const [what, values] of [["Total", grid.totalBtuh], ["Sensible", grid.sensibleBtuh]] as const) {
      put("Table:Lookup", n(`${what}${code}`), { independent_variable_list_name: n(`Axes${code}`), normalization_method: "None", output_unit_type: "Dimensionless", values: values.map((v) => ({ output_value: round(v * BTUH_TO_W, 4) })) });
      put("EnergyManagementSystem:CurveOrTableIndexVariable", n(`Read${what}${code}`), { curve_or_table_object_name: n(`${what}${code}`) });
    }
  }

  // ---- What the programs read and set.
  const sensor = (what: string, key: string, variable: string): string => {
    put("EnergyManagementSystem:Sensor", n(what), { output_variable_or_output_meter_index_key_name: key, output_variable_or_output_meter_name: variable });
    return n(what);
  };
  const actuator = (what: string, name: string, type: string, control: string): string => {
    put("EnergyManagementSystem:Actuator", n(what), { actuated_component_unique_name: name, actuated_component_type: type, actuated_component_control_type: control });
    return n(what);
  };
  const internal = (what: string, type: string): string => {
    put("EnergyManagementSystem:InternalVariable", n(what), { internal_data_index_key_name: coilName, internal_data_type: type });
    return n(what);
  };
  const globals: string[] = [];
  const global = (what: string): string => {
    put("EnergyManagementSystem:GlobalVariable", n(`${what}_Value`), { variables: [{ erl_variable_name: n(what) }] });
    globals.push(n(what));
    return n(what);
  };
  const program = (what: string, callingPoint: string, lines: readonly string[]): void => {
    put("EnergyManagementSystem:Program", n(what), { lines: lines.map((program_line) => ({ program_line })) });
    put("EnergyManagementSystem:ProgramCallingManager", n(`${what}_Call`), { energyplus_model_calling_point: callingPoint, programs: [{ program_name: n(what) }] });
  };
  const zone = text(loop.controlZoneName);
  const room = sensor("Room", zone, "Zone Mean Air Temperature");
  const coolSet = sensor("CoolSetpoint", zone, "Zone Thermostat Cooling Setpoint Temperature");
  const outdoorDry = sensor("OutdoorDry", "Environment", "Site Outdoor Air Drybulb Temperature");
  const pressure = sensor("Pressure", "Environment", "Site Outdoor Air Barometric Pressure");
  const stages = plan.stageFlows.map((flow, i) => ({ number: i + 1, flow, outdoor: plan.outdoor?.stages[i] ?? 0, on: global(`On${i + 1}`), age: global(`Age${i + 1}`), served: global(`Served${i + 1}`) }));
  const stageCount = stages.length;
  const [cool, heat, dry, mode, stage, heatOn, open, openAge, off, total, sensible, state, ready] = ["Cool", "Heat", "Dry", "Mode", "Stage", "HeatOn", "Open", "OpenAge", "FanOff", "Total", "SensibleHeat", "State", "Ready"].map(global) as [string, string, string, string, string, string, string, string, string, string, string, string, string];

  // A unit with no schedule reports the same state as before.
  const unoccupied = plan.schedule === null ? null : global("Unoccupied");

  // ---- Start of a design day: every compressor may start at once.
  program("Start", "BeginNewEnvironment", [
    ...globals.filter((g) => g !== ready && !stages.some((s) => s.age === g)).map((g) => `SET ${g} = 0`),
    ...stages.map((s) => `SET ${s.age} = 1440`),
    `SET ${ready} = 1`,
  ]);

  // ---- The decision, once a minute.
  const local = (what: string): string => `${pre}L_${what}`;
  const [occupied, coolAt, heatAt, want, begun, flow, air] = ["Occupied", "CoolAt", "HeatAt", "Want", "Begun", "Flow", "Air"].map(local) as [string, string, string, string, string, string, string];
  // EnergyPlus runs this before its first design day has begun, when no value is set yet.
  const lines: string[] = [`SET ${begun} = 0`, ...when(`${ready} == 1`, `SET ${begun} = 1`), ...when(`${begun} == 0`, `RUN ${n("Start")}`)];
  lines.push(`SET ${occupied} = 1`, `SET ${coolAt} = ${coolSet}`);
  const heats = heater !== undefined && plan.heatDiffK !== null;
  if (heats) lines.push(`SET ${heatAt} = ${sensor("HeatSetpoint", zone, "Zone Thermostat Heating Setpoint Temperature")}`);
  if (plan.schedule !== null) {
    // Out of reach, so nothing calls: a night setpoint nobody states keeps the unit off.
    const night = [`SET ${occupied} = 0`, `SET ${coolAt} = ${plan.night.coolC === null ? 1000 : round(plan.night.coolC, 4)}`, ...(heats ? [`SET ${heatAt} = ${plan.night.heatC === null ? -1000 : round(plan.night.heatC, 4)}`] : [])];
    lines.push(...when(`${sensor("Schedule", plan.schedule, "Schedule Value")} <= 0`, ...night), `SET ${unoccupied} = 1 - ${occupied}`);
  }
  lines.push(`IF ${room} > ${coolAt}`, `SET ${cool} = 1`, `ELSEIF ${room} <= (${coolAt} - ${round(plan.coolDiffK, 5)})`, `SET ${cool} = 0`, "ENDIF");
  if (heats) lines.push(`IF ${room} < ${heatAt}`, `SET ${heat} = 1`, `ELSEIF ${room} >= (${heatAt} + ${round(plan.heatDiffK ?? 0, 5)})`, `SET ${heat} = 0`, "ENDIF", ...when(`${cool} == 1`, `SET ${heat} = 0`));

  const dryingFirst = plan.dehumidificationPriority === "humidity";
  const waitForFreeCooling = (delay: number) => when(all(`${open} == 1`, `${openAge} <= ${delay}`), `SET ${want} = 0`);
  // Free cooling: on a cooling call while occupied, while outdoor air is under every limit stated and cooler than the return.
  if (plan.economizer) {
    const returned = sensor("Return", text(doc["Controller:OutdoorAir"]?.[`${loop.name}_OAController`]?.return_air_node_name), "System Node Temperature");
    const { dryBulbC, enthalpyJPerKg, delay } = plan.economizer;
    const conditions = [`${occupied} == 1`, `${cool} == 1`, `${outdoorDry} < ${returned}`];
    if (dryBulbC !== null) conditions.push(`${outdoorDry} <= ${round(dryBulbC, 4)}`);
    if (enthalpyJPerKg !== null) {
      lines.push(`SET ${local("OutdoorHeat")} = @HFnTdbW ${outdoorDry} ${sensor("OutdoorHumidity", "Environment", "Site Outdoor Air Humidity Ratio")}`);
      conditions.push(`${local("OutdoorHeat")} <= ${enthalpyJPerKg}`);
    }
    lines.push(`IF ${all(...conditions)}`, `SET ${open} = 1`, `SET ${openAge} = ${openAge} + 1`, "ELSE", `SET ${open} = 0`, `SET ${openAge} = 0`, "ENDIF");
    // openAge counts this minute, so a delay of 5 lets compressors in on the sixth.
    lines.push(`SET ${want} = ${cool}`);
    // With drying first, consider the actual stage request before applying the economizer delay.
    if (!dryingFirst) lines.push(...waitForFreeCooling(delay));
  } else lines.push(`SET ${want} = ${cool}`);
  // Each stage after the first: the one below has served the call for the delay, and the room is still past the stage's differential.
  plan.stagesUp.forEach(({ delay, diffK }, i) => {
    const below = stages[i];
    if (below) lines.push(...when(all(`${want} == ${i + 1}`, `${below.on} == 1`, `${below.served} >= ${delay}`, `${room} >= (${coolAt} + ${round(diffK, 5)})`), `SET ${want} = ${i + 2}`));
  });

  if (plan.humidity) {
    const humid = sensor("Humidity", zone, "Zone Air Relative Humidity");
    const reheats = plan.grids.filter((g) => g.mode === "hot_gas_reheat").map((g) => g.stage);
    // A unit that publishes subcooling only above stage 1 dries with every stage up to it, whichever stage the temperature calls for.
    const subcools = subcoolingStage(plan.grids);
    const together = subcools > 1;
    // Released on a heating call, in priority free cooling and in stage 2 cooling unless the stages dry together, as well as at its release humidity.
    const { night, outdoorMinC } = plan.humidity;
    const allowed = [...(night ? [] : [`${occupied} == 1`]), `${heat} == 0`, ...(dryingFirst ? [] : [`${open} == 0`]), ...(together ? [] : [`${want} < 2`])];
    if (outdoorMinC !== null) allowed.push(`${outdoorDry} >= ${round(outdoorMinC, 5)}`);
    if (stageCount > 1 && !together) allowed.push(any(`${stages[1]?.on} == 0`, `${mode} > 0`));
    if (reheats.length === 0) allowed.push(`${cool} == 1`);
    if (!plan.grids.some((g) => g.mode === "subcooling")) allowed.push(`${cool} == 0`);
    const limit = local("DryAt");
    lines.push(`SET ${limit} = ${plan.humidity.on}`, ...when(`${dry} == 1`, `SET ${limit} = ${plan.humidity.off} + 0.000001`));
    if (night) lines.push(...when(`${occupied} == 0`, `SET ${limit} = ${night.on}`, ...when(`${dry} == 1`, `SET ${limit} = ${night.off} + 0.000001`)));
    lines.push(`IF ${all(`${humid} >= ${limit}`, ...allowed)}`, `SET ${dry} = 1`, "ELSE", `SET ${dry} = 0`, "ENDIF");
    if (reheats.length > 0) lines.push(...when(all(`${dry} == 1`, `${cool} == 0`), `SET ${want} = ${Math.max(...reheats)}`));
    if (together) lines.push(...when(all(`${dry} == 1`, `${cool} == 1`, `${want} < ${subcools}`), `SET ${want} = ${subcools}`));
  }

  if (dryingFirst && plan.economizer) {
    // Use this minute's eligible, latched call. A raw RH comparison misses the release band.
    lines.push(...when(`${dry} == 1`, `SET ${open} = 0`, `SET ${openAge} = 0`), ...waitForFreeCooling(plan.economizer.delay));
  }

  // Compressors: stop from the top down, start from the bottom up, each no sooner than its own minimum time allows.
  for (const s of [...stages].reverse()) {
    const above = stages[s.number];
    lines.push(...when(all(`${s.on} == 1`, `${want} < ${s.number}`, ...(above ? [`${above.on} == 0`] : []), `${s.age} >= ${plan.minutesOn}`), `SET ${s.on} = 0`, `SET ${s.age} = 0`));
  }
  for (const s of stages) {
    const below = stages[s.number - 2];
    lines.push(...when(all(`${s.on} == 0`, `${want} >= ${s.number}`, ...(below ? [`${below.on} == 1`] : []), `${s.age} >= ${plan.minutesOff}`), `SET ${s.on} = 1`, `SET ${s.age} = 0`));
  }
  lines.push(`SET ${stage} = ${stages.map((s) => s.on).join(" + ")}`);
  for (const s of stages) {
    lines.push(`SET ${s.age} = ${s.age} + 1`, `IF ${all(`${cool} == 1`, `${s.on} == 1`)}`, `SET ${s.served} = ${s.served} + 1`, "ELSE", `SET ${s.served} = 0`, "ENDIF");
  }
  // The mode follows the call. A compressor held on by its minimum run keeps the mode it has.
  lines.push(`IF ${dry} == 1`, `SET ${mode} = 2 - ${cool}`, `ELSEIF ${cool} == 1`, `SET ${mode} = 0`, `ELSEIF ${stage} == 0`, `SET ${mode} = 0`, "ENDIF");
  // A stage with no table for the mode runs in the nearest one it has.
  for (const s of stages) {
    const has = (m: number): boolean => plan.grids.some((g) => g.stage === s.number && STAGED_COOLING_MODES.indexOf(g.mode) === m);
    for (const m of [2, 1]) if (!has(m)) lines.push(...when(all(`${stage} == ${s.number}`, `${mode} == ${m}`), `SET ${mode} = ${m === 2 && has(1) ? 1 : 0}`));
  }
  lines.push(`SET ${heatOn} = 0`);
  if (heats) lines.push(...when(all(`${heat} == 1`, `${stage} == 0`), `SET ${heatOn} = 1`));

  // Airflow and outdoor air of what is running.
  lines.push(`SET ${flow} = ${kgPerS(plan.fanOnly)}`, `SET ${air} = ${kgPerS(plan.outdoor?.fanOnly ?? 0)}`);
  for (const s of stages) lines.push(...when(`${stage} == ${s.number}`, `SET ${flow} = ${kgPerS(s.flow)}`, `SET ${air} = ${kgPerS(s.outdoor)}`));
  if (heats) lines.push(...when(`${heatOn} == 1`, `SET ${flow} = ${kgPerS(plan.heatFlow)}`, `SET ${air} = ${kgPerS(plan.outdoor?.heat ?? 0)}`));
  // Outside the schedule the damper is closed and the fan runs only on a call.
  lines.push(...when(`${occupied} == 0`, `SET ${air} = 0`));
  if (plan.economizer) lines.push(...when(`${open} == 1`, `SET ${air} = ${flow}`));
  lines.push(`SET ${off} = 0`);
  if (plan.fanCycles || plan.schedule !== null) {
    lines.push(...when(all(`${stage} == 0`, `${heatOn} == 0`, `${open} == 0`, ...(plan.fanCycles ? [] : [`${occupied} == 0`])), `SET ${off} = 1`, `SET ${flow} = 0`, `SET ${air} = 0`));
  }
  const terminals = (equipment.terminals ?? []).map((t) => ({ ...t, m3PerS: number(doc[t.object]?.[t.name]?.maximum_air_flow_rate) ?? 0 }));
  const terminalSum = terminals.reduce((a, t) => a + t.m3PerS, 0);
  terminals.forEach((t, i) => {
    const share = t.m3PerS / terminalSum;
    put(t.object, t.name, { ...atAnyHour(doc[t.object]?.[t.name] ?? {}), maximum_air_flow_rate: round(top * share, 6) });
    lines.push(`SET ${actuator(`Supply${i + 1}`, t.name, t.object, "Mass Flow Rate")} = ${flow} * ${round(share, 8)}`);
  });
  const controllerName = `${loop.name}_OAController`;
  const controller = doc["Controller:OutdoorAir"]?.[controllerName];
  if (controller) {
    const { economizer_maximum_limit_dry_bulb_temperature: _dry, economizer_maximum_limit_enthalpy: _enthalpy, ...rest } = controller;
    put("Controller:OutdoorAir", controllerName, { ...rest, economizer_control_type: "NoEconomizer", maximum_outdoor_air_flow_rate: round(top, 6) });
    lines.push(`SET ${actuator("OutdoorAir", controllerName, "Outdoor Air Controller", "Air Mass Flow Rate")} = ${air}`);
  }
  // A setpoint out of reach is the coil's full output, or none.
  if (heater) lines.push(`SET ${actuator("HeatSet", text(heater.body.air_outlet_node_name), "System Node Setpoint", "Temperature Setpoint")} = (150 * ${heatOn}) - 50`);
  program("Control", "BeginTimestepBeforePredictor", lines);

  // ---- The coil: the running mode's table at the air entering it.
  const [inT, inW, inM] = [internal("EnteringDry", "Inlet Temperature for Air Connection 1"), internal("EnteringHumidity", "Inlet Humidity Ratio for Air Connection 1"), internal("EnteringFlow", "Inlet Mass Flow Rate for Air Connection 1")];
  const [outT, outW, outM] = [actuator("LeavingDry", coilName, "Air Connection 1", "Outlet Temperature"), actuator("LeavingHumidity", coilName, "Air Connection 1", "Outlet Humidity Ratio"), actuator("LeavingFlow", coilName, "Air Connection 1", "Mass Flow Rate")];
  const [wet, which, held, hin, hout, hdry, dewT, soaked] = ["WetBulb", "Which", "Held", "HeatIn", "HeatOut", "HeatDry", "Saturated", "Soaked"].map(local) as [string, string, string, string, string, string, string, string];
  const coil: string[] = [`SET ${outM} = ${inM}`, `SET ${outT} = ${inT}`, `SET ${outW} = ${inW}`, `SET ${total} = 0`, `SET ${sensible} = 0`, `SET ${held} = 0`, `SET ${soaked} = 0`];
  const readings = plan.grids.flatMap(({ stage: s, mode: m, grid }, i) => {
    const code = `${s}${STAGED_COOLING_MODES.indexOf(m)}`;
    const past = (v: string, values: readonly number[], bit: number): readonly string[] => when(any(`${v} < ${round(toC(values[0] ?? 0), 6)}`, `${v} > ${round(toC(values.at(-1) ?? 0), 6)}`), `SET ${held} = ${held} + ${bit}`);
    return [
      `${i === 0 ? "IF" : "ELSEIF"} ${which} == ${code}`,
      `SET ${total} = @CurveValue ${n(`ReadTotal${code}`)} ${wet} ${inT} ${outdoorDry}`,
      `SET ${sensible} = @CurveValue ${n(`ReadSensible${code}`)} ${wet} ${inT} ${outdoorDry}`,
      ...past(wet, grid.ewbF, 1), ...past(inT, grid.edbF, 2), ...past(outdoorDry, grid.odbF, 4),
    ];
  });
  coil.push(...when(
    all(`${stage} > 0`, `${inM} > 0`),
    `SET ${wet} = @TwbFnTdbWPb ${inT} ${inW} ${pressure}`, `SET ${which} = (10 * ${stage}) + ${mode}`,
    ...readings, "ENDIF",
    `SET ${sensible} = @Min ${sensible} ${total}`,
    // Latent leaves at the entering dry bulb, then sensible. The total is the enthalpy the air loses.
    `SET ${hin} = @HFnTdbW ${inT} ${inW}`, `SET ${hout} = ${hin} - (${total} / ${inM})`, `SET ${hdry} = ${hin} - ((${total} - ${sensible}) / ${inM})`,
    `SET ${outW} = @WFnTdbH ${inT} ${hdry}`, `SET ${outT} = @TdbFnHW ${hout} ${outW}`,
    `SET ${dewT} = @TsatFnHPb ${hout} ${pressure}`,
    ...when(`${outT} < ${dewT}`, `SET ${outT} = ${dewT}`, `SET ${outW} = @WFnTdbH ${dewT} ${hout}`, `SET ${soaked} = 1`),
  ));
  coil.push(`SET ${state} = ${stage} + (${STATE.mode} * ${mode}) + (${STATE.heating} * ${heatOn}) + (${STATE.freeCooling} * ${open}) + (${STATE.fanOff} * ${off}) + (${STATE.heldAt} * ${held}) + (${STATE.saturated} * ${soaked})${unoccupied === null ? "" : ` + (${STATE.unoccupied} * ${unoccupied})`}`);
  program("CoilSetup", "UserDefinedComponentModel", [`SET ${local("Unused")} = 0`]);
  program("CoilModel", "UserDefinedComponentModel", coil);

  // ---- What the run reports.
  let count = 0;
  const report = (key: string, variable: string): void => put("Output:Variable", `${pre} ${(count += 1)}`, { key_value: key, variable_name: variable, reporting_frequency: "Timestep" });
  const value = (what: string, erl: string, units: string): string => {
    put("EnergyManagementSystem:OutputVariable", n(`${what}_Output`), { ems_variable_name: erl, type_of_data_in_variable: "Averaged", update_frequency: "SystemTimestep", ...(units ? { units } : {}) });
    report("EMS", n(`${what}_Output`));
    return n(`${what}_Output`);
  };
  const outdoorNode = controller ? text(controller.actuator_node_name) : null;
  const names = { state: value("State", state, ""), totalW: value("Total", total, "W"), sensibleW: value("Sensible", sensible, "W"), supplyNode, outdoorNode };
  report(supplyNode, STAGED_NODE_VARIABLES.airflow);
  report(supplyNode, STAGED_NODE_VARIABLES.dryBulbC);
  if (outdoorNode !== null) report(outdoorNode, STAGED_NODE_VARIABLES.airflow);
  const rooms = loop.servedZoneNames.flatMap((zoneName): readonly CompiledStagedRoom[] => {
    const found = input.rooms.get(zoneName);
    for (const v of Object.values(STAGED_ROOM_VARIABLES)) report(zoneName, v);
    return found ? [{ spaceId: found.spaceId, zoneName, label: found.label }] : [];
  });
  const control = input.rooms.get(zone);
  const controlRoom = control?.label ?? zone;
  const controlHeat = (control ? roomCapacitanceOf(input.roomCapacitance, control.spaceId) : input.roomCapacitance).heat.multiple;
  const needs = loop.servedZoneNames.map((z) => input.rooms.get(z)?.outdoorAirM3PerS ?? null);
  return {
    equipmentId: equipment.equipmentId, equipmentMark: equipment.equipmentMark, airLoopName: loop.name, controlRoom, controlZoneName: zone, stages: stageCount, rooms,
    roomCapacitance: { ...input.roomCapacitance, rooms: input.roomCapacitance.rooms.filter((r) => rooms.some((x) => x.spaceId === r.spaceId)) },
    controls: [...new Set(plan.used)].flatMap((id) => {
      const c = unitControl(operation.model, id);
      return c?.text ? [{ id, label: c.label, text: c.text, from: c.from }] : [];
    }),
    ...(plan.dehumidificationPriority ? { dehumidificationPriority: plan.dehumidificationPriority } : {}),
    ...(plan.humidity?.night ? { unoccupiedHumiditySetpointPct: plan.humidity.night.on } : {}),
    scheduled: plan.schedule !== null, minimumOnMinutes: plan.minutesOn, minimumOffMinutes: plan.minutesOff, humiditySetpointPct: plan.humidity?.on ?? null,
    outdoorAirNeedM3PerS: controller && needs.every((v) => v !== null) ? round(needs.reduce((a, v) => a + (v ?? 0), 0), 6) : null,
    airflowHeld: plan.grids.filter((g) => g.airflowHeld).map(({ stage: s, mode: m }) => ({ stage: s, mode: m })),
    series: names, gaps: plan.gaps, limits: [capacitanceLimit(controlRoom, controlHeat), ...plan.limits, ...conflictWarnings(operation.model, plan.used, true)],
  };
}
