/**
 * @jest-environment node
 *
 * `drafting.follow`, `drafting.anchorState`, `drafting.detachReferences` and `drafting.check`: a note leader that follows
 * a drawn line, what the kit reads back about it, and the plain refusals for a target that isn't there.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type DrawingItem, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, drafting, runScript, sliceModel, units, type ScriptContext } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);
const p = (x: number, y: number) => ({ x: units.in(x), y: units.in(y) });

async function build(body: (ctx: ScriptContext, view: string) => unknown, base?: ModelState): Promise<{ model: ModelState; reports: readonly unknown[] }> {
  const start: ModelState = base ?? { modelId: "lf", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: {}, parameters: {},
    run(ctx) {
      const view = drafting.view(ctx, { name: "Detail", scale: 24, discipline: "structure", id: "d-1" });
      const out = body(ctx, view);
      if (out !== undefined) ctx.report("out", out);
    },
  });
  const slice = sliceModel(start, script.manifest.reads, [], FEATURES);
  const output = await runScript(script, { slice, values: {}, scriptHash: "lf" });
  if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}`);
  let cur = start;
  const set = new Set<string>(FEATURES);
  for (const batch of output.batches) {
    const r = withUpgradePolicy((f) => set.has(f), () => executeCommand(cur, batch as Command));
    if (!r.ok) throw new Error(`batch failed: ${r.error.message}`);
    cur = r.model;
  }
  return { model: cur, reports: output.report ?? [] };
}

const item = (m: ModelState, id: string) => Object.values(m.elements).find((e): e is DrawingItem => e.kind === "drawing_item" && e.id === id);

describe("drafting.follow", () => {
  it("stores a reference and the resolved point, and reads back ok", async () => {
    const { model } = await build((ctx, view) => {
      drafting.line(ctx, { view, from: p(0, 0), to: p(10, 0), id: "ln" });
      drafting.note(ctx, { view, at: p(14, 4), text: "EDGE", id: "nt", leaders: [{ to: drafting.follow(ctx, "ln", "end") }] });
    });
    const leader = item(model, "nt")?.note?.leader;
    expect(leader?.ref).toEqual({ elementId: "ln", anchor: "end" });
    expect(leader?.to).toEqual({ x: 254, y: 0 });
  });

  it("says what is wrong when the target is missing, in words", async () => {
    await expect(build((ctx, view) => {
      drafting.note(ctx, { view, at: p(14, 4), text: "EDGE", leaders: [{ to: drafting.follow(ctx, "nothing", "end") }] });
    })).rejects.toThrow(/can't follow nothing \(end\)/);
  });

  it("anchorState reads ok for a present target and orphaned for one that is not there", async () => {
    const { reports } = await build((ctx, view) => {
      drafting.line(ctx, { view, from: p(0, 0), to: p(10, 0), id: "ln" });
      return { here: drafting.anchorState(ctx, view, "ln", "end"), gone: drafting.anchorState(ctx, view, "ghost", "end"), bad: drafting.anchorState(ctx, view, "ln", "nowhere") };
    });
    expect(JSON.stringify(reports)).toMatch(/"here":\{"state":"ok","at":\{"x":254,"y":0\}\}/);
    expect(JSON.stringify(reports)).toMatch(/"gone":\{"state":"orphaned"/);
    expect(JSON.stringify(reports)).toMatch(/"bad":\{"state":"invalid"/);
  });

  it("detachReferences lets go on purpose, and drafting.check reports no unresolved leader afterwards", async () => {
    const { model } = await build((ctx, view) => {
      drafting.line(ctx, { view, from: p(0, 0), to: p(10, 0), id: "ln" });
      drafting.note(ctx, { view, at: p(14, 4), text: "EDGE", id: "nt", leaders: [{ to: drafting.follow(ctx, "ln", "end") }] });
      drafting.detachReferences(ctx, { view, items: ["nt"] });
    });
    expect(item(model, "nt")?.note?.leader?.ref).toBeUndefined();
    expect(item(model, "nt")?.note?.leader?.to).toEqual({ x: 254, y: 0 });
  });

  it("detachReferences refuses an item of another view, and one that isn't there, and detaches none of them", async () => {
    const { model: two } = await build((ctx, view) => {
      drafting.line(ctx, { view, from: p(0, 0), to: p(10, 0), id: "ln" });
      drafting.note(ctx, { view, at: p(14, 4), text: "EDGE", id: "nt", leaders: [{ to: drafting.follow(ctx, "ln", "end") }] });
      const other = drafting.view(ctx, { name: "Another detail", scale: 24, discipline: "structure", id: "d-2" });
      for (const items of [["nt"], ["gone"]]) expect(() => drafting.detachReferences(ctx, { view: other, items })).toThrow(new RegExp(`${items[0]} is not a drawing item in`));
    });
    expect(item(two, "nt")?.note?.leader?.ref).toEqual({ elementId: "ln", anchor: "end" });
  });

  it("modify copy refuses a note that would still follow the original, and copies fixed with detachReferences", async () => {
    const setup = (ctx: ScriptContext, view: string) => {
      drafting.line(ctx, { view, from: p(0, 0), to: p(10, 0), id: "ln" });
      drafting.note(ctx, { view, at: p(14, 4), text: "EDGE", id: "nt", leaders: [{ to: drafting.follow(ctx, "ln", "end") }] });
    };
    await expect(build((ctx, view) => {
      setup(ctx, view);
      drafting.modify(ctx, { view, items: ["nt"], op: { op: "copy", dx: p(0, 6).x, dy: p(0, 6).y } });
    })).rejects.toThrow(/detachReferences/);
    const { model } = await build((ctx, view) => {
      setup(ctx, view);
      drafting.modify(ctx, { view, items: ["nt"], op: { op: "copy", dx: p(0, 6).x, dy: p(0, 6).y, detachReferences: true } });
    });
    const notes = Object.values(model.elements).filter((e): e is DrawingItem => e.kind === "drawing_item" && e.shape === "text");
    expect(notes).toHaveLength(2);
    expect(notes.filter((n) => n.note?.leader?.ref)).toHaveLength(1);
  });
});
