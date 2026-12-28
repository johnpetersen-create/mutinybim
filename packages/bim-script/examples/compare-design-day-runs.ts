/**
 * Compare saved EnergyPlus design-day runs. Replace the two synthetic fixtures
 * with retained worker bundles (declaredOrigin "retained_native_artifact").
 * Preserve the original epJSON, CSV and log line endings. This compact input
 * illustrates a change to equipment power. No solver ran on this fixture.
 */
import { defineScript, mechanical } from "@permitzip/bim-script";

const power = (value: number) => ({ kind: "thermal_power", value, unit: "W" } as const);
const flow = (value: number) => ({ kind: "flow_air", value, unit: "m3/s" } as const);
function fixture(revision: number, equipment: number, cooling: number, epJsonDigest: string, csvDigest: string, normalizedDigest: string) {
  const epJsonText = [
    `{"Version":{"V":{"version_identifier":"26.1"}}`,
    `"Building":{"B":{}}`,
    `"GlobalGeometryRules":{"G":{}}`,
    `"SimulationControl":{"C":{"run_simulation_for_sizing_periods":"Yes","run_simulation_for_weather_file_run_periods":"No"}}`,
    `"Site:Location":{"S":{"latitude":39,"longitude":-105,"time_zone":-7,"elevation":1580}}`,
    `"SizingPeriod:DesignDay":{"D":{"month":7,"day_of_month":21,"barometric_pressure":85000,"maximum_dry_bulb_temperature":35}}`,
    `"Zone":{"R":{}}`,
    `"Sizing:Zone":{"R":{"zone_or_zonelist_name":"R"}}`,
    `"Material:NoMass":{"M":{"roughness":"Smooth","thermal_resistance":2}}`,
    `"Construction":{"C":{"outside_layer":"M"}}`,
    `"BuildingSurface:Detailed":{"W":{"zone_name":"R","construction_name":"C","outside_boundary_condition":"Outdoors","surface_type":"Wall","vertices":[{"vertex_x_coordinate":0,"vertex_y_coordinate":0,"vertex_z_coordinate":0},{"vertex_x_coordinate":4,"vertex_y_coordinate":0,"vertex_z_coordinate":0},{"vertex_x_coordinate":4,"vertex_y_coordinate":0,"vertex_z_coordinate":3},{"vertex_x_coordinate":0,"vertex_y_coordinate":0,"vertex_z_coordinate":3}]}}`,
    `"ElectricEquipment":{"E":{"zone_or_zonelist_or_space_or_spacelist_name":"R","design_level":${equipment}}}}`,
  ].join(",");
  const nativeCsv = `Zone Sensible Cooling

,,Calculated Design Load [W],User Design Load [W],Calculated Design Air Flow [m3/s],User Design Air Flow [m3/s],Design Day Name
,R,${cooling},700,0.02,0.03,D

Zone Sensible Heating

,,Calculated Design Load [W],User Design Load [W],Calculated Design Air Flow [m3/s],User Design Air Flow [m3/s],Design Day Name
,R,0,0,0,0,D
`;
  const nativeErr = "Program Version,EnergyPlus, Version 26.1.0-fixture,\nEnergyPlus Completed Successfully-- 0 Warning; 0 Severe Errors;";
  const basis = {
    schema: "thermal-design-day-basis/1", method: "energyplus_design_day_zone_sensible_sizing",
    modelId: "fixture", modelRevision: revision, epJsonVersion: "26.1", epJsonDigest,
    expectedZones: [{ spaceId: "R", zoneName: "R" }], siteLocation: "authored",
    designDays: [], zones: [], missingFacts: [], compileWarnings: [], schemaErrors: [],
  } as const;
  const receipt = {
    schema: "native-design-day-receipt/1", state: "read_back", basis, engine: "energyplus_native",
    engineBuild: "26.1.0-fixture", csvDigest, normalizedDigest,
    zones: [{
      spaceId: "R", zoneName: "R",
      heating: { calculatedSensible: power(0), userSensible: power(0), calculatedAirflow: flow(0), userAirflow: flow(0), designDayName: "D" },
      cooling: { calculatedSensible: power(cooling), userSensible: power(700), calculatedAirflow: flow(0.02), userAirflow: flow(0.03), designDayName: "D" },
    }],
  } as const;
  return { declaredOrigin: "synthetic_fixture", receipt, epJsonText, nativeCsv, nativeErr } as const;
}

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const baseline = fixture(1, 100, 500,
      "sha256:c582e42f85de35d7dd83a7ae22671b616f15dc5eaf813b2290fa05d672b0eab0",
      "sha256:e559c56112d00409eab5f03934e47cdf96877f8306d2851080dc45b7c72dee89",
      "sha256:dcf792a8fcbecf7c1744085944eb7a74ad0778b890605c8b4f143bdefc87ce6a");
    const candidate = fixture(2, 150, 550,
      "sha256:a214239a5af04bafe65099492b931121fd0dea0688485774ab723b2aa2182098",
      "sha256:f52ca09d8bb0957e81a26f644308bf6161ad6a82cb0faf7cef5d9f46e661fe80",
      "sha256:4868430fe8e9af5f10a3312da0c2876c84a0980f64978376c871d9dbb10803b3");
    const diff = mechanical.compareNativeDesignDayRuns(baseline, candidate);
    ctx.report("Design-day comparison", { status: diff.status, reasons: diff.reasons, inputs: diff.drift });
    if (diff.status === "compared") {
      ctx.report("Candidate minus baseline", diff.rooms.map((room) => ({
        space: room.spaceId,
        heatingW: room.heating.calculatedSensible.delta,
        coolingW: room.cooling.calculatedSensible.delta,
        heatingAirflowM3s: room.heating.calculatedAirflow.delta,
        coolingAirflowM3s: room.cooling.calculatedAirflow.delta,
      })));
    }
  },
});
