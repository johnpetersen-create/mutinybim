/**
 * @jest-environment node
 *
 * Round 12 lane P12 step 2: Insert › Calculation lists the Plumbing and gas
 * sheets (S12's dialog lists `calcSheetTemplates()`): Gas sizing, Water
 * pressure loss and Grease interceptor, under Plumbing, each saying what it
 * must be placed for. Their rows pass conformance.
 *
 * Fails on round 11's code: there was no calculation sheet point.
 */
import { calcSheetRowProblems, calcSheetTemplates } from "@permitzip/bim-kernel/calc-sheets";
import { PLUMBING_CALC_SHEET_TEMPLATES } from "../src";

describe("p12-calc-templates-listed", () => {
  it("lists the plumbing sheets in order, under Plumbing", () => {
    const mine = calcSheetTemplates().filter((t) => t.discipline === "plumbing");
    expect(mine.map((t) => [t.id, t.label, t.subjectKinds])).toEqual([
      ["gas_sizing", "Gas sizing", ["run_segment"]],
      ["water_pressure_loss", "Water pressure loss", ["mep_system", "run_segment"]],
      ["grease_interceptor", "Grease interceptor", ["part"]],
      ["outfall_audit", "Gravity outfall & backwater audit", ["part"]],
      ["sanitary_sizing", "Sanitary drain sizing", ["mep_system"]],
      ["plumbing.combustion_air", "Combustion air", ["space"]],
      ["plumbing.roof_drainage", "Roof drainage", ["architecture.roof", "slab"]],
      ["plumbing.appliance_vent", "Appliance vent", ["part"]],
      ["plumbing.expansion_tank", "Expansion tank", ["part"]],
      ["plumbing.hot_water_loop", "Hot water loop", ["part"]],
      ["plumbing.fire_hydraulics", "NFPA 13 fire sprinkler hydraulics", undefined],
      ["plumbing.expansion_tank_sizing", "Thermal expansion tank sizing (IPC 607.3 / ASHRAE Ch. 13)", undefined],
      ["plumbing.water_heater_sizing", "Water heater & storage sizing", undefined],
      ["plumbing.booster_pump_sizing", "Domestic water booster pump sizing (ASPE / IPC)", undefined],
      ["plumbing.fire_pump_nfpa20", "NFPA 20 fire pump sizing", undefined],
      ["plumbing.medgas_pipe_sizing", "Medical gas & vacuum pipe sizing", undefined],
      ["plumbing.rainwater_harvesting", "Rainwater harvesting cistern & water balance", undefined],
      ["plumbing.prv_water_hammer", "PRV Station & Water Hammer", undefined],
      ["plumbing.dhw_recirculation_loop", "DHW recirculation loop (ASPE / ASHRAE 90.1)", undefined],
      ["plumbing.sump_ejector_pump", "IPC §712 sump & sewage ejector sizing", undefined],
      ["plumbing.oil_interceptor", "Sand and oil interceptor sizing", undefined],
      ["plumbing.acid_neutralization", "IPC 803.2 acid waste neutralization", undefined],
      ["plumbing.compressed_air_receiver", "Compressed air receiver & header sizing (ASPE / CAGI)", undefined],
    ]);
    expect(calcSheetRowProblems(PLUMBING_CALC_SHEET_TEMPLATES)).toEqual([]);
  });
});
