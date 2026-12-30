/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asElementId, DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, documents, jsonBytes, runScript, sliceModel, units, type RoomProgramComparison, type RoomProgramSpec, type ScriptDefinition } from "../src";
import { readScheduleTable } from "../src/kit-documents";
import { compareRoomProgram } from "../src/kit-room-program";

const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });
const use = (useId: string) => ({ libraryId: "builtin:space-uses", useId });
const office = use("office_space");
const meeting = use("conference_meeting");
const area = (m2: number) => units.of("area", m2, "m2");
const targets = [
  { use: office, requiredCount: 2, targetAreaPerSpace: area(18) },
  { use: meeting, requiredCount: 1, targetAreaPerSpace: area(15) },
] as const;
const spec = (actualSpaceIds: string[], rows: RoomProgramSpec["targets"] = targets): RoomProgramSpec =>
  ({ name: "Annex brief, reviewed", targets: rows, actualSpaceIds });

async function seed(): Promise<ModelState> {
  const empty: ModelState = { modelId: "room-program", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const m = units.m;
      const rect = (x0: number, x1: number, y1: number) => [{ x: m(x0), y: m(0) }, { x: m(x1), y: m(0) }, { x: m(x1), y: m(y1) }, { x: m(x0), y: m(y1) }];
      const level = building.level(ctx, { name: "Level 1", elevation: m(0) });
      building.space(ctx, { id: "office", level, number: "101", name: "Same displayed name", use: office.useId, outline: rect(0, 5, 4) });
      building.space(ctx, { id: "meeting", level, number: "102", name: "Same displayed name", use: meeting.useId, outline: rect(5, 9, 3) });
      building.space(ctx, { id: "firm-space", level, number: "103", name: "Same displayed name", use: { libraryId: "firm:space-program", useId: office.useId, name: "Office space" }, outline: rect(9, 14, 3) });
      building.space(ctx, { id: "untyped", level, number: "104", name: "Office space", outline: rect(14, 19, 3) });
      building.space(ctx, { id: "undrawn", level, number: "105", name: "Not drawn", use: office.useId });
      building.room(ctx, { id: "architectural-room", level, number: "106", name: "Office space", outline: rect(19, 24, 5) });
    },
  });
  let built: ModelState | undefined;
  const checked = checkScriptOutput(empty, await execute(empty, script), { features: SERVER_FEATURES, pictures: false, onAfterEdits(model) { built = model; } });
  if (!checked.ok || !built) throw new Error("The program fixture did not build.");
  return built;
}

async function run(model: ModelState, comparison: RoomProgramSpec, readIds = comparison.actualSpaceIds): Promise<RoomProgramComparison> {
  const script = defineScript({
    kind: "layout",
    reads: { ids: [...readIds] },
    parameters: {},
    run(ctx) { ctx.report("Reviewed room program", building.roomProgramComparison(ctx, comparison)); },
  });
  const output = await execute(model, script);
  if (output.kind !== "edits") throw new Error("Expected an edit-capable script's reports.");
  expect(output.batches).toEqual([]);
  const result = output.report?.[0]?.value;
  if (!result) throw new Error("No room program report.");
  return result as RoomProgramComparison;
}

let model: ModelState;
beforeAll(async () => { model = await seed(); });

it("compares required counts and each known area using IDs, not matching display names or the wider model", async () => {
  const result = await run(model, spec(["office", "meeting", "office", "firm-space"]));
  expect(result).toMatchObject({
    name: "Annex brief, reviewed", scope: "supplied_spaces_only", status: "compared", suppliedCount: 3, unclassifiedCount: 0, outsideProgramCount: 1,
    rows: [
      { use: office, requiredCount: 2, actualCount: 1, countDifference: -1, measuredPlanArea: area(20) },
      { use: meeting, requiredCount: 1, actualCount: 1, countDifference: 0, measuredPlanArea: area(12) },
    ],
    spaces: [
      { spaceId: "office", status: "measured", planArea: area(20), differenceFromTarget: area(2) },
      { spaceId: "meeting", status: "measured", planArea: area(12), differenceFromTarget: area(-3) },
      { spaceId: "firm-space", status: "outside_program", use: { libraryId: "firm:space-program", useId: office.useId } },
    ],
  });
});

it("keeps a missing program count or area separate from a known comparison", async () => {
  const result = await run(model, spec(["office", "meeting"], [{ use: office, requiredCount: 1 }, { use: meeting, targetAreaPerSpace: area(15) }]));
  expect(result).toMatchObject({
    status: "partial",
    rows: [
      { use: office, requiredCount: 1, targetAreaPerSpace: null, actualCount: 1, countDifference: 0 },
      { use: meeting, requiredCount: null, actualCount: 1, countDifference: null },
    ],
    spaces: [{ spaceId: "office", differenceFromTarget: null }, { spaceId: "meeting", differenceFromTarget: area(-3) }],
  });
});

it("retains measured evidence but does not assign an unread or untyped space by its name", async () => {
  const result = await run(model, spec(["office", "meeting", "untyped", "architectural-room"]), ["office", "untyped", "architectural-room"]);
  expect(result).toMatchObject({
    status: "partial", unclassifiedCount: 3,
    rows: [
      { use: office, actualCount: null, countDifference: null, measuredCount: 1, measuredPlanArea: area(20) },
      { use: meeting, actualCount: null, countDifference: null, measuredCount: 0, measuredPlanArea: null },
    ],
    spaces: [
      { spaceId: "meeting", status: "not_checked", reason: "unread" },
      { spaceId: "untyped", status: "not_checked", reason: "no_use" },
      { spaceId: "architectural-room", status: "not_checked", reason: "not_a_space" },
      { spaceId: "office", status: "measured" },
    ],
  });
});

it("an opened or undrawn model space makes only its own use partial", async () => {
  const prior = model.elements.office;
  if (prior?.kind !== "space" || prior.bounds.kind !== "outline" || !prior.levelId) throw new Error("No office fixture.");
  const stale: ModelState = { ...model, elements: {
    ...model.elements,
    office: {
      ...prior,
      bounds: { kind: "bounded", outline: prior.bounds.outline, boundary: [], seed: { x: 2000, y: 2000 }, levelId: prior.levelId, open: { near: { x: 0, y: 0 } } },
    },
  } };
  expect(await run(stale, spec(["office", "undrawn", "meeting"]))).toMatchObject({
    status: "partial", unclassifiedCount: 0,
    rows: [{ use: office, actualCount: null, measuredPlanArea: null, uncheckedForUse: 2 }, { use: meeting, actualCount: 1, countDifference: 0 }],
    spaces: [{ spaceId: "office", reason: "open_boundary" }, { spaceId: "undrawn", reason: "unplaced" }, { spaceId: "meeting", planArea: area(12) }],
  });
});

it("does not mistake an empty selection for a known zero", async () => {
  expect(await run(model, spec([]))).toMatchObject({ status: "partial", suppliedCount: 0, rows: [{ actualCount: null }, { actualCount: null }] });
  expect(await run(model, spec(["firm-space"]))).toMatchObject({ status: "compared", rows: [{ actualCount: 0, countDifference: -2 }, { actualCount: 0, countDifference: -1 }] });
});

it("keeps an aggregate or unreviewed detection out of placed-space evidence", async () => {
  const wrapped = model.elements.office, detected = model.elements.meeting, source = model.elements["architectural-room"];
  if (wrapped?.kind !== "space" || detected?.kind !== "space" || source?.kind !== "room") throw new Error("No space fixtures.");
  const uncertain: ModelState = { ...model, elements: {
    ...model.elements,
    office: { ...wrapped, bounds: { kind: "rooms", roomIds: [source.id] } },
    meeting: { ...detected, origin: { kind: "detected", detector: "test", confidence: 0.8, accepted: false } },
  } };
  expect(await run(uncertain, spec(["office", "meeting"]))).toMatchObject({
    status: "partial", rows: [{ actualCount: null, measuredPlanArea: null }, { actualCount: null, measuredPlanArea: null }],
    spaces: [{ spaceId: "office", reason: "unsupported_bounds" }, { spaceId: "meeting", reason: "unreviewed_detection" }],
  });
});

it("refuses duplicate targets or values in the wrong units", async () => {
  await expect(run(model, spec(["office"], [targets[0], targets[0]]))).rejects.toThrow("appears twice");
  await expect(run(model, spec(["office"], [{ use: office, requiredCount: 1.5 }]))).rejects.toThrow("whole number, 0 or more");
  await expect(run(model, spec(["office"], [{ use: office, targetAreaPerSpace: units.m(18) }]))).rejects.toThrow("positive area per space");
});

it("keeps exact tallies when detailed evidence has to fit a script report", () => {
  const sample = model.elements.office;
  if (sample?.kind !== "space") throw new Error("No office fixture.");
  const ids = Array.from({ length: 64 }, (_, i) => `space-${i}-${"😀".repeat(90)}`);
  const report = compareRoomProgram(spec(ids, [targets[0]]), () => sample);
  expect(report.rows[0]).toMatchObject({ actualCount: 64, countDifference: 62, measuredPlanArea: area(1280) });
  expect(report.omittedSpaceDetails).toBeGreaterThan(0);
  expect(report.spaces.length + report.omittedSpaceDetails).toBe(64);
  expect(jsonBytes([{ label: "Reviewed room program", value: report }])).toBeLessThan(16 * 1024);
});

it("refuses an option it does not read", async () => {
  await expect(run(model, { ...spec(["office"]), actualSpaceIDs: ["office"] } as never)).rejects.toThrow("actualSpaceIDs");
  await expect(run(model, spec(["office"], [{ use: office, required: 2 } as never]))).rejects.toThrow("required");
  await expect(run(model, { name: "Missing source", actualSpaceIds: ["office"] })).rejects.toThrow("exactly one of");
  await expect(run(model, { name: "Both sources", targets, table: "use,count\noffice_space,1", actualSpaceIds: ["office"] })).rejects.toThrow("exactly one of");
});

it("reads a brief from pasted CSV, TSV, and Markdown tables with explicit or heading units", async () => {
  const csv = [
    "use,count,target_area",
    "office_space,2,18 m2",
    "conference_meeting,1,15 m2",
  ].join("\n");
  const fromCsv = await run(model, { name: "CSV brief", table: csv, actualSpaceIds: ["office", "meeting"] });
  expect(fromCsv).toMatchObject({
    name: "CSV brief",
    status: "compared",
    briefSource: { kind: "table", format: "csv" },
    briefRows: [
      { row: 2, status: "ok", use: office },
      { row: 3, status: "ok", use: meeting },
    ],
    rows: [
      { use: office, requiredCount: 2, actualCount: 1, countDifference: -1, measuredPlanArea: area(20) },
      { use: meeting, requiredCount: 1, actualCount: 1, countDifference: 0, measuredPlanArea: area(12) },
    ],
    spaces: [
      { spaceId: "office", status: "measured", differenceFromTarget: area(2) },
      { spaceId: "meeting", status: "measured", differenceFromTarget: area(-3) },
    ],
  });

  // TSV with heading unit (ft2) and bare numeric areas.
  const tsv = [
    "Space Use\tQty\tTarget Area (ft2)",
    "office_space\t2\t193.750387",
    "conference_meeting\t1\t161.458656",
  ].join("\n");
  const fromTsv = await run(model, { name: "TSV brief", table: tsv, actualSpaceIds: ["office", "meeting"] });
  expect(fromTsv).toMatchObject({ status: "compared", briefSource: { kind: "table", format: "tsv" } });
  expect(fromTsv.rows[0]?.targetAreaPerSpace?.value).toBeCloseTo(18, 3);
  expect(fromTsv.rows[1]?.targetAreaPerSpace?.value).toBeCloseTo(15, 3);

  // Markdown pipe table with explicit column mapping and custom library.
  const md = [
    "| Room Type | Lib | Rooms | Size |",
    "| --- | --- | ---: | ---: |",
    "| office_space | firm:space-program | 1 | 15 |",
  ].join("\n");
  const fromMd = await run(model, {
    name: "Markdown brief",
    table: { text: md, areaUnit: "m2", columns: { use: "Room Type", library: "Lib", count: "Rooms", area: "Size" } },
    actualSpaceIds: ["firm-space"],
  });
  expect(fromMd).toMatchObject({
    status: "compared",
    briefSource: { kind: "table", format: "markdown" },
    rows: [{ use: { libraryId: "firm:space-program", useId: "office_space" }, requiredCount: 1, actualCount: 1, countDifference: 0, measuredPlanArea: area(15) }],
  });
});

it("fails closed on invalid or unmapped rows in a pasted table without guessing", async () => {
  const dirtyCsv = [
    "use,count,target_area",
    "office_space,2,18 m2",
    ",1,10 m2",
    "not_a_real_use,1,10 m2",
    "office_space,3,20 m2",
    "conference_meeting,1.5,15 m2",
    "storage,1,200",
    "toilet_public,1,15 m",
    "=SUM(B2:B3),1,10 m2",
  ].join("\n");
  const res = await run(model, { name: "Dirty CSV brief", table: dirtyCsv, actualSpaceIds: ["office"] });
  expect(res).toMatchObject({
    status: "partial",
    briefSource: { kind: "table", format: "csv" },
    rows: [{ use: office, requiredCount: 2, actualCount: 1, countDifference: -1 }],
    briefRows: [
      { row: 2, status: "ok", use: office },
      { row: 3, status: "missing_use" },
      { row: 4, status: "unknown_use", rawUse: "not_a_real_use" },
      { row: 5, status: "duplicate_use", use: office },
      { row: 6, status: "invalid_count", use: meeting },
      { row: 7, status: "missing_area_unit", use: use("storage") },
      { row: 8, status: "invalid_area", use: use("toilet_public") },
      { row: 9, status: "formula_rejected" },
    ],
  });
  await expect(run(model, { name: "No use col", table: "name,count\nOffice,2", actualSpaceIds: ["office"] })).rejects.toThrow("no \"use\" column");
  await expect(run(model, { name: "Conflict unit", table: { text: "use,area (m2)\noffice_space,18", areaUnit: "ft2" }, actualSpaceIds: ["office"] })).rejects.toThrow("conflicts with column heading");
  await expect(run(model, { name: "Bad table opt", table: { text: "use,count\noffice_space,1", extra: true } as never, actualSpaceIds: ["office"] })).rejects.toThrow("extra");
});

it("reads a brief from a model static schedule by ID or name, and refuses unread views", async () => {
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["space", "view"] },
    parameters: {},
    run(ctx) {
      const sched = documents.staticTable(ctx, {
        name: "Clinic brief schedule",
        columns: [
          { key: "use", label: "Space Use" },
          { key: "count", label: "Required Count" },
          { key: "area", label: "Target Area (m2)" },
        ],
        rows: [
          { use: "office_space", count: 2, area: 18 },
          { use: "conference_meeting", count: 1, area: 15 },
        ],
      });
      ctx.report("By ID", building.roomProgramComparison(ctx, { schedule: sched, actualSpaceIds: ["office", "meeting"] }));
      ctx.report("By Name", building.roomProgramComparison(ctx, { schedule: "Clinic brief schedule", actualSpaceIds: ["office", "meeting"] }));
    },
  });
  const output = await execute(model, script);
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  const byId = output.report?.find((r) => r.label === "By ID")?.value as RoomProgramComparison;
  const byName = output.report?.find((r) => r.label === "By Name")?.value as RoomProgramComparison;
  for (const r of [byId, byName]) {
    expect(r).toMatchObject({
      name: "Clinic brief schedule",
      status: "compared",
      briefSource: { kind: "schedule", viewName: "Clinic brief schedule" },
      briefRows: [
        { row: 1, status: "ok", use: office },
        { row: 2, status: "ok", use: meeting },
      ],
      rows: [
        { use: office, requiredCount: 2, actualCount: 1, countDifference: -1, measuredPlanArea: area(20) },
        { use: meeting, requiredCount: 1, actualCount: 1, countDifference: 0, measuredPlanArea: area(12) },
      ],
    });
  }

  // Persist the static table into a model, then run a script that does NOT read views -> refused.
  let withSchedule: ModelState | undefined;
  const checked = checkScriptOutput(model, output, { features: SERVER_FEATURES, pictures: false, onAfterEdits(m) { withSchedule = m; } });
  if (!checked.ok || !withSchedule) throw new Error("Expected schedule fixture to apply.");
  await expect(run(withSchedule, { schedule: "Clinic brief schedule", actualSpaceIds: ["office"] }, ["office"])).rejects.toThrow("reads.kinds");
});

describe("room brief import safeguards", () => {
  const review = (table: NonNullable<RoomProgramSpec["table"]>) =>
    run(model, { name: "Office", table, actualSpaceIds: ["office"] });

  it.each([
    ["CSV", "use,count,area (ft2)\noffice_space,1,1,250"],
    ["TSV", "use\tcount\tarea (ft2)\noffice_space\t1\t1\t250"],
    ["Markdown", "|use|count|area (ft2)|\n|---|---|---|\n|office_space|1|1|250|"],
  ])("refuses surplus %s cells before they can shift the area", async (_format, text) => {
    await expect(review(text)).rejects.toThrow(/4 cells.*3 columns/);
  });

  it("reads a correctly quoted area and incomplete targets without guessing", async () => {
    const result = await review('use,count,area (ft2)\noffice_space,1,"1,250"\nconference_meeting,1,');
    expect(result.status).toBe("partial");
    expect(result.rows[0]?.targetAreaPerSpace?.value).toBeCloseTo(116.1288, 6);
    expect(result.rows[1]?.targetAreaPerSpace).toBeNull();
  });

  it.each<[string, number]>([["1e2", 100], ["19 1/2", 19.5]])("requires a unit for %s and applies an explicit ft2 heading", async (text, amount) => {
    const unspecified = await review("use,count,area\noffice_space,1," + text);
    expect(unspecified).toMatchObject({ status: "partial", briefRows: [{ status: "missing_area_unit" }] });
    const stated = await review("use,count,area (ft2)\noffice_space,1," + text);
    expect(stated.rows[0]?.targetAreaPerSpace?.value).toBeCloseTo(amount * 0.09290304, 7);
  });

  it("uses the exact heading when the area appears in two units", async () => {
    const text = "use,count,area (ft2),area (m2)\noffice_space,1,150,13.935456";
    await expect(review(text)).rejects.toThrow(/multiple columns match area/);
    const result = await review({ text, columns: { area: "area (ft2)" } });
    expect(result.rows[0]?.targetAreaPerSpace?.value).toBeCloseTo(13.935456, 7);
  });

  it("rejects a mapping that uses a count as an area too", async () => {
    const table = { text: "use,count\noffice_space,1", columns: { area: "count" }, areaUnit: "m2" };
    await expect(review(table)).rejects.toThrow(/different columns/);
  });

  it("rejects a truncated list schedule even if its first page loads", async () => {
    const space = model.elements.office;
    if (space?.kind !== "space") throw new Error("Missing office fixture");
    const spaces = Array.from({ length: 2001 }, (_, index) => {
      const id = asElementId("space-" + index);
      return [id, { ...space, id, number: String(index + 1) }] as const;
    });
    const brief = defineScript({
      kind: "layout", parameters: {}, reads: { all: true },
      run(ctx) {
        const view = documents.schedule(ctx, { name: "Imported list", classes: ["gen.space"], columns: ["number", "area"], itemize: true });
        const table = readScheduleTable(ctx, view, "building.roomProgramComparison");
        ctx.report("Rows", table.rows.length);
      },
    });
    const levels = Object.fromEntries(Object.entries(model.elements).filter(([, e]) => e.kind === "level"));
    const project = (count: number) => ({ ...model, elements: { ...levels, ...Object.fromEntries(spaces.slice(0, count)) } });
    const small = await execute(project(2), brief);
    expect(small).toMatchObject({ kind: "edits", report: [{ label: "Rows", value: 2 }] });
    await expect(execute(project(2001), brief)).rejects.toThrow(/2001 rows.*2000/);
  });
});
