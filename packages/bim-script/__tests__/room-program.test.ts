/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, jsonBytes, runScript, sliceModel, units, type RoomProgramComparison, type RoomProgramSpec, type ScriptDefinition } from "../src";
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
});
