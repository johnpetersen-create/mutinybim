/**
 * @jest-environment jsdom
 *
 * A game played from another view brings its view along: what it hides, its light and how people move. The whole
 * viewer runs, so a walker here goes through the wall that view hides, as they would on screen.
 */
import { DEFAULT_SETTINGS, planCommit, playCopy, withUpgradePolicy, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import { ModelViewer3D } from "../src/viewer";
import { headlessViewer } from "./headless-viewer";

jest.mock("three", () => jest.requireActual("./headless-viewer").headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => jest.requireActual("./headless-viewer").headlessFragments());

type Command = { readonly type: string } & Readonly<Record<string, unknown>>;
const corner = (x: number, y: number) => ({ x, y });
const BUILDING: readonly Command[] = [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_element", elementId: "floor", levelId: "L1", kind: "slab", size: { thicknessMm: 150 }, placement: { kind: "area", outline: [corner(-9000, -9000), corner(9000, -9000), corner(9000, 9000), corner(-9000, 9000)] } },
  { type: "create_element", elementId: "north", levelId: "L1", kind: "wall", placement: { kind: "line", start: corner(-9000, 2000), end: corner(9000, 2000) }, size: { thicknessMm: 200, heightMm: 2700 } },
  { type: "create_element", elementId: "stage", levelId: "L1", kind: "slab", size: { thicknessMm: 150 }, placement: { kind: "area", outline: [corner(40000, 0), corner(50000, 0), corner(50000, 10000), corner(40000, 10000)] } },
];

function build(): ModelState {
  let model: ModelState = { modelId: "worn", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const [n, command] of BUILDING.entries()) {
    const request = { idempotencyKey: `step-${n}`, baseRevision: model.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command } as unknown as Parameters<typeof planCommit>[2];
    const done = withUpgradePolicy(() => true, () => planCommit(model, [], request, () => "2026-12-24T00:00:00.000Z", []));
    if (!done.ok) throw new Error(`${command.type}: ${done.error.message}`);
    model = done.model;
  }
  return model;
}

const view = (props: object) => ({ id: "night", kind: "view", name: "Night", viewType: "three_d", cropMin: corner(-9000, -9000), cropMax: corner(9000, 9000), props: { cropView: false, ...props } }) as unknown as ViewElement;
const NIGHT = view({ hiddenElementIds: ["north"], atmosphere: { darkness: 0.7 }, walkProfile: { eyeHeightMm: 900, abilities: { fly: false } } });

let dispose = () => {};
afterEach(() => dispose());

function walking() {
  const made = headlessViewer(ModelViewer3D);
  ({ dispose } = made);
  const { viewer, pass } = made;
  viewer.setAuthored(build());
  viewer.dropIntoGameWalk({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
  pass(0.5);
  const north = () => Math.round(viewer.walkPlace()?.at.y ?? NaN);
  const press = (type: string, code = "KeyW") => window.dispatchEvent(new KeyboardEvent(type, { code }));
  const forward = (seconds: number) => {
    press("keydown");
    pass(seconds);
    press("keyup");
  };
  return { viewer, pass, north, forward, press };
}

test("the wall a game's view hides is gone from the walk, to see and to walk through, until the walker leaves the game", () => {
  const { viewer, north, forward, pass } = walking();
  forward(3);
  const stopped = north();
  expect(stopped).toBeLessThan(2000);
  const ended = jest.fn();
  viewer.onGameWalkChange(ended);
  viewer.wearView(NIGHT);
  expect(viewer.hiddenElementCount()).toBe(1);
  expect([viewer.gameWalking(), north()]).toEqual([true, stopped]);
  forward(2);
  expect(north()).toBeGreaterThan(2500);
  // An edit by someone else is drawn the same way.
  viewer.setAuthored(build());
  expect(viewer.hiddenElementCount()).toBe(1);
  viewer.wearView(null);
  pass(0.1);
  expect(viewer.hiddenElementCount()).toBe(0);
  expect(ended).not.toHaveBeenCalled();
});

test.each([
  ["isn't cut off by a box the view has but doesn't crop at", false, 0],
  ["is cut off at the box the view crops at", true, 6],
])("a game's view %s, for a guest as for the host", (_what, cropView, planes) => {
  const box = { center: { x: 0, y: 0, z: 1000 }, halfSize: { x: 500, y: 500, z: 500 }, rotationDeg: 0 };
  const own = view({ cropView, cropBox3d: box });
  const guests = playCopy({ ...build(), elements: { ...build().elements, night: own } } as unknown as ModelState, "night").model.elements["night" as ViewElement["id"]];
  const { viewer } = walking();
  const cuts = () => (viewer as unknown as { cropBoxPlanes: readonly unknown[] }).cropBoxPlanes.length;
  for (const worn of [own, guests]) {
    viewer.wearView(null);
    viewer.wearView(worn as ViewElement);
    expect(cuts()).toBe(planes);
  }
});

test("it brings its light and its walkers' body, and the end of the walk gives the page's own back", () => {
  const { viewer, pass, press } = walking();
  const eyes = () => viewer.walkPlace() && (viewer as unknown as { gameWalk: { pose(): { eyeHeight: number } } }).gameWalk.pose().eyeHeight;
  const lit = () => (viewer as unknown as { litBy(): { darkness: number } }).litBy().darkness;
  const own = eyes() ?? 0;
  const flying: boolean[] = [];
  viewer.onGameFlightChange((on) => flying.push(on));
  for (const type of ["keydown", "keyup", "keydown", "keyup"]) press(type, "Space");
  pass(0.2);
  expect(flying).toEqual([true]);
  viewer.wearView(NIGHT);
  pass(3);
  // Nobody flies in this game, so they came down.
  expect(flying).toEqual([true, false]);
  expect(eyes()).toBeCloseTo(0.9, 1);
  expect(lit()).toBe(0.7);
  // What the page is lit by is still its own to change and to save.
  expect(viewer.getAtmosphere().darkness).toBe(0);
  viewer.setGameWalk(false);
  expect([viewer.hiddenElementCount(), lit()]).toEqual([0, 0]);
  viewer.wearView(NIGHT);
  expect(viewer.hiddenElementCount()).toBe(0);
  viewer.setGameWalk(true);
  pass(0.5);
  expect(eyes()).toBeCloseTo(own, 1);
});

const HALF_WAY = { x: -3, y: 0, z: 4 };
test.each([
  ["leaves the game", "is back where they put it on", false, HALF_WAY, HALF_WAY],
  ["ends the walk", "is back where they put it on", true, HALF_WAY, HALF_WAY],
  // Joining a meeting puts people beside the others, who can be in a game's own rooms already.
  ["leaves a game they joined there", "is back where their walk began", false, { x: 44, y: 0, z: -5 }, { x: 0, y: 0, z: 0 }],
])("whoever %s on a floor only its view shows %s", (_how, _where, ends, put, back) => {
  const { viewer, pass } = walking();
  viewer.setCategoryView(view({ hiddenElementIds: ["stage"] }));
  viewer.setAuthored(build());
  pass(0.1);
  const at = () => { const { x, y, z } = (viewer as unknown as { perspective: { position: { x: number; y: number; z: number } } }).perspective.position; return [x, y, z].map((v) => Math.round(v * 10) / 10); };
  const stand = (feet: object) => (viewer as unknown as { gameWalk: { standAt(feet: object, yaw: null): void } }).gameWalk.standAt(feet, null);
  stand(put);
  pass(0.1);
  viewer.wearView(view({ hiddenElementIds: ["north"] }));
  // Where a game puts its players.
  stand({ x: 45, y: 0, z: -5 });
  pass(0.2);
  expect(at()[0]).toBe(45);
  if (ends) viewer.setGameWalk(false);
  else {
    viewer.wearView(null);
    pass(1 / 60);
    // In the very first frame, what is near is what is drawn now: the wall the game hid is back.
    expect((viewer as unknown as { drawnNear(at: object): Set<string> }).drawnNear({ x: 0, z: -2, reach: 0.5 })).toContain("north");
  }
  pass(0.2);
  expect(viewer.gameWalking()).toBe(!ends);
  expect([at()[0], at()[2]]).toEqual([back.x, back.z]);
  expect(at()[1]).toBeCloseTo(1.7, 0);
});

test("whoever leaves a game on a floor that is still there stays where they are", () => {
  const { viewer, pass, forward, north } = walking();
  viewer.wearView(NIGHT);
  forward(1);
  pass(1);
  const reached = north();
  expect(reached).toBeGreaterThan(500);
  viewer.wearView(null);
  pass(0.1);
  expect(north()).toBe(reached);
});

test("wearing a view draws the model once, and the same view again not at all", () => {
  const { viewer } = walking();
  const drawn = jest.spyOn(viewer, "setAuthored");
  viewer.wearView(NIGHT);
  viewer.wearView(NIGHT);
  expect(drawn).toHaveBeenCalledTimes(1);
});

test("a guest sees what only a game's view shows while they wear it, and nothing of it before or after", () => {
  const model = build();
  const saved = (id: string, props: object) => ({ ...view(props), id }) as unknown as ViewElement;
  const game = { version: 1, title: "On stage", bindings: { places: { wings: { x: 0, y: 0, z: 0 } } }, roles: [{ id: "star", name: "Star", start: "wings" }] };
  const views = { start: saved("start", { hiddenElementIds: ["stage"] }), show: saved("show", { hiddenElementIds: ["north"], walkGame: game }) };
  const own = playCopy({ ...model, elements: { ...model.elements, ...views } } as ModelState, "start").model;
  // Both were sent, and which of them is drawn is for the view to say.
  expect(Object.keys(own.elements)).toEqual(expect.arrayContaining(["stage", "north"]));
  const made = headlessViewer(ModelViewer3D);
  ({ dispose } = made);
  const { viewer, pass } = made;
  viewer.setCategoryView(own.elements.start as ViewElement);
  viewer.setAuthored(own);
  viewer.dropIntoGameWalk({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
  pass(0.5);
  const near = (x: number, z: number) => [...(viewer as unknown as { drawnNear(at: object): Set<string> }).drawnNear({ x, z, reach: 0.5 })];
  const drawn = () => [...near(0, -2).filter((id) => id === "north"), ...near(45, -5)];
  expect(drawn()).toEqual(["north"]);
  viewer.wearView(own.elements.show as ViewElement);
  pass(0.1);
  expect(drawn()).toEqual(["stage"]);
  viewer.wearView(null);
  pass(0.1);
  expect(drawn()).toEqual(["north"]);
});
