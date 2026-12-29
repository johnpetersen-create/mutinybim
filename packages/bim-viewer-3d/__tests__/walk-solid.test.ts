/**
 * @jest-environment jsdom
 *
 * A view drawn for one trade shows the others see-through, as its sheet does. Whoever walks in that view stands
 * in the building, so everything around them is solid. The whole viewer runs here.
 */
import { DEFAULT_SETTINGS, planCommit, playCopy, withUpgradePolicy, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import { ModelViewer3D } from "../src/viewer";
import { headlessViewer } from "./headless-viewer";

jest.mock("three", () => jest.requireActual("./headless-viewer").headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => jest.requireActual("./headless-viewer").headlessFragments());

type Command = { readonly type: string } & Readonly<Record<string, unknown>>;
const corner = (x: number, y: number) => ({ x, y });
const line = (y: number) => ({ kind: "line", start: corner(-6000, y), end: corner(6000, y) });
const BUILDING: readonly Command[] = [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_element", elementId: "floor", levelId: "L1", kind: "slab", size: { thicknessMm: 150 }, placement: { kind: "area", outline: [corner(-9000, -9000), corner(9000, -9000), corner(9000, 9000), corner(-9000, 9000)] } },
  { type: "create_element", elementId: "wall", levelId: "L1", kind: "wall", placement: line(2000), size: { thicknessMm: 200, heightMm: 2700 } },
  { type: "create_element", elementId: "beam", levelId: "L1", kind: "beam", placement: line(-2000), size: { widthMm: 150, depthMm: 300 } },
];
const TRADES: Readonly<Record<string, string>> = { floor: "architecture", wall: "architecture", beam: "structure" };

function build(): ModelState {
  let model: ModelState = { modelId: "solid", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const [n, command] of BUILDING.entries()) {
    const request = { idempotencyKey: `step-${n}`, baseRevision: model.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command } as unknown as Parameters<typeof planCommit>[2];
    const done = withUpgradePolicy(() => true, () => planCommit(model, [], request, () => "2026-12-24T00:00:00.000Z", []));
    if (!done.ok) throw new Error(`${command.type}: ${done.error.message}`);
    model = done.model;
  }
  const elements = Object.fromEntries(Object.entries(model.elements).map(([id, el]) => [id, id in TRADES ? { ...el, partition: { level: "L1", zone: "Z1", discipline: TRADES[id] } } : el]));
  return { ...model, elements } as unknown as ModelState;
}

const view = (props: object, id = "room") => ({ id, kind: "view", name: id, viewType: "three_d", cropMin: corner(-9000, -9000), cropMax: corner(9000, 9000), props: { cropView: false, ...props } }) as unknown as ViewElement;

let dispose = () => {};
afterEach(() => dispose());

function opened(shown: ViewElement) {
  const made = headlessViewer(ModelViewer3D);
  ({ dispose } = made);
  const { viewer, pass } = made;
  viewer.setCategoryView(shown);
  viewer.setAuthored(build());
  type Inside = { nativeEntries: readonly { readonly solids: readonly { readonly elementId: string }[]; readonly object: { traverse(see: (o: { material?: { transparent: boolean; opacity: number }; isLineSegments?: true }) => void): void } }[] };
  /** Who is drawn see-through. */
  const faded = () => {
    const ids = new Set<string>();
    for (const { solids, object } of (viewer as unknown as Inside).nativeEntries) object.traverse((o) => {
      if (!o.isLineSegments && o.material?.transparent && o.material.opacity < 1) for (const { elementId } of solids) ids.add(elementId);
    });
    return [...ids].sort();
  };
  const walk = () => { viewer.dropIntoGameWalk({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }); pass(0.1); };
  return { viewer, pass, faded, walk, drawn: jest.spyOn(viewer, "setAuthored") };
}

test("other trades are solid while someone walks in a trade's view, and see-through again once they stop", () => {
  const { viewer, faded, walk, drawn, pass } = opened(view({ discipline: "architecture" }));
  expect(faded()).toEqual(["beam"]);
  walk();
  expect(faded()).toEqual([]);
  expect(drawn).not.toHaveBeenCalled();
  // An edit by someone else is drawn the same way, and no frame looks through the model again.
  viewer.setAuthored(build());
  expect(faded()).toEqual([]);
  drawn.mockClear();
  pass(1);
  expect(drawn).not.toHaveBeenCalled();
  viewer.setGameWalk(false);
  expect(faded()).toEqual(["beam"]);
  expect(drawn).not.toHaveBeenCalled();
});

test("a view of every trade isn't drawn again for a walk", () => {
  const { viewer, walk, drawn } = opened(view({}));
  walk();
  viewer.setGameWalk(false);
  expect(drawn).not.toHaveBeenCalled();
});

test("a walk in another style keeps the same authored bodies in both directions", () => {
  const { viewer, faded, walk, drawn } = opened(view({ discipline: "architecture" }));
  // As on a computer with the graphics for it.
  const inside = viewer as unknown as { renderQuality: string; deviceBudgets: object };
  Object.assign(inside, { renderQuality: "standard", deviceBudgets: { ...inside.deviceBudgets, realPictures: true } });
  viewer.setWalkVisualStyle("realistic");
  walk();
  expect([viewer.getVisualStyle(), faded(), drawn.mock.calls.length]).toEqual(["realistic", [], 0]);
  viewer.setGameWalk(false);
  expect([faded(), drawn.mock.calls.length]).toEqual([["beam"], 0]);
});

test("a game's view is solid too, whichever trade it was made for", () => {
  const { viewer, faded, walk, drawn } = opened(view({ discipline: "architecture" }));
  walk();
  drawn.mockClear();
  viewer.wearView(view({ discipline: "structure" }, "game"));
  expect([faded(), drawn.mock.calls.length]).toEqual([[], 1]);
  viewer.setGameWalk(false);
  expect([faded(), drawn.mock.calls.length]).toEqual([["beam"], 2]);
});

test("what a view asks to be see-through stays so in a walk, for a guest as for the host", () => {
  const own = view({ discipline: "architecture", categoryOverrides: { structure: { halftone: true } } });
  const guests = playCopy({ ...build(), elements: { ...build().elements, room: own } } as unknown as ModelState, "room").model.elements["room" as ViewElement["id"]];
  for (const shown of [own, guests]) {
    const { faded, walk } = opened(shown as ViewElement);
    walk();
    expect(faded()).toEqual(["beam"]);
    dispose();
  }
});

test("five re-entries keep the meshes and buffers of a large model, including same-finish beams in different trades", () => {
  const { viewer, faded, drawn } = opened(view({ discipline: "architecture" }));
  const base = build();
  const beam = Object.entries(base.elements).find(([id]) => id === "beam")?.[1];
  const beams = Object.fromEntries(Array.from({ length: 4100 }, (_, i) => {
    const id = "b" + i;
    return [id, {
      ...beam, id, placement: line(10000 + 300 * i),
      partition: { level: "L1", zone: "Z1", discipline: i % 2 ? "architecture" : "structure" },
    }];
  }));
  viewer.setAuthored({ ...base, elements: { ...base.elements, ...beams } } as unknown as ModelState);
  const before = faded();
  expect(before).toHaveLength(2051);
  expect(before).toContain("b0");
  expect(before).not.toContain("b1");
  const entries = viewer["nativeEntries"];
  const objects = entries.map(({ object }) => object);
  const geometry = objects.map(object => "geometry" in object ? object.geometry : null);
  expect(geometry.some(Boolean)).toBe(true);
  const changes: boolean[] = [];
  const off = viewer.onGameWalkChange(on => changes.push(on));
  drawn.mockClear();
  viewer.setGameWalk(true);
  for (let i = 0; i < 5; i++) {
    viewer.setGameWalk(false);
    expect(faded()).toEqual(before);
    viewer.setGameWalk(true);
    expect(faded()).toEqual([]);
    expect(viewer["nativeEntries"]).toBe(entries);
    entries.forEach(({ object }, index) => {
      expect(object).toBe(objects[index]);
      if ("geometry" in object) expect(object.geometry).toBe(geometry[index]);
    });
  }
  off();
  viewer.setGameWalk(false);
  expect(changes).toEqual([true, ...Array(5).fill([false, true]).flat()]);
  expect(drawn).not.toHaveBeenCalled();
});

test("a shaded walk starts light, keeps its pixel budget across frames and restores the view on exit", () => {
  const { viewer, walk, pass } = opened(view({}));
  let ratio = 2;
  jest.spyOn(viewer.renderer, "getPixelRatio").mockImplementation(() => ratio);
  const resize = jest.spyOn(viewer.renderer, "setPixelRatio").mockImplementation(value => { ratio = value; });
  Object.assign(viewer, { softwareGpu: false, size: () => ({ width: 3840, height: 2160 }) });
  walk();
  expect(ratio).toBe(0.25);
  viewer.requestRedraw();
  pass(0.05);
  expect(resize).toHaveBeenCalledTimes(1);
  viewer.setGameWalk(false);
  expect(ratio).toBe(2);
});

test("changing quality in a walk replaces the ratio restored when leaving", () => {
  const { viewer, walk, pass } = opened(view({}));
  let ratio = 2;
  jest.spyOn(viewer.renderer, "getPixelRatio").mockImplementation(() => ratio);
  jest.spyOn(viewer.renderer, "setPixelRatio").mockImplementation(value => { ratio = value; });
  Object.assign(viewer, { softwareGpu: false, size: () => ({ width: 1280, height: 720 }) });
  walk();
  viewer.setRenderQuality("draft");
  pass(0.05);
  expect(ratio).toBe(0.5);
  viewer.setGameWalk(false);
  expect(ratio).toBe(1);
});

test("the software renderer starts a Draft walk at 256 by 144 and restores the viewport after the walk", () => {
  const { viewer, walk } = opened(view({}));
  let ratio = 1;
  jest.spyOn(viewer.renderer, "getPixelRatio").mockImplementation(() => ratio);
  jest.spyOn(viewer.renderer, "setPixelRatio").mockImplementation(value => { ratio = value; });
  Object.assign(viewer, { size: () => ({ width: 1280, height: 720 }) });
  viewer.setRenderQuality("draft");
  walk();
  expect(ratio).toBe(0.2);
  viewer.setGameWalk(false);
  expect(ratio).toBe(1);
});

test("built-in realistic Draft draws get the same distance pass while other backends own their entire frame", () => {
  const { viewer, walk } = opened(view({}));
  viewer.setRenderQuality("draft");
  walk();
  const entries = viewer["nativeEntries"];
  const before = viewer["activeBackend"];
  const previousId = viewer["activeBackendId"];
  const render = jest.fn(() => true);
  const camera = viewer["perspective"];
  const frame = { quality: "draft" } as NonNullable<Parameters<ModelViewer3D["renderScene"]>[1]>;
  Object.assign(viewer, {
    visualStyle: "realistic", activeBackend: { render }, activeBackendId: "custom",
    nativeEntries: Array.from({ length: 101 }, () => entries[0]),
  });
  try {
    viewer["renderScene"](camera, frame);
    expect(viewer["walkDistance"]).toBeUndefined();
    Object.assign(viewer, { activeBackendId: "viewer.realistic" });
    viewer["renderScene"](camera, frame);
    expect(viewer["walkDistance"]).toBeDefined();
    expect(render).toHaveBeenCalledTimes(2);
  } finally {
    Object.assign(viewer, { visualStyle: "shaded", nativeEntries: entries, activeBackend: before, activeBackendId: previousId });
  }
});
