/** @jest-environment node */
import { DEFAULT_SETTINGS, buildSheetSceneFor, documentIndex, exampleFloorDrain, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, runScript, sliceModel, units, type ScriptContext } from "../src";
import example from "../examples/split-schedule";

installFirstPartyAddOns();
const features = Object.values(PROTOCOL_FEATURES);
const runCmds = (model: ModelState, commands: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
  const r = executeCommand(m, command);
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return { ...r.model, revision: (m.revision + 1) as Revision };
}, model));
const run = (m: ModelState, body: (ctx: ScriptContext) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }) => {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: body });
  return runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features }, values: {}, scriptHash: "split-schedule" });
};
const applied = async (m: ModelState, body: (ctx: ScriptContext) => void) => {
  const out = await run(m, body);
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return runCmds(m, out.batches);
};
const empty: ModelState = { modelId: "split-schedule", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const drains = (count: number) => runCmds(empty, [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  ...Array.from({ length: count }, (_, i): Command => ({ type: "place_part", partId: `d${i}`, typeId: "test.drain", ...(i === 0 ? { partType: exampleFloorDrain() } : {}), levelId: "L1", discipline: "plumbing", position: { x: i * 1000, y: 0 }, mark: `FD-${String(i + 1).padStart(3, "0")}` })),
  { type: "create_view", viewId: "v", name: "Floor drains", viewType: "schedule", props: { schedule: { category: "plumbing_fixture", columns: [{ field: "mark" }] } } },
  { type: "create_sheet", sheetId: "s1", number: "P-601", name: "Schedules" },
  { type: "create_sheet", sheetId: "s2", number: "P-602", name: "Schedules" },
]);
const printed = (m: ModelState, sheetId: string) => buildSheetSceneFor(m, sheetId, { projectName: "P" }).primitives.flatMap((p) => (p.kind === "text" && /^FD-\d+$/.test(p.text) ? [p.text] : []));

it("continues a schedule by name or id, reads its sections, changes one and joins them", async () => {
  const split = await applied(drains(60), (ctx) => {
    documents.continueSchedule(ctx, "Floor drains", { sheet: "P-601", maxHeight: units.mm(120) });
    const second = documents.continueSchedule(ctx, "v", { sheet: "P-601", maxHeight: units.mm(120) });
    const { sections, problems } = documents.scheduleSections(ctx, "v");
    expect(sections.map((s) => s.sheetNumber)).toEqual(["P-601", "P-601"]);
    expect(sections[1]).toMatchObject({ viewportId: second });
    expect(sections[1]!.overMm).toBeGreaterThan(0);
    expect(problems.join()).toContain("Add another section");
    documents.continueSchedule(ctx, "v", { sheet: "s2", at: { x: units.mm(20), y: units.mm(20) } });
    expect(documents.scheduleSections(ctx, "v").problems).toEqual([]);
  });
  const all = Array.from({ length: 60 }, (_, i) => `FD-${String(i + 1).padStart(3, "0")}`);
  expect([...printed(split, "s1"), ...printed(split, "s2")]).toEqual(all);
  expect(printed(split, "s2").length).toBeGreaterThan(0);

  const [first] = documentIndex(split).placementsByView.get("v") ?? [];
  const taller = await applied(split, (ctx) => documents.setScheduleSection(ctx, first!.id, { maxHeight: null }));
  expect(printed(taller, "s2")).toEqual([]);

  const joined = await applied(split, (ctx) => documents.joinSchedule(ctx, "v"));
  expect(documentIndex(joined).placementsByView.get("v")).toHaveLength(1);
  expect(printed(joined, "s1")).toEqual(all);
});

it("joins only the requested schedule, keeping a section on the chosen sheet", async () => {
  const m = runCmds(drains(3), [
    { type: "create_view", viewId: "w", name: "Other drains", viewType: "schedule", props: { schedule: { category: "plumbing_fixture", columns: [{ field: "mark" }] } } },
    { type: "add_schedule_section", viewportId: "a", viewId: "v", sheetId: "s1", topLeft: { x: 20, y: 20 } },
    { type: "add_schedule_section", viewportId: "b", viewId: "v", sheetId: "s2", topLeft: { x: 20, y: 20 } },
    { type: "add_schedule_section", viewportId: "c", viewId: "w", sheetId: "s1", topLeft: { x: 200, y: 20 } },
    { type: "add_schedule_section", viewportId: "d", viewId: "w", sheetId: "s2", topLeft: { x: 200, y: 20 } },
  ]);
  const join = (ctx: ScriptContext) => documents.joinSchedule(ctx, "v", "b");
  await expect(run(m, (ctx) => documents.joinSchedule(ctx, "v", "c"))).rejects.toThrow("isn't a section");
  await expect(run(m, join, { kinds: ["sheet", "view"] })).rejects.toThrow("see all sections");
  await expect(run(m, join, { kinds: ["sheet", "view", "viewport"] })).resolves.toMatchObject({ kind: "edits" });
  const joined = await applied(m, join);
  expect(documentIndex(joined).placementsByView.get("v")?.map((vp) => vp.id)).toEqual(["b"]);
  expect(documentIndex(joined).placementsByView.get("w")).toEqual(documentIndex(m).placementsByView.get("w"));
});

it("says what to do when it can't", async () => {
  const m = drains(3);
  await expect(run(m, (ctx) => { documents.continueSchedule(ctx, "v", { sheet: "P-601", height: 1 } as never); })).rejects.toThrow("height");
  await expect(run(m, (ctx) => { documents.joinSchedule(ctx, "v"); })).rejects.toThrow("isn't on a sheet");
  await expect(run(m, (ctx) => { documents.scheduleSections(ctx, "v"); }, { kinds: ["view"] })).rejects.toThrow("reads: { all: true }");
  const wide = runCmds(m, [{ type: "edit_schedule", viewId: "v", steps: [{ op: "resize_column", columnId: "mark", widthMm: 180 }] } as Command, { type: "place_viewport", viewportId: "a", sheetId: "s1", viewId: "v", center: { x: 420, y: 100 } }]);
  await expect(run(wide, (ctx) => { for (let i = 0; i < 12; i++) documents.continueSchedule(ctx, "v", { sheet: "P-601" }); })).rejects.toThrow("has no free column wide enough");
});

it("runs the example, whose sections take the rows added after they were placed", async () => {
  const out = await runScript(example, { slice: { ...sliceModel(empty, example.manifest.reads), features }, values: { drains: 170, added: 12 }, scriptHash: "split-example" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  const report = JSON.stringify(out);
  expect(report).toContain("After adding drains");
  const m = runCmds(empty, out.batches);
  const view = documentIndex(m).views.find((v) => v.name === "Floor drain schedule");
  expect(documentIndex(m).placementsByView.get(view!.id)).toHaveLength(3);
  const marks = documentIndex(m).sheets.flatMap((s) => printed(m, s.id));
  expect(new Set(marks).size).toBe(182);
  expect(marks).toHaveLength(182);
});
