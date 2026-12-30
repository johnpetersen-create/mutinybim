/** @jest-environment node */
import { DEFAULT_SETTINGS, executeCommand, validateModel, withUpgradePolicy, type Command, type DrawingItem, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, routes, runScript, sliceModel, units, type ScriptContext } from "../src";
import example from "../examples/keep-tags-on-replacement";

installFirstPartyAddOns();
const baseModel = (): ModelState => ({ modelId: "tags-378", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const runCmds = (model: ModelState, commands: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
  const r = executeCommand(m, command);
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
}, model));

const features = Object.values(PROTOCOL_FEATURES);
const run = (m: ModelState, reads: Parameters<typeof defineScript>[0]["reads"], body: (ctx: ScriptContext) => void) => {
  const script = defineScript({ kind: "route", reads, parameters: {}, run: body });
  return runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features }, values: {}, scriptHash: "tags-378" });
};
const applied = async (m: ModelState, body: (ctx: ScriptContext) => void) => {
  const out = await run(m, { all: true }, body);
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return runCmds(m, out.batches);
};
const tagsOf = (m: ModelState) => Object.values(m.elements).filter((e): e is DrawingItem => e.kind === "drawing_item" && e.shape === "tag");

async function drawn(): Promise<ModelState> {
  const m = runCmds(baseModel(), [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }, { type: "create_sheet", sheetId: "s1", number: "P-1", name: "Plan" }]);
  return applied(m, (ctx) => {
    const line = (id: string, y: number, size: number, domain: "pipe" | "duct" = "pipe") => routes.along(ctx, domain === "pipe"
      ? { id, level: "L1", domain, system: { id: "cond", kind: "condensate" }, size: routes.pipe(units.in(size), "pvc"), height: units.ft(9), points: [{ x: units.ft(0), y: units.ft(y) }, { x: units.ft(30), y: units.ft(y) }] }
      : { id, level: "L1", domain, system: { id: "sa", kind: "supply_air" }, size: routes.round(units.in(size)), height: units.ft(9), points: [{ x: units.ft(0), y: units.ft(y) }, { x: units.ft(30), y: units.ft(y) }] });
    line("old", 0, 3); line("new", -3, 4); line("air", 6, 10, "duct");
    for (const [name, x] of [["One", 8], ["Two", 20]] as const) {
      const view = documents.planView(ctx, { level: "L1", name, scale: 48 });
      documents.tag(ctx, { view, element: "old-s1", at: { x: units.ft(x), y: units.ft(4) }, template: "pipe_size", leader: true });
    }
  });
}

it("moves the tags in both plans, reports them, and they outlive the old pipe (#378)", async () => {
  const m = await drawn();
  let report: ReturnType<typeof documents.retargetTags> = [];
  const next = await applied(m, (ctx) => {
    report = documents.retargetTags(ctx, { from: "old-s1", to: "new-s1" });
    routes.deleteRun(ctx, { segment: "old-s1" });
  });
  expect(report.map((t) => [t.view, t.from])).toEqual([["One", "old-s1"], ["Two", "old-s1"]]);
  expect(report[0]?.printed.join()).toContain("3");
  expect(report[0]?.prints.join()).toContain("4");
  expect(next.elements["old-s1"]).toBeUndefined();
  expect(tagsOf(next).map((t) => [t.id, t.ownerId, t.points, t.tag?.elementId])).toEqual(tagsOf(m).map((t) => [t.id, t.ownerId, t.points, "new-s1"]));
  expect(validateModel(next)).toEqual([]);
});

it("refuses another trade, a misspelled option and a partial read, moving nothing", async () => {
  const m = await drawn();
  await expect(run(m, { all: true }, (ctx) => { documents.retargetTags(ctx, { from: "old-s1", to: "air-s1" }); })).rejects.toThrow("old-s1 is a pipe (run segment) and air-s1 is a duct (run segment)");
  await expect(run(m, { all: true }, (ctx) => { documents.retargetTags(ctx, { from: "old-s1", to: "new-s1", tag: [] } as never); })).rejects.toThrow("tag");
  await expect(run(m, { all: true }, (ctx) => { documents.retargetTags(ctx, { from: [], to: "new-s1" }); })).rejects.toThrow("needs the element being replaced");
  await expect(run(m, { kinds: ["run_segment"] }, (ctx) => { documents.retargetTags(ctx, { from: "old-s1", to: "new-s1" }); })).rejects.toThrow("reads: { all: true }");
});

it("refuses a malformed tag filter instead of moving all tags", async () => {
  const m = await drawn();
  const spec = { from: "old-s1", to: "new-s1" };
  for (const tags of [null, false, "", 0, "one", [42]]) {
    await expect(run(m, { all: true }, (ctx) => { documents.retargetTags(ctx, { ...spec, tags } as never); })).rejects.toThrow("list of tag ids");
  }
  await expect(run(m, { all: true }, (ctx) => { documents.retargetTags(ctx, { ...spec, from: null } as never); })).rejects.toThrow("element being replaced");
  await expect(run(m, { all: true }, (ctx) => { documents.retargetTags(ctx, { ...spec, to: [] } as never); })).rejects.toThrow("replacement element id");
  const next = await applied(m, (ctx) => {
    expect(documents.retargetTags(ctx, { ...spec, tags: [] })).toEqual([]);
    expect(documents.retargetTags(ctx, { ...spec, tags: [tagsOf(m)[0]!.id] })).toHaveLength(1);
  });
  expect(tagsOf(next).filter((t) => t.tag?.elementId === "old-s1")).toHaveLength(1);
  expect(tagsOf(next).filter((t) => t.tag?.elementId === "new-s1")).toHaveLength(1);
});

it("runs the example", async () => {
  const out = await runScript(example, { slice: { ...sliceModel(baseModel(), example.manifest.reads), features }, values: { shiftFt: 3 }, scriptHash: "tags-378-example" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  expect(out.report).toContainEqual(expect.objectContaining({ label: "Same tag kept", value: true }));
});
