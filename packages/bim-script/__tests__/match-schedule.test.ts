/** @jest-environment node */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, runScript, sliceModel, units, type ScheduleMatch, type ScheduleMatchSpec, type ScriptDefinition } from "../src";

type ScriptReads = ScriptDefinition["manifest"]["reads"];

// Idea #104 (Mike's idea bank): a finish schedule read from a specification is joined to the
// model's rooms by number, and the counts are reconciled both ways. Synthetic rooms and rows only.

const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

const rect = (x0: number, x1: number) => [
  { x: units.mm(x0), y: units.mm(0) }, { x: units.mm(x1), y: units.mm(0) },
  { x: units.mm(x1), y: units.mm(3000) }, { x: units.mm(x0), y: units.mm(3000) },
];

async function seed(): Promise<ModelState> {
  const empty: ModelState = { modelId: "finish-schedule", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "ground", name: "Ground", elevation: units.mm(0) });
      building.room(ctx, { id: "room-101", level, name: "Apparatus bay", number: "101", outline: rect(0, 4000) });
      building.room(ctx, { id: "room-102", level, name: "Day room", number: "102", outline: rect(4000, 8000) });
      building.room(ctx, { id: "room-103", level, name: "Bunk room", number: " 103 ", outline: rect(8000, 12000) });
      building.room(ctx, { id: "room-104", level, name: "Storage", number: "104", outline: rect(12000, 14000) });
      building.space(ctx, { id: "space-201", level, name: "Watch office", number: "201", outline: rect(14000, 17000) });
      const wall = building.wall(ctx, { id: "wall", level, from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(8000), y: units.mm(0) }, thickness: units.mm(200), height: units.mm(3000) });
      building.door(ctx, { id: "door-1", wall, along: units.mm(1000), width: units.mm(900), height: units.mm(2100), mark: "D101" });
      building.door(ctx, { id: "door-2", wall, along: units.mm(5000), width: units.mm(900), height: units.mm(2100), mark: "d101" });
    },
  });
  let built: ModelState | undefined;
  const checked = checkScriptOutput(empty, await execute(empty, script), { features: SERVER_FEATURES, pictures: false, onAfterEdits(model) { built = model; } });
  if (!checked.ok || !built) throw new Error("The finish schedule fixture didn't build.");
  return built;
}

async function run(model: ModelState, spec: ScheduleMatchSpec, reads: ScriptReads = { kinds: [spec.to] }): Promise<ScheduleMatch> {
  const script = defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) {
      ctx.report("Schedule rows joined to the model", building.matchSchedule(ctx, spec));
    },
  });
  const output = await execute(model, script);
  if (output.kind !== "edits") throw new Error("Expected a report.");
  expect(output.batches).toEqual([]);
  const result = output.report?.[0]?.value;
  if (!result) throw new Error("No schedule match report.");
  return result as ScheduleMatch;
}

let model: ModelState;
beforeAll(async () => { model = await seed(); });

// Three rows for rooms in the model, one row for a room the model doesn't have.
const finishSchedule = [
  { room: "101", floor: "Sealed concrete", walls: "Painted block" },
  { room: "102", floor: "Resilient sheet", walls: "Painted gypsum" },
  { room: "103", floor: "Carpet tile", walls: "Painted gypsum" },
  { room: "105", floor: "Ceramic tile", walls: "Ceramic tile" },
];

it("joins a finish schedule to rooms by number and reconciles the counts both ways", async () => {
  const result = await run(model, { rows: finishSchedule, key: "room", to: "room" });
  expect(result).toMatchObject({ to: "room", key: "room", rowCount: 4, elementCount: 4 });
  expect(result.matched).toEqual([
    { row: 1, mark: "101", elementIds: ["room-101"] },
    { row: 2, mark: "102", elementIds: ["room-102"] },
    { row: 3, mark: "103", elementIds: ["room-103"] },
  ]);
  expect(result.unmatchedRows).toEqual([{ row: 4, mark: "105", reason: "no_element" }]);
  expect(result.unscheduled).toEqual([{ elementId: "room-104", mark: "104" }]);
  expect(result.duplicateRows).toEqual([]);
  expect(result.duplicateMarks).toEqual([]);
  expect(result.summary).toBe("3 of 4 rows match a room. 1 row names no room in the model (105). 1 room has no row (104).");
});

it("matches nothing extra when every row and every room agree (control)", async () => {
  const rows = ["101", "102", "103", "104"].map((room) => ({ room }));
  const result = await run(model, { rows, key: "room", to: "room" });
  expect(result.matched).toHaveLength(4);
  expect(result.unmatchedRows).toEqual([]);
  expect(result.unscheduled).toEqual([]);
  expect(result.summary).toBe("4 of 4 rows match a room.");
});

it("joins rows to spaces by number too, apart from the rooms", async () => {
  const result = await run(model, { rows: [{ room: "201" }, { room: "101" }], key: "room", to: "space" });
  expect(result.matched).toEqual([{ row: 1, mark: "201", elementIds: ["space-201"] }]);
  expect(result.unmatchedRows).toEqual([{ row: 2, mark: "101", reason: "no_element" }]);
  expect(result.summary).toBe("1 of 2 rows match a space. 1 row names no space in the model (101).");
});

it("names a mark that two rows repeat, a row with no mark, and two doors that share a mark", async () => {
  const rows = [{ mark: "D101" }, { mark: "D101" }, { mark: "" }, { hardware: "HW-1" }];
  const result = await run(model, { rows, key: "mark", to: "opening" });
  expect(result.matched).toEqual([
    { row: 1, mark: "D101", elementIds: ["door-1", "door-2"] },
    { row: 2, mark: "D101", elementIds: ["door-1", "door-2"] },
  ]);
  expect(result.unmatchedRows).toEqual([{ row: 3, mark: "", reason: "no_mark" }, { row: 4, mark: "", reason: "no_mark" }]);
  expect(result.duplicateRows).toEqual([{ mark: "D101", rows: [1, 2] }]);
  expect(result.duplicateMarks).toEqual([{ mark: "D101", elementIds: ["door-1", "door-2"] }]);
  expect(result.unscheduled).toEqual([]);
});

it("refuses a misspelled option and a script whose reads leave out the kind", async () => {
  await expect(run(model, { rows: finishSchedule, key: "room", to: "space", colum: "room" } as unknown as ScheduleMatchSpec)).rejects.toThrow(/Unknown matchSchedule option "colum"/);
  await expect(run(model, { rows: finishSchedule, key: "room", to: "room" }, { kinds: ["opening"] })).rejects.toThrow(/Add "room" to reads\.kinds/);
  await expect(run(model, { rows: finishSchedule, key: "room", to: "wall" as "room" })).rejects.toThrow(/matchSchedule joins rows to "room", "space" or "opening"/);
});

it("refuses a missing row instead of silently dropping it from the reconciliation", async () => {
  const rows: { room: string }[] = [];
  rows[1] = { room: "101" };
  await expect(run(model, { rows, key: "room", to: "room" })).rejects.toThrow(/matchSchedule is missing row 1/);
});

it("limits both directions to selected rooms and refuses unreadable IDs", async () => {
  const m = await seed();
  const spec = { to: "room", key: "number", rows: [{ number: 101 }, { number: 103 }] } as const;
  const r = await run(m, { ...spec, elementIds: ["room-101", "room-102"] });
  expect(r.matched).toHaveLength(1);
  expect(r.unscheduled.map((u) => u.mark)).toEqual(["102"]);
  expect(r.unmatchedRows.map((u) => u.mark)).toEqual(["103"]);
  expect(r.summary).toContain("1 row names no room in the selection (103).");
  await expect(run(m, { ...spec, elementIds: ["room-101", "door-1"] })).rejects.toThrow(/every selected room/);
  const blank = await run(m, { ...spec, key: "constructor" });
  expect(blank.unmatchedRows.map((u) => u.reason)).toEqual(["no_mark", "no_mark"]);
});
