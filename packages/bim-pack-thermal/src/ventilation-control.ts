// SPDX-License-Identifier: Apache-2.0
import {
  elementsOfKind,
  orderedPartSections,
  paramValue,
  registeredVentilationReader,
  spaceLabel,
  spaceOf,
  VENTILATION_NOT_LOADED,
  type BimElement,
  type ElementId,
  type PartInstance,
  type PartSection,
} from "@permitzip/bim-kernel";
import { activePackSet, defineExtensionPoint } from "@permitzip/bim-pack/runtime";
import { convert, to } from "@permitzip/bim-units";
import { ENERGY_CODE_PARAMS } from "./energy-code-data";
import { CFM_TO_M3S, HVAC_RATING_PARAMS } from "./epjson/hvac-product-data";
import { isRoomSensorType, sensorReads } from "./room-sensors";
import type { SequenceControlSetting } from "./unit-controls";

/**
 * How a unit sets its outdoor airflow, for the energy model: read from the
 * unit's own data, or from the settings of its sequence of operation. Nothing
 * is assumed: a unit that says it follows CO2 without saying how is a problem
 * the run is refused with (`VentilationControlRefusal`).
 */

type Elements = Readonly<Record<string, BimElement>>;

export const VENTILATION_CONTROLS = ["fixed", "occupancy_schedule", "return_co2", "room_co2", "iaq_co2", "iaq_contaminant"] as const;
/**
 * `fixed`: the stated outdoor airflow whenever the fan runs. `occupancy_schedule`: the room
 * rates for the people scheduled. `return_co2` / `room_co2`: a CO2 sensor in the unit's return
 * air, or in rooms. `iaq_co2` / `iaq_contaminant`: EnergyPlus's indoor air quality procedure,
 * holding CO2 or the run's one other contaminant at a setpoint.
 */
export type VentilationControl = (typeof VENTILATION_CONTROLS)[number];

export const VENTILATION_CONTROL_PARAMS = {
  control: "ventilation_control",
  lowDifferencePpm: "co2_reset_low_difference_ppm",
  highDifferencePpm: "co2_reset_high_difference_ppm",
  setpointPpm: "co2_setpoint_ppm",
  releasePpm: "co2_release_ppm",
  contaminantSetpointPpm: "contaminant_setpoint_ppm",
  minimumCfm: "dcv_min_outdoor_cfm",
  maximumCfm: "dcv_max_outdoor_cfm",
  lowFanMinimumCfm: "dcv_min_outdoor_low_fan_cfm",
  heatingMinimumCfm: "dcv_min_outdoor_heating_cfm",
} as const;

export interface VentilationControlParamDef {
  readonly name: string;
  readonly label: string;
  readonly kind: "number" | "choice";
  readonly unit?: "cfm" | "none";
  readonly max?: number;
  readonly choices?: readonly string[];
}
const P = VENTILATION_CONTROL_PARAMS;
/** EnergyPlus takes a CO2 setpoint up to 2,000 ppm. */
export const CO2_SETPOINT_MAX_PPM = 2000;
const ppm = (name: string, label: string, max = CO2_SETPOINT_MAX_PPM): VentilationControlParamDef => ({ name, label, kind: "number", unit: "none", max });
const cfm = (name: string, label: string): VentilationControlParamDef => ({ name, label, kind: "number", unit: "cfm", max: 1_000_000 });

/** Every parameter with its label and unit, in the order a schedule lists them. */
export const VENTILATION_CONTROL_PARAM_DEFS: readonly VentilationControlParamDef[] = [
  { name: P.control, label: "Outdoor airflow control", kind: "choice", choices: VENTILATION_CONTROLS },
  ppm(P.lowDifferencePpm, "CO2 reset low point, indoor minus outdoor (ppm)"),
  ppm(P.highDifferencePpm, "CO2 reset high point, indoor minus outdoor (ppm)"),
  ppm(P.setpointPpm, "CO2 setpoint (ppm)"),
  ppm(P.releasePpm, "CO2 release (ppm)"),
  ppm(P.contaminantSetpointPpm, "Other contaminant setpoint (ppm)", 1_000_000),
  cfm(P.minimumCfm, "Least outdoor airflow under CO2 control"),
  cfm(P.maximumCfm, "Most outdoor airflow under CO2 control"),
  cfm(P.lowFanMinimumCfm, "Least outdoor airflow at low fan speed"),
  cfm(P.heatingMinimumCfm, "Least outdoor airflow while heating"),
];

/** A trial of one unit's control for one run. It replaces what the model says about that unit. Airflows m³/s. */
export interface UnitVentilationControlInput {
  readonly control: VentilationControl;
  readonly lowDifferencePpm?: number;
  readonly highDifferencePpm?: number;
  readonly setpointPpm?: number;
  readonly releasePpm?: number;
  readonly contaminantSetpointPpm?: number;
  readonly minimumM3PerS?: number;
  readonly maximumM3PerS?: number;
  readonly lowFanMinimumM3PerS?: number;
  readonly heatingMinimumM3PerS?: number;
}

/** What a unit's sequence of operation says about CO2. A null value is a setting with no number. */
export interface SequenceVentilationSettings {
  readonly place: "return" | "rooms" | null;
  /** The rooms its CO2 sensors are in, for `rooms`. */
  readonly roomIds: readonly ElementId[];
  readonly setpointPpm: number | null;
  readonly releasePpm: number | null;
  /** The outdoor airflow it raises to, m³/s. */
  readonly airflowM3PerS: number | null;
  /** Names of the settings that hold no number. */
  readonly blank: readonly string[];
  /** Settings with text that can't be read as a number, with why: `is "5,,5", which can't be read as a number`. */
  readonly unreadable?: readonly { readonly name: string; readonly problem: string }[];
  /** The records read. */
  readonly recordIds: readonly ElementId[];
}

export interface SequenceVentilationReader {
  readonly id: string;
  /** Null: the unit's sequence says nothing about CO2 control. */
  read(elements: Elements, unitId: ElementId): SequenceVentilationSettings | null;
  /**
   * The unit control settings its sequence states: thermostat differentials,
   * stage delays, compressor times, humidity, economizer and night setpoints.
   * Null: the unit has no such settings. A reader from before this was added
   * leaves it out, and its CO2 settings are read as before.
   */
  controls?(elements: Elements, unitId: ElementId): readonly SequenceControlSetting[] | null;
}

/** Who reads a unit's settings from its sequence of operation: the Mechanical pack. The last row is in force. */
export const SEQUENCE_VENTILATION_POINT = defineExtensionPoint<SequenceVentilationReader>({
  id: "thermal.sequence_ventilation",
  version: 1,
  label: "Unit settings from a sequence of operation",
  idOf: (r) => r.id,
});

/** The control settings a unit's sequence of operation states, from the last reader that answers them. Empty when none does. */
export function sequenceControlSettings(elements: Elements, unitId: ElementId): readonly SequenceControlSetting[] {
  return activePackSet().items(SEQUENCE_VENTILATION_POINT).filter((r) => r.controls !== undefined).at(-1)?.controls?.(elements, unitId) ?? [];
}

/** A unit's stated occupant diversity: the most people it serves at once over the sum of its rooms' people. */
export interface OccupantDiversityReader {
  readonly id: string;
  /** Null: none is stored on the unit. */
  read(elements: Elements, unitId: ElementId): { readonly value: number; readonly reason: string } | null;
}

/** Who reads the occupant diversity (D) stored on a unit: the Mechanical pack. The last row is in force. */
export const OCCUPANT_DIVERSITY_POINT = defineExtensionPoint<OccupantDiversityReader>({
  id: "thermal.occupant_diversity",
  version: 1,
  label: "Occupant diversity",
  idOf: (r) => r.id,
});

export interface RoomOutdoorAirRates {
  readonly spaceId: ElementId;
  readonly label: string;
  /** Rp / Ez, m³/s for each person, with the Ez for cool supply air. */
  readonly perPersonM3PerS: number;
  /** Ra · Az / Ez, m³/s: what the room needs with nobody in it, with the Ez for cool supply air. */
  readonly areaM3PerS: number;
  /** Ez with cool supply air over Ez with warm: how many times as much the room needs with warm supply air. Absent: the same. */
  readonly warmSupplyFactor?: number;
  /** "IMC 2021". */
  readonly standardLabel: string;
}

/** A room's outdoor air rates from the governing ventilation standard, or why there are none. */
export function roomOutdoorAirRates(elements: Elements, spaceId: ElementId): RoomOutdoorAirRates | { readonly problem: string } {
  const space = elements[spaceId];
  const label = space?.kind === "space" ? spaceLabel(space) : String(spaceId);
  const reader = registeredVentilationReader();
  if (!reader) return { problem: `${label}: ${VENTILATION_NOT_LOADED}` };
  const result = reader.space(elements, spaceId);
  const governing = result?.standards[result.governing.standard];
  if (!result || !governing) return { problem: `${label} has no outdoor air result.` };
  if (governing.status === "not_required") return { spaceId, label, perPersonM3PerS: 0, areaM3PerS: 0, standardLabel: governing.label };
  // `governing.ez` is the worse of the two supply cases, for a whole year. A run has one kind of supply air at a time.
  const ez = governing.ezCases?.cooling.ez ?? to(governing.ez.value, "1");
  const warmSupplyFactor = governing.ezCases ? ez / governing.ezCases.heating.ez : 1;
  // `ok` means every rate the use has was read. A corridor or a storage room has one by floor area and none for people: that rate is zero.
  if (governing.status !== "ok" || result.areaM2 === null || !(ez > 0)) {
    return { problem: `${label} has no outdoor air rates: ${governing.reasons.join("; ") || "its use, area or people are missing"}.` };
  }
  return {
    spaceId,
    label,
    perPersonM3PerS: governing.rp ? convert(to(governing.rp.value, "cfm/occ"), "cfm", "m3/s") / ez : 0,
    areaM3PerS: governing.ra ? (convert(to(governing.ra.value, "cfm/ft2"), "cfm", "m3/s") * convert(result.areaM2, "m2", "ft2")) / ez : 0,
    ...(warmSupplyFactor === 1 ? {} : { warmSupplyFactor }),
    standardLabel: governing.label,
  };
}

/** The outdoor air one unit owes a room, m³/s: the room's need for the people in it and the air supplied, times the unit's share of the room. */
export function roomOutdoorAirNeed(room: Pick<RoomOutdoorAirRates, "perPersonM3PerS" | "areaM3PerS" | "warmSupplyFactor"> & { readonly share: number }, people: number, warmSupply: boolean): number {
  return room.share * (room.perPersonM3PerS * people + room.areaM3PerS) * (warmSupply ? (room.warmSupplyFactor ?? 1) : 1);
}

export interface FloorAreaBounds {
  /** What the rooms need with nobody in them, m³/s, with cool supply air in every one. */
  readonly cool: number;
  /** The same with warm supply air in every room. */
  readonly warm: number;
  /** The most they can need at any one time. Each thermostat calls for heat by itself, so this is the larger case of each thermostat's rooms, added up. */
  readonly most: number;
  /** The thermostats whose rooms need more with warm supply air than with cool. */
  readonly warmLarger: ReadonlySet<string>;
}

/** The outdoor air a unit owes its rooms' floor area, bounded over every mix of heating and cooling calls its thermostats can make. */
export function floorAreaBounds(rooms: readonly (Parameters<typeof roomOutdoorAirNeed>[0] & { readonly thermostatZoneName: string })[]): FloorAreaBounds {
  const cases = new Map<string, { cool: number; warm: number }>();
  for (const r of rooms) {
    const at = cases.get(r.thermostatZoneName) ?? { cool: 0, warm: 0 };
    cases.set(r.thermostatZoneName, { cool: at.cool + roomOutdoorAirNeed(r, 0, false), warm: at.warm + roomOutdoorAirNeed(r, 0, true) });
  }
  const sum = (of: (c: { readonly cool: number; readonly warm: number }) => number): number => [...cases.values()].reduce((a, c) => a + of(c), 0);
  return { cool: sum((c) => c.cool), warm: sum((c) => c.warm), most: sum((c) => Math.max(c.cool, c.warm)), warmLarger: new Set([...cases].flatMap(([zone, c]) => (c.warm > c.cool ? [zone] : []))) };
}

/** A unit's stated control, before the energy model checks it against the unit's air loop. */
export interface StatedVentilationControl extends UnitVentilationControlInput {
  /** Where it was read: "RTU-1's data", "RTU-1's sequence of operation", "this run". */
  readonly from: string;
  /** The rooms with a CO2 sensor, for `room_co2`. */
  readonly sensorRoomIds: readonly ElementId[];
  readonly recordIds: readonly ElementId[];
}

export type VentilationControlReading = { readonly stated: StatedVentilationControl } | { readonly problems: readonly string[] };

const isCo2Sensor = (s: PartSection): boolean => sensorReads(s, "co2");
const sectionsOf = (elements: Elements, part: PartInstance): readonly PartSection[] => {
  const type = elements[part.typeId];
  return type?.kind === "part_type" ? orderedPartSections(type.definition.sections) : [];
};
export const cfmWords = (m3PerS: number): string => `${Math.round(convert(m3PerS, "m3/s", "cfm")).toLocaleString("en-US")} cfm`;

const HOW_TO_SET = `Set the unit's ${P.control} (PartBuilder.ventilationControl in a script), or give the unit's control for this run`;

/** Which of the rooms have a CO2 sensor placed in them. */
export function roomsWithCo2Sensor(elements: Elements, roomIds: readonly ElementId[]): readonly { readonly spaceId: ElementId; readonly partId: ElementId }[] {
  const wanted = new Set<string>(roomIds);
  const found = elementsOfKind(elements, "part").flatMap((part) => {
    const type = elements[part.typeId];
    if (type?.kind !== "part_type" || !isRoomSensorType(type.definition, "co2")) return [];
    const room = spaceOf(elements, part.id);
    return room && wanted.has(room.id) ? [{ spaceId: room.id, partId: part.id }] : [];
  });
  return found.sort((a, b) => (a.partId < b.partId ? -1 : 1));
}

/** Why a value can't be a stated control's, in words, or null. */
function valueProblems(who: string, c: UnitVentilationControlInput): readonly string[] {
  const out: string[] = [];
  if (!VENTILATION_CONTROLS.includes(c.control)) out.push(`${who}: the control is one of ${VENTILATION_CONTROLS.join(", ")}.`);
  for (const [name, v, max] of [
    ["CO2 reset low point", c.lowDifferencePpm, CO2_SETPOINT_MAX_PPM], ["CO2 reset high point", c.highDifferencePpm, CO2_SETPOINT_MAX_PPM], ["CO2 setpoint", c.setpointPpm, CO2_SETPOINT_MAX_PPM],
    ["CO2 release", c.releasePpm, CO2_SETPOINT_MAX_PPM], ["other contaminant setpoint", c.contaminantSetpointPpm, 1_000_000],
  ] as const) if (v !== undefined && !(Number.isFinite(v) && v >= 0 && v <= max)) out.push(`${who}: the ${name} is a number from 0 to ${max.toLocaleString("en-US")} ppm.`);
  for (const [name, v] of [["least", c.minimumM3PerS], ["most", c.maximumM3PerS], ["low fan speed", c.lowFanMinimumM3PerS], ["heating", c.heatingMinimumM3PerS]] as const) {
    if (v !== undefined && !(Number.isFinite(v) && v >= 0)) out.push(`${who}: the ${name} outdoor airflow is a number, zero or more.`);
  }
  return out;
}

/**
 * The control one unit states. `given` replaces the model's answer for this run.
 * `roomIds` are the rooms the unit serves.
 */
export function readVentilationControl(elements: Elements, unitId: ElementId, roomIds: readonly ElementId[], given?: UnitVentilationControlInput): VentilationControlReading {
  const part = elements[unitId];
  if (part?.kind !== "part") return { problems: [`${unitId} isn't a placed unit.`] };
  const type = elements[part.typeId];
  const mark = part.mark || String(part.id);
  if (type?.kind !== "part_type") return { problems: [`${mark} has no type.`] };
  const param = (name: string): unknown => paramValue(type.definition, part.values, name);
  const num = (name: string): number | undefined => {
    const v = param(name);
    return typeof v === "number" ? v : undefined;
  };
  const flow = (name: string): number | undefined => {
    const v = num(name);
    return v === undefined ? undefined : v * CFM_TO_M3S;
  };
  const optional = <K extends string>(key: K, v: number | undefined): Partial<Record<K, number>> => (v === undefined ? {} : ({ [key]: v } as Partial<Record<K, number>>));
  const sequence = activePackSet().items(SEQUENCE_VENTILATION_POINT).at(-1)?.read(elements, unitId) ?? null;
  const own = param(P.control);

  let stated: StatedVentilationControl | undefined;
  if (given) stated = { ...given, from: "this run", sensorRoomIds: [], recordIds: [] };
  else if (own !== undefined) {
    if (!VENTILATION_CONTROLS.includes(own as VentilationControl)) return { problems: [`${mark}: ${P.control} is one of ${VENTILATION_CONTROLS.join(", ")}.`] };
    stated = {
      control: own as VentilationControl,
      ...optional("lowDifferencePpm", num(P.lowDifferencePpm)), ...optional("highDifferencePpm", num(P.highDifferencePpm)),
      ...optional("setpointPpm", num(P.setpointPpm)), ...optional("releasePpm", num(P.releasePpm)), ...optional("contaminantSetpointPpm", num(P.contaminantSetpointPpm)),
      ...optional("minimumM3PerS", flow(P.minimumCfm)), ...optional("maximumM3PerS", flow(P.maximumCfm)),
      ...optional("lowFanMinimumM3PerS", flow(P.lowFanMinimumCfm)), ...optional("heatingMinimumM3PerS", flow(P.heatingMinimumCfm)),
      from: `${mark}'s data`, sensorRoomIds: [], recordIds: [],
    };
  } else if (sequence) {
    // The sequence raises outdoor air from the unit's stated minimum to a set airflow, and releases it.
    const base = flow(HVAC_RATING_PARAMS.outdoorAirCfm);
    const missing = [
      ...sequence.blank.map((b) => `the setting "${b}" has no number`),
      ...(sequence.unreadable ?? []).map((u) => `the setting "${u.name}" ${u.problem}`),
      ...(sequence.place === null ? ["no CO2 sensor is placed for it"] : []),
      ...(base === undefined ? [`the unit states no outdoor airflow (${HVAC_RATING_PARAMS.outdoorAirCfm})`] : []),
    ];
    if (missing.length > 0) return { problems: [`${mark}'s sequence of operation raises outdoor air on CO2, but ${missing.join(", and ")}. ${HOW_TO_SET}.`] };
    stated = {
      control: sequence.place === "return" ? "return_co2" : "room_co2",
      ...optional("setpointPpm", sequence.setpointPpm ?? undefined), ...optional("releasePpm", sequence.releasePpm ?? undefined),
      ...optional("minimumM3PerS", base), ...optional("maximumM3PerS", sequence.airflowM3PerS ?? undefined),
      from: `${mark}'s sequence of operation`, sensorRoomIds: sequence.roomIds, recordIds: sequence.recordIds,
    };
  } else if (param(ENERGY_CODE_PARAMS.demandControlVentilation) === true) {
    return { problems: [`${mark} states demand control ventilation, but not how it works: no CO2 settings and no schedule. ${HOW_TO_SET}, or "fixed" to run it at its stated outdoor airflow.`] };
  } else {
    const sensed = sectionsOf(elements, part).some(isCo2Sensor) || roomsWithCo2Sensor(elements, roomIds).length > 0;
    stated = { control: "fixed", from: sensed ? "it has a CO2 sensor, but no CO2 settings" : "no CO2 control is stated", sensorRoomIds: [], recordIds: [] };
  }

  const problems = [...valueProblems(mark, stated)];
  const { control, lowDifferencePpm: low, highDifferencePpm: high, setpointPpm: setpoint, releasePpm: release } = stated;
  if (control === "return_co2" || control === "room_co2") {
    const reset = low !== undefined || high !== undefined;
    if (!reset && setpoint === undefined) problems.push(`${mark} follows a CO2 sensor, but has no CO2 settings. Give the reset's low and high points (indoor minus outdoor), or a setpoint and a release.`);
    else if (reset && (low === undefined || high === undefined)) problems.push(`${mark}: a CO2 reset needs both its low and its high point.`);
    else if (reset && low !== undefined && high !== undefined && !(high > low)) problems.push(`${mark}: the CO2 reset's high point (${high} ppm) must be above its low point (${low} ppm).`);
    else if (!reset && release === undefined) problems.push(`${mark}: a CO2 setpoint needs the level that releases it.`);
    else if (!reset && setpoint !== undefined && release !== undefined && !(setpoint > release)) problems.push(`${mark}: the CO2 setpoint (${setpoint} ppm) must be above its release (${release} ppm).`);
    // The unit's stated outdoor airflow is the design value the reset opens to when no other is given.
    if (stated.maximumM3PerS === undefined) {
      const design = flow(HVAC_RATING_PARAMS.outdoorAirCfm);
      if (design === undefined) problems.push(`${mark}: give the most outdoor airflow the CO2 control opens to (${P.maximumCfm}).`);
      else stated = { ...stated, maximumM3PerS: design };
    }
    if (stated.minimumM3PerS === undefined) problems.push(`${mark}: give the least outdoor airflow under CO2 control (${P.minimumCfm}).`);
    if (control === "return_co2" && !given && !sectionsOf(elements, part).some(isCo2Sensor) && sequence?.place !== "return") {
      problems.push(`${mark} follows a return air CO2 sensor, but it has none. Add a sensor section (sensor_kind "co2") to its type.`);
    }
    if (control === "room_co2") {
      const placed = roomsWithCo2Sensor(elements, roomIds);
      const rooms = [...new Set([...stated.sensorRoomIds.filter((id) => roomIds.includes(id)), ...placed.map((p) => p.spaceId)])].sort();
      if (rooms.length === 0) problems.push(`${mark} follows room CO2 sensors, but none is placed in the rooms it serves. Place a sensor (a sensor section with sensor_kind "co2") in at least one.`);
      stated = { ...stated, sensorRoomIds: rooms, recordIds: [...stated.recordIds, ...placed.map((p) => p.partId)] };
    }
  }
  if (control === "iaq_co2" && setpoint === undefined) problems.push(`${mark}: the indoor air quality procedure needs a CO2 setpoint (${P.setpointPpm}).`);
  if (control === "iaq_contaminant" && stated.contaminantSetpointPpm === undefined) problems.push(`${mark}: the indoor air quality procedure needs the contaminant's setpoint (${P.contaminantSetpointPpm}).`);
  return problems.length > 0 ? { problems } : { stated };
}
