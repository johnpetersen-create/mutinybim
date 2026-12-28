/**
 * @jest-environment node
 *
 * A live drawing index sorted by set order lists the sheets as the printed set
 * does: row by row, the PDF's pages.
 */
import { commandSchema, DEFAULT_SETTINGS, executeCommand, type ModelState, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { nodeNoteFonts } from "../src/pdf";
import { renderDrawingSet } from "../src/set-issue";

it("numbers each sheet by its page in the printed set, whatever a report ranks first", async () => {
  // Made out of order, one ranked first for reports, one under another discipline than its number suggests, one removed.
  const commands = [
    ...["Z-9", "M-101", "A-10", "S-101", "A-9", "G-001"].map((number) => ({ type: "create_sheet", sheetId: number, number, name: `Sheet ${number}` })),
    { type: "create_sheet", sheetId: "E-101", number: "E-101", name: "Sheet E-101", sortOrder: 1 },
    { type: "create_sheet", sheetId: "A-102", number: "A-102", name: "Sheet A-102", discipline: "civil" },
    { type: "delete_sheet", sheetId: "M-101" },
  ];
  const model = commands.reduce<ModelState>((m, command) => {
    const r = executeCommand(m, commandSchema.parse(command));
    if (!r.ok) throw new Error(r.error.message);
    return { ...r.model, revision: (m.revision + 1) as ModelState["revision"] };
  }, { modelId: "set-order", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });

  const index: ScheduleDefinitionV2 = {
    name: "Index",
    source: { kind: "classes", classes: ["doc.sheet"], includeSubclasses: true },
    columns: [{ id: "page", kind: "field", path: "set_order" }, { id: "number", kind: "field", path: "number" }],
    filters: [],
    sort: [{ path: "set_order", direction: "asc" }],
    groups: [],
    grandTotals: false,
    itemize: true,
    presentation: { kind: "list" },
    display: { textSizeMm: 2.5, emptyText: "NONE" },
  };
  const rows = openScheduleWithFallback(model, index, { viewId: "index", revision: model.revision }).rows();
  const column = (id: string) => { const v = rows.values.get(id); return v?.type === "text" ? [...v.values] : []; };
  const { sheets } = await renderDrawingSet(model, { projectName: "Test", title: "Set", snapshotSha256: "a".repeat(64), renderer: "test", noteFonts: nodeNoteFonts() });

  expect(sheets.map((s) => s.number)).toEqual(["G-001", "S-101", "A-9", "A-10", "A-102", "E-101", "Z-9"]);
  expect(column("number")).toEqual(sheets.map((s) => s.number));
  expect(column("page")).toEqual(sheets.map((s) => String(s.page)));
}, 120_000);
