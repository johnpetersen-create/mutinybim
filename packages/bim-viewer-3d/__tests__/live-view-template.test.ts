/**
 * @jest-environment jsdom
 *
 * A view that follows a view template shows what the template says in the live model, as its printed drawing does.
 * Before, the live model read only the view's own settings: a template that hides walls hid them on paper and nowhere else
 * until it was detached. The whole viewer runs here.
 */
jest.mock("three", () => jest.requireActual("./headless-viewer").headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => jest.requireActual("./headless-viewer").headlessFragments());

import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { bakeResolvedTemplateProps, DEFAULT_SETTINGS, planCommit, visibleViewLevelElements, withUpgradePolicy, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import { livePlanCutMm } from "../src/live-view";
import { ModelViewer3D } from "../src/viewer";
import { headlessViewer } from "./headless-viewer";

installFirstPartyAddOns();

type Command = { readonly type: string } & Readonly<Record<string, unknown>>;
const corner = (x: number, y: number) => ({ x, y });
const line = (y: number) => ({ kind: "line", start: corner(-6000, y), end: corner(6000, y) });
const duct = (idPrefix: string, y: number, elevationMm: number) => ({ type: "route_run", idPrefix, levelId: "L1", domain: "duct", size: { shape: "rect", width: 350, height: 250 }, elevationMm, system: { id: "sys-sa", kind: "supply_air", name: "Supply Air" }, points: [corner(-5000, y), corner(5000, y)] });
const BUILDING: readonly Command[] = [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_element", elementId: "floor", levelId: "L1", kind: "slab", size: { thicknessMm: 150 }, placement: { kind: "area", outline: [corner(-9000, -9000), corner(9000, -9000), corner(9000, 9000), corner(-9000, 9000)] } },
  { type: "create_element", elementId: "wall", levelId: "L1", kind: "wall", placement: line(2000), size: { thicknessMm: 200, heightMm: 2700 } },
  { type: "create_element", elementId: "beam", levelId: "L1", kind: "beam", placement: line(-2000), size: { widthMm: 150, depthMm: 300 } },
  duct("low", 4000, 500),
  duct("high", 5000, 2700),
];
const TRADES: Readonly<Record<string, string>> = { floor: "architecture", wall: "architecture", beam: "structure" };

const BARE = (() => {
  let model: ModelState = { modelId: "templated", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const [n, command] of BUILDING.entries()) {
    const request = { idempotencyKey: `step-${n}`, baseRevision: model.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command } as unknown as Parameters<typeof planCommit>[2];
    const done = withUpgradePolicy(() => true, () => planCommit(model, [], request, () => "2026-12-28T00:00:00.000Z", []));
    if (!done.ok) throw new Error(`${command.type}: ${done.error.message}`);
    model = done.model;
  }
  const elements = Object.fromEntries(Object.entries(model.elements).map(([id, el]) => [id, id in TRADES ? { ...el, partition: { level: "Level 1", zone: "Z1", discipline: TRADES[id] } } : el]));
  return { ...model, elements } as unknown as ModelState;
})();

type ViewType = "three_d" | "floor_plan" | "section" | "elevation";
const viewOf = (props: object, viewType: ViewType = "three_d") => ({ id: "v", kind: "view", name: "V", viewType, cropMin: corner(-9000, -9000), cropMax: corner(9000, 9000), props: { cropView: false, ...(viewType === "floor_plan" ? { level: "Level 1" } : {}), ...props } }) as unknown as ViewElement;
const templated = (props: object = {}, viewType?: ViewType) => viewOf({ ...props, viewTemplateId: "vt" }, viewType);
/** The building with its open view and, when given, the template the view may follow. */
const withTemplate = (view: ViewElement, locks: readonly string[] | null, props: object = {}): ModelState => ({
  ...BARE,
  elements: { ...BARE.elements, v: view, ...(locks ? { vt: { id: "vt", kind: "view_template", name: "Frame only", locks, props } } : {}) },
}) as unknown as ModelState;
/** The view as Detach leaves it: the template's settings copied in. */
const detached = (model: ModelState, view: ViewElement) => ({ ...view, props: bakeResolvedTemplateProps(model.elements, view) }) as ViewElement;

let dispose = () => {};
afterEach(() => dispose());

function opened(model: ModelState, view: ViewElement) {
  const made = headlessViewer(ModelViewer3D);
  ({ dispose } = made);
  const { viewer, pass } = made;
  type Inside = {
    readonly hiddenElements: ReadonlySet<string>;
    readonly nativeEntries: readonly { readonly solids: readonly { readonly elementId: string }[]; readonly object: { traverse(see: (o: { material?: { transparent: boolean; opacity: number }; isLineSegments?: true }) => void): void } }[];
    drawPlanTexts(texts: readonly unknown[], scale: number, elevationMm: number): void;
  };
  const inside = viewer as unknown as Inside;
  // jsdom has no 2D canvas to paint the plan's words on.
  const planTexts = jest.spyOn(inside, "drawPlanTexts").mockImplementation(() => {});
  viewer.setCategoryView(view);
  // Plan mode first: the view range and other trades' runs are worked out when the model is drawn, and changing mode draws nothing again.
  if (view.viewType === "floor_plan") viewer.setMode("plan", livePlanCutMm(model, view, 0));
  viewer.setAuthored(model);
  const hidden = () => [...inside.hiddenElements].sort();
  /** Who is drawn see-through. */
  const faded = () => {
    const ids = new Set<string>();
    for (const { solids, object } of inside.nativeEntries) object.traverse((o) => {
      if (!o.isLineSegments && o.material?.transparent && o.material.opacity < 1) for (const { elementId } of solids) ids.add(elementId);
    });
    return [...ids].sort();
  };
  return { viewer, pass, hidden, faded, textScale: () => planTexts.mock.lastCall?.[1], drawn: jest.spyOn(viewer, "setAuthored") };
}

const FRAME_ONLY = { hiddenCategories: ["walls"], discipline: "structure" };
const FRAME_LOCKS = ["category_overrides", "discipline"];

test("a template that hides walls and shows Structure does so live, and detaching it changes nothing", () => {
  const view = templated();
  const model = withTemplate(view, FRAME_LOCKS, FRAME_ONLY);
  const { viewer, hidden, faded } = opened(model, view);
  const follows = { hidden: hidden(), faded: faded() };
  expect(follows.hidden).toEqual(["wall"]);
  expect(follows.faded).toContain("floor");
  expect(follows.faded).not.toContain("beam");
  viewer.setCategoryView(detached(model, view));
  viewer.setAuthored(model);
  expect({ hidden: hidden(), faded: faded() }).toEqual(follows);
});

test("the template wins over the view's own setting only where it is locked and sets one", () => {
  const own = templated({ hiddenCategories: ["structure"], discipline: "architecture" });
  expect(opened(withTemplate(own, FRAME_LOCKS, FRAME_ONLY), own).hidden()).toEqual(["wall"]);
  dispose();
  expect(opened(withTemplate(own, ["discipline"], FRAME_ONLY), own).hidden()).toEqual(["beam"]);
  dispose();
  expect(opened(withTemplate(own, FRAME_LOCKS, { discipline: "structure" }), own).hidden()).toEqual(["beam"]);
});

test("editing only the template changes the next draw, with the same view open", () => {
  const view = templated();
  const { viewer, hidden, drawn } = opened(withTemplate(view, FRAME_LOCKS, FRAME_ONLY), view);
  expect(hidden()).toEqual(["wall"]);
  viewer.setAuthored(withTemplate(view, FRAME_LOCKS, { hiddenCategories: ["structure"] }));
  expect(hidden()).toEqual(["beam"]);
  expect(drawn).toHaveBeenCalledTimes(1);
});

test("a view whose template is gone shows its own settings", () => {
  const view = templated({ hiddenCategories: ["structure"] });
  expect(opened(withTemplate(view, null), view).hidden()).toEqual(["beam"]);
});

test("a walk in a view its template shows for one trade is solid, and see-through again after, one draw each way", () => {
  const view = templated();
  const { viewer, pass, faded, drawn } = opened(withTemplate(view, ["discipline"], { discipline: "structure" }), view);
  const before = faded();
  expect(before).toContain("wall");
  viewer.dropIntoGameWalk({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
  pass(0.1);
  expect([faded(), drawn.mock.calls.length]).toEqual([[], 1]);
  viewer.setGameWalk(false);
  expect([faded(), drawn.mock.calls.length]).toEqual([before, 2]);
});

test("a game's own view follows its template too", () => {
  const plain = viewOf({});
  const game = { ...templated(), id: "game" } as ViewElement;
  const { viewer, pass, hidden } = opened(withTemplate(plain, FRAME_LOCKS, FRAME_ONLY), plain);
  viewer.dropIntoGameWalk({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
  pass(0.1);
  expect(hidden()).toEqual([]);
  viewer.wearView(game);
  expect(hidden()).toEqual(["wall"]);
});

const ducts = (model: ModelState, prefix: string) => Object.keys(model.elements).filter((id) => id.startsWith(`${prefix}-`)).sort();

test.each([
  ["its template's", templated(), ["discipline"]],
  ["its own", viewOf({ discipline: "structure" }), null],
] as const)("a 3D view opened from a live plan fades other trades' runs, by %s discipline", (_whose, view, locks) => {
  const model = withTemplate(view, locks, { discipline: "structure" });
  const runs = [...ducts(model, "low"), ...ducts(model, "high")];
  expect(runs).toHaveLength(2);
  const plan = { ...view, id: "plan", viewType: "floor_plan" } as ViewElement;
  const { viewer, hidden, faded } = opened(model, plan);
  expect(hidden()).toEqual(expect.arrayContaining(runs));
  // The editor draws the 3D view before it leaves plan mode, and leaving draws nothing again.
  viewer.setCategoryView(view);
  viewer.setAuthored(model);
  viewer.setMode("3d");
  expect(hidden()).toEqual([]);
  expect(faded()).toEqual(expect.arrayContaining(runs));
});

test.each(["section", "elevation"] as const)("opening a %s from plan fades other trades before a second draw", (type) => {
  const view = templated({}, type);
  const model = withTemplate(view, ["discipline"], { discipline: "structure" });
  const runs = [...ducts(model, "low"), ...ducts(model, "high")];
  expect(runs).toHaveLength(2);
  const plan = { ...view, id: "plan", viewType: "floor_plan" } as ViewElement;
  const { viewer, hidden, faded } = opened(model, plan);
  expect(hidden()).toEqual(expect.arrayContaining(runs));
  viewer.setCategoryView(view);
  viewer.setAuthored(model);
  expect(hidden()).toEqual([]);
  expect(faded()).toEqual(expect.arrayContaining(runs));
});

describe("a live plan follows its template", () => {
  /** What the plan hides, and that it is what its printed drawing leaves out. */
  const hiddenAsPrinted = (model: ModelState, view: ViewElement) => {
    const hides = opened(model, view).hidden();
    const printed = new Set(visibleViewLevelElements(model, view).map((el) => el.id as string));
    for (const id of [...ducts(model, "low"), ...ducts(model, "high"), "wall"]) expect([id, hides.includes(id)]).toEqual([id, !printed.has(id)]);
    return hides;
  };

  test("its view range", () => {
    const view = templated({}, "floor_plan");
    const model = withTemplate(view, ["view_range"], { viewBottomMm: 0, cutHeightMm: 1200, viewTopMm: 1500 });
    const hides = hiddenAsPrinted(model, view);
    expect(ducts(model, "high").length).toBeGreaterThan(0);
    expect(hides).toEqual(expect.arrayContaining(ducts(model, "high")));
    for (const id of ducts(model, "low")) expect(hides).not.toContain(id);
  });

  test("the trade it is drawn for, whose plans leave out other trades' runs", () => {
    const view = templated({}, "floor_plan");
    const model = withTemplate(view, ["discipline"], { discipline: "plumbing" });
    expect(hiddenAsPrinted(model, view)).toEqual(expect.arrayContaining([...ducts(model, "high"), ...ducts(model, "low")]));
  });

  test("its scale, for the plan's words", () => {
    const view = templated({ scale: 48 }, "floor_plan");
    expect(opened(withTemplate(view, ["detail_level"], { scale: 24 }), view).textScale()).toBe(24);
    dispose();
    expect(opened(withTemplate(view, [], { scale: 24 }), view).textScale()).toBe(48);
  });

  test("its cut height, on a level with nothing to raise the cut", () => {
    const view = { ...templated({ level: "Level 9", cutHeightMm: 1000 }, "floor_plan") } as ViewElement;
    expect(livePlanCutMm(withTemplate(view, ["view_range"], { cutHeightMm: 2000 }), view, 0)).toBe(2000);
    expect(livePlanCutMm(withTemplate(view, null), view, 0)).toBe(1000);
  });
});
