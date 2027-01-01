/** @jest-environment node */
import { parseScheduleCsv } from "@permitzip/bim-kernel/schedules";
import { readAllRows } from "../src/all-rows";
import type { RowSet, ScheduleConnection, ScheduleEvent, ScheduleWindow } from "../src/contracts";
import { rowSetToCsv, rowSetsToCsv } from "../src/rowset-grid";
import { createScheduleUnits } from "../src/units";

/** A server with `rows` at `revision`, which answers one request each time the test says so. */
function server(count: number, sync = false) {
  const state = { policyRevision: 0, revision: 1, heading: "MARK", rows: Array.from({ length: count }, (_, i) => `D-${String(i + 1).padStart(4, "0")}`) };
  const asked: ScheduleWindow[] = [];
  let listener: (e: ScheduleEvent) => void = () => undefined;
  let closed = 0;
  const rowsAt = (w: ScheduleWindow): ScheduleEvent => {
    const keys = state.rows.slice(w.offset, w.offset + w.limit);
    const rows: RowSet = {
      viewId: "v", revision: state.revision, rowCount: keys.length, rowKeys: keys, elementIds: keys, children: new Map(),
      columns: [{ id: "mark", heading: state.heading, kind: "field", valueType: "text", writer: null }],
      values: new Map([["mark", { type: "text", values: keys.map((k) => `${k}/r${state.revision}`) }]]),
    };
    return { type: "rows", rows, total: state.rows.length, window: w, policyRevision: state.policyRevision };
  };
  const connection: ScheduleConnection = {
    actor: { id: "me", name: "Casey", color: "#000" },
    open: (_target, on) => {
      listener = on;
      if (sync) listener(rowsAt({ offset: 0, limit: 1 }));
      else asked.push({ offset: 0, limit: 200 });
      return {
        close: () => { closed += 1; },
        requestWindow: (w) => sync ? listener(rowsAt({ ...w, limit: 1 })) : void asked.push(w),
        preview: async () => ({ typeScope: [], refusals: [] }),
        edit: async () => ({ ok: false, message: "" }),
        setEditingCell: () => undefined,
        explain: async () => null,
        undo: () => undefined,
        redo: () => undefined,
      };
    },
  };
  return {
    state, asked, connection,
    closed: () => closed,
    emit: (e: ScheduleEvent) => listener(e),
    answer: () => { const w = asked.shift(); if (w) listener(rowsAt(w)); return w; },
    patch: () => { state.revision += 1; listener({ type: "patch", patch: { viewId: "v", fromRevision: state.revision - 1, toRevision: state.revision, upserts: [], removes: [] } }); },
  };
}
const csvOf = (pages: readonly RowSet[]) => rowSetsToCsv(pages, createScheduleUnits()).split("\n");

describe("reading every row of a schedule", () => {
  it("handles immediate replies without growing the call stack per page", async () => {
    const s = server(4000, true);
    const pages = await readAllRows(s.connection, { viewId: "v" });
    expect(pages).toHaveLength(4000);
    expect(pages.at(-1)?.rowKeys).toEqual(["D-4000"]);
    expect(s.closed()).toBe(1);
  });

  it("uses the same CSV cells for one or many pages, keeping line breaks, punctuation and numbers", async () => {
    const s = server(202);
    s.state.heading = "Level, mark";
    const all = readAllRows(s.connection, { viewId: "v" });
    while (s.asked.length) s.answer();
    const [page1, page2] = await all;
    if (!page1 || !page2) throw new Error("Expected both schedule windows for the CSV check.");
    const withMarks = (page: RowSet, values: string[]): RowSet => ({
      ...page, values: new Map([["mark", { type: "text", values }]]),
    });
    const marks = [...s.state.rows.slice(0, 198), 'D-1, 3" trim', "-12.50"];
    const first = withMarks(page1, marks);
    const second = withMarks(page2, ["Level 2\rEast", "=1+1"]);
    const units = createScheduleUnits();
    const read = (csv: string) => parseScheduleCsv(csv).map((r) => r.fields);
    const expected = [["Level, mark"], ...marks.map((m) => [m])];
    expect(read(rowSetToCsv(first, units))).toEqual(expected);
    expect(read(rowSetsToCsv([first, second], units))).toEqual([...expected, ["Level 2\rEast"], ["'=1+1"]]);
  });

  it("reads in pages the protocol allows, then closes", async () => {
    const s = server(4_500);
    const all = readAllRows(s.connection, { viewId: "v" });
    const windows: (ScheduleWindow | undefined)[] = [];
    while (s.asked.length) windows.push(s.answer());
    const csv = csvOf(await all);
    expect(windows).toEqual([{ offset: 0, limit: 200 }, { offset: 200, limit: 2_000 }, { offset: 2_200, limit: 2_000 }, { offset: 4_200, limit: 2_000 }]);
    expect(csv).toEqual(["MARK", ...s.state.rows.map((r) => `${r}/r1`)]);
    expect(s.closed()).toBe(1);
  });

  it("an empty schedule is a heading, and 200 rows take one page", async () => {
    for (const count of [0, 200]) {
      const s = server(count);
      const all = readAllRows(s.connection, { viewId: "v" });
      s.answer();
      expect(csvOf(await all)).toHaveLength(count + 1);
      expect(s.asked).toEqual([]);
    }
  });

  it.each<[string, (s: ReturnType<typeof server>) => void]>([
    ["an edit to a row it holds, which arrives as a patch", (s) => s.patch()],
    // The server sends nothing for a row outside the page it last sent: only the revision of the next page tells.
    ["an edit to a row it has passed, which nobody reports", (s) => { s.state.revision += 1; }],
    ["policy changes an earlier row without a commit", (s) => { s.state.policyRevision += 1; s.state.rows[0] = "POLICY"; }],
    ["a reconnect changes an earlier row without a commit", (s) => { s.state.rows[0] = "REOPENED"; s.emit({ type: "connection", state: "connected" }); }],
    ["a row deleted", (s) => { s.state.revision += 1; s.state.rows.splice(5, 1); }],
    ["a filter changed, which sends the page again", (s) => { s.state.revision += 1; s.state.rows = s.state.rows.filter((_, i) => i % 2 === 0); s.asked.unshift({ offset: 200, limit: 2_000 }); }],
    ["a column changed with no new revision", (s) => { s.state.heading = "TAG"; }],
  ])("starts again after %s", async (_what, change) => {
    const s = server(4_500);
    const all = readAllRows(s.connection, { viewId: "v" });
    s.answer();
    s.answer();
    change(s);
    while (s.asked.length) s.answer();
    expect(csvOf(await all)).toEqual([s.state.heading, ...s.state.rows.map((r) => `${r}/r${s.state.revision}`)]);
  });

  it("gives up, with nothing to write, on a schedule that never stays the same", async () => {
    const s = server(4_500);
    const all = readAllRows(s.connection, { viewId: "v" });
    const failed = expect(all).rejects.toThrow("kept changing");
    for (let i = 0; i < 50 && s.asked.length; i++) { s.answer(); s.patch(); }
    await failed;
    expect(s.closed()).toBe(1);
  });

  it("fails when the schedule closes, the grid leaves, or no rows come", async () => {
    const deleted = server(4_500);
    const first = readAllRows(deleted.connection, { viewId: "v" });
    deleted.answer();
    deleted.emit({ type: "closed", reason: "deleted", message: "This schedule was deleted." });
    await expect(first).rejects.toThrow("This schedule was deleted.");

    const left = new AbortController();
    const second = readAllRows(server(4_500).connection, { viewId: "v" }, left.signal);
    left.abort();
    await expect(second).rejects.toThrow("The schedule was closed.");

    jest.useFakeTimers();
    try {
      const silent = expect(readAllRows(server(4_500).connection, { viewId: "v" })).rejects.toThrow("stopped arriving");
      jest.advanceTimersByTime(30_000);
      await silent;
    } finally {
      jest.useRealTimers();
    }
  });
});
