/**
 * @jest-environment node
 *
 * The plan visibility report and `documents.viewSettings` call a view's hidden categories `hiddenCategories`; the
 * script helpers take `hide` and refused that name without saying so (#403).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, buildSheetSceneFor, buildViewScene, DEFAULT_SETTINGS, executeCommand, sceneToSvg, VIEW_CATEGORIES, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, documents, routes, runScript, sliceModel, units, type ScriptContext } from "../src";
import { ScriptRunError } from "../src/context";

installFirstPartyAddOns();

const { ft, in: inch } = units;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const empty: ModelState = { modelId: "hide-403", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function run(call: (ctx: ScriptContext) => unknown, start = empty) {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      if (start === empty) {
        building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
        building.wall(ctx, { level: "L1", from: at(0, 0), to: at(20, 0), thickness: inch(6), height: ft(10) });
        routes.along(ctx, { id: "cw", level: "L1", domain: "pipe", system: { id: "sys-cw", kind: "domestic_cold_water" }, size: routes.pipe(inch(2), "copper"), height: ft(8), points: [at(2, 5), at(18, 5)] });
        routes.along(ctx, { id: "sa", level: "L1", domain: "duct", system: { id: "sys-sa", kind: "supply_air" }, size: routes.round(inch(10)), height: ft(8), points: [at(2, 9), at(18, 9)] });
      }
      ctx.report("Result", JSON.stringify(call(ctx) ?? null));
    },
  });
  const result = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(start, script.manifest.reads, [], [...SERVER_FEATURES]), values: {}, scriptHash: "sha256:hide-403" }));
  let model = start;
  if (result.kind !== "edits") throw new Error(JSON.stringify(result));
  withUpgradePolicy(() => true, () => {
    for (const command of result.batches) {
      const done = executeCommand(model, command);
      if (!done.ok) throw new Error(done.error.message);
      model = done.model;
    }
  });
  return { model, report: JSON.parse(String(result.report?.find((r) => r.label === "Result")?.value)) as unknown };
}
const lines = (model: ModelState, view: string) => buildViewScene(model, view).scene.primitives.length;
const cut = { from: at(-2, -3), to: at(22, -3), direction: 1, depth: ft(20) } as const;

const crop = { from: at(-3, -3), to: at(23, 13) };

const MAKERS = [
  ["planView", (ctx: ScriptContext, more: object) => documents.planView(ctx, { id: "v", level: "L1", name: "Plan", crop, ...more })],
  ["ceilingView", (ctx: ScriptContext, more: object) => documents.ceilingView(ctx, { id: "v", level: "L1", name: "RCP", crop, ...more })],
  ["sectionView", (ctx: ScriptContext, more: object) => documents.sectionView(ctx, { id: "v", name: "Section", ...cut, ...more })],
  ["elevationView", (ctx: ScriptContext, more: object) => documents.elevationView(ctx, { id: "v", name: "Elevation", ...cut, ...more })],
] as const;

describe.each(MAKERS)("documents.%s", (name, make) => {
  it("hides categories when it is made, and when it is changed, and shows them again", async () => {
    const shown = await run((ctx) => make(ctx, {}));
    const made = await run((ctx) => { make(ctx, { hide: ["walls", "pipe", "duct"] }); return documents.viewSettings(ctx, "v").hiddenCategories; });
    expect(made.report).toEqual(["walls", "pipe", "duct"]);
    expect(lines(made.model, "v")).toBeLessThan(lines(shown.model, "v"));
    const changed = await run((ctx) => documents.setView(ctx, "v", { hide: ["walls", "pipe", "duct"] }), shown.model);
    expect(sceneToSvg(buildViewScene(changed.model, "v").scene)).toBe(sceneToSvg(buildViewScene(made.model, "v").scene));
    const back = await run((ctx) => documents.setView(ctx, "v", { hide: [] }), changed.model);
    expect(sceneToSvg(buildViewScene(back.model, "v").scene)).toBe(sceneToSvg(buildViewScene(shown.model, "v").scene));
  });

  it("answers the stored name with the option to use", async () => {
    for (const given of ["hiddenCategories", "hideCategories"]) {
      const stopped = run((ctx) => make(ctx, { [given]: ["walls"] }));
      await expect(stopped).rejects.toBeInstanceOf(ScriptRunError);
      await expect(stopped).rejects.toThrow(`Unknown documents.${name} option "${given}" (did you mean "hide"?)`);
    }
    await expect(run((ctx) => make(ctx, { hiddenElementIds: ["wall"] }))).rejects.toThrow("hideElements");
    await expect(run((ctx) => make(ctx, { invisible: ["walls"] }))).rejects.toThrow(`Unknown documents.${name} option "invisible"`);
  });
});

it("answers the stored names on a change, a template and a saved 3D view", async () => {
  const plan = (ctx: ScriptContext) => documents.planView(ctx, { id: "v", level: "L1", name: "Plan" });
  await expect(run((ctx) => { plan(ctx); documents.setView(ctx, "v", { hiddenCategories: ["walls"] } as never); })).rejects.toThrow('"hiddenCategories" (did you mean "hide"?)');
  await expect(run((ctx) => { plan(ctx); documents.setView(ctx, "v", { hiddenElementIds: ["wall"] } as never); })).rejects.toThrow('"hiddenElementIds" (did you mean "hideElements"?)');
  await expect(run((ctx) => documents.viewTemplate(ctx, { name: "T", locks: ["category_overrides"], hiddenCategories: ["walls"] } as never))).rejects.toThrow('"hiddenCategories" (did you mean "hide"?)');
  await expect(run((ctx) => documents.view3d(ctx, { name: "3D", hide: ["walls"] } as never))).rejects.toThrow('"hide" (set it afterwards with documents.setView and `hide`)');
  const three = await run((ctx) => { documents.view3d(ctx, { id: "v3", name: "3D" }); documents.setView(ctx, "v3", { hide: ["walls"] }); return documents.viewSettings(ctx, "v3").hiddenCategories; });
  expect(three.report).toEqual(["walls"]);
});

it("takes every category the model has, and refuses one it hasn't without changing the view", async () => {
  const all = await run((ctx) => { documents.planView(ctx, { id: "v", level: "L1", name: "Plan", hide: [...VIEW_CATEGORIES] }); return documents.viewSettings(ctx, "v").hiddenCategories; });
  expect(all.report).toEqual([...VIEW_CATEGORIES]);
  await expect(run((ctx) => documents.setView(ctx, "v", { hide: ["plumbing"] } as never), all.model)).rejects.toThrow();
});

it("hides in one view and leaves the others, on the sheet too, and follows a template that locks it", async () => {
  const { model } = await run((ctx) => {
    for (const id of ["a", "b"]) documents.planView(ctx, { id, level: "L1", name: id });
    documents.setView(ctx, "b", { hide: ["walls"] });
    documents.sheet(ctx, { id: "s", number: "P-1", name: "Plans" });
    documents.place(ctx, "s", "a", { x: units.mm(150), y: units.mm(200) }, 96);
  });
  const reloaded = JSON.parse(JSON.stringify(model)) as ModelState;
  expect(lines(reloaded, "b")).toBeLessThan(lines(reloaded, "a"));
  const sheet = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, "s", { projectName: "P" }));
  const held = await run((ctx) => {
    const template = documents.viewTemplate(ctx, { name: "No walls", locks: ["category_overrides"], hide: ["walls"] });
    documents.applyViewTemplate(ctx, "a", template);
    return documents.viewSettings(ctx, "a").hiddenCategories;
  }, reloaded);
  expect(held.report).toEqual(["walls"]);
  expect(sheet(held.model).length).toBeLessThan(sheet(reloaded).length);
});
