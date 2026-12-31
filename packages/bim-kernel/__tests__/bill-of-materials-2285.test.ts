/**
 * @jest-environment node
 *
 * #2285: a bill of materials by product type. Placed parts group by part
 * type with their count; a type with no manufacturer reads "Generic, not
 * selected"; a lead time is stored only with its source and only a stored
 * one flags a type long-lead; submittals offered for a part or for the type
 * are listed; the live schedule template prints the same rows.
 */
import {
  ALLOWANCE_NOT_SELECTED,
  DEFAULT_SETTINGS,
  type Revision,
  billOfMaterials,
  billOfMaterialsScheduleDefinition,
  GENERIC_NOT_SELECTED,
  LEAD_TIME_SOURCE_PARAM,
  LEAD_TIME_WEEKS_PARAM,
  leadTimeProblem,
  withLeadTime,
  withProductSelection,
  type BimElement,
  type PartTypeDefinition,
} from "../src";
import { openScheduleWithFallback } from "../src/schedules/engine";

const typeOf = (familyName: string, typeName: string, typeValues: PartTypeDefinition["typeValues"] = {}): PartTypeDefinition => ({
  familyName,
  typeName,
  category: "electrical_equipment",
  typeParams: Object.keys(typeValues).map((name) => ({ name, label: name, kind: typeof typeValues[name] === "number" ? "number" : "text" })),
  typeValues,
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 600, 1000] }],
  symbol: [],
  tagFields: [],
  source: { kind: "builtin", libraryVersion: "test" },
});

const typeEl = (id: string, definition: PartTypeDefinition) => ({ id, kind: "part_type", version: 0, authoredRev: {}, definition }) as unknown as BimElement;
const partEl = (id: string, typeId: string, extra: Record<string, unknown> = {}) =>
  ({ id, kind: "part", version: 0, authoredRev: {}, typeId, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: id.toUpperCase(), values: {}, ...extra }) as unknown as BimElement;

const BOARD = typeOf("Switchboard", "800 A", { manufacturer: "Example Electric", model_number: "SB-800", cut_sheet: "cut-sheet:example-sb-800" });
const FAN = typeOf("Exhaust fan", "Generic", { model: "Generic" });

function model(board: PartTypeDefinition = BOARD): Record<string, BimElement> {
  const els: BimElement[] = [
    typeEl("t.board", board),
    typeEl("t.fan", FAN),
    typeEl("t.unused", typeOf("Panel", "Unused")),
    partEl("sb-1", "t.board"),
    partEl("sb-2", "t.board"),
    partEl("ef-1", "t.fan"),
    // A planned part isn't placed yet: it isn't counted.
    partEl("sb-3", "t.board", { planned: { by: "test" } }),
    {
      id: "sub-1",
      kind: "submittal",
      version: 0,
      authoredRev: {},
      submittal: { title: "Switchboard product data", offeredFor: { elementIds: ["sb-1"] }, revision: "0", review: { state: "pending" }, items: [] },
    } as unknown as BimElement,
    {
      id: "sub-2",
      kind: "submittal",
      version: 0,
      authoredRev: {},
      submittal: { title: "Fan product data", offeredFor: { requirementRefs: ["23 34 00"] }, revision: "1", review: { state: "approved" }, items: [{ id: "i1", label: "Fan", offeredFor: { typeIds: ["t.fan"] } }] },
    } as unknown as BimElement,
  ];
  return Object.fromEntries(els.map((e) => [e.id, e]));
}

describe("billOfMaterials (#2285)", () => {
  it("groups placed parts by part type with their count, product and cut sheet", () => {
    const bill = billOfMaterials(model());
    expect(bill.rows.map((r) => [r.typeId, r.quantity, r.measure.key])).toEqual([
      ["t.fan", 1, "qto.count"],
      ["t.board", 2, "qto.count"],
    ]);
    const board = bill.rows.find((r) => r.typeId === "t.board")!;
    expect(board).toMatchObject({ selected: true, manufacturer: "Example Electric", model: "SB-800", product: "Example Electric SB-800", cutSheet: "cut-sheet:example-sb-800", partIds: ["sb-1", "sb-2"], basis: null, leadTime: null, longLead: false });
    expect(board.submittals).toEqual([{ id: "sub-1", title: "Switchboard product data", revision: "0", state: "pending" }]);
  });

  it("says a type with no manufacturer is generic, not selected, never blank", () => {
    const bill = billOfMaterials(model());
    const fan = bill.rows.find((r) => r.typeId === "t.fan")!;
    expect(fan).toMatchObject({ selected: false, manufacturer: null, model: null, product: GENERIC_NOT_SELECTED, cutSheet: null });
    expect(bill.notSelected).toEqual(["t.fan"]);
    // An item offered for the type itself counts as covering it.
    expect(fan.submittals.map((s) => s.id)).toEqual(["sub-2"]);
  });

  it("flags long-lead only from a stored lead time with its source, over the threshold given", () => {
    const board = withLeadTime(BOARD, { weeks: 30, source: "Quote Q-100", basis: "selected" });
    expect(board.typeValues[LEAD_TIME_WEEKS_PARAM]).toBe(30);
    expect(board.typeValues[LEAD_TIME_SOURCE_PARAM]).toBe("Quote Q-100");
    expect(board.geometry).toEqual(BOARD.geometry);
    const flagged = billOfMaterials(model(board), { longLeadOverWeeks: 12 }).rows.find((r) => r.typeId === "t.board")!;
    expect(flagged.leadTime).toEqual({ weeks: 30, source: "Quote Q-100", basis: { maturity: "selected", label: "Selected" } });
    expect(flagged.longLead).toBe(true);
    expect(billOfMaterials(model(board), { longLeadOverWeeks: 30 }).rows.find((r) => r.typeId === "t.board")!.longLead).toBe(false);
    // No threshold: nothing is flagged.
    expect(billOfMaterials(model(board)).rows.some((r) => r.longLead)).toBe(false);
    // No lead time: not long-lead, whatever the threshold.
    expect(billOfMaterials(model(), { longLeadOverWeeks: 0 }).rows.some((r) => r.longLead)).toBe(false);
  });

  it("refuses a lead time with no source, and does not use one stored without it", () => {
    expect(leadTimeProblem({ weeks: 20, source: "  " })).toMatch(/needs its source/);
    expect(() => withLeadTime(BOARD, { weeks: 20, source: "" })).toThrow(/needs its source/);
    expect(() => withLeadTime(BOARD, { weeks: 0, source: "Quote" })).toThrow(/more than 0 weeks/);
    expect(() => withLeadTime(BOARD, { weeks: 20, source: "Quote", basis: "very_sure" })).toThrow(/isn't a basis rung/);
    const unsourced = { ...BOARD, typeValues: { ...BOARD.typeValues, [LEAD_TIME_WEEKS_PARAM]: 40 } };
    const bill = billOfMaterials(model(unsourced), { longLeadOverWeeks: 12 });
    const row = bill.rows.find((r) => r.typeId === "t.board")!;
    expect(row.leadTime).toBeNull();
    expect(row.longLead).toBe(false);
    expect(bill.problems).toEqual([{ typeId: "t.board", message: expect.stringMatching(/has no source/) }]);
  });

  it("keeps only the families asked for", () => {
    expect(billOfMaterials(model(), { families: ["switchboard"] }).rows.map((r) => r.typeId)).toEqual(["t.board"]);
  });

  it("keeps distinct product IDs apart, drops planned parts and resolves undeclared product fields", () => {
    const elements = model(typeOf("Switchboard", "800 A"));
    elements["t.board2"] = typeEl("t.board2", typeOf("Switchboard", "800 A", { manufacturer: "Vendor", model: "A" }));
    elements["sb-4"] = partEl("sb-4", "t.board2");
    const state = { elements, connections: [], modelId: "bill", revision: 1 as Revision, settings: DEFAULT_SETTINGS };
    const options = { longLeadOverWeeks: 12 };
    const grid = openScheduleWithFallback(state, billOfMaterialsScheduleDefinition(options), { viewId: "v", revision: state.revision }).rows();
    expect(grid.rowCount).toBe(3);
    expect(grid.rowElementIds?.map(ids => [...ids].sort())).toEqual(billOfMaterials(elements, options).rows.map(r => r.partIds));
    const product = grid.values.get("product");
    expect(product?.type === "text" && [...product.values]).toEqual([GENERIC_NOT_SELECTED, GENERIC_NOT_SELECTED, "Vendor"]);
  });

  it("builds a live schedule over parts, combined by family and type with a count", () => {
    const def = billOfMaterialsScheduleDefinition({ longLeadOverWeeks: 12, families: ["Switchboard"] });
    expect(def.source).toMatchObject({ kind: "classes", includeSubclasses: true });
    expect(def.itemize).toBe(false);
    expect(def.groups.map((g) => g.path)).toEqual(["family", "type_name", "part_type_id"]);
    expect(def.filters).toContainEqual({ path: "family", op: "in", value: ["Switchboard"] });
    const headings = def.columns.map((c) => c.heading);
    expect(headings).toEqual(["FAMILY", "TYPE", "PRODUCT", "MODEL", "CUT SHEET", "LEAD TIME (WK)", "LEAD TIME SOURCE", "LONG LEAD (OVER 12 WK)", "COUNT"]);
    // No threshold: no LONG LEAD column.
    expect(billOfMaterialsScheduleDefinition().columns.some((c) => c.id === "long_lead")).toBe(false);
    expect(() => billOfMaterialsScheduleDefinition({ longLeadOverWeeks: -1 })).toThrow(/0 or more/);
  });

  it("distinguishes explicit allowance items from generic and selected items without fabricating a vendor", () => {
    const allowanceFan = withProductSelection(FAN, { state: "allowance" });
    const elements = model();
    elements["t.fan"] = typeEl("t.fan", allowanceFan);
    const bill = billOfMaterials(elements);
    const fan = bill.rows.find((r) => r.typeId === "t.fan")!;
    expect(fan).toMatchObject({
      selected: false,
      selectionState: "allowance",
      manufacturer: null,
      model: null,
      product: ALLOWANCE_NOT_SELECTED,
    });
    expect(bill.allowances).toEqual(["t.fan"]);
    expect(bill.notSelected).toEqual(["t.fan"]);
    const board = bill.rows.find((r) => r.typeId === "t.board")!;
    expect(board.selectionState).toBe("selected");

    // Live schedule prints "Allowance, not selected" alongside selected manufacturers.
    const state = { elements, connections: [], modelId: "bill-allowance", revision: 1 as Revision, settings: DEFAULT_SETTINGS };
    const grid = openScheduleWithFallback(state, billOfMaterialsScheduleDefinition(), { viewId: "v", revision: state.revision }).rows();
    const product = grid.values.get("product");
    expect(product?.type === "text" && [...product.values]).toEqual([ALLOWANCE_NOT_SELECTED, "Example Electric"]);

    // Refuses marking a type with a manufacturer as an allowance, and clears cleanly back to generic.
    expect(() => withProductSelection(BOARD, { state: "allowance" })).toThrow(/no selected manufacturer/);
    expect(() => withProductSelection(FAN, { state: "bogus" as never })).toThrow(/allowance.*generic/);
    const cleared = withProductSelection(allowanceFan, { state: "generic" });
    elements["t.fan"] = typeEl("t.fan", cleared);
    const afterClear = billOfMaterials(elements);
    expect(afterClear.rows.find((r) => r.typeId === "t.fan")).toMatchObject({ selectionState: "generic", product: GENERIC_NOT_SELECTED });
    expect(afterClear.allowances).toEqual([]);
  });
});
