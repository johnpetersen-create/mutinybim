/** @jest-environment jsdom */
import "@testing-library/jest-dom";
import { render, screen } from "@testing-library/react";
import { MutinyThemeProvider } from "@permitzip/bim-ui";
import { qty, type UnitCode } from "@permitzip/bim-units";
import { createScheduleUnits } from "../src/units";
import { ScheduleGrid } from "../src/ScheduleGrid";
import type { RowSet, ScheduleConnection, ScheduleEvent } from "../src/contracts";

describe("ScheduleGrid and ScheduleUnits resilience", () => {
  it("can edit or fill down a length cell from its grouped display text", () => {
    const units = createScheduleUnits();
    const si = qty("length", 1250.5, "ft");
    const text = units.format("length", si);
    expect(text).toBe(`1,250'-6"`);
    expect(units.parse(text, "length")).toEqual({ ok: true, si: expect.closeTo(si, 9) });
  });

  it("createScheduleUnits falls back to profile unit instead of throwing UnitError on mismatched column unit", () => {
    const units = createScheduleUnits();
    expect(() => units.heading("pressure", { unit: "W" as unknown as UnitCode })).not.toThrow();
    expect(units.heading("pressure", { unit: "W" as unknown as UnitCode }).length).toBeGreaterThan(0);
    expect(() => units.format("pressure", 100, { unit: "W" as unknown as UnitCode })).not.toThrow();
  });

  it("renders a visible destructive alert when buildGridModel fails instead of rendering blank", () => {
    const badRowSet = {
      viewId: "v-bad",
      revision: 1,
      columns: null as unknown as RowSet["columns"],
      rowCount: 1,
      rowKeys: ["r-1"],
      elementIds: ["e-1"],
      values: new Map(),
      children: new Map(),
    } as RowSet;

    const connection: ScheduleConnection = {
      actor: { id: "u-1", name: "Tester", color: "#2563eb" },
      open: (_target, onEvent: (e: ScheduleEvent) => void) => {
        onEvent({ type: "rows", rows: badRowSet, total: 1, window: { offset: 0, limit: 200 } });
        return {
          requestWindow: () => {},
          edit: async () => ({ ok: true, revision: 1, refusals: [] }),
          preview: async () => ({ typeScope: [], refusals: [] }),
          explain: async () => "",
          undo: async () => {},
          redo: async () => {},
          setEditingCell: () => {},
          close: () => {},
        };
      },
    };

    render(
      <MutinyThemeProvider>
        <ScheduleGrid
          title="Broken Schedule"
          target={{ viewId: "v-bad" }}
          connection={connection}
        />
      </MutinyThemeProvider>,
    );

    expect(screen.getByText("This schedule could not be displayed")).toBeInTheDocument();
  });
});
