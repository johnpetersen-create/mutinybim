/**
 * @jest-environment node
 *
 * #2320: pasted CSV text staged against a schedule's own editable columns.
 * Every line gets a status; only the chosen lines that match exactly one row
 * and read cleanly write, through the same column writers as a typed cell
 * edit. A blank cell is not zero, a key on two lines writes on neither, units
 * come from the map or a CSV column, a bare length is refused, a type column
 * is refused, and nothing in the text is run as a formula.
 */
import { contentDigestOfSync, utf8Bytes } from "@permitzip/bim-authorship";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { scheduleCsvHash, scheduleV1ToV2 } from "@permitzip/bim-kernel/schedules";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, documents, equipment, parts, runScript, sliceModel, units, type ScheduleCellEditResult, type ScheduleCsvFillSpec, type ScheduleCsvLine, type ScriptDefinition } from "../src";

const TYPE = "demo.supplied_box";
const EMPTY: ModelState = { modelId: "csv-cells", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const actorScope = { features: SERVER_FEATURES, pictures: false };
const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

async function setup(): Promise<ModelState> {
  const script = defineScript({
    kind: "layout", reads: { levels: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "level", name: "Ground", elevation: units.mm(0) });
      const box = parts.part("Supplied box", { type: "Standard", category: "generic" });
      box.instanceParam("run_length", { label: "Run length", kind: "length", min: 0 });
      box.instanceParam("count_each", { label: "Count", kind: "number" });
      box.instanceParam("note", { label: "Note", kind: "text" });
      box.param("rating", { label: "Rating", value: 5, unit: "kw" });
      box.box({ length: units.mm(400), width: units.mm(400), height: units.mm(400) });
      ctx.edit({ type: "save_part_types", types: [{ typeId: TYPE, definition: box.build() }] });
      for (const [n, mark] of ["B-1", "B-2", "B-3", "B-4", "B-5"].entries()) equipment.place(ctx, { id: `p${n + 1}`, level, type: TYPE, at: { x: units.mm(1000 * n), y: units.mm(0) }, mark, values: { note: "original" } });
      // B-5 occurs on two levels. A script seeing just one level must not treat it as unique.
      const upper = building.level(ctx, { id: "upper", name: "Upper", elevation: units.mm(3000) });
      equipment.place(ctx, { id: "p6", level: upper, type: TYPE, at: { x: units.mm(6000), y: units.mm(0) }, mark: "B-5", values: {} });
      documents.schedule(ctx, { id: "sched", name: "Box schedule", category: "generic", columns: ["mark", "run_length", "count_each", "note", "rating"] });
      const base = scheduleV1ToV2({ title: "Aliases", category: "generic", columns: [{ field: "mark" }, { field: "note" }] });
      ctx.edit({
        type: "create_view", viewType: "schedule", name: base.name, viewId: "aliases",
        props: { scheduleV2: { ...base, columns: [
          ...base.columns,
          { id: "mark_copy", kind: "field", path: "mark", heading: "Second mark" },
          { id: "note_copy", kind: "field", path: "param.note", heading: "Second note" },
        ] } },
      });
    },
  });
  let model: ModelState | undefined;
  const checked = checkScriptOutput(EMPTY, await execute(EMPTY, script), { ...actorScope, onAfterEdits(after) { model = after; } });
  if (!checked.ok || !model) throw new Error(`Cannot seed: ${JSON.stringify(checked).slice(0, 600)}`);
  return model;
}

async function stage(model: ModelState, spec: ScheduleCsvFillSpec) {
  const script = defineScript({
    kind: "layout", reads: { kinds: ["part", "part_type", "view"] }, parameters: {},
    run(ctx) { ctx.report("CSV", documents.editScheduleCells(ctx, "sched", spec)); },
  });
  let result: Awaited<ReturnType<typeof execute>>;
  try {
    result = await execute(model, script);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  if (result.kind !== "edits") return { error: JSON.stringify(result) };
  const done = result.report?.[0]?.value as ScheduleCellEditResult;
  if (result.batches.length === 0) return { done, after: model };
  let after: ModelState | undefined;
  const checked = checkScriptOutput(model, result, { ...actorScope, onAfterEdits(m) { after = m; } });
  if (!checked.ok) return { error: JSON.stringify(checked) };
  return { done, after };
}

const CSV = [
  "Mark,Length,Unit,Note",
  "B-1,2.5,m,checked on site",
  "B-2,,m,",
  "B-3,96,in,second visit",
  "B-4,3,m,not chosen",
  "B-9,1,m,no such mark",
  "B-5,1,m,two parts",
  "B-2,4,m,again",
  ",1,m,no mark",
].join("\r\n");

const SPEC: ScheduleCsvFillSpec = {
  csv: CSV,
  match: { csv: "Mark", column: "mark" },
  columns: [{ csv: "Length", column: "run_length", unitFrom: "Unit" }, { csv: "Note", column: "note" }],
  apply: [2, 3, 4, 6, 7, 8],
};

const values = (m: ModelState | undefined, id: string) => (m?.elements[id] as unknown as { values: Record<string, unknown> }).values;
const line = (lines: readonly ScheduleCsvLine[] | undefined, n: number) => lines?.find((l) => l.line === n);

let model: ModelState;
beforeAll(async () => { model = await setup(); });

it("stages every line and writes only the chosen lines that match one row and read cleanly", async () => {
  const { done, after, error } = await stage(model, SPEC);
  expect(error).toBeUndefined();
  const lines = done?.csv?.lines;
  expect(done?.csv?.basis).toBe("supplied");
  expect(lines?.map((l) => [l.line, l.key, l.status])).toEqual([
    [2, "B-1", "applied"],
    [3, "B-2", "duplicate_key"],
    [4, "B-3", "applied"],
    [5, "B-4", "not_selected"],
    [6, "B-9", "no_row"],
    [7, "B-5", "several_rows"],
    [8, "B-2", "duplicate_key"],
    [9, "", "blank_key"],
  ]);
  expect(done?.edited).toBe(2);
  expect(done?.csv?.counts).toEqual({ applied: 2, not_selected: 1, blank_key: 1, duplicate_key: 2, no_row: 1, several_rows: 1, invalid: 0, nothing_to_apply: 0 });
  expect(done?.csv?.mapping).toEqual({ match: SPEC.match, columns: SPEC.columns, selectedLines: SPEC.apply });
  // The text and unit as supplied, the prior value and the SI value written.
  expect(line(lines, 4)?.cells[0]).toMatchObject({ column: "run_length", supplied: "96", unit: "in", priorValue: null, status: "applies" });
  expect(line(lines, 4)?.cells[0]?.value).toBeCloseTo(2.4384, 9);
  expect(values(after, "p1")).toMatchObject({ run_length: 2500, note: "checked on site" });
  expect(values(after, "p3").run_length).toBeCloseTo(2438.4, 6);
  // Not chosen, duplicate, unmatched and two-row lines changed nothing.
  for (const id of ["p2", "p4", "p5", "p6"]) expect(values(after, id)).toEqual(values(model, id));
});

it("takes the unit from the map, and refuses a bare length or a unit given twice", async () => {
  const csv = "Mark,Length\nB-1,1.5\nB-3,4 ft\n";
  const fixed = await stage(model, { csv, match: SPEC.match, columns: [{ csv: "Length", column: "run_length", unit: "m" }], apply: [2, 3] });
  expect(line(fixed.done?.csv?.lines, 2)).toMatchObject({ status: "applied" });
  expect(line(fixed.done?.csv?.lines, 3)).toMatchObject({ status: "invalid", cells: [{ status: "invalid", reason: expect.stringMatching(/Give the unit once/) }] });
  expect(values(fixed.after, "p1").run_length).toBe(1500);
  const bare = await stage(model, { csv, match: SPEC.match, columns: [{ csv: "Length", column: "run_length" }], apply: [2, 3] });
  expect(line(bare.done?.csv?.lines, 2)).toMatchObject({ status: "invalid", cells: [{ status: "invalid", reason: expect.stringMatching(/Say which unit/) }] });
  // A value that names its own unit needs no map unit.
  expect(line(bare.done?.csv?.lines, 3)).toMatchObject({ status: "applied" });
  expect(values(bare.after, "p3").run_length).toBeCloseTo(1219.2, 6);
  expect(values(bare.after, "p1")).toEqual(values(model, "p1"));
});

it("a blank cell is left alone, never zero; a line with only blanks writes nothing", async () => {
  const csv = "Mark,Length,Unit,Note\nB-1,,m,kept length\nB-4,,,\n";
  const { done, after } = await stage(model, { ...SPEC, csv, apply: [2, 3] });
  expect(line(done?.csv?.lines, 2)).toMatchObject({ status: "applied", cells: [{ supplied: "", status: "blank" }, { supplied: "kept length", status: "applies", priorValue: "original" }] });
  expect(line(done?.csv?.lines, 3)).toMatchObject({ status: "nothing_to_apply" });
  expect(values(after, "p1")).toEqual({ ...values(model, "p1"), note: "kept length" });
  expect(values(after, "p1")).not.toHaveProperty("run_length");
  expect(values(after, "p4")).toEqual(values(model, "p4"));
});

it("a wrong unit, a bad number or a short line makes the line invalid and nothing on it writes", async () => {
  const csv = "Mark,Length,Unit,Note\nB-1,2.5,kg,wrong kind\nB-3,\"10'-6\"\"\",,feet and inches\nB-4,3,m\n";
  const { done, after, error } = await stage(model, { ...SPEC, csv, apply: [2, 3, 4] });
  expect(error).toBeUndefined();
  expect(line(done?.csv?.lines, 2)).toMatchObject({ status: "invalid" });
  expect(line(done?.csv?.lines, 3)).toMatchObject({ status: "applied" });
  expect(line(done?.csv?.lines, 4)).toMatchObject({ status: "invalid", reason: expect.stringMatching(/3 values and the headings have 4/) });
  expect(values(after, "p1")).toEqual(values(model, "p1"));
  expect(values(after, "p4")).toEqual(values(model, "p4"));
  expect(values(after, "p3").run_length).toBeCloseTo(3200.4, 6);
  const count = await stage(model, { csv: "Mark,Count\nB-1,0x10\nB-3,12\n", match: SPEC.match, columns: [{ csv: "Count", column: "count_each" }], apply: [2, 3] });
  expect(line(count.done?.csv?.lines, 2)).toMatchObject({ status: "invalid" });
  expect(line(count.done?.csv?.lines, 3)).toMatchObject({ status: "applied" });
});

it("never runs or stores a formula: a text value a spreadsheet would run is refused", async () => {
  const csv = 'Mark,Note\nB-1,"=HYPERLINK(""x"")"\nB-3,+1+2\nB-4,@SUM(A1)\nB-2,-cmd\n';
  const { done, after, error } = await stage(model, { csv, match: SPEC.match, columns: [{ csv: "Note", column: "note" }], apply: [2, 3, 4, 5] });
  expect(error).toBeUndefined();
  expect(done?.csv?.lines.map((l) => l.status)).toEqual(["invalid", "invalid", "invalid", "invalid"]);
  expect(line(done?.csv?.lines, 2)?.cells[0]?.reason).toMatch(/formula/);
  expect(after).toBe(model);
});

it("refuses a type column before staging any line", async () => {
  const csv = "Mark,Rating\nB-1,9 kW\n";
  expect((await stage(model, { csv, match: SPEC.match, columns: [{ csv: "Rating", column: "rating" }], apply: [2] })).error).toMatch(/type value/);
});

it("stops, in words, on a mapping or a CSV it cannot read", async () => {
  expect((await stage(model, { ...SPEC, columns: [{ csv: "Width", column: "run_length", unit: "m" }] })).error).toMatch(/no heading "Width"/);
  expect((await stage(model, { ...SPEC, columns: [{ csv: "Length", column: "nope", unit: "m" }] })).error).toMatch(/no column "nope"/);
  expect((await stage(model, { ...SPEC, apply: [1] })).error).toMatch(/Line 1 is not a data line/);
  expect((await stage(model, { ...SPEC, columns: [{ csv: "Note", column: "note", unit: "m" }] })).error).toMatch(/not a quantity column/);
  expect((await stage(model, { ...SPEC, csv: CSV.replace("Mark,Length,Unit,Note", "Mark,Length,Unit,Length") })).error).toMatch(/More than one CSV column/);
  expect((await stage(model, { ...SPEC, columns: [SPEC.columns[0]!, { csv: "Length", column: "Run length", unitFrom: "Unit" }] })).error).toMatch(/mapped twice/);
  expect((await stage(model, { ...SPEC, columns: [{ csv: "Length", column: "run_length", unit: "m", unitFrom: "Unit" }] })).error).toMatch(/not both/);
  expect((await stage(model, { ...SPEC, csv: 'Mark,Note\nB-1,"open\n' })).error).toMatch(/never closes/);
  expect((await stage(model, { ...SPEC, csv: "x".repeat(256 * 1024 + 1) })).error).toMatch(/larger than 256 KB/);
});

it("requires an exact key and reports the prior value of a deliberately blank cell", async () => {
  const csv = 'Mark,Length,Unit,Note\n" B-1",2,m,wrong part\nB-2,3,m," "\n"  ",4,m,no mark\n';
  const { done, after, error } = await stage(model, { ...SPEC, csv, apply: [2, 3, 4] });
  expect(error).toBeUndefined();
  expect(line(done?.csv?.lines, 2)).toMatchObject({ key: " B-1", status: "no_row" });
  expect(line(done?.csv?.lines, 3)?.cells[1]).toMatchObject({ supplied: " ", status: "blank", priorValue: "original" });
  expect(line(done?.csv?.lines, 4)?.status).toBe("blank_key");
  expect(values(after, "p1")).toEqual(values(model, "p1"));
  expect(values(after, "p2")).toEqual({ ...values(model, "p2"), run_length: 3000 });
});

it("never reads part of a number from the unit column or infers a missing length unit", async () => {
  const csv = "Mark,Length,Unit,Note\nB-1,2,1/2 in,no write\nB-2,1e3/2,,no write\nB-3,2 1/2,in,valid fraction\n";
  const { done, after, error } = await stage(model, { ...SPEC, csv, apply: [2, 3, 4] });
  expect(error).toBeUndefined();
  expect(done?.csv?.lines.map((l) => l.status)).toEqual(["invalid", "invalid", "applied"]);
  expect(values(after, "p1")).toEqual(values(model, "p1"));
  expect(values(after, "p2")).toEqual(values(model, "p2"));
  expect(values(after, "p3").run_length).toBeCloseTo(63.5, 6);
});

it("refuses unknown CSV fill options, including nested match and value maps", async () => {
  const spec = { ...SPEC, applyAll: true };
  const match = { ...SPEC.match, ignoreCase: true };
  const note = { ...SPEC.columns[1]!, untiFrom: "Unit" };
  expect((await stage(model, spec)).error).toMatch(/applyAll/);
  expect((await stage(model, { ...SPEC, match })).error).toMatch(/ignoreCase/);
  expect((await stage(model, { ...SPEC, columns: [note] })).error).toMatch(/untiFrom/);
});

it("keeps explicit typed edits available with the schedule writer's type and instance scopes", async () => {
  const script = defineScript({
    kind: "layout", reads: { kinds: ["part", "part_type", "view"] }, parameters: {},
    run(ctx) {
      const row = documents.scheduleRows(ctx, "sched").rows.find((r) => r.element === "p1");
      if (!row) throw new Error("Missing B-1");
      ctx.report("Edited", documents.editScheduleCells(ctx, "sched", [
        { row: row.key, column: "rating", value: 9000 },
        { row: row.key, column: "note", value: "B-1 only" },
      ]));
    },
  });
  const result = await execute(model, script);
  if (result.kind !== "edits") throw new Error("Expected a typed edit");
  expect(result.report?.[0]?.value).toMatchObject({ edited: 2, scopes: ["type", "instance"], confirm: [expect.stringMatching(/Changes all 6 parts/)] });
  let after: ModelState | undefined;
  const checked = checkScriptOutput(model, result, { ...actorScope, onAfterEdits(m) { after = m; } });
  expect(checked.ok).toBe(true);
  expect(values(after, "p1").note).toBe("B-1 only");
  expect(values(after, "p2").note).toBe("original");
  expect(after?.elements[TYPE]).toMatchObject({ definition: { typeValues: { rating: 9 } } });
});

it("restores the whole fill if a script catches a later parameter refusal", async () => {
  const script = defineScript({
    kind: "layout", reads: { kinds: ["part", "part_type", "view"] }, parameters: {},
    run(ctx) {
      let caught = false;
      try {
        documents.editScheduleCells(ctx, "sched", {
          csv: "Mark,Note,Length\nB-1,first accepted,1\nB-2,before refusal,-2",
          match: SPEC.match,
          columns: [{ csv: "Note", column: "note" }, { csv: "Length", column: "run_length", unit: "m" }],
          apply: [2, 3],
        });
      } catch {
        caught = true;
      }
      const rows = documents.scheduleRows(ctx, "sched").rows.filter((r) => r.element === "p1" || r.element === "p2");
      ctx.report("After refusal", { caught, notes: rows.map((r) => r.cells.note), lengths: rows.map((r) => r.cells.run_length) });
    },
  });
  const result = await execute(model, script);
  if (result.kind !== "edits") throw new Error("Expected a report");
  expect(result.report?.[0]?.value).toEqual({ caught: true, notes: ["original", "original"], lengths: [null, null] });
  expect(result.batches).toEqual([]);
});

it("cannot treat a duplicate mark as unique on a level-scoped all-records read", async () => {
  const spec = { ...SPEC, csv: "Mark,Note\nB-5,ambiguous", columns: [{ csv: "Note", column: "note" }], apply: [2] };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      try {
        ctx.report("result", documents.editScheduleCells(ctx, "sched", spec));
      } catch (error) {
        ctx.report("refusal", error instanceof Error ? error.message : String(error));
      }
    },
  });
  const elements = { ...model.elements };
  delete elements.p6;
  delete elements.upper;
  const slice = sliceModel({ ...model, elements }, script.manifest.reads, [], SERVER_FEATURES, {}, { areaOnly: true });
  expect(slice).toMatchObject({ areaOnly: true, complete: true, reads: { all: true } });
  const partial = await runScript(script, { slice, values: {}, scriptHash: "level-scoped" });
  const complete = await execute(model, script);
  if (partial.kind !== "edits" || complete.kind !== "edits") throw new Error("Expected CSV reports");
  expect(complete.report?.[0]?.value).toMatchObject({ edited: 0, csv: { counts: { several_rows: 1 } } });
  expect(complete.batches).toEqual([]);
  expect(partial.report?.[0]).toMatchObject({ label: "refusal", value: expect.stringMatching(/without a level or zone/i) });
  expect(partial.batches).toEqual([]);
});

it("protects the match writer and prevents duplicate writes through aliases", async () => {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const attempt = (key: string, ref: string, other?: string) => {
        try {
          documents.editScheduleCells(ctx, "aliases", {
            csv: "Key,New,Also\nB-1,replacement,different",
            match: { csv: "Key", column: key },
            columns: [{ csv: "New", column: ref }, ...(other ? [{ csv: "Also", column: other }] : [])],
            apply: [2],
          });
          return "accepted";
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      };
      const forward = attempt("mark", "mark_copy");
      const reverse = attempt("Second mark", "mark");
      const duplicate = attempt("mark", "note", "note_copy");
      const first = documents.scheduleRows(ctx, "aliases").rows.find((row) => row.element === "p1");
      ctx.report("after", { forward, reverse, duplicate, mark: first?.cells.mark, note: first?.cells.note });
    },
  });
  const result = await execute(model, script);
  if (result.kind !== "edits") throw new Error("Expected a report");
  expect(result.report?.[0]?.value).toMatchObject({
    forward: expect.stringMatching(/matched by/), reverse: expect.stringMatching(/matched by/),
    duplicate: expect.stringMatching(/mapped twice/), mark: "B-1", note: "original",
  });
  expect(result.batches).toEqual([]);
});

describe("expectedCsvHash digest pinning", () => {
  it("returns a deterministic sha384 csvHash on the receipt and accepts matching sha384 and sha512 pins", async () => {
    const expectedSha384 = scheduleCsvHash(CSV);
    expect(expectedSha384).toMatch(/^sha384:[a-f0-9]{96}$/);

    const unpinned = await stage(model, SPEC);
    expect(unpinned.error).toBeUndefined();
    expect(unpinned.done?.csv?.csvHash).toBe(expectedSha384);

    const pinned384 = await stage(model, { ...SPEC, expectedCsvHash: expectedSha384 });
    expect(pinned384.error).toBeUndefined();
    expect(pinned384.done?.csv?.csvHash).toBe(expectedSha384);
    expect(pinned384.done?.edited).toBe(2);
    expect(values(pinned384.after, "p1")).toMatchObject({ run_length: 2500, note: "checked on site" });

    const expectedSha512 = contentDigestOfSync(utf8Bytes(CSV), "sha512");
    const pinned512 = await stage(model, { ...SPEC, expectedCsvHash: expectedSha512 });
    expect(pinned512.error).toBeUndefined();
    expect(pinned512.done?.csv?.csvHash).toBe(expectedSha384);
    expect(pinned512.done?.edited).toBe(2);
  });

  it("refuses any 1-byte, cell, whitespace, line-ending or BOM change with zero staged edits", async () => {
    const pinned = scheduleCsvHash(CSV);
    const variants: readonly [string, string][] = [
      ["cell value change", CSV.replace("2.5", "2.6")],
      ["trailing space", `${CSV} `],
      ["line ending change", CSV.replace(/\r\n/g, "\n")],
      ["leading BOM", `\uFEFF${CSV}`],
      ["swapped headings", "WrongHeading,Other\nX,1\n"],
    ];
    for (const [label, altered] of variants) {
      const actual = scheduleCsvHash(altered);
      const res = await stage(model, { ...SPEC, csv: altered, expectedCsvHash: pinned });
      expect(res.error).toBeDefined();
      expect(res.error).toContain(pinned);
      expect(res.error).toContain(actual);
      expect(res.done).toBeUndefined();
      expect(res.after).toBeUndefined();
      // Confirm via a script that catches the refusal that zero edits were staged.
      const script = defineScript({
        kind: "layout", reads: { kinds: ["part", "part_type", "view"] }, parameters: {},
        run(ctx) {
          try {
            documents.editScheduleCells(ctx, "sched", { ...SPEC, csv: altered, expectedCsvHash: pinned });
            ctx.report(label, "accepted");
          } catch (error) {
            ctx.report(label, error instanceof Error ? error.message : String(error));
          }
        },
      });
      const out = await execute(model, script);
      if (out.kind !== "edits") throw new Error("Expected edits result");
      expect(out.batches).toEqual([]);
      expect(out.report?.[0]?.value).toContain(pinned);
    }
  });

  it("refuses malformed, bare, uppercase, or forbidden-algorithm expectedCsvHash values before staging edits", async () => {
    const sha256Pin = contentDigestOfSync(utf8Bytes(CSV), "sha256");
    const sha384Pin = scheduleCsvHash(CSV);
    const badPins: readonly [string, unknown, RegExp][] = [
      ["empty string", "", /sha384:<96 hex> or sha512:<128 hex>/],
      ["bare hex without prefix", sha384Pin.slice("sha384:".length), /sha384:<96 hex> or sha512:<128 hex>/],
      ["uppercase hex", sha384Pin.toUpperCase(), /sha384:<96 hex> or sha512:<128 hex>/],
      ["truncated sha384", sha384Pin.slice(0, -2), /sha384:<96 hex> or sha512:<128 hex>/],
      ["md5 prefix", `md5:${"a".repeat(32)}`, /sha384:<96 hex> or sha512:<128 hex>/],
      ["sha1 prefix", `sha1:${"a".repeat(40)}`, /sha384:<96 hex> or sha512:<128 hex>/],
      ["sha256 pin", sha256Pin, /sha256 is not accepted/],
      ["non-string", 12345, /sha384:<96 hex> or sha512:<128 hex>/],
    ];
    for (const [, pin, pattern] of badPins) {
      const res = await stage(model, { ...SPEC, expectedCsvHash: pin as string });
      expect(res.error).toMatch(pattern);
      expect(res.done).toBeUndefined();
      expect(res.after).toBeUndefined();
    }
  });
});
