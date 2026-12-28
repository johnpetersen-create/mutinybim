/**
 * @jest-environment jsdom
 */
import { fireEvent, render as rtlRender, screen, waitFor, within } from "@testing-library/react";
import { MutinyThemeProvider } from "@permitzip/bim-ui";
import { toSI } from "@permitzip/bim-units";
import type { ReactElement } from "react";
import { ScheduleGrid } from "../src/ScheduleGrid";
import { createMockScheduleConnection, type MockSchedule } from "../src/mock/connection";
import { VARIES_TEXT, rowSetToCsv } from "../src/rowset-grid";
import { createScheduleUnits } from "../src/units";

const render = (ui: ReactElement) => rtlRender(ui, { wrapper: MutinyThemeProvider });

const ACTOR = { id: "u-eng", name: "Engineer", color: "#0ea5e9" };

function groupedAirSchedule(): MockSchedule {
  return {
    viewId: "sched-air-grouped",
    types: {
      "pt-sd-24": { label: "24x24 Plaque", instanceCount: 3 },
      "pt-sd-12": { label: "12x12 Plaque", instanceCount: 1 },
    },
    columns: [
      { id: "type_name", heading: "Type", kind: "field", valueType: "text", writer: null, lockedReason: "Change its type to change this." },
      { id: "count", heading: "Qty", kind: "field", valueType: "quantity", quantityKind: "count", writer: null, lockedReason: "Each row counts once." },
      { id: "neck_diameter", heading: "Neck", kind: "parameter", valueType: "quantity", quantityKind: "length", unit: "in", writer: { scope: "type" } },
      { id: "zone_note", heading: "Zone", kind: "parameter", valueType: "text", writer: { scope: "instance" } },
      { id: "double_qty", heading: "2x Qty", kind: "formula", valueType: "quantity", quantityKind: "count", writer: null, lockedReason: "Calculated from a formula." },
    ],
    rows: [
      {
        key: "grouped:24x24 Plaque",
        elementId: "sd-1",
        elementIds: ["sd-1", "sd-2", "sd-3"],
        typeId: "pt-sd-24",
        values: {
          type_name: "24x24 Plaque",
          count: 3,
          neck_diameter: toSI(8, "in"),
          zone_note: null,
          double_qty: 6,
        },
        varying: ["zone_note"],
      },
      {
        key: "grouped:12x12 Plaque",
        elementId: "sd-4",
        elementIds: ["sd-4"],
        typeId: "pt-sd-12",
        values: {
          type_name: "12x12 Plaque",
          count: 1,
          neck_diameter: toSI(6, "in"),
          zone_note: "Corridor",
          double_qty: 2,
        },
      },
    ],
  };
}

function setup() {
  const connection = createMockScheduleConnection({ actor: ACTOR, schedules: [groupedAirSchedule()] });
  const onShowInModel = jest.fn();
  const utils = render(
    <ScheduleGrid
      connection={connection}
      target={{ viewId: "sched-air-grouped" }}
      title="Air Device Schedule (By Type)"
      onShowInModel={onShowInModel}
    />,
  );
  return { connection, onShowInModel, ...utils };
}

async function ready() {
  return screen.findByRole("grid", { name: "Air Device Schedule (By Type)" });
}

function cellIn(grid: HTMLElement, rowIndex: number, colIndex: number): HTMLElement {
  const row = grid.querySelector(`[role='row'][aria-rowindex='${rowIndex + 2}']`);
  const cell = row?.querySelector(`[role='gridcell'][aria-colindex='${colIndex + 1}']`);
  if (!(cell instanceof HTMLElement)) throw new Error(`no cell ${rowIndex},${colIndex}`);
  return cell;
}

function moveTo(grid: HTMLElement, row: number, col: number) {
  grid.focus();
  fireEvent.keyDown(grid, { key: "Home", ctrlKey: true });
  for (let r = 0; r < row; r++) fireEvent.keyDown(grid, { key: "ArrowDown" });
  for (let c = 0; c < col; c++) fireEvent.keyDown(grid, { key: "ArrowRight" });
}

function typeInto(grid: HTMLElement, text: string) {
  fireEvent.keyDown(grid, { key: "Enter" });
  const input = within(grid).getByRole("textbox");
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
}

describe("ScheduleGrid grouped (itemize: false) and typeParams editing", () => {
  it("displays <varies> on differing grouped cells, opens blank when editing, and keeps calculated columns locked", async () => {
    setup();
    const grid = await ready();
    expect(cellIn(grid, 0, 0)).toHaveTextContent("24x24 Plaque");
    expect(cellIn(grid, 0, 1)).toHaveTextContent("3");
    expect(cellIn(grid, 0, 3)).toHaveTextContent(VARIES_TEXT);

    // Entering edit mode on a `<varies>` cell opens blank instead of literal "<varies>"
    moveTo(grid, 0, 3);
    expect(screen.getByRole("status")).toHaveTextContent(/Instance edit.*Zone.*all 3 items/);
    fireEvent.keyDown(grid, { key: "Enter" });
    const input = within(grid).getByRole("textbox");
    expect(input).toHaveValue("");
    fireEvent.keyDown(input, { key: "Escape" });

    // Formula column remains locked (Enter does not open a textbox)
    moveTo(grid, 0, 4);
    fireEvent.keyDown(grid, { key: "Enter" });
    expect(within(grid).queryByRole("textbox")).toBeNull();
  });

  it("prompts type-scope confirmation when editing a typeParams column on a grouped row", async () => {
    const { connection } = setup();
    const grid = await ready();
    moveTo(grid, 0, 2);
    typeInto(grid, "10");

    const dialog = await screen.findByRole("alertdialog", { name: "Change every part of this type?" });
    expect(dialog).toHaveTextContent("Changes all 3 parts of type 24x24 Plaque (Neck)");
    fireEvent.click(within(dialog).getByRole("button", { name: "Change all 3" }));

    await waitFor(() => expect(cellIn(grid, 0, 2)).toHaveTextContent("10"));
    expect(connection.sent).toHaveLength(1);
    expect(connection.sent[0]?.edits).toEqual([
      { rowKey: "grouped:24x24 Plaque", columnId: "neck_diameter", value: toSI(10, "in") },
    ]);
  });

  it("carries the displayed plan through confirmation when one item is locked", async () => {
    const connection = createMockScheduleConnection({ actor: ACTOR, schedules: [groupedAirSchedule()] });
    const open = connection.open.bind(connection);
    const save = jest.fn();
    connection.open = (target, listener) => ({
      ...open(target, listener),
      preview: async () => ({
        previewKey: "two-unlocked",
        typeScope: [],
        groupedRows: [{ columnHeading: "Zone", rowKey: "grouped:24x24 Plaque", itemCount: 2, lockedCount: 1, message: "Changes 2 of 3 items. 1 is locked." }],
        refusals: [],
      }),
      edit: async (batch) => {
        save(batch);
        return { ok: true, revision: 2, refusals: [] };
      },
    });
    render(<ScheduleGrid connection={connection} target={{ viewId: "sched-air-grouped" }} title="Air Device Schedule (By Type)" />);
    const grid = await ready();
    moveTo(grid, 0, 3);
    typeInto(grid, "West Wing");
    const dialog = await screen.findByRole("alertdialog", { name: "Apply these changes?" });
    expect(dialog).toHaveTextContent("Changes 2 of 3 items. 1 is locked.");
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply changes" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ previewKey: "two-unlocked" })));
  });

  it("prompts grouped-row confirmation when editing a <varies> instance column, updates all items, and restores <varies> on undo", async () => {
    const { connection } = setup();
    const grid = await ready();
    moveTo(grid, 0, 3);
    typeInto(grid, "West Wing");

    const dialog = await screen.findByRole("alertdialog", { name: "Change every item on this row?" });
    expect(dialog).toHaveTextContent("Changes all 3 items on this row (Zone).");

    // Cancel leaves `<varies>` unchanged and sends nothing
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(connection.sent).toHaveLength(0);
    expect(cellIn(grid, 0, 3)).toHaveTextContent(VARIES_TEXT);

    // Confirm updates the cell from `<varies>` to "West Wing"
    moveTo(grid, 0, 3);
    typeInto(grid, "West Wing");
    const confirmDialog = await screen.findByRole("alertdialog", { name: "Change every item on this row?" });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Change all 3" }));
    await waitFor(() => expect(cellIn(grid, 0, 3)).toHaveTextContent("West Wing"));
    expect(connection.sent).toHaveLength(1);

    // Undo restores `<varies>`
    fireEvent.keyDown(grid, { key: "z", ctrlKey: true });
    await waitFor(() => expect(cellIn(grid, 0, 3)).toHaveTextContent(VARIES_TEXT));
  });

  it("commits a single-item grouped row edit without a confirmation dialog and passes all grouped elementIds to Show in model", async () => {
    const { connection, onShowInModel } = setup();
    const grid = await ready();

    // Show in model on the 3-item grouped row passes all 3 element ids
    moveTo(grid, 0, 0);
    fireEvent.click(screen.getByRole("button", { name: "Show in model" }));
    expect(onShowInModel).toHaveBeenCalledWith(["sd-1", "sd-2", "sd-3"]);

    // 1-item grouped row commits without asking
    moveTo(grid, 1, 3);
    typeInto(grid, "Lobby");
    await waitFor(() => expect(cellIn(grid, 1, 3)).toHaveTextContent("Lobby"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(connection.sent).toHaveLength(1);
  });

  it("exports <varies> in CSV output for varying grouped cells", async () => {
    const connection = createMockScheduleConnection({ actor: ACTOR, schedules: [groupedAirSchedule()] });
    let snapshot: Parameters<typeof rowSetToCsv>[0] | null = null;
    const sub = connection.open({ viewId: "sched-air-grouped" }, (event) => {
      if (event.type === "rows") snapshot = event.rows;
    });
    await waitFor(() => expect(snapshot).not.toBeNull());
    sub.close();
    const csv = rowSetToCsv(snapshot!, createScheduleUnits());
    expect(csv).toContain(VARIES_TEXT);
  });
});
