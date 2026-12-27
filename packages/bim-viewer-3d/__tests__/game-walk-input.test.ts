/** @mutinybim-bare-kernel Camera input is independent of model add-ons. */
import * as THREE from "three";
import { GameWalkController } from "../src/game-walk";

import { GAME_WALK_HELP, walkKeyOf } from "../src/walk-keys";

it("describes the same movement and flight keys in every walk HUD", () => {
  const keys = GAME_WALK_HELP.move.split(" ")[0]!;
  expect([...keys].map(letter => walkKeyOf("Key" + letter))).toEqual(["forward", "left", "back", "right"]);
  const down = GAME_WALK_HELP.flight.match(/([A-Z]) to descend/)?.[1];
  expect(walkKeyOf("Key" + down)).toBe("down");
  expect(GAME_WALK_HELP.flight).toContain("Shift to boost");
  expect(GAME_WALK_HELP.flight).toContain("Space to rise");
});

describe("laptop controls in grounded Walk", () => {
  const walk = new GameWalkController();
  const camera = new THREE.PerspectiveCamera();
  const canvas = document.createElement("canvas");
  const speed = jest.fn();
  const lens = jest.fn((degrees: number, _settle: boolean) => { camera.fov = degrees; });
  const wheel = (options: WheelEventInit) => canvas.dispatchEvent(new WheelEvent("wheel", { cancelable: true, ...options }));
  const gesture = (type: string, scale: number) => canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { scale }));

  beforeEach(() => {
    camera.fov = 60;
    camera.position.set(1, 1.65, 3);
    camera.rotation.set(0, 0, 0);
    walk.start(camera, canvas, () => [], undefined, speed, lens);
    walk.step(1 / 60);
  });
  afterEach(() => {
    walk.stop();
    jest.clearAllMocks();
  });

  it("pinching changes only the lens, reverses cleanly and settles once on exit", () => {
    const eye = camera.position.clone();
    const rotation = camera.quaternion.toArray();
    expect(wheel({ ctrlKey: true, deltaY: 10 })).toBe(false);
    expect(camera.fov).toBeGreaterThan(60);
    wheel({ ctrlKey: true, deltaY: -10 });
    expect(camera.fov).toBeCloseTo(60);
    walk.step(1 / 60);
    expect(camera.position).toEqual(eye);
    expect(camera.quaternion.toArray()).toEqual(rotation);
    expect(speed).not.toHaveBeenCalled();
    walk.stop();
    expect(lens.mock.calls.map(([, settle]) => settle)).toEqual([false, false, true]);
    expect(wheel({ ctrlKey: true, deltaY: -10 })).toBe(true);
    expect(lens).toHaveBeenCalledTimes(3);
  });

  it("uses Safari's cumulative pinch scale and ignores invalid samples", () => {
    gesture("gesturestart", 1);
    gesture("gesturechange", 1.5);
    gesture("gesturechange", Number.NaN);
    gesture("gesturechange", 2);
    expect(camera.fov).toBeCloseTo(32.20423);
    gesture("gesturechange", 1);
    gesture("gestureend", 1);
    expect(camera.fov).toBeCloseTo(60);
    expect(lens).toHaveBeenLastCalledWith(camera.fov, true);
    expect(speed).not.toHaveBeenCalled();
  });

  it("two fingers turn and tilt without a button, even across a large vertical sample", () => {
    wheel({ deltaX: 28, deltaY: 0 });
    wheel({ deltaY: 120 });
    walk.step(1 / 60);
    expect(camera.rotation.y).toBeGreaterThan(0);
    expect(camera.rotation.x).toBeGreaterThan(0);
    expect(speed).not.toHaveBeenCalled();
    expect(lens).not.toHaveBeenCalled();
  });

  it("recognizes a Chromium wheel notch by its legacy delta", () => {
    const event = new WheelEvent("wheel", { deltaY: -100 });
    Object.defineProperty(event, "wheelDeltaY", { value: 120 });
    canvas.dispatchEvent(event);
    expect(speed).toHaveBeenCalledWith(1);
    expect(lens).not.toHaveBeenCalled();
  });

  it("a notched wheel still adjusts speed, and a pinch during that stream never does", () => {
    wheel({ deltaY: -100 });
    wheel({ deltaY: -10, ctrlKey: true });
    wheel({ deltaY: 3, deltaMode: 1 });
    expect(speed.mock.calls).toEqual([[1], [-1]]);
    expect(camera.fov).toBeLessThan(60);
  });

  it("free look works without clicking and skips the first movement after reentry", () => {
    document.body.append(canvas);
    const move = (target: HTMLElement) => {
      const event = new MouseEvent("mousemove", { bubbles: true, buttons: 0 });
      Object.defineProperties(event, { movementX: { value: 30 }, movementY: { value: 12 } });
      target.dispatchEvent(event);
      walk.step(1 / 60);
    };
    try {
      move(canvas);
      expect(camera.rotation.y).toBeLessThan(0);
      expect(camera.rotation.x).toBeLessThan(0);
      const direction = camera.quaternion.toArray();
      canvas.dispatchEvent(new MouseEvent("mouseleave"));
      move(document.body);
      move(canvas);
      expect(camera.quaternion.toArray()).toEqual(direction);
      move(canvas);
      expect(camera.quaternion.toArray()).not.toEqual(direction);
      const after = camera.quaternion.toArray();
      window.dispatchEvent(new Event("blur"));
      move(canvas);
      expect(camera.quaternion.toArray()).toEqual(after);
    } finally {
      canvas.remove();
    }
  });

  it("dragging looks without capturing the pointer, then a click requests free look", () => {
    const lock = jest.fn();
    canvas.requestPointerLock = lock;
    canvas.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: 40 }));
    document.dispatchEvent(new MouseEvent("mouseup"));
    canvas.click();
    walk.step(1 / 60);
    expect(camera.rotation.y).toBeLessThan(0);
    expect(lock).not.toHaveBeenCalled();
    canvas.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));
    document.dispatchEvent(new MouseEvent("mouseup"));
    canvas.click();
    expect(lock).toHaveBeenCalledTimes(1);
  });

  it.each(["KeyW", "ArrowUp"])("can turn while holding %s", code => {
    window.dispatchEvent(new KeyboardEvent("keydown", { code }));
    wheel({ deltaX: 30 });
    walk.step(1 / 30);
    window.dispatchEvent(new KeyboardEvent("keyup", { code }));
    expect(camera.position.z).toBeLessThan(3);
    expect(camera.rotation.y).toBeGreaterThan(0);
  });
});

describe("visible cursor Walk", () => {
  it.each([[true, "visible"], [false, "visible"], [true, "capture"]] as const)("steers with one canvas finger while walking (movement first: %s, cursor: %s)", (movementFirst, cursorMode) => {
    const walk = new GameWalkController({ cursorMode });
    const camera = new THREE.PerspectiveCamera();
    const canvas = document.createElement("canvas");
    const touch = (type: string, pointerId: number, x: number, y: number) => {
      canvas.dispatchEvent(Object.assign(new Event(type), {
        pointerType: "touch", pointerId, isPrimary: !movementFirst && pointerId === 2,
        clientX: x, clientY: y, buttons: 1, movementX: 0, movementY: 0,
      }));
    };
    camera.position.set(0, 1.65, 0);
    walk.start(camera, canvas, () => []);
    try {
      if (movementFirst) walk.holdDirection("forward", true);
      touch("pointerdown", 2, 200, 100);
      if (!movementFirst) walk.holdDirection("forward", true);
      touch("pointerdown", 3, 600, 100);
      touch("pointermove", 3, 100, 300);
      touch("pointerup", 3, 100, 300);
      expect(walk.pose()?.yaw).toBe(0);
      touch("pointermove", 2, 240, 80);
      walk.step(0.04);
      expect(camera.position.z).toBeLessThan(0);
      expect(camera.rotation.y).toBeLessThan(0);
      expect(camera.rotation.x).toBeGreaterThan(0);

      for (const stop of ["pointercancel", "lostpointercapture", "pointerup", "blur"]) {
        const yaw = walk.pose()?.yaw;
        if (stop === "blur") window.dispatchEvent(new Event("blur"));
        else touch(stop, 2, 240, 80);
        touch("pointermove", 2, 0, 0);
        expect(walk.pose()?.yaw).toBe(yaw);
        touch("pointerdown", 2, 300, 200);
        touch("pointermove", 2, 315, 200);
        expect(walk.pose()?.yaw).not.toBe(yaw);
      }
    } finally {
      walk.stop();
    }
  });

  it.each([
    [20, 240, 1, 0], [820, 240, -1, 0], [420, 40, 0, 1], [420, 440, 0, -1], [20, 440, 1, -1],
  ])("continues at (%i, %i) without capture and stops on leave or blur", (x, y, yaw, pitch) => {
    const walk = new GameWalkController({ cursorMode: "visible" });
    const camera = new THREE.PerspectiveCamera();
    const canvas = document.createElement("canvas");
    canvas.requestPointerLock = jest.fn();
    canvas.getBoundingClientRect = () => new DOMRect(20, 40, 800, 400);
    const hover = () => canvas.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: x, clientY: y }));
    document.body.append(canvas);
    try {
      walk.start(camera, canvas, () => []);
      canvas.click();
      expect(canvas.requestPointerLock).not.toHaveBeenCalled();
      for (const stop of [() => canvas.dispatchEvent(new MouseEvent("mouseleave")), () => window.dispatchEvent(new Event("blur")),
        () => canvas.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 420, clientY: 240 }))]) {
        hover();
        walk.step(0.02);
        const before = walk.pose()!;
        walk.step(0.02);
        const after = walk.pose()!;
        expect(Math.sign(after.yaw - before.yaw)).toBe(yaw);
        expect(Math.sign(after.pitch - before.pitch)).toBe(pitch);
        stop();
        walk.step(0.02);
        expect(walk.pose()).toEqual(after);
      }
    } finally {
      walk.stop();
      canvas.remove();
    }
  });
});
