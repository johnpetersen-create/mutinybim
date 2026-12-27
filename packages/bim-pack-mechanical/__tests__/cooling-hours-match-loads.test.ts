// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The chart source `mech.cooling_hours` against hours worked by hand, and
 * against the peaks `mechanical.designDayLoads` reports.
 *
 * Two rooms whose people, lights and equipment follow the clock. At 23.9 °C a
 * person gives off 70.0 W sensible and 50.0 W latent of 120 W (worked in
 * room-airflow-basis.test.ts), and lights and equipment are sensible only.
 *
 *   Room A, 100 m²: 10 people + 10 W/m² lights + 10 W/m² equipment
 *                   = 700 + 1,000 + 1,000 = 2,700 W sensible, 500 W latent
 *   Room B,  50 m²: 40 W/m² equipment     = 2,000 W sensible
 *
 *                        until 8   8 to 12   12 to 18   after 18
 *   Room A follows          0         1        0.5        0.5
 *   Room B follows         0.25     0.25        1          0
 *
 *   Sensible, W    7:00   0 + 500        =   500
 *                  9:00   2,700 + 500    = 3,200
 *                 14:00   1,350 + 2,000  = 3,350
 *                 20:00   1,350 + 0      = 1,350
 *   Latent, W      7:00   0,  9:00  500,  14:00  250,  20:00  250
 *
 *   The most at once is 3,700 W, from 8:00 until 12:00. The rooms' own peaks, 3,200 at 9:00 and
 *   2,000 at 14:00, add to 5,200 W.
 *
 * The walls' and roof's heat is the same with and without those gains, so the
 * test takes the empty rooms' hours off the full rooms' and is left with these.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asRevision, commandSchema, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { GAIN_SCHEDULE_PARAM } from "@permitzip/bim-pack-thermal";
import { convert } from "@permitzip/bim-units";
import { COOLING_HOURS_SOURCE } from "../src/charts/cooling-hours";
import { runDesignDayLoads } from "../src/calc/thermal-loads-plugin";

const rect = (x: number, w: number) => [{ x, y: 0 }, { x: x + w, y: 0 }, { x: x + w, y: 10_000 }, { x, y: 10_000 }];
const schedule = (id: string, periods: readonly (readonly [number, number])[]) => ({
  type: "upsert_operating_schedule",
  schedule: { id, name: id, valueType: "fraction", rules: [{ dayTypes: ["all_days"], periods: periods.map(([untilHour, value]) => ({ untilHour, value })) }] },
});

function rooms(gains: boolean): ModelState {
  const start: ModelState = { modelId: "cooling-hours", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: readonly object[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    {
      type: "set_site_location",
      location: { latitudeDeg: 37.5, longitudeDeg: -77.4, elevationMm: 0, timeZoneOffsetHours: -5, label: "Made-up site" },
      designConditions: [
        { id: "summer", label: "Summer", season: "summer", basis: "cooling_dry_bulb", dryBulbC: 35, wetBulbC: 24.4, dailyRangeC: 11.1, month: 7, day: 21 },
        { id: "winter", label: "Winter", season: "winter", basis: "heating_dry_bulb", dryBulbC: -10, month: 1, day: 21 },
      ],
    },
    schedule("morning", [[8, 0], [12, 1], [24, 0.5]]),
    schedule("afternoon", [[12, 0.25], [18, 1], [24, 0]]),
    { type: "create_space", spaces: [
      { spaceId: "sp-a", levelId: "L1", number: "101", name: "Room A", ceilingHeightMm: 3000, outline: rect(0, 10_000) },
      { spaceId: "sp-b", levelId: "L1", number: "102", name: "Room B", ceilingHeightMm: 3000, outline: rect(20_000, 5_000) },
    ] },
  ];
  const model = withUpgradePolicy(() => true, () => commands.reduce<ModelState>((m, raw) => {
    const done = executeCommand(m, commandSchema.parse(raw));
    if (!done.ok) throw new Error(done.error.message);
    return done.model;
  }, start));
  const fill = (id: string, occupants: number, lighting: number, plug: number, hours: string) => {
    const el = model.elements[id];
    if (el?.kind !== "space") throw new Error(`${id} is missing`);
    const on = gains ? 1 : 0;
    return { ...el, occupants: occupants * on, values: { ...el.values, "thermal.lighting_w_per_m2": lighting * on, "thermal.equipment_w_per_m2": plug * on, [GAIN_SCHEDULE_PARAM]: hours } };
  };
  return { ...model, elements: { ...model.elements, "sp-a": fill("sp-a", 10, 10, 10, "morning"), "sp-b": fill("sp-b", 0, 0, 40, "afternoon") } };
}

interface HourRow {
  readonly room: string | null;
  readonly day: string | null;
  readonly hour: number;
  readonly sensible: number;
  readonly latent: number;
  readonly total: number;
}
function hoursOf(model: ModelState, params: object): readonly HourRow[] {
  const read = COOLING_HOURS_SOURCE.read(model, params);
  if ("refused" in read) throw new Error(read.refused);
  const column = (id: string) => read.columns.find((c) => c.id === id)?.values;
  const numbers = (id: string) => {
    const values = column(id);
    if (values?.type !== "quantity") throw new Error(`${id} isn't a number column`);
    return values.values;
  };
  const day = column("day");
  const [hour, sensible, latent, total] = ["hour", "sensible", "latent", "total"].map(numbers);
  return Array.from({ length: read.rowCount }, (_, i) => ({
    room: read.elementIds?.[i] ?? null,
    day: day?.type === "text" ? (day.values[i] ?? null) : null,
    hour: (hour?.[i] ?? NaN) / 3600,
    sensible: sensible?.[i] ?? NaN,
    latent: latent?.[i] ?? NaN,
    total: total?.[i] ?? NaN,
  }));
}
const top = (rows: readonly HourRow[]) => rows.reduce((a, b) => (b.total > a.total ? b : a));
const btuh = (watts: number) => convert(watts, "W", "Btu/h");

describe("the cooling load by hour", () => {
  const params = { rooms: ["sp-a", "sp-b"], day: "summer" };
  const [full, empty] = [hoursOf(rooms(true), params), hoursOf(rooms(false), params)];

  it("covers the whole day when rooms follow a schedule", () => {
    expect(full.map((r) => r.hour)).toEqual(Array.from({ length: 24 }, (_, h) => h));
  });

  it.each([
    [7, 500, 0],
    [9, 3200, 500],
    [14, 3350, 250],
    [20, 1350, 250],
  ])("at %d:00 the rooms gain %d W sensible and %d W latent, as worked by hand", (hour, sensible, latent) => {
    const at = (rows: readonly HourRow[]) => rows[hour] ?? { sensible: NaN, latent: NaN };
    expect(Math.abs(at(full).sensible - at(empty).sensible - sensible)).toBeLessThan(1);
    expect(Math.abs(at(full).latent - at(empty).latent - latent)).toBeLessThan(1);
  });

  it("puts the most at once at 3,700 W from 8:00, not the 5,200 W the rooms' own peaks add to", () => {
    const added = full.map((r, i) => r.total - (empty[i]?.total ?? NaN));
    expect(Math.abs(Math.max(...added) - 3700)).toBeLessThan(1);
    expect(added.findIndex((w) => Math.abs(w - 3700) < 1)).toBe(8);
    const each = (rows: ModelState) => hoursOf(rows, { ...params, by: "room" });
    const bare = each(rooms(false));
    const own = each(rooms(true)).map((r, i) => ({ ...r, total: r.total - (bare[i]?.total ?? NaN) }));
    const peaks = ["sp-a", "sp-b"].map((id) => top(own.filter((r) => r.room === id)).total);
    expect(peaks.map((w, i) => Math.abs(w - (i === 0 ? 3200 : 2000)) < 1)).toEqual([true, true]);
  });

  it("reaches the peak the load calculation reports for each room, at the same hour", () => {
    const model = rooms(true);
    const rows = hoursOf(model, { ...params, by: "room" });
    const { detail } = runDesignDayLoads(model, { space_ids: params.rooms });
    expect(detail.spaces).toHaveLength(2);
    for (const space of detail.spaces) {
      const peak = top(rows.filter((r) => r.room === space.spaceId));
      expect(space.roomCoolingPeak).toMatchObject({ conditionId: "summer", hour: peak.hour });
      expect(btuh(peak.total)).toBeCloseTo(space.roomCoolingPeak?.totalBtuh ?? NaN, 1);
      expect(btuh(peak.sensible)).toBeCloseTo(space.roomCoolingPeak?.sensibleBtuh ?? NaN, 1);
      expect(btuh(peak.latent)).toBeCloseTo(space.roomCoolingPeak?.latentBtuh ?? NaN, 1);
    }
  });

  it("reaches the peak the load calculation reports for a unit's rooms together", () => {
    const showcase = createShowcaseDemoModel();
    const { detail } = runDesignDayLoads(showcase, { unit_id: "rtu-1" });
    const whole = detail.units.find((u) => u.unitId === "rtu-1");
    const partial = detail.incompleteUnits.find((u) => u.unitId === "rtu-1")?.roomPeak;
    const reported = whole ? { hour: whole.hour, sensible: whole.roomSensibleBtuh, latent: whole.roomLatentBtuh } : partial ? { hour: partial.hour, sensible: partial.sensibleBtuh, latent: partial.latentBtuh } : null;
    if (!reported) throw new Error("The load calculation reports no peak for RTU-1");
    const peak = top(hoursOf(showcase, { unit: "rtu-1" }));
    // With the outdoor air known the unit can peak at another hour, so compare at the reported hour.
    const at = whole ? hoursOf(showcase, { unit: "rtu-1", day: whole.conditionId }).find((r) => r.hour === reported.hour) : peak;
    expect(at?.hour).toBe(reported.hour);
    expect(btuh(at?.sensible ?? NaN)).toBeCloseTo(reported.sensible, 0);
    expect(btuh(at?.latent ?? NaN)).toBeCloseTo(reported.latent, 0);
  });
});
