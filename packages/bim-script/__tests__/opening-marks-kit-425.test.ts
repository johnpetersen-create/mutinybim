// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Door and window marks staggered, hidden and put back by a script (#425), in the printed plan, its sheet, the PDF
 * and the live plan.
 */
import { DEFAULT_SETTINGS, buildSheetSceneFor, elementsOfKind, executeCommand, sceneToSvg, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { renderSheetPdf } from "@permitzip/bim-sheets";
import { serverProtocol } from "@permitzip/bim-sync";
import { livePlanSymbols } from "../../bim-viewer-3d/src/live-plan-graphics";
import example from "../examples/stagger-door-window-marks";
import { defineScript, documents, resolveValues, runScript, sliceModel, units, type ScriptContext } from "../src";

const SHEET = { projectName: "Marks" };
installFirstPartyAddOns();
const { mm } = units;
const EMPTY: ModelState = { modelId: "marks-425", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function runOn(model: ModelState, script: Parameters<typeof runScript>[0]): Promise<ModelState> {
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: resolveValues(script.manifest), scriptHash: "marks-425" });
  if (out.kind !== "edits") return model;
  return withUpgradePolicy(() => true, () => out.batches.flatMap((b) => b.commands).reduce((m, command) => {
    const r = executeCommand(m, command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return r.model;
  }, model));
}
const run = (model: ModelState, body: (ctx: ScriptContext) => void) => runOn(model, defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { body(ctx); ctx.report("done", true); } }));
const sheetOf = (m: ModelState) => elementsOfKind(m.elements, "sheet")[0]?.id ?? "";
const words = (m: ModelState, text: string) => buildSheetSceneFor(m, sheetOf(m), SHEET).primitives.flatMap((p) => (p.kind === "text" && p.text === text ? [p.at] : [])).sort((a, b) => a.y - b.y);
const idOf = (m: ModelState, mark: string) => {
  const found = elementsOfKind(m.elements, "opening").find((o) => o.mark === mark);
  if (!found) throw new Error(`no ${mark}`);
  return found.id;
};
const plan = "Marks staggered";
const live = (m: ModelState) => {
  const view = elementsOfKind(m.elements, "view").find((v) => v.name === plan);
  if (!view) throw new Error("no plan");
  return livePlanSymbols(m, { levelId: view.props?.level ?? "", scale: 48, detail: "medium", levels: null, hasBody: () => true, view }).texts;
};

it("the example staggers three doors and hides a window on one plan of two", async () => {
  const m = await runOn(EMPTY, example);
  const [a, b, c] = ["STORE-101", "STORE-102", "STORE-103"].map((mark) => words(m, mark));
  // Each mark prints once per plan: in line on the first, 4 mm further down each time on the second.
  for (const at of [a, b, c]) expect(at).toHaveLength(2);
  expect(b?.[0]?.y).toBeCloseTo(a?.[0]?.y ?? 0, 6);
  expect((b?.[1]?.y ?? 0) - (a?.[1]?.y ?? 0)).toBeCloseTo(4, 6);
  expect((c?.[1]?.y ?? 0) - (a?.[1]?.y ?? 0)).toBeCloseTo(8, 6);
  expect(words(m, "WINDOW-A")).toHaveLength(1);
  // The live plan shows what prints.
  const texts = live(m);
  expect(texts.filter((t) => t.text === "WINDOW-A")).toHaveLength(0);
  const y = (mark: string) => texts.find((t) => t.text === mark)?.at.y ?? NaN;
  expect(y("STORE-101") - y("STORE-102")).toBeCloseTo(4 * 48, 6);
  // The PDF is made from the same scene, so it changes with it.
  const pdf = async (model: ModelState) => Buffer.from((await renderSheetPdf(buildSheetSceneFor(model, sheetOf(model), SHEET), { title: "A-951", modelRevision: 1, snapshotSha256: "0".repeat(64), renderer: "test" })).bytes);
  const put = await run(m, (ctx) => { expect(documents.resetOpeningTags(ctx, { view: plan })).toHaveLength(4); });
  expect((await pdf(put)).equals(await pdf(m))).toBe(false);
  expect(words(put, "WINDOW-A")).toHaveLength(2);
  expect(sceneToSvg(buildSheetSceneFor(put, sheetOf(put), SHEET))).not.toBe(sceneToSvg(buildSheetSceneFor(m, sheetOf(m), SHEET)));
});

it("keeps a move when hidden, shows it again where it was, and refuses what has no mark", async () => {
  const m = await runOn(EMPTY, example);
  const door = idOf(m, "STORE-102");
  const hidden = await run(m, (ctx) => { documents.placeOpeningMark(ctx, { view: plan, openings: door, hidden: true }); });
  expect(words(hidden, "STORE-102")).toHaveLength(1);
  const shown = await run(hidden, (ctx) => { documents.placeOpeningMark(ctx, { view: plan, openings: door, hidden: false }); });
  expect(words(shown, "STORE-102")).toEqual(words(m, "STORE-102"));
  const back = await run(shown, (ctx) => { expect(documents.resetOpeningTags(ctx, { view: plan, openings: [door, "nothing"] })).toEqual([door]); });
  expect(words(back, "STORE-102")[1]?.y).toBeCloseTo(words(back, "STORE-101")[1]?.y ?? 0, 6);
  const refused = (spec: object) => expect(run(m, (ctx) => { documents.placeOpeningMark(ctx, { view: plan, openings: door, ...spec }); })).rejects;
  await refused({}).toThrow(/needs `right`/);
  await refused({ openings: [], up: mm(1) }).toThrow(/at least one/);
  await refused({ openings: "gone", up: mm(1) }).toThrow(/isn't in what/);
  await refused({ openings: elementsOfKind(m.elements, "wall")[0]?.id, up: mm(1) }).toThrow(/isn't a door or window/);
  await refused({ up: mm(5000) }).toThrow();
});

it("resetting one mark with only views loaded preserves every other mark", async () => {
  const m = await runOn(EMPTY, example);
  const door = idOf(m, "STORE-102");
  const after = await runOn(m, defineScript({ kind: "layout", reads: { kinds: ["view"] }, parameters: {}, run(ctx) {
    expect(documents.resetOpeningTags(ctx, { view: plan, openings: door })).toEqual([door]);
    ctx.report("done", true);
  } }));
  const marks = (model: ModelState) => elementsOfKind(model.elements, "view").find((v) => v.name === plan)?.props?.openingMarks;
  const kept = { ...marks(m) };
  delete kept[door];
  expect(Object.keys(kept)).toHaveLength(3);
  expect(marks(after)).toEqual(kept);
});

it("requires a view id for two plans with the same display name", async () => {
  const m = await runOn(EMPTY, example);
  const view = elementsOfKind(m.elements, "view").find((v) => v.name === plan);
  if (!view) throw new Error("missing test plan");
  const copy = { ...view, id: "copy" as typeof view.id };
  const duplicate = { ...m, elements: { ...m.elements, copy } };
  await expect(run(duplicate, (ctx) => { documents.resetOpeningTags(ctx, { view: plan }); })).rejects.toThrow(/more than one view/);
  await run(duplicate, (ctx) => { expect(documents.resetOpeningTags(ctx, { view: view.id })).toHaveLength(4); });
});
