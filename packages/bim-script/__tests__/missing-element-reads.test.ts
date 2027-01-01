/**
 * @jest-environment node
 *
 * #537: what `ctx.model.get` says about an id that isn't there. Only a script that read the whole model hears that the
 * model has no such element. A script with narrower reads gets the same words whether or not the model has it.
 */
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { ScriptReadError, defineScript, runScript, sliceModel, type ModelSlice, type ScriptContext } from "@permitzip/bim-script";

type ScriptReads = ModelSlice["reads"];
installFirstPartyAddOns();
const FEATURES = Object.values(PROTOCOL_FEATURES);

function apply(model: ModelState, commands: readonly Command[]): ModelState {
  return commands.reduce((cur, cmd) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(cur, cmd));
    if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
    return res.model;
  }, model);
}
const wall = (elementId: string, y: number): Command => ({ type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: { x: 0, y }, end: { x: 4000, y } }, size: { thicknessMm: 150, heightMm: 2700 } });
const start = apply({ modelId: "missing-reads", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS } as ModelState, [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3000 },
  wall("w-1", 0), wall("w-2", 2000), wall("w-gone", 4000),
]);
const model = apply(start, [{ type: "delete_elements", ids: ["w-gone"], policy: "disconnect" }]);

const run = (slice: ModelSlice, body: (ctx: ScriptContext) => void) =>
  runScript(defineScript({ kind: "layout", parameters: {}, reads: slice.reads, run: (ctx) => { body(ctx); ctx.report("done", true); } }), { slice, values: {}, scriptHash: "h" });
async function stopped(slice: ModelSlice, body: (ctx: ScriptContext) => void): Promise<string> {
  try { await run(slice, body); } catch (e) { expect(e).toBeInstanceOf(ScriptReadError); return (e as Error).message; }
  throw new Error("the script did not stop");
}
const slice = (reads: ScriptReads, from = model): ModelSlice => sliceModel(from, reads, [], FEATURES);
const get = (id: string) => (ctx: ScriptContext) => void ctx.model.get(id);
const ADD_READS = /reads\.ids|reads\.kinds/;

describe("a script that read the whole model", () => {
  const whole = slice({ all: true });
  it("reads an element that is there", async () => {
    await run(whole, (ctx) => { expect(ctx.model.get("w-1").id).toBe("w-1"); expect(ctx.model.find("w-1")?.id).toBe("w-1"); });
  });
  it.each(["no-such-wall", "w-gone", "constructor", "toString", "__proto__"])("says the model has no element %s, and suggests no wider reads", async (id) => {
    expect(whole.complete).toBe(true);
    await run(whole, (ctx) => { expect(ctx.model.find(id)).toBeUndefined(); });
    const message = await stopped(whole, get(id));
    expect(message).toContain(`There is no element "${id}" in the model this script read (revision ${model.revision})`);
    expect(message).not.toMatch(ADD_READS);
  });
  it("answers undefined from find", async () => {
    await run(whole, (ctx) => { expect(ctx.model.find("no-such-wall")).toBeUndefined(); expect(ctx.model.find("w-gone")).toBeUndefined(); });
  });
});

describe("a script with narrower reads", () => {
  // w-2 is in the model and w-9 is not. Neither was read, and nothing may tell them apart.
  it.each<ScriptReads>([{ levels: true }, { ids: ["w-1"] }, { kinds: ["wall_type"] }])("says the same of an unread and an absent id under %j", async (reads) => {
    const one = slice(reads);
    const [there, absent] = [await stopped(one, get("w-2")), await stopped(one, get("w-9"))];
    expect(there.replaceAll("w-2", "ID")).toBe(absent.replaceAll("w-9", "ID"));
    expect(there).toBe('This script read w-2, which isn\'t in what it reads. Add "w-2" to reads.ids, or its kind to reads.kinds.');
    await run(one, (ctx) => { expect([ctx.model.find("w-2"), ctx.model.find("w-9")]).toEqual([undefined, undefined]); });
  });
  it("does not reveal that its reads happen to cover everything", async () => {
    // Every element is a level or a wall, so the slice is complete. One more element of another kind would not make it so.
    const all = slice({ levels: true, kinds: ["wall"] });
    expect(all.complete).toBe(true);
    const more = apply(model, [{ type: "create_group", groupId: "g-1", name: "A" }]);
    const partial = slice({ levels: true, kinds: ["wall"] }, more);
    expect(partial.complete).toBeUndefined();
    expect(await stopped(all, get("g-1"))).toBe(await stopped(partial, get("g-1")));
  });
  it("says the same of an edit's target, whether or not it is there", async () => {
    const one = slice({ levels: true });
    const remove = (id: string) => run(one, (ctx) => { ctx.edit({ type: "delete_elements", ids: [id], policy: "refuse" }); }).catch((e: Error) => e.message.replaceAll(id, "ID"));
    expect(await remove("w-2")).toBe(await remove("w-9"));
  });
});

describe("a full read that is not the whole model", () => {
  it("says one level or zone was read, and that the rest may have the element", async () => {
    const area = sliceModel(model, { all: true }, [], FEATURES, {}, { areaOnly: true });
    const message = await stopped(area, get("w-9"));
    expect(message).toContain("read one level or zone");
    expect(message).toContain("the rest of the model may have it");
    expect(message).not.toMatch(ADD_READS);
  });
  it("claims nothing when the slice carries no proof that it is whole", async () => {
    const { complete: _, ...unproved } = slice({ all: true });
    const message = await stopped(unproved, get("w-9"));
    expect(message).toContain("can't tell whether the model has it");
    expect(message).not.toMatch(ADD_READS);
  });
});

describe("the script's own edits", () => {
  it.each<ScriptReads>([{ all: true }, { levels: true }])("reads what it made, and says when it deleted it, under %j", async (reads) => {
    const message = await stopped(slice(reads), (ctx) => {
      ctx.edit(wall("w-new", 6000));
      expect(ctx.model.get("w-new").id).toBe("w-new");
      ctx.edit({ type: "delete_elements", ids: ["w-new"], policy: "disconnect" });
      expect(ctx.model.find("w-new")).toBeUndefined();
      ctx.model.get("w-new");
    });
    expect(message).toBe('"w-new" was removed earlier in this script. Read it before that edit, or use ctx.model.find to allow for it being gone.');
  });
  it("says when it deleted one it had read", async () => {
    const message = await stopped(slice({ ids: ["w-1"], levels: true }), (ctx) => { ctx.edit({ type: "delete_elements", ids: ["w-1"], policy: "disconnect" }); ctx.model.get("w-1"); });
    expect(message).toContain('"w-1" was removed earlier in this script.');
  });
});
