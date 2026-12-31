// SPDX-License-Identifier: Apache-2.0
import {
  asElementId,
  chartSeriesLabels,
  defineChartSource,
  elementsOfKind,
  isLiveElement,
  leafSpaceIndex,
  partLabelOf,
  siteOf,
  spacesOfZone,
  zonesServedBy,
  type ChartColumn,
  type ElementId,
  type LoadPointElement,
  type ModelState,
  type Zone,
} from "@permitzip/bim-kernel";
import { COOLING_SOLAR_HOURS, DEFAULT_SITE_COORDINATES, evaluateAnalyticalDesignDaySpaces, keptLoadCounts, roomLoadToKeep, roomName } from "@permitzip/bim-pack-thermal";
import { toSI, type Kind, type UnitCode } from "@permitzip/bim-units";
import { z } from "zod";

/**
 * Room cooling load through each summer design day, hour by hour, as chart
 * rows: the hours the quick estimate already solves to find a peak. It is
 * worked out for each drawing, so moving a wall moves the curve.
 *
 * Only what the rooms themselves gain. The outdoor air and the fan are the
 * unit's, and adding them needs an airflow this source has no way to know.
 */
export const COOLING_HOURS_SOURCE_ID = "mech.cooling_hours";

const paramsSchema = z.strictObject({
  /** Rooms to work out. Absent: the rooms in a thermal or ventilation zone, or every room when the model has no zones. */
  rooms: z.array(z.string().min(1)).min(1, "pick at least one room").optional(),
  /** Rooms in the zones this unit serves. */
  unit: z.string().min(1).optional(),
  /** `together` adds the rooms at the same day and hour. `room` gives each room its own rows. */
  by: z.enum(["together", "room"]).optional(),
  /** A cooling design day's id, or `all`. Absent: the day these rooms peak on together. */
  day: z.string().min(1).optional(),
}).refine((p) => !(p.rooms && p.unit), "pick rooms or a unit, not both");

type Params = z.output<typeof paramsSchema>;

const zones = (model: ModelState): Zone[] => elementsOfKind(model.elements, "zone").filter((zone) => isLiveElement(zone) && (zone.purpose === "thermal" || zone.purpose === "ventilation"));

/** The rooms asked for, or why there are none. Null: every room. */
function roomsOf(model: ModelState, { rooms, unit }: Params): ReadonlySet<ElementId> | null | { readonly refused: string } {
  const { elements } = model;
  const leaves = leafSpaceIndex(elements);
  const inZones = (list: readonly Zone[]) => new Set(list.flatMap((zone) => spacesOfZone(elements, zone.id).flatMap((s) => leaves(s.id))));
  if (rooms) {
    if (rooms.some((id) => elements[id]?.kind !== "space")) return { refused: "A room this chart reads isn't in the model any more. Pick its rooms again" };
    return new Set(rooms.flatMap((id) => leaves(asElementId(id))));
  }
  if (unit) {
    const part = elements[unit];
    if (part?.kind !== "part") return { refused: "The unit this chart reads isn't in the model any more. Pick another" };
    const served = inZones(zonesServedBy(elements, part.id));
    return served.size > 0 ? served : { refused: `${partLabelOf(elements, part)} serves no zone with rooms in it. Set what it serves first` };
  }
  const all = inZones(zones(model));
  return all.size > 0 ? all : null;
}

export const COOLING_HOURS_SOURCE = defineChartSource({
  id: COOLING_HOURS_SOURCE_ID,
  label: "Cooling load by hour",
  params: paramsSchema,
  choices: (model) => [
    { label: "All zoned rooms together", params: {} },
    { label: "All zoned rooms, one by one", params: { by: "room" as const } },
    ...[...new Set(zones(model).flatMap((zone) => (zone.servedBy ? [zone.servedBy] : [])))].flatMap((id) => {
      const part = model.elements[id];
      return part?.kind === "part" ? [{ label: `Rooms on ${partLabelOf(model.elements, part)}`, group: "Units", params: { unit: part.id } }] : [];
    }),
  ],
  read: (model, params) => {
    // Walls, windows, roofs, gains, schedules, zones and the site: the estimate can't list what it read, so any edit asks again.
    const reads = { whole: true };
    const refuse = (refused: string) => ({ refused, reads });
    const site = siteOf(model);
    // The estimate would fall back to a made-up day. A chart has no room to explain that, so it asks for a real one.
    if (!site.designConditions?.some((c) => c.season === "summer")) return refuse("The site has no summer design day. Add one to see the cooling load by hour");
    const rooms = roomsOf(model, params);
    if (rooms && "refused" in rooms) return refuse(rooms.refused);
    const { spaces, activeCooling } = evaluateAnalyticalDesignDaySpaces({ model, allowedSpaceIds: rooms });
    if (spaces.length === 0) return refuse("None of these rooms has walls and a ceiling to work a load from");

    const dayName = chartSeriesLabels(new Map<string, string>(activeCooling.map((c) => [c.id, c.label])));
    const roomNames = params.by === "room" ? chartSeriesLabels(new Map<string, string>(spaces.map((s) => [s.spaceId, roomName(model.elements, s.spaceId)]))) : null;
    interface Row { readonly room: ElementId | null; readonly day: string; readonly hour: number; readonly sensibleW: number; readonly latentW: number }
    const each: Row[] = spaces.flatMap((s) => s.coolingHours.map((h) => ({ room: s.spaceId, day: h.conditionId, hour: h.hour, sensibleW: h.roomSensibleW, latentW: h.roomLatentW })));
    const sums = new Map<string, Row>();
    for (const r of each) {
      const key = JSON.stringify([r.day, r.hour]);
      const sum = sums.get(key);
      sums.set(key, { room: null, day: r.day, hour: r.hour, sensibleW: (sum?.sensibleW ?? 0) + r.sensibleW, latentW: (sum?.latentW ?? 0) + r.latentW });
    }
    const together = [...sums.values()];
    const total = (r: Row) => r.sensibleW + r.latentW;
    const day = params.day ?? together.reduce((top, r) => (total(r) > total(top) ? r : top)).day;
    if (day !== "all" && !dayName.has(day)) return refuse("The design day this chart reads isn't on the site any more. Pick another");
    const rows = (params.by === "room" ? each : together).filter((r) => day === "all" || r.day === day);

    const text = (id: string, label: string, of: (r: Row) => string | null): ChartColumn => ({ id, label, values: { type: "text", values: rows.map(of) } });
    const quantity = (id: string, label: string, kind: Kind, of: (r: Row) => number, unit?: UnitCode): ChartColumn => ({ id, label, ...(unit ? { unit } : {}), values: { type: "quantity", kind, values: Float64Array.from(rows, of) } });
    const saved = new Map<ElementId, LoadPointElement[]>(spaces.map((s) => [s.spaceId, []]));
    for (const load of elementsOfKind(model.elements, "load_point")) if (load.anchor?.kind === "space" && isLiveElement(load)) saved.get(load.anchor.id)?.push(load);
    const kept = [...saved.values()].flatMap((loads) => roomLoadToKeep(loads)?.kind ?? []);
    const hours = new Set(rows.map((r) => r.hour));
    return {
      rowCount: rows.length,
      rowsAre: "hours",
      ...(params.by === "room" ? { elementIds: rows.map((r) => r.room) } : {}),
      columns: [
        quantity("hour", "Solar hour", "time", (r) => toSI(r.hour, "h"), "h"),
        text("day", "Design day", (r) => dayName.get(r.day) ?? r.day),
        ...(params.by === "room" ? [text("room", "Room", (r) => (r.room ? (roomNames?.get(r.room) ?? r.room) : null))] : []),
        quantity("sensible", "Sensible load", "thermal_power", (r) => r.sensibleW),
        quantity("latent", "Latent load", "thermal_power", (r) => r.latentW),
        quantity("total", "Total load", "thermal_power", total),
      ],
      notes: [
        ...(day === "all" ? [] : [`Design day: ${dayName.get(day) ?? day}${params.day || activeCooling.length < 2 ? "" : ", when these rooms peak together"}`]),
        `Quick estimate, not EnergyPlus. ${spaces.length === 1 ? "One room" : `${spaces.length} rooms`}, without outdoor air or fan heat`,
        ...(hours.size < 24 ? [`Worked from hour ${COOLING_SOLAR_HOURS.first} to ${COOLING_SOLAR_HOURS.last}: no room has a gain schedule`] : []),
        ...(site.location ? [] : [`Sun angles are for ${DEFAULT_SITE_COORDINATES.latitudeDeg.toFixed(1)}° north: the site has no location`]),
        ...(kept.length > 0 ? [`Saved loads not used here: ${keptLoadCounts(kept)}`] : []),
      ],
      status: { kind: "live" as const },
      reads,
    };
  },
});
