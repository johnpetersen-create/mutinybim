// SPDX-License-Identifier: Apache-2.0
/**
 * Simulate a rooftop unit that sets its outdoor air from CO2.
 *
 * A gym and an office share one packaged unit. Its factory CO2 sensor sits in
 * the return air, so it reads the mixture of both rooms: the gym runs above
 * what the sensor sees.
 *
 * 1. The unit's type says how it controls outdoor air
 *    (`PartBuilder.ventilationControl`): a linear reset between two
 *    indoor-minus-outdoor CO2 differences, from a least to a most airflow. Take
 *    these from the unit's controls submittal.
 * 2. `thermal.compileEpJson` with `ventilation` reads that control, checks it
 *    against the rooms' own rates and says where it read each value. The least
 *    airflow never goes below what the rooms' floor area needs.
 * 3. `thermal.runEnergyPlus` simulates it. The result's `ventilation` has CO2 by
 *    room with its peak and hours above the limit, the outdoor airflow against
 *    what the people in the rooms need, and the sensor against the most crowded
 *    room. `units` tries another control for one run without changing the model.
 *    With `writeback: true`, `thermal.ventilationResult` reads it back and
 *    `thermal.placeVentilationChart` draws it on a sheet.
 *
 * EnergyPlus carries CO2 and one other contaminant in a run. Give the other one
 * its source rate, outdoor level and limit from a test report or a named
 * standard. There is no built-in rate. Every number for the unit is synthetic.
 * Needs licensed review.
 *
 * Run it: `npm run example -- co2-outdoor-air-control`.
 */
import { building, defineScript, documents, equipment, mechanical, parts, routes, thermal, units, type VentilationRunOptions } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
const degF = (v: number) => units.of("temperature", v, "degF");
// An isolated area, away from the building and other Showcase demos.
const at = (x: number, y: number) => ({ x: ft(3000 + x), y: ft(1400 + y) });

export default defineScript({
  kind: "layout",
  notes: { publicNote: "A gym and an office on one rooftop unit whose outdoor air follows its return air CO2 sensor, compiled and queued for EnergyPlus." },
  reads: { all: true },
  parameters: {
    outdoor_co2: { type: "number", label: "Outdoor CO2, ppm (measured, or from a source you name)", default: 420 },
    co2_limit: { type: "number", label: "Count hours above this room CO2, ppm", default: 1100 },
    contaminant_ml_per_h: { type: "number", label: "Another contaminant given off in the gym, mL/h (0: none)", default: 0 },
  },
  run(ctx, { outdoor_co2, co2_limit, contaminant_ml_per_h }) {
    // A model with no weather yet gets a synthetic site; one with its own keeps it.
    const site = building.siteLocation(ctx);
    if (!site.location && !site.climate && site.designConditions.length === 0) {
      building.setSiteLocation(ctx, {
        location: { latitudeDeg: 37.5, longitudeDeg: -77.3, elevation: ft(160), timeZoneOffsetHours: -5, label: "Synthetic site" },
        climate: { climateZone: "4A" },
        designConditions: [
          { id: "summer", label: "Summer", season: "summer", basis: "cooling_dry_bulb", dryBulb: degF(95), wetBulb: degF(76), dailyRange: units.of("temperature_delta", 20, "delta_degF"), month: 7, day: 21 },
          { id: "winter", label: "Winter", season: "winter", basis: "heating_dry_bulb", dryBulb: degF(18), month: 1, day: 21 },
        ],
      });
    }
    const level = building.level(ctx, { name: "Gym demo level", elevation: ft(0) });

    // 1. The rooms, and when people are in them.
    const outline = [at(0, 0), at(60, 0), at(60, 40), at(0, 40)];
    building.walls(ctx, { level, points: outline, closed: true, thickness: inch(8), height: ft(14) });
    building.wall(ctx, { level, from: at(44, 0), to: at(44, 40), thickness: inch(5), height: ft(14) });
    const gym = building.spaceInWalls(ctx, { level, inside: at(22, 20), number: "G101", name: "Gym", use: "gym_play_area" });
    const office = building.spaceInWalls(ctx, { level, inside: at(52, 20), number: "G102", name: "Office", use: "office_space" });
    building.roof(ctx, { level, points: outline, form: "flat", baseOffset: ft(14) });
    const classes = thermal.upsertSchedule(ctx, {
      id: "gym_classes", name: "Gym classes", valueType: "fraction",
      rules: [{ dayTypes: ["all_days"], periods: [{ untilHour: 8, value: 0 }, { untilHour: 12, value: 0.5 }, { untilHour: 16, value: 0.25 }, { untilHour: 20, value: 1 }, { untilHour: 24, value: 0 }] }],
    });
    thermal.roomGainSchedule(ctx, { rooms: [gym], schedule: classes.key });

    // 2. The unit, with its return air CO2 sensor and how it controls outdoor air.
    const air = parts.unitAirPath({ fan: "blow_through", economizer: true, damperActuators: "separate", relief: "barometric", filterMerv: 13, heat: "electric" });
    const rtu = parts.part("Packaged rooftop unit", {
      type: "5 ton with a return CO2 sensor (synthetic)",
      category: "mechanical_equipment",
      assembly: { ...air, sections: [...(air.sections ?? []), { id: "co2", name: "Return CO2", role: "sensor", params: { sensor_kind: "co2" }, schematic: { label: "C" } }] },
    });
    rtu.box({ length: inch(84), width: inch(48), height: inch(42) });
    rtu.connector("bottom", { id: "sa", label: "Supply", domain: "duct", systemKind: "supply_air", shape: "rect", width: inch(20), height: inch(14), offset: [inch(-24), inch(0)], flowDirection: "out" });
    rtu.connector("bottom", { id: "ra", label: "Return", domain: "duct", systemKind: "return_air", shape: "rect", width: inch(20), height: inch(16), offset: [inch(24), inch(0)], flowDirection: "in" });
    rtu.hvacRatings({ heating: "electric_resistance", coolingBtuh: 59000, heatingBtuh: 51200, airflowCfm: 2000, outdoorAirCfm: 700, seer2: 14.3, eer2: 11 });
    rtu.ventilationControl({ control: "return_co2", lowDifferencePpm: 100, highDifferencePpm: 600, minimumCfm: 380, maximumCfm: 700 });
    ctx.edit({ type: "save_part_types", label: "RTU with CO2 control", types: [{ typeId: "example.rtu-co2-control", definition: rtu.build() }] });
    const unit = equipment.place(ctx, { level, type: "example.rtu-co2-control", at: at(5, 9), height: ft(15), mark: "RTU-G1" });
    const diffusers = ([[8, 550], [20, 550], [34, 550], [52, 350]] as const).map(([x, airflow], i) => equipment.place(ctx, { level, type: "builtin:supply-diffuser-10@1", at: at(x, 6), height: ft(10), mark: `SG-${i + 1}`, values: { airflow } }));
    const main = routes.along(ctx, { id: "rtug1-sa", level, domain: "duct", size: routes.rect(inch(20), inch(14)), system: { id: "rtug1-supply", kind: "supply_air", name: "RTU-G1 supply" }, height: ft(12), from: unit.connector("sa"), points: [at(3, 9), at(56, 9)] });
    mechanical.connectDiffusers(ctx, { from: diffusers, into: main.segment(2) });

    // 3. The energy model, with CO2 in it.
    const ventilation: VentilationRunOptions = {
      outdoorCo2Ppm: outdoor_co2,
      co2LimitPpm: co2_limit,
      // 1 mL/h is 1e-6 m³ in 3,600 s.
      ...(contaminant_ml_per_h > 0 ? { contaminant: { name: "Contaminant from the gym", outdoorPpm: 0, rooms: [{ spaceId: String(gym), generationM3PerS: (contaminant_ml_per_h * 1e-6) / 3600 }] } } : {}),
    };
    const { summary, warnings } = thermal.compileEpJson(ctx, { hvacMode: "auto", ventilation, includeEpJson: false });
    const control = summary.ventilation?.units.find((u) => u.equipmentId === unit.id);
    if (!summary.valid || !control) throw new Error(`RTU-G1 has no outdoor air control in the energy model: ${JSON.stringify(summary.validationErrors.concat(warnings))}`);
    const cfm = (m3PerS: number | null) => (m3PerS === null ? null : Math.round(m3PerS * 2118.88));
    ctx.report("Outdoor air control", {
      control: control.control, readFrom: control.from, leastCfm: cfm(control.minimumM3PerS), mostCfm: cfm(control.maximumM3PerS), floorAreaNeedsCfm: cfm(control.areaFloorM3PerS),
      opensFromPpm: outdoor_co2 + (control.lowPpm ?? 0), fullyOpenAtPpm: outdoor_co2 + (control.highPpm ?? 0), notes: control.notes,
    });
    ctx.report("Rooms on the unit", control.rooms.map((r) => ({ room: r.label, cfmForEachPerson: cfm(r.perPersonM3PerS), cfmForTheFloor: cfm(r.areaM3PerS), standard: r.standardLabel })));

    // 4. Runs on a host with an EnergyPlus worker: as the unit is set, and with outdoor air for the people scheduled.
    thermal.runEnergyPlus(ctx, { label: "RTU-G1 on its return CO2 sensor", hvacMode: "auto", ventilation, writeback: false });
    thermal.runEnergyPlus(ctx, { label: "RTU-G1 by the people scheduled", hvacMode: "auto", ventilation: { ...ventilation, units: { "RTU-G1": { control: "occupancy_schedule" } } }, writeback: false });

    // 5. A chart that fills in when a run is saved, and says so until then.
    const sheet = documents.sheet(ctx, { number: "M-614", name: "RTU-G1 CO2 AND OUTDOOR AIR", discipline: "mechanical" });
    for (const [i, show] of (["co2", "outdoor_air"] as const).entries()) thermal.placeVentilationChart(ctx, sheet, { x: units.mm(40), y: units.mm(40 + i * 190), width: units.mm(300), height: units.mm(175) }, { unit, show });
    ctx.report("Saved run", { gym: thermal.ventilationResult(ctx, String(gym)).status, office: thermal.ventilationResult(ctx, String(office)).status });
    ctx.label(`RTU-G1 opens from ${cfm(control.minimumM3PerS)} to ${cfm(control.maximumM3PerS)} cfm of outdoor air on return CO2`);
  },
});
