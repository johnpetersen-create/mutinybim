import type { Kind, UnitCode } from "@permitzip/bim-units";
import { buildGridModel, rowSetToCsv, VARIES_TEXT } from "../src/rowset-grid";
import { createScheduleUnits, type ScheduleUnits } from "../src/units";
import type { ColumnValues, RowSet, RowSetColumn } from "../src/contracts";

describe("rowset-grid cell formatting resilience", () => {
  it("cellAt and rowSetToCsv do not throw on bad-unit or un-united custom typeParam columns in a wide itemize:false ungrouped schedule", () => {
    const columns: readonly RowSetColumn[] = [
      { id: "mark", heading: "Mark", kind: "field", valueType: "text", writer: { scope: "type" } },
      { id: "desc", heading: "Description", kind: "parameter", valueType: "text", writer: { scope: "type" } },
      { id: "mfr", heading: "Manufacturer", kind: "parameter", valueType: "text", writer: { scope: "type" } },
      { id: "model", heading: "Model", kind: "parameter", valueType: "text", writer: { scope: "type" } },
      {
        id: "custom_bad_kind",
        heading: "Custom Rating",
        kind: "parameter",
        valueType: "quantity",
        quantityKind: "unknown_custom_kind" as unknown as Kind,
        unit: "bogus_unit" as unknown as UnitCode,
        writer: { scope: "type" },
      },
      {
        id: "custom_bad_unit",
        heading: "Flow",
        kind: "parameter",
        valueType: "quantity",
        quantityKind: "flow_liquid",
        unit: "W" as unknown as UnitCode,
        writer: { scope: "type" },
      },
      { id: "notes", heading: "Notes", kind: "parameter", valueType: "text", writer: { scope: "type" } },
    ];

    const values = new Map<string, ColumnValues>([
      ["mark", { type: "text", values: ["P-1", "P-2"] }],
      ["desc", { type: "text", values: ["Booster Pump", "Recirc Pump"] }],
      ["mfr", { type: "text", values: ["Acme", "Acme"] }],
      ["model", { type: "text", values: ["BP-100", "RP-20"] }],
      [
        "custom_bad_kind",
        { type: "quantity", kind: "unknown_custom_kind" as unknown as Kind, values: Float64Array.from([42.5, NaN]) },
      ],
      [
        "custom_bad_unit",
        { type: "quantity", kind: "flow_liquid", values: Float64Array.from([0.001, 0.002]) },
      ],
      ["notes", { type: "text", values: ["Continuous", "Standby"] }],
    ]);

    // Simulate an ungrouped itemize:false RowSet with a varying column and wide custom typeParams.
    const rowSet: RowSet = {
      viewId: "v-wide-sched",
      revision: 3,
      columns,
      rowCount: 2,
      rowKeys: ["type:pump-1", "type:pump-2"],
      elementIds: ["el-1", "el-3"],
      rowElementIds: [
        ["el-1", "el-2"],
        ["el-3", "el-4"],
      ],
      varying: new Map([["notes", new Set(["type:pump-2"])]]),
      values,
      children: new Map(),
    };

    const baseUnits = createScheduleUnits();
    const throwingUnits: ScheduleUnits = {
      profile: baseUnits.profile,
      heading(kind, display) {
        if ((kind as string) === "unknown_custom_kind") throw new Error("Unknown quantity kind: unknown_custom_kind");
        return baseUnits.heading(kind, display);
      },
      format(kind, si, display) {
        if ((kind as string) === "unknown_custom_kind") throw new Error("Unknown quantity kind: unknown_custom_kind");
        return baseUnits.format(kind, si, display);
      },
      parse(text, kind, display) {
        return baseUnits.parse(text, kind, display);
      },
    };

    const grid = buildGridModel({
      rowSet,
      units: throwingUnits,
      expanded: new Set(),
      overlays: new Map(),
      presence: [],
      explanations: new Map(),
      widths: new Map(),
    });

    // Normal columns stay editable and formatted.
    expect(grid.rows.cellAt(0, "mark")).toMatchObject({ display: "P-1", state: "editable" });
    expect(grid.rows.cellAt(1, "notes")).toMatchObject({ display: VARIES_TEXT, state: "editable" });

    // Bad-unit quantity column with real ScheduleUnits falls back without throwing.
    expect(() => grid.rows.cellAt(0, "custom_bad_unit")).not.toThrow();

    // Unknown/throwing custom param column falls back to String(raw) and locks with a clear reason.
    const badCell = grid.rows.cellAt(0, "custom_bad_kind");
    expect(badCell.display).toBe("42.5");
    expect(badCell.state).toBe("locked");
    expect(badCell.lockedReason).toMatch(/unit or format could not be read/i);

    // NaN raw value on a throwing custom param column falls back to empty string cleanly.
    const nanCell = grid.rows.cellAt(1, "custom_bad_kind");
    expect(nanCell.display).toBe("");
    expect(nanCell.state).toBe("editable");

    // rowAt and CSV export must also survive bad columns without throwing.
    expect(() => grid.rows.rowAt(0)).not.toThrow();
    const csv = rowSetToCsv(rowSet, throwingUnits);
    expect(csv).toContain("42.5");
    expect(csv).toContain(VARIES_TEXT);
  });
});
