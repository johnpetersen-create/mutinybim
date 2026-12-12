/**
 * @jest-environment node
 *
 * bim_schedule_edit_cells reads a bare number in the unit bim_schedule_read
 * shows for that column (#659 review), whether the agent sends it as a JSON
 * number or as text: a column the schedule shows in feet reads "10" as 10 ft
 * on a metric model, and a nameplate airflow stored in cfm but shown in L/s on
 * a metric model reads 100 as 100 L/s. A unit the agent types still wins. The
 * columns come from a real schedule session, so they carry the field's own
 * unit as the engine sets it.
 */
import { commandSchema, executeCommand, fieldProviderRegistry, type ModelState, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { openSchedule, type RowSetColumn } from "@permitzip/bim-kernel/schedules";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { starterModel } from "@permitzip/bim-mcp/local";
import { cellInput } from "../src/library/schedules";

const FT_M = 0.3048;
const LPS_M3S = 0.001;
const CFM_M3S = 0.0004719474432;

function withUnits(unitSystem: "imperial" | "metric"): ModelState {
  const m = starterModel(`cell-input-${unitSystem}`);
  if (unitSystem === "imperial") return m;
  const r = executeCommand(m, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

const base = { filters: [], sort: [], groups: [], grandTotals: false, itemize: true, presentation: { kind: "list" as const }, display: { textSizeMm: 2.5, emptyText: "NONE" } };

const ductsInFeet: ScheduleDefinitionV2 = {
  ...base,
  name: "Duct lengths in feet",
  source: { kind: "classes", classes: ["mep.duct"], includeSubclasses: true },
  columns: [{ id: "length", kind: "field", path: "length", unit: "ft" }],
};

const airflow: ScheduleDefinitionV2 = {
  ...base,
  name: "Equipment airflow",
  source: { kind: "classes", classes: ["mep.equipment"], includeSubclasses: true },
  columns: [{ id: "cfm", kind: "field", path: "own.cfm" }],
};

function columnOf(model: ModelState, def: ScheduleDefinitionV2, id: string): RowSetColumn {
  const column = openSchedule(model, def, { viewId: "v", revision: model.revision, registry: fieldProviderRegistry() }).rows().columns.find((c) => c.id === id);
  if (!column) throw new Error(`no column ${id}`);
  return column;
}

function si(model: ModelState, def: ScheduleDefinitionV2, id: string, value: string | number): number {
  const r = cellInput(columnOf(model, def, id), def, value, model.settings?.unitSystem === "metric" ? "metric" : "imperial");
  if (!r.ok) throw new Error(r.reason);
  return r.value as number;
}

describe("schedule cell edits read a bare number in the column's shown unit", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("a column shown in feet reads 10 as 10 ft on a metric model, as text or as a number", () => {
    const metric = withUnits("metric");
    expect(si(metric, ductsInFeet, "length", "10")).toBeCloseTo(10 * FT_M, 9);
    expect(si(metric, ductsInFeet, "length", 10)).toBeCloseTo(10 * FT_M, 9);
  });

  it("an airflow field stored in cfm but shown in L/s on a metric model reads 100 as 100 L/s", () => {
    const metric = withUnits("metric");
    expect(columnOf(metric, airflow, "cfm").unit).toBe("cfm");
    expect(si(metric, airflow, "cfm", 100)).toBeCloseTo(100 * LPS_M3S, 9);
    expect(si(metric, airflow, "cfm", "100")).toBeCloseTo(100 * LPS_M3S, 9);
  });

  it("a unit the agent types still wins", () => {
    const metric = withUnits("metric");
    expect(si(metric, ductsInFeet, "length", "3048 mm")).toBeCloseTo(10 * FT_M, 9);
    expect(si(metric, airflow, "cfm", "100 cfm")).toBeCloseTo(100 * CFM_M3S, 9);
  });

  it("an imperial model reads the same as before: feet, and cfm", () => {
    const imperial = withUnits("imperial");
    expect(si(imperial, ductsInFeet, "length", "10")).toBeCloseTo(10 * FT_M, 9);
    expect(si(imperial, ductsInFeet, "length", 10)).toBeCloseTo(10 * FT_M, 9);
    expect(si(imperial, airflow, "cfm", 100)).toBeCloseTo(100 * CFM_M3S, 9);
    expect(si(imperial, airflow, "cfm", "100")).toBeCloseTo(100 * CFM_M3S, 9);
  });
})
