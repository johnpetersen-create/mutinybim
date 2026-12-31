/**
 * @jest-environment node
 *
 * #2285, third step: busway and other runs bought by length in the bill of
 * materials. A run's product is stored on its system; the bill gives one row
 * per system with the centreline length of its segments by size, "Generic,
 * not selected" for a system with no manufacturer, and LONG LEAD only from a
 * lead time stored with its source. The live schedule prints the same rows.
 */
import {
  ALLOWANCE_NOT_SELECTED,
  DEFAULT_SETTINGS,
  type Revision,
  billOfMaterials,
  GENERIC_NOT_SELECTED,
  LEAD_TIME_SOURCE_PARAM,
  LEAD_TIME_WEEKS_PARAM,
  runBillOfMaterialsScheduleDefinition,
  runProductValues,
  type BimElement,
} from "../src";
import { openScheduleWithFallback } from "../src/schedules/engine";

const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;
// Whole inches, so the size labels read 8"x5" and 18"x4".
const BUSWAY = { shape: "rect", width: 203.2, height: 127 };
const TRAY = { shape: "rect", width: 457.2, height: 101.6 };
const seg = (id: string, systemId: string, size: unknown, x0: number, x1: number, extra: Record<string, unknown> = {}) =>
  el({ id, kind: "run_segment", domain: "profile", systemId, levelId: "L1", start: { x: x0, y: 0, z: 3000 }, end: { x: x1, y: 0, z: 3000 }, size, links: {}, branches: [], flow: 0, ...extra });

function model(busValues: Record<string, unknown> = {}): Record<string, BimElement> {
  const els: BimElement[] = [
    el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
    el({ id: "sys-bus-a", kind: "mep_system", name: "Busway A", systemKind: "electrical.busway_path", domain: "profile", values: busValues }),
    el({ id: "sys-tray", kind: "mep_system", name: "Data tray", systemKind: "electrical.data_tray", domain: "profile" }),
    seg("bus-1", "sys-bus-a", BUSWAY, 0, 10_000),
    seg("bus-2", "sys-bus-a", BUSWAY, 10_000, 14_500),
    // Same system, another size: listed by size within the row.
    seg("bus-3", "sys-bus-a", { shape: "rect", width: 254, height: 127 }, 0, 2_000),
    seg("tray-1", "sys-tray", TRAY, 0, 6_000),
    el({
      id: "sub-bus",
      kind: "submittal",
      submittal: { title: "Busway product data", offeredFor: { elementIds: ["bus-2"] }, revision: "0", review: { state: "approved_as_noted" }, items: [] },
    }),
  ];
  return Object.fromEntries(els.map((e) => [e.id, e]));
}

const BUS_PRODUCT = { ...runProductValues({ manufacturer: "Example Busway Co", model: "XB-4000", cutSheet: "cut-sheet:example-xb-4000", leadTime: { weeks: 30, source: "Synthetic quote Q-300", basis: "selected" } }) };

describe("runs in the bill of materials (#2285)", () => {
  it("lists runs only when asked, one row per system with its centreline length by size", () => {
    expect(billOfMaterials(model()).runs).toEqual([]);
    const bill = billOfMaterials(model(), { runs: {} });
    expect(bill.runs.map((r) => [r.systemId, r.label, r.quantity, r.measure.key, r.measure.unit, r.segmentIds])).toEqual([
      ["sys-bus-a", "Busway A", 16.5, "qto.length", "m", ["bus-1", "bus-2", "bus-3"]],
      ["sys-tray", "Data tray", 6, "qto.length", "m", ["tray-1"]],
    ]);
    expect(bill.runs[0]!.sizes).toEqual([
      { size: '8"x5"', quantity: 14.5, segmentIds: ["bus-1", "bus-2"] },
      { size: '10"x5"', quantity: 2, segmentIds: ["bus-3"] },
    ]);
    expect(bill.runs[0]!.submittals).toEqual([{ id: "sub-bus", title: "Busway product data", revision: "0", state: "approved_as_noted" }]);
  });

  it("reads the product stored on the system, and says generic, not selected, never blank", () => {
    const bill = billOfMaterials(model(BUS_PRODUCT), { runs: {}, longLeadOverWeeks: 12 });
    const bus = bill.runs.find((r) => r.segmentIds.includes("bus-1"))!;
    expect(bus).toMatchObject({
      selected: true,
      manufacturer: "Example Busway Co",
      model: "XB-4000",
      product: "Example Busway Co XB-4000",
      cutSheet: "cut-sheet:example-xb-4000",
      leadTime: { weeks: 30, source: "Synthetic quote Q-300", basis: { maturity: "selected", label: "Selected" } },
      longLead: true,
    });
    const tray = bill.runs.find((r) => r.systemId === "sys-tray")!;
    expect(tray).toMatchObject({ selected: false, product: GENERIC_NOT_SELECTED, cutSheet: null, leadTime: null, longLead: false });
    // Over the stored weeks, or with no threshold: not long-lead.
    expect(billOfMaterials(model(BUS_PRODUCT), { runs: {}, longLeadOverWeeks: 30 }).runs.some((r) => r.longLead)).toBe(false);
    expect(billOfMaterials(model(BUS_PRODUCT), { runs: {} }).runs.some((r) => r.longLead)).toBe(false);
  });

  it("keeps only the system kinds asked for", () => {
    expect(billOfMaterials(model(), { runs: { systemKinds: ["Electrical.Busway_Path"] } }).runs.map((r) => r.systemId)).toEqual(["sys-bus-a"]);
  });

  it("refuses a lead time with no source, and does not use one stored without it", () => {
    expect(() => runProductValues({ leadTime: { weeks: 30, source: " " } })).toThrow(/needs its source/);
    expect(() => runProductValues({ leadTime: { weeks: 30, source: "Quote", basis: "very_sure" } })).toThrow(/isn't a basis rung/);
    expect(() => runProductValues({})).toThrow(/at least one/);
    // Null clears; a field left out is left out.
    expect(runProductValues({ leadTime: null })).toEqual({ [LEAD_TIME_WEEKS_PARAM]: null, [LEAD_TIME_SOURCE_PARAM]: null, lead_time_basis: null });
    expect(runProductValues({ manufacturer: "  Maker " })).toEqual({ manufacturer: "Maker" });
    const bill = billOfMaterials(model({ manufacturer: "Maker", [LEAD_TIME_WEEKS_PARAM]: 40 }), { runs: {}, longLeadOverWeeks: 12 });
    expect(bill.runs.every((r) => r.leadTime === null && !r.longLead)).toBe(true);
    expect(bill.problems).toEqual([{ typeId: "sys-bus-a", message: expect.stringMatching(/^Busway A: .*has no source/) }]);
  });

  it("revisits filtered systems as their first segment arrives and is removed", () => {
    const elements = model();
    const first = elements["tray-1"];
    if (!first || first.kind !== "run_segment") throw new Error("missing fixture run");
    delete elements["tray-1"];
    const def = runBillOfMaterialsScheduleDefinition({});
    const session = openScheduleWithFallback({ elements, connections: [] }, def, { viewId: "v", revision: 1 });
    expect(session.rows().rowKeys).not.toContain("sys-tray");
    const added = { ...elements, "tray-1": first };
    session.apply({ model: { elements: added, connections: [] }, revision: 2, changedIds: ["tray-1"] });
    expect(session.rows().rowKeys).toContain("sys-tray");
    session.apply({ model: { elements, connections: [] }, revision: 3, changedIds: [], removedIds: ["tray-1"] });
    expect(session.rows().rowKeys).not.toContain("sys-tray");
  });

  it("links a submittal offered for the whole system through elementIds", () => {
    const elements = model();
    elements["sub-bus"] = el({ id: "sub-bus", kind: "submittal", submittal: {
      title: "System data", offeredFor: { elementIds: ["sys-bus-a"] }, revision: "0", review: { state: "approved_as_noted" }, items: [],
    } });
    const bill = billOfMaterials(elements, { runs: {} });
    expect(bill.runs.find((r) => r.systemId === "sys-bus-a")?.submittals.map((r) => r.id)).toEqual(["sub-bus"]);
  });

  it("builds a live schedule over the systems that prints the same rows and lengths", () => {
    const elements = model(BUS_PRODUCT);
    // A system with no runs isn't listed.
    elements["sys-empty"] = el({ id: "sys-empty", kind: "mep_system", name: "Spare", systemKind: "electrical.busway_path", domain: "profile" });
    const state = { elements, connections: [], modelId: "bill-runs", revision: 1 as Revision, settings: DEFAULT_SETTINGS };
    const def = runBillOfMaterialsScheduleDefinition({ longLeadOverWeeks: 12 });
    expect(def.columns.map((c) => c.heading)).toEqual(["SYSTEM", "SIZES", "PRODUCT", "MODEL", "CUT SHEET", "LEAD TIME (WK)", "LEAD TIME SOURCE", "LONG LEAD (OVER 12 WK)", "LENGTH"]);
    const grid = openScheduleWithFallback(state, def, { viewId: "v", revision: state.revision }).rows();
    const bill = billOfMaterials(elements, { runs: {}, longLeadOverWeeks: 12 });
    expect(grid.rowCount).toBe(2);
    expect([...grid.rowKeys]).toEqual(bill.runs.map((r) => r.systemId));
    const values = (id: string) => {
      const col = grid.values.get(id);
      return col && "values" in col ? [...(col.values as Iterable<unknown>)] : col;
    };
    expect(values("product")).toEqual(["Example Busway Co", GENERIC_NOT_SELECTED]);
    expect(values("system_run_sizes")).toEqual(['8"x5", 10"x5"', '18"x4"']);
    expect(values("system_cut_sheet")).toEqual(["cut-sheet:example-xb-4000", null]);
    expect(values("long_lead")).toEqual(["LONG LEAD", null]);
    expect(values("system_run_length")).toEqual(bill.runs.map((r) => r.quantity));
    // Only the kinds asked for; an empty list lists nothing.
    const busOnly = runBillOfMaterialsScheduleDefinition({ systemKinds: ["electrical.busway_path"] });
    expect(openScheduleWithFallback(state, busOnly, { viewId: "v2", revision: state.revision }).rows().rowCount).toBe(1);
    expect(openScheduleWithFallback(state, runBillOfMaterialsScheduleDefinition({ systemKinds: [] }), { viewId: "v3", revision: state.revision }).rows().rowCount).toBe(0);
    expect(() => runBillOfMaterialsScheduleDefinition({ longLeadOverWeeks: -1 })).toThrow(/0 or more/);
  });

  it("supports explicit allowance selection state and per-size products within one system", () => {
    const perSizeValues = {
      ...runProductValues({
        size: '8"x5"',
        manufacturer: "Example Busway Co",
        model: "XB-4000",
        cutSheet: "cut-sheet:example-xb-4000",
        leadTime: { weeks: 34, source: "Quote Q-8", basis: "selected" },
      }),
      ...runProductValues({
        size: '10"x5"',
        selectionState: "allowance",
        leadTime: { weeks: 20, source: "Allowance quote AQ-10", basis: "rule_of_thumb" },
      }),
    };
    const elements = model(perSizeValues);
    const bill = billOfMaterials(elements, { runs: {}, longLeadOverWeeks: 12 });
    // Busway A has per-size overrides, so its two nominal sizes stay distinct rows; Data tray has no overrides, so one row.
    expect(bill.runs.map((r) => [r.systemId, r.size, r.label, r.quantity, r.selectionState, r.product, r.leadTime?.weeks ?? null, r.longLead])).toEqual([
      ["sys-bus-a", '10"x5"', 'Busway A (10"x5")', 2, "allowance", ALLOWANCE_NOT_SELECTED, 20, true],
      ["sys-bus-a", '8"x5"', 'Busway A (8"x5")', 14.5, "selected", "Example Busway Co XB-4000", 34, true],
      ["sys-tray", null, "Data tray", 6, "generic", GENERIC_NOT_SELECTED, null, false],
    ]);

    // Live bySize schedule prints each (system, size) row with its own product, allowance, lead time and summed length.
    const state = { elements, connections: [], modelId: "bill-runs-size", revision: 1 as Revision, settings: DEFAULT_SETTINGS };
    const def = runBillOfMaterialsScheduleDefinition({ bySize: true, longLeadOverWeeks: 12 });
    const grid = openScheduleWithFallback(state, def, { viewId: "v-size", revision: state.revision }).rows();
    expect(grid.rowCount).toBe(3);
    const values = (id: string) => {
      const col = grid.values.get(id);
      return col && "values" in col ? [...(col.values as Iterable<unknown>)] : col;
    };
    expect(values("system")).toEqual(["Busway A", "Busway A", "Data tray"]);
    expect(values("size")).toEqual(['8"x5"', '10"x5"', '18"x4"']);
    expect(values("product")).toEqual(["Example Busway Co", ALLOWANCE_NOT_SELECTED, GENERIC_NOT_SELECTED]);
    expect(values("run_lead_weeks")).toEqual([34, 20, Number.NaN]);
    expect(values("long_lead")).toEqual(["LONG LEAD", "LONG LEAD", null]);
    expect(values("run_length")).toEqual([14.5, 2, 6]);

    // Refuses allowance alongside manufacturer or model (both in input and against stored values).
    expect(() => runProductValues({ manufacturer: "Maker", selectionState: "allowance" })).toThrow(/no selected manufacturer/);
    expect(() => runProductValues({ selectionState: "allowance" }, { manufacturer: "Maker" })).toThrow(/no selected manufacturer/);
    // Naming a manufacturer promotes a prior allowance cleanly to selected.
    expect(runProductValues({ manufacturer: "Maker" }, { product_selection_state: "allowance" })).toEqual({
      manufacturer: "Maker",
      product_selection_state: null,
    });
  });
});
