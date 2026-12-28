/** A finger on a wall, and how thick the model says that wall is, in the whole viewer. */
import type { BimElement, ModelState, Wall } from "@permitzip/bim-kernel";
import { elementSolids } from "../src/native-geometry";
import { wallSide, wristText } from "../src/walk-wrist";
import { AHEAD, leave, thick, walkIn, wall } from "./wall-walk";

jest.mock("three", () => jest.requireActual("./headless-viewer").headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => jest.requireActual("./headless-viewer").headlessFragments());

afterEach(leave);

it("reads the wall under the finger, and reads it again when the wall is edited", () => {
  const me = walkIn([0, 0], [0, 5000], "metric", AHEAD);
  expect(me.text()).toMatchObject({ over: "Wall", main: "124 mm", under: "", proposed: false });
  expect(me.hands()).toEqual([false, true]);
  const touch = me.viewer.touchedWall();
  expect(touch).toMatchObject({ wallId: "w", thicknessMm: 124, side: "right" });
  expect(touch?.at.y).toBeCloseTo(650, 0);
  expect(touch?.out.x).toBeCloseTo(0, 6);
  expect(touch?.out.y).toBeCloseTo(-1, 6);

  me.edit(thick("w", 190));
  expect(me.text()?.main).toBe("190 mm");
  expect(me.viewer.touchedWall()).toMatchObject({ thicknessMm: 190 });
  me.pass(0.3);
  expect(me.viewer.touchedWall()?.at.y).toBeCloseTo(617, 0);
  expect(me.heard.map((one) => one?.thicknessMm ?? null)).toEqual([124, 190]);
});

it("goes blank when the wall is deleted", () => {
  const me = walkIn([0, 0], [0, 5000], "metric", AHEAD);
  expect(me.text()).not.toBeNull();
  me.edit({ type: "delete_elements", ids: ["w"], policy: "cascade" });
  expect(me.text()).toBeNull();
  expect(me.viewer.touchedWall()).toBeNull();
  me.pass(1);
  expect(me.hands()).toEqual([false, false]);
  expect(me.heard.at(-1)).toBeNull();
});

it("is blank 2 m off and at arm's length reads, whichever way they get there", () => {
  const me = walkIn([0, -1350], [0, 5000], "metric", AHEAD);
  expect(me.text()).toBeNull();
  expect(me.hands()).toEqual([false, false]);
  me.stand([0, -700]);
  expect(me.text()?.main).toBe("124 mm");
  expect(me.hands()).toEqual([false, true]);
  // Backing off keeps the finger on it until it is out of reach.
  for (let y = 0; y >= -760; y -= 40) me.stand([0, y], 0.1);
  expect(me.hands()).toEqual([false, true]);
  me.stand([0, -1350], 0.2);
  expect(me.text()).toBeNull();
  me.pass(1);
  expect(me.hands()).toEqual([false, false]);
});

it("leaves the hand down as they walk by, and off anything that is not a wall", () => {
  const me = walkIn([-2000, 0], [-2000, 5000], "metric", AHEAD);
  me.turn(Math.PI);
  expect(me.text()).toBeNull();
  const by = walkIn([-2500, 0], [-2500, 5000], "metric", wall("w", [-3000, 5000], [3000, 5000], 124), wall("near", [-2000, 712], [3000, 712], 124));
  for (let x = -1900; x < 1900; x += 60) {
    by.stand([x, 0], 0.03);
    expect(by.hands()).toEqual([false, false]);
  }
});

it("prints an inch model's sizes as its sheets do, with the exact millimeters under them", () => {
  const me = walkIn([0, 0], [0, 5000], "imperial", AHEAD);
  expect(me.text()).toMatchObject({ main: '4 7/8"', under: "124 mm" });
  const one = { kind: "wall", thickness: 190, wallType: "Interior partition" } as Wall;
  // 7 1/2" is 190.5 mm, near enough to say plainly. 7" and 1/32 is not.
  expect(wristText(one, "imperial", false)).toMatchObject({ over: "Interior partition", main: '7 1/2"', under: "190 mm" });
  expect(wristText({ ...one, thickness: 178.6 }, "imperial", false).main).toMatch(/"±$/);
  expect(wristText({ ...one, thickness: 123.8 }, "metric", false).main).toBe("123.8 mm");
});

it("never shows a guest what the wall is called", () => {
  const me = walkIn([0, 0], [0, 5000], "metric", { type: "add_architecture", levelId: "L1", walls: [{ wallId: "w", start: { x: -3000, y: 712 }, end: { x: 3000, y: 712 }, thicknessMm: 124, wallType: "Vault partition P-9" }], openings: [], rooms: [], casework: [] });
  expect(me.text()?.over).toBe("Vault partition P-9");
  me.viewer.shareWalk(() => {}, () => {}, true);
  me.pass(0.2);
  expect(me.text()).toEqual({ over: "Wall", main: "124 mm", under: "", proposed: false });
});

it("shows a proposed thickness as a ghost and says so, and edits nothing", () => {
  const me = walkIn([0, 0], [0, 5000], "metric", AHEAD);
  expect(me.viewer.proposeWall({ wallId: "other", thicknessMm: 190 })).toBe(false);
  expect(me.viewer.proposeWall({ wallId: "w", thicknessMm: 190 })).toBe(true);
  me.pass(0.1);
  expect(me.text()).toEqual({ over: "Proposed", main: "190 mm", under: "now 124 mm", proposed: true });
  expect(me.ghosts()).toBeGreaterThan(0);
  expect(me.viewer.touchedWall()?.thicknessMm).toBe(124);
  // The finger stays on it wherever they look.
  me.turn(0.5);
  expect(me.viewer.touchedWall()?.wallId).toBe("w");
  // Once the edit lands the ghost has nothing left to add.
  me.edit(thick("w", 190));
  expect(me.ghosts()).toBe(0);
  expect(me.viewer.proposeWall(null)).toBe(true);
  me.pass(0.1);
  expect(me.text()).toMatchObject({ main: "190 mm", proposed: false });
});

it("drops a proposal with its wall, and with the walk", () => {
  const me = walkIn([0, 0], [0, 5000], "metric", AHEAD, wall("v", [-3000, 5000], [3000, 5000], 200));
  me.viewer.proposeWall({ wallId: "w", thicknessMm: 190, says: "Too thick" });
  me.pass(0.1);
  expect(me.text()?.over).toBe("Too thick");
  me.edit({ type: "delete_elements", ids: ["w"], policy: "cascade" });
  expect(me.ghosts()).toBe(0);
  expect(me.text()).toBeNull();
  const you = walkIn([0, 0], [0, 5000], "metric", AHEAD);
  you.viewer.proposeWall({ wallId: "w", thicknessMm: 190 });
  you.viewer.setGameWalk(false);
  expect(you.ghosts()).toBe(0);
  expect(you.viewer.touchedWall()).toBeNull();
});

it("tells a wall's sides from its ends", () => {
  const line = { start: { x: 0, y: 0 }, end: { x: 1000, y: 0 } };
  expect(wallSide(line, { x: 0, y: 1 })).toBe("left");
  expect(wallSide(line, { x: 0, y: -1 })).toBe("right");
  expect(wallSide(line, { x: 1, y: 0 })).toBe("edge");
  expect(wallSide(line, { x: 0, y: 0 })).toBe("edge");
});

it("tries successive 2 mm steps without revisiting unrelated records in the indexed model", () => {
  const me = walkIn([0, 0], [0, 5000], "metric", AHEAD,
    { type: "create_hosted", elementId: "win", kind: "opening", openingType: "window", hostId: "w", s: 1000, side: 1, size: { widthMm: 600, heightMm: 800 } });
  const { lastAuthored } = me.viewer as unknown as { lastAuthored: { view: ModelState } };
  const source = lastAuthored.view;
  const wall = source.elements.w;
  if (wall?.kind !== "wall") throw new Error("Missing test wall");
  let visits = 0;
  const elements: Record<string, BimElement> = { ...source.elements };
  for (let i = 0; i < 4096; i++) {
    const id = `remote-${i}` as Wall["id"];
    const y = 20_000 + 500 * i;
    const other = { ...wall, id, start: { ...wall.start, y }, end: { ...wall.end, y } };
    const counted = new Proxy(other, { get(target, key, receiver) { visits++; return Reflect.get(target, key, receiver); } });
    Object.defineProperty(elements, id, { enumerable: true, get() { visits++; return counted; } });
  }
  lastAuthored.view = { ...source, elements };
  // Warm the model's indexes once, then count only the drag steps.
  elementSolids(wall, undefined, lastAuthored.view);
  me.viewer.proposeWall({ wallId: "w", thicknessMm: 130 });
  visits = 0;
  for (let mm = 132; mm <= 154; mm += 2) {
    expect(me.viewer.proposeWall({ wallId: "w", thicknessMm: mm })).toBe(true);
    const ghost = me.tried();
    expect(ghost && ghost.to - ghost.from).toBeCloseTo(mm, 1);
  }
  expect(visits).toBe(0);
  expect(elements.w).toBe(wall);
  expect(wall.thickness).toBe(124);
});
