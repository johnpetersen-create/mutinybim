/**
 * @jest-environment node
 *
 * The Mechanical add-on (round 6, lane M) carries everything the kernel,
 * `bim-calc`, `bim-lint` and `bim-first-party` used to hold for this trade,
 * as rows of the contract's points, and passes the add-on conformance suite.
 * Before the move the package was an empty `export {}`: every count below was
 * zero and there was no `MECHANICAL_PACK` to check.
 */
import { THERMAL_POINTS } from "@permitzip/bim-pack-thermal";
import {
  AGENT_TOOL_POINT,
  BLOCK_TABLE_POINT,
  CALC_POINT,
  CALC_SHEET_POINT,
  COMMAND_POINT,
  FIELD_PROVIDER_POINT,
  LINT_RULE_POINT,
  METRIC_READ_POINT,
  NETWORK_ADAPTER_POINT,
  OCCUPANT_DENSITY_SOURCE_POINT,
  OUTDOOR_AIR_READER_POINT,
  PACK_READ_POINT,
  PRESSURE_TARGET_POINT,
  PROVISION_SET_POINT,
  TAG_STYLE_PRESET_POINT,
  runPackConformance,
  type ExtensionPoint,
} from "@permitzip/bim-pack";
import { CLEARANCE_PURPOSE_POINT, DEFAULT_SETTINGS, DIAGRAM_GRAPH_POINT, DIAGRAM_LAYOUT_POINT, type ModelState } from "@permitzip/bim-kernel";
import { MECHANICAL_MANIFEST } from "@permitzip/bim-kernel/packs";
import { MECHANICAL_ADDON } from "@permitzip/bim-first-party";
import { MECHANICAL_PACK } from "../src";
import { MECHANICAL_PACK_READS } from "../src/agent-tools";

function count<T>(point: ExtensionPoint<T>): number {
  return MECHANICAL_PACK.contributions.filter((c) => c.pointId === point.id).reduce((n, c) => n + c.items.length, 0);
}

describe("the Mechanical add-on", () => {
  it("is the kernel's Mechanical manifest, and the one the first-party list installs", () => {
    expect(MECHANICAL_PACK.manifest).toEqual(MECHANICAL_MANIFEST);
    expect(MECHANICAL_ADDON).toBe(MECHANICAL_PACK);
  });

  it("contributes the trade's network adapter, fields, tag presets, commands, tables, outdoor-air engine, pressure targets, calcs and lint rules", () => {
    expect(count(NETWORK_ADAPTER_POINT)).toBe(1);
    // The third: what a control point's row reads from its device and control link. The fourth: what a sequence step's text reads.
    // The fifth: a duct's nearest clearance reading, a range for a round section (#2316).
    expect(count(FIELD_PROVIDER_POINT)).toBe(5);
    expect(count(TAG_STYLE_PRESET_POINT)).toBe(5);
    // Round 9 A9: `set_terminal_cfm` came with the terminal kind (its stored name unchanged). Round 11 K11: the three
    // round-1 commands' cases for its kinds (`claims`), which are never parsed under their own type.
    // Building Automation's own, `mechanical.create_control_points`, the sequence's steps and field tests, and measured energy series records.
    expect(count(COMMAND_POINT)).toBe(11);
    expect(count(BLOCK_TABLE_POINT)).toBe(7);
    expect(count(OUTDOOR_AIR_READER_POINT)).toBe(1);
    expect(count(PRESSURE_TARGET_POINT)).toBe(1);
    expect(count(OCCUPANT_DENSITY_SOURCE_POINT)).toBe(1);
    expect(count(CALC_POINT)).toBeGreaterThanOrEqual(4);
    const calcs = MECHANICAL_PACK.contributions.filter((c) => c.pointId === CALC_POINT.id).flatMap((c) => c.items);
    const calcIds = calcs.map((item) => (typeof item === "object" && item !== null && "info" in item ? (item.info as { id?: string }).id : null));
    const calcSheets = MECHANICAL_PACK.contributions.filter((c) => c.pointId === CALC_SHEET_POINT.id).flatMap((c) => c.items);
    const calcSheetIds = calcSheets.map((item) => (typeof item === "object" && item !== null && "id" in item ? (item as { id?: string }).id : null));
    expect(calcIds).toContain("mech.ashrae621_vrp");
    expect(calcSheetIds).toContain("mech.ashrae621_vrp");
    expect(calcSheets).toContainEqual(expect.objectContaining({ id: "mech.hydronic_pump_head", discipline: "mechanical" }));
    expect(calcIds).toContain("mech.ashrae901_fan_power");
    expect(calcSheetIds).toContain("mech.ashrae901_fan_power");
    expect(calcs).toContainEqual(expect.objectContaining({ info: expect.objectContaining({ id: "mech.steam_pipe_sizing", version: "1.0.0" }) }));
    expect(calcSheets).toContainEqual(expect.objectContaining({ id: "mech.steam_pipe_sizing", discipline: "mechanical" }));
    expect(calcSheets).toContainEqual(expect.objectContaining({ id: "mech.chiller_plant", discipline: "mechanical" }));
    expect(calcs).toContainEqual(expect.objectContaining({ info: expect.objectContaining({ id: "mech.boiler_sizing", version: "1.0.0" }) }));
    expect(calcSheets).toContainEqual(expect.objectContaining({ id: "mech.boiler_sizing", discipline: "mechanical" }));
    expect(calcIds).toContain("mech.erv_psychrometric_sizing");
    expect(calcSheetIds).toContain("mech.erv_psychrometric_sizing");
    // Round 14 M14: the rated-crossing and ceiling-clearance route checks join the four balance rules.
    // #1247: the opposed-takeoff advice on a level duct.
    const lint = MECHANICAL_PACK.contributions.filter((c) => c.pointId === LINT_RULE_POINT.id).flatMap((c) => c.items);
    // Five control point checks: no device, no controller, a terminal used twice, a missing interlock source, a device with no point.
    // Six more: a network object used twice, and the sequence's missing references, missing values, alarms with no value, exhaust over outdoor air and humidity setpoint. One more: an economizer limit the energy model does not share.
    // One energy-code rule identifies missing equipment options.
    // One occupancy rule: fewer people than the table with no approval recorded.
    // One clearance rule: equipment that declares no zone for its outdoor or condenser air.
    // One service rule: a unit with nowhere to stand and work on it.
    // A damper frame with no duct connection cannot protect the crossing.
    expect(lint).toHaveLength(25);
    expect(lint).toContainEqual(expect.objectContaining({ id: "duct-damper-placeholder", version: 1, severity: "warning" }));
    expect(lint).toContainEqual(expect.objectContaining({ id: "duct-tap-overhang", version: 1, severity: "error" }));
    expect(lint).toContainEqual(expect.objectContaining({ id: "energy-code-option-missing", version: 1, severity: "warning" }));
    expect(lint).toContainEqual(expect.objectContaining({ id: "equipment-service-space", version: 1, severity: "warning" }));
    // Every diagram needs both a graph reader and a printable layout.
    // Comparing names also catches duplicate registrations masking a missing capability.
    const diagrams = [
      "air_schematic", "hydronic_schematic", "hvac_system_schematic",
      "mechanical.rtu_energy", "mechanical.rtu_flow", "mechanical.rtu_modes", "mechanical.rtu_objects", "mechanical.rtu_tests",
      "mechanical.unit_operation", "mechanical.capacity_table", "mechanical.duct_cut_list", "mechanical.equipment_views",
    ].sort();
    for (const point of [DIAGRAM_GRAPH_POINT, DIAGRAM_LAYOUT_POINT]) {
      const rows = MECHANICAL_PACK.contributions.filter((c) => c.pointId === point.id).flatMap((c) => c.items);
      const kinds = rows.map(row => typeof row === "object" && row !== null && "kind" in row ? row.kind : null);
      expect(kinds.sort()).toEqual(diagrams);
      const method = point.id === DIAGRAM_GRAPH_POINT.id ? "build" : "layoutGraph";
      expect(rows).toContainEqual(expect.objectContaining({ kind: "mechanical.equipment_views", [method]: expect.any(Function) }));
    }
    // Declared by lane T: none yet (the duct and airflow tools are generic host tools).
    expect(count(AGENT_TOOL_POINT)).toBe(0);
    // Performance metrics package reads (#2298): design value, embodied carbon, and measured energy.
    const metricReads = MECHANICAL_PACK.contributions.filter((c) => c.pointId === METRIC_READ_POINT.id).flatMap((c) => c.items);
    expect(metricReads.map((r) => (typeof r === "object" && r !== null && "id" in r ? r.id : null))).toEqual([
      "mech.design_value",
      "carbon.embodied",
      "mech.measured_energy",
    ]);
    // Mechanical airflow clearance purpose (`mechanical.airflow`).
    expect(count(CLEARANCE_PURPOSE_POINT)).toBe(1);
    const reads = MECHANICAL_PACK.contributions.filter((c) => c.pointId === PACK_READ_POINT.id).flatMap((c) => c.items);
    expect(reads.map((row) => (typeof row === "object" && row !== null && "id" in row ? row.id : null))).toEqual([
      "mechanical.room-mesh",
      "run_performance",
      "mechanical.duct_size",
      "mechanical.thermal_design_day_basis",
      "mechanical.library_use_loads",
      "mechanical.outdoor_air_delivery",
      "mechanical.control_points",
      "mechanical.control_starter_points",
      "mechanical.control_points_list",
      "mechanical.sequence",
      "mechanical.sequence_starter",
      "mechanical.energy_code",
      "mechanical.duct_blanks",
      "mechanical.room-terminals",
      "mechanical.diffuser-jets",
      "mechanical.rtu_controls", "mechanical.rtu_simulation", "mechanical.rtu_drawings",
    ]);
  });

  it("refuses room load assumptions from a partial model even if the slice includes all spaces", () => {
    const read = MECHANICAL_PACK_READS.find((r) => r.id === "mechanical.library_use_loads");
    const model: ModelState = { modelId: "empty", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    expect(read?.run(model, {}, { complete: false, holdsAll: (kind) => kind === "space" })).toEqual({ refused: expect.stringContaining("reads.all") });
    expect(read?.run(model, {}, { complete: true, holdsAll: () => true })).toEqual([]);
  });

  it("keeps the frozen stored names: command types and block table kinds", () => {
    const rows = MECHANICAL_PACK.contributions.filter((c) => c.pointId === COMMAND_POINT.id).flatMap((c) => c.items);
    const typeOf = (r: unknown) => (typeof r === "object" && r !== null && "type" in r ? r.type : null);
    const claimOf = (r: unknown) => (typeof r === "object" && r !== null && "claims" in r ? r.claims : undefined);
    expect(rows.filter((r) => claimOf(r) === undefined).map(typeOf)).toEqual(["set_run_insulation", "set_pipe_insulation", "mechanical.configure_rtu", "set_terminal_cfm", "mechanical.create_control_points", "mechanical.create_sequence_steps", "mechanical.record_sequence_test", "mechanical.save_measured_energy"]);
    // The kernel's stored command names stay the kernel's; the add-on claims their cases for its kinds.
    expect(rows.flatMap((r) => (claimOf(r) === undefined ? [] : [claimOf(r)]))).toEqual([
      { command: "slide_branch", kinds: ["tap"] },
      { command: "resize_run", kinds: ["duct_segment"] },
      { command: "move_equipment", kinds: ["equipment"] },
    ]);
    const tables = MECHANICAL_PACK.contributions.filter((c) => c.pointId === BLOCK_TABLE_POINT.id).flatMap((c) => c.items);
    expect(tables.map((t) => (typeof t === "object" && t !== null && "kind" in t ? t.kind : null))).toEqual([
      "ventilation",
      "pressurization",
      "mech.thermal_loads_table",
      "mech.psychrometric_coil_table",
      "mech.building_envelope_table",
      "mech.load_assumptions_table",
      "mech.load_report_table",
    ]);
  });

  it("supplies one energy code as data", () => {
    expect(MECHANICAL_PACK.contributions.filter((c) => c.pointId === PROVISION_SET_POINT.id).flatMap((c) => c.items)).toEqual([expect.objectContaining({ vocabulary: "mechanical.cooling_unit", set: expect.objectContaining({ id: "iecc_2021" }) })]);
  });

  it("passes the add-on conformance suite", () => {
    const r = runPackConformance(MECHANICAL_PACK, { points: THERMAL_POINTS });
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
  });
});
