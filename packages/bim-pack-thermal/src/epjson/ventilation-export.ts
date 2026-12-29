// SPDX-License-Identifier: Apache-2.0
import { spaceLabel, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-pack/runtime";
import { cfmWords, floorAreaBounds, OCCUPANT_DIVERSITY_POINT, readVentilationControl, roomOutdoorAirNeed, roomOutdoorAirRates, type FloorAreaBounds, type RoomOutdoorAirRates, type StatedVentilationControl, type UnitVentilationControlInput, type VentilationControl } from "../ventilation-control";
import { byMembership } from "./air-loop-membership";
import type { HvacTopologyAirLoopSummary, HvacTopologySummary } from "./hvac-topology";
import { RunInputRefusal } from "./run-input-refusal";

/**
 * Puts CO2, one other contaminant and each unit's outdoor airflow control into
 * an EnergyPlus document that is otherwise complete. A run that doesn't ask
 * for them never gets here, so its document doesn't change.
 *
 * EnergyPlus has no return air CO2 sensor object. Its Energy Management System
 * (EMS) reads the CO2 at the unit's return node and sets the controller's
 * MINIMUM outdoor airflow, not its airflow. Free cooling, exhaust make-up, the
 * outdoor air fraction limit and the fan stay with EnergyPlus's own outdoor air
 * controller, and win over the minimum there.
 */

/** CO2 a person gives off, m³/s for each watt of activity: EnergyPlus's default (Input Output Reference, People, Carbon Dioxide Generation Rate). */
export const ENERGYPLUS_CO2_M3_PER_S_W = 3.82e-8;
/** The largest rate EnergyPlus takes, ten times its default. */
const CO2_RATE_MAX = 3.82e-7;

export interface RoomContaminantInput {
  readonly spaceId: string;
  /** What the room gives off, m³/s of the contaminant. */
  readonly generationM3PerS: number;
  /** What is taken out in the room, as the airflow of clean air that would do the same, m³/s. */
  readonly removalM3PerS?: number;
  /** `occupancy` follows the room's people schedule. Default `always_on`. */
  readonly follows?: "always_on" | "occupancy";
}

/** One contaminant besides CO2: EnergyPlus carries one in a run. Concentrations in ppm by volume. */
export interface ContaminantRunInput {
  readonly name: string;
  readonly outdoorPpm: number;
  readonly limitPpm?: number;
  readonly rooms: readonly RoomContaminantInput[];
}

export interface VentilationRunOptions {
  /** Outdoor CO2, ppm. Required: the result follows it one for one. */
  readonly outdoorCo2Ppm: number;
  /** Hours above this room CO2 are counted. Without it they are not. */
  readonly co2LimitPpm?: number;
  /** CO2 from each person, m³/s for each watt of activity. Default `ENERGYPLUS_CO2_M3_PER_S_W`. */
  readonly peopleCo2M3PerSPerW?: number;
  readonly contaminant?: ContaminantRunInput;
  /** A trial control for a unit, by element id or mark. The rest follow the model. */
  readonly units?: Readonly<Record<string, UnitVentilationControlInput>>;
}

/** The run can't be made as asked. Each problem says what to add. */
export class VentilationControlRefusal extends RunInputRefusal {
  constructor(problems: readonly string[]) {
    super("The CO2 and ventilation run needs more", "ventilation_input", problems);
    this.name = "VentilationControlRefusal";
  }
}

export interface CompiledVentilationRoom extends RoomOutdoorAirRates {
  readonly zoneName: string;
  /** The part of the room's need counted for this unit: 1 unless other units bring outdoor air to the room and every one's supply airflow there is stated. */
  readonly share: number;
  /** The zone whose thermostat sets whether the air this room gets is warm or cool. */
  readonly thermostatZoneName: string;
}

export interface CompiledUnitVentilation {
  readonly equipmentId: ElementId;
  readonly equipmentMark: string;
  readonly airLoopName: string;
  readonly control: VentilationControl;
  readonly response: "fixed" | "occupancy" | "linear_reset" | "two_position" | "iaq_procedure";
  /** Where the control was read. */
  readonly from: string;
  /** The least and most outdoor airflow the control asks for, m³/s. Null: the unit's outdoor air is as in a run without CO2. */
  readonly minimumM3PerS: number | null;
  readonly maximumM3PerS: number | null;
  /** Σ Ra·Az/Ez of its rooms, m³/s, with cool supply air: the control never asks for less. Null when a room has no rates. */
  readonly areaFloorM3PerS: number | null;
  /** The same with warm supply air in every room. Absent: no room's need changes with the air supplied. */
  readonly areaFloorWarmM3PerS?: number;
  readonly lowPpm: number | null;
  readonly highPpm: number | null;
  readonly contaminantSetpointPpm: number | null;
  /** The rooms a room sensor is in. Empty for a return sensor. */
  readonly sensorZoneNames: readonly string[];
  readonly returnNode: string;
  readonly outdoorNode: string;
  /** Names of the EMS values reported for it. */
  readonly ems?: { readonly target: string; readonly reading: string };
  readonly rooms: readonly CompiledVentilationRoom[];
  readonly notes: readonly string[];
}

export interface CompiledVentilation {
  readonly outdoorCo2Ppm: number;
  readonly co2LimitPpm: number | null;
  readonly peopleCo2M3PerSPerW: number;
  readonly contaminant: { readonly name: string; readonly outdoorPpm: number; readonly limitPpm: number | null } | null;
  readonly timestepsPerHour: number;
  readonly rooms: readonly { readonly spaceId: ElementId; readonly zoneName: string; readonly label: string; readonly airLoopNames: readonly string[]; /** The run puts people in it, so it must report how many. */ readonly hasPeople: boolean }[];
  readonly units: readonly CompiledUnitVentilation[];
  /** False for a weather-file run: the control runs, but its series are too long to send back. */
  readonly reported: boolean;
}

type Obj = Record<string, unknown>;
type Doc = Record<string, Record<string, Obj>>;

const SCHEDULE_LIMITS = "Ventilation_Number";
const NAMES = {
  outdoorCo2: "Ventilation_OutdoorCO2",
  outdoorContaminant: "Ventilation_OutdoorContaminant",
} as const;

export const VENTILATION_VARIABLES = {
  roomCo2: "Zone Air CO2 Concentration",
  roomContaminant: "Zone Air Generic Air Contaminant Concentration",
  people: "Zone People Occupant Count",
  nodeCo2: "System Node CO2 Concentration",
  nodeContaminant: "System Node Generic Air Contaminant Concentration",
  nodeAirflow: "System Node Standard Density Volume Flow Rate",
  limitedBy: "Air System Outdoor Air Limiting Factor",
  /** Above zero while a zone's thermostat calls for heat. */
  thermostatCall: "Zone Predicted Sensible Load to Setpoint Heat Transfer Rate",
} as const;
/** The key EnergyPlus writes an EMS output variable under. */
export const EMS_KEY = "EMS";

/** Largest time-series file the thermal worker returns by default, with room for its header. */
const ESO_BUDGET_BYTES = 3.6 * 1024 * 1024;
const ESO_BYTES_PER_VALUE = 23;
/** Shorter steps let the control see what it just did. EnergyPlus takes divisors of 60. */
const STEPS = [12, 10, 6, 4] as const;

const round = (v: number, digits: number): number => Number(v.toFixed(digits));
const record = (v: unknown): Obj => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : {});
const text = (v: unknown): string => (typeof v === "string" ? v : "");

export interface VentilationExportInput {
  readonly doc: Readonly<Record<string, unknown>>;
  readonly model: ModelState;
  readonly options: VentilationRunOptions;
  /** Absent for a run on ideal-loads systems. */
  readonly topology?: HvacTopologySummary;
  readonly zoneNameToSpaceId: ReadonlyMap<string, ElementId>;
  /** The asked-for steps in an hour. Absent: as short as the result file allows. */
  readonly timestepsPerHour?: number;
  readonly weatherFileRun: boolean;
}

export interface VentilationExport {
  readonly doc: Record<string, unknown>;
  readonly report: CompiledVentilation;
  readonly warnings: readonly string[];
  readonly watchedElementIds: readonly ElementId[];
}

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The options come from a script or a host, so their shape is checked before their values are read. */
function shapeProblems(value: unknown): readonly string[] {
  if (!isRecord(value)) return ["The ventilation options are an object."];
  const { contaminant, units } = value;
  const out: string[] = [];
  if (contaminant !== undefined) {
    if (!isRecord(contaminant) || typeof contaminant.name !== "string" || !Array.isArray(contaminant.rooms)) out.push("The contaminant is an object with its name, outdoorPpm and rooms.");
    else if (!contaminant.rooms.every((r) => isRecord(r) && typeof r.spaceId === "string" && [undefined, "always_on", "occupancy"].includes(r.follows as undefined))) out.push('Each of the contaminant\'s rooms has a spaceId, its generation, and follows "always_on" or "occupancy".');
  }
  if (units !== undefined && !(isRecord(units) && Object.values(units).every(isRecord))) out.push("units is an object: a control for each unit's mark or id.");
  return out;
}

function optionProblems(o: VentilationRunOptions): readonly string[] {
  const shape = shapeProblems(o);
  if (shape.length > 0) return shape;
  const out: string[] = [];
  const within = (v: unknown, min: number, max: number): boolean => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
  if (!within(o.outdoorCo2Ppm, 1, 5000)) out.push("Give the outdoor CO2 (outdoorCo2Ppm), measured or from a named source, in ppm.");
  if (o.co2LimitPpm !== undefined && !within(o.co2LimitPpm, 1, 100_000)) out.push("co2LimitPpm is a number of ppm above zero.");
  if (o.peopleCo2M3PerSPerW !== undefined && !(within(o.peopleCo2M3PerSPerW, 0, CO2_RATE_MAX) && o.peopleCo2M3PerSPerW > 0)) out.push(`peopleCo2M3PerSPerW is above 0 and at most ${CO2_RATE_MAX} m³/s for each watt.`);
  const c = o.contaminant;
  if (c) {
    if (!c.name.trim()) out.push("Name the contaminant.");
    if (!within(c.outdoorPpm, 0, 1_000_000)) out.push(`Give the outdoor level of ${c.name.trim() || "the contaminant"} (outdoorPpm), zero if there is none.`);
    if (c.limitPpm !== undefined && !(within(c.limitPpm, 0, 1_000_000) && c.limitPpm > 0)) out.push("The contaminant's limitPpm is a number of ppm above zero.");
    if (c.rooms.length === 0) out.push(`Give the rooms ${c.name.trim() || "the contaminant"} comes from.`);
    for (const r of c.rooms) {
      if (!within(r.generationM3PerS, 0, 1)) out.push(`${r.spaceId}: the contaminant's generation is a number of m³/s, zero or more.`);
      if (r.removalM3PerS !== undefined && !within(r.removalM3PerS, 0, 1000)) out.push(`${r.spaceId}: the contaminant's removal is a number of m³/s, zero or more.`);
    }
    if (new Set(c.rooms.map((r) => r.spaceId)).size !== c.rooms.length) out.push("List each room once in the contaminant's rooms.");
  }
  return out;
}

/** A name EMS takes: letters, digits and underscores, starting with a letter. */
const emsName = (index: number, what: string): string => `OA${index + 1}_${what}`;

export function applyVentilation(input: VentilationExportInput): VentilationExport {
  const { model, options, topology, zoneNameToSpaceId } = input;
  const elements = model.elements;
  const problems = [...optionProblems(options)];
  if (problems.length > 0) throw new VentilationControlRefusal(problems);
  const warnings: string[] = [];
  const watched = new Set<ElementId>();
  // Copies each class it adds to. Objects it changes are replaced, never written to.
  const doc: Doc = { ...(input.doc as Doc) };
  const put = (cls: string, name: string, body: Obj): void => {
    doc[cls] = { ...doc[cls], [name]: body };
  };
  const constant = (name: string, value: number): string => {
    put("Schedule:Constant", name, { schedule_type_limits_name: SCHEDULE_LIMITS, hourly_value: value });
    return name;
  };
  const sensor = (name: string, key: string, variable: string): string => {
    put("EnergyManagementSystem:Sensor", name, { output_variable_or_output_meter_index_key_name: key, output_variable_or_output_meter_name: variable });
    return name;
  };
  const scheduleActuator = (name: string, schedule: string): string => {
    put("EnergyManagementSystem:Actuator", name, { actuated_component_unique_name: schedule, actuated_component_type: "Schedule:Constant", actuated_component_control_type: "Schedule Value" });
    return name;
  };
  const program = (name: string, callingPoint: string, lines: readonly string[]): void => {
    put("EnergyManagementSystem:Program", name, { lines: lines.map((program_line) => ({ program_line })) });
    put("EnergyManagementSystem:ProgramCallingManager", `${name}_Call`, { energyplus_model_calling_point: callingPoint, programs: [{ program_name: name }] });
  };

  const spaceToZone = new Map([...zoneNameToSpaceId].map(([zone, id]) => [id, zone] as const));
  const labelOf = (id: ElementId): string => {
    const space = elements[id];
    return space?.kind === "space" ? spaceLabel(space) : String(id);
  };
  const loops = topology?.airLoops ?? [];
  const loopsByZone = byMembership(loops, (loop) => loop.servedZoneNames);

  // A unit named for this run must be one the document simulates.
  const given = new Map<ElementId, UnitVentilationControlInput>();
  for (const [name, control] of Object.entries(options.units ?? {})) {
    const equipment = topology?.equipment.filter((e) => e.equipmentId === name || e.equipmentMark === name) ?? [];
    const [unit] = equipment;
    if (equipment.length > 1) problems.push(`More than one unit is marked ${name}. Use its element id.`);
    else if (!unit) problems.push(topology ? `${name} isn't a unit in this simulation.` : `Units aren't simulated on ideal-loads systems, so ${name} has no control there. Use hvacMode "auto".`);
    else if (unit.unmapped) problems.push(`${name} isn't simulated: ${unit.unmapped.replace(/\.+$/, "")}.`);
    else if (loops.some((l) => l.equipmentId === unit.equipmentId)) given.set(unit.equipmentId, control);
    else if (control.control !== "fixed") problems.push(`${name} is simulated as ${unit.systemObject ?? "equipment"} without an outdoor air controller, so its outdoor air can't follow ${control.control}. Only a unit on an air loop can.`);
  }

  // ---- What each unit asks for, checked against its air loop before anything is written.
  interface Plan { readonly index: number; readonly loop: HvacTopologyAirLoopSummary; readonly stated: StatedVentilationControl; readonly controllerName: string; readonly controller: Obj; readonly rooms: readonly CompiledVentilationRoom[]; readonly bounds: FloorAreaBounds | null; readonly notes: readonly string[] }
  const plans: Plan[] = [];
  const controllers = doc["Controller:OutdoorAir"] ?? {};
  const markOf = (loop: HvacTopologyAirLoopSummary): string => loop.equipmentMark || String(loop.equipmentId);
  /** How much of a room's need is this unit's, and the words for it when the room is shared. */
  const shareOf = (loop: HvacTopologyAirLoopSummary, zoneName: string): { readonly share: number; readonly note?: string } => {
    const bringing = (loopsByZone.get(zoneName) ?? []).filter((l) => controllers[`${l.name}_OAController`]);
    const list = doc["ZoneHVAC:EquipmentList"]?.[`EquipList_${zoneName}`]?.equipment;
    const zoneUnit = (Array.isArray(list) ? list : []).map(record).some((e) => text(doc[text(e.zone_equipment_object_type)]?.[text(e.zone_equipment_name)]?.outdoor_air_mixer_name) !== "");
    if (bringing.length < 2 && !zoneUnit) return { share: 1 };
    const room = labelOf(zoneNameToSpaceId.get(zoneName) ?? (zoneName as ElementId));
    const whole = (why: string): { readonly share: number; readonly note: string } => ({ share: 1, note: `${room} gets outdoor air from another unit too. Its whole need is counted for this unit, because ${why}, so the hours short can be too many.` });
    if (zoneUnit) return whole("a unit in the room brings in outdoor air of its own");
    if (new Set(bringing.map((l) => l.kind === "doas")).size > 1) return whole("one of them is an outdoor air unit, and supply airflow doesn't say how they divide it");
    const flows = bringing.map((l) => ({ loop: l, m3PerS: topology?.equipment.find((e) => e.airLoopName === l.name && e.equipmentId === l.equipmentId)?.zoneSupplyM3PerS?.[zoneName] }));
    if (flows.some((f) => f.m3PerS === undefined)) return whole("the model doesn't say how much of the supply air there each one brings");
    const own = flows.find((f) => f.loop === loop)?.m3PerS ?? 0;
    const all = flows.reduce((a, f) => a + (f.m3PerS ?? 0), 0);
    return { share: own / all, note: `${room} is shared with ${flows.filter((f) => f.loop !== loop).map((f) => markOf(f.loop)).join(" and ")}. This unit supplies ${cfmWords(own)} of its ${cfmWords(all)}, so ${round((own / all) * 100, 1)}% of the room's outdoor air is counted for it.` };
  };
  for (const [index, loop] of loops.entries()) {
    const mark = loop.equipmentMark || String(loop.equipmentId);
    const roomIds = loop.servedZoneNames.flatMap((z) => zoneNameToSpaceId.get(z) ?? []);
    const reading = readVentilationControl(elements, loop.equipmentId, roomIds, given.get(loop.equipmentId));
    if ("problems" in reading) {
      problems.push(...reading.problems);
      continue;
    }
    const { stated } = reading;
    watched.add(loop.equipmentId);
    for (const id of stated.recordIds) watched.add(id);
    const controllerName = `${loop.name}_OAController`;
    const controller = controllers[controllerName];
    const rates = roomIds.map((id) => ({ id, rates: roomOutdoorAirRates(elements, id) }));
    const planNotes: string[] = [];
    const rooms = rates.flatMap(({ id, rates: r }): readonly CompiledVentilationRoom[] => {
      if ("problem" in r) return [];
      const zoneName = spaceToZone.get(id) ?? "";
      const { share, note } = r.perPersonM3PerS + r.areaM3PerS > 0 ? shareOf(loop, zoneName) : { share: 1 };
      if (note) planNotes.push(note);
      return [{ ...r, zoneName, share, thermostatZoneName: loop.controlZoneName ?? zoneName }];
    });
    const bySupply = rooms.filter((r) => r.warmSupplyFactor !== undefined);
    if (bySupply.length > 0) planNotes.push(`${bySupply.map((r) => r.label).join(", ")} ${bySupply.length === 1 ? "has" : "have"} one Ez for cool supply air and another for warm. The outdoor air needed follows the air supplied at each step, warm while the thermostat calls for heat.`);
    const diversity = rooms.length > 1 ? (activePackSet().items(OCCUPANT_DIVERSITY_POINT).at(-1)?.read(elements, loop.equipmentId) ?? null) : null;
    if (diversity && diversity.value !== 1) planNotes.push(`An occupant diversity of ${diversity.value} is stored on this unit${diversity.reason ? ` (${diversity.reason})` : ""}. The outdoor air its rooms need in this run doesn't use it. The run puts every room's scheduled people in at once, and they are all counted.`);
    const roomProblems = rates.flatMap(({ rates: r }) => ("problem" in r ? [r.problem] : []));
    if (!controller) {
      if (stated.control !== "fixed") problems.push(`${mark} has no outdoor air in this simulation, so it can't follow ${stated.control}.`);
      continue;
    }
    if (stated.control !== "fixed") {
      if (roomProblems.length > 0) {
        problems.push(`${mark}'s least outdoor airflow can't be checked against its rooms. ${roomProblems.join(" ")}`);
        continue;
      }
      if ((stated.control === "iaq_co2" || stated.control === "iaq_contaminant") && loop.coolingCoilType === "Coil:Cooling:DX") {
        problems.push(`${mark} runs from published capacity tables (Coil:Cooling:DX). EnergyPlus 26.1 loses CO2 and other contaminants across that coil, and its indoor air quality procedure reads the correction for it as a source in the room. Use return_co2 or room_co2 for this unit, or run it from its rated capacity.`);
        continue;
      }
      if (stated.control === "iaq_contaminant" && !options.contaminant) {
        problems.push(`${mark} holds another contaminant at a setpoint, but this run has none. Give the run's contaminant.`);
        continue;
      }
      // A share of a zero airflow is no number at all, so this stops before a schedule or an EMS line is written.
      if (stated.maximumM3PerS !== undefined && !(stated.maximumM3PerS > 0)) {
        problems.push(`${mark}'s most outdoor airflow under ${stated.control} is 0 cfm, so there is nothing to control. State its outdoor airflow, or give the most outdoor airflow the control opens to.`);
        continue;
      }
      const other = topology?.zoneEquipments.find((z) => loop.servedZoneNames.includes(z.zoneName) && (z.doasAirLoopName ?? z.airLoopName) !== loop.name);
      if (other) warnings.push(`${mark} shares ${labelOf(other.spaceId)} with another unit. Its CO2 control answers for its own outdoor air only.`);
    }
    plans.push({ index, loop, stated, controllerName, controller, rooms, bounds: roomProblems.length > 0 ? null : floorAreaBounds(rooms), notes: planNotes });
  }
  // A unit with no air loop has no outdoor air controller for a sensor to move.
  for (const e of topology?.equipment ?? []) {
    if (e.zoneNames.length === 0 || given.has(e.equipmentId) || loops.some((l) => l.equipmentId === e.equipmentId) || options.units?.[e.equipmentId] || options.units?.[e.equipmentMark]) continue;
    const reading = readVentilationControl(elements, e.equipmentId, e.zoneNames.flatMap((z) => zoneNameToSpaceId.get(z) ?? []));
    if ("problems" in reading) problems.push(...reading.problems);
    else if (reading.stated.control !== "fixed") problems.push(`${e.equipmentMark || e.equipmentId} is simulated as ${e.systemObject ?? "equipment"} without an outdoor air controller, so its outdoor air can't follow ${reading.stated.control}. Only a unit on an air loop can.`);
  }
  if (!topology) warnings.push("Units aren't simulated on ideal-loads systems. Each room takes its design outdoor airflow all the time, whatever its unit's CO2 control says.");
  const contaminantRooms = (options.contaminant?.rooms ?? []).flatMap((r) => {
    const zoneName = spaceToZone.get(r.spaceId as ElementId);
    if (!zoneName) problems.push(`${r.spaceId} isn't a room in this simulation, so ${options.contaminant?.name} can't come from it.`);
    return zoneName ? [{ ...r, zoneName }] : [];
  });
  if (problems.length > 0) throw new VentilationControlRefusal([...new Set(problems)]);

  // ---- Concentrations, people and sources.
  put("ScheduleTypeLimits", SCHEDULE_LIMITS, { numeric_type: "Continuous" });
  const contaminant = options.contaminant;
  put("ZoneAirContaminantBalance", "Contaminants", {
    carbon_dioxide_concentration: "Yes",
    outdoor_carbon_dioxide_schedule_name: constant(NAMES.outdoorCo2, options.outdoorCo2Ppm),
    ...(contaminant ? { generic_contaminant_concentration: "Yes", outdoor_generic_contaminant_schedule_name: constant(NAMES.outdoorContaminant, contaminant.outdoorPpm) } : {}),
  });
  const co2PerW = options.peopleCo2M3PerSPerW ?? ENERGYPLUS_CO2_M3_PER_S_W;
  const people = doc.People ?? {};
  doc.People = Object.fromEntries(Object.entries(people).map(([name, body]) => [name, { ...body, carbon_dioxide_generation_rate: co2PerW }]));
  if (Object.keys(people).length === 0) delete doc.People;
  for (const r of contaminantRooms) {
    const persons = people[`People_${r.zoneName}`];
    if (r.follows === "occupancy" && !persons) warnings.push(`${labelOf(r.spaceId as ElementId)} has no people, so its ${contaminant?.name} source that follows them is zero.`);
    const source = r.follows === "occupancy" ? (persons ? text(persons.number_of_people_schedule_name) : constant("Ventilation_Off", 0)) : "AlwaysOn";
    put("ZoneContaminantSourceAndSink:Generic:Constant", `Contaminant_${r.zoneName}`, {
      zone_name: r.zoneName,
      design_generation_rate: r.generationM3PerS,
      generation_schedule_name: source,
      design_removal_coefficient: r.removalM3PerS ?? 0,
      removal_schedule_name: "AlwaysOn",
    });
  }

  // ---- What the curve-fit DX coil loses, given back to the rooms it supplies.
  for (const [i, loop] of loops.entries()) {
    const coil = curveFitCoilOf(doc, loop);
    if (!coil) continue;
    const terminals = topology?.equipment.find((e) => e.equipmentId === loop.equipmentId)?.terminals ?? [];
    const pressure = sensor(emsName(i, "Pressure"), "Environment", "Site Outdoor Air Barometric Pressure");
    const lines: string[] = [];
    const carried = [
      { key: "CO2", variable: VENTILATION_VARIABLES.nodeCo2 },
      ...(contaminant ? [{ key: "Other", variable: VENTILATION_VARIABLES.nodeContaminant }] : []),
    ];
    for (const { key, variable } of carried) {
      const entering = sensor(emsName(i, `${key}_Entering`), text(coil.evaporator_inlet_node_name), variable);
      const leaving = sensor(emsName(i, `${key}_Leaving`), text(coil.evaporator_outlet_node_name), variable);
      lines.push(`SET ${emsName(i, `${key}_Lost`)} = @Max 0 (${entering} - ${leaving})`);
    }
    terminals.forEach((t, n) => {
      const outlet = text(doc[t.object]?.[t.name]?.air_outlet_node_name);
      const flow = sensor(emsName(i, `Flow${n + 1}`), outlet, "System Node Mass Flow Rate");
      const temp = sensor(emsName(i, `Temp${n + 1}`), t.zoneName, "Zone Mean Air Temperature");
      const hum = sensor(emsName(i, `Hum${n + 1}`), t.zoneName, "Zone Mean Air Humidity Ratio");
      const density = emsName(i, `Density${n + 1}`);
      lines.push(`SET ${density} = @RhoAirFnPbTdbW ${pressure} ${temp} ${hum}`);
      for (const { key } of carried) {
        const schedule = constant(`${loop.name}_${t.zoneName}_${key}_Returned`, 0);
        // ppm × kg/s ÷ kg/m³ is a millionth of the contaminant's m³/s: the object's design rate of 1e-6.
        lines.push(`SET ${scheduleActuator(emsName(i, `${key}_Back${n + 1}`), schedule)} = ${emsName(i, `${key}_Lost`)} * ${flow} / ${density}`);
        const name = `${key}_Returned_${loop.name}_${t.zoneName}`;
        if (key === "CO2") put("ZoneContaminantSourceAndSink:CarbonDioxide", name, { zone_name: t.zoneName, design_generation_rate: 1e-6, schedule_name: schedule });
        else put("ZoneContaminantSourceAndSink:Generic:Constant", name, { zone_name: t.zoneName, design_generation_rate: 1e-6, generation_schedule_name: schedule, design_removal_coefficient: 0, removal_schedule_name: "AlwaysOn" });
      }
    });
    program(emsName(i, "CoilCorrection"), "BeginTimestepBeforePredictor", lines);
  }

  // ---- Each unit's control.
  const units: CompiledUnitVentilation[] = [];
  // EnergyPlus 26.1 ZoneControl:ContaminantController has one schedule per
  // contaminant per zone, even when several air loops supply that zone.
  interface Target { readonly mark: string; readonly ppm: number; readonly schedule: string }
  const targetsByZone = new Map<string, { co2?: Target; other?: Target }>();
  for (const { index: i, loop, stated, controllerName, controller, rooms, bounds, notes: planNotes } of plans) {
    const mark = markOf(loop);
    const floor = bounds?.cool ?? null;
    const warmFloor = bounds && rooms.some((r) => r.warmSupplyFactor !== undefined) ? bounds.warm : null;
    const notes: string[] = [...planNotes];
    if (curveFitCoilOf(doc, loop)) {
      notes.push("EnergyPlus 26.1 loses CO2 across this unit's coil object (Coil:Cooling:DX). The export measures what is lost and returns it to the rooms the unit supplies, one timestep later.");
    }
    const base = {
      equipmentId: loop.equipmentId, equipmentMark: loop.equipmentMark, airLoopName: loop.name, control: stated.control, from: stated.from, areaFloorM3PerS: floor, ...(warmFloor === null ? {} : { areaFloorWarmM3PerS: warmFloor }),
      returnNode: text(controller.return_air_node_name), outdoorNode: text(controller.actuator_node_name), rooms,
    };
    if (stated.control === "fixed") {
      units.push({ ...base, response: "fixed", minimumM3PerS: null, maximumM3PerS: null, lowPpm: null, highPpm: null, contaminantSetpointPpm: null, sensorZoneNames: [], notes });
      continue;
    }
    const iaq = stated.control === "iaq_co2" || stated.control === "iaq_contaminant";
    /** The thermostats that say whether a room with two Ez gets warm air, and the EMS sensor on one. */
    const callZones = [...new Set(rooms.filter((r) => r.warmSupplyFactor !== undefined).map((r) => r.thermostatZoneName))];
    const callOf = (zone: string): string => sensor(emsName(i, `Call${callZones.indexOf(zone) + 1}`), zone, VENTILATION_VARIABLES.thermostatCall);
    /** Every room's supply air is warm or cool at once: one thermostat decides for all of them. */
    const oneThermostat = new Set(rooms.map((r) => r.thermostatZoneName)).size <= 1;
    const mostFloor = bounds?.most ?? 0;
    // The indoor air quality procedure takes one least airflow for all day, so it has to do for every mix of warm and cool supply air.
    const areaFloor = iaq ? mostFloor : (floor ?? 0);
    const raised = (what: string, v: number, needed = areaFloor): number => {
      if (v >= needed - 1e-9) return v;
      notes.push(`${what} (${cfmWords(v)}) is under what the rooms' floor area needs, ${cfmWords(needed)}. The simulation uses ${cfmWords(needed)}.`);
      return needed;
    };
    const minimum = raised("The stated least outdoor airflow", stated.minimumM3PerS ?? areaFloor);
    const wasMost = typeof controller.maximum_outdoor_air_flow_rate === "number" ? controller.maximum_outdoor_air_flow_rate : undefined;
    const free = controller.economizer_control_type !== "NoEconomizer";
    const supply = typeof doc.AirLoopHVAC?.[loop.name]?.design_supply_air_flow_rate === "number" ? (doc.AirLoopHVAC[loop.name]?.design_supply_air_flow_rate as number) : undefined;
    const ask = stated.maximumM3PerS;
    if (ask !== undefined && supply !== undefined && ask > supply * 1.0001) problems.push(`${mark}: the most outdoor airflow (${cfmWords(ask)}) is over its supply airflow (${cfmWords(supply)}).`);
    if (ask !== undefined && ask < minimum - 1e-9) problems.push(`${mark}: the most outdoor airflow (${cfmWords(ask)}) is under the least (${cfmWords(minimum)}).`);
    else if (ask !== undefined && ask < mostFloor - 1e-9) problems.push(`${mark}: the most outdoor airflow (${cfmWords(ask)}) is under what the rooms' floor area ${oneThermostat ? "needs with warm supply air" : "can need when some thermostats call for heat and others don't"} (${cfmWords(mostFloor)}).`);
    /** Free cooling keeps its own range. A unit without it opens no further than its control asks. */
    const most = ask === undefined ? controller.maximum_outdoor_air_flow_rate : free ? (wasMost === undefined ? controller.maximum_outdoor_air_flow_rate : Math.max(wasMost, round(ask, 6))) : round(ask, 6);
    const shared = { ...base, minimumM3PerS: minimum, contaminantSetpointPpm: null, lowPpm: null, highPpm: null, sensorZoneNames: [] as readonly string[] };

    if (stated.control === "return_co2" || stated.control === "room_co2") {
      const maximum = ask ?? minimum;
      const linear = stated.lowDifferencePpm !== undefined;
      const low = linear ? stated.lowDifferencePpm : stated.releasePpm;
      const high = linear ? stated.highDifferencePpm : stated.setpointPpm;
      if (!linear && high !== undefined && high <= options.outdoorCo2Ppm) {
        problems.push(`${mark}: the setpoint (${high} ppm) must be above the outdoor level (${options.outdoorCo2Ppm} ppm).`);
      } else if (!linear && low !== undefined && low < options.outdoorCo2Ppm) {
        problems.push(`${mark}: the release (${low} ppm) is below the outdoor level (${options.outdoorCo2Ppm} ppm). Outdoor air cannot bring the sensor down to that level.`);
      }
      const share = constant(`${loop.name}_OutdoorAirMinimum`, round(minimum / maximum, 6));
      const [reading, target, opened, x] = ["Reading", "Target", "Open", "Share"].map((n) => emsName(i, n)) as [string, string, string, string];
      const zones = stated.control === "room_co2" ? stated.sensorRoomIds.flatMap((id) => spaceToZone.get(id) ?? []) : [];
      const probes = zones.length > 0 ? zones.map((z, n) => sensor(emsName(i, `Room${n + 1}`), z, VENTILATION_VARIABLES.roomCo2)) : [sensor(emsName(i, "Return"), base.returnNode, VENTILATION_VARIABLES.nodeCo2)];
      const lines = [`SET ${reading} = ${probes[0]}`, ...probes.slice(1).map((p) => `SET ${reading} = @Max ${reading} ${p}`)];
      if (linear) lines.push(`SET ${x} = (${reading} - ${options.outdoorCo2Ppm} - ${low}) / ${(high ?? 0) - (low ?? 0)}`, `SET ${x} = @Min 1 (@Max 0 ${x})`);
      else {
        // Stays open between the release and the setpoint, whichever it met last.
        put("EnergyManagementSystem:GlobalVariable", `${opened}_Value`, { variables: [{ erl_variable_name: opened }] });
        lines.push(`IF ${reading} >= ${high}`, `SET ${opened} = 1`, `ELSEIF ${reading} <= ${low}`, `SET ${opened} = 0`, "ENDIF", `SET ${x} = ${opened}`);
        program(emsName(i, "Start"), "BeginNewEnvironment", [`SET ${opened} = 0`]);
      }
      const least = emsName(i, "Least");
      lines.push(`SET ${least} = ${round(minimum, 8)}`);
      if (stated.lowFanMinimumM3PerS !== undefined) {
        const ratios = lowestFlowRatio(doc, loop);
        if (ratios === null || supply === undefined) notes.push("The unit runs at one airflow in the simulation, so its low fan speed minimum isn't used.");
        else {
          const lowMin = raised("The low fan speed minimum", stated.lowFanMinimumM3PerS);
          if (lowMin > maximum + 1e-9) problems.push(`${mark}: the low fan speed minimum (${cfmWords(lowMin)}) exceeds the most outdoor airflow (${cfmWords(maximum)}).`);
          const fan = sensor(emsName(i, "Fan"), text(controller.mixed_air_node_name), VENTILATION_VARIABLES.nodeAirflow);
          // Halfway between the low and full airflows is where one speed ends and the next begins.
          lines.push(`IF ${fan} < ${round((supply * (1 + ratios)) / 2, 6)}`, `SET ${least} = ${round(lowMin, 8)}`, "ENDIF");
        }
      }
      if (stated.heatingMinimumM3PerS !== undefined) {
        const coil = heatingCoilOf(doc, loop);
        if (!coil) notes.push("The unit has no heating coil in the simulation, so its heating minimum isn't used.");
        else {
          // With a thermostat in each room, a unit that heats doesn't mean every room gets warm air. The floor below follows each one.
          const heatMin = raised("The heating minimum", stated.heatingMinimumM3PerS, oneThermostat ? (warmFloor ?? areaFloor) : areaFloor);
          if (heatMin > maximum + 1e-9) problems.push(`${mark}: the heating minimum (${cfmWords(heatMin)}) exceeds the most outdoor airflow (${cfmWords(maximum)}).`);
          const heat = sensor(emsName(i, "Heating"), coil, "Heating Coil Heating Rate");
          lines.push(`IF ${heat} > 0`, `SET ${least} = ${round(heatMin, 8)}`, "ENDIF");
        }
      }
      // A room can need more with warm supply air than the least airflow in force.
      if (warmFloor !== null) {
        const floorNow = emsName(i, "Floor");
        lines.push(`SET ${floorNow} = ${round(areaFloor, 8)}`);
        for (const zone of callZones) {
          const more = rooms.reduce((a, r) => (r.thermostatZoneName === zone ? a + roomOutdoorAirNeed(r, 0, true) - roomOutdoorAirNeed(r, 0, false) : a), 0);
          lines.push(`IF ${callOf(zone)} > 0`, `SET ${floorNow} = ${floorNow} + ${round(more, 8)}`, "ENDIF");
        }
        lines.push(`SET ${least} = @Max ${least} ${floorNow}`);
      }
      lines.push(
        `SET ${target} = @Min ${round(maximum, 8)} (${least} + ${x} * (${round(maximum, 8)} - ${least}))`,
        `SET ${scheduleActuator(emsName(i, "Minimum"), share)} = ${target} / ${round(maximum, 8)}`,
      );
      program(emsName(i, "Control"), "AfterPredictorAfterHVACManagers", lines);
      if (!input.weatherFileRun) {
        put("EnergyManagementSystem:OutputVariable", `${target}_Output`, { ems_variable_name: target, type_of_data_in_variable: "Averaged", update_frequency: "SystemTimestep", ems_program_or_subroutine_name: emsName(i, "Control"), units: "m3/s" });
        put("EnergyManagementSystem:OutputVariable", `${reading}_Output`, { ems_variable_name: reading, type_of_data_in_variable: "Averaged", update_frequency: "SystemTimestep", ems_program_or_subroutine_name: emsName(i, "Control"), units: "ppm" });
      }
      put("Controller:OutdoorAir", controllerName, { ...controller, minimum_outdoor_air_flow_rate: round(maximum, 6), maximum_outdoor_air_flow_rate: most, minimum_outdoor_air_schedule_name: share });
      units.push({
        ...shared, response: linear ? "linear_reset" : "two_position", maximumM3PerS: maximum, lowPpm: low ?? null, highPpm: high ?? null, sensorZoneNames: zones,
        ems: { target: `${target}_Output`, reading: `${reading}_Output` }, notes,
      });
      continue;
    }

    // EnergyPlus's own controls: people scheduled, or the indoor air quality procedure.
    const mechanical = `${loop.name}_MechanicalVentilation`;
    // ZoneSum adds up the rooms' rates and reads no Ez for cooling or heating, so Ez is in the rates, and this object says 1.
    put("DesignSpecification:ZoneAirDistribution", "Ventilation_EzInRates", { zone_air_distribution_effectiveness_in_cooling_mode: 1, zone_air_distribution_effectiveness_in_heating_mode: 1 });
    const modes: string[] = [];
    const specs = rooms.map((r, n) => {
      const name = `Ventilation_DSOA_${r.share === 1 ? "" : `${loop.name}_`}${r.zoneName}`;
      const factor = iaq ? 1 : (r.warmSupplyFactor ?? 1);
      // The rates are the larger case's. A schedule, which can't pass 1, takes them down in the other one.
      const largest = Math.max(1, factor);
      const [warm, cool] = [round(factor / largest, 8), round(1 / largest, 8)];
      // Until the program first runs, the larger case of all the rooms on this thermostat.
      const schedule = factor === 1 ? undefined : constant(`${loop.name}_${r.zoneName}_EzNow`, bounds?.warmLarger.has(r.thermostatZoneName) ? warm : cool);
      if (schedule !== undefined) {
        const now = scheduleActuator(emsName(i, `Ez${n + 1}`), schedule);
        modes.push(`IF ${callOf(r.thermostatZoneName)} > 0`, `SET ${now} = ${warm}`, "ELSE", `SET ${now} = ${cool}`, "ENDIF");
      }
      put("DesignSpecification:OutdoorAir", name, {
        outdoor_air_method: "Sum", outdoor_air_flow_per_person: round(r.share * r.perPersonM3PerS * largest, 8), outdoor_air_flow_per_zone: round(r.share * r.areaM3PerS * largest, 8),
        ...(schedule === undefined ? {} : { outdoor_air_schedule_name: schedule }),
      });
      return { zone_or_zonelist_name: r.zoneName, design_specification_outdoor_air_object_name: name, design_specification_zone_air_distribution_object_name: "Ventilation_EzInRates" };
    });
    if (modes.length > 0) program(emsName(i, "SupplyMode"), "AfterPredictorAfterHVACManagers", modes);
    put("Controller:MechanicalVentilation", mechanical, {
      availability_schedule_name: "AlwaysOn",
      demand_controlled_ventilation: "Yes",
      system_outdoor_air_method: stated.control === "iaq_co2" ? "IndoorAirQualityProcedure" : stated.control === "iaq_contaminant" ? "IndoorAirQualityProcedureGenericContaminant" : "ZoneSum",
      zone_specifications: specs,
    });
    if (iaq) {
      const setpoint = (stated.control === "iaq_co2" ? stated.setpointPpm : stated.contaminantSetpointPpm) ?? 0;
      const schedule = constant(`${loop.name}_ContaminantSetpoint`, setpoint);
      const kind = stated.control === "iaq_co2" ? "co2" : "other";
      for (const r of rooms) {
        const targets = targetsByZone.get(r.zoneName) ?? {};
        const previous = targets[kind];
        if (previous && previous.ppm !== setpoint) {
          const name = kind === "co2" ? "CO2" : contaminant?.name;
          problems.push(`${r.label}: ${previous.mark} calls for ${previous.ppm} ppm of ${name} and ${mark} calls for ${setpoint} ppm. Give both units the same setpoint for this shared room.`);
        } else if (!previous) {
          targets[kind] = { mark, ppm: setpoint, schedule };
          targetsByZone.set(r.zoneName, targets);
        }
      }
      if (rooms.length > 1) notes.push("EnergyPlus adds up what each room needs and sends it through one supply, so a room with more source for its supply air than the others can stay above the setpoint. Read each room's own result.");
      const outdoors = stated.control === "iaq_co2" ? options.outdoorCo2Ppm : (contaminant?.outdoorPpm ?? 0);
      if (!(setpoint > outdoors)) problems.push(`${mark}: the setpoint (${setpoint} ppm) must be above the outdoor level (${outdoors} ppm). No amount of outdoor air holds it.`);
    }
    const most6 = typeof most === "number" ? most : null;
    // The rooms' own area rates are the least the occupancy method asks for. A second, equal minimum only draws a warning each step.
    const held = !iaq && minimum <= areaFloor + 1e-9 ? 0 : round(minimum, 6);
    put("Controller:OutdoorAir", controllerName, { ...controller, minimum_outdoor_air_flow_rate: held, maximum_outdoor_air_flow_rate: most, mechanical_ventilation_controller_name: mechanical });
    if (!free && ask === undefined && most6 !== null) notes.push(`The control opens to the unit's stated outdoor airflow, ${cfmWords(most6)}, at most.`);
    units.push({
      ...shared, response: iaq ? "iaq_procedure" : "occupancy", maximumM3PerS: most6, notes,
      highPpm: stated.control === "iaq_co2" ? (stated.setpointPpm ?? null) : null, contaminantSetpointPpm: stated.control === "iaq_contaminant" ? (stated.contaminantSetpointPpm ?? null) : null,
    });
  }
  if (problems.length > 0) throw new VentilationControlRefusal([...new Set(problems)]);

  for (const [zoneName, { co2, other }] of targetsByZone) {
    put("ZoneControl:ContaminantController", `ContaminantControl_${zoneName}`, {
      zone_name: zoneName,
      // EnergyPlus 26.1 reads a setpoint for each simulated species even
      // with its controller off (InitZoneContSetPoints).
      carbon_dioxide_control_availability_schedule_name: co2 ? "AlwaysOn" : constant("Ventilation_Off", 0),
      carbon_dioxide_setpoint_schedule_name: co2?.schedule ?? constant("Ventilation_CO2Unused", 2000),
      ...(contaminant ? {
        generic_contaminant_control_availability_schedule_name: other ? "AlwaysOn" : constant("Ventilation_Off", 0),
        generic_contaminant_setpoint_schedule_name: other?.schedule ?? constant("Ventilation_OtherUnused", 0),
      } : {}),
    });
  }

  // ---- What the run reports.
  const peopled = new Set(Object.values(people).map((p) => p.zone_or_zonelist_or_space_or_spacelist_name));
  const rooms = [...zoneNameToSpaceId].map(([zoneName, spaceId]) => ({ spaceId, zoneName, label: labelOf(spaceId), airLoopNames: (loopsByZone.get(zoneName) ?? []).map((l) => l.name), hasPeople: peopled.has(zoneName) }));
  if (!input.weatherFileRun) {
    const pair = (key: string, variable: string): readonly [string, string] => [key, variable];
    const series = [
      ...rooms.flatMap((r) => [pair(r.zoneName, VENTILATION_VARIABLES.roomCo2), pair(r.zoneName, VENTILATION_VARIABLES.people), ...(contaminant ? [pair(r.zoneName, VENTILATION_VARIABLES.roomContaminant)] : [])]),
      ...units.flatMap((u) => [
        pair(u.returnNode, VENTILATION_VARIABLES.nodeCo2), pair(u.outdoorNode, VENTILATION_VARIABLES.nodeAirflow), pair(u.airLoopName, VENTILATION_VARIABLES.limitedBy),
        ...(contaminant ? [pair(u.returnNode, VENTILATION_VARIABLES.nodeContaminant)] : []),
        ...u.rooms.flatMap((r) => (r.warmSupplyFactor === undefined ? [] : [pair(r.thermostatZoneName, VENTILATION_VARIABLES.thermostatCall)])),
        ...(u.ems ? [pair(EMS_KEY, u.ems.target), pair(EMS_KEY, u.ems.reading)] : []),
      ]),
    ];
    const asked = new Set(Object.values(doc["Output:Variable"] ?? {}).map((o) => `${text(o.key_value)}\u0000${text(o.variable_name)}`.toUpperCase()));
    series.forEach(([key_value, variable_name], n) => {
      const key = `${key_value}\u0000${variable_name}`.toUpperCase();
      if (asked.has(key)) return;
      asked.add(key);
      put("Output:Variable", `Ventilation ${n + 1}`, { key_value, variable_name, reporting_frequency: "Timestep" });
    });
  } else warnings.push("CO2 is simulated in a weather-file run and controls the outdoor air, but its series aren't reported. Use a design-day run to read them.");

  const [stepName = "Timestep 1", step = {}] = Object.entries(doc.Timestep ?? {})[0] ?? [];
  let timestepsPerHour = input.timestepsPerHour;
  if (timestepsPerHour === undefined) {
    const perStep = Object.keys(doc["Output:Variable"] ?? {}).length * Object.keys(doc["SizingPeriod:DesignDay"] ?? {}).length * 24 * ESO_BYTES_PER_VALUE;
    timestepsPerHour = STEPS.find((n) => n * perStep <= ESO_BUDGET_BYTES) ?? STEPS[STEPS.length - 1] ?? 4;
    doc.Timestep = { [stepName]: { ...record(step), number_of_timesteps_per_hour: timestepsPerHour } };
  }

  return {
    doc,
    warnings: [...warnings, ...units.flatMap((u) => u.notes.map((n) => `${u.equipmentMark || u.equipmentId}: ${n}`))],
    watchedElementIds: [...watched].sort(),
    report: {
      outdoorCo2Ppm: options.outdoorCo2Ppm, co2LimitPpm: options.co2LimitPpm ?? null, peopleCo2M3PerSPerW: co2PerW,
      contaminant: contaminant ? { name: contaminant.name.trim(), outdoorPpm: contaminant.outdoorPpm, limitPpm: contaminant.limitPpm ?? null } : null,
      timestepsPerHour, rooms, units, reported: !input.weatherFileRun,
    },
  };
}

const unitarySystemOf = (doc: Doc, loop: HvacTopologyAirLoopSummary): Obj | undefined => (loop.unitarySystemName ? doc["AirLoopHVAC:UnitarySystem"]?.[loop.unitarySystemName] : undefined);

/** The coil of a unit simulated from published capacity tables. */
function curveFitCoilOf(doc: Doc, loop: HvacTopologyAirLoopSummary): Obj | undefined {
  const unit = unitarySystemOf(doc, loop);
  return unit?.cooling_coil_object_type === "Coil:Cooling:DX" ? doc["Coil:Cooling:DX"]?.[text(unit.cooling_coil_name)] : undefined;
}

/** The unit's lowest simulated airflow as a share of full, or null when it has one airflow. */
function lowestFlowRatio(doc: Doc, loop: HvacTopologyAirLoopSummary): number | null {
  const stages = doc["UnitarySystemPerformance:Multispeed"]?.[text(unitarySystemOf(doc, loop)?.design_specification_multispeed_object_name)];
  if (!stages) return null;
  const ratios = (Array.isArray(stages.flow_ratios) ? stages.flow_ratios : []).flatMap((r) => { const v = record(r).cooling_speed_supply_air_flow_ratio; return typeof v === "number" ? [v] : []; });
  const lowest = Math.min(1, ...ratios, typeof stages.no_load_supply_air_flow_rate_ratio === "number" ? stages.no_load_supply_air_flow_rate_ratio : 1);
  return lowest < 0.999 ? lowest : null;
}

function heatingCoilOf(doc: Doc, loop: HvacTopologyAirLoopSummary): string | undefined {
  return text(unitarySystemOf(doc, loop)?.heating_coil_name) || undefined;
}
