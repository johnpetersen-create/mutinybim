// SPDX-License-Identifier: Apache-2.0
/**
 * Type in a rooftop unit's cooling tables the way its maker prints them.
 *
 * A catalog table is not a full grid:
 *
 * - it is blank where the wet bulb would be above the dry bulb, which can't
 *   happen. Leave those rows out;
 * - a reheat table can be printed at one entering dry bulb, with the coil's
 *   bypass factor at each airflow to correct it to others (`dryBulbCorrection`).
 *   Its sensible capacity can be below zero while the unit dries the air: hot
 *   gas reheat then heats the room. Type it in as it is printed;
 * - one row here prints a sensible capacity above the total, which can't be
 *   right. It is left out, and `extrapolateMissing` works it out from the rows
 *   beside it. It stays marked as an estimate wherever it is read.
 *
 * Stage 1 runs at 1,080 cfm, 1.8% under the lowest airflow printed for it. A
 * table is held at its nearest printed airflow up to 3% outside, never carried
 * past it, and the result is marked as not verified. Farther out, the unit is
 * refused until its airflow is corrected or the maker's rows are added.
 *
 * `coolingTableReport()` says what in the tables isn't the maker's own. So do
 * `mechanical.selectUnit`, the load calculation report, the warnings of
 * `thermal.compileEpJson`, and sheet M-615, which marks the cells.
 *
 * The humidity that calls for reheat is stated only in the unit's sequence of
 * operation. The EnergyPlus model reads it from there.
 *
 * Every number for the unit is made up. Use the submitted unit's own tables,
 * at its own altitude and airflow. Compare the numbers with the maker's own table.
 *
 * Run it: `npm run example -- published-cooling-tables`.
 */
import { building, controls, defineScript, documents, equipment, mechanical, parts, routes, sequence, thermal, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
const degF = (v: number) => units.of("temperature", v, "degF");
// An isolated area, away from the building and other Showcase demos.
const at = (x: number, y: number) => ({ x: ft(2600 + x), y: ft(1500 + y) });

const WET_BULB = [62, 67, 72, 77];
const OUTDOOR = [85, 95, 105];
/** Two compressor stages: the middle airflow of each table, and the one the unit runs at. The bypass factor is the share of the air that passes the coil untouched. */
interface Stage { readonly airflowCfm: number; readonly runsAtCfm: number; readonly btuh: number; readonly bypassFactors: Readonly<Record<number, number>> }
const STAGES: readonly Stage[] = [
  { airflowCfm: 1300, runsAtCfm: 1080, btuh: 38_000, bypassFactors: { 1100: 0.05, 1300: 0.06, 1500: 0.08 } },
  { airflowCfm: 1900, runsAtCfm: 1900, btuh: 60_000, bypassFactors: { 1600: 0.06, 1900: 0.08, 2200: 0.11 } },
];

/** Made-up rows at the dry bulbs a table is printed at, in hundreds of Btu/h. `share` of the cooling comes back from the reheat coil as heat. */
function printed(stage: Stage, dryBulbs: readonly number[], share = 0) {
  const { airflowCfm: rated, btuh, bypassFactors } = stage;
  const hundred = (v: number) => Math.round(v / 100) * 100;
  return Object.keys(bypassFactors).map(Number).flatMap((airflowCfm) => WET_BULB.flatMap((ewbF) => dryBulbs.filter((edbF) => edbF >= ewbF).flatMap((edbF) => OUTDOOR.map((odbF) => {
    const total = btuh * (1 + 0.012 * (ewbF - 67)) * (1 - 0.006 * (odbF - 95)) * (1 + (0.1 * (airflowCfm - rated)) / rated);
    const sensible = Math.min(total, total * (0.72 + 0.03 * (edbF - 80) - 0.035 * (ewbF - 67)));
    return { airflowCfm, ewbF, edbF, odbF, totalBtuh: hundred(total * (1.04 - share) - (share ? 0 : 0.04 * total)), sensibleBtuh: hundred(sensible - share * total) };
  }))));
}

function rooftopUnit() {
  const path = parts.unitAirPath({ fan: "draw_through", economizer: false, reheat: "hot_gas", heat: "electric", coolingStages: 2 });
  const unit = parts.part("Rooftop unit", { type: "Catalog tables, two-stage with reheat (made up)", category: "mechanical_equipment", assembly: { ...path, sections: path.sections.map((s) => (s.role === "heating_coil" ? { ...s, params: { ...s.params, stages: 1 } } : s)) } });
  unit.box({ length: inch(90), width: inch(54), height: inch(42) });
  unit.connector("bottom", { id: "sa", label: "Supply", domain: "duct", systemKind: "supply_air", shape: "rect", width: inch(20), height: inch(14), offset: [inch(-24), inch(0)], flowDirection: "out" });
  unit.connector("bottom", { id: "ra", label: "Return", domain: "duct", systemKind: "return_air", shape: "rect", width: inch(20), height: inch(16), offset: [inch(24), inch(0)], flowDirection: "in" });
  unit.hvacRatings({ heating: "electric_resistance", coolingBtuh: 57_000, heatingBtuh: 51_200, airflowCfm: 1900, outdoorAirCfm: 300, seer2: 14 });
  unit.coolingCapacityTables({
    basis: "gross",
    source: "Made-up catalog table CAT-EXAMPLE, not a manufacturer's data",
    stages: STAGES.map((stage) => ({
      airflowCfm: stage.runsAtCfm,
      rows: printed(stage, [75, 80, 85]),
      subcooling: { rows: printed(stage, [80], 0.25), dryBulbCorrection: { tableDryBulbF: 80, bypassFactors: stage.bypassFactors } },
      hotGasReheat: {
        // The made-up catalog prints sensible above total in this row, so it is left out and estimated.
        rows: printed(stage, [75], 0.65).filter((r) => !(r.airflowCfm === 2200 && r.ewbF === 62 && r.odbF === 105)),
        extrapolateMissing: true,
        dryBulbCorrection: { tableDryBulbF: 75, bypassFactors: stage.bypassFactors },
      },
    })),
  });
  return unit;
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Load a rooftop unit's cooling tables as the maker prints them, and list every cell that isn't the maker's own." },
  reads: { all: true, calc: ["mech.load_calculation_report", "mech.unit_selection"] },
  parameters: { reheat_setpoint: { type: "number", label: "Humidity that calls for reheat, in the sequence, %", default: 55 } },
  run(ctx, { reheat_setpoint }) {
    // A model with no weather yet gets a made-up site; one with its own keeps it.
    if (thermal.compileEpJson(ctx).summary.defaultDesignDays) {
      building.setSiteLocation(ctx, {
        location: { latitudeDeg: 37.5, longitudeDeg: -77.3, elevation: ft(160), timeZoneOffsetHours: -5, label: "Made-up site" },
        climate: { climateZone: "4A" },
        designConditions: [
          { id: "summer", label: "Summer", season: "summer", basis: "cooling_dry_bulb", dryBulb: degF(95), wetBulb: degF(76), dailyRange: units.of("temperature_delta", 20, "delta_degF"), month: 7, day: 21 },
          { id: "winter", label: "Winter", season: "winter", basis: "heating_dry_bulb", dryBulb: degF(18), month: 1, day: 21 },
        ],
      });
    }

    // 1. The unit's type, and what in its tables isn't the maker's own.
    const rtu = rooftopUnit();
    const { tables, notes } = rtu.coolingTableReport();
    ctx.report("Capacity tables", notes);
    ctx.report("Cells", tables.map((t) => ({ stage: t.stage, mode: t.mode, published: t.published, corrected: t.corrected, estimated: t.extrapolated.length, cannotHappen: t.impossible, heldAtTotal: t.heldAtTotal })));
    ctx.edit({ type: "save_part_types", label: "Rooftop unit with catalog tables", types: [{ typeId: "example.catalog-rtu", definition: rtu.build() }] });

    // 2. Two classrooms, with the unit on the roof over them.
    const level = building.level(ctx, { name: "Catalog unit classrooms", elevation: ft(0) });
    const outline = [at(0, 0), at(56, 0), at(56, 24), at(0, 24)];
    building.walls(ctx, { level, points: outline, closed: true, thickness: inch(8), height: ft(12) });
    building.wall(ctx, { level, from: at(28, 0), to: at(28, 24), thickness: inch(5), height: ft(12) });
    const rooms = [at(14, 12), at(42, 12)].map((inside, i) => building.spaceInWalls(ctx, { level, inside, number: `20${i + 1}`, name: "Classroom", use: "classroom_9_plus" }));
    building.roof(ctx, { level, points: outline, form: "flat", baseOffset: ft(12) });
    const unit = equipment.place(ctx, { level, type: "example.catalog-rtu", at: at(5, 9), height: ft(13), mark: "RTU-K1" });
    const diffusers = [8, 20, 36, 48].map((x, i) => equipment.place(ctx, { level, type: "builtin:supply-diffuser-10@1", at: at(x, 6), height: ft(9), mark: `SD-K${i + 1}`, values: { airflow: 475 } }));
    const main = routes.along(ctx, { id: "rtuk1-sa", level, domain: "duct", size: routes.rect(inch(20), inch(14)), system: { id: "rtuk1-supply", kind: "supply_air", name: "RTU-K1 supply" }, height: ft(10.5), from: unit.connector("sa"), points: [at(3, 9), at(52, 9)] });
    mechanical.connectDiffusers(ctx, { from: diffusers, into: main.segment(2) });
    ctx.edit({ type: "create_zone", zoneId: "zone-catalog-unit", name: "Classrooms 201 and 202", purpose: "thermal", spaceIds: rooms, servedBy: unit.id });

    // 3. Its sequence of operation: the only place the reheat humidity is stated.
    controls.addPoints(ctx, { device: unit, points: controls.starterPoints(ctx, unit) });
    sequence.addStarter(ctx, unit, { setpoints: { uhsp: "62", ucsp: "84", hdif: "1", cdif: "1", cs2t: "300", cs2d: "2", con: "180", coff: "300", rhsp: String(reheat_setpoint), rhrel: String(reheat_setpoint - 5) } });

    // 4. Who reads the tables, and what each says about the cells that aren't published.
    const selection = mechanical.selectUnit(ctx, {
      unit: unit.id,
      room: { dryBulb: degF(75), relativeHumidityPct: 50, maxRelativeHumidityPct: 60, humiditySetpointPct: reheat_setpoint },
      outdoorAir: 300,
      roomLoad: { sensible: 26_000, latent: 9_000 },
      fan: { watts: 850, position: "draw_through", stageWatts: [{ stage: 1, watts: 330 }] },
    });
    ctx.report("Selection", selection.ok ? { verdict: selection.verdict, issues: selection.issues } : { problem: selection.summary });
    const loads = mechanical.loadCalculationReport(ctx, { spaceIds: rooms.map(String) });
    ctx.report("Load report, to confirm on the unit", loads.ok ? loads.toConfirm.filter((i) => i.topic === "equipment") : { problem: loads.problem });
    const { summary } = thermal.compileEpJson(ctx, { hvacMode: "auto" });
    const row = summary.hvacTopology?.equipment.find((e) => e.equipmentId === unit.id);
    if (!row?.coolingTable?.dehumidification?.simulated) throw new Error(`RTU-K1's reheat isn't in the EnergyPlus model: ${JSON.stringify(row)}`);
    ctx.report("EnergyPlus reheat", row.coolingTable.dehumidification);
    // Runs on a host with an EnergyPlus worker.
    thermal.runEnergyPlus(ctx, { label: "RTU-K1 on its design days", hvacMode: "auto", writeback: false });

    // 5. The tables on a sheet, read from the model each time it is drawn, with the cells marked.
    const viewId = ctx.id("view");
    ctx.edit({ type: "create_view", viewId, name: "RTU-K1 cooling capacity tables", viewType: "detail", props: { discipline: "mechanical", diagram: { kind: "mechanical.capacity_table", hints: { roots: [unit.id] } } } });
    const sheet = documents.sheet(ctx, { number: "M-615", name: "RTU-K1 COOLING CAPACITY TABLES", discipline: "mechanical" });
    documents.place(ctx, sheet, viewId, { x: units.mm(407), y: units.mm(305) });
    ctx.label(`RTU-K1: ${tables.length} capacity tables, ${tables.reduce((n, t) => n + t.extrapolated.length, 0)} estimated cells`);
  },
});
