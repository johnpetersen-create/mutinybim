/** Changing the wall under a walker's finger, in the whole viewer: what is asked for, and that the walk edits nothing itself. */
import { walkGameSchema } from "@permitzip/bim-kernel";
import { AHEAD, leave, thick, walkIn, wall } from "./wall-walk";

jest.mock("three", () => jest.requireActual("./headless-viewer").headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => jest.requireActual("./headless-viewer").headlessFragments());

afterEach(leave);

/** Someone who may edit, with their finger on a wall. */
function editing(...place: Parameters<typeof walkIn>) {
  const me = walkIn(...place);
  const starts: number[] = [];
  const edits: [string, number][] = [];
  /** What they were told while they pulled: a problem, or null. */
  const pulls: (string | null)[] = [];
  const drops: (string | null)[] = [];
  const dones: (() => void)[] = [];
  const stop = me.viewer.startWallPull({
    edit: (id, mm, done, fromMm) => { starts.push(fromMm); edits.push([id, mm]); dones.push(done); },
    refuses: (_, mm) => (mm > 320 ? "Too thick for its frame." : null),
    pulling: (problem) => pulls.push(problem),
    dropped: (why) => drops.push(why),
  });
  const at = { x: 0, y: 0 };
  const mouse = (type: string, on: EventTarget, buttons: number) => on.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons, clientX: at.x, clientY: at.y }));
  const drag = (right: number, down: number) => {
    for (let n = 0; n < 10; n++) {
      at.x += right / 10;
      at.y += down / 10;
      mouse("mousemove", me.canvas, 1);
      me.pass(1 / 60);
    }
  };
  return {
    ...me, edits, starts, pulls, drops, dones, stop,
    press: () => mouse("mousedown", me.canvas, 1),
    /** Take hold and pull just far enough for it to count from here. */
    hold: (right = 0, down = 10) => { mouse("mousedown", me.canvas, 1); drag(right, down); },
    /** Move the pointer by this many pixels, held. */
    drag,
    letGo: () => { mouse("mouseup", me.canvas, 0); me.pass(0.1); },
  };
}
const TAG = walkGameSchema.parse({
  version: 1, title: "Tag", bindings: { levels: { floor: "L1" }, places: { start: { level: "floor", x: 0, y: 0, turnDeg: 90 } } }, roles: [{ id: "it", name: "It", start: "start" }],
});
const press = (code: string, more: KeyboardEventInit = {}, on: EventTarget = window) => {
  const event = new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true, ...more });
  on.dispatchEvent(event);
  return event;
};

it("asks for 10 mm more or less with + and -, once a press, and leaves the wall to whoever edits", () => {
  const me = editing([0, 0], [0, 5000], "metric", AHEAD);
  expect(press("Equal", { shiftKey: true }).defaultPrevented).toBe(true);
  press("Equal", { repeat: true });
  press("NumpadSubtract");
  expect(me.edits).toEqual([["w", 134], ["w", 114]]);
  me.pass(0.2);
  expect(me.text()?.main).toBe("124 mm");
  // It counts from what the model has now.
  me.edit(thick("w", 190));
  press("Minus");
  expect(me.edits.at(-1)).toEqual(["w", 180]);
  expect(me.starts).toEqual([124, 124, 190]);
});

it("leaves + and - alone with no wall in reach, in a browser shortcut, in a field and once it stops", () => {
  const far = editing([0, -1350], [0, 5000], "metric", AHEAD);
  expect(press("Equal").defaultPrevented).toBe(false);
  expect(far.edits).toEqual([]);
  leave();
  const me = editing([0, 0], [0, 5000], "metric", AHEAD);
  expect(press("Equal", { metaKey: true }).defaultPrevented).toBe(false);
  press("Minus", { ctrlKey: true });
  const field = document.body.appendChild(document.createElement("input"));
  press("Equal", {}, field);
  field.remove();
  me.stop();
  press("Equal");
  expect(me.edits).toEqual([]);
});

it("is out of a player's hands: a game keeps them, and leaving the walk ends it", () => {
  const me = editing([0, 0], [0, 5000], "metric", AHEAD);
  const game = me.viewer.startWalkGame(TAG, () => {});
  press("Equal");
  me.pass(1);
  expect(me.viewer.touchedWall()).toBeNull();
  press("Equal");
  expect(me.edits).toEqual([]);
  game?.dispose();
  me.pass(1);
  press("Equal");
  expect(me.edits).toEqual([["w", 134]]);
  me.viewer.setGameWalk(false);
  press("Equal");
  expect(me.edits).toHaveLength(1);
});

it.each([["in front of", 0, 1], ["behind", 1424, -1]])("moves someone who stands right %s a wall out of it when it grows, with room to walk off", (_, y, away) => {
  // As near as walking lets them: 320 mm from the face, which comes 98 mm nearer.
  const face = 712 - away * 62;
  const me = walkIn([0, y], [0, 712], "metric", AHEAD, wall("back", [-3000, 712 - away * 2500], [3000, 712 - away * 2500], 124));
  me.stand([0, face - away * 320], 0.2);
  me.edit(thick("w", 320));
  me.pass(0.5);
  const at = me.at();
  expect(Math.abs(at.y - 712)).toBeGreaterThanOrEqual(160 + 320 - 1);
  // Still on the side they were on, and no more than a small step back.
  expect(Math.sign(712 - at.y)).toBe(away);
  expect(Math.abs(at.y - (face - away * 320))).toBeLessThan(250);
  me.walk("KeyS", 0.5);
  expect(Math.hypot(me.at().x - at.x, me.at().y - at.y)).toBeGreaterThan(500);
});

it("pulls only a ghost, both ways from the center line, and asks for one edit on letting go", () => {
  const me = editing([0, 0], [0, 5000], "metric", AHEAD);
  const head = me.head();
  me.hold();
  me.drag(0, 132);
  expect(me.edits).toEqual([]);
  expect(me.text()).toEqual({ over: "Proposed", main: "190 mm", under: "now 124 mm", proposed: true });
  expect(me.tried()?.from).toBeCloseTo(712 - 95, 0);
  expect(me.tried()?.to).toBeCloseTo(712 + 95, 0);
  expect(me.viewer.touchedWall()?.thicknessMm).toBe(124);
  expect(me.head()).toEqual(head);
  // Pushed back past where it was, it gets thinner.
  me.drag(0, -152);
  expect(me.text()?.main).toBe("114 mm");
  me.drag(0, 152);
  me.letGo();
  expect(me.edits).toEqual([["w", 190]]);
  expect(me.starts).toEqual([124]);
  // The page may take a moment to work it in. The ghost waits for that.
  me.pass(0.5);
  expect(me.tried()?.to).toBeCloseTo(712 + 95, 0);
  expect(me.text()).toMatchObject({ main: "190 mm", proposed: true });
  me.dones[0]?.();
  me.pass(0.1);
  expect(me.tried()).toBeNull();
  expect(me.text()).toMatchObject({ main: "124 mm", proposed: false });
  // Their head is their own again.
  me.canvas.dispatchEvent(new MouseEvent("mousedown", { button: 2 }));
  me.turn(0.3);
  expect(me.edits).toHaveLength(1);
});

it("keeps the walker in place and the inspection open when a pulled wall is redrawn", () => {
  const me = editing([0, 0], [0, 5000], "metric", AHEAD);
  const before = me.at();
  let depth: number | undefined;
  const stop = me.viewer.onWalkInside((view) => { depth = view?.window.depthMm; });
  window.dispatchEvent(new KeyboardEvent("keydown", { code: "Digit3" }));
  me.pass(0.4);
  expect(depth).toBeCloseTo(124);
  me.hold();
  me.drag(0, 132);
  me.letGo();
  expect(me.edits).toEqual([["w", 190]]);
  me.edit(thick("w", 190));
  me.dones[0]?.();
  me.pass(0.5);
  expect(me.at()).toEqual(before);
  expect(depth).toBeCloseTo(190);
  window.dispatchEvent(new KeyboardEvent("keyup", { code: "Digit3" }));
  me.pass(0.1);
  expect(depth).toBeUndefined();
  expect(me.ghosts()).toBe(0);
  stop();
});

it("goes the way the face looks: a wall seen along its length is pulled sideways", () => {
  const me = editing([0, 0], [0, 5000], "metric", AHEAD);
  // Looking 60 degrees to the left of square: the wall's face looks mostly to their left.
  me.turn(Math.PI / 3);
  expect(me.viewer.touchedWall()?.wallId).toBe("w");
  me.hold(-10, 0);
  me.drag(-100, 0);
  expect(me.text()?.main).toBe("168 mm");
  me.drag(100, 0);
  me.drag(0, 100);
  expect(me.text()?.main).toBe("150 mm");
  me.letGo();
  expect(me.edits).toEqual([["w", 150]]);
});

it("says at the wrist and in words when a size won't do, and goes on pulling", () => {
  const me = editing([0, 0], [0, 5000], "metric", AHEAD);
  me.hold();
  me.drag(0, 400);
  expect(me.text()).toMatchObject({ over: "Not possible", main: "324 mm", proposed: true });
  expect(me.pulls.at(-1)).toBe("Too thick for its frame.");
  me.drag(0, -8);
  expect(me.text()).toMatchObject({ over: "Proposed", main: "320 mm" });
  expect(me.pulls.at(-1)).toBeNull();
});

it("lets go on Esc with nothing changed, and only the next Esc leaves the walk", () => {
  const me = editing([0, 0], [0, 5000], "metric", AHEAD);
  me.hold();
  me.drag(0, 60);
  const escape = () => press("Escape", { key: "Escape" });
  expect(escape().defaultPrevented).toBe(true);
  me.pass(0.1);
  expect(me.viewer.gameWalking()).toBe(true);
  expect(me.tried()).toBeNull();
  expect(me.text()).toMatchObject({ main: "124 mm", proposed: false });
  const head = me.head();
  me.drag(40, 40);
  expect(me.head()).toEqual(head);
  me.letGo();
  expect(me.edits).toEqual([]);
  expect(me.drops).toEqual(["Left as it was."]);
  escape();
  expect(me.viewer.gameWalking()).toBe(false);
});

it("lets go when the browser takes the pointer back, when the window loses them, and when they walk off", () => {
  let held: Element | null = null;
  Object.defineProperty(document, "pointerLockElement", { configurable: true, get: () => held });
  try {
    const me = editing([0, 0], [0, 5000], "metric", AHEAD);
    const lock = (on: boolean) => { held = on ? me.canvas : null; document.dispatchEvent(new Event("pointerlockchange")); };
    const travel = (movementX: number, movementY: number) => { document.dispatchEvent(Object.assign(new MouseEvent("mousemove", { buttons: 1 }), { movementX, movementY })); me.pass(1 / 60); };
    lock(true);
    const head = me.head();
    me.press();
    travel(0, 142);
    expect(me.text()).toMatchObject({ main: "190 mm", proposed: true });
    expect(me.head()).toEqual(head);
    // Esc never reaches a page that holds the pointer. It just loses it.
    lock(false);
    me.letGo();
    lock(true);
    me.press();
    travel(0, 142);
    window.dispatchEvent(new Event("blur"));
    me.letGo();
    me.press();
    travel(0, 142);
    me.stand([0, -1200], 0.1);
    me.letGo();
    expect(me.edits).toEqual([]);
    expect(me.drops).toHaveLength(3);
    expect(me.tried()).toBeNull();
    expect(me.viewer.gameWalking()).toBe(true);
    travel(50, 0);
    expect(me.head()).not.toEqual(head);
  } finally {
    Reflect.deleteProperty(document, "pointerLockElement");
  }
});

it("takes a click for a click, however the hand shakes, and a drag for a pull", () => {
  const me = editing([0, 0], [0, 5000], "metric", AHEAD);
  for (const [right, down] of [[0, 0], [0, 2], [0, 3], [-2, -3], [6, 7]] as const) {
    me.press();
    me.drag(right, down);
    expect(me.tried()).toBeNull();
    expect(me.text()?.proposed).toBe(false);
    me.letGo();
  }
  expect([me.edits, me.pulls, me.drops]).toEqual([[], [], []]);
  // It counts from where it began to count, so the wall doesn't jump.
  me.press();
  me.drag(0, 14);
  expect(me.text()?.main).toBe("126 mm");
  me.letGo();
  expect(me.edits).toEqual([["w", 126]]);
});

it("leaves the ghost of the next pull alone when the last edit lands", () => {
  const me = editing([0, 0], [0, 5000], "metric", AHEAD);
  me.hold();
  me.drag(0, 40);
  me.letGo();
  me.hold();
  me.drag(0, 80);
  me.dones[0]?.();
  me.pass(0.1);
  expect(me.text()).toMatchObject({ main: "164 mm", proposed: true });
  me.stop();
  me.pass(0.1);
  expect(me.tried()).toBeNull();
});

it("has nothing to pull at an end, or once the wall goes", () => {
  const me = editing([0, 0], [0, 5000], "metric", AHEAD);
  me.hold();
  me.letGo();
  expect(me.drops).toEqual([null]);
  me.hold();
  me.drag(0, 60);
  me.edit({ type: "delete_elements", ids: ["w"], policy: "cascade" });
  me.pass(0.1);
  me.letGo();
  expect(me.edits).toEqual([]);
  expect(me.tried()).toBeNull();
  leave();
  const end = editing([0, 0], [0, 5000], "metric", wall("e", [0, 650], [0, 4000], 300));
  expect(end.viewer.touchedWall()?.side).toBe("edge");
  end.hold();
  end.drag(0, 60);
  end.letGo();
  expect(end.drops).toEqual(["Take hold of a side of the wall to pull it."]);
  expect(end.edits).toEqual([]);
});

it("drops a pull when a game starts", () => {
  const me = editing([0, 0], [0, 5000], "metric", AHEAD);
  me.hold();
  me.drag(0, 60);
  me.viewer.startWalkGame(TAG, () => {});
  me.pass(0.1);
  me.letGo();
  expect(me.edits).toEqual([]);
  expect(me.tried()).toBeNull();
});

it("lets go when another walker changes the thickness during a pull", () => {
  const me = editing([0, 0], [0, 5000], "metric", AHEAD);
  me.hold();
  me.drag(0, 60);
  expect(me.pulls.length).toBeGreaterThan(0);
  me.edit(thick("w", 160));
  me.letGo();
  expect(me.edits).toEqual([]);
  expect(me.drops.at(-1)).toMatch(/wall changed/i);
  expect(me.text()?.main).toBe("160 mm");
});

it.each([1, 1200])("does not resize a %d mm wall on a click or reverse an outward drag", (mm) => {
  const y = 650 + mm / 2;
  const me = editing([0, 0], [0, 5000], "metric", wall("w", [-3000, y], [3000, y], mm));
  expect(me.viewer.touchedWall()?.thicknessMm).toBe(mm);
  me.press();
  me.letGo();
  me.press();
  me.drag(0, 4);
  me.letGo();
  expect(me.edits).toEqual([]);
  me.hold();
  me.drag(0, 20);
  me.letGo();
  expect(me.edits).toEqual([["w", mm + 10]]);
});
