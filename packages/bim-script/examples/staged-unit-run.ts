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
 * - free cooling comes first, and the compressors wait for it;
 * - on a cooling call in a humid room the unit runs subcooling. With no cooling
 *   call it dries the room in hot gas reheat, which adds heat;
 * - outdoor air stays at its stated minimum at every stage.
 *
 * Everything comes from `thermal.unitOperatingModel`: the unit's data, its
 * published tables and its sequence of operation. A setting nobody states stops
 * the run, and the message names it. Nothing is filled in.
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
  notes: { publicNote: "A meeting room and an office on one two-stage rooftop unit with reheat, compiled to run in whole stages in EnergyPlus." },
  reads: { all: true },
  parameters: {
    humidity_setpoint: { type: "number", label: "Room humidity that starts reheat, %", default: 55 },
    minimum_on: { type: "number", label: "Least time a compressor runs, s", default: 240 },
    minimum_off: { type: "number", label: "Least time a compressor stays off, s", default: 300 },
  },
  run(ctx, { humidity_setpoint, minimum_on, minimum_off }) {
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

    // 1. The unit: two stages, an economizer, a reheat coil and its published tables.
    const air = parts.unitAirPath({ fan: "draw_through", economizer: true, economizerHighLimitF: 65, reheat: "hot_gas", heat: "electric", coolingStages: 2 });
    const rtu = parts.part("Rooftop unit", { type: "Two-stage with reheat, run in stages (made up)", category: "mechanical_equipment", assembly: { ...air, sections: air.sections.map((s) => (s.role === "heating_coil" ? { ...s, params: { ...s.params, stages: 1 } } : s)) } });
    rtu.box({ length: inch(90), width: inch(54), height: inch(42) });
    rtu.connector("bottom", { id: "sa", label: "Supply", domain: "duct", systemKind: "supply_air", shape: "rect", width: inch(20), height: inch(14), offset: [inch(-24), inch(0)], flowDirection: "out" });
    rtu.connector("bottom", { id: "ra", label: "Return", domain: "duct", systemKind: "return_air", shape: "rect", width: inch(20), height: inch(16), offset: [inch(24), inch(0)], flowDirection: "in" });
    rtu.hvacRatings({ heating: "electric_resistance", coolingBtuh: 57_000, heatingBtuh: 51_200, airflowCfm: 1900, outdoorAirCfm: 320, seer2: 14 });
    rtu.coolingCapacityTables({
      basis: "gross",
      source: "Made-up table STAGED-EXAMPLE, not a manufacturer's data",
      stages: STAGES.map((stage) => ({ airflowCfm: stage.cfm, rows: rows(stage), subcooling: { rows: rows(stage, 0.25) }, hotGasReheat: { rows: rows(stage, 0.8) } })),
    });
    ctx.edit({ type: "save_part_types", label: "Two-stage rooftop unit with reheat", types: [{ typeId: "example.staged-rtu", definition: rtu.build() }] });

    // 2. Its rooms.
    const level = building.level(ctx, { name: "Staged unit demo", elevation: ft(0) });
    const outline = [at(0, 0), at(64, 0), at(64, 30), at(0, 30)];
    building.walls(ctx, { level, points: outline, closed: true, thickness: inch(8), height: ft(12) });
    building.wall(ctx, { level, from: at(20, 0), to: at(20, 30), thickness: inch(5), height: ft(12) });
    const meeting = building.spaceInWalls(ctx, { level, inside: at(10, 15), number: "S101", name: "Meeting room", use: "conference_meeting" });
    const office = building.spaceInWalls(ctx, { level, inside: at(47, 15), number: "S102", name: "Office", use: "office_space" });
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
    ctx.edit({ type: "create_zone", zoneId: "zone-staged-unit", name: "Rooms S101 and S102", purpose: "thermal", spaceIds: [meeting, office], servedBy: unit.id });

    // 3. Its sequence of operation: every time and differential the run needs.
    controls.addPoints(ctx, { device: unit, points: controls.starterPoints(ctx, unit) });
    sequence.addStarter(ctx, unit, { setpoints: { uhsp: "62", ucsp: "84", hdif: "1", cdif: "1", cs2t: "300", cs2d: "2", con: String(minimum_on), coff: String(minimum_off), rhsp: String(humidity_setpoint), rhrel: String(humidity_setpoint - 5), edly: "300" } });

    // 4. The energy model in whole stages. It throws, and says what is missing, if a setting isn't stated.
    const stagedUnits = ["RTU-S1"];
    const { summary } = thermal.compileEpJson(ctx, { hvacMode: "auto", stagedUnits, includeEpJson: false });
    const [staged] = summary.stagedUnits?.units ?? [];
    if (!summary.valid || !staged) throw new Error(`RTU-S1 isn't staged in the energy model: ${JSON.stringify(summary.validationErrors)}`);
    ctx.report("Settings used", staged.controls.map((c) => ({ setting: c.label, value: c.text, from: c.from })));
    ctx.report("Not stated, and what the run did", staged.gaps);
    ctx.report("What the simulation leaves out", staged.limits);

    // 5. Runs on a host with an EnergyPlus worker: in whole stages, and the ordinary way to compare.
    thermal.runEnergyPlus(ctx, { label: "RTU-S1 in whole stages", hvacMode: "auto", stagedUnits, writeback: false });
    thermal.runEnergyPlus(ctx, { label: "RTU-S1, load met exactly", hvacMode: "auto", writeback: false });

    // 6. Charts that fill in when a run is saved, and say so until then.
    const sheet = documents.sheet(ctx, { number: "M-616", name: "RTU-S1 IN WHOLE STAGES", discipline: "mechanical" });
    for (const [i, show] of (["modes", "temperature", "humidity"] as const).entries()) thermal.placeStagedRunChart(ctx, sheet, { x: units.mm(40), y: units.mm(30 + i * 160), width: units.mm(360), height: units.mm(150) }, { unit, show });
    ctx.report("Saved run", thermal.stagedRunResult(ctx, unit).status);
    ctx.label(`RTU-S1: ${staged.stages} whole stages, on at least ${staged.minimumOnMinutes} min and off at least ${staged.minimumOffMinutes} min`);
  },
});
