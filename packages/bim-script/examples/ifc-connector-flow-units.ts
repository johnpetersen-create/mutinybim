// SPDX-License-Identifier: Apache-2.0
/**
 * A part's pipe connectors in an IFC export, each number in the unit its
 * system counts it in.
 *
 * A connector's `flow` is what its system sums: gallons per minute on heating
 * water, the appliance's gas input in MBH on natural gas, water supply fixture
 * units on cold water and drainage fixture units on sanitary. The IFC export
 * writes a port's `VolumetricFlowRate` only where the system counts gallons per
 * minute. A gas connector's MBH goes on its port as `MutinyBIM_Run.GasLoad` in
 * watts, and fixture units as `MutinyBIM_FixtureUnits`, as a pipe on the same
 * system carries them. A system that names no unit leaves the number out, with
 * a line in the export's warnings. Reading the file back gives each connector
 * the number it had.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- ifc-connector-flow-units`.
 * On the tool server, check the export manifest in the preview and approve the
 * edit; the file's link arrives with the successful apply.
 */
import { defineScript, units, building, equipment, parts, routes, documents } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });

    // A boiler: 300 MBH of gas in, 40 gpm of heating water out.
    const boiler = parts.part("Example boiler", { type: "300 MBH", category: "mechanical_equipment" });
    boiler.box({ length: inch(30), width: inch(24), height: inch(48) });
    boiler.connector("front", { id: "gas", label: "Gas", domain: "pipe", systemKind: "natural_gas", shape: "round", diameter: inch(1), flowDirection: "in", role: "load", endType: "plumbing_gas.threaded", flow: 300, offset: [inch(-6), inch(0)] });
    boiler.connector("front", { id: "hws", label: "Heating water supply", domain: "pipe", systemKind: "heating_water_supply", shape: "round", diameter: inch(1.5), flowDirection: "out", role: "source", endType: "plumbing_gas.threaded", flow: 40, offset: [inch(6), inch(0)] });

    // A fixture: 4 water supply fixture units in, 3 drainage fixture units out.
    const fixture = parts.part("Example fixture", { type: "one", category: "plumbing_fixture" });
    fixture.box({ length: inch(24), width: inch(20), height: inch(36) });
    fixture.connector("back", { id: "cw", label: "Cold water", domain: "pipe", systemKind: "domestic_cold_water", shape: "round", diameter: inch(0.5), flowDirection: "in", role: "load", endType: "plumbing_gas.threaded", flow: 4, offset: [inch(-4), inch(0)] });
    fixture.connector("bottom", { id: "w", label: "Waste", domain: "pipe", systemKind: "sanitary", shape: "round", diameter: inch(2), flowDirection: "out", role: "load", endType: "plumbing_gas.no_hub", flow: 3 });

    ctx.edit({ type: "save_part_types", label: "Example boiler and fixture", types: [{ typeId: "example.ifc-flow.boiler", definition: boiler.build() }, { typeId: "example.ifc-flow.fixture", definition: fixture.build() }] });
    const b = equipment.place(ctx, { level, type: "example.ifc-flow.boiler", at: { x: ft(5), y: ft(5) }, mark: "B-1" });
    equipment.place(ctx, { level, type: "example.ifc-flow.fixture", at: { x: ft(5), y: ft(20) }, mark: "F-1" });
    // The gas pipe off the boiler carries the same 300 MBH, written on the pipe as its gas load.
    routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(1), "black_steel"), system: { id: ctx.id("gas"), kind: "natural_gas", name: "Natural gas" }, height: ft(2), from: b.connector("gas"), points: [{ x: ft(15), y: ft(4.5) }] });

    documents.exportModel(ctx, { format: "ifc", fileName: "connector-flows.ifc" });
    ctx.report("Where each connector's number goes in the IFC file", [
      { connector: "B-1 Gas", flow: "300 MBH", ifc: "MutinyBIM_Run.GasLoad, in watts" },
      { connector: "B-1 Heating water supply", flow: "40 gpm", ifc: "Pset_DistributionPortTypePipe.VolumetricFlowRate" },
      { connector: "F-1 Cold water", flow: "4 WSFU", ifc: "MutinyBIM_FixtureUnits.SupplyFixtureUnits" },
      { connector: "F-1 Waste", flow: "3 DFU", ifc: "MutinyBIM_FixtureUnits.DrainageFixtureUnits" },
    ]);
    ctx.label("Built a boiler and a fixture and queued an IFC export with each connector's number in its system's unit");
  },
});
