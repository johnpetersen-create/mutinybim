/**
 * @jest-environment node
 *
 * #2320: a dry run of the CSV fill. documents.previewScheduleCsv reads and
 * matches every line as editScheduleCells would, writes nothing, and lists the
 * lines that would write so a script can choose from them.
 */
import { executeCommand, commandSchema, withUpgradePolicy, DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { scheduleCsvHash, scheduleV1ToV2 } from "@permitzip/bim-kernel/schedules";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, documents, equipment, parts, runScript, sliceModel, units, type ScheduleCellEditResult, type ScheduleCsvCheck, type ScheduleCsvCheckSpec, type ScriptDefinition } from "../src";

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

/** Runs the dry run, then (with `fill`) the fill on its ready lines, in one script. */
async function run(model: ModelState, spec: ScheduleCsvCheckSpec, fill = false) {
  const script = defineScript({
    kind: "layout", reads: { kinds: ["part", "part_type", "view"] }, parameters: {},
    run(ctx) {
      const check = documents.previewScheduleCsv(ctx, "sched", spec);
      ctx.report("Check", check);
      if (fill) ctx.report("Fill", documents.editScheduleCells(ctx, "sched", { ...spec, apply: check.ready }));
    },
  });
  let result: Awaited<ReturnType<typeof execute>>;
  try {
    result = await execute(model, script);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  if (result.kind !== "edits") return { error: JSON.stringify(result) };
  const check = result.report?.[0]?.value as ScheduleCsvCheck;
  const done = result.report?.[1]?.value as ScheduleCellEditResult | undefined;
  if (result.batches.length === 0) return { check, done, after: model, batches: 0 };
  let after: ModelState | undefined;
  const checked = checkScriptOutput(model, result, { ...actorScope, onAfterEdits(m) { after = m; } });
  if (!checked.ok) return { error: JSON.stringify(checked) };
  return { check, done, after, batches: result.batches.length };
}

const CSV = [
  "Mark,Length,Unit,Note",
  "B-1,2.5,m,checked on site",
  "B-3,96,in,second visit",
  "B-4,3,,no unit",
  "B-9,1,m,no such mark",
  "B-5,1,m,two parts",
  "B-7,4,m,first",
  "B-7,5,m,again",
  ",1,m,no mark",
  "B-2,,,",
].join("\r\n");

const SPEC: ScheduleCsvCheckSpec = {
  csv: CSV,
  match: { csv: "Mark", column: "mark" },
  columns: [{ csv: "Length", column: "run_length", unitFrom: "Unit" }, { csv: "Note", column: "note" }],
};

const values = (m: ModelState | undefined, id: string) => (m?.elements[id] as unknown as { values: Record<string, unknown> }).values;

let model: ModelState;
beforeAll(async () => { model = await setup(); });

it("gives every line the status it would have if chosen, and writes nothing", async () => {
  const { check, after, batches, error } = await run(model, SPEC);
  expect(error).toBeUndefined();
  expect(batches).toBe(0);
  expect(after).toBe(model);
  expect(check?.lines.map((l) => [l.line, l.key, l.status])).toEqual([
    [2, "B-1", "ready"],
    [3, "B-3", "ready"],
    [4, "B-4", "invalid"],
    [5, "B-9", "no_row"],
    [6, "B-5", "several_rows"],
    [7, "B-7", "duplicate_key"],
    [8, "B-7", "duplicate_key"],
    [9, "", "blank_key"],
    [10, "B-2", "nothing_to_apply"],
  ]);
  expect(check?.ready).toEqual([2, 3]);
  expect(check?.counts).toEqual({ ready: 2, blank_key: 1, duplicate_key: 2, no_row: 1, several_rows: 1, invalid: 1, nothing_to_apply: 1 });
  expect(check?.mapping).toEqual({ match: SPEC.match, columns: SPEC.columns });
  // The bare length says why, and a ready line shows the value it would write and the row's value now.
  expect(check?.lines[2]?.cells[0]).toMatchObject({ supplied: "3", status: "invalid", reason: expect.stringMatching(/Say which unit/) });
  expect(check?.lines[1]?.cells[0]).toMatchObject({ supplied: "96", unit: "in", priorValue: null, status: "applies" });
  expect(check?.lines[1]?.cells[0]?.value).toBeCloseTo(2.4384, 9);
});

it("fills exactly the ready lines when they are passed back as apply", async () => {
  const { check, done, after, error } = await run(model, SPEC, true);
  expect(error).toBeUndefined();
  expect(done?.edited).toBe(2);
  expect(done?.csv?.lines.filter((l) => l.status === "applied").map((l) => l.line)).toEqual(check?.ready);
  expect(values(after, "p1")).toMatchObject({ run_length: 2500, note: "checked on site" });
  expect(values(after, "p3").run_length).toBeCloseTo(2438.4, 6);
  for (const id of ["p2", "p4", "p5", "p6"]) expect(values(after, id)).toEqual(values(model, id));
});

it("refuses an apply list and unknown options, since a dry run chooses nothing", async () => {
  const withApply = await run(model, { ...SPEC, apply: [2] } as ScheduleCsvCheckSpec);
  expect(withApply.error).toMatch(/takes no apply list/);
  const unknown = await run(model, { ...SPEC, dryRun: true } as ScheduleCsvCheckSpec);
  expect(unknown.error).toMatch(/dryRun/);
});

it("refuses a CSV it can't read, as the fill does", async () => {
  const quoted = await run(model, { ...SPEC, csv: 'Mark,Length,Unit,Note\nB-1,"2.5,m,open quote' });
  expect(quoted.error).toBeDefined();
  const missing = await run(model, { ...SPEC, match: { csv: "Tag", column: "mark" } });
  expect(missing.error).toMatch(/no heading "Tag"/);
});

it("rejects out-of-range parameters before selecting lines and fills the valid row", async () => {
  const { check, done, after, error } = await run(model, {
    ...SPEC, csv: "Mark,Length,Unit,Note\nB-1,-2,m,refused\nB-3,2,m,ok",
  }, true);
  expect(error).toBeUndefined();
  expect(check?.lines[0]?.status).toBe("invalid");
  expect(check?.ready).toEqual([3]);
  expect(done?.csv?.lines.filter((line) => line.status === "applied").map((line) => line.line)).toEqual([3]);
  expect(values(after, "p1")).toEqual(values(model, "p1"));
  expect(values(after, "p3")).toMatchObject({ run_length: 2000, note: "ok" });
});

it("previews only unlocked lines even when the script does not read organization records", async () => {
  const lock = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse({
    type: "set_element_locks", ids: ["p2"], locked: true,
  })));
  if (!lock.ok) throw new Error(lock.error.message);
  const spec = { ...SPEC, csv: "Mark,Length,Unit,Note\nB-2,2,m,held\nB-3,3,m,free" };
  expect((await run(model, spec)).check?.ready).toEqual([2, 3]);
  const { check, error, after } = await run(lock.model, spec, true);
  expect(error).toBeUndefined();
  expect(check?.lines[0]?.cells[0]?.reason).toMatch(/locked/);
  expect(check?.ready).toEqual([3]);
  expect(values(after, "p2")).toEqual(values(model, "p2"));
  expect(values(after, "p3")).toMatchObject({ run_length: 3000, note: "free" });
});

it("returns csvHash on dry runs and verifies expectedCsvHash on both preview and fill", async () => {
  const { check, done, after, error } = await run(model, SPEC, true);
  expect(error).toBeUndefined();
  expect(check?.csvHash).toBe(scheduleCsvHash(CSV));
  expect(done?.csv?.csvHash).toBe(check?.csvHash);
  expect(values(after, "p1")).toMatchObject({ run_length: 2500, note: "checked on site" });

  // Pinning previewScheduleCsv itself accepts the exact copy and refuses any change.
  const verifiedPreview = await run(model, { ...SPEC, expectedCsvHash: check?.csvHash });
  expect(verifiedPreview.error).toBeUndefined();
  expect(verifiedPreview.batches).toBe(0);
  expect(verifiedPreview.check?.csvHash).toBe(check?.csvHash);

  const altered = CSV.replace("checked on site", "edited after review");
  const refusedPreview = await run(model, { ...SPEC, csv: altered, expectedCsvHash: check?.csvHash });
  expect(refusedPreview.error).toContain(check?.csvHash);
  expect(refusedPreview.error).toContain(scheduleCsvHash(altered));
  expect(refusedPreview.check).toBeUndefined();
});
