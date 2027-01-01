/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Show only (`showOnlyDisciplines`) with `referenceLabels` on one view. The first decides which objects are there. The
 * second only decides which of another discipline's members that are there print their automatic labels.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  buildSheetSceneFor, buildViewScene, commandSchema, elementInkIn, executeCommand, resolveViewElement, resolveViewProps, sceneToSvg, visibleViewLevelElements, withUpgradePolicy,
  DEFAULT_SETTINGS, VIEW_REFERENCE_LABELS_FEATURE, VIEW_SHOW_ONLY_FEATURE, type ModelState, type ViewElement, type ViewProps,
} from "@permitzip/bim-kernel";
import { liveDisplayOf } from "../../bim-viewer-3d/src/live-display";
import { livePlanSymbols } from "../../bim-viewer-3d/src/live-plan-graphics";

installFirstPartyAddOns();

const FT = 304.8;
const S = "structure", M = "mechanical";
type Step = Record<string, unknown> & { type: string };
const attempt = (m: ModelState, command: Step, reads: (feature: string) => boolean = () => true) => withUpgradePolicy(reads, () => executeCommand(m, commandSchema.parse(command)));
function run(m: ModelState, ...commands: Step[]): ModelState {
  return commands.reduce((model, command) => {
    const r = attempt(model, command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
  }, m);
}
const beam = (elementId: string, yFt: number, section: string, baseOffsetMm = 0): Step => ({
  type: "create_element", elementId, kind: "beam", levelId: "l1", classId: "struct.beam_steel", label: section, values: { "struct.section": section }, baseOffsetMm,
  placement: { kind: "line", start: { x: 0, y: yFt * FT }, end: { x: 20 * FT, y: yFt * FT } }, size: { widthMm: 150, depthMm: 400 },
});
const crop = { min: { x: -5 * FT, y: -5 * FT }, max: { x: 25 * FT, y: 15 * FT } };
/** A beam at the plan's level, one over its cut, a wall and a duct. */
const floor = run({ modelId: "m", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS },
  { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 },
  beam("low", 2, "W16X26"), beam("high", 8, "W18X35", 10 * FT),
  { type: "create_element", elementId: "wall", kind: "wall", levelId: "l1", placement: { kind: "line", start: { x: 0, y: 11 * FT }, end: { x: 20 * FT, y: 11 * FT } } },
  { type: "route_run", idPrefix: "supply", levelId: "l1", domain: "duct", size: { shape: "round", diameter: 304.8 }, elevationMm: 2 * FT, system: { id: "sa", kind: "supply_air", name: "SA" }, points: [{ x: 0, y: 5 * FT }, { x: 20 * FT, y: 5 * FT }] });
const THINGS = ["low", "high", "wall", "supply-s1"];

const withPlan = (props: Record<string, unknown>, ...before: Step[]): ModelState => run(floor, ...before,
  { type: "create_view", viewId: "v", name: "Plan", viewType: "floor_plan", crop, props: { level: "Level 1", scale: 48, cutHeightMm: 4 * FT, discipline: M, ...props } },
  { type: "create_sheet", sheetId: "s1", number: "M-1", name: "PLAN" },
  { type: "place_viewport", viewportId: "vp", sheetId: "s1", viewId: "v", center: { x: 300, y: 300 }, scale: 48 });
const viewOf = (m: ModelState, id = "v") => m.elements[id as ViewElement["id"]] as ViewElement;
const set = (props: Record<string, unknown>): Step => ({ type: "set_view_properties", viewId: "v", props });
const sizesIn = (svg: string) => ["W16", "W18"].filter((w) => new RegExp(`>${w}[×X]`).test(svg));
/** What the plan draws and the sizes it prints, once the plan by itself, its sheet and the live plan agree on them. */
function plan(m: ModelState): { readonly drawn: string[]; readonly sizes: string[] } {
  const view = resolveViewElement(m.elements, viewOf(m));
  const ids = new Set<string>(visibleViewLevelElements(m, view).map((el) => el.id));
  const drawn = THINGS.filter((id) => ids.has(id)), sizes = sizesIn(sceneToSvg(buildViewScene(m, "v").scene));
  expect(sizesIn(sceneToSvg(buildSheetSceneFor(m, "s1", { projectName: "Test" })))).toEqual(sizes);
  const look = liveDisplayOf(m, null, view);
  const live = livePlanSymbols(m, { levelId: "l1", scale: 48, detail: "medium", levels: null, hasBody: () => true, view, hidden: (id) => { const el = m.elements[id as keyof typeof m.elements]; return el !== undefined && look?.(el).visible === false; } })
    .texts.flatMap(({ text }) => (/^W1[68]/.test(text) ? [text.slice(0, 3)] : [])).sort();
  expect(live).toEqual(sizes);
  return { drawn, sizes };
}
const EVERY = { showReferenceDisciplines: ["all"] };
const BEAMS = ["low", "high"], SIZES = ["W16", "W18"];

describe("a mechanical plan", () => {
  it.each<[string, Record<string, unknown>, string[], string[]]>([
    ["all for reference with the structure's labels", { ...EVERY, referenceLabels: [S] }, THINGS, SIZES],
    ["... showing only its own work and the structure's", { ...EVERY, referenceLabels: [S], showOnlyDisciplines: [M, S] }, [...BEAMS, "supply-s1"], SIZES],
    ["... showing only its own work", { ...EVERY, referenceLabels: [S], showOnlyDisciplines: [M] }, ["supply-s1"], []],
    ["... showing only its own work, though every label is asked for", { ...EVERY, referenceLabels: ["all"], showOnlyDisciplines: [M] }, ["supply-s1"], []],
    ["... with no labels", { ...EVERY, referenceLabels: [], showOnlyDisciplines: [M, S] }, [...BEAMS, "supply-s1"], []],
    ["Show only alone brings the structure in without its sizes", { showOnlyDisciplines: [M, S] }, [...BEAMS, "supply-s1"], []],
    ["Show only and the structure named for reference", { showReferenceDisciplines: [S], showOnlyDisciplines: [M, S] }, [...BEAMS, "supply-s1"], SIZES],
    ["Show only and labels, with nothing for reference", { referenceLabels: [S], showOnlyDisciplines: [M, S] }, [...BEAMS, "supply-s1"], SIZES],
  ])("%s", (_, props, drawn, sizes) => {
    expect(plan(withPlan(props))).toEqual({ drawn, sizes });
  });
});

describe("settings that name one element", () => {
  const A = "architecture";
  const door: Step = { type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "wall", s: 10 * FT, side: 1, mark: "D7", size: { widthMm: 900, heightMm: 2100 } };
  const marksOf = (m: ModelState) => buildViewScene(m, "v").scene.primitives.flatMap((p) => (p.kind === "text" && p.text === "D7" ? [p.at] : []));

  it("a mark moved by hand goes with its door, and comes back where it was put", () => {
    const shown = { discipline: A, showOnlyDisciplines: [A] };
    const [usual] = marksOf(withPlan(shown, door));
    const moved = withPlan({ ...shown, openingMarks: { door: { move: { x: 4, y: 6 } } } }, door);
    if (!usual) throw new Error("the plan prints no D7");
    const there = [{ x: expect.closeTo(usual.x + 4, 6), y: expect.closeTo(usual.y - 6, 6) }];
    expect(marksOf(moved)).toEqual(there);
    const without = run(moved, set({ showOnlyDisciplines: [S] }));
    expect(marksOf(without)).toEqual([]);
    expect(marksOf(run(without, set({ showOnlyDisciplines: [A] })))).toEqual(there);
  });

  it("full ink doesn't bring back an element Show only leaves out", () => {
    const m = withPlan({ ...EVERY, showOnlyDisciplines: [M], fullInkElementIds: ["low"] });
    const ink = (model: ModelState) => elementInkIn(model, viewOf(model), model.elements["low" as ViewElement["id"]] as never);
    expect(plan(m).drawn).toEqual(["supply-s1"]);
    expect(ink(m)).toEqual({ tone: null, rule: "hidden" });
    const both = run(m, set({ showOnlyDisciplines: [M, S] }));
    expect(plan(both).drawn).toEqual([...BEAMS, "supply-s1"]);
    expect(ink(both)).toEqual({ tone: "ink", rule: "full_ink" });
  });
});

it("changes nothing on a section or in 3D, where Show only still decides what is there", () => {
  const views = (props: Record<string, unknown>) => run(floor,
    { type: "create_view", viewId: "cut", name: "Cut", viewType: "section", crop: { min: { x: -1000, y: -1000 }, max: { x: 5000, y: 5000 } }, props: { scale: 48, discipline: M, section: { start: { x: 10 * FT, y: -2 * FT }, end: { x: 10 * FT, y: 14 * FT }, direction: 1, depthMm: 3000 }, ...props } },
    { type: "create_3d_view", viewId: "model", name: "Model", lookFrom: "south_west" },
    { type: "set_view_properties", viewId: "model", props });
  const cut = (m: ModelState) => sceneToSvg(buildViewScene(m, "cut").scene);
  const in3d = (m: ModelState) => { const look = liveDisplayOf(m, null, viewOf(m, "model")); return THINGS.filter((id) => look?.(m.elements[id as ViewElement["id"]] as never).visible ?? true); };
  const [plain, ducts] = [views({}), views({ showOnlyDisciplines: [M] })];
  expect(cut(ducts)).not.toBe(cut(plain));
  expect([in3d(plain), in3d(ducts)]).toEqual([THINGS, ["supply-s1"]]);
  for (const referenceLabels of [[], [S], ["all"]]) {
    expect(cut(views({ referenceLabels }))).toBe(cut(plain));
    expect(cut(views({ referenceLabels, showOnlyDisciplines: [M] }))).toBe(cut(ducts));
    expect(in3d(views({ referenceLabels, showOnlyDisciplines: [M] }))).toEqual(["supply-s1"]);
  }
});

describe("the two settings as they are stored", () => {
  const BOTH = { showOnlyDisciplines: [M, S], referenceLabels: [S] };
  const pair = (props: ViewProps | undefined) => [props?.showOnlyDisciplines, props?.referenceLabels];
  const template = (props: Record<string, unknown>): Step => ({ type: "create_view_template", viewTemplateId: "t", name: "Ducts", locks: ["discipline"], props: { discipline: M, ...EVERY, ...props } });
  const change = (props: Record<string, unknown>): Step => ({ type: "update_view_template", viewTemplateId: "t", props });
  const followed = (m: ModelState) => pair(resolveViewProps(m.elements, viewOf(m)).props);

  it("are cleared one at a time on a view, or both at once", () => {
    const m = withPlan({ ...EVERY, ...BOTH });
    expect(pair(viewOf(run(m, set({ referenceLabels: null }))).props)).toEqual([[M, S], undefined]);
    expect(pair(viewOf(run(m, set({ showOnlyDisciplines: [] }))).props)).toEqual([undefined, [S]]);
    const bare = viewOf(run(m, set({ showOnlyDisciplines: [], referenceLabels: null }))).props;
    expect(bare).not.toHaveProperty("showOnlyDisciplines");
    expect(bare).not.toHaveProperty("referenceLabels");
    expect(pair(viewOf(run(m, set({ showOnlyDisciplines: [M], referenceLabels: [] }))).props)).toEqual([[M], []]);
  });

  it("both come from the template that holds the discipline, each cleared by itself", () => {
    const m = withPlan({ viewTemplateId: "t" }, template(BOTH));
    expect(followed(m)).toEqual([[M, S], [S]]);
    expect(plan(m)).toEqual({ drawn: [...BEAMS, "supply-s1"], sizes: SIZES });
    const quiet = run(m, change({ referenceLabels: null })), whole = run(m, change({ showOnlyDisciplines: [] }));
    expect(followed(quiet)).toEqual([[M, S], undefined]);
    expect(plan(quiet)).toEqual({ drawn: [...BEAMS, "supply-s1"], sizes: [] });
    expect(followed(whole)).toEqual([undefined, [S]]);
    expect(plan(whole)).toEqual({ drawn: THINGS, sizes: SIZES });
    expect(followed(run(m, change({ showOnlyDisciplines: [], referenceLabels: null })))).toEqual([undefined, undefined]);
  });

  it("name the one an older page or server can't keep", () => {
    const m = withPlan(EVERY);
    const said = (props: Record<string, unknown>, lacks: string) => [set(props), template(props)].map((command) => { const r = attempt(m, command, (f) => f !== lacks); return r.ok ? "" : r.error.message; });
    for (const words of said(BOTH, VIEW_SHOW_ONLY_FEATURE)) expect(words).toMatch(/^Show only can't be saved/);
    for (const words of said(BOTH, VIEW_REFERENCE_LABELS_FEATURE)) expect(words).toMatch(/labels a plan prints can't be saved/);
    expect(said({ referenceLabels: [S] }, VIEW_SHOW_ONLY_FEATURE)).toEqual(["", ""]);
    expect(said({ showOnlyDisciplines: [M] }, VIEW_REFERENCE_LABELS_FEATURE)).toEqual(["", ""]);
  });

  it("both go with a duplicated view", () => {
    const m = run(withPlan({ ...EVERY, ...BOTH }), { type: "duplicate_view", viewId: "v", newViewId: "copy" });
    expect(pair(viewOf(m, "copy").props)).toEqual([[M, S], [S]]);
  });
});
