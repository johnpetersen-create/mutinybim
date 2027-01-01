/**
 * @jest-environment node
 *
 * The plugin envelope: edition resolution (given, from the jurisdiction, or a
 * plain refusal rather than a guessed default), input validation in words,
 * determinism, and every listed calc's example actually running.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PERMITZIP_DESIGN_CRITERIA, builtinCalcRegistry, canonicalJson, fingerprint } from "../src";

// The trade calcs are the first-party add-ons' rows since round 6, as in every host.
installFirstPartyAddOns();
const registry = builtinCalcRegistry();
const FEEDER = { circuit: "feeder", system: "3ph_4w", voltage_v: 480, continuous_load_a: 100, length_ft: 250 };

describe("which NEC edition", () => {
  it("refuses to guess when neither the edition nor the state is given", () => {
    const r = registry.run({ calc: "nec.size_circuit", inputs: FEEDER });
    expect(r).toEqual({ ok: false, reason: "Say which NEC edition the project is under (2020 or 2023), or give its state so the adopted edition is used. (Recording the electrical code in the project's Code Study makes this automatic.)" });
  });

  it("uses the project's own adopted electrical code from Code Study before the state", () => {
    const r = registry.run({ calc: "nec.size_circuit", inputs: FEEDER, state: "VA", projectAdoption: { codeName: "DC Electrical Code", edition: "2023 NEC", status: "unconfirmed" } });
    if (!r.ok) throw new Error(r.reason);
    expect(r.run.code?.edition).toBe("2023");
    expect(r.run.steps[0]?.detail).toBe("The project's Code Study lists DC Electrical Code 2023 NEC (not yet confirmed)");
  });

  it("a project under an edition the pack doesn't cover is refused, not silently run under another", () => {
    const r = registry.run({ calc: "nec.size_circuit", inputs: FEEDER, projectAdoption: { codeName: "NEC", edition: "2017", status: "confirmed" } });
    expect(!r.ok && r.reason).toMatch(/^This project's electrical code is NEC 2017 \(NEC 2017\); the NEC pack covers 2020 and 2023/);
  });

  it("uses the adopted edition for a state on file, and says where that came from", () => {
    const r = registry.run({ calc: "nec.size_circuit", inputs: FEEDER, state: "va" });
    if (!r.ok) throw new Error(r.reason);
    expect(r.run.code).toEqual({ family: "nec", edition: "2020", packVersion: expect.any(String) });
    expect(r.run.steps[0]?.detail).toBe("Virginia adopted NEC 2020 (NEC as amended by Virginia)");
    expect(r.run.citations[0]?.text).toMatch(/^Virginia Electrical Code: NEC 2020, effective 2024-01-18 \(PermitZIP Code Map jurisdiction-codes\.json/);
  });

  it("an explicit edition wins over the state; an unknown state is refused", () => {
    const r = registry.run({ calc: "nec.size_circuit", inputs: FEEDER, state: "VA", necEdition: "2023" });
    expect(r.ok && r.run.code?.edition).toBe("2023");
    const unknown = registry.run({ calc: "nec.size_circuit", inputs: FEEDER, state: "TX" });
    expect(unknown.ok).toBe(false);
    expect(!unknown.ok && unknown.reason).toMatch(/^No NEC adoption is on file for TX \(on file: VA, MD, DC\)/);
  });

  it("method-based calcs need no edition", () => {
    expect(registry.run({ calc: "mech.duct_friction", inputs: { cfm: 400, diameter_in: 10 } }).ok).toBe(true);
  });
});

describe("inputs", () => {
  it("sizes ordinary FMC by fill only in the supported edition", () => {
    const inputs = { conduit: "fmc", conductors: [{ size: "10", count: 6 }] };
    const result = registry.run({ calc: "nec.conduit_fill", necEdition: "2023", inputs });
    if (!result.ok) throw new Error(result.reason);
    expect(result.run.values).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "area_in2", value: 0.1266 }),
      expect.objectContaining({ key: "conduit", value: "1/2 in FMC" }),
    ]));
    expect(registry.run({ calc: "nec.conduit_fill", necEdition: "2020", inputs })).toMatchObject({
      ok: true, run: { issues: [expect.objectContaining({ severity: "error", message: expect.stringContaining("2020") })] },
    });
    expect(registry.run({ calc: "nec.size_circuit", necEdition: "2023", inputs: { ...FEEDER, conduit: "fmc" } }).ok).toBe(false);
  });

  it("names the bad field in words", () => {
    const r = registry.run({ calc: "nec.voltage_drop", inputs: { size: "13", system: "1ph_2w", voltage_v: 277, load_a: 16, length_ft: 300 }, necEdition: "2023" });
    expect(!r.ok && r.reason).toMatch(/^The inputs for Voltage drop \(NEC Chapter 9 Table 9\) aren't valid: size: "13" isn't a conductor size/);
  });

  it("an unknown calc lists what exists", () => {
    const r = registry.run({ calc: "nec.arc_flash", inputs: {} });
    expect(!r.ok && r.reason).toMatch(/^No calc "nec\.arc_flash"\. Available: civil\.aashto_pavement_design, civil\.bioretention_basin, civil\.culvert_hydraulics, civil\.deep_foundation_pile, civil\.design_storm, civil\.detention_routing, civil\.earthwork_balance, civil\.esc_quantities, civil\.fire_flow, civil\.gravity_sewer, civil\.hec22_hgl, civil\.inlet_capacity, civil\.landscape_compliance, civil\.manning_full_capacity, civil\.pressure_hydraulics, civil\.rational_runoff, civil\.roadway_sight_distance, civil\.sanitary_hydraulics, civil\.sanitary_lift_station, civil\.sheet_pile_wall, civil\.site_statistics, civil\.slope_stability, civil\.soil_consolidation, civil\.surface_cut_fill, civil\.swept_path, civil\.time_of_concentration, civil\.utility_demand, civil\.weir_orifice_spillway, electrical\.arc_flash_ieee1584/);
    const ids = registry.list().map((calc) => calc.id);
    expect(!r.ok && r.reason).toBe(`No calc "nec.arc_flash". Available: ${ids.join(", ")}.`);
  });

  it("model calcs refuse without a model", () => {
    const r = registry.run({ calc: "mech.duct_system_pressure", inputs: { system_id: "s" } });
    expect(!r.ok && r.reason).toBe("Duct system static pressure (fan ESP) reads a model; give the model to run it against.");
  });
});

describe("determinism and versioning", () => {
  it("the same request gives the same bytes and runKey; inputs in a different key order are the same request", () => {
    const a = registry.run({ calc: "nec.size_circuit", inputs: FEEDER, necEdition: "2020" });
    const b = registry.run({ calc: "nec.size_circuit", inputs: Object.fromEntries(Object.entries(FEEDER).reverse()), necEdition: "2020" });
    if (!a.ok || !b.ok) throw new Error("run failed");
    expect(canonicalJson(b.run)).toBe(canonicalJson(a.run));
    expect(a.run.runKey).toMatch(/^[0-9a-f]{16}$/);
  });

  it("the runKey changes with the inputs, the edition, or the design criteria", () => {
    const key = (o: Parameters<typeof registry.run>[0]) => {
      const r = registry.run(o);
      if (!r.ok) throw new Error(r.reason);
      return r.run.runKey;
    };
    const base = key({ calc: "nec.size_circuit", inputs: FEEDER, necEdition: "2020" });
    expect(key({ calc: "nec.size_circuit", inputs: { ...FEEDER, length_ft: 251 }, necEdition: "2020" })).not.toBe(base);
    expect(key({ calc: "nec.size_circuit", inputs: FEEDER, necEdition: "2023" })).not.toBe(base);
    const strict = { id: "p", version: "1", title: "Project", electrical: { branchVoltageDropPct: 2, feederVoltageDropPct: 2, combinedVoltageDropPct: 4, powerFactor: 0.9, ambientC: 30 } };
    expect(key({ calc: "nec.size_circuit", inputs: FEEDER, necEdition: "2020", criteria: strict })).not.toBe(base);
  });

  it("fingerprint is stable across key order", () => {
    expect(fingerprint({ a: 1, b: [1, { c: 2, d: 3 }] })).toBe(fingerprint({ b: [1, { d: 3, c: 2 }], a: 1 }));
  });
});

describe("the catalogue", () => {
  const list = registry.list();

  it("lists all first-party calcs with a version, a JSON schema and an example", () => {
    expect(list.map((c) => c.id)).toEqual([
      "civil.aashto_pavement_design",
      "civil.bioretention_basin",
      "civil.culvert_hydraulics",
      "civil.deep_foundation_pile",
      "civil.design_storm",
      "civil.detention_routing",
      "civil.earthwork_balance",
      "civil.esc_quantities",
      "civil.fire_flow",
      "civil.gravity_sewer",
      "civil.hec22_hgl",
      "civil.inlet_capacity",
      "civil.landscape_compliance",
      "civil.manning_full_capacity",
      "civil.pressure_hydraulics",
      "civil.rational_runoff",
      "civil.roadway_sight_distance",
      "civil.sanitary_hydraulics",
      "civil.sanitary_lift_station",
      "civil.sheet_pile_wall",
      "civil.site_statistics",
      "civil.slope_stability",
      "civil.soil_consolidation",
      "civil.surface_cut_fill",
      "civil.swept_path",
      "civil.time_of_concentration",
      "civil.utility_demand",
      "civil.weir_orifice_spillway",
      "electrical.arc_flash_ieee1584",
      "electrical.battery_ups_ieee485",
      "electrical.cable_tray_nec392",
      "electrical.evse_ems_nec625",
      "electrical.generator_sizing",
      "electrical.ground_grid_ieee80",
      "electrical.harmonic_distortion_ieee519",
      "electrical.lightning_nfpa780",
      "electrical.lpd_compliance",
      "electrical.motor_starting_vd",
      "electrical.nac_voltage_drop",
      "electrical.photometrics_egress",
      "electrical.photometrics_normal",
      "electrical.photometrics_site",
      "electrical.power_factor_capacitor",
      "electrical.selective_coordination",
      "electrical.solar_pv_nec690",
      "electrical.transformer_sizing",
      "mech.ashrae15_refrigerant_rcl",
      "mech.ashrae621_vrp",
      "mech.ashrae901_fan_power",
      "mech.boiler_sizing",
      "mech.building_envelope_summary",
      "mech.chilled_beam_sizing",
      "mech.chiller_plant",
      "mech.cleanroom_iso14644",
      "mech.condensation_risk",
      "mech.cooling_tower_sizing",
      "mech.data_center_cooling",
      "mech.dryer_exhaust_length",
      "mech.duct_acoustics",
      "mech.duct_friction",
      "mech.duct_system_pressure",
      "mech.dwelling_ventilation",
      "mech.energy_code_check",
      "mech.erv_psychrometric_sizing",
      "mech.fabric_duct_airflow",
      "mech.fabric_duct_outlets",
      "mech.heat_pump_electrical",
      "mech.hydronic_glycol_derating",
      "mech.hydronic_pump_head",
      "mech.indoor_air_quality",
      "mech.kitchen_hood_exhaust",
      "mech.lab_fume_hood_exhaust",
      "mech.load_calculation_report",
      "mech.makeup_air_heat",
      "mech.plate_heat_exchanger",
      "mech.pressurization",
      "mech.psychrometric_coil",
      "mech.psychrometric_erv",
      "mech.psychrometric_mix",
      "mech.psychrometric_state",
      "mech.room_crosstalk",
      "mech.space_heating_load",
      "mech.stairwell_pressurization_nfpa92",
      "mech.steam_pipe_sizing",
      "mech.thermal_design_day_loads",
      "mech.unit_selection",
      "mech.ventilation_multi_zone",
      "mech.ventilation_outdoor_air",
      "nec.box_fill",
      "nec.conductor_ampacity",
      "nec.conduit_fill",
      "nec.demand_load",
      "nec.egc",
      "nec.motor_circuit",
      "nec.service_size",
      "nec.size_circuit",
      "nec.voltage_drop",
      "nec.wireway_fill",
      "plumbing.acid_neutralization",
      "plumbing.booster_pump_sizing",
      "plumbing.building_sewer",
      "plumbing.compressed_air_receiver",
      "plumbing.dhw_recirculation_loop",
      "plumbing.expansion_tank_sizing",
      "plumbing.fire_hydraulics",
      "plumbing.fire_pump_nfpa20",
      "plumbing.gas_system",
      "plumbing.grease_interceptor",
      "plumbing.hunter_demand",
      "plumbing.medgas_pipe_sizing",
      "plumbing.oil_interceptor",
      "plumbing.outfall_audit",
      "plumbing.pipe_system",
      "plumbing.pressure_report",
      "plumbing.prv_water_hammer",
      "plumbing.rainwater_harvesting",
      "plumbing.service_demand",
      "plumbing.sewage_pump",
      "plumbing.size_drain",
      "plumbing.size_gas",
      "plumbing.size_system",
      "plumbing.size_water",
      "plumbing.sump_ejector_pump",
      "plumbing.water_friction",
      "plumbing.water_heater",
      "plumbing.water_heater_sizing",
      "plumbing.water_meter",
      // Round 14: Structural is first-party.
      "struct.arm_stress",
      // ASCE 7-22 equivalent lateral force base shear, story drift/P-Delta, vertical distribution & wind MWFRS (#76, #2318).
      "struct.asce7_seismic_base_shear",
      "struct.asce7_seismic_drift",
      "struct.asce7_seismic_vertical_distribution",
      "struct.asce7_wind_mwfrs_directional",
      "struct.cfs_bearing",
      "struct.cfs_bracing",
      "struct.cfs_built_up_column",
      "struct.cfs_connector",
      "struct.cfs_header",
      "struct.cfs_member",
      "struct.cfs_prescriptive",
      "struct.cfs_section",
      "struct.cfs_select",
      "struct.cfs_shear_wall",
      "struct.cfs_spans",
      "struct.cfs_strap_wall",
      "struct.cfs_track",
      "struct.cfs_uplift",
      "struct.diaphragm_shear",
      // Geotechnical bearing capacity and settlement (#2318).
      "struct.geo_bearing_capacity_general",
      "struct.geo_consolidation_settlement",
      "struct.geo_immediate_settlement",
      "struct.gravity_load_path",
      "struct.masonry_anchor",
      "struct.masonry_footing_dowels",
      "struct.masonry_junction",
      "struct.masonry_lintel",
      "struct.masonry_lintel_allowable",
      "struct.masonry_plain_wall",
      "struct.masonry_shear_wall",
      "struct.masonry_shear_wall_allowable",
      "struct.masonry_wall",
      "struct.masonry_wall_allowable",
      "struct.nds_timber_column",
      "struct.pad_footing_assembly",
      "struct.prestressed_member",
      "struct.rafter_ties",
      "struct.rc_beam",
      "struct.rc_beam_torsion",
      "struct.rc_column",
      // Modeled shear wall check fed from modeled walls (#2318).
      "struct.shear_wall_from_model",
      "struct.shear_wall_unit_shear",
      "struct.simple_beam",
      "struct.spread_footing",
      "struct.w_beam_design",
      "struct.w_beam_strength",
      "struct.w_beam_strength_model",
      "struct.wall_footing",
      "struct.wood_anchorage",
      "struct.wood_beam",
      // Studs, posts and packs with bending.
      "struct.wood_beam_column",
      // Bearing and dowel-type connections.
      "struct.wood_bearing",
      "struct.wood_connected_member",
      "struct.wood_connection",
      "struct.wood_cut_section",
      "struct.wood_fastener_group",
      // Wood floor members, from the floor framing.
      "struct.wood_floor_member",
      // Wood header selection and stud compression, from the project's NDS Code of Record.
      "struct.wood_header_design",
      // Continuous and overhanging members.
      "struct.wood_member",
      // A tie, plate or chord spliced in tension, or a joint in one ply of a built-up beam.
      "struct.wood_member_splice",
      // Sawn wood roof members, from the roof framing.
      "struct.wood_roof_member",
      "struct.wood_sloped_member",
      "struct.wood_stud",
      "struct.wood_truss_analysis",
      "struct.wood_truss_fabrication",
    ]);
    for (const c of list) {
      // The version is fingerprinted into every runKey. The simple-beam
      // catalogue path now cross-checks the two reviewed unit blocks.
      if (c.id === "struct.simple_beam") expect(c.version).toBe("2.3.0");
      else expect(c.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(c.inputSchema).toEqual(expect.objectContaining({ type: "object" }));
    }
  });

  it("simple beam rekeys results when verification starts cross-checking both unit blocks", () => {
    const info = registry.get("struct.simple_beam")?.info;
    const r = registry.run({ calc: "struct.simple_beam", inputs: info?.example });
    if (!r.ok) throw new Error(r.reason);
    const key = (version: string) => fingerprint({ calc: "struct.simple_beam", version, code: null, criteria: [r.run.criteria.id, r.run.criteria.version, PERMITZIP_DESIGN_CRITERIA.electrical], inputs: r.run.inputs, model: null });
    expect(r.run.calc.version).toBe("2.3.0");
    expect(r.run.runKey).toBe(key("2.3.0"));
    expect(r.run.runKey).not.toBe(key("2.2.0"));
    expect(r.run.runKey).not.toBe(key("2.1.0"));
    expect(r.run.runKey).not.toBe(key("2.0.0"));
    expect(r.run.runKey).not.toBe(key("1"));
  });

  it.each(list.filter((c) => !c.needsModel).map((c) => [c.id] as const))("%s: its own example runs, with no errors, and every value cites its basis", (id) => {
    const r = registry.run({ calc: id, inputs: registry.get(id)?.info.example, necEdition: "2023", state: "VA" });
    if (!r.ok) throw new Error(r.reason);
    expect(r.run.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(r.run.values.length).toBeGreaterThan(0);
    for (const v of r.run.values) expect([v.key, v.cite.length > 0]).toEqual([v.key, true]);
  });
});
