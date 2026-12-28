/**
 * @jest-environment node
 *
 * A script edit that leaves a wall's recess uncut says so in the preview, and again in the answer when it lands. Both
 * are judged on how the script ends.
 */
import { executeCommand, withUpgradePolicy, type Command, type ModelState, type Wall } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { defineScript, runScript, sliceModel, type ScriptContext } from "../src";

installFirstPartyAddOns();

const LABEL = "Warning: wall recesses this script changed";
const GONE = "Recess r in Wall w is no longer cut, because it would leave almost no wall behind it; it is kept, and comes back if it fits again";

function model(before: readonly object[] = []): ModelState {
  const m = twoLevels();
  m.ok({ type: "create_element", kind: "wall", elementId: "w", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  for (const command of before) m.ok(command as never);
  return { ...m.head, elements: { ...m.head.elements, w: { ...(m.head.elements.w as Wall), cuts: [{ id: "r", kind: "recess", face: "left", fromMm: 1000, toMm: 1800, bottomMm: 500, topMm: 1500, depthMm: 100 }] } } };
}

async function run(body: (ctx: ScriptContext) => void, m = model()) {
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["wall", "opening", "element_type"] }, parameters: {}, run: body });
  const out = await withUpgradePolicy(() => true, () => runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "wall-recess-notes" }));
  if (out.kind !== "edits") throw new Error(out.kind);
  const landed = withUpgradePolicy(() => true, () => (out.batches as readonly Command[]).flatMap((c) => { const r = executeCommand(m, c); if (!r.ok) throw new Error(r.error.message); return r.summary ?? []; }));
  return { preview: (out.report ?? []).filter((r) => r.label === LABEL).map((r) => r.value), landed: landed.filter((line) => line.startsWith("Recess")) };
}
const thick = (thicknessMm: number) => ({ type: "set_element_thickness" as const, elementIds: ["w"], thicknessMm });

it("says a recess is no longer cut, in the preview and when it lands", async () => {
  expect(await run((ctx) => ctx.edit(thick(90) as never))).toEqual({ preview: [`${GONE}.`], landed: [GONE] });
});

it("names one the script made and then spoiled, in the preview and when it lands", async () => {
  const add = { type: "set_wall_cut", wallId: "w", cutId: "new", cut: { kind: "recess", face: "left", fromMm: 3000, toMm: 3800, bottomMm: 500, topMm: 1500, depthMm: 100 } };
  const shorter = { type: "move_line_end", elementId: "w", end: "end", to: { x: 3400, y: 0 } };
  const gone = "Recess new in Wall w isn't cut, because it would leave almost no wall behind it; it is kept, and comes back if it fits again";
  const partly = "Recess new in Wall w runs past the edge of the wall, so only part of it is cut";
  expect(await run((ctx) => { ctx.edit(add as never); ctx.edit(thick(90) as never); })).toEqual({ preview: [`${GONE}. ${gone}.`], landed: [GONE, gone] });
  expect(await run((ctx) => { ctx.edit(add as never); ctx.edit(shorter as never); })).toEqual({ preview: [`${partly}.`], landed: [partly] });
});

it("says nothing when the script ends with the recess as it was", async () => {
  expect(await run((ctx) => { ctx.edit(thick(90) as never); ctx.edit(thick(200) as never); })).toEqual({ preview: [], landed: [] });
});

it("stops at the step that puts a door over a recess", async () => {
  const door = { type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", mark: "D", hostId: "w", s: 1200, side: 1, size: { widthMm: 900, heightMm: 2100 } };
  await expect(run((ctx) => ctx.edit(door as never))).rejects.toThrow(/Recess r in Wall w and door D would overlap/);
});

it("lands what it previewed: each step is judged on its own in both, though the wall and the door both change", async () => {
  const door = (s: number) => ({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", mark: "D", hostId: "w", s, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  const turn = { type: "move_line_end", elementId: "w", end: "end", to: { x: 6000, y: 3000 }, disjoin: true };
  const nudge = (x: number, y: number) => ({ type: "move_elements", ids: ["d"], delta: { x, y } });
  const words = "Recess r in Wall w now overlaps door D";
  const steps = (list: readonly object[]) => (ctx: ScriptContext) => { for (const step of list) ctx.edit(step as never); };
  expect(await run(steps([door(2250), turn, nudge(5, 2)]))).toEqual({ preview: [`${words}.`], landed: [words] });
  await expect(run(steps([door(2250), thick(210), nudge(-300, 0)]))).rejects.toThrow(/Step 3 .*would overlap/);
});

it("says so when a deleted type drops its window onto a recess", async () => {
  const m = model([
    { type: "create_element_type", typeId: "t", name: "T", forKinds: ["opening"] },
    { type: "set_element_values", elementIds: ["t"], values: { "opening.sill_mm": 1700 } },
    { type: "create_hosted", elementId: "d", kind: "opening", openingType: "window", mark: "D", hostId: "w", s: 1400, side: 1, size: { widthMm: 900, heightMm: 900 }, typeId: "t" },
  ]);
  const words = "Recess r in Wall w now overlaps window D";
  expect(await run((ctx) => ctx.edit({ type: "delete_elements", ids: ["t"], policy: "cascade" } as never), m)).toEqual({ preview: [`${words}.`], landed: [words] });
});
