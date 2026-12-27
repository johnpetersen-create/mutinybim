/** @jest-environment node */
/** Dimension text from a script: moved and masked as it is drawn, changed later, and on every dimension autoDimension makes. */
import { DEFAULT_SETTINGS, documentIndex, executeCommand, withUpgradePolicy, type Command, type DrawingItem, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, documents, drafting, runScript, sliceModel, units } from "../src";
import dimensionText from "../examples/dimension-text";

const ALL_FEATURES = Object.values(PROTOCOL_FEATURES);
const EMPTY: ModelState = { modelId: "dimension-text", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function run(script: ReturnType<typeof defineScript>, base: ModelState = EMPTY): Promise<ModelState> {
  const out = await runScript(script, { slice: sliceModel(base, script.manifest.reads, [], ALL_FEATURES), values: {}, scriptHash: `dimension-text-${Math.random()}` });
  if (out.kind !== "edits") throw new Error(`Expected edits: ${JSON.stringify(out).slice(0, 400)}`);
  let cur = base;
  for (const batch of out.batches) {
    const r = withUpgradePolicy(() => true, () => executeCommand(cur, batch as Command));
    if (!r.ok) throw new Error(r.error.message);
    cur = r.model;
  }
  return cur;
}
const dims = (m: ModelState): DrawingItem[] => Object.values(m.elements).filter((e): e is DrawingItem => e.kind === "drawing_item" && e.shape === "dimension" && !e.deleted);
const at = (x: number, y = 0) => ({ x: units.ft(x), y: units.ft(y) });

it("moves and masks text as it draws, one move per measurement on a chain", async () => {
  const m = await run(defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) {
    const view = drafting.view(ctx, { name: "Strings", scale: 48 });
    drafting.dimension(ctx, { id: "one", view, from: at(0), to: at(10), textMove: { along: units.in(0.5), off: units.in(-0.25) }, mask: true });
    drafting.dimension(ctx, { id: "chain", view, points: [at(0), at(10), at(12)], textMove: [null, { along: units.mm(9) }] });
  } }));
  const byId = new Map(dims(m).map((d) => [String(d.id), d.dim]));
  expect(byId.get("one")).toMatchObject({ textMoves: [{ along: 12.7, off: -6.35 }], mask: true });
  expect(byId.get("chain")?.textMoves).toEqual([null, { along: 9 }]);
  expect(byId.get("chain")).not.toHaveProperty("mask");
});

const draw = () => run(defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) {
  drafting.dimension(ctx, { id: "one", view: drafting.view(ctx, { name: "Strings", scale: 48 }), from: at(0), to: at(10), suffix: " CLR", textMove: { along: units.mm(5) } });
} }));
const change = (changes: Parameters<typeof documents.updateDimensionText>[2]) => defineScript({ kind: "layout", reads: { kinds: ["view", "drawing_item"] }, parameters: {}, run(ctx) {
  documents.updateDimensionText(ctx, "one", changes);
} });

it("rejects misspelt dimension text changes before applying the other options", async () => {
  const drawn = await draw();
  const typo = { mask: true, textMoves: null };
  await expect(run(change(typo), drawn)).rejects.toThrow(/documents\.updateDimensionText option "textMoves" .*did you mean "textMove"/);
});

it("rejects a misspelt offset in a single move or a chain", async () => {
  const drawn = await draw();
  const move = { alnog: units.mm(5), off: units.mm(2) };
  for (const textMove of [move, [null, move]]) {
    await expect(run(change({ textMove }), drawn)).rejects.toThrow(/textMove.*"alnog".*did you mean "along"/);
  }
});

it("changes an existing dimension's text and puts it back, keeping what it measures", async () => {
  const drawn = await draw();
  const masked = await run(change({ mask: true }), drawn);
  expect(dims(masked)[0]?.dim).toMatchObject({ suffix: " CLR", textMoves: [{ along: 5 }], mask: true });
  const back = await run(change({ textMove: null, mask: null }), masked);
  expect(dims(back)[0]?.dim).toEqual({ kind: "aligned", offsetMm: dims(drawn)[0]?.dim?.offsetMm, suffix: " CLR" });
});

it("masks every dimension autoDimension makes when asked", async () => {
  const m = await run(defineScript({ kind: "layout", reads: { levels: true, kinds: ["grid", "view"] }, parameters: {}, run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const elements = ["1", "2", "3"].map((label, i) => building.grid(ctx, { level, label, from: at(i * 20, -10), to: at(i * 20, 40) }));
    const view = documents.planView(ctx, { level, name: "Grid Plan", scale: 96 });
    documents.autoDimension(ctx, { view, elements, mode: "chain", side: "top", overall: true, mask: true });
  } }));
  expect(dims(m).map((d) => d.dim?.mask)).toEqual([true, true]);
});

it("the dimension-text example runs and stores a moved, a masked and a plain dimension", async () => {
  const m = await run(dimensionText);
  expect(dims(m).map((d) => [d.dim?.textMoves ?? null, d.dim?.mask ?? null])).toEqual(expect.arrayContaining([[[{ along: 12.7 }], null], [null, true], [null, null]]));
  expect([...documentIndex(m).itemsByOwner.values()].flat().filter((i) => i.shape === "dimension")).toHaveLength(3);
});
