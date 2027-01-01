// SPDX-License-Identifier: Apache-2.0
/**
 * Run a rooftop unit in EnergyPlus the way its controls do.
 *
 * An ordinary run meets the load exactly: it gives a room a share of each
 * compressor stage, and dries it only while it calls for cooling. A real unit
 * runs whole stages. With `stagedUnits`, so does the run:
 *
 * - each compressor stage is on or off, at its own airflow, and stays on and
 *   off for its minimum times;
 * - free cooling comes first by default. Select `drying_first` to hold the damper
 *   at minimum on a drying call and restart the free cooling delay on release.
 * - on a cooling call in a humid room the unit runs subcooling. With no cooling
 *   call it dries the room in hot gas reheat, which adds heat. A unit that
 *   publishes subcooling only at stage 2 runs both compressors for it: give
 *   the tables for the stages it dries with, and no others;
 * - outdoor air stays at its stated minimum at every stage.
 *
 * Free cooling closes above the unit's outdoor dry bulb limit. Cool air can
 * still be wetter than the room, so the sequence adds an outdoor enthalpy limit
 * (`ehh`). Both print in the economizer step, and the run uses both.
 *
 * Everything comes from `thermal.unitOperatingModel`: the unit's data, its
 * published tables and its sequence of operation. A setting nobody states stops
 * the run, and the message names it. Nothing is filled in.
 *
 * The restroom is on the unit's zone, but only an exhaust grille is in it. Its
 * air comes in from the office, so the unit gives it no supply air, no share of
 * a stage's airflow, and can't be run from it. A warning names it, and says the
 * exhaust and the transfer air are not in the simulation.
 *
 * A room holds more heat and moisture than its air: furniture, books and
 * finishes store both, and slow its swings. `roomCapacitance` states how much,
 * as multiples of what the air alone holds. Left out, a staged run assumes the
 * least published for furnished rooms and says so. Compressor starts depend on
 * it most, so this script asks for a second run with more in the rooms.
 *
 * Set `unit_starts` and `unit_stops` to give the unit operating hours. Outside
 * them the damper closes. To model drying on recirculated air, try
 * unit_starts: 7, unit_stops: 18, overnight_drying: true. This example
 * starts drying at 65% RH overnight, releases five points lower and locks
 * drying out below 40°F outdoors at all hours. Without these two settings
 * it stops drying after hours and applies no outdoor lockout. The
 * occupied values cover only the hours the unit's own schedule runs it, so read
 * those to see whether it holds the rooms. With no schedule (0 to 24, the
 * default) both are the same.
 *
 * With `writeback: true`, `thermal.stagedRunResult` reads the run back: hours
 * in each mode, starts per hour, room temperature and humidity, unmet hours,
 * and outdoor air against the need. `thermal.placeStagedRunChart` draws it.
 *
 * Every number for the unit is made up. Use the submitted unit's own tables.
 * A screening check: compare it with the manufacturer's selection or trend data.
 *
 * Run it: `npm run example -- staged-unit-run`.
 */
import { building, controls, defineScript, documents, equipment, mechanical, parts, routes, sequence, thermal, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
const degF = (v: number) => units.of("temperature", v, "degF");
const range = (v: number) => units.of("temperature_delta", v, "delta_degF");
// An isolated area, away from the building and other Showcase demos.
const at = (x: number, y: number) => ({ x: ft(3400 + x), y: ft(1400 + y) });

/** Made-up stages: airflow, and gross capacity at 80/67 °F entering and 95 °F outdoors. */
const STAGES = [{ cfm: 1300, btuh: 38_000 }, { cfm: 1900, btuh: 60_000 }];

/** Made-up table rows. `share` of the cooling comes back from the reheat coil as heat. */
const rows = ({ cfm, btuh }: (typeof STAGES)[number], share = 0) =>
  [0.85, 1.15].flatMap((flow) => [57, 62, 67, 72, 77].flatMap((ewbF) => [65, 70, 75, 80, 85, 90].filter((edbF) => edbF >= ewbF).flatMap((edbF) => [65, 75, 85, 95, 105].map((odbF) => {
    const total = btuh * (1 + 0.012 * (ewbF - 67)) * (1 - 0.006 * (odbF - 95)) * (0.9 + 0.1 * flow);
    const sensible = Math.min(total, Math.max(0.3 * total, total * (0.72 + 0.03 * (edbF - 80) - 0.035 * (ewbF - 67))));
    const hundred = (v: number) => Math.round(v / 100) * 100;
    return { airflowCfm: Math.round(cfm * flow), ewbF, edbF, odbF, totalBtuh: hundred(total * (1 - 0.95 * share)), sensibleBtuh: hundred(sensible - share * total) };
  }))));

export default defineScript({
  kind: "layout",
  notes: { publicNote: "A meeting room, an office and an exhausted restroom on one two-stage rooftop unit with reheat, compiled to run in whole stages in EnergyPlus." },
  reads: { all: true },
  parameters: {
    overnight_drying: { type: "boolean", label: "Dry at 65% RH after hours and lock out drying below 40°F outdoors", default: false },
    drying_first: { type: "boolean", label: "Give drying priority over free cooling", default: false },
    humidity_setpoint: { type: "number", label: "Room humidity that starts reheat, %", default: 55 },
    enthalpy_limit: { type: "number", label: "Outdoor enthalpy free cooling stops above, Btu/lb", default: 28 },
    minimum_on: { type: "number", label: "Least time a compressor runs, s", default: 240 },
    room_heat: { type: "number", label: "Heat a room holds, times its air's", default: 3 },
    room_moisture: { type: "number", label: "Moisture a room holds, times its air's", default: 10 },
    minimum_off: { type: "number", label: "Least time a compressor stays off, s", default: 300 },
    unit_starts: { type: "number", integer: true, label: "Hour the unit starts (0 and 24: it has no schedule)", default: 0, min: 0, max: 23 },
    unit_stops: { type: "number", integer: true, label: "Hour the unit stops", default: 24, min: 1, max: 24 },
  },
  run(ctx, { overnight_drying, drying_first, humidity_setpoint, enthalpy_limit, minimum_on, minimum_off, room_heat, room_moisture, unit_starts, unit_stops }) {
    if (unit_starts >= unit_stops) throw new Error("The unit must start before it stops. For a unit with no schedule use 0 and 24.");
    // A model with no weather yet gets a made-up site; one with its own keeps it.
    if (thermal.compileEpJson(ctx, { includeEpJson: false }).summary.defaultDesignDays) {
      building.setSiteLocation(ctx, {
        location: { latitudeDeg: 37.5, longitudeDeg: -77.3, elevation: ft(160), timeZoneOffsetHours: -5, label: "Made-up site" },
        climate: { climateZone: "4A" },
        designConditions: [
          { id: "summer", label: "Summer", season: "summer", basis: "cooling_dry_bulb", dryBulb: degF(95), wetBulb: degF(76), dailyRange: range(20), month: 7, day: 21 },
          { id: "humid", label: "Mild and humid", season: "summer", basis: "cooling_dry_bulb", dryBulb: degF(78), wetBulb: degF(75), dailyRange: range(8), month: 9, day: 21 },
          { id: "dry", label: "Cool and dry", season: "summer", basis: "cooling_dry_bulb", dryBulb: degF(62), wetBulb: degF(50), dailyRange: range(10), month: 4, day: 21 },
          { id: "winter", label: "Winter", season: "winter", basis: "heating_dry_bulb", dryBulb: degF(18), month: 1, day: 21 },
        ],
      });
    }

    // 1. The unit: two stages, an economizer, a reheat coil and its published tables, and its operating schedule if it has one.
    const scheduled = unit_starts > 0 || unit_stops < 24;
    if (scheduled) {
      thermal.upsertSchedule(ctx, {
        id: "staged_unit_hours", name: "RTU-S1 operating hours", valueType: "on_off",
        rules: [{ dayTypes: ["all_days"], periods: [...(unit_starts > 0 ? [{ untilHour: unit_starts, value: 0 }] : []), { untilHour: unit_stops, value: 1 }, ...(unit_stops < 24 ? [{ untilHour: 24, value: 0 }] : [])] }],
      });
    }
    const air = parts.unitAirPath({ fan: "draw_through", economizer: true, economizerHighLimitF: 65, reheat: "hot_gas", heat: "electric", coolingStages: 2 });
    const rtu = parts.part("Rooftop unit", { type: "Two-stage with reheat, run in stages (made up)", category: "mechanical_equipment", assembly: { ...air, sections: air.sections.map((s) => (s.role === "heating_coil" ? { ...s, params: { ...s.params, stages: 1 } } : s)), ...(scheduled ? { scheduleKey: "staged_unit_hours" } : {}) } });
    rtu.box({ length: inch(90), width: inch(54), height: inch(42) });
    rtu.connector("bottom", { id: "sa", label: "Supply", domain: "duct", systemKind: "supply_air", shape: "rect", width: inch(20), height: inch(14), offset: [inch(-24), inch(0)], flowDirection: "out" });
    rtu.connector("bottom", { id: "ra", label: "Return", domain: "duct", systemKind: "return_air", shape: "rect", width: inch(20), height: inch(16), offset: [inch(24), inch(0)], flowDirection: "in" });
    rtu.param("dehumidification_priority", { label: "First call served", value: drying_first ? "humidity" : "economizer" });
    rtu.hvacRatings({ heating: "electric_resistance", coolingBtuh: 57_000, heatingBtuh: 51_200, airflowCfm: 1900, outdoorAirCfm: 320, seer2: 14 });
    rtu.coolingCapacityTables({
      basis: "gross",
      source: "Made-up table STAGED-EXAMPLE, not a manufacturer's data",
      stages: STAGES.map((stage) => ({ airflowCfm: stage.cfm, rows: rows(stage), subcooling: { rows: rows(stage, 0.25) }, hotGasReheat: { rows: rows(stage, 0.8) } })),
    });
    ctx.edit({ type: "save_part_types", label: "Two-stage rooftop unit with reheat", types: [{ typeId: "example.staged-rtu", definition: rtu.build() }] });

    // 2. Its rooms.
    const level = building.level(ctx, { name: "Staged unit demo", elevation: ft(0) });
    const outline = [at(0, 0), at(72, 0), at(72, 30), at(0, 30)];
    building.walls(ctx, { level, points: outline, closed: true, thickness: inch(8), height: ft(12) });
    for (const x of [20, 64]) building.wall(ctx, { level, from: at(x, 0), to: at(x, 30), thickness: inch(5), height: ft(12) });
    const meeting = building.spaceInWalls(ctx, { level, inside: at(10, 15), number: "S101", name: "Meeting room", use: "conference_meeting" });
    const office = building.spaceInWalls(ctx, { level, inside: at(47, 15), number: "S102", name: "Office", use: "office_space" });
    const restroom = building.spaceInWalls(ctx, { level, inside: at(68, 15), number: "S103", name: "Restroom", use: "toilet_public" });
    building.roof(ctx, { level, points: outline, form: "flat", baseOffset: ft(12) });
    const workday = thermal.upsertSchedule(ctx, {
      id: "staged_workday", name: "Workday", valueType: "fraction",
      rules: [{ dayTypes: ["all_days"], periods: [{ untilHour: 7, value: 0.05 }, { untilHour: 12, value: 1 }, { untilHour: 13, value: 0.5 }, { untilHour: 18, value: 1 }, { untilHour: 24, value: 0.05 }] }],
    });
    thermal.roomGainSchedule(ctx, { rooms: [meeting, office], schedule: workday.key });
    const unit = equipment.place(ctx, { level, type: "example.staged-rtu", at: at(5, 9), height: ft(13), mark: "RTU-S1" });
    const diffusers = ([[6, 500], [15, 500], [34, 450], [52, 450]] as const).map(([x, airflow], i) => equipment.place(ctx, { level, type: "builtin:supply-diffuser-10@1", at: at(x, 6), height: ft(9), mark: `SS-${i + 1}`, values: { airflow } }));
    const main = routes.along(ctx, { id: "rtus1-sa", level, domain: "duct", size: routes.rect(inch(20), inch(14)), system: { id: "rtus1-supply", kind: "supply_air", name: "RTU-S1 supply" }, height: ft(10.5), from: unit.connector("sa"), points: [at(3, 9), at(58, 9)] });
    mechanical.connectDiffusers(ctx, { from: diffusers, into: main.segment(2) });
    equipment.place(ctx, { level, type: "builtin:exhaust-grille-12@1", at: at(68, 15), height: ft(9), mark: "SE-1", values: { airflow: 75 } });
    ctx.edit({ type: "create_zone", zoneId: "zone-staged-unit", name: "Rooms S101 to S103", purpose: "thermal", spaceIds: [meeting, office, restroom], servedBy: unit.id });

    // 3. Its sequence of operation: every time and differential the run needs.
    controls.addPoints(ctx, { device: unit, points: controls.starterPoints(ctx, unit) });
    sequence.addStarter(ctx, unit, { setpoints: { uhsp: "62", ucsp: "84", hdif: "1", cdif: "1", cs2t: "300", cs2d: "2", con: String(minimum_on), coff: String(minimum_off), rhsp: String(humidity_setpoint), rhrel: String(humidity_setpoint - 5), ...(overnight_drying ? { urhsp: "65", dryoatmin: "40" } : {}), edly: "300", ehh: String(enthalpy_limit) } });
    ctx.report("Free cooling", sequence.review(ctx, unit).steps.find((s) => s.starter === "economizer")?.text);

    // 4. The energy model in whole stages. It throws, and says what is missing, if a setting isn't stated.
    const stagedUnits = ["RTU-S1"];
    // The meeting room has chairs and a table, the office also has files. Say where your own numbers are from.
    const roomCapacitance = {
      heat: room_heat, moisture: room_moisture, source: "example values, the least published for furnished rooms",
      rooms: { S102: { heat: room_heat + 2, source: "example value for an office with files" } },
    };
    const { summary, warnings } = thermal.compileEpJson(ctx, { hvacMode: "auto", stagedUnits, roomCapacitance, includeEpJson: false });
    const [staged] = summary.stagedUnits?.units ?? [];
    if (!summary.valid || !staged) throw new Error(`RTU-S1 isn't staged in the energy model: ${JSON.stringify(summary.validationErrors)}`);
    if (staged.dehumidificationPriority) ctx.report("First call served", staged.dehumidificationPriority);
    ctx.report("Settings used", staged.controls.map((c) => ({ setting: c.label, value: c.text, from: c.from })));
    const held = summary.roomCapacitance;
    if (held) ctx.report("Heat and moisture rooms hold, times their air's", [{ room: "Every other room", heat: held.heat.multiple, moisture: held.moisture.multiple, from: held.heat.from }, ...held.rooms.map((r) => ({ room: r.label, heat: r.heat.multiple, moisture: r.moisture.multiple, from: r.heat.from }))]);
    ctx.report("Not stated, and what the run did", staged.gaps);
    const [rtuS1] = summary.hvacTopology?.equipment.filter((e) => e.equipmentMark === "RTU-S1") ?? [];
    ctx.report("Rooms it supplies, and rooms with exhaust alone", { supplied: rtuS1?.zoneNames, exhaustOnly: rtuS1?.exhaustOnlyZoneNames, why: warnings.filter((w) => w.includes("no supply diffuser from RTU-S1")) });
    ctx.report("What the simulation leaves out", staged.limits);

    // 5. Runs on a host with an EnergyPlus worker: in whole stages, again with twice the heat in the rooms, and the ordinary way to compare.
    thermal.runEnergyPlus(ctx, { label: "RTU-S1 in whole stages", hvacMode: "auto", stagedUnits, roomCapacitance, writeback: false });
    thermal.runEnergyPlus(ctx, { label: "RTU-S1 in whole stages, fuller rooms", hvacMode: "auto", stagedUnits, roomCapacitance: { heat: room_heat * 2, moisture: room_moisture, source: "trial: twice the heat" }, writeback: false });
    thermal.runEnergyPlus(ctx, { label: "RTU-S1, load met exactly", hvacMode: "auto", writeback: false });

    // 6. Charts that fill in when a run is saved, and say so until then.
    const sheet = documents.sheet(ctx, { number: "M-616", name: "RTU-S1 IN WHOLE STAGES", discipline: "mechanical" });
    for (const [i, show] of (["modes", "temperature", "humidity"] as const).entries()) thermal.placeStagedRunChart(ctx, sheet, { x: units.mm(40), y: units.mm(30 + i * 160), width: units.mm(360), height: units.mm(150) }, { unit, show });
    // 7. Once a run is saved: each room over the whole day, and over the hours the unit's schedule runs it.
    const saved = thermal.stagedRunResult(ctx, unit);
    ctx.report("Saved run", saved.status);
    ctx.report("Hours above the humidity setpoint", saved.days.flatMap((day) => Object.entries(day.rooms).map(([room, v]) => ({
      day: day.designDay, room, wholeDay: v.hours_above_humidity_setpoint, occupiedHours: v.occupied_hours_above_humidity_setpoint, unitScheduledFor: day.values.hours_occupied,
    }))));
    ctx.label(`RTU-S1: ${staged.stages} whole stages, on at least ${staged.minimumOnMinutes} min and off at least ${staged.minimumOffMinutes} min`);
  },
});
