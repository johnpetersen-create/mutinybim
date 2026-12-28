// SPDX-License-Identifier: Apache-2.0
import type { ElementId, ModelState } from "@permitzip/bim-kernel";
import { RunInputRefusal } from "./run-input-refusal";

/**
 * How much heat and moisture a room holds at once, as a multiple of what its
 * air alone holds: EnergyPlus's `ZoneCapacitanceMultiplier:ResearchSpecial`.
 * Furniture, books, finishes and the air in ducts store both.
 *
 * An ordinary run sets the airflow to the load, so it hardly depends on this
 * and writes nothing unless the run states it. A staged run is held by a
 * thermostat that switches whole stages: with bare air a room's temperature
 * moves degrees in minutes, so a staged run always writes a value and says
 * where it is from.
 *
 * Sources of the assumed values, each the least published for a furnished room:
 * - heat: Lee and Hong, "Leveraging Zone Air Temperature Data to Improve
 *   Physics-Based Energy Simulation of Existing Buildings", IBPSA Building
 *   Simulation 2017 (LBNL), https://www.osti.gov/servlets/purl/1482546.
 *   3 to 6 for light offices, 6 to 10 for typical, 10 to 15 for heavy. The
 *   test room with desks and chairs was matched with 3, with 1,000 books 5.
 * - moisture: Woods, Winkler and Christensen, NREL/TP-5500-57441 (2013),
 *   https://www.osti.gov/servlets/purl/1219896, section 2.1. It reports 10 to
 *   25 by type of room from EPA (2001), and calls the values empirical.
 *
 * The least is taken because the multiple follows the air at once, while real
 * furniture lags it by minutes. A high value hides short cycling.
 */

/** The run can't use the room capacity as given. */
export class RoomCapacitanceRefusal extends RunInputRefusal {
  constructor(problems: readonly string[]) {
    super("The room heat and moisture capacity can't be used", "room_capacitance_input", problems);
    this.name = "RoomCapacitanceRefusal";
  }
}

export interface RoomCapacitanceMultiples {
  /** Heat the room holds, as a multiple of what its air alone holds. 1 is bare air. */
  readonly heat?: number;
  /** Moisture the room holds, as a multiple of what its air alone holds. 1 is bare air. */
  readonly moisture?: number;
  /** Where the numbers are from, in words. The result repeats it. */
  readonly source?: string;
}

export interface RoomCapacitanceRunOptions extends RoomCapacitanceMultiples {
  /** Rooms that differ, by element id or room number. A value left out follows the run's. */
  readonly rooms?: Readonly<Record<string, RoomCapacitanceMultiples>>;
}

export interface RoomCapacitanceValue {
  readonly multiple: number;
  /** `assumed`: nobody stated it, and `from` names the publication. `air_alone`: nobody stated it, and the run uses the room's air alone. */
  readonly source: "stated" | "assumed" | "air_alone";
  readonly from: string;
}

export interface CompiledRoomCapacitance {
  readonly heat: RoomCapacitanceValue;
  readonly moisture: RoomCapacitanceValue;
  /** Only the rooms that state their own. */
  readonly rooms: readonly { readonly spaceId: ElementId; readonly label: string; readonly heat: RoomCapacitanceValue; readonly moisture: RoomCapacitanceValue }[];
}

export const ROOM_CAPACITANCE_CLASS = "ZoneCapacitanceMultiplier:ResearchSpecial";
export const ASSUMED_ROOM_CAPACITANCE: Readonly<Record<Quantity, RoomCapacitanceValue>> = {
  heat: { multiple: 3, source: "assumed", from: "the least of LBNL's range for furnished offices, 3 to 15 (Lee and Hong 2017)" },
  moisture: { multiple: 10, source: "assumed", from: "the least of EPA's range by type of room, 10 to 25 (as reported in NREL/TP-5500-57441)" },
};

type Quantity = "heat" | "moisture";
const QUANTITIES: readonly Quantity[] = ["heat", "moisture"];
const AIR_ALONE: RoomCapacitanceValue = { multiple: 1, source: "air_alone", from: "nobody stated it" };
const MOST = 100;

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The values one entry states. Anything it can't read goes to `problems`. */
function stated(entry: unknown, where: string, allowed: readonly string[], problems: string[]): Partial<Record<Quantity, RoomCapacitanceValue>> {
  if (!isRecord(entry)) {
    problems.push(`${where} is an object such as { heat: 3, moisture: 10 }.`);
    return {};
  }
  const extra = Object.keys(entry).filter((k) => !allowed.includes(k));
  if (extra.length > 0) problems.push(`${where} takes ${allowed.join(", ")}. It has no ${extra.join(" or ")}.`);
  const { source } = entry;
  if (source !== undefined && (typeof source !== "string" || source.trim() === "" || source.length > 200)) problems.push(`${where}.source says in up to 200 characters where the numbers are from.`);
  const from = typeof source === "string" && source.trim() !== "" ? source.trim() : "no source given";
  const out: Partial<Record<Quantity, RoomCapacitanceValue>> = {};
  for (const q of QUANTITIES) {
    const v = entry[q];
    if (v === undefined) continue;
    if (typeof v === "number" && v >= 1 && v <= MOST) out[q] = { multiple: v, source: "stated", from };
    else problems.push(`${where}.${q} is a number from 1, the room's air alone, to ${MOST}.`);
  }
  return out;
}

/**
 * What each room holds in this run, or undefined when nothing is stated and
 * the run doesn't need it. Throws `RoomCapacitanceRefusal`.
 */
export function resolveRoomCapacitance(
  options: unknown,
  run: { readonly model: Pick<ModelState, "elements">; readonly rooms: ReadonlyMap<string, { readonly spaceId: ElementId; readonly label: string }>; readonly staged: boolean },
): CompiledRoomCapacitance | undefined {
  if (options === undefined && !run.staged) return undefined;
  const problems: string[] = [];
  const own = options === undefined ? {} : stated(options, "roomCapacitance", ["heat", "moisture", "source", "rooms"], problems);
  const unstated = (q: Quantity): RoomCapacitanceValue => (run.staged ? ASSUMED_ROOM_CAPACITANCE[q] : AIR_ALONE);
  const whole = { heat: own.heat ?? unstated("heat"), moisture: own.moisture ?? unstated("moisture") };

  const listed = isRecord(options) ? options.rooms : undefined;
  if (listed !== undefined && !isRecord(listed)) problems.push('roomCapacitance.rooms is an object by room id or number, such as { "101": { heat: 5 } }.');
  const zones = [...run.rooms.values()];
  const numberOf = (id: ElementId): string => { const e = run.model.elements[id]; return e?.kind === "space" ? e.number : ""; };
  const rooms = new Map<ElementId, CompiledRoomCapacitance["rooms"][number]>();
  for (const [name, entry] of isRecord(listed) ? Object.entries(listed) : []) {
    const where = `roomCapacitance.rooms["${name}"]`;
    const byId = zones.filter((z) => z.spaceId === name);
    const found = byId.length > 0 ? byId : zones.filter((z) => numberOf(z.spaceId) === name);
    const values = stated(entry, where, ["heat", "moisture", "source"], problems);
    const [room] = found;
    if (!room) problems.push(`${where}: no room in this run has that id or number. A room split into sub-rooms is given by its sub-rooms.`);
    else if (found.length > 1) problems.push(`${where}: ${found.length} rooms have that number. Use the room's element id.`);
    else if (rooms.has(room.spaceId)) problems.push(`${where}: ${room.label} is listed twice.`);
    else if (values.heat || values.moisture) rooms.set(room.spaceId, { spaceId: room.spaceId, label: room.label, heat: values.heat ?? whole.heat, moisture: values.moisture ?? whole.moisture });
    else if (isRecord(entry) && entry.heat === undefined && entry.moisture === undefined) problems.push(`${where} states no heat or moisture.`);
  }
  if (problems.length === 0 && options !== undefined && !own.heat && !own.moisture && rooms.size === 0) problems.push("roomCapacitance states no heat or moisture. Leave it out, or give one, such as { heat: 3, moisture: 10 }.");
  if (problems.length > 0) throw new RoomCapacitanceRefusal([...new Set(problems)]);
  return { ...whole, rooms: [...rooms.values()].sort((a, b) => (a.spaceId < b.spaceId ? -1 : 1)) };
}

/** What one room holds. */
export const roomCapacitanceOf = (all: CompiledRoomCapacitance, spaceId: ElementId): { readonly heat: RoomCapacitanceValue; readonly moisture: RoomCapacitanceValue } =>
  all.rooms.find((r) => r.spaceId === spaceId) ?? all;

/** The EnergyPlus objects, one for each room. A room of bare air gets none: that is EnergyPlus's own default. */
export function roomCapacitanceObjects(all: CompiledRoomCapacitance, rooms: ReadonlyMap<string, { readonly spaceId: ElementId }>): Readonly<Record<string, unknown>> {
  const objects = Object.fromEntries(
    [...rooms].flatMap(([zoneName, { spaceId }]) => {
      const { heat, moisture } = roomCapacitanceOf(all, spaceId);
      if (heat.multiple === 1 && moisture.multiple === 1) return [];
      return [[`${zoneName}_Capacitance`, {
        zone_or_zonelist_name: zoneName, temperature_capacity_multiplier: heat.multiple, humidity_capacity_multiplier: moisture.multiple,
        // Furniture takes up no CO2, and nobody stated what it does to anything else.
        carbon_dioxide_capacity_multiplier: 1, generic_contaminant_capacity_multiplier: 1,
      }] as const];
    }),
  );
  return Object.keys(objects).length > 0 ? { [ROOM_CAPACITANCE_CLASS]: objects } : {};
}

function words({ heat, moisture }: { readonly heat: RoomCapacitanceValue; readonly moisture: RoomCapacitanceValue }): string {
  const from = (v: RoomCapacitanceValue): string => `(${v.source === "air_alone" ? v.from : `${v.source}: ${v.from}`})`;
  const holds = (v: RoomCapacitanceValue, what: Quantity): string => (v.multiple === 1 ? `the ${what} of its air alone` : `${v.multiple} times the ${what} of its air`);
  return `${holds(heat, "heat")}${from(heat) === from(moisture) ? "" : ` ${from(heat)}`} and ${holds(moisture, "moisture")} ${from(moisture)}`;
}

/** What the run used and where it is from, for its warnings and the notes saved with a result. */
export const roomCapacitanceNotes = (all: CompiledRoomCapacitance): readonly string[] => [
  `Each room holds ${words(all)}.`,
  ...all.rooms.map((r) => `${r.label} holds ${words(r)}.`),
];
