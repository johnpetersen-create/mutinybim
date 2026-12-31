/**
 * @jest-environment node
 *
 * #2307 / #2320: a schedule's rows as CSV. documents.scheduleCsv and the `csv`
 * export target write the same text: a heading line with units, one line per
 * row in the schedule's order, RFC 4180 quoting, formula text made inert, and a
 * file that reads back through the CSV fill's dry run with nothing to change.
 */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { exportTo, exportReportOf, ExportTargetError } from "@permitzip/bim-kernel/formats";
import { csvField, csvNumber, parseScheduleCsv, scheduleV1ToV2 } from "@permitzip/bim-kernel/schedules";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, documents, equipment, parts, runScript, sliceModel, units, type ScheduleCsvCheck, type ScheduleCsvText, type ScheduleRows, type ScriptContext, type ScriptDefinition } from "../src";

const TYPE = "demo.supplied_box";
const actorScope = { features: SERVER_FEATURES, pictures: false };
const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

const NOTES: Readonly<Record<string, string | undefined>> = {
  "B-1": "Checked, on site",
  "B-2": 'Says "hold"',
  "B-3": "Two\nlines",
  "B-4": undefined,
  "B-5": "=SUM(A1:A9)",
  "B-6": "-5",
  "B-7": "@cmd",
};
const LENGTHS_MM: Readonly<Record<string, number | undefined>> = { "B-1": 2500, "B-2": 2438.4, "B-3": 1000 / 3, "B-4": undefined, "B-5": 900, "B-6": 12, "B-7": 0.5 };

async function setup(unitSystem: "metric" | "imperial", minimum = 0): Promise<ModelState> {
  const empty: ModelState = { modelId: "csv-export", revision: 0 as Revision, elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem } };
  const script = defineScript({
    kind: "layout", reads: { levels: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "level", name: "Ground", elevation: units.mm(0) });
      const box = parts.part("Supplied box", { type: "Standard", category: "generic" });
      box.instanceParam("run_length", { label: "Run length", kind: "length", min: minimum });
      box.instanceParam("note", { label: "Note", kind: "text" });
      box.param("rating", { label: "Rating", value: 5, unit: "kw" });
      box.box({ length: units.mm(400), width: units.mm(400), height: units.mm(400) });
      ctx.edit({ type: "save_part_types", types: [{ typeId: TYPE, definition: box.build() }] });
      // Placed out of order: the file follows the schedule's sort, not placement. Lengths are stored in millimetres.
      for (const [n, mark] of ["B-3", "B-1", "B-7", "B-2", "B-5", "B-4", "B-6"].entries()) {
        const note = NOTES[mark];
        const length = LENGTHS_MM[mark];
        equipment.place(ctx, {
          id: `p-${mark}`, level, type: TYPE, at: { x: units.mm(1000 * n), y: units.mm(0) }, mark,
          values: { ...(note !== undefined ? { note } : {}), ...(length !== undefined ? { run_length: Math.max(minimum, length) } : {}) },
        });
      }
      documents.schedule(ctx, { id: "sched", name: "Box schedule", classes: ["gen.generic_model"], columns: ["mark", "run_length", "note", "rating"], sort: ["mark"] });
      const base = scheduleV1ToV2({ title: "Aliases", category: "generic", columns: [{ field: "mark" }, { field: "note" }] });
      ctx.edit({
        type: "create_view", viewType: "schedule", name: base.name, viewId: "aliases",
        props: { scheduleV2: { ...base, columns: [
          { id: "mark", kind: "field", path: "mark", heading: "+MARK" },
          { id: "mark_copy", kind: "field", path: "mark", heading: "Second mark" },
          { id: "note", kind: "field", path: "param.note", heading: "+NOTE" },
          { id: "note_copy", kind: "field", path: "param.note", heading: "+NOTE" },
          { id: "literal", kind: "field", path: "param.note", heading: "'+NOTE [note_copy]" },
          { id: "trimmed", kind: "field", path: "param.note", heading: "  '+NOTE  " },
        ] } },
      });
      ctx.edit({ type: "create_view", viewType: "schedule", name: "Only notes", viewId: "only-notes",
        props: { scheduleV2: { ...base, name: "Only notes", columns: [{ id: "note", kind: "field", path: "param.note", heading: "Notes" }] } } });
      building.level(ctx, { id: "upper", name: "Upper", elevation: units.mm(3000) });
    },
  });
  let model: ModelState | undefined;
  const checked = checkScriptOutput(empty, await execute(empty, script), { ...actorScope, onAfterEdits(after) { model = after; } });
  if (!checked.ok || !model) throw new Error(`Cannot seed: ${JSON.stringify(checked).slice(0, 600)}`);
  return model;
}

async function read(model: ModelState, body: (ctx: ScriptContext) => unknown): Promise<unknown> {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { ctx.report("out", body(ctx)); } });
  const result = await execute(model, script);
  if (result.kind !== "edits") throw new Error(JSON.stringify(result).slice(0, 600));
  return result.report?.[0]?.value;
}

const fileOf = (model: ModelState) => read(model, (ctx) => documents.scheduleCsv(ctx, "sched", { key: "mark" })) as Promise<ScheduleCsvText>;
const ROW_KEYS = ["B-1", "B-2", "B-3", "B-4", "B-5", "B-6", "B-7"];

describe("documents.scheduleCsv", () => {
  let metric: ModelState;
  let imperial: ModelState;
  beforeAll(async () => {
    metric = await setup("metric");
    imperial = await setup("imperial");
  });

  it("writes a heading line with units, then one line per row in the schedule's order", async () => {
    const file = await fileOf(metric);
    expect(file.encoding).toBe("utf-8");
    expect(file.byteOrderMark).toBe(false);
    expect(file.text.charCodeAt(0)).not.toBe(0xfeff);
    expect(file.text.endsWith("\r\n")).toBe(true);
    const parsed = parseScheduleCsv(file.text);
    const headings = parsed[0]?.fields ?? [];
    expect(file.columns.map((c) => c.id)).toEqual(["mark", "run_length", "note", "rating"]);
    expect(headings).toEqual(file.columns.map((c) => c.csv));
    const length = file.columns.find((c) => c.id === "run_length");
    expect(length?.unit).toBe("mm");
    expect(length?.csv).toMatch(/\(mm\)$/);
    expect(file.columns.find((c) => c.id === "rating")?.unit).toBe("W");
    expect(parsed.slice(1).map((r) => r.fields[0])).toEqual(ROW_KEYS);
    expect(file.rows).toBe(7);
  });

  it("matches documents.scheduleRows cell for cell, quantities in the heading's unit", async () => {
    for (const model of [metric, imperial]) {
      const file = await fileOf(model);
      const rows = (await read(model, (ctx) => documents.scheduleRows(ctx, "sched", { units: "display" }))) as ScheduleRows;
      const parsed = parseScheduleCsv(file.text).slice(1);
      expect(parsed).toHaveLength(rows.rows.length);
      rows.rows.forEach((row, i) => {
        file.columns.forEach((col, n) => {
          const cell = row.cells[col.id];
          const text = parsed[i]?.fields[n] ?? "";
          if (cell === null || cell === undefined) expect(text).toBe("");
          else if (typeof cell === "number") expect(Number(text)).toBeCloseTo(cell, 9);
          else if (typeof cell === "string" && text.startsWith("'")) expect(text).toBe(`'${cell}`);
          else expect(text).toBe(String(cell));
        });
        const unit = rows.columns.find((c) => c.id === "run_length")?.unit;
        expect(file.columns.find((c) => c.id === "run_length")?.unit).toBe(unit);
      });
    }
  });

  it("quotes commas, quotes and line breaks (RFC 4180), and makes formula text inert", async () => {
    const file = await fileOf(metric);
    expect(file.text).toContain('"Checked, on site"');
    expect(file.text).toContain('"Says ""hold"""');
    expect(file.text).toContain('"Two\nlines"');
    const notes = parseScheduleCsv(file.text).slice(1).map((r) => r.fields[2]);
    expect(notes).toEqual(["Checked, on site", 'Says "hold"', "Two\nlines", "", "'=SUM(A1:A9)", "-5", "'@cmd"]);
    // B-3's note holds a line break, so B-5 starts on line 7 of the file, as the fill counts lines.
    expect(file.protectedCells).toEqual([{ line: 7, column: "note" }, { line: 9, column: "note" }]);
    // A long number retains its original precision without exponent notation.
    expect(file.text).toContain(",2438.4,");
    expect(file.text).toContain(",333.3333333333333,");
  });

  it("reads back through the CSV fill's dry run by key with nothing to change", async () => {
    for (const model of [metric, imperial]) {
      const file = await fileOf(model);
      expect(file.fill?.match).toEqual({ csv: file.columns[0]?.csv, column: "mark" });
      // The type value (rating) changes every box of the type, so it is not mapped back.
      expect(file.fill?.columns.map((c) => c.column)).toEqual(["run_length", "note"]);
      const fill = file.fill;
      if (!fill) throw new Error("no fill map");
      const check = (await read(model, (ctx) => documents.previewScheduleCsv(ctx, "sched", { csv: file.text, ...fill }))) as ScheduleCsvCheck;
      const protectedLines = new Set(file.protectedCells.map((c) => c.line));
      expect(check.counts.no_row + check.counts.duplicate_key + check.counts.several_rows + check.counts.blank_key).toBe(0);
      for (const line of check.lines) {
        if (protectedLines.has(line.line)) {
          // A protected cell reads back with its apostrophe, so it would change: leave those lines out of apply.
          const note = line.cells.find((c) => c.column === "note");
          expect(note?.value).toBe(`'${String(note?.priorValue)}`);
          continue;
        }
        expect(line.status === "ready" || line.status === "nothing_to_apply").toBe(true);
        for (const cell of line.cells) {
          if (cell.status === "blank") {
            expect(cell.priorValue ?? null).toBeNull();
            continue;
          }
          expect(cell.status).toBe("applies");
          if (typeof cell.priorValue === "number") expect(Math.abs((cell.value as number) - cell.priorValue)).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(cell.priorValue)));
          else expect(cell.value).toBe(cell.priorValue);
        }
      }
    }
  });

  it.each([2500, 77])("keeps the exact %i mm minimum when read back from feet", async minimum => {
    const model = await setup("imperial", minimum);
    const file = await fileOf(model);
    const fill = file.fill;
    if (!fill) throw new Error("no fill map");
    const check = await read(model, ctx => documents.previewScheduleCsv(ctx, "sched", { csv: file.text, ...fill })) as ScheduleCsvCheck;
    const length = check.lines.find(l => l.key === "B-7")?.cells.find(c => c.column === "run_length");
    expect(length).toMatchObject({ status: "applies", value: minimum / 1000, priorValue: minimum / 1000 });
    const changed = file.text.replace(`B-7,${parseScheduleCsv(file.text).at(-1)?.fields[1]},`, "B-7,0.01,");
    const preview = await read(model, ctx => documents.previewScheduleCsv(ctx, "sched", { csv: changed, ...fill })) as ScheduleCsvCheck;
    expect(preview.lines.find(l => l.key === "B-7")?.status).toBe("invalid");
  });

  it("maps protected headings uniquely and writes each destination once, excluding key aliases", async () => {
    const file = await read(metric, ctx => documents.scheduleCsv(ctx, "aliases", { key: "mark_copy" })) as ScheduleCsvText;
    const headings = parseScheduleCsv(file.text)[0]?.fields ?? [];
    expect(headings).toEqual(file.columns.map(c => c.csv));
    await expect(read(metric, ctx => documents.scheduleCsv(ctx, "aliases", { key: "+NOTE" }))).rejects.toThrow(/column id/);
    expect(new Set(headings.map(h => h.trim())).size).toBe(6);
    expect(file.fill).toEqual({ match: { csv: "Second mark", column: "mark_copy" }, columns: [{ csv: "'+NOTE", column: "note" }] });
    const fill = file.fill;
    if (!fill) throw new Error("no fill map");
    const check = await read(metric, ctx => documents.previewScheduleCsv(ctx, "aliases", { csv: file.text, ...fill })) as ScheduleCsvCheck;
    expect(check.lines).toHaveLength(7);
    expect(check.lines.every(l => l.status === "ready" || l.status === "nothing_to_apply")).toBe(true);
  });

  it("keeps a row with one missing cell distinct from a blank line", async () => {
    const file = await read(metric, ctx => documents.scheduleCsv(ctx, "only-notes")) as ScheduleCsvText;
    const rows = parseScheduleCsv(file.text + "\r\n");
    expect(rows).toHaveLength(file.rows + 1);
    expect(rows.filter(r => r.fields[0] === "")).toHaveLength(1);
  });

  it("guards a formula after whitespace without losing commas, quotes or line breaks", () => {
    const raw = '  =SUM("a,b")\r\nnext';
    expect(parseScheduleCsv(csvField(raw))[0]?.fields).toEqual(["'" + raw]);
    expect(csvField("-0.25")).toBe("-0.25");
  });

  it("writes every finite magnitude as plain decimal text without changing the number", () => {
    for (const n of [0, -5, 1e21, -1e-21, 1.25e-24, Number.MIN_VALUE, Number.MAX_VALUE, Math.PI]) {
      expect(csvNumber(n)).toMatch(/^-?\d+(?:\.\d+)?$/);
      expect(Number(csvNumber(n))).toBe(n);
    }
  });

  it("is the file the csv export target writes, with a digest on its row", async () => {
    const file = await fileOf(metric);
    const input = { model: metric, project: { id: "p", name: "Project" }, timeStamp: "2026-12-29T00:00:00.000Z", scope: { kind: "view" as const, viewId: "sched" as never } };
    const out = exportTo("csv", input);
    expect(new TextDecoder().decode(out.bytes)).toBe(file.text);
    expect(out.row.mediaType).toBe("text/csv");
    expect(out.row.fileName).toBe("Box_schedule.csv");
    expect(out.row.digest).toMatch(/^sha384:[a-f0-9]{96}$/);
    expect(file.csvHash).toBe(out.row.digest);
    expect(out.row.counts).toEqual({ rows: 7, columns: 4, protected_cells: 2, skipped_columns: 0 });
    expect(out.row.warnings.join(" ")).toMatch(/2 text cells start like a spreadsheet formula/);
    expect(exportTo("csv", input).row.digest).toBe(out.row.digest);
    expect(exportReportOf("csv", input).counts).toEqual(out.row.counts);
    expect(() => exportTo("csv", { ...input, scope: { kind: "model" } })).toThrow(ExportTargetError);
    expect(() => exportTo("csv", { ...input, scope: { kind: "view", viewId: "nope" as never } })).toThrow(/no view "nope"/);
  });

  it("refuses a CSV export of anything but a schedule view, before anyone approves the run", async () => {
    const refuse = async (body: Parameters<typeof read>[1]) => {
      try {
        await read(metric, body);
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
      return "no error";
    };
    expect(await refuse((ctx) => documents.exportModel(ctx, { format: "csv" }))).toMatch(/one schedule: documents.exportModel\(ctx, \{ format: "csv", scope: \{ view/);
    expect(await refuse((ctx) => documents.scheduleCsv(ctx, "sched", { key: "rating" }))).toMatch(/text column/);
    const ok = await read(metric, (ctx) => documents.exportModel(ctx, { format: "csv", scope: { view: "sched" }, fileName: "boxes" }));
    expect(ok).toMatchObject({ target: "csv", scope: { kind: "view", viewId: "sched" }, fileName: "boxes" });
  });
});
