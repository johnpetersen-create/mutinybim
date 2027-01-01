// SPDX-License-Identifier: Apache-2.0
/**
 * How a two-stage rooftop unit runs, read from its data and its sequence.
 *
 * A packaged unit has a handful of modes (fan only, each cooling stage,
 * subcooling, hot gas reheat, each heating stage) and a few settings that move
 * it between them. This script builds one, then asks for both with
 * `thermal.unitOperatingModel`. The EnergyPlus export reads the same answer.
 *
 * Demonstrates:
 * - each mode with its supply airflow, outdoor airflow and capacity. This unit
 *   takes 340 cfm of outdoor air on the fan alone and first stage, 300 cfm
 *   on second stage and 375 cfm while heating, independent of CO2 reset.
 *   Heating supplies 1,800 cfm in total, high cooling supplies 1,900 cfm.
 * - each setting with its source: the unit, its sequence, the run, or a stated
 *   assumption;
 * - `gaps`: the compressor's minimum off time is left out on purpose, so it is
 *   named with the way to set it, and never guessed;
 * - `conflicts`: the unit dries at 55% RH and its sequence at 60%, on purpose;
 * - both put right with `controls.addPoints` and `controls.setPoint`;
 * - sheet BA-107, which prints the modes and settings live.
 *
 * Every number is made up for the example.
 *
 * Run it: `npm run example -- unit-operating-model`.
 */
import { building, controls, defineScript, documents, equipment, parts, sequence, thermal, units, type ScriptContext, type UnitOperatingModel } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;

/** Made-up gross capacity that falls as it gets hotter outdoors and rises with the entering wet bulb. */
function capacityRows(cfm: number, btuh: number, reheatShare = 0) {
  const row = (airflowCfm: number, ewbF: number, edbF: number, odbF: number) => {
    const total = Math.round(btuh * (1 + 0.012 * (ewbF - 67)) * (1 - 0.006 * (odbF - 95)) * (1 + (0.1 * (airflowCfm - cfm)) / cfm));
    const cooling = Math.min(total, Math.round(total * (0.72 + 0.03 * (edbF - 80) - 0.035 * (ewbF - 67))));
    // Reheat puts part of the capacity back into the air as heat.
    return { airflowCfm, ewbF, edbF, odbF, totalBtuh: total, sensibleBtuh: Math.round(cooling - reheatShare * total) };
  };
  return [0.85, 1, 1.15].flatMap((f) => [62, 67, 72].flatMap((ewb) => [75, 80, 85].flatMap((edb) => [85, 95, 105].map((odb) => row(Math.round(cfm * f), ewb, edb, odb)))));
}

function rooftopUnit(ctx: ScriptContext): string {
  const path = parts.unitAirPath({ fan: "draw_through", economizer: true, economizerHighLimitF: 68, reheat: "hot_gas", heat: "electric", coolingStages: 2 });
  const unit = parts.part("Rooftop unit", {
    type: "Two-stage with reheat (synthetic)",
    category: "mechanical_equipment",
    // The product data says this heater has one stage. Without it, the model lists the heating stages as missing.
    assembly: { ...path, sections: path.sections.map((s) => (s.role === "heating_coil" ? { ...s, params: { ...s.params, stages: 1 } } : s)) },
  });
  unit.box({ length: inch(90), width: inch(54), height: inch(42) });
  unit.connector("bottom", { id: "sa", label: "Supply", domain: "duct", systemKind: "supply_air", shape: "rect", width: inch(20), height: inch(14), offset: [inch(-24), inch(0)], flowDirection: "out" });
  unit.connector("bottom", { id: "ra", label: "Return", domain: "duct", systemKind: "return_air", shape: "rect", width: inch(20), height: inch(16), offset: [inch(24), inch(0)], flowDirection: "in" });
  unit.hvacRatings({ heating: "electric_resistance", coolingBtuh: 57_000, heatingBtuh: 51_200, airflowCfm: 1900, heatingAirflowCfm: 1800, outdoorAirCfm: 300, lowFanOutdoorAirCfm: 340, heatingOutdoorAirCfm: 375, seer2: 14 });
  unit.coolingCapacityTables({
    basis: "gross",
    source: "Synthetic table SYN-EXAMPLE, not a manufacturer's data",
    stages: [[1300, 38_000], [1900, 60_000]].map(([cfm = 0, btuh = 0]) => ({
      airflowCfm: cfm, rows: capacityRows(cfm, btuh), subcooling: { rows: capacityRows(cfm, btuh, 0.25) }, hotGasReheat: { rows: capacityRows(cfm, btuh, 0.65) },
    })),
  });
  ctx.edit({ type: "save_part_types", label: "Two-stage rooftop unit", types: [{ typeId: "example.operating.rtu", definition: unit.build() }] });
  return "example.operating.rtu";
}

/** The two tables on the sheet, as rows. */
const modeRows = (m: UnitOperatingModel) =>
  m.modes.map((mode) => ({
    mode: mode.label,
    supplyCfm: mode.supplyAirflow.value ? Math.round(units.in_(mode.supplyAirflow.value, "cfm")) : null,
    from: mode.supplyAirflow.source ?? "missing",
    outdoorCfm: mode.outdoorAirflow.value ? Math.round(units.in_(mode.outdoorAirflow.value, "cfm")) : null,
    capacity: mode.capacity?.kind ?? "none",
  }));
const settingRows = (m: UnitOperatingModel) => m.controls.map((c) => ({ setting: c.label, value: c.text, source: c.source ?? "missing" }));

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Read a two-stage rooftop unit's operating modes and control settings, with what is missing and what disagrees." },
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Equipment platform", elevation: ft(0) });
    const unit = equipment.place(ctx, { level, type: rooftopUnit(ctx), at: { x: ft(10), y: ft(10) }, mark: "RTU-E1", values: { dehumidification_setpoint_rh_pct: 55 } });

    // Its sequence of operation. The compressor's minimum off time (coff) is left out on purpose.
    controls.addPoints(ctx, { device: unit, points: controls.starterPoints(ctx, unit) });
    const { settings } = sequence.addStarter(ctx, unit, {
      setpoints: { uhsp: "62", ucsp: "84", hdif: "1", cdif: "1", cs2t: "300", cs2d: "2", con: "180", edly: "120", rhsp: "60", rhrel: "50" },
    });

    const before = thermal.unitOperatingModel(ctx, unit);
    ctx.report("Modes", modeRows(before));
    ctx.report("Settings", settingRows(before));
    ctx.report("Missing", before.gaps.map((g) => g.message));
    ctx.report("The unit and its sequence disagree", before.conflicts.map((c) => c.message));

    // Set both right: the off time from the made-up submittal, and one humidity for the unit and its sequence.
    if (!settings.coff || !settings.rhsp) throw new Error("The starter sequence has no compressor off time or humidity setpoint.");
    controls.setPoint(ctx, settings.coff, { setpoint: "300" });
    controls.setPoint(ctx, settings.rhsp, { setpoint: "55" });
    const after = thermal.unitOperatingModel(ctx, unit);
    ctx.report("After the two edits", { missing: after.gaps.map((g) => g.id), disagree: after.conflicts.length, minimumOff: after.controls.find((c) => c.id === "cooling.minimum_off")?.text });

    // The live sheet. It prints this model, so nothing on it is typed.
    const viewId = ctx.id("view");
    ctx.edit({ type: "create_view", viewId, name: "RTU-E1 operating modes and settings", viewType: "detail", props: { discipline: "mechanical.automation", diagram: { kind: "mechanical.unit_operation", hints: { roots: [unit.id] } } } });
    const sheet = documents.sheet(ctx, { number: "BA-107", name: "RTU-E1 OPERATING MODES AND SETTINGS", discipline: "mechanical.automation" });
    documents.place(ctx, sheet, viewId, { x: units.mm(407), y: units.mm(305) });
    ctx.label(`RTU-E1: ${after.modes.length} modes and ${after.controls.length} settings on BA-107`);
  },
});
